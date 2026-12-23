const { check, fail, text } = require('./domain')
const endpoint = 'https://api.neshan.org/mcp'
const protocol = '2025-06-18'
const supportedProtocols = new Set(['2025-03-26', protocol, '2025-11-25'])
const maxResponseBytes = 512 * 1024
const alternatives = new Map([
  ['خدمات خودرو', 'تعمیرگاه خودرو'],
  ['تعویض روغنی', 'اتوسرویس'],
  ['مکانیکی خودرو', 'تعمیرگاه خودرو'],
  ['برق خودرو', 'باتری‌سازی'],
  ['آپاراتی', 'بالانس چرخ'],
  ['جلوبندی‌سازی', 'تعمیر ترمز خودرو'],
  ['صافکاری و نقاشی خودرو', 'نقاشی خودرو'],
  ['تعمیر کولر خودرو', 'شارژ گاز کولر خودرو'],
  ['تعمیر گیربکس خودرو', 'تعمیر دیسک و صفحه'],
  ['شیشه خودرو', 'قفل‌سازی خودرو'],
  ['نمایندگی خدمات پس از فروش', 'مرکز معاینه فنی'],
  ['امداد خودرو', 'یدک‌کش'],
])


function ensure(ok) {
  if (!ok) throw Error('Invalid provider response')
}

async function parseResponse(response, id) {
  const type = response.headers.get('content-type')?.split(';')[0].trim()
  ensure(response.body && ['application/json', 'text/event-stream'].includes(type))
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let total = 0, pending = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) pending += decoder.decode()
      else {
        total += value.byteLength
        ensure(total <= maxResponseBytes)
        pending += decoder.decode(value, { stream: true })
      }
      if (type === 'application/json') {
        if (done) return JSON.parse(pending)
        continue
      }
      // MCP may return SSE rather than JSON; ignore unrelated notifications.
      while (true) {
        const boundary = /\r?\n\r?\n/.exec(pending)
        if (!boundary) break
        const event = pending.slice(0, boundary.index)
        pending = pending.slice(boundary.index + boundary[0].length)
        const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
        if (!data) continue
        const payload = JSON.parse(data)
        if (payload.id === id) return payload
      }
      if (done) throw Error('Incomplete provider response')
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

async function callTool(apiKey, fetchImpl, name, args, timeoutMs) {
  let session, version
  const signal = AbortSignal.timeout(timeoutMs)
  const headers = () => ({
    'Api-Key': apiKey,
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    ...(session ? { 'Mcp-Session-Id': session } : {}),
    ...(version ? { 'MCP-Protocol-Version': version } : {}),
  })
  async function post(method, params, id) {
    const response = await fetchImpl(endpoint, {
      method: 'POST', headers: headers(), signal, redirect: 'error',
      body: JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}), ...(id == null ? {} : { id }) }),
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw Error('Provider unavailable')
    }
    if (id == null) {
      await response.body?.cancel().catch(() => {})
      ensure(response.status === 202 || response.status === 204)
      return
    }
    if (method === 'initialize') {
      const received = response.headers.get('Mcp-Session-Id')
      if (received != null) {
        ensure(/^[\x21-\x7e]{1,512}$/.test(received))
        session = received
      }
    }
    const payload = await parseResponse(response, id)
    ensure(payload.jsonrpc === '2.0' && payload.id === id && !payload.error && payload.result && typeof payload.result === 'object')
    return payload.result
  }
  try {
    const init = await post('initialize', {
      protocolVersion: protocol, capabilities: {}, clientInfo: { name: 'Mashin-Man', version: '1.0' },
    }, 1)
    ensure(supportedProtocols.has(init.protocolVersion) && init.capabilities?.tools)
    version = init.protocolVersion
    await post('notifications/initialized')
    const result = await post('tools/call', { name, arguments: args }, 2)
    ensure(!result.isError)
    let data = result.structuredContent
    if (data == null) {
      const content = result.content?.find(item => item.type === 'text')
      ensure(typeof content?.text === 'string')
      data = JSON.parse(content.text)
    }
    // FastMCP can wrap object results in a result property.
    if (data && typeof data.result === 'object' && data.result !== null) data = data.result
    ensure(data && typeof data === 'object' && !Array.isArray(data) && !data.error)
    return data
  } finally {
    if (session) {
      try {
        const response = await fetchImpl(endpoint, {
          method: 'DELETE', headers: headers(), redirect: 'error', signal: AbortSignal.timeout(1000),
        })
        await response.body?.cancel().catch(() => {})
      } catch { /* Session cleanup is best-effort. */ }
    }
  }
}

