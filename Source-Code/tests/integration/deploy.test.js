const test = require('node:test')
const assert = require('node:assert/strict')
const { configuration, createServer } = require('../../server')

const hosted = {
  APP_MODE: 'hosted',
  PORT: '8080',
  PUBLIC_ORIGIN: 'https://app.example.test',
  TRUST_PROXY: '1',
  RAILWAY_VOLUME_MOUNT_PATH: '/data',
}

test('deployment is local by default and hosted configuration fails closed', () => {
  const local = configuration({ PORT: '9000' })
  assert.equal(local.host, '127.0.0.1')
  assert.equal(local.port, 3000)
  assert.equal(local.origin, undefined)
  assert.deepEqual(configuration(hosted), {
    host: '0.0.0.0',
    port: 8080,
    origin: hosted.PUBLIC_ORIGIN,
    file: '/data/mashin-man.sqlite',
  })
  const generic = { ...hosted, RAILWAY_VOLUME_MOUNT_PATH: undefined, DATA_DIR: '/data' }
  assert.deepEqual(configuration(generic), configuration(hosted))
  assert.throws(() => configuration({ ...generic, RAILWAY_PROJECT_ID: 'example' }))
  assert.throws(() => configuration({ RAILWAY_PROJECT_ID: 'example', PORT: '8080' }))
  assert.throws(() => configuration({ ...hosted, DATA_DIR: '/tmp' }))
  for (const field of Object.keys(hosted)) {
    const env = { ...hosted }
    delete env[field]
    assert.throws(() => configuration(env))
  }
  for (const change of [
    { APP_MODE: 'prod' },
    { PORT: '0' },
    { PORT: '65536' },
    { PORT: '80x' },
    { TRUST_PROXY: 'false' },
    { RAILWAY_VOLUME_MOUNT_PATH: '/tmp' },
    ...[
      'http://app.example.test',
      'https://a@b',
      'https://app.example.test/',
      'https://app.example.test/path',
      'https://app.example.test?x',
      'https://*.example.test',
    ].map((PUBLIC_ORIGIN) => ({ PUBLIC_ORIGIN })),
  ]) {
    assert.throws(() => configuration({ ...hosted, ...change }))
  }
})

async function listen(t, origin, otp, file = ':memory:') {
  const server = createServer(file, undefined, origin, otp)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  return 'http://127.0.0.1:' + server.address().port
}

const proxy = {
  host: 'app.example.test',
  origin: hosted.PUBLIC_ORIGIN,
  'x-forwarded-proto': 'https',
  'x-forwarded-host': 'app.example.test',
  'x-real-ip': '192.0.2.20',
}
const account = { mobile: '09120000000', password: 'test only', model: 'نمونه' }
async function request(url, path, headers, body) {
  const { request } = require('node:http')
  const response = await new Promise((resolve, reject) => {
    const req = request(
      url + '/api/' + path,
      { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...headers } },
      resolve,
    )
    req.on('error', reject)
    req.end(JSON.stringify(body))
  })
  const bytes = await require('node:stream/consumers').buffer(response)
  if (bytes.length) response.data = JSON.parse(bytes)
  return response
}
test('hosted auth requires trusted HTTPS headers, exact host and same origin', async (t) => {
  let code
  const url = await listen(t, configuration(hosted).origin,{send:async (_,value)=>{code=value}})
  for (const change of [
    { host: 'other.test' },
    { origin: 'https://app.example.test.evil.test' },
    { origin: 'null' },
    { 'x-forwarded-proto': 'http' },
    { 'x-forwarded-proto': 'https, http' },
    { 'x-forwarded-host': 'other.test' },
    { 'x-real-ip': 'bad' },
  ]) {
    assert.equal((await request(url, 'auth/register', { ...proxy, ...change }, account)).statusCode, 400)
  }
  assert.equal(
    (await request(url, 'auth/register', { host: proxy.host, origin: proxy.origin }, account))
      .statusCode,
    400,
  )
  const start = await request(url,'auth/register',proxy,account)
  assert.equal(start.statusCode,202)
  assert.equal(start.headers['set-cookie'],undefined)
  const registered = await request(url,'auth/register/confirm',proxy,{
    mobile:account.mobile,challengeId:start.data.challengeId,code,
  })
  assert.ok(registered.data.account.mobileVerifiedAt)
  assert.equal(registered.statusCode, 201)
  const cookie = registered.headers['set-cookie'][0]
  assert.match(cookie, /HttpOnly; SameSite=Strict; Path=\/; Max-Age=86400; Secure/)
  const session = { ...proxy, cookie: cookie.split(';')[0] }
  assert.equal((await request(url, 'me', session)).statusCode, 200)
  const logout = await request(url, 'auth/logout', session, {})
  assert.equal(logout.statusCode, 204)
  assert.match(logout.headers['set-cookie'][0], /Max-Age=0; Secure/)
  assert.equal((await request(url, 'me', session)).statusCode, 401)
})
test('local mode ignores forwarded headers and rejects public host', async (t) => {
  const url = await listen(t)
  assert.equal((await request(url, 'auth/register', proxy, account)).statusCode, 400)
  const res = await request(
    url,
    'auth/register',
    { ...proxy, host: new URL(url).host, origin: url },
    account,
  )
  assert.equal(res.statusCode, 201)
  assert.doesNotMatch(res.headers['set-cookie'][0], /Secure/)
})

