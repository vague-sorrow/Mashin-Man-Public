const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { open } = require('../../src/db')
const { createServer } = require('../../server')
const http = require('node:http')

function fixture(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'mashin-v7-backup-'))
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }))
  const file = join(dir, 'test.sqlite')
  const fresh = open(file)
  try {
    fresh.run('INSERT INTO accounts(id,mobile,passwordHash,passwordSalt,mobileVerifiedAt,name,city) VALUES(?,?,?,?,?,?,?)','owner','+989123456789',Buffer.from('hash'),Buffer.from('salt'),null,'name',null)
    fresh.run('INSERT INTO vehicles VALUES(?,?,?,?,?)','car','owner','A',1400,900)
    fresh.run('INSERT INTO services(id,vehicleId,date,serviceKm) VALUES(?,?,?,?)','service','car','2020-01-01',800)
    fresh.run('INSERT INTO service_parts(id,serviceId,partKey) VALUES(?,?,?)','part','service','engine_oil')
    fresh.run('INSERT INTO receipts VALUES(?,?,?)','service','image/png',Buffer.from('synthetic-receipt'))
    fresh.run("INSERT INTO operations(ownerId,operationId,state,vehicleId) VALUES(?,?,'cancelled',?)",'owner','operation','car')
    fresh.run('INSERT INTO onboarding_state VALUES(?)','owner')
  } finally { fresh.close() }
  const snapshots = () => fs.readdirSync(dir).filter(name => /\.pre-v7-.+\.sqlite$/.test(name))
  assert.deepEqual(snapshots(),[]) // brand-new version 0 creates no backup
  const legacy = new DatabaseSync(file)
  legacy.exec(`PRAGMA foreign_keys=OFF; BEGIN;
    CREATE TABLE vehicles_v6(id TEXT PRIMARY KEY,ownerId TEXT UNIQUE NOT NULL REFERENCES accounts ON DELETE CASCADE,
      model TEXT NOT NULL,year INTEGER,currentKm INTEGER CHECK(currentKm>=0));
    INSERT INTO vehicles_v6 SELECT * FROM vehicles;
    DROP TABLE vehicles; ALTER TABLE vehicles_v6 RENAME TO vehicles;
    ALTER TABLE operations DROP COLUMN vehicleId;
    ALTER TABLE accounts DROP COLUMN lastName;
    DROP TABLE notification_preferences;
    PRAGMA user_version=6; COMMIT; PRAGMA foreign_keys=ON;
    PRAGMA journal_mode=WAL; UPDATE vehicles SET currentKm=1000;`)
  t.after(() => { if (legacy.isOpen) legacy.close() })
  return { dir,file,snapshots,legacy }
}
function content(db) {
  return Object.fromEntries(['accounts','vehicles','services','service_parts','receipts','operations','onboarding_state']
    .map(table => [table,db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all()]))
}

test('pre-v7 private snapshot preserves v6 schema, committed WAL content and all existing records', async t => {
  const {dir,file,snapshots,legacy} = fixture(t)
  const before = content(legacy)
  assert.equal(before.vehicles[0].currentKm,1000)
  assert.ok(fs.existsSync(file+'-wal'))
  const migrated = open(file)
  try {
    assert.equal(migrated.one('PRAGMA user_version').user_version,7)
    assert.equal(migrated.one('SELECT currentKm FROM vehicles').currentKm,1000)
    assert.equal(migrated.one('SELECT vehicleId FROM operations').vehicleId,'car')
  } finally { migrated.close(); legacy.close() }
  assert.equal(snapshots().length,1)
  const backupPath = join(dir,snapshots()[0])
  if (process.platform !== 'win32') assert.equal(fs.statSync(backupPath).mode & 0o777,0o600)
  const shot = new DatabaseSync(backupPath,{readOnly:true})
  try {
    assert.equal(shot.prepare('PRAGMA user_version').get().user_version,6)
    assert.equal(shot.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
    assert.deepEqual(content(shot),before)
  } finally { shot.close() }
  open(file).close() // v7 reopens without another backup
  assert.equal(snapshots().length,1)
  const server = createServer(file)
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve))
  try {
    const origin = 'http://127.0.0.1:' + server.address().port
    for (const path of ['/' + snapshots()[0], '/assets/' + snapshots()[0]]) {
      const response = await new Promise((resolve,reject) => http.get(origin+path,resolve).on('error',reject))
      response.resume()
      assert.equal(response.statusCode,404)
    }
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

test('pre-v7 snapshot creation failure aborts before any schema or row mutation', t => {
  const {file,snapshots,legacy} = fixture(t)
  const before = content(legacy)
  const original = fs.openSync
  t.mock.method(fs,'openSync',(path,...args) => {
    if (typeof path==='string' && path.includes('.pre-v7-')) throw Error('simulated backup storage failure')
    return original(path,...args)
  })
  assert.throws(() => open(file),/Pre-v7 database snapshot failed; migration not started/)
  assert.equal(legacy.prepare('PRAGMA user_version').get().user_version,6)
  assert.deepEqual(content(legacy),before)
  assert.deepEqual(snapshots(),[])
  legacy.close()
})

test('pre-v7 snapshot flush failure removes the invalid copy and leaves original v6 intact', t => {
  const {file,snapshots,legacy} = fixture(t)
  const before = content(legacy)
  t.mock.method(fs,'fsyncSync',() => { throw Error('simulated storage flush failure') })
  assert.throws(() => open(file),/Pre-v7 database snapshot failed; migration not started/)
  assert.equal(legacy.prepare('PRAGMA user_version').get().user_version,6)
  assert.deepEqual(content(legacy),before)
  assert.deepEqual(snapshots(),[])
  legacy.close()
})

test('pre-v7 integrity verification failure preserves previous snapshots and original v6', t => {
  const {dir,file,snapshots,legacy} = fixture(t)
  const before = content(legacy)
  const prior = join(dir,'test.sqlite.pre-v7-prior.sqlite')
  legacy.prepare('VACUUM INTO ?').run(prior)
  const priorBytes = fs.readFileSync(prior)
  const prepare = DatabaseSync.prototype.prepare
  t.mock.method(DatabaseSync.prototype,'prepare',function(sql,...args) {
    if (sql === 'PRAGMA integrity_check') return { all: () => [{integrity_check:'simulated corrupt snapshot'}] }
    return prepare.call(this,sql,...args)
  })
  assert.throws(() => open(file),/Pre-v7 database snapshot failed; migration not started/)
  assert.equal(legacy.prepare('PRAGMA user_version').get().user_version,6)
  assert.deepEqual(content(legacy),before)
  assert.deepEqual(snapshots(),['test.sqlite.pre-v7-prior.sqlite'])
  assert.deepEqual(fs.readFileSync(prior),priorBytes)
  legacy.close()
})
