const http = require('node:http')
const { randomBytes, randomUUID, createHash, timingSafeEqual, scrypt } = require('node:crypto')
const derive = require('node:util').promisify(scrypt)
const { Failure, fail, check, fields, digits, number, text, uuid } = require('./src/domain')
const hash = (s) => createHash('sha256').update(s).digest('hex')

async function read(req, binary = false) {
  const chunks = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    if ((size += chunk.length) > (binary ? 2097152 : 131072)) fail(413)
    chunks.push(chunk)
  }
  if (binary) return Buffer.concat(chunks)
  if (!size) return {}
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') fail(415)
  try {
    return JSON.parse(
      new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks)),
      (field, value) => {
        if (typeof value === 'number') check(Number.isFinite(value), field)
        return value
      },
    )
  } catch (error) {
    if (error instanceof Failure) throw error
    fail(400)
  }
}

const { realpath, readFile } = require('node:fs/promises')
const { join, extname } = require('node:path')
const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.avif': 'image/avif',
}
async function publicFile(root, path) {
  let name
  try {
    name = decodeURIComponent(path.slice(1))
  } catch {
    fail(400)
  }
  if (!name) name = 'index.html'
  if (name==='admin'||name==='admin/') name='admin.html'
  const ext = extname(name)
  const client = /^client\/(?:[\p{L}\p{N}_-]+\/)*[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*\.js$/u.test(name)
  const asset = /^assets\/(?:[\p{L}\p{N}_-]+\/)*[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u.test(name)
  if (
    ![
      'index.html',
      'admin.html',
      'style.css',
      'app.js',
      'storage.js',
      'manifest.webmanifest',
      'service-worker.js',
    ].includes(name) &&
    !client &&
    !(asset && Object.hasOwn(mimeTypes, ext) && !['.html', '.js', '.css', '.webmanifest'].includes(ext))
  )
    fail(404)
  try {
    const file = join(await realpath(root), name)
    if ((await realpath(file)) !== file) fail(404)
    return [200, await readFile(file), undefined, mimeTypes[ext]]
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code)) fail(404)
    throw error
  }
}
function createServer(file, root = __dirname, publicOrigin, otpOptions, neshanOptions, {now=Date.now,supportAdminCredential} = {}) {
  const publicHost = publicOrigin && new URL(publicOrigin).host
  const db = require('./src/db').open(file)
  const otp = require('./src/otp')(db, { mobileOf, validatePassword, derive }, otpOptions)
  const neshan = require('./src/neshan').createNeshan(neshanOptions)
  const admin = require('./src/admin').createAdmin({credential:supportAdminCredential,now})
  const support = require('./src/support').createSupport({staffConfigured:admin.configured,now})
  const { one, run, transaction } = db
  const attempts = new Map()
  function garage(owner) {
    return db.all('SELECT id,model,year,currentKm FROM vehicles WHERE ownerId=? ORDER BY rowid', owner)
  }
  function profile(owner) {
    const vehicles = garage(owner)
    return {
      account: one('SELECT id,mobile,mobileVerifiedAt,name,lastName,city FROM accounts WHERE id=?', owner),
      vehicles,
      vehicle: vehicles[0] ?? null,
    }
  }
  function ownedVehicle(owner, id) {
    const vehicle = one('SELECT id,model,year,currentKm FROM vehicles WHERE ownerId=? AND id=?', owner, uuid(id, 'x-vehicle-id').toLowerCase())
    if (!vehicle) fail(404)
    return vehicle
  }
  function addVehicle(owner, b, id) {
    const model = text(b.model, 'model', true)
    const year = b.year == null ? null : number(b.year, 'year', 9999)
    const currentKm = b.currentKm == null ? null : number(b.currentKm, 'currentKm')
    const old = one('SELECT id,ownerId,model,year,currentKm FROM vehicles WHERE id=?', id)
    if (old) {
      if (old.ownerId !== owner) fail(404)
      if (old.model !== model || old.year !== year || old.currentKm !== currentKm) fail(409)
      return [200, { vehicle: ownedVehicle(owner, id), vehicles: garage(owner) }]
    }
    run('INSERT INTO vehicles(id,ownerId,model,year,currentKm) VALUES(?,?,?,?,?)', id, owner, model, year, currentKm)
    if (currentKm != null) require('./src/mileage').confirmMileage(db, id, now())
    return [201, { vehicle: ownedVehicle(owner, id), vehicles: garage(owner) }]
  }
  function mobileOf(value) {
    const mobile = digits(text(value, 'mobile', true)).replace(/^09/, '+989')
    check(/^\+989\d{9}$/.test(mobile), 'mobile')
    return mobile
  }
  async function auth(b, register, ip) {
    fields(b, register ? 'mobile password model name city year currentKm' : 'mobile password')
    const mobile = mobileOf(b.mobile)
    if (register && b.model == null) check(b.year == null && b.currentKm == null, 'model')
    if (register && (publicOrigin || otpOptions?.requireSignup)) {
      validatePassword(b.password)
      return otp('signup', {
        mobile, password: b.password,
        model: b.model == null ? null : text(b.model, 'model', true),
        name: text(b.name, 'name'),
        city: text(b.city, 'city'),
        year: b.year == null ? null : number(b.year, 'year', 9999),
        currentKm: b.currentKm == null ? null : number(b.currentKm, 'currentKm'),
      }, ip)
    }
    limit(b.password, ip, mobile)
    const user = one('SELECT id,passwordHash,passwordSalt FROM accounts WHERE mobile=?', mobile)
    const salt = register ? randomBytes(16) : (user?.passwordSalt ?? randomBytes(16))
    const secret = await derive(b.password, salt, 64)
    if (!register && (!user || !timingSafeEqual(secret, user.passwordHash))) fail(401)
    return createSession(b, register, mobile, user, salt, secret)
  }
  function validatePassword(password) {
    check(
      typeof password === 'string' &&
        password.isWellFormed() &&
        [...password].length >= 8 &&
        [...password].length <= 128,
      'password',
      null,
      'invalid',
      'رمز باید ۸ تا ۱۲۸ نویسه باشد.',
    )
  }
  function limit(password, ip, mobile) {
    validatePassword(password)
    const now = Date.now()
    for (const [key, item] of attempts) if (item.until <= now) attempts.delete(key)
    for (const key of [ip, mobile]) {
      const item = attempts.get(key) ?? { until: now + 60000, count: 0 }
      attempts.set(key, item)
      if (++item.count > (key === ip ? 60 : 10)) fail(429)
    }
  }
  function createSession(b, register, mobile, user, salt, secret, verifiedAt = null) {
    return transaction(() => {
      const owner = register ? randomUUID() : user.id
      if (
        !register &&
        !one('SELECT 1 FROM accounts WHERE id=? AND passwordHash=?', owner, user.passwordHash)
      )
        fail(401)
      if (register) {
        if (one('SELECT 1 FROM accounts WHERE mobile=?', mobile)) {
          if (verifiedAt) check(false, 'code', null, 'invalid', 'کد معتبر نیست یا زمان آن گذشته است.')
          fail(409)
        }
        run(
          'INSERT INTO accounts(id,mobile,passwordHash,passwordSalt,mobileVerifiedAt,name,city) VALUES(?,?,?,?,?,?,?)',
          owner,
          mobile,
          secret,
          salt,
          verifiedAt,
          text(b.name, 'name'),
          text(b.city, 'city'),
        )
        if (b.model != null) addVehicle(owner, b, randomUUID())
        else check(b.year == null && b.currentKm == null, 'model')
      }
      const token = randomBytes(32).toString('hex')
      run('DELETE FROM sessions WHERE expiresAt<=?', Date.now())
      run('INSERT INTO sessions VALUES(?,?,?)', hash(token), owner, Date.now() + 86400000)
      return [register ? 201 : 200, profile(owner), token]
    })
  }
  async function route(req) {
    const rawPath = req.url.split('?')[0]
    const path = rawPath.startsWith('/api/')
      ? rawPath.replace(/\/[a-f\d-]{36}(?=\/|$)/gi, (id) => id.toLowerCase())
      : rawPath
    const key = req.method + ' ' + path
    const { host, origin } = req.headers
    let ip = req.socket.remoteAddress
    if (publicOrigin) {
      // Hosted ingress must be proxy-only and overwrite these headers.
      if (
        host !== publicHost ||
        req.headers['x-forwarded-host'] !== publicHost ||
        req.headers['x-forwarded-proto'] !== 'https'
      )
        fail(400)
      ip = req.headers['x-real-ip']
      if (!require('node:net').isIP(ip)) fail(400)
      if ((req.method !== 'GET' || origin !== undefined) && origin !== publicOrigin) fail(400)
    } else {
      if (!['localhost', '127.0.0.1'].some((h) => host === h + ':' + req.socket.localPort)) fail(400)
      if (req.method !== 'GET' && origin !== (req.socket.encrypted ? 'https://' : 'http://') + host)
        fail(400)
    }
    if (!path.startsWith('/api/')) {
      if (req.method !== 'GET') fail(404)
      return publicFile(root, path)
    }
    const receipt = path.match(/^\/api\/services\/([^/]+)\/receipt$/)
    const b = req.method === 'GET' ? {} : await read(req, Boolean(receipt && req.method === 'PUT'))
    if(path.startsWith('/api/admin/'))return admin.route(req,db,key,b,ip,new URL(req.url,'http://localhost').searchParams,support)
    if (key === 'POST /api/auth/register/confirm') {
      const { profile, salt, secret } = await otp('confirmSignup', b, ip)
      return createSession(profile, true, profile.mobile, null, salt, secret, new Date().toISOString())
    }
    if (key === 'POST /api/auth/register' || key === 'POST /api/auth/login')
      return auth(b, path.endsWith('register'), ip)
    if (key === 'POST /api/auth/reset/request' || key === 'POST /api/auth/reset/confirm')
      return otp(key, b, ip)
    const tokenHash = hash(req.headers.cookie?.match(/(?:^|;\s*)sid=([a-f0-9]{64})(?:;|$)/)?.[1] ?? '')
    const owner = one(
      'SELECT ownerId FROM sessions WHERE tokenHash=? AND expiresAt>?',
      tokenHash,
      Date.now(),
    )?.ownerId
    const expectedOwner = req.headers['x-expected-owner']
    if (!owner || (expectedOwner !== undefined && expectedOwner !== owner)) fail(401)
    if (path.startsWith('/api/support/'))
      return support(db, owner, key, b, new URL(req.url, 'http://localhost').searchParams)
    if (key === 'POST /api/me/mobile/request' || key === 'POST /api/me/mobile/verify')
      return otp(key, b, ip, owner, tokenHash)
    if (key === 'GET /api/notifications' || key === 'GET /api/notifications/preferences' ||
      key === 'PATCH /api/notifications/preferences')
      return require('./src/notifications')(db, owner, key, b, now)
    const vehicleHeader = req.headers['x-vehicle-id']
    if (receipt) return require('./src/receipt')(db, owner, ownedVehicle(owner, vehicleHeader).id, receipt[1], req, b)
    if (key === 'GET /api/me') return [200, profile(owner)]
    if (key === 'GET /api/vehicles') return [200, { vehicles: garage(owner) }]
    if (key === 'POST /api/vehicles') return transaction(() => {
      fields(b, 'id model year currentKm')
      return addVehicle(owner, b, uuid(b.id).toLowerCase())
    })
    const vehicleEdit = key.match(/^PATCH \/api\/vehicles\/([^/]+)$/)
    if (vehicleEdit) return transaction(() => {
      fields(b, 'model year')
      const vehicle = ownedVehicle(owner, vehicleEdit[1])
      const model = 'model' in b ? text(b.model, 'model', true) : vehicle.model
      const year = 'year' in b ? (b.year == null ? null : number(b.year, 'year', 9999)) : vehicle.year
      run('UPDATE vehicles SET model=?,year=? WHERE id=? AND ownerId=?', model, year, vehicle.id, owner)
      return [200, { vehicle: ownedVehicle(owner, vehicle.id), vehicles: garage(owner) }]
    })
    if (key === 'GET /api/onboarding')
      return [200, { completed: !!one('SELECT 1 FROM onboarding_state WHERE ownerId=?', owner) }]
    if (key === 'POST /api/onboarding') {
      fields(b, '')
      check(Object.keys(b).length === 0, 'body')
      return transaction(() => {
        run('INSERT INTO onboarding_state(ownerId) VALUES(?) ON CONFLICT(ownerId) DO NOTHING', owner)
        return [200, { completed: true }]
      })
    }

    if (key === 'DELETE /api/me') {
      fields(b, 'password')
      const user = one('SELECT mobile,passwordHash,passwordSalt FROM accounts WHERE id=?', owner)
      limit(b.password, ip, user.mobile)
      const secret = await derive(b.password, user.passwordSalt, 64)
      if (!timingSafeEqual(secret, user.passwordHash)) fail(401)
      return transaction(() => {
        if (
          !one(
            'SELECT 1 FROM sessions WHERE tokenHash=? AND ownerId=? AND expiresAt>?',
            tokenHash,
            owner,
            Date.now(),
          )
        )
          fail(401)
        run('DELETE FROM accounts WHERE id=?', owner)
        return [204, null, '']
      })
    }
    if (key === 'PATCH /api/me')
      return transaction(() => {
        fields(b, 'name lastName city')
        const { account } = profile(owner)
        const name = 'name' in b ? text(b.name, 'name') : account.name
        const city = 'city' in b ? text(b.city, 'city') : account.city
        const lastName = 'lastName' in b ? text(b.lastName, 'lastName') : account.lastName
        run('UPDATE accounts SET name=?,lastName=?,city=? WHERE id=?', name,lastName,city,owner)
        return [200, profile(owner)]
      })
    if (key === 'POST /api/auth/logout') {
      fields(b, '')
      run('DELETE FROM sessions WHERE tokenHash=?', tokenHash)
      return [204, null, '']
    }
    if (key === 'GET /api/specialists/search' || key === 'GET /api/specialists/geocode')
      return neshan(path.split('/').at(-1), new URL(req.url, 'http://localhost').searchParams, owner, ip)
    const scoped = /^\/api\/(dashboard|services|vehicle\/mileage|operations)(?:\/|$)/.test(path)
    const vehicle = scoped || vehicleHeader !== undefined ? ownedVehicle(owner, vehicleHeader) : null
    return require('./src/records')(db, owner, vehicle?.id ?? null, key, b, req.method + ' ' + rawPath, now)
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    try {
      const [status, data, token, mime, cookieName='sid'] = await route(req)
      if (mime) {
        res.setHeader('X-Content-Type-Options', 'nosniff')
        res.setHeader('Content-Type', mime)
        if(/^\/admin(?:\.html|\/)?(?:\?|$)/.test(req.url)){
          res.setHeader('Content-Security-Policy',"default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
          res.setHeader('X-Frame-Options','DENY')
          res.setHeader('Referrer-Policy','no-referrer')
        }
        return res.writeHead(status).end(data)
      }
      if (token !== undefined)
        res.setHeader(
          'Set-Cookie',
          `${cookieName}=${token}; HttpOnly; SameSite=Strict; Path=${cookieName==='support_sid'?'/api/admin':'/'}; Max-Age=${token ? cookieName==='support_sid'?28800:86400 : 0}${publicOrigin || req.socket.encrypted ? '; Secure' : ''}`,
        )
      res.writeHead(status).end(status === 204 ? undefined : JSON.stringify(data))
    } catch (error) {
      const e = error instanceof Failure ? error : new Failure(500)
      res.writeHead(e.status).end(JSON.stringify(e.body))
    }
  })
  return server.once('close', db.close)
}
function configuration(env) {
  const {
    APP_MODE = 'local',
    PUBLIC_ORIGIN: origin,
    TRUST_PROXY,
    PORT,
    RAILWAY_VOLUME_MOUNT_PATH,
    DATA_DIR,
  } = env
  if (APP_MODE === 'local') {
    if (
      [origin, TRUST_PROXY, RAILWAY_VOLUME_MOUNT_PATH, DATA_DIR, env.RAILWAY_PROJECT_ID].some(
        (v) => v !== undefined,
      )
    )
      throw Error('Hosted settings require APP_MODE=hosted')
    return {
      host: '127.0.0.1',
      port: 3000,
      file: join(require('node:os').homedir(), '.mashin-man.sqlite'),
    }
  }
  if (APP_MODE !== 'hosted' || TRUST_PROXY !== '1')
    throw Error('Expected APP_MODE=hosted and TRUST_PROXY=1')
  if (!/^[1-9]\d{0,4}$/.test(PORT) || Number(PORT) > 65535) throw Error('Invalid PORT')
  const url = URL.parse(origin)
  if (!url || url.protocol !== 'https:' || url.origin !== origin || !/^[-a-z0-9.]+$/.test(url.hostname))
    throw Error('PUBLIC_ORIGIN must be a canonical HTTPS origin without a trailing slash')
  if (
    (RAILWAY_VOLUME_MOUNT_PATH ?? DATA_DIR) !== '/data' ||
    (env.RAILWAY_PROJECT_ID && !RAILWAY_VOLUME_MOUNT_PATH) ||
    (DATA_DIR !== undefined && DATA_DIR !== '/data')
  )
    throw Error('Mount a persistent volume at /data')
  return { host: '0.0.0.0', port: Number(PORT), origin, file: '/data/mashin-man.sqlite' }
}
module.exports = { createServer, configuration }
if (require.main === module) {
  const { file, host, port, origin } = configuration(process.env)
  createServer(file, __dirname, origin, require('./src/amoot')(process.env)).listen(port, host)
}
