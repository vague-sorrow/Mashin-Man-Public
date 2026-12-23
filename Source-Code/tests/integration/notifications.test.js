const test = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID: uuid } = require('node:crypto')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const http = require('node:http')
const { createServer } = require('../../server')
const { open } = require('../../src/db')

test('account notifications use current real due statuses, isolate owners and persist preferences', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'mashin-notifications-'))
  const file = join(dir, 'test.sqlite')
  let server
  const stop = async () => {
    if (server) {
      await new Promise(resolve => server.close(resolve))
      server = null
    }
  }
  t.after(async () => { await stop(); rmSync(dir, { recursive:true, force:true }) })
  let origin
  async function start() {
    server = createServer(file)
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    origin = 'http://127.0.0.1:' + server.address().port
  }
  function client() {
    let cookie = ''
    return async function request(path, method='GET', body, status=200, vehicleId) {
      const payload = body === undefined ? undefined : JSON.stringify(body)
      const headers = { origin, cookie }
      if (payload !== undefined) Object.assign(headers, {'content-type':'application/json','content-length':Buffer.byteLength(payload)})
      if (vehicleId) headers['x-vehicle-id'] = vehicleId
      const response = await new Promise((resolve,reject) => http.request(origin+'/api/'+path,{method,headers},resolve).on('error',reject).end(payload))
      if (response.headers['set-cookie']) cookie = response.headers['set-cookie'][0].split(';')[0]
      const bytes = await require('node:stream/consumers').text(response)
      const result = bytes ? JSON.parse(bytes) : null
      assert.equal(response.statusCode,status,JSON.stringify(result))
      return result
    }
  }
  await start()
  const defaults = { near:true, due:true, overdue:true, mileageIntervalDays:14 }
  const api = client(), other = client()
  const empty = { preferences: defaults, items: [] }
  await api('notifications','GET',undefined,401)
  const credentials = { mobile:'09123456781',password:'valid-password' }
  const owner = (await api('auth/register','POST',credentials,201)).account.id
  assert.deepEqual(await api('notifications'),empty)
  await other('auth/register','POST',{mobile:'09123456782',password:'valid-password'},201)
  const carA = uuid(), carB = uuid(), unknown = uuid(), foreign = uuid()
  const add = (request,id,model,currentKm) => request('vehicles','POST',{id,model,currentKm},201)
  await add(api,carA,'A',10000)
  await add(api,carB,'B',20000)
  await add(api,unknown,'Unknown',null)
  await add(other,foreign,'Foreign',20000)
  const part = (type, intervalKm, noDueDate=false) => ({ id:uuid(),type,intervalKm,noDueDate,preserveInterval:false })
  const service = (km, parts, date='2020-01-01') => ({
    operationId:uuid(),id:uuid(),expectedVersion:null,date,serviceKm:km,
    expectedCurrentKm:null,pendingCurrentKm:null,specialistId:null,newSpecialist:null,serviceLocation:null,parts,
  })
  const oldPart=part('engine_oil',100)
  const overdue=part('engine_oil',300), due=part('air_filter',1000), near=part('oil_filter',600)
  await api('services','POST',service(8000,[oldPart]),201,carA)
  await api('services','POST',service(9000,[overdue,due,part('cabin_filter',null,true)],'2020-02-01'),201,carA)
  await api('services','POST',service(19700,[near,part('front_brake_pad',2000)]),201,carB)
  await api('services','POST',service(1000,[part('engine_oil',100)]),201,unknown)
  await other('services','POST',service(18000,[part('engine_oil',100)]),201,foreign)
  const actual = await api('notifications','GET',undefined,200,carB)
  assert.deepEqual(actual.preferences,defaults)
  const partItems=actual.items.filter(x=>x.kind!=='mileage')
  assert.deepEqual(partItems.map(x=>[x.status,x.remainingKm,x.partId,x.vehicleId,x.vehicleModel,x.partKey]),[
    ['overdue',-700,overdue.id,carA,'A','engine_oil'],
    ['due',0,due.id,carA,'A','air_filter'],
    ['near',300,near.id,carB,'B','oil_filter'],
  ])
  assert.ok(partItems.every(x=>x.partLabel))
  assert.deepEqual(actual.items.filter(x=>x.kind==='mileage'),[{kind:'mileage',vehicleId:unknown,vehicleModel:'Unknown',lastConfirmedAt:null,currentKm:null}])
  assert.equal((await other('notifications')).items.length,1)
  assert.deepEqual((await api('notifications/preferences','PATCH',{overdue:false})).items.filter(x=>x.kind!=='mileage').map(x=>x.status),['due','near'])
  await api('notifications/preferences','PATCH',{near:'false'},422)
  await api('notifications/preferences','PATCH',{ownerId:owner},422)
  assert.deepEqual((await api('notifications/preferences')).preferences,{near:true,due:true,overdue:false,mileageIntervalDays:14})
  await stop(); await start()
  assert.deepEqual((await api('notifications')).preferences,{near:true,due:true,overdue:false,mileageIntervalDays:14})
  assert.deepEqual((await other('notifications')).preferences,defaults)
  await api('notifications/preferences','PATCH',{near:false,due:false,mileageIntervalDays:0})
  assert.deepEqual((await api('notifications')).items,[])
  await api('me','DELETE',{password:credentials.password},204)
  await api('notifications','GET',undefined,401)
  await stop()
  const db=open(file)
  try { assert.equal(db.one('SELECT ownerId FROM notification_preferences WHERE ownerId=?',owner),undefined) }
  finally { db.close() }
})
