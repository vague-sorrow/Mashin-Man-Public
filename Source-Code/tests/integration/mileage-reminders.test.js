const test=require('node:test')
const assert=require('node:assert/strict')
const http=require('node:http')
const {randomUUID:uuid}=require('node:crypto')
const {mkdtempSync,rmSync}=require('node:fs')
const {tmpdir}=require('node:os')
const {join}=require('node:path')
const {DatabaseSync}=require('node:sqlite')
const {createServer}=require('../../server')
const day=86400000
const starting=Date.UTC(2026,0,1)
const credentials={mobile:'09120000101',password:'mileage test'}
const otherCredentials={...credentials,mobile:'09120000102'}
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tehran'}).format(new Date())
const mileageRows=data=>data.items.filter(row=>row.kind==='mileage')

async function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'mashin-mileage-')),file=join(dir,'test.sqlite')
  let server,origin,time=starting
  async function close(){if(server){await new Promise(resolve=>server.close(resolve));server=null}}
  async function start(){
    server=createServer(file,undefined,undefined,undefined,undefined,{now:()=>time})
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
    origin='http://127.0.0.1:'+server.address().port
  }
  t.after(async()=>{await close();rmSync(dir,{recursive:true,force:true})})
  function client(){
    let cookie=''
    return async function api(path,method='GET',body,status=200,vehicleId,extra={}){
      const data=body===undefined?undefined:JSON.stringify(body)
      const headers={origin,cookie,'content-type':'application/json',...extra}
      if(data!==undefined)headers['content-length']=Buffer.byteLength(data)
      if(vehicleId)headers['x-vehicle-id']=vehicleId
      const res=await new Promise((resolve,reject)=>http.request(origin+'/api/'+path,{method,headers},resolve).on('error',reject).end(data))
      const bytes=await require('node:stream/consumers').text(res)
      const result=bytes?JSON.parse(bytes):null
      assert.equal(res.statusCode,status,JSON.stringify(result))
      if(res.headers['set-cookie'])cookie=res.headers['set-cookie'][0].split(';')[0]
      return result
    }
  }
  await start()
  return {file,start,close,api:client(),client,time:value=>{time=value}}
}
const add=async(api,model,currentKm)=>{
  const id=uuid()
  await api('vehicles','POST',{id,model,currentKm},201)
  return id
}
const manual=(currentKm,expectedCurrentKm)=>({operationId:uuid(),currentKm,expectedCurrentKm})
const visit=(serviceKm,expectedCurrentKm,pendingCurrentKm)=>({
  id:uuid(),operationId:uuid(),expectedVersion:null,date:today(),serviceKm,expectedCurrentKm,pendingCurrentKm,
  specialistId:null,newSpecialist:null,serviceLocation:null,parts:[{id:uuid(),type:'engine_oil',intervalKm:10000,noDueDate:false,preserveInterval:false}],
})

test('periodic mileage reminders default, exact boundary, intervals, off and account isolation',async t=>{
  const {api,client,time,close,start,file}=await setup(t)
  const other=client()
  await api('notifications','GET',undefined,401)
  const owner=(await api('auth/register','POST',{...credentials,model:'first',currentKm:0},201)).account.id
  const first=(await api('vehicles')).vehicles[0].id
  const unknown=await add(api,'unknown',null)
  const known=await add(api,'second',10000)
  await other('auth/register','POST',otherCredentials,201)
  const foreign=await add(other,'foreign',40000)
  const data=await api('notifications')
  assert.equal(data.preferences.mileageIntervalDays,14)
  assert.deepEqual(mileageRows(data),[{kind:'mileage',vehicleId:unknown,vehicleModel:'unknown',lastConfirmedAt:null,currentKm:null}])
  assert.equal((await api('dashboard','GET',undefined,200,first)).mileageLastConfirmedAt,starting)
  assert.equal((await api('dashboard','GET',undefined,200,known)).mileageLastConfirmedAt,starting)
  time(starting+14*day-1)
  assert.deepEqual(mileageRows(await api('notifications')).map(x=>x.vehicleId),[unknown])
  time(starting+14*day)
  assert.deepEqual(new Set(mileageRows(await api('notifications')).map(x=>x.vehicleId)),new Set([first,unknown,known]))
  assert.deepEqual(mileageRows(await other('notifications')).map(x=>x.vehicleId),[foreign])
  for(const invalid of [null,false,'14',8,-1,{},31])await api('notifications/preferences','PATCH',{mileageIntervalDays:invalid},422)
  await api('notifications/preferences','PATCH',{mileageIntervalDays:30})
  assert.deepEqual(mileageRows(await api('notifications')).map(x=>x.vehicleId),[unknown])
  await api('notifications/preferences','PATCH',{near:false,due:false,overdue:false,mileageIntervalDays:7})
  assert.equal(mileageRows(await api('notifications')).length,3)
  await api('notifications/preferences','PATCH',{mileageIntervalDays:0})
  assert.deepEqual((await api('notifications')).items,[])
  await close();await start()
  assert.equal((await api('notifications')).preferences.mileageIntervalDays,0)
  assert.equal((await other('notifications')).preferences.mileageIntervalDays,14)
  await api('me','DELETE',{password:credentials.password},204)
  await close()
  const db=new DatabaseSync(file)
  try{
    assert.equal(db.prepare('SELECT COUNT(*) n FROM mileage_reminder_preferences WHERE ownerId=?').get(owner).n,0)
    assert.equal(db.prepare('SELECT COUNT(*) n FROM vehicle_mileage_confirmations WHERE vehicleId IN (?,?)').get(first,known).n,0)
    assert.equal(db.prepare('SELECT COUNT(*) n FROM vehicle_mileage_confirmations WHERE vehicleId=?').get(foreign).n,1)
  }finally{db.close()}
})

