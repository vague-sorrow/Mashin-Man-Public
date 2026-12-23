const {
  fail,
  check,
  fields,
  number,
  uuid,
  text,
  partsFor,
  dueParts,
  labels,
  normalizeIds,
} = require('./domain')
const { createHash } = require('node:crypto')
const { confirmMileage, lastConfirmed } = require('./mileage')

function canonical(key, value) {
  if (value && typeof value === 'object' && !Array.isArray(value))
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, value[k]]),
    )
  return value
}

function digest(key, body) {
  return createHash('sha256')
    .update(JSON.stringify([key, body], canonical))
    .digest('hex')
}
module.exports = function records(db, owner, vehicleId, key, original, originalKey, now=Date.now) {
  const b = key.startsWith('GET ') ? original : JSON.parse(JSON.stringify(original, normalizeIds))
  const { one, run, transaction } = db
  const specialistRoute = key.match(/^(GET|POST|PATCH|DELETE) \/api\/specialists(?:\/([^/]+))?$/)
  if (specialistRoute) return transaction(() => specialists(db, owner, vehicleId, ...specialistRoute.slice(1), b))
  const operation = key.match(/^(GET|POST) \/api\/operations\/([^/]+)(\/cancel)?$/)
  const mileage = key === 'PATCH /api/vehicle/mileage'
  if (key.startsWith('GET ') && !operation) return transaction(() => readHistory(db, owner, vehicleId, key))
  const change = key.match(/^(PUT|DELETE) \/api\/services\/([^/]+)$/)
  if (!change && !mileage && !operation && key !== 'POST /api/services') fail(404)
  return transaction(() => {
    const operationId = uuid(operation ? operation[2] : b?.operationId, 'operationId')
    const old = one('SELECT * FROM operations WHERE ownerId=? AND operationId=?', owner, operationId)
    if (old && old.vehicleId !== vehicleId) fail(409)
    if (operation) {
      fields(b, '')
      const cancel = operation[1] === 'POST'
      if (cancel !== Boolean(operation[3])) fail(404)
      if (cancel && !old)
        run(
          "INSERT INTO operations(ownerId,operationId,state,vehicleId) VALUES(?,?,'cancelled',?)",
          owner,
          operationId,
          vehicleId,
        )
      return [
        200,
        {
          operationId,
          state: old?.state ?? (cancel ? 'cancelled' : 'unknown'),
          result: JSON.parse(old?.responseJson ?? 'null'),
        },
      ]
    }
    if (old?.state === 'cancelled') fail(409, undefined, 'operation_cancelled')
    const hash = digest(key, b)
    if (old) {
      if (hash !== old.requestHash) {
        // Before v4, hashes used the original UUID casing. Upgrade only on an exact retry.
        if (digest(originalKey, original) !== old.requestHash) fail(409)
        run(
          'UPDATE operations SET requestHash=? WHERE ownerId=? AND operationId=?',
          hash,
          owner,
          operationId,
        )
      }
      return [old.responseStatus, JSON.parse(old.responseJson)]
    }
    const vehicle = one('SELECT id,currentKm FROM vehicles WHERE ownerId=? AND id=?', owner, vehicleId)
    if (!vehicle) fail(404)
    let previous
    function success(status, result) {
      run(
        "INSERT INTO operations(ownerId,operationId,state,targetServiceId,requestHash,responseStatus,responseJson,vehicleId) VALUES(?,?,'succeeded',?,?,?,?,?)",
        owner,
        operationId,
        result.id ?? null,
        hash,
        status,
        JSON.stringify(result),
        vehicleId,
      )
      return [status, result]
    }
    if (change) {
      const id = change[2]
      previous = history(db, vehicle.id, id)[0]
      if (!previous) fail(404)
      if (number(b.expectedVersion, 'expectedVersion', Number.MAX_SAFE_INTEGER, 1) !== previous.version)
        fail(409)
      if (change[1] === 'DELETE') {
        fields(b, 'operationId expectedVersion')
        run('DELETE FROM services WHERE id=? AND vehicleId=?', id, vehicle.id)
        run(
          `UPDATE operations SET responseJson=json_object('operationId',operationId,'id',targetServiceId,'deleted',json('true'))
          WHERE ownerId=? AND targetServiceId=? AND state='succeeded'`,
          owner,
          id,
        )
        return success(200, { operationId, id, deleted: true })
      }
      check(b.id === id, 'id')
    }
    if (mileage) fields(b, 'operationId currentKm expectedCurrentKm')
    const field = mileage ? 'currentKm' : 'pendingCurrentKm'
    const expected =
      b.expectedCurrentKm === null ? null : number(b.expectedCurrentKm, 'expectedCurrentKm')
    if (mileage || b.pendingCurrentKm != null) {
      if (expected !== vehicle.currentKm) fail(409)
      vehicle.currentKm = number(b[field], field)
      check(
        !one(
          'SELECT 1 FROM services WHERE vehicleId=? AND serviceKm>? AND id IS NOT ?',
          vehicle.id,
          vehicle.currentKm,
          previous?.id ?? null,
        ),
        field,
      )
      run('UPDATE vehicles SET currentKm=? WHERE ownerId=? AND id=?', vehicle.currentKm, owner, vehicleId)
      confirmMileage(db, vehicleId, now())
    }
    const result = { operationId, currentKm: vehicle.currentKm }
    if (!mileage) {
      result.id = uuid(b.id)
      result.service = save(db, owner, vehicle, b, previous)
    }
    return success(mileage || change ? 200 : 201, result)
  })
}

