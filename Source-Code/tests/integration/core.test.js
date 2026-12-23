const test = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID: uuid } = require('node:crypto')
const { mkdtempSync, rmSync } = require('node:fs')
const { join } = require('node:path')
const { createServer } = require('../../server')
const http = require('node:http')
const { buffer } = require('node:stream/consumers')

// OS-assigned loopback ports can be on fetch's browser port blocklist.
async function localRequest(url, { method = 'GET', headers, body } = {}) {
  if (body !== undefined) headers = { ...headers, 'content-length': Buffer.byteLength(body) }
  const res = await new Promise((resolve, reject) => {
    http.request(url, { method, headers }, resolve).on('error', reject).end(body)
  })
  const bytes = await buffer(res)
  return new Response(res.statusCode === 204 ? null : bytes, {
    status: res.statusCode,
    headers: res.headers,
  })
}

async function setup(t, otp) {
  const dir = mkdtempSync(join(require('node:os').tmpdir(), 'mashin-'))
  const servers = []
  t.after(async () => {
    for (const close of servers) await close()
    rmSync(dir, { recursive: true, force: true })
  })
  const file = join(dir, 'test.sqlite')
  async function start() {
    const server = createServer(file, dir, undefined, otp)
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const close = () => new Promise((resolve) => server.close(resolve))
    servers.push(close)
    const origin = 'http://127.0.0.1:' + server.address().port
    function client() {
      let cookie = ''
      let vehicleId
      const scoped = (method, path) =>
        /^(dashboard|services(?:\/|$)|vehicle\/mileage$|operations\/)/.test(path) ||
        (method === 'GET' && /^specialists(?:\/[a-f0-9-]{36})?$/i.test(path))
      const requestHeaders = (method, path, extra) => {
        const headers = { origin, cookie, 'content-type': 'application/json',
          ...(scoped(method, path) && vehicleId ? { 'x-vehicle-id': vehicleId } : {}), ...extra }
        for (const key of Object.keys(headers)) if (headers[key] === undefined) delete headers[key]
        return headers
      }
      const request = async (route, body, status = 200, extra = {}) => {
        const [method, path] = route.split(' ')
        const res = await localRequest(origin + '/api/' + path, {
          method,
          headers: requestHeaders(method, path, extra),
          body: Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body),
        })
        if (res.headers.get('content-type')?.startsWith('image/')) {
          assert.equal(res.status, status)
          assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
          assert.equal(res.headers.get('cache-control'), 'no-store')
          return Buffer.from(await res.arrayBuffer())
        }
        const data = res.status === 204 ? null : await res.json()
        if (Array.isArray(status)) assert.ok(status.includes(res.status), JSON.stringify(data))
        else assert.equal(res.status, status, JSON.stringify(data))
        assert.equal(res.headers.get('cache-control'), 'no-store')
        if (status >= 400) assert.ok(data.error.code && data.error.message)
        const header = res.headers.get('set-cookie')
        if (header) {
          assert.match(header, /HttpOnly.*SameSite=Strict/i)
          if (status !== 204) cookie = header.split(';')[0]
        }
        if (data?.account && Object.hasOwn(data, 'vehicle')) vehicleId = data.vehicle?.id
        return data
      }
      request.select = id => { vehicleId = id }
      request.dropResponse = (path, body) =>
        new Promise((resolve, reject) => {
          const req = http.request(
            origin + '/api/' + path,
            {
              method: 'POST',
              headers: requestHeaders('POST', path, {}),
            },
            (res) => {
              res.destroy()
              resolve(res.statusCode)
            },
          )
          req.on('error', reject)
          req.end(JSON.stringify(body))
        })
      return request
    }
    return { client, api: client(), close, start, file, origin, dir }
  }
  return start()
}
const login = { mobile: '۰۹۱۲۰۰۰۰۰۰۰', password: ' test123 ' }
const account = { ...login, model: 'سمند' }
test('D01 Q28 Q29 account survives restart and logout revokes it', async (t) => {
  const { api, close, start } = await setup(t)
  await api('GET me', undefined, 401)
  await api('POST auth/register', '{', 400)
  await api('POST auth/register', { ...account, ownerId: uuid() }, 422)
  const me = await api('POST auth/register', account, 201)
  assert.deepEqual(me, {
    account: {
      id: me.account.id,
      mobile: '+989120000000',
      mobileVerifiedAt: null,
      name: null,
      lastName: null,
      city: null,
    },
    vehicle: { id: me.vehicle.id, model: 'سمند', year: null, currentKm: null },
    vehicles: [me.vehicle],
  })
  assert.deepEqual(await api('GET me'), me)
  await api('POST auth/logout', undefined, 204)
  await api('GET me', undefined, 401)
  await close()
  const next = (await start()).api
  await next('POST auth/login', { ...login, password: 'badpass1' }, 401)
  assert.deepEqual(await next('POST auth/login', login), me)
})
test('D03 Q06 Q21 Q22 mileage, conflict, replay and cancellation', async (t) => {
  const { api } = await setup(t)
  await api('POST auth/register', account, 201)
  const body = { operationId: uuid(), expectedCurrentKm: null, currentKm: 0 }
  const patch = 'PATCH vehicle/mileage'
  const result = await api(patch, body)
  assert.deepEqual(result, { operationId: body.operationId, currentKm: 0 })
  assert.deepEqual(await api(patch, body), result)
  await api(patch, { ...body, currentKm: 1 }, 409)
  await api(patch, { ...body, operationId: uuid() }, 409)
  const path = 'operations/' + body.operationId
  assert.deepEqual(await api('POST ' + path + '/cancel'), {
    state: 'succeeded',
    operationId: body.operationId,
    result,
  })
  body.operationId = uuid()
  assert.equal((await api('GET operations/' + body.operationId)).state, 'unknown')
  await api('POST operations/' + body.operationId + '/cancel')
  assert.equal((await api(patch, body, 409)).error.code, 'operation_cancelled')
})
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran' }).format(new Date())
function visit(date = '2020-01-01', serviceKm = 60000) {
  return {
    operationId: uuid(),
    id: uuid(),
    date,
    serviceKm,
    expectedVersion: null,
    expectedCurrentKm: null,
    pendingCurrentKm: null,
    specialistId: null,
    newSpecialist: null,
    serviceLocation: null,
    parts: ['engine_oil', 'oil_filter'].map((type) => ({
      id: uuid(),
      type,
      brand: null,
      customName: null,
      intervalKm: null,
      price: 0,
      noDueDate: false,
      preserveInterval: false,
    })),
  }
}
test('D02–D07 Q04 Q06 Q10 save, read, replay, isolation and due boundaries', async (t) => {
  const { api, client } = await setup(t)
  await api('POST auth/register', account, 201)
  const b = visit()
  const saved = await api('POST services', b, 201)
  const dashboard = () => api('GET dashboard')
  assert.deepEqual(
    (await dashboard()).dueParts.map((p) => p.status),
    ['unknown_mileage', 'no_due'],
  )
  assert.deepEqual((await api('GET services')).items, [saved.service])
  assert.equal(saved.service.parts[0].intervalSource, 'sample')
  assert.equal(saved.service.parts[0].dueKm, 65000)
  let expectedCurrentKm = null
  for (const [currentKm, status] of [
    [64200, 'remaining'],
    [64500, 'near'],
    [65000, 'due'],
    [65200, 'overdue'],
  ]) {
    await api('PATCH vehicle/mileage', { currentKm, expectedCurrentKm, operationId: uuid() })
    assert.equal((await dashboard()).dueParts[0].status, status)
    expectedCurrentKm = currentKm
  }
  assert.deepEqual(await api('POST services', b, 201), saved)
  const fresh = visit(today(), 65200)
  fresh.parts[0].intervalKm = 4000
  fresh.expectedCurrentKm = 65200
  const second = await api('POST services', fresh, 201)
  const home = await dashboard()
  assert.equal(home.dueParts[0].remainingKm, 4000)
  assert.equal(home.dueParts[0].intervalSource, 'owner')
  assert.deepEqual(home.recentServices, [second.service, saved.service])
  const detail = 'GET services/' + b.id
  assert.deepEqual(await api(detail), { service: saved.service })
  const other = client()
  await other('POST auth/register', { ...account, mobile: '09120000001' }, 201)
  await other(detail, undefined, 404)
  assert.deepEqual(await other('GET services'), { items: [] })
  assert.equal((await other('GET operations/' + b.operationId)).state, 'unknown')
})
test('Q02 Q05 Q12 Q16 Q20 rollback after first part and validate history', async (t) => {
  const { api } = await setup(t)
  await api('POST auth/register', { ...account, currentKm: 60000 }, 201)
  const old = visit()
  await api('POST services', old, 201)
  const b = {
    ...visit(today(), 64000),
    pendingCurrentKm: 64200,
    expectedCurrentKm: 60000,
    newSpecialist: { id: uuid(), name: 'نمونه' },
  }
  const post = 'POST services'
  const second = b.parts[1].id
  b.parts[1].id = old.parts[1].id
  await api(post, b, 409)
  assert.equal((await api('GET me')).vehicle.currentKm, 60000)
  assert.equal((await api('GET services')).items.length, 1)
  assert.equal((await api('GET operations/' + b.operationId)).state, 'unknown')
  b.parts[1].id = second
  const saved = await api(post, b, 201)
  assert.equal(saved.currentKm, 64200)
  assert.equal(saved.service.specialistName, 'نمونه')
  await api(
    'PATCH vehicle/mileage',
    { currentKm: 63000, expectedCurrentKm: 64200, operationId: uuid() },
    422,
  )
  const order = await api(post, visit('2019-01-01', 60001), 422)
  assert.equal(order.errors[0].code, 'mileage_order')
  const duplicate = visit()
  duplicate.parts[0].type = 'air_filter'
  Object.assign(duplicate.parts[1], { type: 'other', customName: 'فيلتر‌هوا' })
  assert.deepEqual(
    (await api(post, duplicate, 422)).errors.map((e) => e.partId),
    duplicate.parts.map((p) => p.id),
  )
  await api(post, { ...visit(), parts: Array(31).fill(b.parts[0]) }, 422)
  await api(post, { ...visit(), serviceLocation: 'a'.repeat(131072) }, 413)
  await api(post, visit('2021-02-29'), 422)
})
test('Q28 profile update validates writable fields and origin', async (t) => {
  const { api } = await setup(t)
  await api('POST auth/register', account, 201)
  await api('PATCH me', { currentKm: 42 }, 422)
  await api('PATCH me', { name: 'نمونه' }, 400, { origin: 'https://example.com' })
  const id = (await api('GET me')).vehicle.id
  await api('PATCH me', { year: 1402 }, 422)
  await api('PATCH vehicles/' + id, { year: 1402 })
  assert.equal((await api('GET me')).account.lastName,null)
  const updated = await api('PATCH me', { city: 'تهران',name:'علی',lastName:'آزمایشی' })
  assert.equal(updated.account.lastName,'آزمایشی')
  assert.equal(updated.account.name,'علی')
  await api('PATCH me',{lastName:5},422)
  assert.equal(updated.vehicle.year, 1402)
  assert.equal(updated.account.city, 'تهران')
  assert.deepEqual(updated, await api('GET me'))
})
test('Q07 Q28 Q29 private paths, strict payload and tied history', async (t) => {
  const { api } = await setup(t)
  await api('GET ../server.js', undefined, 404)
  await api('POST auth/register', account, 201)
  const a = visit()
  a.parts[0].noDueDate = true
  const post = 'POST services'
  await api(post, { ...a, expectedCurrentKm: 'bad' }, 422)
  await api(post, a, 201)
  assert.equal((await api('GET dashboard')).dueParts[0].status, 'no_due')
  const b = visit()
  await api(post, b, 201)
  await api(post, visit('2019-01-01', 20000), 201)
  const home = await api('GET dashboard')
  assert.deepEqual(
    home.recentServices.map((s) => s.id),
    [b.id, a.id],
  )
  assert.equal(home.dueParts[0].latestServiceId, b.id)
})
test('D08 Q20 Q24 edit preserves sample and order, delete redacts replay and restores history', async (t) => {
  const { api, client } = await setup(t)
  await api('POST auth/register', account, 201)
  const first = visit(),
    b = visit('2021-01-01', 61000)
  await api('POST services', first, 201)
  const { service } = await api('POST services', b, 201)
  const edit = { ...structuredClone(b), operationId: uuid(), expectedVersion: 1, serviceKm: 62000 }
  Object.assign(edit.parts[0], { intervalKm: 5000, preserveInterval: true })
  const path = ' services/' + b.id
  const other = client()
  await other('POST auth/register', { ...account, mobile: '09120000001' }, 201)
  await other('PUT' + path, edit, 404)
  const changed = await api('PUT' + path, edit)
  assert.equal(changed.service.createdOrder, service.createdOrder)
  assert.equal(changed.service.version, 2)
  assert.equal(changed.service.parts[0].intervalSource, 'sample')
  assert.equal(changed.service.parts[0].dueKm, 67000)
  await api('PUT' + path, { ...edit, operationId: uuid() }, 409)
  edit.parts[0].intervalKm = 1
  await api('PUT' + path, { ...edit, operationId: uuid(), expectedVersion: 2 }, 422)
  const del = { operationId: uuid(), expectedVersion: 2 }
  await other('DELETE' + path, del, 404)
  await api('DELETE' + path, del)
  assert.deepEqual(await api('POST services', b, 201), {
    id: b.id,
    operationId: b.operationId,
    deleted: true,
  })
  assert.deepEqual((await api('GET operations/' + edit.operationId)).result, {
    id: b.id,
    operationId: edit.operationId,
    deleted: true,
  })
  assert.equal((await api('GET dashboard')).dueParts[0].latestServiceId, first.id)
})
test('Q08 Q23 Q24 private receipt, limits, stale writes and monotonic deletion', async (t) => {
  const { api, client } = await setup(t)
  await api('POST auth/register', account, 201)
  const b = visit()
  await api('POST services', b, 201)
  const path = ' services/' + b.id + '/receipt'
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQ7sAAAAASUVORK5CYII=',
    'base64',
  )
  const h = (v) => ({ 'content-type': 'image/png', 'X-Expected-Receipt-Version': String(v) })
  await api('PUT' + path, png, 422, { 'content-type': 'image/png' })
  await api('PUT' + path, Buffer.from('fake'), 415, h(0))
  await api('PUT' + path, Buffer.alloc(2097153), 413, h(0))
  assert.deepEqual(await api('PUT' + path, png, 200, h(0)), { hasReceipt: true, receiptVersion: 1 })
  assert.deepEqual(await api('GET' + path), png)
  const other = client()
  await other('POST auth/register', { ...account, mobile: '09120000001' }, 201)
  await other('GET' + path, undefined, 404)
  await other('PUT' + path, png, 404, h(1))
  await other('DELETE' + path, undefined, 404, h(1))
  await api('PUT' + path, png, 200, h(1))
  assert.equal((await api('PUT' + path, png, 409, h(1))).error.code, 'receipt_version_conflict')
  await api('DELETE' + path, undefined, 409, h(1))
  const detail = async () => (await api('GET services/' + b.id)).service
  assert.equal((await detail()).hasReceipt, true)
  for (let v of [2, 3])
    assert.deepEqual(await api('DELETE' + path, undefined, 200, h(v)), {
      hasReceipt: false,
      receiptVersion: 3,
    })
  await api('DELETE' + path, undefined, 409, h(2))
  await api('GET' + path, undefined, 404)
  assert.equal((await detail()).receiptVersion, 3)
  assert.equal((await detail()).version, 1)
})
test('Q12 Q15 Q19 Q30 specialists are isolated, count visits and cannot be resurrected', async (t) => {
  const { api, client } = await setup(t)
  await api('POST auth/register', account, 201)
  const s = { id: uuid(), name: 'نمونه', phone: '021' }
  const path = ' specialists/' + s.id
  const post = 'POST specialists'
  const created = await api(post, s, 201)
  assert.deepEqual(await api(post, s), created)
  await api(post, { ...s, name: 'دیگر' }, 409)
  const b = { ...visit(), specialistId: s.id }
  await api('POST services', b, 201)
  const other = client()
  await other('POST auth/register', { ...account, mobile: '09120000001' }, 201)
  await other('GET' + path, undefined, 404)
  await other('PATCH' + path, { name: 'تست' }, 404)
  await other('DELETE' + path, undefined, 404)
  assert.equal((await api('GET specialists')).items[0].visitCount, 1)
  assert.equal((await api('GET' + path)).visits[0].id, b.id)
  assert.equal((await api('PATCH' + path, { name: 'جدید' })).specialist.name, 'جدید')
  await api('DELETE' + path, undefined, 204)
  assert.equal((await api(post, s, 409)).error.code, 'specialist_deleted')
  await api('POST services', { ...visit(), newSpecialist: s }, 409)
  const { service } = await api('GET services/' + b.id)
  assert.equal(service.specialistId, null)
  assert.equal(service.specialistName, s.name)
  for (const action of ['search', 'geocode'])
    assert.equal(
      (await api('GET specialists/' + action, undefined, 503)).error.code,
      'integration_unavailable',
    )
})
test('Q13 delete account requires password, clears history and revokes every session', async (t) => {
  const { api, client } = await setup(t)
  await api('POST auth/register', account, 201)
  const second = client()
  await second('POST auth/login', login)
  const b = { ...visit(), newSpecialist: { id: uuid(), name: 'نمونه' } }
  await api('POST services', b, 201)
  await api('DELETE me', {}, 422)
  await api('DELETE me', { password: 'badpassword' }, 401)
  assert.equal((await second('GET services')).items.length, 1)
  await api('DELETE me', { password: login.password }, 204)
  for (const session of [api, second]) await session('GET me', undefined, 401)
  await api('POST auth/login', login, 401)
  await api('POST auth/register', account, 201)
  assert.deepEqual((await api('GET services')).items, [])
  assert.deepEqual((await api('GET specialists')).items, [])
  assert.equal((await api('GET operations/' + b.operationId)).state, 'unknown')
  await api('POST services', b, 201)
})
test('Q29 only public shell and asset types are served', async (t) => {
  const { origin, dir } = await setup(t)
  const { mkdirSync, writeFileSync } = require('node:fs')
  mkdirSync(join(dir, 'assets'))
  for (const name of [
    'index.html',
    'app.js',
    'style.css',
    'storage.js',
    'assets/آزمون.svg',
    'assets/private.sqlite',
    'server.js',
    '.env',
  ]) {
    writeFileSync(join(dir, name), name)
  }
  for (const name of ['', 'index.html', 'app.js', 'style.css', 'storage.js', 'assets/آزمون.svg']) {
    const res = await localRequest(origin + '/' + name)
    assert.equal(res.status, 200)
    assert.equal(await res.text(), name || 'index.html')
  }
  for (const name of [
    'server.js',
    'test.sqlite',
    '.env',
    'assets/private.sqlite',
    'assets/%2e%2e%2fserver.js',
    'assets/..%5cserver.js',
    'assets/missing.png',
  ]) {
    assert.equal((await localRequest(origin + '/' + name)).status, 404)
  }
})
test('Q22 mixed case UUID cancellation and lookups', async (t) => {
  const { api } = await setup(t)
  await api('POST auth/register', account, 201)
  const b = visit()
  await api('POST operations/' + b.operationId.toUpperCase() + '/cancel')
  assert.equal((await api('POST services', b, 409)).error.code, 'operation_cancelled')
  b.operationId = uuid()
  const upper = JSON.parse(JSON.stringify(b), (k, v) =>
    ['id', 'operationId'].includes(k) ? v.toUpperCase() : v,
  )
  const saved = await api('POST services', upper, 201)
  assert.equal(saved.id, b.id)
  assert.equal(saved.service.parts[0].id, b.parts[0].id)
  assert.deepEqual(await api('POST services', b, 201), saved)
  assert.deepEqual((await api('GET services/' + upper.id)).service, saved.service)
})
for (const kind of ['service', 'part', 'specialist'])
  test('Q10 foreign ' + kind + ' collision', async (t) => {
    const { api, client } = await setup(t)
    await api('POST auth/register', account, 201)
    const b = { ...visit(), newSpecialist: { id: uuid(), name: 'نمونه' } }
    await api('POST services', b, 201)
    const other = client()
    await other('POST auth/register', { ...account, mobile: '09120000001' }, 201)
    const attempted = visit()
    if (kind === 'service') attempted.id = b.id
    if (kind === 'part') attempted.parts[1].id = b.parts[1].id
    if (kind === 'specialist') attempted.newSpecialist = b.newSpecialist
    await other('POST services', attempted, 404)
    assert.deepEqual((await other('GET services')).items, [])
  })
