const { dueParts, fields, check, labels } = require('./domain')
const priority = { overdue: 0, due: 1, near: 2 }
const statuses = Object.keys(priority)
const intervals = [0, 7, 14, 30]
const day = 86400000

module.exports = function notifications(db, owner, key, body, now=Date.now) {
  return db.transaction(() => {
    const row = db.one('SELECT near,due,overdue FROM notification_preferences WHERE ownerId=?', owner)
    const preferences = { near: row ? !!row.near : true, due: row ? !!row.due : true, overdue: row ? !!row.overdue : true,
      mileageIntervalDays: db.one('SELECT intervalDays FROM mileage_reminder_preferences WHERE ownerId=?', owner)?.intervalDays ?? 14 }
    if (key === 'PATCH /api/notifications/preferences') {
      fields(body, 'near due overdue mileageIntervalDays')
      for (const [name, value] of Object.entries(body)) {
        check(name === 'mileageIntervalDays' ? intervals.includes(value) : typeof value === 'boolean', name)
        preferences[name] = value
      }
      db.run(`INSERT INTO notification_preferences(ownerId,near,due,overdue) VALUES(?,?,?,?)
        ON CONFLICT(ownerId) DO UPDATE SET near=excluded.near,due=excluded.due,overdue=excluded.overdue`,
        owner, +preferences.near, +preferences.due, +preferences.overdue)
      if ('mileageIntervalDays' in body)
        db.run(`INSERT INTO mileage_reminder_preferences(ownerId,intervalDays) VALUES(?,?)
          ON CONFLICT(ownerId) DO UPDATE SET intervalDays=excluded.intervalDays`,owner,preferences.mileageIntervalDays)
    }
    const items = []
    const mileageItems = preferences.mileageIntervalDays === 0 ? [] : db.all(`
      SELECT v.id AS vehicleId,v.model AS vehicleModel,v.currentKm,c.confirmedAt AS lastConfirmedAt
      FROM vehicles v LEFT JOIN vehicle_mileage_confirmations c ON c.vehicleId=v.id
      WHERE v.ownerId=? AND (c.confirmedAt IS NULL OR c.confirmedAt<=?)
      ORDER BY c.confirmedAt IS NOT NULL,c.confirmedAt,v.id`, owner, now()-preferences.mileageIntervalDays*day)
      .map(row=>({kind:'mileage', ...row}))
    if (!statuses.some(status => preferences[status])) return [200, { preferences, items: mileageItems }]
    // One owner-scoped query chooses the latest service for each part key of
    // each car, using the same order as history(). No receipt or old rows loaded.
    const latest = db.all(`SELECT * FROM (
      SELECT v.id AS vehicleId,v.model AS vehicleModel,v.currentKm,
        p.id AS partId,p.partKey,p.type,p.customName,p.intervalKm,p.intervalSource,
        p.intervalKm+s.serviceKm AS dueKm,s.id AS serviceId,s.date,s.serviceKm,
        row_number() OVER (PARTITION BY v.id,p.partKey ORDER BY s.date DESC,s.serviceKm DESC,s.createdOrder DESC) AS rn
      FROM vehicles v JOIN services s ON s.vehicleId=v.id JOIN service_parts p ON p.serviceId=s.id
      WHERE v.ownerId=? AND v.currentKm IS NOT NULL
    ) WHERE rn=1`, owner)
    const groups = new Map()
    for (const row of latest) {
      if (!groups.has(row.vehicleId)) groups.set(row.vehicleId, {
        vehicleId: row.vehicleId, vehicleModel: row.vehicleModel, currentKm: row.currentKm,
        byKey: new Map(), services: [],
      })
      const group = groups.get(row.vehicleId)
      group.byKey.set(row.partKey, row.partId)
      group.services.push({
        id: row.serviceId, date: row.date, serviceKm: row.serviceKm,
        parts: [{ ...row, displayName: row.customName ?? labels.get(row.type) }],
      })
    }
    for (const { vehicleId, vehicleModel, currentKm, byKey, services } of groups.values()) {
      for (const part of dueParts(services, currentKm)) {
        if (!statuses.includes(part.status) || !preferences[part.status]) continue
        items.push({
          vehicleId, vehicleModel, partId: byKey.get(part.partKey), partKey: part.partKey,
          partLabel: part.displayName, remainingKm: part.remainingKm, status: part.status,
        })
      }
    }
    items.sort((a, b) => priority[a.status] - priority[b.status] ||
      a.remainingKm - b.remainingKm || a.vehicleId.localeCompare(b.vehicleId) || a.partKey.localeCompare(b.partKey))
    return [200, { preferences, items: [...items,...mileageItems] }]
  })
}