function history(db, vehicleId, id = null) {
  const items = db.all(
    `SELECT id,version,createdOrder,date,serviceKm,specialistId,specialistName,
    serviceLocation,receiptVersion,EXISTS(SELECT 1 FROM receipts WHERE serviceId=services.id) AS hasReceipt
    FROM services WHERE vehicleId=? AND (? IS NULL OR id=?)
    ORDER BY date DESC,serviceKm DESC,createdOrder DESC`,
    vehicleId,
    id,
    id,
  )
  for (const service of items) {
    service.hasReceipt = Boolean(service.hasReceipt)
    service.parts = db.all(
      `SELECT id,type,customName,partKey,brand,price,intervalKm,intervalSource,
      noDueDate,intervalKm+? AS dueKm FROM service_parts WHERE serviceId=? ORDER BY rowid`,
      service.serviceKm,
      service.id,
    )
    for (const part of service.parts) {
      part.noDueDate = Boolean(part.noDueDate)
      part.displayName = part.customName ?? labels.get(part.type)
    }
  }
  return items
}
function readHistory(db, owner, vehicleId, key) {
  const vehicle = db.one('SELECT id,model,year,currentKm FROM vehicles WHERE ownerId=? AND id=?', owner, vehicleId)
  if (!vehicle) fail(404)
  const detail = key.match(/^GET \/api\/services\/([^/]+)$/)
  if (detail) {
    const [service] = history(db, vehicle.id, detail[1])
    if (!service) fail(404)
    return [200, { service }]
  }
  if (key !== 'GET /api/services' && key !== 'GET /api/dashboard') fail(404)
  const items = history(db, vehicle.id)
  if (key === 'GET /api/services') return [200, { items }]
  return [
    200,
    { vehicle, dueParts: dueParts(items, vehicle.currentKm), recentServices: items.slice(0, 2),
      mileageLastConfirmedAt: lastConfirmed(db, vehicleId) },
  ]
}
const tehran = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran' })
function save(db, owner, vehicle, b, previous) {
  fields(
    b,
    'operationId id expectedVersion date serviceKm pendingCurrentKm expectedCurrentKm specialistId newSpecialist serviceLocation parts',
  )
  if (!previous) check(b.expectedVersion === null, 'expectedVersion')
  const { id, date } = b
  const today = tehran.format(new Date())
  check(
    typeof date === 'string' &&
      /^\d{4}-\d\d-\d\d$/.test(date) &&
      date >= '1900-01-01' &&
      date <= today &&
      Number.isFinite(Date.parse(date)) &&
      new Date(date).toISOString().startsWith(date),
    'date',
  )
  check(date === today || b.pendingCurrentKm == null, 'pendingCurrentKm')
  const km = number(b.serviceKm, 'serviceKm')
  check(
    vehicle.currentKm == null || km <= vehicle.currentKm,
    'serviceKm',
    null,
    'invalid',
    'کیلومتر فعلی خودرو ی شما از کیلومتر این سرویس کمتر است.  کیلومتر خودرو ی خود یا اطلاعات سرویس را اصلاح کنید.',
  )
  check(
    !db.one(
      `SELECT 1 FROM services WHERE vehicleId=? AND id<>? AND
    ((date<? AND serviceKm>?) OR (date>? AND serviceKm<?))`,
      vehicle.id,
      id,
      date,
      km,
      date,
      km,
    ),
    'serviceKm',
    null,
    'mileage_order',
    'کارکرد با ترتیب سوابق سازگار نیست.',
  )
  const parts = partsFor(b.parts, previous?.parts)
  if (!previous) {
    const existing = db.one('SELECT vehicleId=? AS owned FROM services WHERE id=?', vehicle.id, id)
    if (existing) fail(existing.owned ? 409 : 404)
  }
  const specialist = specialistFor(db, owner, b)
  const snapshot =
    previous && previous.specialistId === (specialist?.id ?? null)
      ? previous.specialistName
      : (specialist?.name ?? null)
  const location = text(b.serviceLocation, 'serviceLocation', false, 500)
  if (previous) {
    db.run(
      'UPDATE services SET date=?,serviceKm=?,specialistId=?,specialistName=?,serviceLocation=?,version=version+1 WHERE id=? AND vehicleId=?',
      date,
      km,
      specialist?.id ?? null,
      snapshot,
      location,
      id,
      vehicle.id,
    )
    db.run('DELETE FROM service_parts WHERE serviceId=?', id)
  } else
    db.run(
      `INSERT INTO services(id,vehicleId,date,serviceKm,specialistId,specialistName,serviceLocation)
    VALUES(?,?,?,?,?,?,?)`,
      id,
      vehicle.id,
      date,
      km,
      specialist?.id ?? null,
      snapshot,
      location,
    )
  for (const p of parts) {
    const existing = db.one(
      'SELECT vehicleId=? AS owned FROM service_parts p JOIN services s ON s.id=p.serviceId WHERE p.id=?',
      vehicle.id,
      p.id,
    )
    if (existing) fail(existing.owned ? 409 : 404)
    db.run(
      'INSERT INTO service_parts VALUES(?,?,?,?,?,?,?,?,?,?)',
      p.id,
      id,
      p.type,
      p.customName,
      p.partKey,
      p.brand,
      p.price,
      p.intervalKm,
      p.intervalSource,
      p.noDueDate,
    )
  }
  return history(db, vehicle.id, id)[0]
}
function specialistFor(db, owner, { newSpecialist: s, specialistId }) {
  if (specialistId != null) {
    check(s == null, 'newSpecialist')
    const existing = db.one(
      'SELECT id,name FROM specialists WHERE ownerId=? AND id=?',
      owner,
      uuid(specialistId, 'specialistId'),
    )
    if (!existing) fail(404)
    return existing
  }
  if (s == null) return null
  return createSpecialist(db, owner, s, false)[1].specialist
}
const writable = 'name category phone address notes neshanId'
function details(s) {
  return {
    name: text(s.name, 'name', true),
    category: text(s.category, 'category'),
    phone: text(s.phone, 'phone'),
    address: text(s.address, 'address', false, 500),
    notes: text(s.notes, 'notes', false, 1000),
    neshanId: text(s.neshanId, 'neshanId'),
  }
}
const selectSpecialists = `SELECT id,name,category,phone,address,notes,neshanId,
 (SELECT count(*) FROM services WHERE vehicleId=? AND specialistId=s.id) AS visitCount FROM specialists s WHERE ownerId=?`