test('Q06 overflowing JSON cannot replay null', async (t) => {
  const { api } = await setup(t)
  await api('POST auth/register', account, 201)
  const b = visit()
  await api('POST services', b, 201)
  await api('POST services', JSON.stringify(b).replace('"intervalKm":null', '"intervalKm":1e400'), 422)
})
test('Q02 all duplicate rows and repeated ids', async (t) => {
  const { api } = await setup(t)
  await api('POST auth/register', account, 201)
  const b = visit()
  b.parts[1].id = b.parts[0].id
  await api('POST services', b, 422)
  b.parts = Array.from({ length: 3 }, () => ({ ...b.parts[0], id: uuid() }))
  assert.deepEqual(
    (await api('POST services', b, 422)).errors.map((e) => e.partId),
    b.parts.map((p) => p.id),
  )
})
test('Q05 exact mileage correction message', async (t) => {
  const { api } = await setup(t)
  await api('POST auth/register', { ...account, currentKm: 100 }, 201)
  assert.equal(
    (await api('POST services', visit(), 422)).errors[0].message,
    'کیلومتر فعلی خودرو ی شما از کیلومتر این سرویس کمتر است.  کیلومتر خودرو ی خود یا اطلاعات سرویس را اصلاح کنید.',
  )
})
test('Q06 Q22 Q29 discard HTTP responses after commit, reopen file and retry', async (t) => {
  const { api, start, close } = await setup(t)
  await api('POST auth/register', account, 201)
  const b = visit()
  assert.equal(await api.dropResponse('services', b), 201)
  const cancel = visit()
  const path = 'operations/' + cancel.operationId + '/cancel'
  assert.equal(await api.dropResponse(path, {}), 200)
  await close()
  const next = (await start()).api
  await next('POST auth/login', login)
  const saved = await next('POST services', b, 201)
  assert.deepEqual((await next('GET services')).items, [saved.service])
  assert.deepEqual((await next('POST operations/' + b.operationId + '/cancel')).result, saved)
  assert.equal((await next('POST ' + path)).state, 'cancelled')
  assert.equal((await next('POST services', cancel, 409)).error.code, 'operation_cancelled')
})
test('Q22 concurrent cancel and create agree with durable state', async (t) => {
  const { api } = await setup(t)
  await api('POST auth/register', account, 201)
  for (const cancelFirst of [true, false]) {
    const b = visit()
    const path = 'operations/' + b.operationId
    const save = () => api('POST services', b, [201, 409])
    const cancel = () => api('POST ' + path + '/cancel')
    const results = await Promise.all((cancelFirst ? [cancel, save] : [save, cancel]).map((fn) => fn()))
    const [saved, cancelled] = cancelFirst ? results.reverse() : results
    const state = await api('GET ' + path)
    assert.deepEqual(cancelled, state)
    const items = (await api('GET services')).items.filter((s) => s.id === b.id)
    if (state.state === 'cancelled') {
      assert.equal(saved.error.code, 'operation_cancelled')
      assert.equal(items.length, 0)
    } else {
      assert.equal(state.state, 'succeeded')
      assert.deepEqual(saved, state.result)
      assert.deepEqual(items, [saved.service])
    }
  }
})
test('Q20 inclusive boundaries on create and edit, same-day values unconstrained', async (t) => {
  const { api } = await setup(t)
  await api('POST auth/register', { ...account, currentKm: 70000 }, 201)
  const post = 'POST services'
  await api(post, visit(), 201)
  await api(post, visit('2020-01-03', 65000), 201)
  const day = '2020-01-02'
  for (const km of [59999, 65001])
    assert.equal((await api(post, visit(day, km), 422)).errors[0].code, 'mileage_order')
  const b = visit(day, 60000)
  const { service } = await api(post, b, 201)
  await api(post, visit(day, 65000), 201)
  const path = ' services/' + b.id
  const edit = (km) => ({ ...b, operationId: uuid(), expectedVersion: 1, serviceKm: km })
  for (const km of [59999, 65001])
    assert.equal((await api('PUT' + path, edit(km), 422)).errors[0].code, 'mileage_order')
  assert.deepEqual((await api('GET' + path)).service, service)
  assert.equal((await api('PUT' + path, edit(65000))).service.serviceKm, 65000)
  await api('PUT' + path, { ...edit(60000), expectedVersion: 2 })
})
test('Q29 migrate legacy uppercase keys and cancellation without losing history', async (t) => {
  const { api, file, start, close } = await setup(t)
  await api('POST auth/register', account, 201)
  const b = visit()
  await api('POST services', b, 201)
  const cancelled = visit()
  await api('POST operations/' + cancelled.operationId + '/cancel')
  await close()
  const db = new (require('node:sqlite').DatabaseSync)(file)
  const legacy = { ...b, operationId: b.operationId.toUpperCase() }
  const keys = [...new Set([...Object.keys(b), ...Object.keys(b.parts[0])])].sort()
  const digest = require('node:crypto')
    .createHash('sha256')
    .update(JSON.stringify(['POST /api/services', legacy], keys))
    .digest('hex')
  try {
    db.exec(`BEGIN; PRAGMA defer_foreign_keys=ON;
   UPDATE services SET id=upper(id);
   UPDATE service_parts SET id=upper(id),serviceId=upper(serviceId);
   ALTER TABLE operations DROP COLUMN vehicleId;
   UPDATE operations SET operationId=upper(operationId),targetServiceId=upper(targetServiceId);
   DROP TABLE receipts; DROP TABLE deleted_specialist_ids; DROP TABLE sms_budget; DROP TABLE otp_delivery_limits;
   PRAGMA user_version=1; COMMIT;`)
    db.prepare("UPDATE operations SET requestHash=? WHERE state='succeeded'").run(digest)
  } finally {
    db.close()
  }
  const next = (await start()).api
  await next('POST auth/login', login)
  assert.equal((await next('POST services', cancelled, 409)).error.code, 'operation_cancelled')
  const { service } = await next('GET services/' + b.id)
  assert.equal(service.parts[0].id, b.parts[0].id)
  assert.deepEqual((await next('POST services', legacy, 201)).service, service)
  assert.deepEqual((await next('POST services', b, 201)).service, service)
})
test('Q29 UUID collision preserves both successful and cancelled operations and schema version', async (t) => {
  const { api, file, close } = await setup(t)
  await api('POST auth/register', account, 201)
  const b = { ...visit(), operationId: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa' }
  await api('POST services', b, 201)
  await close()
  const db = new (require('node:sqlite').DatabaseSync)(file)
  try {
    db.exec(`ALTER TABLE operations DROP COLUMN vehicleId;
    INSERT INTO operations(ownerId,operationId,state)
    SELECT ownerId,upper(operationId),'cancelled' FROM operations;
    DROP TABLE receipts; DROP TABLE deleted_specialist_ids; DROP TABLE sms_budget; DROP TABLE otp_delivery_limits; PRAGMA user_version=1;`)
    const snapshot = () => db.prepare('SELECT * FROM operations ORDER BY operationId').all()
    const before = snapshot()
    assert.deepEqual(
      before.map((r) => r.state),
      ['cancelled', 'succeeded'],
    )
    assert.throws(() => createServer(file), /UUID case collision.*operations.*rolled back/i)
    assert.deepEqual(snapshot(), before)
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1)
    assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='receipts'").get().n, 0)
  } finally {
    db.close()
  }
})
// Synthetic 2x2 RGB fixtures encoded and decoded with Pillow 13.
const samples = {
  png: 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR42mNkYPjPwMDAxMDAwMDAAAALHwEDmlnfSQAAAABJRU5ErkJggg==',
  jpeg: '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABQf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCOALiMf//Z',
  webp: 'UklGRjoAAABXRUJQVlA4IC4AAACQAQCdASoCAAIAAUAmJaACdLoAA5gA/vtV4/+lwf/S4P/pcH/pcH8bss4bpAAA',
}
for (const [format, length] of Object.entries({ png: 8, jpeg: 3, webp: 12 })) {
  test(
    'Q08 ' + format + ' rejects truncated replacements without changing receipt or version',
    async (t) => {
      const { api } = await setup(t)
      await api('POST auth/register', account, 201)
      const b = visit()
      await api('POST services', b, 201)
      const path = ' services/' + b.id + '/receipt'
      const h = (v) => ({ 'content-type': 'image/' + format, 'X-Expected-Receipt-Version': String(v) })
      const valid = Buffer.from(samples[format], 'base64')
      assert.deepEqual(await api('PUT' + path, valid, 200, h(0)), {
        hasReceipt: true,
        receiptVersion: 1,
      })
      for (const invalid of [valid.subarray(0, length), valid.subarray(0, -1)]) {
        await api('PUT' + path, invalid, 415, h(1))
        assert.equal((await api('GET services/' + b.id)).service.receiptVersion, 1)
        assert.deepEqual(await api('GET' + path), valid)
      }
    },
  )
}
test('Q29 serve only client JS and fixed optional manifest and worker', async (t) => {
  const { origin, dir } = await setup(t)
  const { mkdirSync, writeFileSync, symlinkSync } = require('node:fs')
  for (const folder of ['client/ui', 'src', 'tests', 'assets'])
    mkdirSync(join(dir, folder), { recursive: true })
  const get = (name) => localRequest(origin + '/' + name)
  for (const name of [
    'manifest.webmanifest',
    'service-worker.js',
    'client/main.js',
    'client/ui/view.min.js',
  ]) {
    assert.equal((await get(name)).status, 404)
    const manifest = name === 'manifest.webmanifest'
    const content = manifest ? '{"name":"Demo"}' : 'const demo = true'
    writeFileSync(join(dir, name), content)
    const res = await get(name)
    assert.equal(res.status, 200, name)
    assert.equal(
      res.headers.get('content-type').split(';')[0],
      manifest ? 'application/manifest+json' : 'text/javascript',
    )
    assert.equal(await res.text(), content)
  }
  const privateFiles = [
    'src/private.js',
    'tests/private.js',
    'client/.hidden.js',
    'client/config.json',
    'assets/manifest.webmanifest',
    'assets/service-worker.js',
    'other.js',
  ]
  for (const name of privateFiles) writeFileSync(join(dir, name), 'private')
  for (const name of [...privateFiles, 'client/..%2fsrc/private.js', 'client/..%5ctests/private.js']) {
    assert.equal((await get(name)).status, 404, name)
  }
  await t.test('Q29 reject a client junction to private source', async (sub) => {
    try {
      symlinkSync(join(dir, 'src'), join(dir, 'client', 'linked'), 'junction')
    } catch (error) {
      if (!['EPERM', 'EACCES'].includes(error.code)) throw error
      return sub.skip(`Cannot create temporary junction (${error.code}): permission denied`)
    }
    assert.equal((await get('client/linked/private.js')).status, 404)
  })
})

