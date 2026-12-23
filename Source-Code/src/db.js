const { DatabaseSync } = require('node:sqlite')
const fs = require('node:fs')
const { randomUUID } = require('node:crypto')
const { dirname } = require('node:path')

// A consistent SQLite snapshot includes committed WAL contents. Deployments
// must quiesce the previous writer before startup: VACUUM cannot be part of
// the migration transaction, and concurrent post-snapshot writes are not in it.
function snapshotV6(db) {
  const source = db.prepare('PRAGMA database_list').all().find(row => row.name === 'main')?.file
  if (!source) return // in-memory databases are disposable
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
  const destination = source + '.pre-v7-' + timestamp + '-' + randomUUID() + '.sqlite'
  let created = false
  try {
    // SQLite permits VACUUM INTO an empty file. Exclusive creation prevents
    // overwrite and sets private permissions before any account data is copied.
    const fd = fs.openSync(destination, 'wx', 0o600)
    created = true
    fs.closeSync(fd)
    db.prepare('VACUUM INTO ?').run(destination)
    const snapshot = new DatabaseSync(destination, { readOnly: true })
    try {
      const version = snapshot.prepare('PRAGMA user_version').get().user_version
      const integrity = snapshot.prepare('PRAGMA integrity_check').all()
      if (version !== 6 || integrity.length !== 1 || integrity[0].integrity_check !== 'ok')
        throw Error('Snapshot validation failed')
    } finally { snapshot.close() }
    // VACUUM INTO does not promise to flush the output file; do so before migration.
    const backupFd = fs.openSync(destination, 'r+')
    try { fs.fsyncSync(backupFd) } finally { fs.closeSync(backupFd) }
    if (process.platform !== 'win32') {
      const directoryFd = fs.openSync(dirname(destination), 'r')
      try { fs.fsyncSync(directoryFd) } finally { fs.closeSync(directoryFd) }
    }
  } catch (error) {
    // Never remove pre-existing snapshots. An incomplete copy must not masquerade
    // as a valid rollback point, and any failure must abort before schema mutation.
    if (created) {
      try { fs.unlinkSync(destination) } catch {}
    }
    throw Error('Pre-v7 database snapshot failed; migration not started', { cause: error })
  }
}
function open(file) {
  const db = new DatabaseSync(file)
  const one = (sql, ...args) => db.prepare(sql).get(...args)
  const run = (sql, ...args) => db.prepare(sql).run(...args)
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL')
  function migrate() {
    const version = one('PRAGMA user_version').user_version
    if (version > 7) throw Error('Unsupported schema')
    if (!version)
      db.exec(`
      CREATE TABLE accounts(id TEXT PRIMARY KEY,mobile TEXT UNIQUE NOT NULL,passwordHash BLOB NOT NULL,
        passwordSalt BLOB NOT NULL,mobileVerifiedAt TEXT,name TEXT,city TEXT);
      CREATE TABLE vehicles(id TEXT PRIMARY KEY,ownerId TEXT UNIQUE NOT NULL REFERENCES accounts ON DELETE CASCADE,
        model TEXT NOT NULL,year INTEGER,currentKm INTEGER CHECK(currentKm>=0));
      CREATE TABLE sessions(tokenHash TEXT PRIMARY KEY,ownerId TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE,expiresAt INTEGER NOT NULL);
      CREATE TABLE operations(ownerId TEXT REFERENCES accounts ON DELETE CASCADE,operationId TEXT,
        state TEXT NOT NULL,targetServiceId TEXT,requestHash TEXT,responseStatus INTEGER,responseJson TEXT,
        PRIMARY KEY(ownerId,operationId));
      CREATE TABLE specialists(id TEXT PRIMARY KEY,ownerId TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE,
        name TEXT NOT NULL,category TEXT,phone TEXT,address TEXT,notes TEXT,neshanId TEXT);
      CREATE TABLE services(createdOrder INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,
        vehicleId TEXT NOT NULL REFERENCES vehicles ON DELETE CASCADE,date TEXT NOT NULL,serviceKm INTEGER NOT NULL,
        specialistId TEXT REFERENCES specialists ON DELETE SET NULL,specialistName TEXT,serviceLocation TEXT,
        version INTEGER DEFAULT 1,receiptVersion INTEGER DEFAULT 0);
      CREATE INDEX history ON services(vehicleId,date,serviceKm,createdOrder);
      CREATE TABLE service_parts(id TEXT PRIMARY KEY,serviceId TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
        type TEXT,customName TEXT,partKey TEXT NOT NULL,brand TEXT,price INTEGER,intervalKm INTEGER,
        intervalSource TEXT,noDueDate INTEGER,UNIQUE(serviceId,partKey));
      PRAGMA user_version=1;`)
    if (version < 2)
      db.exec(`CREATE TABLE receipts(serviceId TEXT PRIMARY KEY REFERENCES services(id) ON DELETE CASCADE,
      mimeType TEXT NOT NULL,bytes BLOB NOT NULL CHECK(length(bytes)<=2097152));
      PRAGMA user_version=2;`)
    if (version < 3)
      db.exec(`CREATE TABLE deleted_specialist_ids(ownerId TEXT REFERENCES accounts ON DELETE CASCADE,
      id TEXT,PRIMARY KEY(ownerId,id)); PRAGMA user_version=3;`)
    if (version < 4) {
      const keys = {
        operations: 'ownerId, lower(operationId)',
        specialists: 'lower(id)',
        deleted_specialist_ids: 'ownerId, lower(id)',
        services: 'lower(id)',
        service_parts: 'lower(id)',
        receipts: 'lower(serviceId)',
      }
      for (const [table, key] of Object.entries(keys)) {
        if (one(`SELECT 1 FROM ${table} GROUP BY ${key} HAVING count(*)>1 LIMIT 1`))
          throw Error(
            `UUID case collision in ${table} (${key}). Migration rolled back. Resolve distinct IDs before retrying.`,
          )
      }
      db.exec(`PRAGMA defer_foreign_keys=ON;
        UPDATE specialists SET id=lower(id);
        UPDATE deleted_specialist_ids SET id=lower(id);
        UPDATE services SET id=lower(id),specialistId=lower(specialistId);
        UPDATE service_parts SET id=lower(id),serviceId=lower(serviceId);
        UPDATE receipts SET serviceId=lower(serviceId);
        UPDATE operations SET operationId=lower(operationId),targetServiceId=lower(targetServiceId);
        PRAGMA user_version=4;`)
      for (const row of db
        .prepare('SELECT rowid,responseJson FROM operations WHERE responseJson IS NOT NULL')
        .all()) {
        const result = JSON.parse(row.responseJson, require('./domain').normalizeIds)
        run('UPDATE operations SET responseJson=? WHERE rowid=?', JSON.stringify(result), row.rowid)
      }
    }
    if (version < 5)
      db.exec(`
      CREATE TABLE sms_budget(id INTEGER PRIMARY KEY CHECK(id=1),used INTEGER NOT NULL CHECK(used>=0));
      INSERT INTO sms_budget VALUES(1,0);
      PRAGMA user_version=5;`)
    if (version < 6)
      db.exec(`
      CREATE TABLE otp_delivery_limits(key TEXT PRIMARY KEY,used INTEGER NOT NULL,nextAt INTEGER NOT NULL,expires INTEGER NOT NULL);
      CREATE INDEX otp_delivery_expiry ON otp_delivery_limits(expires);
      PRAGMA user_version=6;`)
    if (version < 7) {
      // Foreign-key enforcement is disabled only for this transactional rebuild.
      // Children keep their original vehicle IDs and references to the unchanged table name.
      db.exec(`CREATE TABLE vehicles_v7(id TEXT PRIMARY KEY,ownerId TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE,
        model TEXT NOT NULL,year INTEGER,currentKm INTEGER CHECK(currentKm>=0));
        INSERT INTO vehicles_v7 SELECT id,ownerId,model,year,currentKm FROM vehicles ORDER BY rowid;
        DROP TABLE vehicles;
        ALTER TABLE vehicles_v7 RENAME TO vehicles;
        CREATE INDEX vehicles_owner ON vehicles(ownerId);
        ALTER TABLE operations ADD COLUMN vehicleId TEXT REFERENCES vehicles(id) ON DELETE CASCADE;
        UPDATE operations SET vehicleId=(SELECT id FROM vehicles WHERE vehicles.ownerId=operations.ownerId);
        PRAGMA user_version=7;`)
    }
    // Additive v6 extension preserves rollback compatibility with older binaries.
    // Existence means completed/skipped; no answers or completion timestamp are stored.
    db.exec(`CREATE TABLE IF NOT EXISTS onboarding_state(
      ownerId TEXT PRIMARY KEY NOT NULL REFERENCES accounts(id) ON DELETE CASCADE
    );`)
    // Additive v7 extension: omitted row means all in-app alerts are enabled.
    db.exec(`CREATE TABLE IF NOT EXISTS notification_preferences(
      ownerId TEXT PRIMARY KEY NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      near INTEGER NOT NULL CHECK(near IN (0,1)),
      due INTEGER NOT NULL CHECK(due IN (0,1)),
      overdue INTEGER NOT NULL CHECK(overdue IN (0,1))
    );`)
    // Additive and nullable; existing accounts keep their original name.
    if (!db.prepare('PRAGMA table_info(accounts)').all().some(column=>column.name==='lastName'))
      db.exec('ALTER TABLE accounts ADD COLUMN lastName TEXT;')
    // Additive v7 extension. Never infer a confirmation date for existing cars.
    db.exec(`CREATE TABLE IF NOT EXISTS vehicle_mileage_confirmations(
      vehicleId TEXT PRIMARY KEY NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
      confirmedAt INTEGER NOT NULL CHECK(confirmedAt>=0)
    );
    CREATE TABLE IF NOT EXISTS mileage_reminder_preferences(
      ownerId TEXT PRIMARY KEY NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      intervalDays INTEGER NOT NULL CHECK(intervalDays IN (0,7,14,30))
    );`)
    // Additive v7 support extension: private tickets and messages are removed with their owner.
    db.exec(`CREATE TABLE IF NOT EXISTS support_tickets(
      id TEXT PRIMARY KEY NOT NULL,
      ownerId TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      subject TEXT NOT NULL CHECK(length(subject) BETWEEN 1 AND 120),
      category TEXT NOT NULL CHECK(category IN ('technical','account','suggestion','other')),
      status TEXT NOT NULL CHECK(status IN ('open','in_review','closed')),
      createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS support_tickets_owner ON support_tickets(ownerId,createdAt,id);
    CREATE TABLE IF NOT EXISTS support_messages(
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT UNIQUE NOT NULL, ticketId TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK(role IN ('owner','staff')),
      body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 4000),
      createdAt INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS support_messages_ticket ON support_messages(ticketId,seq);`)
  }
  try {
    const version = one('PRAGMA user_version').user_version
    if (version === 6) snapshotV6(db)
    if (version < 7) {
      db.exec('PRAGMA foreign_keys=OFF')
      transaction(() => {
        migrate()
        if (one('PRAGMA foreign_key_check')) throw Error('Invalid references after migration')
      })
      db.exec('PRAGMA foreign_keys=ON')
    } else transaction(migrate)
  } catch (error) {
    db.close()
    throw error
  }
  return {
    one,
    run,
    transaction,
    all: (sql, ...args) => db.prepare(sql).all(...args),
    close: () => db.close(),
  }
}
module.exports = { open }
