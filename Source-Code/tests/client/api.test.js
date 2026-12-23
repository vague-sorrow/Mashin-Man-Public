import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from '../../server.js'
import { createApi } from '../../storage.js'

const credentials = { mobile: '۰۹۱۲۰۰۰۰۰۰۰', password: ' test123 ' }
async function setup(t) {
  const server = createServer(':memory:')
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const origin = 'http://127.0.0.1:' + server.address().port
  let cookie = ''
  const send = async (path, options) => {
    assert.equal(options.cache, 'no-store')
    const response = await fetch(origin + path, {
      ...options, headers: { ...options.headers, origin, cookie },
    })
    cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie
    return response
  }
  const api = createApi(send)
  const me = await api('auth/register', 'POST', { ...credentials, model: 'سمند' })
  return { api:createApi(send,me.account.id,me.vehicle.id), me, send }
}

test('D01 Q13 Q28 session, profile, logout and reauthentication', async t => {
  const { api, me } = await setup(t)
  assert.deepEqual(await api('me'), me)
  assert.equal(me.vehicle.currentKm, null)
  await assert.rejects(api('me','PATCH',{ mobile: '1' }), { status:422 })
  await api('me','PATCH',{ city:'یزد' })
  await api('auth/logout','POST')
  await assert.rejects(api('me'), { status:401 })
  assert.equal((await api('auth/login','POST',credentials)).account.city,'یزد')
  await api('me','DELETE',{password:credentials.password})
  await assert.rejects(api('me'), { status:401 })
})

import { operations } from '../../client/operations.js'
class Store extends Map {
  getItem(key) { return this.get(key) }
  setItem(key,value) { this.set(key,value) }
  removeItem(key) { this.delete(key) }
}
const uuid = () => crypto.randomUUID()
function service() {
  return {
    id: uuid(), expectedVersion:null, expectedCurrentKm:null, pendingCurrentKm:null,
    date:'2024-03-20', serviceKm:60000, specialistId:null, newSpecialist:null, serviceLocation:null,
    parts:['engine_oil','oil_filter'].map(type => ({
      id:uuid(), type, noDueDate:type==='oil_filter', preserveInterval:false,
    })),
  }
}
test('D02 Q06 Q21 lost response, locked snapshot and account-scoped recovery', async t => {
  const { me, send, api } = await setup(t)
  const store = new Store()
  let lose = true
  const unreliable = createApi(async (...args) => {
    const response = await send(...args)
    if (lose) { lose = false; await response.text(); throw Error('offline') }
    return response
  },me.account.id,me.vehicle.id)
  const op = operations(unreliable, me.account.id, store,me.vehicle.id)
  const draft = service()
  const first = op.start('services','POST',draft)
  draft.serviceKm = 5
  await assert.rejects(op.retry())
  await assert.rejects(first,/offline/)
  assert.deepEqual([...store.values()].map(JSON.parse),[{operationId:op.pending,vehicleId:me.vehicle.id}])
  assert.throws(()=>operations(api,me.account.id,store,uuid()))
  assert.equal(operations(api,uuid(),store,me.vehicle.id).pending, undefined)
  await assert.rejects(op.start('services','POST',draft))
  const { result } = await op.retry()
  assert.equal(result.service.serviceKm,60000)
  assert.equal(result.service.parts[0].dueKm,65000)
  assert.equal((await api('services')).items.length,1)
  assert.equal(store.size,0)
})

test('Q21 Q22 unknown after reload stays blocked until cancellation', async t => {
  const { me, api } = await setup(t)
  const store = new Store()
  const draft = service()
  const op = operations(async () => {throw Error('offline')},me.account.id,store,me.vehicle.id)
  await assert.rejects(op.start('services','POST',draft))
  const next = operations(api,me.account.id,store,me.vehicle.id)
  const operationId = next.pending
  assert.equal((await next.check()).state,'unknown')
  await assert.rejects(next.start('services','POST',draft))
  assert.equal((await next.cancel()).state,'cancelled')
  await assert.rejects(api('services','POST',{...draft,operationId}),{status:409})
  assert.equal(store.size,0)
})