async function switchedSession(t) {
  const { api } = await setup(t)
  await api('POST auth/register', account, 201)
  const a = await api('GET me')
  const stale = { 'X-Expected-Owner': a.account.id }
  // A second tab replaces the shared cookie while the first tab still expects A.
  const b = await api('POST auth/register', { ...account, mobile: '09120000001' }, 201)
  return { api, stale, current: { 'X-Expected-Owner': b.account.id }, b }
}

test('Q10 switched cookie cannot save a stale draft or read the new account', async (t) => {
  const { api, stale, current, b } = await switchedSession(t)
  const draft = visit()
  const denied = await api('POST services', draft, 401, stale)
  assert.equal(denied.error.code, 'unauthenticated')
  assert.deepEqual(await api('GET me', undefined, 401, stale), denied)
  await api('GET dashboard', undefined, 401, stale)
  await api('GET me', undefined, 401, { 'X-Expected-Owner': '' })
  assert.deepEqual(await api('GET me', undefined, 200, current), b)
  assert.deepEqual(await api('GET services'), { items: [] })
  assert.equal((await api('GET operations/' + draft.operationId)).state, 'unknown')
})

test('Q10 switched cookie cannot read or modify the new account receipt', async (t) => {
  const { api, stale, current } = await switchedSession(t)
  const service = visit()
  await api('POST services', service, 201, current)
  const path = ' services/' + service.id + '/receipt'
  const png = Buffer.from(samples.png, 'base64')
  const upload = { 'content-type': 'image/png', 'X-Expected-Receipt-Version': '0' }
  await api('PUT' + path, png, 200, { ...upload, ...current })
  const oldTab = { ...stale, ...upload, 'X-Expected-Receipt-Version': '1' }
  await api('GET' + path, undefined, 401, stale)
  await api('PUT' + path, png, 401, oldTab)
  await api('DELETE' + path, undefined, 401, oldTab)
  assert.deepEqual(await api('GET' + path, undefined, 200, current), png)
  assert.equal((await api('GET services/' + service.id)).service.receiptVersion, 1)
})