test('hosted signup fails closed with no provider or failed delivery',async t=>{
  for (const options of [undefined,{send:async()=>{throw Error()}}]) {
    const url = await listen(t,hosted.PUBLIC_ORIGIN,options)
    const result = await request(url,'auth/register',proxy,account)
    assert.equal(result.statusCode,503)
    assert.equal(result.headers['set-cookie'],undefined)
  }
})

test('signup challenge binds one draft, expires and commits once',async t=>{
  let now = Date.now(), code
  const url = await listen(t,hosted.PUBLIC_ORIGIN,{
    now:()=>now, send:async (_,value)=>{code=value},
  })
  const start = ()=>request(url,'auth/register',proxy,account)
  const confirm = body=>request(url,'auth/register/confirm',proxy,body)
  const {mobile,password} = account
  const issue = async()=>{
    const result = await start()
    assert.equal(result.statusCode,202)
    assert.equal(result.headers['set-cookie'],undefined)
    return {mobile,code,challengeId:result.data.challengeId}
  }
  const first = await issue()
  assert.equal((await request(url,'auth/login',proxy,{mobile,password})).statusCode,401)
  assert.equal((await start()).statusCode,429)
  for(let i=0;i<5;i++) assert.equal((await confirm({...first,code:'000000'})).statusCode,422)
  assert.equal((await confirm(first)).statusCode,422)
  now+=121000
  const expired = await issue()
  now+=120001
  assert.equal((await confirm(expired)).statusCode,422)
  const valid = await issue()
  for(const change of [{password:'different'}, {mobile:'09120000001'}, {challengeId:first.challengeId}])
    assert.equal((await confirm({...valid,...change})).statusCode,422)
  const race = await Promise.all([confirm(valid),confirm(valid)])
  assert.deepEqual(race.map(r=>r.statusCode).sort(),[201,422])
  assert.equal(race.filter(r=>r.headers['set-cookie']).length,1)
  assert.equal((await confirm(valid)).statusCode,422)
  now+=901000
  const duplicate = await issue()
  assert.deepEqual((await confirm(duplicate)).data,(await confirm(valid)).data)
  assert.equal((await request(url,'auth/login',proxy,{mobile,password})).statusCode,200)
})

test('hosted signup cannot claim a legacy unverified account with a valid code', async t=>{
  const fs = require('node:fs')
  const path = require('node:path')
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'signup-legacy-'))
  const file = path.join(dir,'test.sqlite')
  try {
    await t.test('preserve profile, original password and unverified state', async child=>{
      const local = await listen(child,undefined,undefined,file)
      const legacy = await request(local,'auth/register',{origin:local},account)
      assert.equal(legacy.data.account.mobileVerifiedAt,null)
      let code
      const url = await listen(child,hosted.PUBLIC_ORIGIN,{send:async (_,value)=>{code=value}},file)
      const changed = {...account,password:'replacement',model:'دیگر'}
      const start = await request(url,'auth/register',proxy,changed)
      assert.equal(start.statusCode,202)
      const result = await request(url,'auth/register/confirm',proxy,{
        mobile:account.mobile,challengeId:start.data.challengeId,code,
      })
      assert.equal(result.statusCode,422)
      assert.equal(result.headers['set-cookie'],undefined)
      const {mobile,password} = account
      const login = await request(url,'auth/login',proxy,{mobile,password})
      assert.deepEqual(login.data,legacy.data)
    })
  } finally {
    fs.rmSync(dir,{recursive:true,force:true})
  }
})

test('signup send limits include per-number quota and the trusted source IP',async t=>{
  let now = Date.now()
  const url = await listen(t,hosted.PUBLIC_ORIGIN,{now:()=>now,send:async()=>{}})
  for (let i=0;i<3;i++) {
    assert.equal((await request(url,'auth/register',proxy,account)).statusCode,202)
    now+=121000
  }
  assert.equal((await request(url,'auth/register',proxy,account)).statusCode,429)
  // Four attempts above plus sixteen throttled retries exhaust this IP's send window.
  for(let i=0;i<16;i++) {
    const response = await request(url,'auth/register',proxy,account)
    assert.equal(response.statusCode,429)
  }
  const other = {...account,mobile:'09120000001'}
  assert.equal((await request(url,'auth/register',proxy,other)).statusCode,429)
  assert.equal((await request(url,'auth/register',{...proxy,'x-real-ip':'192.0.2.21'},other)).statusCode,202)
})
