// Record a current odometer confirmation only inside the caller's successful transaction.
// The caller validates ownership and performs the mileage mutation before this upsert.
function confirmMileage(db, vehicleId, now) {
  db.run(`INSERT INTO vehicle_mileage_confirmations(vehicleId,confirmedAt) VALUES(?,?)
    ON CONFLICT(vehicleId) DO UPDATE SET confirmedAt=excluded.confirmedAt`, vehicleId, now)
}
function lastConfirmed(db, vehicleId) {
  return db.one('SELECT confirmedAt FROM vehicle_mileage_confirmations WHERE vehicleId=?', vehicleId)?.confirmedAt ?? null
}
module.exports = {confirmMileage,lastConfirmed}
