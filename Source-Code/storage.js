export function createApi(send = fetch, owner, vehicleId) {
  return async (path, method = 'GET', data, { signal, headers = {} } = {}) => {
    // AbortController is supported by older mobile browsers that lack AbortSignal.any/timeout.
    const controller = new AbortController()
    const abort = () => controller.abort(signal?.reason)
    if (signal?.aborted) abort()
    else signal?.addEventListener('abort', abort, {once:true})
    const timeout = setTimeout(() => controller.abort(), 20000)
    try {
      const binary = data instanceof Blob
      const response = await send('/api/' + path, {
        method, signal:controller.signal, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: { 'Content-Type': binary ? data.type : 'application/json', ...headers,
          ...(owner ? { 'X-Expected-Owner': owner } : {}),
          ...(vehicleId ? { 'X-Vehicle-Id': vehicleId } : {}) },
        body: binary ? data : JSON.stringify(data),
      })
      if (owner && response.status === 401)
        throw Object.assign(new Error('نشست حساب معتبر نیست.'), { status:401 })
      if (response.status === 204) return null
      if (response.ok && response.headers.get('content-type')?.startsWith('image/'))
        return await response.blob()
      const body = await response.json()
      if (controller.signal.aborted) throw controller.signal.reason ?? new DOMException('Aborted', 'AbortError')
      if (!response.ok) throw Object.assign(new Error(body.error.message), {
        status: response.status, code: body.error.code, errors: body.errors ?? [],
      })
      return body
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
    }
  }
}