function coordinate(value, field, max) {
  check(typeof value === 'string' && /^-?\d{1,3}(?:\.\d{1,12})?$/.test(value), field)
  const parsed = Number(value)
  check(Number.isFinite(parsed) && Math.abs(parsed) <= max, field)
  return parsed
}
function argsFor(route, params) {
  const allowed = route === 'search' ? ['term', 'lat', 'lng'] : ['query']
  for (const key of params.keys()) check(allowed.includes(key) && params.getAll(key).length === 1, key)
  return route === 'search' ? {
    term: text(params.get('term'), 'term', true),
    lat: coordinate(params.get('lat'), 'lat', 90),
    lng: coordinate(params.get('lng'), 'lng', 180),
  } : { address: text(params.get('query'), 'query', true) }
}
function safeText(value, max = 120) {
  return typeof value === 'string' && value.isWellFormed() && !/[\x00-\x1f\x7f]/.test(value) && [...value.trim()].length <= max ? value.trim() || null : null
}
function pointOf(row) {
  const lat = row.lat ?? row.latitude ?? row.location?.y ?? row.location?.lat ?? null
  const lng = row.lng ?? row.longitude ?? row.location?.x ?? row.location?.lng ?? null
  if (lat === null && lng === null) return { lat: null, lng: null }
  if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lng) || Math.abs(lng) > 180) return null
  return { lat, lng }
}
function itemOf(row, fallbackName = null) {
  if (!row || typeof row !== 'object') return null
  const name = safeText(row.title ?? row.name ?? fallbackName)
  const point = pointOf(row)
  if (!name || !point) return null
  const poiHash = safeText(row.poiHash)
  const verified = row.verified_details_available === true && !!poiHash
  const neshanId = safeText(row.id != null && Number.isSafeInteger(row.id) ? String(row.id) : row.id) ?? poiHash
  return {
    name, address: safeText(row.address, 500), ...point,
    neshanId, poiHash: verified ? poiHash : null, verifiedDetailsAvailable: verified,
  }
}
function normalize(route, data, args) {
  const items = route === 'search' ? data.items : Array.isArray(data.items) ? data.items : [data]
  ensure(Array.isArray(items))
  const seen = new Set(), ids = new Set(), result = []
  for (const row of items) {
    const item = itemOf(row, route === 'geocode' ? args.address : null)
    if (!item || (route === 'geocode' && item.lat == null)) continue
    const fingerprint = JSON.stringify([item.name.normalize('NFKC').replace(/ي/g,'ی').replace(/ك/g,'ک'), item.lat, item.lng, item.lat == null ? item.address : null])
    if ((item.neshanId && ids.has(item.neshanId)) || seen.has(fingerprint)) continue
    if (item.neshanId) ids.add(item.neshanId)
    seen.add(fingerprint)
    result.push(item)
    if (result.length >= 20) break
  }
  return { items: result }
}

function createNeshan({
  apiKey = process.env.NESHAN_API_KEY,
  fetch: fetchImpl = globalThis.fetch,
  ownerLimit = 10,
  ipLimit = 30,
  globalLimit = 120,
  timeoutMs = 8000,
  now = Date.now,
} = {}) {
  const enabled = typeof apiKey === 'string' && !!apiKey.trim()
  const usage = new Map()
  function rateLimit(owner, ip) {
    const time = now()
    for (const [key, value] of usage) if (value.until <= time) usage.delete(key)
    const keys = [['owner:' + owner, ownerLimit], ['ip:' + ip, ipLimit], ['global', globalLimit]]
    for (const [key, limit] of keys) if ((usage.get(key)?.count ?? 0) >= limit) fail(429)
    for (const [key] of keys) {
      const current = usage.get(key) ?? { count: 0, until: time + 60000 }
      current.count++
      usage.set(key, current)
    }
  }
  return async (route, params, owner, ip) => {
    if (!enabled) fail(503)
    const args = argsFor(route, params)
    async function query(queryArgs) {
      rateLimit(owner, ip)
      try {
        const data = await callTool(apiKey, fetchImpl, 'neshan_' + route, queryArgs, timeoutMs)
        return { data, result: normalize(route, data, queryArgs) }
      } catch {
        // Never expose provider response, credentials, or coordinates in error output.
        fail(503)
      }
    }
    const first = await query(args)
    const alternative = route === 'search' && alternatives.get(args.term)
    if (alternative && first.data.items.length === 0)
      return [200, (await query({ ...args, term: alternative })).result]
    return [200, first.result]
  }
}
module.exports = { createNeshan }
