const test = require('node:test')
const assert = require('node:assert/strict')
const { createServer } = require('../../server')
const http = require('node:http')
const { buffer } = require('node:stream/consumers')

const account = { mobile: '09120000888', password: 'test only', model: 'test-car' }
const params = new URLSearchParams({term:'مکانیکی خودرو',lat:'36.29',lng:'59.61'})
const search = 'specialists/search?' + params
const geocode = 'specialists/geocode?' + new URLSearchParams({query:'مشهد'})
const point = {title:'مکانیکی نمونه',address:'نشانی نمونه',location:{x:59.61,y:36.29},poiHash:'hash-one',verified_details_available:true}
const expected = {name:'مکانیکی نمونه',address:'نشانی نمونه',lat:36.29,lng:59.61,neshanId:'hash-one',poiHash:'hash-one',verifiedDetailsAvailable:true}
function rpc(id,result,headers={}) {
  return new Response(JSON.stringify({jsonrpc:'2.0',id,result}),{headers:{'content-type':'application/json',...headers}})
}
async function setup(t, options) {
  const server=createServer(':memory:',undefined,undefined,undefined,options)
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>new Promise(resolve=>server.close(resolve)))
  const origin='http://127.0.0.1:'+server.address().port
  let cookie=''
  return async (path, status, body) => {
    const raw=await new Promise((resolve,reject)=>{
      const headers={origin,cookie,'content-type':'application/json'}
      http.request(origin+'/api/'+path,{method:body?'POST':'GET',headers},resolve).on('error',reject).end(JSON.stringify(body))
    })
    assert.equal(raw.statusCode,status, path)
    if(raw.headers['set-cookie'])cookie=raw.headers['set-cookie'][0].split(';')[0]
    return JSON.parse(await buffer(raw))
  }
}
function fake({response,fail=false,sse=false}={}) {
  const calls=[]
  const fetch=async (url,req)=>{
    const body=req.body?JSON.parse(req.body):null
    calls.push({url,method:req.method,headers:req.headers,body})
    assert.equal(url,'https://api.neshan.org/mcp')
    assert.equal(req.headers['Api-Key'],'fixture-api-key')
    assert.equal(req.redirect,'error')
    if(req.method==='DELETE')return new Response(null,{status:204})
    assert.ok(req.signal instanceof AbortSignal)
    if(body.method==='initialize') return rpc(body.id,{protocolVersion:'2025-06-18',capabilities:{tools:{}}},{'mcp-session-id':'fixture-session'})
    assert.equal(req.headers['Mcp-Session-Id'],'fixture-session')
    assert.equal(req.headers['MCP-Protocol-Version'],'2025-06-18')
    if(body.method==='notifications/initialized') return new Response(null,{status:202})
    if(fail) throw Error('fixture-api-key rejected')
    const result=response ?? (body.params.name==='neshan_search' ? {items:[point,point,{title:'unsafe',location:{x:500,y:2}},{title:'بدون جزئیات',address:'نمونه',location:{x:59.6,y:36.2},phone:'not returned'}]} : {location:{x:59.6,y:36.3}})
    if (!sse) return rpc(body.id,{content:[{type:'text',text:JSON.stringify(result)}]})
    return new Response('event: message\ndata: '+JSON.stringify({jsonrpc:'2.0',id:body.id,result:{structuredContent:result}})+'\n\n',{headers:{'content-type':'text/event-stream'}})
  }
  return {fetch,calls}
}

test('Neshan remains disabled without a key, and requires authentication first',async t=>{
  const api=await setup(t,{apiKey:'',fetch:()=>assert.fail('provider called without key')})
  await api(search,401)
  await api('auth/register',201,account)
  await api(search,503)
  await api(geocode,503)
  assert.deepEqual(await api('specialists',200),{items:[]})
})