function createSpecialist(db, owner, s, replay, vehicleId=null) {
  fields(s, 'id ' + writable)
  const id = uuid(s.id)
  const data = details(s)
  if (db.one('SELECT 1 FROM deleted_specialist_ids WHERE ownerId=? AND id=?', owner, id))
    fail(409, undefined, 'specialist_deleted')
  const existing = db.one(selectSpecialists + ' AND id=?', vehicleId, owner, id)
  if (existing && replay && Object.keys(data).every((k) => existing[k] === data[k]))
    return [200, { specialist: existing }]
  if (
    !db.run(
      'INSERT INTO specialists VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING',
      id,
      owner,
      ...Object.values(data),
    ).changes
  )
    fail(existing ? 409 : 404)
  return [201, { specialist: { id, ...data, visitCount: 0 } }]
}
function specialists(db, owner, vehicleId, method, id, b) {
  if (!id) {
    if (method === 'GET') return [200, { items: db.all(selectSpecialists, vehicleId, owner) }]
    if (method === 'POST') return createSpecialist(db, owner, b, true, vehicleId)
    fail(404)
  }
  if (method === 'GET' && ['search', 'geocode'].includes(id)) fail(503)
  const specialist = db.one(selectSpecialists + ' AND id=?', vehicleId, owner, id)
  if (!specialist) fail(404)
  if (method === 'GET') {
    return [200, {
      specialist,
      visits: vehicleId ? history(db, vehicleId).filter((v) => v.specialistId === id) : [],
    }]
  }
  if (method === 'PATCH') {
    fields(b, writable)
    const data = details({ ...specialist, ...b })
    db.run(
      'UPDATE specialists SET name=?,category=?,phone=?,address=?,notes=?,neshanId=? WHERE ownerId=? AND id=?',
      ...Object.values(data),
      owner,
      id,
    )
    return [200, { specialist: { ...specialist, ...data } }]
  }
  if (method !== 'DELETE') fail(404)
  fields(b, '')
  db.run('INSERT INTO deleted_specialist_ids VALUES(?,?)', owner, id)
  db.run('DELETE FROM specialists WHERE ownerId=? AND id=?', owner, id)
  return [204]
}