test('Q10 switched cookie cannot log out the new account', async (t) => {
  const { api, stale, current, b } = await switchedSession(t)
  await api('POST auth/logout', {}, 401, stale)
  assert.deepEqual(await api('GET me'), b)
  await api('POST auth/logout', {}, 204, current)
  await api('GET me', undefined, 401)
})
const verifyStart = 'POST me/mobile/request'
const verifyEnd = 'POST me/mobile/verify'
const resetStart = 'POST auth/reset/request'
const resetEnd = 'POST auth/reset/confirm'
const mobile = login.mobile
const password = 'replacement test password'

test('Q14 OTP unavailable by default, no bypass', async (t) => {
  const { api } = await setup(t)
  await api('POST auth/register', account, 201)
  for (const route of [verifyStart, verifyEnd, resetStart, resetEnd]) {
    assert.equal((await api(route, {}, 503)).error.code, 'integration_unavailable')
  }
  assert.equal((await api('GET me')).account.mobileVerifiedAt, null)
})
function delivery() {
  let clock = Date.now()
  const messages = []
  return {
    messages,
    advance: (ms) => (clock += ms),
    now: () => clock,
    send: async (to, code) => {
      messages.push({ to, code })
    },
  }
}
test('Q14 OTP verification is session bound, limited, expiring and single use', async (t) => {
  const sms = delivery()
  const { api, client } = await setup(t, sms)
  await api(verifyStart, {}, 401)
  await api('POST auth/register', account, 201)
  const second = client()
  await second('POST auth/login', login)
  assert.equal(await api(verifyStart, {}, 204), null)
  const { to, code } = sms.messages[0]
  assert.equal(to, '+989120000000')
  assert.match(code, /^[0-9]{6}$/)
  await api(verifyStart, {}, 429)
  await second(verifyEnd, { code }, 422)
  for (let i = 0; i < 5; i++)
    await api(verifyEnd, { code: code === '123456' ? '123457' : '123456' }, 422)
  await api(verifyEnd, { code }, 422)
  sms.advance(121000)
  await api(verifyStart, {}, 204)
  sms.advance(120001)
  await api(verifyEnd, { code: sms.messages[1].code }, 422)
  assert.equal((await api('GET me')).account.mobileVerifiedAt, null)
  await api(verifyStart, {}, 204)
  const last = sms.messages[2].code
  await api(verifyEnd, { code: last }, 204)
  await api(verifyEnd, { code: last }, 422)
  assert.ok((await api('GET me')).account.mobileVerifiedAt)
})
test('Q14 OTP reset is generic, verified only, atomic on reuse and revokes all sessions', async (t) => {
  const sms = delivery()
  const { api, client } = await setup(t, sms)
  const other = client()
  await api('POST auth/register', account, 201)
  await other('POST auth/login', login)
  const anonymous = client()
  const unknown = await anonymous(resetStart, { mobile: '09120000001' }, 202)
  assert.deepEqual(unknown, { accepted: true })
  assert.deepEqual(await anonymous(resetStart, { mobile }, 202), unknown)
  await new Promise(setImmediate)
  assert.equal(sms.messages.length, 0)
  await api(verifyStart, {}, 204)
  const code = sms.messages[0].code
  await anonymous(resetEnd, { mobile, code, password }, 422)
  await api(verifyEnd, { code }, 204)
  sms.advance(121000)
  assert.deepEqual(await anonymous(resetStart, { mobile }, 202), unknown)
  await new Promise(setImmediate)
  assert.equal(sms.messages.length, 2)
  const body = { mobile, password, code: sms.messages[1].code }
  await anonymous(resetEnd, { ...body, password: 'short' }, 422)
  const results = await Promise.all([1, 2].map(() => anonymous(resetEnd, body, [204, 422])))
  assert.equal(results.filter((r) => r === null).length, 1)
  await anonymous(resetEnd, body, 422)
  for (const session of [api, other, anonymous]) await session('GET me', undefined, 401)
  await anonymous('POST auth/login', login, 401)
  assert.ok((await anonymous('POST auth/login', { mobile, password })).account.mobileVerifiedAt)
})
test('Q14 OTP provider failure invalidates codes and does not reveal reset eligibility', async (t) => {
  const sms = delivery()
  const send = sms.send
  sms.send = async (...args) => {
    await send(...args)
    if (sms.messages.length > 1) throw Error('delivery failed')
  }
  const { api } = await setup(t, sms)
  await api('POST auth/register', account, 201)
  await api(verifyStart, {}, 204)
  await api(verifyEnd, { code: sms.messages[0].code }, 204)
  sms.advance(121000)
  assert.deepEqual(await api(resetStart, { mobile: '09120000002' }, 202), { accepted: true })
  assert.deepEqual(await api(resetStart, { mobile }, 202), { accepted: true })
  await new Promise(setImmediate)
  await api(resetEnd, { mobile, password, code: sms.messages[1].code }, 422)
  await api('POST auth/login', login)
  const failed = delivery()
  const record = failed.send
  failed.send = async (...args) => {
    await record(...args)
    throw Error('delivery failed')
  }
  const broken = (await setup(t, failed)).api
  await broken('POST auth/register', account, 201)
  const error = await broken(verifyStart, {}, 503)
  assert.equal(error.error.code, 'integration_unavailable')
  await broken(verifyEnd, { code: failed.messages[0].code }, 422)
  assert.equal((await broken('GET me')).account.mobileVerifiedAt, null)
})
test('specialist list counts only the selected vehicle in one query', t=>{
  const db = require('../../src/db').open(':memory:')
  t.after(db.close)
  db.run("INSERT INTO accounts(id,mobile,passwordHash,passwordSalt) VALUES('u','09120000000',X'00',X'00')")
  db.run("INSERT INTO vehicles(id,ownerId,model) VALUES('a','u','A'),('b','u','B')")
  db.run("INSERT INTO specialists(id,ownerId,name) VALUES('s','u','S'),('t','u','T')")
  for(const vehicle of ['a','a','b'])
    db.run("INSERT INTO services(id,vehicleId,date,serviceKm,specialistId) VALUES(?,?,'2025-01-01',1,'s')",uuid(),vehicle)
  for(const [vehicle,count] of [['a',2],['b',1],[null,0]]){
    let queries=0
    const tracked={...db,one(...args){queries++;return db.one(...args)},all(...args){queries++;return db.all(...args)}}
    const [, {items}]=require('../../src/records')(tracked,'u',vehicle,'GET /api/specialists')
    assert.deepEqual(Object.fromEntries(items.map(s=>[s.id,s.visitCount])),{s:count,t:0})
    assert.equal(queries,1)
  }
})