test('mileage confirmation timestamp changes only for committed explicit mileage and not replay or failed service',async t=>{
  const {api,client,time}=await setup(t),other=client()
  await api('auth/register','POST',credentials,201)
  await other('auth/register','POST',otherCredentials,201)
  const car=await add(api,'car',60000),foreign=await add(other,'other',60000)
  const checked=async()=> (await api('dashboard','GET',undefined,200,car)).mileageLastConfirmedAt
  assert.equal(await checked(),starting)
  time(starting+day)
  const unchanged=manual(60000,60000)
  const result=await api('vehicle/mileage','PATCH',unchanged,200,car)
  assert.equal(await checked(),starting+day)
  time(starting+2*day)
  assert.deepEqual(await api('vehicle/mileage','PATCH',unchanged,200,car),result)
  assert.equal(await checked(),starting+day)
  await api('vehicle/mileage','PATCH',manual(61000,59000),409,car)
  await api('vehicle/mileage','PATCH',manual(61000,60000),404,foreign)
  assert.equal(await checked(),starting+day)
  await api('services','POST',visit(58000,60000,null),201,car)
  assert.equal(await checked(),starting+day)
  const invalid=visit(62000,60000,62000);invalid.parts=[]
  await api('services','POST',invalid,422,car)
  assert.equal(await checked(),starting+day)
  assert.equal((await api('dashboard','GET',undefined,200,car)).vehicle.currentKm,60000)
  const correction=visit(62000,60000,62000)
  const saved=await api('services','POST',correction,201,car)
  assert.equal(await checked(),starting+2*day)
  time(starting+3*day)
  assert.deepEqual(await api('services','POST',correction,201,car),saved)
  assert.equal(await checked(),starting+2*day)
  assert.equal((await other('dashboard','GET',undefined,200,foreign)).mileageLastConfirmedAt,starting)
  await api('vehicles/'+car,'PATCH',{model:'edited'},200)
  assert.equal(await checked(),starting+2*day)
})

test('existing v7 known mileage gets unknown confirmation, never guessed from odometer or service history',async t=>{
  const {file,start,close,api,time}=await setup(t)
  await api('auth/register','POST',credentials,201)
  const car=await add(api,'existing',60000)
  await api('services','POST',visit(58000,60000,null),201,car)
  await close()
  let db=new DatabaseSync(file)
  assert.equal(db.prepare('PRAGMA user_version').get().user_version,7)
  db.exec('DROP TABLE IF EXISTS vehicle_mileage_confirmations; DROP TABLE IF EXISTS mileage_reminder_preferences;')
  db.close()
  time(starting+day)
  await start()
  assert.equal((await api('dashboard','GET',undefined,200,car)).mileageLastConfirmedAt,null)
  assert.deepEqual(mileageRows(await api('notifications')),[{kind:'mileage',vehicleId:car,vehicleModel:'existing',lastConfirmedAt:null,currentKm:60000}])
  const op=manual(60000,60000)
  await api('vehicle/mileage','PATCH',op,200,car)
  assert.deepEqual(mileageRows(await api('notifications')),[])
  await close()
  db=new DatabaseSync(file)
  try{
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,7)
    assert.equal(db.prepare('SELECT confirmedAt FROM vehicle_mileage_confirmations WHERE vehicleId=?').get(car).confirmedAt,starting+day)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{db.close()}
})
