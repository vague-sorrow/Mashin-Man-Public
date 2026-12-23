const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { buffer } = require('node:stream/consumers')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { createServer } = require('../../server')
const login = { mobile:'09120000881', password:'test password', model:'test-car' }
const other = { ...login, mobile:'09120000882' }

async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mashin-onboarding-'))
  const file = join(dir,'account.sqlite')
  let running, origin
  async function close() {
    if (!running) return
    const server=running
    running=null
    await new Promise(resolve=>server.close(resolve))
  }
  async function start() {
    running=createServer(file)
    await new Promise(resolve=>running.listen(0,'127.0.0.1',resolve))
    origin='http://127.0.0.1:'+running.address().port
  }
  t.after(async()=>{await close();rmSync(dir,{recursive:true,force:true})})
  function client() {
    let cookie=''
    return async function api(method,path,status,body,extra={}) {
      const data=body===undefined?undefined:JSON.stringify(body)
      const headers={origin,cookie,'content-type':'application/json',...extra}
      if(data!==undefined)headers['content-length']=Buffer.byteLength(data)
      const res=await new Promise((resolve,reject)=>{
        http.request(origin+'/api/'+path,{method,headers},resolve).on('error',reject).end(data)
      })
      const bytes=await buffer(res)
      const json=bytes.length?JSON.parse(bytes):null
      assert.equal(res.statusCode,status,JSON.stringify(json))
      assert.equal(res.headers['cache-control'],'no-store')
      if(res.headers['set-cookie'])cookie=res.headers['set-cookie'][0].split(';')[0]
      return json
    }
  }
  await start()
  return {file,start,close,client}
}

test('onboarding: owner-bound state, strict empty payload, idempotency and authorization',async t=>{
  const {client}=await setup(t)
  const a=client(), b=client(), anonymous=client()
  await anonymous('GET','onboarding',401)
  await anonymous('POST','onboarding',401,{})
  const {account}=await a('POST','auth/register',201,login)
  const {account:second}=await b('POST','auth/register',201,other)
  assert.deepEqual(await a('GET','onboarding',200),{completed:false})
  assert.deepEqual(await b('GET','onboarding',200),{completed:false})
  for(const payload of [{ownerId:second.id},{answers:['private']},{completed:false},{'':true},[],null])
    await a('POST','onboarding',422,payload)
  assert.deepEqual(await a('GET','onboarding',200),{completed:false})
  await a('POST','onboarding',401,{}, {'x-expected-owner':second.id})
  await b('GET','onboarding',401,undefined,{'x-expected-owner':account.id})
  await a('POST','onboarding',400,{}, {origin:'https://unrelated.example'})
  assert.deepEqual(await Promise.all([
    a('POST','onboarding',200,{}),a('POST','onboarding',200,{})
  ]),[{completed:true},{completed:true}])
  assert.deepEqual(await a('GET','onboarding',200),{completed:true})
  assert.deepEqual(await b('GET','onboarding',200),{completed:false})
  await a('POST','auth/logout',204,{})
  await a('GET','onboarding',401)
})

test('onboarding: missing state table is restored, persists across reopening and cascades owner deletion',async t=>{
  const {file,start,close,client}=await setup(t)
  const a=client(), b=client()
  const {account:first}=await a('POST','auth/register',201,login)
  const {account:second}=await b('POST','auth/register',201,other)
  // Missing additive table is restored on subsequent startup (v6 migration is tested separately).
  await close()
  let db=new DatabaseSync(file)
  assert.equal(db.prepare('PRAGMA user_version').get().user_version,7)
  db.exec('DROP TABLE IF EXISTS onboarding_state;')
  db.close()
  await start()
  assert.equal((await a('GET','me',200)).account.id,first.id)
  assert.deepEqual(await a('GET','onboarding',200),{completed:false})
  assert.deepEqual(await b('GET','onboarding',200),{completed:false})
  await a('POST','onboarding',200,{})
  await b('POST','onboarding',200,{})
  await close()
  db=new DatabaseSync(file)
  assert.equal(db.prepare('PRAGMA user_version').get().user_version,7)
  assert.equal(db.prepare('SELECT COUNT(*) as n FROM onboarding_state').get().n,2)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  db.close()
  await start()
  assert.deepEqual(await a('GET','onboarding',200),{completed:true})
  assert.deepEqual(await b('GET','onboarding',200),{completed:true})
  await a('DELETE','me',204,{password:login.password})
  await a('GET','onboarding',401)
  await close()
  db=new DatabaseSync(file)
  assert.equal(db.prepare('SELECT COUNT(*) as n FROM onboarding_state WHERE ownerId=?').get(first.id).n,0)
  assert.equal(db.prepare('SELECT COUNT(*) as n FROM onboarding_state WHERE ownerId=?').get(second.id).n,1)
  assert.equal(db.prepare('PRAGMA user_version').get().user_version,7)
  db.close()
  await start()
  const {account:replacement}=await a('POST','auth/register',201,login)
  assert.notEqual(replacement.id,first.id)
  assert.deepEqual(await a('GET','onboarding',200),{completed:false})
  assert.deepEqual(await b('GET','onboarding',200),{completed:true})
})