function smsBudget(t) {
  const db = require('../../src/db').open(':memory:')
  t.after(db.close)
  return db
}
const qaSettings = { AMOOT_TEST_MOBILES: '+989120000000', AMOOT_MAX_SENDS: '25' }
test('Q14 OTP Amoot adapter requires explicit approval and checks the documented response', async (t) => {
  const db = smsBudget(t)
  const amoot = require('../../src/amoot')
  const token = uuid()
  const env = {
    APP_MODE: 'hosted',
    AMOOT_TOKEN: token,
    AMOOT_OTP_APPROVED: '1',
    AMOOT_TRANSPORT: 'form',
    ...qaSettings,
  }
  const stub = async (url, options) => {
    assert.equal(url, 'https://portal.amootsms.com/rest/SendQuickOTP')
    assert.equal(options.method, 'POST')
    assert.equal(options.redirect, 'error')
    assert.equal(options.headers.Authorization, token)
    assert.equal(
      new Request(url, options).headers.get('content-type').split(';')[0],
      'application/x-www-form-urlencoded',
    )
    assert.deepEqual(Object.fromEntries(options.body), {
      Mobile: '09120000000',
      CodeLength: '6',
      OptionalCode: '654321',
    })
    return Response.json({
      Status: 'Success',
      Data: [{ Status: 'Success', MessageID: 123, Mobile: '09120000000', Code: '******' }],
    })
  }
  for (const change of [
    { APP_MODE: 'local' },
    { AMOOT_TOKEN: '' },
    { AMOOT_OTP_APPROVED: '0' },
    { AMOOT_OTP_APPROVED: undefined },
    { AMOOT_TEST_MOBILES: undefined },
    { AMOOT_TEST_MOBILES: '+989120000000,*' },
    { AMOOT_MAX_SENDS: undefined },
    { AMOOT_MAX_SENDS: '0' },
    { AMOOT_MAX_SENDS: '1.5' },
    { AMOOT_MAX_SENDS: 'Infinity' },
  ]) {
    assert.equal(amoot({ ...env, ...change }, stub), undefined)
  }
  await amoot(env, stub).send('+989120000000', '654321', db)
  for (const bad of [
    () => Response.json({ Status: 'Success', Data: [] }),
    () => Response.json({ Status: 'Success', Data: [{ Status: 'Failed' }] }),
    () => Response.json({ Status: 'Success', Data: [{ Status: 'Success' }, { Status: 'Failed' }] }),
    () => Response.json({ Status: 'Failed', Data: [{ Status: 'Success' }] }),
    () => Response.json({ Status: 'Success', Data: { Status: 'Failed' } }),
    () => new Response('bad'),
    () => new Response(null, { status: 503 }),
    () => {
      throw Error('timeout')
    },
  ]) {
    await assert.rejects(amoot(env, bad).send('+989120000000', '654321', db))
  }
})
test('Q14 OTP Amoot JSON follows panel sample, requires explicit transport and never retries', async (t) => {
  const db = smsBudget(t)
  const amoot = require('../../src/amoot')
  const env = { APP_MODE: 'hosted', AMOOT_TOKEN: uuid(), AMOOT_OTP_APPROVED: '1', ...qaSettings }
  for (const mode of [undefined, '', 'auto']) {
    assert.equal(amoot({ ...env, AMOOT_TRANSPORT: mode }, assert.fail), undefined)
  }
  const json = { ...env, AMOOT_TRANSPORT: 'json' }
  assert.equal(amoot({ ...json, AMOOT_OTP_APPROVED: '0' }, assert.fail), undefined)
  const provider = amoot(json, async (url, options) => {
    const req = new Request(url, options)
    assert.equal(req.url, 'https://portal.amootsms.com/rest/SendQuickOTP')
    assert.equal(req.method, 'POST')
    assert.equal(req.redirect, 'error')
    assert.equal(req.headers.get('content-type'), 'application/json')
    assert.equal(req.headers.get('authorization'), 'Bearer ' + env.AMOOT_TOKEN)
    assert.deepEqual(await req.json(), {
      Token: env.AMOOT_TOKEN,
      Mobile: '09120000000',
      CodeLength: 6,
      OptionalCode: '654321',
      PatternCodeID: 8043,
    })
    return Response.json({ Status: 'Success', Data: { Status: 'Success' } })
  })
  await provider.send('+989120000000', '654321', db)
  for (const mode of ['form', 'json']) {
    for (const failure of [
      () => new Response(null, { status: 503 }),
      () => {
        throw Error('timeout')
      },
    ]) {
      let calls = 0
      const broken = amoot({ ...env, AMOOT_TRANSPORT: mode }, async () => {
        calls++
        return failure()
      })
      await assert.rejects(broken.send('+989120000000', '654321', db))
      assert.equal(calls, 1)
    }
  }
})
test('Q14 OTP throttles unknown numbers and per-IP sends without making deliveries', async (t) => {
  const sms = delivery()
  const { api } = await setup(t, sms)
  await api(resetStart, { mobile }, 202)
  assert.deepEqual(await api(resetStart, { mobile: '+989120000000' }, 202), { accepted: true })
  for (let i = 1; i <= 18; i++) {
    await api(resetStart, { mobile: '0912000' + String(i).padStart(4, '0') }, 202)
  }
  await api(resetStart, { mobile: '09120000999' }, 429)
  assert.equal(sms.messages.length, 0)
})
test('Q14 OTP allowlist and persistent total budget include failed deliveries after restart', async (t) => {
  const env = {
    ...qaSettings,
    APP_MODE: 'hosted',
    AMOOT_TOKEN: uuid(),
    AMOOT_OTP_APPROVED: '1',
    AMOOT_TRANSPORT: 'form',
    AMOOT_MAX_SENDS: '1',
  }
  let calls = 0
  const provider = require('../../src/amoot')(env, async () => {
    calls++
    throw Error('timeout')
  })
  const { api, close, start } = await setup(t, provider)
  await api('POST auth/register', { ...account, mobile: '09120000001' }, 201)
  await api(verifyStart, {}, 503)
  assert.equal(calls, 0)
  await api('POST auth/register', account, 201)
  await api(verifyStart, {}, 503)
  assert.equal(calls, 1)
  await close()
  const next = (await start()).api
  await next('POST auth/login', login)
  await next(verifyStart, {}, 429)
  assert.equal(calls, 1)
})
test('Q14 OTP concurrent sends compete for one durable slot', async (t) => {
  const env = {
    ...qaSettings,
    APP_MODE: 'hosted',
    AMOOT_TOKEN: uuid(),
    AMOOT_OTP_APPROVED: '1',
    AMOOT_TRANSPORT: 'json',
    AMOOT_MAX_SENDS: '1',
  }
  let calls = 0
  const provider = require('../../src/amoot')(env, async () => {
    calls++
    return Response.json({ Status: 'Success', Data: [{ Status: 'Success' }] })
  })
  const db = smsBudget(t)
  const send = () => provider.send('+989120000000', '654321', db)
  const replies = await Promise.allSettled([send(), send()])
  assert.equal(calls, 1)
  assert.equal(replies.filter((r) => r.status === 'fulfilled').length, 1)
})
test('Q14 OTP anonymous re-requests keep the current code and do not spend owner send quota', async (t) => {
  const sms = delivery()
  const { api, client } = await setup(t, sms)
  await api('POST auth/register', account, 201)
  await api(verifyStart, {}, 204)
  await api(verifyEnd, { code: sms.messages[0].code }, 204)
  const anonymous = client()
  const request = async () => {
    assert.deepEqual(await anonymous(resetStart, { mobile }, 202), { accepted: true })
    await new Promise(setImmediate)
  }
  sms.advance(121000)
  await request()
  const code = sms.messages[1].code
  for (let i = 0; i < 4; i++) {
    sms.advance(20000)
    await request()
    assert.equal(sms.messages.length, 2)
  }
  await anonymous(resetEnd, { mobile, code, password }, 204)
  sms.advance(41000)
  await request()
  assert.equal(sms.messages.length, 3)
})

