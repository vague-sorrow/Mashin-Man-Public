module.exports = function amoot(env, request = fetch) {
  const mode = env.AMOOT_TRANSPORT
  if (env.APP_MODE !== 'hosted' || env.AMOOT_OTP_APPROVED !== '1' || !['form', 'json'].includes(mode))
    return
  const token = env.AMOOT_TOKEN?.trim()
  if (!token || /\s/.test(token)) return
  const allowed = env.AMOOT_TEST_MOBILES?.split(',').map((value) => value.trim())
  const publicRecipients = env.AMOOT_PUBLIC_RECIPIENTS === '1' && allowed === undefined
  const unlimited = publicRecipients && env.AMOOT_MAX_SENDS === undefined
  const limit = Number(env.AMOOT_MAX_SENDS)
  if (
    (!publicRecipients && !allowed?.every((mobile) => /^\+989\d{9}$/.test(mobile))) ||
    (!unlimited && (!/^[1-9]\d*$/.test(env.AMOOT_MAX_SENDS) || !Number.isSafeInteger(limit)))
  )
    return
  return {
    async send(mobile, code, db) {
      if (!/^\+989\d{9}$/.test(mobile) || (!publicRecipients && !allowed.includes(mobile))) throw Error('Recipient not enabled')
      // Commit before network I/O. A timeout may still represent a billed SMS.
      if (!unlimited && !db.run('UPDATE sms_budget SET used=used+1 WHERE id=1 AND used<?', limit).changes)
        throw Error('SMS budget exhausted')
      const fields = { Mobile: mobile.replace(/^\+98/, '0'), CodeLength: 6, OptionalCode: code }
      const json = mode === 'json'
      const response = await request('https://portal.amootsms.com/rest/SendQuickOTP', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
        headers: json
          ? { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }
          : { Authorization: token },
        body: json
          ? JSON.stringify({ ...fields, Token: token, PatternCodeID: 8043 })
          : new URLSearchParams(fields),
      })
      if (!response.ok) throw Error('SMS unavailable')
      const result = await response.json()
      const rows = Array.isArray(result?.Data) ? result.Data : [result?.Data]
      if (result?.Status !== 'Success' || rows.length !== 1 || rows[0]?.Status !== 'Success')
        throw Error('SMS rejected')
    },
  }
}