test('Neshan MCP search validates, normalizes, deduplicates and never forwards user/account secrets',async t=>{
  const f=fake()
  const api=await setup(t,{apiKey:'fixture-api-key',fetch:f.fetch})
  await api('auth/register',201,account)
  for(const path of ['specialists/search','specialists/search?term=x&lat=90.1&lng=59','specialists/search?term=x&lat=36&lat=37&lng=59','specialists/search?term=x&lat=36&lng=59&mobile=x','specialists/geocode?query=','specialists/geocode?query='+('x'.repeat(121))]) await api(path,422)
  assert.equal(f.calls.length,0)
  const result=await api(search,200)
  assert.deepEqual(result.items,[expected,{name:'بدون جزئیات',address:'نمونه',lat:36.2,lng:59.6,neshanId:null,poiHash:null,verifiedDetailsAvailable:false}])
  const call=f.calls.find(c=>c.body?.method==='tools/call')
  assert.deepEqual(call.body.params,{name:'neshan_search',arguments:{term:'مکانیکی خودرو',lat:36.29,lng:59.61}})
  assert.ok(!JSON.stringify(result).includes('fixture-api-key'))
  assert.ok(!JSON.stringify(f.calls.map(c=>c.body)).includes(account.mobile))
  assert.ok(f.calls.some(c=>c.method==='DELETE'))
  const areas=await api(geocode,200)
  assert.deepEqual(areas.items,[{name:'مشهد',address:null,lat:36.3,lng:59.6,neshanId:null,poiHash:null,verifiedDetailsAvailable:false}])
  assert.deepEqual(f.calls.filter(c=>c.body?.method==='tools/call').at(-1).body.params,{name:'neshan_geocode',arguments:{address:'مشهد'}})
})

test('Neshan parses SSE and handles empty or upstream failure without leaking raw data',async t=>{
  const f=fake({sse:true,response:{items:[]}})
  const api=await setup(t,{apiKey:'fixture-api-key',fetch:f.fetch})
  await api('auth/register',201,account)
  assert.deepEqual(await api(search,200),{items:[]})
  const bad=fake({fail:true})
  const errorApi=await setup(t,{apiKey:'fixture-api-key',fetch:bad.fetch})
  await errorApi('auth/register',201,account)
  const error=await errorApi(search,503)
  assert.equal(error.error.code,'integration_unavailable')
  assert.ok(!JSON.stringify(error).includes('fixture-api-key'))
  const malformed=fake({response:{unexpected:true}})
  const malformedApi=await setup(t,{apiKey:'fixture-api-key',fetch:malformed.fetch})
  await malformedApi('auth/register',201,account)
  await malformedApi(search,503)
})

test('Neshan rate limit rejects excess requests before calling provider',async t=>{
  const f=fake({response:{items:[]}})
  const api=await setup(t,{apiKey:'fixture-api-key',fetch:f.fetch,ownerLimit:2})
  await api('auth/register',201,account)
  const freeSearch='specialists/search?' + new URLSearchParams({term:'نام مرکز نمونه',lat:'36.29',lng:'59.61'})
  await api(freeSearch,200)
  await api(freeSearch,200)
  await api(freeSearch,429)
  assert.equal(f.calls.filter(c=>c.body?.method==='tools/call').length,2)
})



test('Neshan retries a known category with its documented alternative only when empty',async t=>{
  const f=fake({response:{items:[]}})
  const api=await setup(t,{apiKey:'fixture-api-key',fetch:f.fetch})
  await api('auth/register',201,account)
  assert.deepEqual(await api(search,200),{items:[]})
  assert.deepEqual(f.calls.filter(c=>c.body?.method==='tools/call').map(c=>c.body.params.arguments.term),['مکانیکی خودرو','تعمیرگاه خودرو'])
})

test('Neshan blocks oversized payloads and honors the upstream deadline',async t=>{
  const large=fake({response:{items:[],extra:'x'.repeat(530000)}})
  const api=await setup(t,{apiKey:'fixture-api-key',fetch:large.fetch})
  await api('auth/register',201,account)
  await api(search,503)
  let aborted=false
  const f=fake()
  const stalled=async (url,req)=>{
    if(req.method==='POST' && JSON.parse(req.body).method==='tools/call'){
      return new Promise((resolve,reject)=>req.signal.addEventListener('abort',()=>{
        aborted=true
        reject(req.signal.reason)
      },{once:true}))
    }
    return f.fetch(url,req)
  }
  const slow=await setup(t,{apiKey:'fixture-api-key',fetch:stalled,timeoutMs:40})
  await slow('auth/register',201,account)
  await slow(search,503)
  assert.equal(aborted,true)
})

test('Neshan geocode accepts provider top-level latitude and longitude',async t=>{
  const f=fake({response:{latitude:36.3,longitude:59.6}})
  const api=await setup(t,{apiKey:'fixture-api-key',fetch:f.fetch})
  await api('auth/register',201,account)
  const data=await api(geocode,200)
  assert.deepEqual(data.items,[{name:'مشهد',address:null,lat:36.3,lng:59.6,neshanId:null,poiHash:null,verifiedDetailsAvailable:false}])
})