test('public SMS requires opt-in and still exhausts the durable budget',async t=>{
  const amoot = require('../../src/amoot')
  const env = {APP_MODE:'hosted',AMOOT_TOKEN:uuid(),AMOOT_OTP_APPROVED:'1',
    AMOOT_TRANSPORT:'form',AMOOT_MAX_SENDS:'1'}
  assert.equal(amoot(env),undefined)
  let calls=0
  const adapter=amoot({...env,AMOOT_PUBLIC_RECIPIENTS:'1'},async()=>{
    calls++
    return Response.json({Status:'Success',Data:[{Status:'Success'}]})
  })
  const db=smsBudget(t)
  await adapter.send(qaSettings.AMOOT_TEST_MOBILES,'123456',db)
  await assert.rejects(adapter.send(qaSettings.AMOOT_TEST_MOBILES,'123456',db))
  assert.equal(calls,1)
})

test('public SMS without a lifetime cap is explicitly enabled', async t=>{
  const db=smsBudget(t)
  const amoot=require('../../src/amoot')
  const env={APP_MODE:'hosted',AMOOT_TOKEN:uuid(),AMOOT_OTP_APPROVED:'1',AMOOT_TRANSPORT:'form',AMOOT_PUBLIC_RECIPIENTS:'1'}
  let calls=0
  const adapter=amoot(env,async()=>{calls++;return Response.json({Status:'Success',Data:{Status:'Success'}})})
  for(let i=0;i<4;i++) await adapter.send('+989120000000','123456',db)
  await assert.rejects(adapter.send('invalid','123456',db))
  assert.equal(calls,4)
})
test('OTP expires after two minutes and three deliveries lock the number for fifteen minutes across instances', async t=>{
  const db=smsBudget(t)
  const sms=delivery()
  const create=()=>require('../../src/otp')(db,{mobileOf:x=>x,validatePassword:()=>{},derive:async()=>Buffer.alloc(64)},sms)
  let otp=create()
  const b={mobile:'+989120000000',password:'test-password',model:'test'}
  const [,first]=await otp('signup',b,'ip-a')
  sms.advance(120000)
  await assert.rejects(otp('confirmSignup',{mobile:b.mobile,challengeId:first.challengeId,code:sms.messages[0].code},'ip-a'))
  await otp('signup',b,'ip-a')
  sms.advance(120000)
  await otp('signup',b,'ip-a')
  sms.advance(120000)
  otp=create()
  await assert.rejects(otp('signup',b,'ip-b'))
  assert.equal(sms.messages.length,3)
  sms.advance(780000)
  await otp('signup',b,'ip-b')
  assert.equal(sms.messages.length,4)
})

