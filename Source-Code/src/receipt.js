const { fail, check, fields } = require('./domain')
// Container sanity checks only. The HTTP reader caps the input at 2 MiB.
function matches(mime, bytes) {
  const size = bytes.length
  if (mime === 'image/png') {
    if (
      size < 58 ||
      bytes.toString('hex', 0, 16) !== '89504e470d0a1a0a0000000d49484452' ||
      !bytes.readUInt32BE(16) ||
      !bytes.readUInt32BE(20)
    )
      return false
    let data = false
    for (let pos = 33; pos + 12 <= size; ) {
      const length = bytes.readUInt32BE(pos)
      const type = bytes.toString('latin1', pos + 4, pos + 8)
      pos += 12 + length
      if (type === 'IDAT' && length > 0) data = true
      if (type === 'IEND') return data && length === 0 && pos === size
    }
    return false
  }
  if (mime === 'image/jpeg') {
    if (size < 28 || bytes.toString('hex', 0, 3) !== 'ffd8ff' || bytes.readUInt16BE(size - 2) !== 0xffd9)
      return false
    const scan = bytes.indexOf(Buffer.from([0xff, 0xda]), 3)
    if (scan < 0 || scan + 4 > size) return false
    const length = bytes.readUInt16BE(scan + 2)
    return length >= 8 && scan + 2 + length < size - 2
  }
  if (
    mime !== 'image/webp' ||
    size < 26 ||
    bytes.toString('latin1', 0, 4) !== 'RIFF' ||
    bytes.readUInt32LE(4) !== size - 8 ||
    bytes.toString('latin1', 8, 12) !== 'WEBP'
  )
    return false
  let image = false
  for (let pos = 12; pos < size; ) {
    if (pos + 8 > size) return false
    const type = bytes.toString('latin1', pos, pos + 4)
    const length = bytes.readUInt32LE(pos + 4)
    pos += 8 + length + (length % 2)
    if (pos > size) return false
    if (
      (type === 'VP8 ' && length > 10) ||
      (type === 'VP8L' && length > 5) ||
      (type === 'ANMF' && length > 24)
    )
      image = true
  }
  return image
}
module.exports = function receipt({ one, run, transaction }, owner, vehicleId, id, { method, headers }, body) {
  return transaction(() => {
    const row = one(
      'SELECT receiptVersion FROM services s JOIN vehicles v ON v.id=s.vehicleId WHERE s.id=? AND v.ownerId=? AND v.id=?',
      id,
      owner,
      vehicleId,
    )
    if (!row) fail(404)
    if (method === 'GET') {
      const file = one('SELECT bytes,mimeType FROM receipts WHERE serviceId=?', id)
      if (!file) fail(404)
      return [200, file.bytes, undefined, file.mimeType]
    }
    if (method !== 'PUT' && method !== 'DELETE') fail(404)
    const version = headers['x-expected-receipt-version']
    check(/^\d+$/.test(version) && Number.isSafeInteger(Number(version)), 'X-Expected-Receipt-Version')
    if (Number(version) !== row.receiptVersion) fail(409, undefined, 'receipt_version_conflict')
    const hasReceipt = method === 'PUT'
    if (hasReceipt) {
      const mime = headers['content-type']?.split(';')[0].trim().toLowerCase()
      if (!matches(mime, body)) fail(415)
      run('INSERT OR REPLACE INTO receipts VALUES(?,?,?)', id, mime, body)
    } else {
      fields(body, '')
      if (!run('DELETE FROM receipts WHERE serviceId=?', id).changes)
        return [200, { hasReceipt, ...row }]
    }
    run('UPDATE services SET receiptVersion=receiptVersion+1 WHERE id=?', id)
    return [200, { hasReceipt, receiptVersion: row.receiptVersion + 1 }]
  })
}
