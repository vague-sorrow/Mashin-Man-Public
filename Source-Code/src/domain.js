const messages = {
  400: ['bad_request', 'درخواست نامعتبر است.'],
  401: ['unauthenticated', 'اطلاعات ورود یا نشست معتبر نیست.'],
  404: ['not_found', 'یافت نشد.'],
  409: ['conflict', 'داده تغییر کرده یا قبلاً ثبت شده است.'],
  413: ['payload_too_large', 'حجم درخواست بیش از حد مجاز است.'],
  415: ['unsupported_media_type', 'نوع داده پشتیبانی نمی‌شود.'],
  422: ['validation_error', 'ورودی را بررسی کنید.'],
  429: ['rate_limited', 'کمی بعد دوباره تلاش کنید.'],
  500: ['internal_error', 'خطای داخلی سرور.'],
  503: ['integration_unavailable', 'سرویس در دسترس نیست.'],
}
class Failure extends Error {
  constructor(status, errors, code) {
    const [name, message] = messages[status]
    super(message)
    this.status = status
    this.body = { error: { code: code ?? name, message }, errors }
  }
}
function fail(...args) {
  throw new Failure(...args)
}
function check(ok, field, partId = null, code = 'invalid', message = 'مقدار این فیلد معتبر نیست.') {
  if (!ok) fail(422, [{ field, partId, code, message }])
}
function fields(obj, keys, id = null) {
  check(obj && typeof obj === 'object' && !Array.isArray(obj), 'body', id)
  for (const key of Object.keys(obj)) check(keys.split(' ').includes(key), key, id)
}
function digits(s) {
  return s.replace(/[۰-۹٠-٩]/g, (c) => String(c.charCodeAt(0) & 15))
}
function number(value, key, max = 9999999, min = 0, id = null) {
  if (typeof value === 'string' && /^\d+$/.test(digits(value))) value = Number(digits(value))
  check(
    Number.isInteger(value) && value >= min && value <= max,
    key,
    id,
    'invalid',
    `عدد صحیح بین ${min} و ${max} وارد کنید.`,
  )
  return value
}
function text(value, key, required = false, max = 120, id = null) {
  if (value == null && !required) return null
  check(
    typeof value === 'string' &&
      (!required || value.trim()) &&
      !value.includes('\0') &&
      value.isWellFormed() &&
      [...value].length <= max,
    key,
    id,
    'invalid',
    `متن معتبر تا ${max} نویسه وارد کنید.`,
  )
  return value.trim() || null
}
function uuid(value, key = 'id', id = null) {
  check(typeof value === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value), key, id)
  return value
}

const labels = new Map(
  Object.entries({
    engine_oil: 'روغن موتور',
    oil_filter: 'فیلتر روغن',
    air_filter: 'فیلتر هوای موتور',
    cabin_filter: 'فیلتر کابین',
    front_brake_pad: 'لنت ترمز جلو',
    rear_brake_pad: 'لنت ترمز عقب',
  }),
)
const normalize = (s) =>
  digits(s.normalize('NFKC'))
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[\s\u200c]+/g, ' ')
    .trim()
    .replace(/[A-Z]/g, (c) => c.toLowerCase())
const aliases = new Map([...labels].map(([type, label]) => [normalize(label), type]))
aliases.set('فیلتر هوا', 'air_filter')

function partsFor(parts, previous = []) {
  check(
    Array.isArray(parts) && parts.length >= 1 && parts.length <= 30,
    'parts',
    null,
    'invalid',
    '۱ تا ۳۰ قطعه وارد کنید.',
  )
  const ids = new Set()
  const rows = parts.map((p) => {
    const id = uuid(p?.id)
    check(!ids.has(id), 'id', id, 'duplicate', 'شناسهٔ قطعه تکراری است.')
    ids.add(id)
    fields(p, 'id type customName brand price intervalKm noDueDate preserveInterval', id)
    check(typeof p.preserveInterval === 'boolean', 'preserveInterval', id)
    check(typeof p.noDueDate === 'boolean', 'noDueDate', id)
    let { type } = p
    let customName = null
    if (type === 'other') {
      customName = text(p.customName, 'customName', true, 120, id)
      const name = normalize(customName)
      check(name, 'customName', id)
      if (aliases.has(name)) {
        type = aliases.get(name)
        customName = null
      }
    } else {
      check(labels.has(type), 'type', id)
      check(p.customName == null, 'customName', id)
    }
    const partKey = customName ? 'other:' + normalize(customName) : type
    const brand = text(p.brand, 'brand', false, 120, id)
    const price = p.price == null ? null : number(p.price, 'price', 1e12, 0, id)
    const interval = p.intervalKm == null ? null : number(p.intervalKm, 'intervalKm', 1e6, 1, id)
    const intervalKm = p.noDueDate ? null : (interval ?? (type === 'engine_oil' ? 5000 : null))
    let intervalSource = intervalKm == null ? null : interval ? 'owner' : 'sample'
    if (p.preserveInterval) {
      const old = previous.find((row) => row.id === id)
      check(
        old?.partKey === partKey && old.noDueDate === p.noDueDate && old.intervalKm === interval,
        'preserveInterval',
        id,
      )
      intervalSource = old.intervalSource
    }
    return {
      id,
      type,
      customName,
      partKey,
      brand,
      price,
      intervalKm,
      intervalSource,
      noDueDate: Number(p.noDueDate),
    }
  })
  const duplicates = rows.filter((row) =>
    rows.some((other) => other !== row && other.partKey === row.partKey),
  )
  if (duplicates.length)
    fail(
      422,
      duplicates.map(({ id }) => ({
        field: 'type',
        partId: id,
        code: 'duplicate',
        message: 'قطعه تکراری است.',
      })),
    )
  return rows
}
function dueParts(items, currentKm) {
  const latest = new Map()
  for (const { id, date, serviceKm, parts } of items) {
    for (const { partKey, type, customName, displayName, intervalKm, intervalSource, dueKm } of parts) {
      if (latest.has(partKey)) continue
      const remainingKm = dueKm == null || currentKm == null ? null : dueKm - currentKm
      const status =
        dueKm == null
          ? 'no_due'
          : currentKm == null
            ? 'unknown_mileage'
            : remainingKm < 0
              ? 'overdue'
              : remainingKm === 0
                ? 'due'
                : remainingKm <= 500
                  ? 'near'
                  : 'remaining'
      latest.set(partKey, {
        partKey,
        type,
        customName,
        displayName,
        latestServiceId: id,
        date,
        serviceKm,
        intervalKm,
        intervalSource,
        dueKm,
        remainingKm,
        status,
      })
    }
  }
  return [...latest.values()]
}
function normalizeIds(field, value) {
  return typeof value === 'string' && ['id', 'operationId', 'specialistId'].includes(field)
    ? value.toLowerCase()
    : value
}
module.exports = {
  Failure,
  fail,
  check,
  fields,
  digits,
  number,
  text,
  uuid,
  labels,
  partsFor,
  dueParts,
  normalizeIds,
}