test('garage: empty signup, explicit vehicle selection, independent data and no cross-car replay', async t => {
  const { api, client, close, start, file } = await setup(t)
  const me = await api('POST auth/register', login, 201)
  assert.equal(me.vehicle, null)
  assert.deepEqual(me.vehicles, [])
  await api('GET dashboard', undefined, 422)
  await api('POST services', visit(), 422)
  const a = {id:uuid(), model:'Car A', year:1400, currentKm:60000}
  const b = {id:uuid(), model:'Car B', year:1401, currentKm:1000}
  assert.deepEqual((await api('POST vehicles', a, 201)).vehicle, a)
  assert.deepEqual((await api('POST vehicles', a, 200)).vehicle, a)
  assert.deepEqual((await api('POST vehicles', b, 201)).vehicle, b)
  assert.deepEqual((await api('GET me')).vehicles.map(v=>v.id),[a.id,b.id])
  assert.deepEqual((await api('PATCH vehicles/'+b.id,{model:'Car B edited',year:1402})).vehicle,
    {...b,model:'Car B edited',year:1402})
  const other=client()
  const outsider=await other('POST auth/register',{...account,mobile:'09120000001'},201)
  await other('PATCH vehicles/'+a.id,{model:'stolen'},404)
  await other('POST vehicles',a,404)
  await api('GET services',undefined,404,{'x-vehicle-id':outsider.vehicle.id})
  await other('GET services',undefined,404,{'x-vehicle-id':a.id})
  await api('POST services',visit(),422,{'x-vehicle-id':undefined})
  await api('POST services',visit(),422,{'x-vehicle-id':'not-a-uuid'})
  api.select(a.id)
  const first=visit()
  first.parts[0].price=10000
  const saved=await api('POST services',first,201)
  const png=Buffer.from(samples.png,'base64')
  const receipt=' services/'+first.id+'/receipt'
  await api('PUT'+receipt,png,200,{'content-type':'image/png','X-Expected-Receipt-Version':'0'})
  const mileage={operationId:uuid(),currentKm:65000,expectedCurrentKm:60000}
  const kmA=await api('PATCH vehicle/mileage',mileage)
  assert.equal((await api('GET dashboard')).dueParts[0].status,'due')
  const cancelled=visit()
  await api('POST operations/'+cancelled.operationId+'/cancel')
  api.select(b.id)
  assert.equal((await api('GET dashboard')).vehicle.currentKm,1000)
  assert.deepEqual((await api('GET dashboard')).dueParts,[])
  assert.deepEqual((await api('GET services')).items,[])
  await api('GET services/'+first.id,undefined,404)
  await api('PUT services/'+first.id,{...first,operationId:uuid(),expectedVersion:1},404)
  await api('DELETE services/'+first.id,{operationId:uuid(),expectedVersion:1},404)
  await api('GET'+receipt,undefined,404)
  await api('PUT'+receipt,png,404,{'content-type':'image/png','X-Expected-Receipt-Version':'1'})
  await api('DELETE'+receipt,undefined,404,{'X-Expected-Receipt-Version':'1'})
  await api('POST services',first,409)
  await api('PATCH vehicle/mileage',mileage,409)
  await api('GET operations/'+first.operationId,undefined,409)
  await api('POST operations/'+cancelled.operationId+'/cancel',{},409)
  await api('POST services',cancelled,409)
  const second=visit('2020-01-01',1000)
  second.parts[0].price=20000
  const {monthKey,summarizeMonth}=await import('../../client/monthly.js')
  const month=monthKey(second.date)
  const savedB=await api('POST services',second,201)
  assert.equal((await api('GET services')).items[0].id,savedB.id)
  assert.equal(summarizeMonth((await api('GET services')).items,month).cost,20000n)
  assert.equal((await api('GET dashboard')).vehicle.currentKm,1000)
  api.select(a.id)
  assert.deepEqual(await api('PATCH vehicle/mileage',mileage),kmA)
  assert.deepEqual(await api('POST services',first,201),saved)
  assert.deepEqual(await api('GET'+receipt),png)
  assert.equal((await api('GET services')).items[0].id,first.id)
  assert.equal(summarizeMonth((await api('GET services')).items,month).cost,10000n)
  assert.equal((await api('GET dashboard')).vehicle.currentKm,65000)
  await close()
  const next=(await start()).api
  assert.equal((await next('POST auth/login',login)).vehicles.length,2)
  next.select(b.id)
  assert.deepEqual((await next('GET services')).items,[savedB.service])
  next.select(a.id)
  assert.equal((await next('GET services')).items[0].id,first.id)
  assert.deepEqual(await next('GET'+receipt),png)
  await next('DELETE me',{password:login.password},204)
  await next('GET me',undefined,401)
  const db=new (require('node:sqlite').DatabaseSync)(file)
  try {
    assert.equal(db.prepare('SELECT count(*) n FROM vehicles WHERE ownerId=?').get(me.account.id).n,0)
    assert.equal(db.prepare('SELECT count(*) n FROM services WHERE vehicleId IN (?,?)').get(a.id,b.id).n,0)
    assert.equal(db.prepare('SELECT count(*) n FROM receipts WHERE serviceId=?').get(first.id).n,0)
    assert.equal(db.prepare('SELECT count(*) n FROM operations WHERE ownerId=?').get(me.account.id).n,0)
    assert.equal(db.prepare('SELECT count(*) n FROM vehicles WHERE id=?').get(outsider.vehicle.id).n,1)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  } finally {db.close()}
})

