const { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } = require('node:crypto')
const { fail, check, fields, digits } = require('./domain')
const minute = 60000

module.exports = function createOtp(
  db,
  { mobileOf, validatePassword, derive },
  { send, now = Date.now } = {},
) {
  if (!send) return () => fail(503)
  const secret = randomBytes(32)
  const pending = new Map()
  const rates = new Map()
  let sweep = 0
  function throttle(key, max, window) {
    const time = now()
    if (time >= sweep) {
      for (const map of [pending, rates])
        for (const [k, item] of map) if (item.expires <= time) map.delete(k)
      sweep = time + minute
    }
    let count = rates.get(key)
    if (!count || count.expires <= time) {
      if (rates.size >= 10000) fail(429)
      count = { expires: time + window, used: 0 }
      rates.set(key, count)
    }
    if (++count.used > max) fail(429)
  }
  function digest(key, code) {
    return createHmac('sha256', secret)
      .update(key + ':' + code)
      .digest()
  }
  async function issue(key, user, session, draft) {
    const code = String(randomInt(100000, 1000000))
    const entry = {
      owner: user.id,
      draft,
      session,
      mac: digest(draft ? key + ':' + session : key, code),
      expires: now() + 2 * minute,
      left: 5,
      ready: false,
    }
    pending.set(key, entry)
    if (draft) setTimeout(() => {
      if (pending.get(key) === entry) pending.delete(key)
    }, 2 * minute).unref()
    try {
      await send(user.mobile, code, db)
      entry.ready = true
    } catch {
      if (pending.get(key) === entry) pending.delete(key)
      fail(503)
    }
  }
  function consume(key, code, session) {
    const entry = pending.get(key)
    const value = typeof code === 'string' ? digits(code) : ''
    const context = entry?.draft ? key + ':' + entry.session : key
    const matches = timingSafeEqual(digest(context, value), entry?.mac ?? Buffer.alloc(32))
    const eligible = entry?.ready && entry.expires > now() && entry.session === session
    if (eligible && (--entry.left === 0 || matches)) pending.delete(key)
    check(
      eligible && matches && /^\d{6}$/.test(value),
      'code',
      null,
      'invalid',
      'کد معتبر نیست یا زمان آن گذشته است.',
    )
    return entry.draft ?? entry.owner
  }
  function limitDelivery(mobile) {
    const time = now()
    const key = createHash('sha256').update(mobile).digest('hex')
    db.transaction(() => {
      db.run('DELETE FROM otp_delivery_limits WHERE expires<=?', time)
      const prior = db.one('SELECT used,nextAt FROM otp_delivery_limits WHERE key=?', key)
      if (prior && prior.nextAt > time) fail(429)
      const used = (prior?.used ?? 0) + 1
      throttle('global-delivery', 10, minute)
      db.run(`INSERT INTO otp_delivery_limits(key,used,nextAt,expires) VALUES(?,?,?,?)
        ON CONFLICT(key) DO UPDATE SET used=excluded.used,nextAt=excluded.nextAt,expires=excluded.expires`,
        key, used, time + (used >= 3 ? 15 : 2) * minute, time + 15 * minute)
    })
  }
  async function requestReset(scope, mobile) {
    if (pending.get(scope)?.expires > now()) return
    const target = db.one(
      'SELECT id,mobile FROM accounts WHERE mobile=? AND mobileVerifiedAt IS NOT NULL',
      mobile,
    )
    if (!target) return
    limitDelivery(mobile)
    await issue(scope, target)
  }
  return async function otp(key, b, ip, owner, session) {
    // The client can only confirm this snapshot, never resubmit credentials at confirmation.
    if (key === 'signup') {
      throttle('send:' + ip, 20, 15 * minute)
      const scope = 'signup:' + b.mobile
      limitDelivery(b.mobile)
      const challengeId = randomBytes(32).toString('hex')
      const salt = randomBytes(16)
      const { password, ...profile } = b
      const secret = await derive(password, salt, 64)
      await issue(scope, profile, challengeId, { profile, salt, secret })
      return [202, { challengeId }]
    }
    if (key === 'confirmSignup') {
      fields(b, 'mobile challengeId code')
      throttle('check:' + ip, 60, 15 * minute)
      return consume('signup:' + mobileOf(b.mobile), b.code, b.challengeId)
    }
    const start = key.endsWith('/request')
    const reset = !owner
    fields(b, reset ? (start ? 'mobile' : 'mobile code password') : start ? '' : 'code')
    throttle((start ? 'send:' : 'check:') + ip, start ? 20 : 60, 15 * minute)
    const user = reset
      ? null
      : db.one('SELECT id,mobile,mobileVerifiedAt FROM accounts WHERE id=?', owner)
    const mobile = reset ? mobileOf(b.mobile) : user.mobile
    const scope = (reset ? 'reset:' : 'verify:') + mobile
    if (start) {
      if (reset) {
        // Keep account lookup, cooldown and delivery outcomes out of the public response.
        setImmediate(() => requestReset(scope, mobile).catch(() => {}))
        return [202, { accepted: true }]
      }
      if (!user.mobileVerifiedAt) {
        limitDelivery(mobile)
        await issue(scope, user, session)
      }
    } else if (reset) {
      validatePassword(b.password)
      const id = consume(scope, b.code)
      const salt = randomBytes(16)
      const hash = await derive(b.password, salt, 64)
      db.transaction(() => {
        const updated = db.run(
          'UPDATE accounts SET passwordHash=?,passwordSalt=? WHERE id=? AND mobile=? AND mobileVerifiedAt IS NOT NULL',
          hash,
          salt,
          id,
          mobile,
        )
        check(updated.changes, 'code')
        db.run('DELETE FROM sessions WHERE ownerId=?', id)
      })
    } else {
      consume(scope, b.code, session)
      db.run('UPDATE accounts SET mobileVerifiedAt=? WHERE id=?', new Date(now()).toISOString(), owner)
    }
    return [204]
  }
}
