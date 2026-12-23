const digits = s => s.replace(/[۰-۹٠-٩]/g, c => String(c.charCodeAt(0) & 15))
const tehran = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tehran'})
const persian = new Intl.DateTimeFormat('en-u-ca-persian-nu-latn',{
  timeZone:'UTC', year:'numeric',month:'2-digit',day:'2-digit',
})
export const today = (now = new Date()) => tehran.format(now)
export const fa = n => n.toLocaleString('fa-IR')
export const persianDigits = value => digits(String(value ?? '')).replace(/\d/g, n=>'۰۱۲۳۴۵۶۷۸۹'[n])
export function groupedDigits(value) {
  const raw = digits(String(value ?? ''))
  if (!/^[\d,٬]*$/.test(raw)) return persianDigits(raw)
  return persianDigits(raw.replace(/[,٬]/g,'').replace(/\B(?=(\d{3})+(?!\d))/g,'٬'))
}

function dateKey(date) {
  const parts = Object.fromEntries(persian.formatToParts(date).map(p=>[p.type,p.value]))
  return [parts.year,parts.month,parts.day].join('/')
}
export function jalali(date) {
  return dateKey(new Date(date)).replace(/\d/g, n=>'۰۱۲۳۴۵۶۷۸۹'[n])
}
export function iso(value) {
  const match = digits(value.trim()).match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/)
  if (match) {
    const key = match.slice(1).map(n=>n.padStart(2,'0')).join('/')
    let low = Date.parse('1900-01-01') / 86400000
    let high = Date.parse(today()) / 86400000
    while (low <= high) {
      const mid = Math.floor((low+high)/2)
      const date = new Date(mid*86400000)
      const current = dateKey(date)
      if (current === key) return date.toISOString().slice(0,10)
      if (current < key) low = mid+1
      else high = mid-1
    }
  }
  throw Error('تاریخ شمسی معتبر تا امروز وارد کنید.')
}

export function integer(raw, max=9999999, min=0) {
  let value = digits(raw.trim())
  if (!value) return null
  if (/^\d{1,3}(?:[,٬]\d{3})+$/.test(value)) value=value.replace(/[,٬]/g,'')
  if (!/^\d+$/.test(value) || +value < min || +value > max)
    throw Error('عدد صحیح بین '+fa(min)+' و '+fa(max)+' وارد کنید.')
  return Number(value)
}

export const labels = {
  engine_oil:'روغن موتور', oil_filter:'فیلتر روغن', air_filter:'فیلتر هوای موتور',
  cabin_filter:'فیلتر کابین', front_brake_pad:'لنت ترمز جلو', rear_brake_pad:'لنت ترمز عقب',
}
export function partKey(part) {
  if (part.type !== 'other') return part.type
  const name = digits((part.customName ?? '').normalize('NFKC')).replaceAll('ي','ی')
    .replaceAll('ك','ک').replace(/[\s\u200c]+/g,' ').trim().toLowerCase()
  if (!name) return ''
  if (name === 'فیلتر هوا') return 'air_filter'
  return Object.keys(labels).find(key=>labels[key]===name) ?? 'other:'+name
}

export function preview(part, km, current) {
  const sample = partKey(part)==='engine_oil' && !part.preserveInterval ? 5000 : null
  const intervalKm = part.noDueDate ? null : part.intervalKm ?? sample
  const intervalSource = intervalKm == null ? null : part.intervalSource ?? (part.intervalKm ? 'owner':'sample')
  const dueKm = intervalKm == null || km == null ? null : km+intervalKm
  const remainingKm = dueKm == null || current == null ? null : dueKm-current
  const status = dueKm == null ? 'no_due' : current == null ? 'unknown_mileage'
    : remainingKm < 0 ? 'overdue' : remainingKm === 0 ? 'due' : remainingKm <= 500 ? 'near':'remaining'
  return {intervalKm,intervalSource,dueKm,remainingKm,status}
}

export function validate({parts,serviceKm,pendingCurrentKm,expectedCurrentKm}) {
  const errors = []
  const current = pendingCurrentKm ?? expectedCurrentKm
  if (serviceKm == null) errors.push({field:'serviceKm',message:'کیلومتر زمان سرویس را وارد کنید.'})
  else if (current != null && current < serviceKm)
    errors.push({field:'serviceKm',message:'کیلومتر فعلی خودرو ی شما از کیلومتر این سرویس کمتر است.  کیلومتر خودرو ی خود یا اطلاعات سرویس را اصلاح کنید.'})
  const keys = parts.map(partKey)
  parts.forEach((part,i)=>{
    const key = keys[i]
    const field = part.type === 'other' ? 'customName':'type'
    if (!key || keys.indexOf(key)!==keys.lastIndexOf(key))
      errors.push({field,partId:part.id,message:key?'قطعه تکراری است.':'نام قطعه را وارد کنید.'})
  })
  return errors
}