test('garage: OTP verifies signup without vehicle, then first car can be added later', async t => {
  let code
  const {api}=await setup(t,{requireSignup:true,send:async (_,value)=>{code=value}})
  const challenge=await api('POST auth/register',login,202)
  const me=await api('POST auth/register/confirm',{mobile:login.mobile,challengeId:challenge.challengeId,code},201)
  assert.ok(me.account.mobileVerifiedAt)
  assert.equal(me.vehicle,null)
  assert.deepEqual(me.vehicles,[])
  await api('POST onboarding',{})
  assert.deepEqual(await api('GET onboarding'),{completed:true})
  assert.equal((await api('GET me')).vehicle,null)
  const car={id:uuid(),model:'first car'}
  assert.equal((await api('POST vehicles',car,201)).vehicle.id,car.id)
})

test('garage: migrate exact v6 owner-unique garage without losing IDs, receipts, operations or onboarding', async t => {
  const {api, file, start, close}=await setup(t)
  const {account:owner,vehicle}=await api('POST auth/register',{...account,currentKm:60000},201)
  const service=visit()
  service.newSpecialist={id:uuid(),name:'Legacy specialist'}
  service.parts[0].price=12345
  const saved=await api('POST services',service,201)
  const receipt=' services/'+service.id+'/receipt'
  const png=Buffer.from(samples.png,'base64')
  await api('PUT'+receipt,png,200,{'content-type':'image/png','X-Expected-Receipt-Version':'0'})
  const mileage={operationId:uuid(),currentKm:64000,expectedCurrentKm:60000}
  const savedMileage=await api('PATCH vehicle/mileage',mileage)
  const cancelled=visit()
  await api('POST operations/'+cancelled.operationId+'/cancel')
  await api('POST onboarding',{})
  const beforeMe=await api('GET me')
  const beforeHistory=await api('GET services')
  const beforeDashboard=await api('GET dashboard')
  await close()
  const DatabaseSync=require('node:sqlite').DatabaseSync
  function snapshot(db) {
    const tables=['accounts','vehicles','specialists','services','service_parts','receipts','onboarding_state']
    return Object.fromEntries([
      ...tables.map(table=>[table,db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all()]),
      ['operations',db.prepare('SELECT ownerId,operationId,state,targetServiceId,requestHash,responseStatus,responseJson FROM operations ORDER BY rowid').all()]
    ])
  }
  let db=new DatabaseSync(file)
  const before=snapshot(db)
  try {
    // Rebuild the original v6 vehicles table with its UNIQUE(ownerId) constraint and
    // original operation schema, preserving the exact rows from a real app workflow.
    db.exec(`PRAGMA foreign_keys=OFF; BEGIN;
      CREATE TABLE vehicles_v6(id TEXT PRIMARY KEY,ownerId TEXT UNIQUE NOT NULL REFERENCES accounts ON DELETE CASCADE,
        model TEXT NOT NULL,year INTEGER,currentKm INTEGER CHECK(currentKm>=0));
      INSERT INTO vehicles_v6 SELECT id,ownerId,model,year,currentKm FROM vehicles ORDER BY rowid;
      DROP TABLE vehicles;
      ALTER TABLE vehicles_v6 RENAME TO vehicles;
      ALTER TABLE operations DROP COLUMN vehicleId;
      PRAGMA user_version=6;
      COMMIT; PRAGMA foreign_keys=ON;`)
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,6)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
    assert.deepEqual(snapshot(db),before)
    assert.throws(()=>db.prepare('INSERT INTO vehicles VALUES(?,?,?,?,?)').run(uuid(),owner.id,'duplicate',null,null),/UNIQUE/)
  } finally {db.close()}
  const next=(await start()).api
  assert.deepEqual(await next('POST auth/login',login),beforeMe)
  assert.deepEqual(await next('GET services'),beforeHistory)
  assert.deepEqual(await next('GET dashboard'),beforeDashboard)
  assert.deepEqual(await next('GET'+receipt),png)
  assert.deepEqual(await next('GET onboarding'),{completed:true})
  assert.deepEqual(await next('POST services',service,201),saved)
  assert.deepEqual(await next('PATCH vehicle/mileage',mileage),savedMileage)
  assert.equal((await next('POST services',cancelled,409)).error.code,'operation_cancelled')
  // Reused operation IDs cannot read old results or mutate another car.
  const another={id:uuid(),model:'New car'}
  await next('POST vehicles',another,201)
  next.select(another.id)
  await next('POST services',service,409)
  await next('PATCH vehicle/mileage',mileage,409)
  await next('GET operations/'+cancelled.operationId,undefined,409)
  assert.deepEqual((await next('GET services')).items,[])
  assert.equal((await next('GET specialists')).items[0].visitCount,0)
  next.select(vehicle.id)
  assert.equal((await next('GET specialists')).items[0].visitCount,1)
  assert.deepEqual((await next('GET specialists/'+service.newSpecialist.id)).visits,beforeHistory.items)
  await close()
  db=new DatabaseSync(file)
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,7)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
    const after=snapshot(db)
    // Compare every legacy table row without timestamps/session side effects.
    assert.deepEqual({...after,vehicles:after.vehicles.filter(v=>v.id!==another.id)},before)
    assert.deepEqual(db.prepare('SELECT DISTINCT vehicleId FROM operations').all().map(r=>r.vehicleId),[vehicle.id])
  } finally {db.close()}
})
