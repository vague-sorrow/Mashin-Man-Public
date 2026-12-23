// Only operation and vehicle identifiers survive reload. Replay body stays in this session.
const storageKey=owner=>'mashin-man:pending:'+owner
function decode(raw){
  if (!raw) return {}
  // v6 clients persisted only the UUID; the migrated vehicle remains first.
  if (!raw.startsWith('{')) return {operationId:raw}
  try { return JSON.parse(raw) } catch { return {} }
}
export function pendingOperation(owner,store=localStorage){
  return decode(store.getItem(storageKey(owner)))
}
export function pendingVehicle(owner,store=localStorage){
  return pendingOperation(owner,store).vehicleId
}
export function operations(api, owner, store = localStorage, vehicleId) {
  const key = storageKey(owner)
  let stored = store.getItem(key)
  let pending = decode(stored).operationId
  const scope = decode(stored).vehicleId
  if(scope && scope!==vehicleId) throw Error('خودروی عملیات در انتظار متفاوت است.')
  let request
  let busy = false

  function clear() {
    if (store.getItem(key) === stored) store.removeItem(key)
    pending = request = stored = null
  }

  async function run(action) {
    if (busy || !pending || store.getItem(key) !== stored)
      throw Error('وضعیت عملیات تغییر کرده است. صفحه را بازخوانی کنید.')
    busy = true
    try {
      const path = 'operations/' + encodeURIComponent(pending)
      let outcome
      if (action === 'retry' && request) {
        const { path, method, body } = request
        const result = await api(path, method, body)
        outcome = { state:'succeeded', result }
      } else {
        outcome = action === 'cancel' ? await api(path + '/cancel','POST',{}) : await api(path)
      }
      if (['succeeded','cancelled'].includes(outcome.state)) clear()
      return outcome
    } catch (error) {
      if (action === 'retry' && request && [400,404,409,413,422].includes(error.status)) clear()
      throw error
    } finally {
      busy = false
    }
  }

  return {
    get pending() { return pending },
    async start(path, method, data) {
      if (pending || store.getItem(key)) throw Error('ابتدا وضعیت عملیات قبلی را بررسی کنید.')
      const operationId = crypto.randomUUID()
      const body = structuredClone({ ...data, operationId })
      stored = vehicleId ? JSON.stringify({operationId,vehicleId}) : operationId
      store.setItem(key, stored)
      pending = operationId
      request = { path, method, body }
      return run('retry')
    },
    retry: () => run('retry'),
    check: () => run('check'),
    cancel: () => run('cancel'),
  }
}