import { today, jalali, iso } from '../../client/domain.js'
test('D03–05 Q05 Q06 atomic mileage correction and stale patch', async t => {
  const { api, me } = await setup(t)
  const op = operations(api,me.account.id,new Store(),me.vehicle.id)
  const patch = (currentKm,expectedCurrentKm) => op.start('vehicle/mileage','PATCH',{ currentKm,expectedCurrentKm })
  await patch(60000,null)
  const data = {...service(),date:iso(jalali(today())),expectedCurrentKm:60000,serviceKm:64000,pendingCurrentKm:64200}
  await op.start('services','POST',data)
  await assert.rejects(patch(65000,60000),{status:409})
  await assert.rejects(patch(5,64200),{status:422})
  let last = 64200
  for (const [km,status] of [[68500,'near'],[69000,'due'],[69200,'overdue']]) {
    await patch(km,last)
    assert.equal((await api('dashboard')).dueParts.find(p=>p.type==='engine_oil').status,status)
    last = km
  }
})

import { receipt } from '../../client/receipt.js'
test('Q08 Q23 invalid upload leaves service intact and stale receipt versions cannot write', async t=>{
  const {api} = await setup(t)
  const {service:row} = await api('services','POST',{...service(),operationId:uuid()})
  const png = new Blob([Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQ7sAAAAASUVORK5CYII=',
    'base64')],{type:'image/png'})
  await assert.rejects(receipt(api,row,'PUT',new Blob(['x'],{type:'image/png'})))
  const saved = await receipt(api,row,'PUT',png)
  await assert.rejects(receipt(api,row,'DELETE'),{status:409})
  await assert.rejects(receipt(api,row,'PUT',png),{status:409})
  assert.deepEqual(await (await receipt(api,row,'GET')).bytes(),await png.bytes())
  await receipt(api,{...row,...saved},'DELETE')
  const {service:fresh} = await api('services/'+row.id)
  assert.equal(fresh.receiptVersion,2)
  assert.equal(fresh.version,row.version)
})

test('Q10 owner and vehicle binding covers reads, recovery and binary writes',async()=>{
  const owner = uuid(), vehicleId=uuid()
  const calls = []
  const api = createApi(async (path,options)=>{
    calls.push(options.headers)
    return new Response(null,{status:204})
  },owner,vehicleId)
  await api('me')
  await api('operations/'+uuid()+'/cancel','POST',{})
  await receipt(api,{id:uuid(),receiptVersion:2},'PUT',new Blob(['x']))
  assert.deepEqual(calls.map(h=>h['X-Expected-Owner']),[owner,owner,owner])
  assert.deepEqual(calls.map(h=>h['X-Vehicle-Id']),[vehicleId,vehicleId,vehicleId])
  assert.equal(calls[2]['X-Expected-Receipt-Version'],'2')
})

test('Q10 owner rejection is terminal even without a JSON response',async()=>{
  const api = createApi(async()=>new Response(null,{status:401}),uuid())
  await assert.rejects(api('dashboard'),{status:401})
})

test('mobile compatibility: API works without newer AbortSignal helpers and still cancels', async t => {
  const oldAny=AbortSignal.any, oldTimeout=AbortSignal.timeout
  t.after(()=>{ AbortSignal.any=oldAny; AbortSignal.timeout=oldTimeout })
  AbortSignal.any=undefined
  AbortSignal.timeout=undefined
  const parent=new AbortController()
  let called=0
  const api=createApi(async (_path,{signal})=>{
    called++
    if(signal.aborted) throw signal.reason
    return Response.json({error:{code:'unauthenticated',message:'Sign in'}},{status:401})
  })
  await assert.rejects(api('me','GET',undefined,{signal:parent.signal}),{status:401})
  assert.equal(called,1)
  const pending=createApi(async (_path,{signal})=>new Promise((_,reject)=>{
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true})
  }))
  const response=pending('me','GET',undefined,{signal:parent.signal})
  parent.abort()
  await assert.rejects(response)
})
