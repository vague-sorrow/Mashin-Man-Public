import { mileageConfirmationLabel } from './mileage-reminders.js'
import { byId as $, clone, action, message, element } from './view.js'
import { fa, jalali, groupedDigits } from './domain.js'

export function serviceRow(service, open, {compact = false} = {}) {
  const row = clone('historyCardTemplate')
  const value = key=>row.querySelector('[data-value="'+key+'"]')
  message(value('date'),jalali(service.date))
  message(value('mileage'),fa(service.serviceKm)+' کیلومتر')
  const visible = compact ? service.parts.slice(0,3) : service.parts
  const list = value('parts')
  list.append(...visible.map(p=>element('li',p.displayName)))
  const remaining = service.parts.length - visible.length
  if (remaining > 0) {
    const more = element('li','و '+fa(remaining)+' قطعهٔ دیگر')
    more.className = 'parts-remaining'
    list.append(more)
  }
  action('viewService',row).onclick = e=>open(service,e.currentTarget)
  return row
}

function dueCard(part,open) {
  const row = clone('dueCardTemplate')
  row.dataset.partType = part.type || 'other'
  const value = key=>row.querySelector('[data-value="'+key+'"]')
  const labels={
    near:'نزدیک موعد',due:'موعد رسیده',overdue:'عبور از موعد',remaining:'باقی‌مانده',
    unknown_mileage:'کارکرد نامشخص',no_due:'بدون موعد',
  }
  const distance=part.remainingKm==null?part.status==='unknown_mileage'?'کارکرد فعلی را وارد کنید.':'':
    part.remainingKm<0?fa(-part.remainingKm)+' کیلومتر از موعد گذشته':
      part.remainingKm>0?fa(part.remainingKm)+' کیلومتر مانده':'اکنون موعد تعویض است'
  message(value('name'),part.displayName)
  message(value('lastService'),jalali(part.date))
  message(value('lastMileage'),fa(part.serviceKm)+' کیلومتر')
  message(value('due'),part.dueKm==null?'موعد ثبت نشده':fa(part.dueKm)+' کیلومتر')
  if(open)row.querySelector('.due-card-interval').remove()
  else{
    message(value('interval'),part.intervalKm==null?'ثبت نشده':fa(part.intervalKm)+' کیلومتر')
    if(isSampleInterval(part))message(value('source'),'بازهٔ پیشنهادی نمونه')
    else value('source').remove()
  }
  message(value('status'),labels[part.status])
  message(value('distance'),distance)
  value('status').dataset.status = part.status
  const link = action('viewPart',row)
  link.hidden = !open
  link.onclick = ()=>open(part)
  return row
}

export function dashboard(data, records, open, viewPart) {
  const {vehicle,dueParts,recentServices} = data
  $('dashboardLoading').hidden = $('dashboardError').hidden = true
  $('dashboardContent').hidden = false
  $('vehicleModel').textContent = vehicle.model
  $('vehicleMileage').textContent = vehicle.currentKm==null?'کارکرد ثبت نشده است':fa(vehicle.currentKm)+' کیلومتر'
  $('vehicleMileageChecked').textContent = mileageConfirmationLabel(data.mileageLastConfirmedAt,vehicle.currentKm)
  if ($('mileageForm').hidden) $('currentKm').value = groupedDigits(vehicle.currentKm)
  const parts = [...dueParts].sort((a,b)=>(a.remainingKm ?? Infinity)-(b.remainingKm ?? Infinity))
  $('homeEmpty').hidden = $('partsEmpty').hidden = $('historyEmpty').hidden = !!records.length
  $('homeDue').hidden = $('homeRecent').hidden = !records.length
  document.querySelector('.parts-sort-note').hidden = !parts.length
  const home = $('dueKm')
  const summary = $('status')
  home.replaceChildren()
  summary.replaceChildren()
  const categories = {
    due:'موعد رسیده',overdue:'عبور از موعد',near:'نزدیک موعد',remaining:'باقی‌مانده',
    unknown_mileage:'کارکرد نامشخص',no_due:'موعد ثبت نشده',
  }
  for (const [status,label] of Object.entries(categories)) {
    const group = parts.filter(p=>p.status===status)
    if (!group.length) continue
    const badge=element('span')
    badge.className='badge home-due-stat'
    badge.dataset.status=status
    const title=element('span',status==='remaining'?'بیش از ۵۰۰ کیلومتر تا موعد':label)
    title.className='home-due-label'
    const count=element('strong',fa(group.length))
    count.dataset.count=String(group.length)
    badge.append(title,document.createTextNode(' '),count)
    summary.append(badge)
    if (['due','overdue','near','unknown_mileage'].includes(status))
      home.append(element('h3',label),...group.map(p=>dueCard(p,viewPart)))
  }
  const unknown=parts.some(p=>p.status==='unknown_mileage')
  const withoutDue=parts.some(p=>p.status==='no_due')
  const remaining=parts.some(p=>p.status==='remaining')
  let state='urgent',note='',icon=''
  if(unknown){
    state='unknown';note='برای محاسبهٔ فاصله تا موعد، کارکرد فعلی را وارد کنید.';icon='!'
  }else if(!home.childElementCount){
    if(withoutDue||!parts.length){
      state='unconfigured';icon='؟'
      note=remaining?'برای قطعات دارای موعد، فعلاً موعد فوری ندارید؛ برای سایر قطعات موعد تعویض تعیین کنید.':'هنوز موعد تعویضی برای قطعات تعیین نشده است.'
    }else{
      state='healthy';note='فعلاً موعد فوری ندارید.';icon='✓'
    }
  }
  const noteBox=$('homeDueMessage')
  noteBox.dataset.state=state
  noteBox.hidden=!note
  $('homeDueMessageIcon').textContent=icon
  message(document.querySelector('.home-due-note'),note)
  $('recentHistoryList').replaceChildren(...recentServices.map(s=>serviceRow(s,open)))
  $('historyList').replaceChildren(...records.map(s=>serviceRow(s,open,{compact:true})))
  $('allPartsList').replaceChildren(...parts.map(p=>dueCard(p,viewPart)))
}

export function partDetail(part,records,open) {
  $('partDetailContent').replaceChildren(dueCard(part))
  const list = $('partHistoryList')
  list.replaceChildren()
  for (const service of records) {
    const item = service.parts.find(p=>p.partKey===part.partKey)
    if (!item) continue
    const row=serviceRow(service,open)
    row.classList.add('part-history-card')
    const snapshot=element('li')
    snapshot.className='part-history-snapshot'
    const name=element('strong',item.displayName)
    name.dataset.detail='name'
    const facts=element('dl')
    facts.className='service-detail-facts'
    facts.append(detailFact('due','موعد بعدی',item.dueKm==null?'موعد ثبت نشده':fa(item.dueKm)+' کیلومتر'),
      intervalFact(item),
      detailFact('brand','برند',item.brand||'ثبت نشده'),
      detailFact('price','قیمت ثبت‌شده',item.price==null?'ثبت نشده':fa(item.price)+' تومان'))
    if(service.serviceLocation)facts.append(detailFact('location','محل سرویس',service.serviceLocation))
    snapshot.append(name,facts)
    row.querySelector('[data-value=parts]').replaceChildren(snapshot)
    list.append(row)
  }
}

function isSampleInterval(part){
  return part.intervalKm!=null && part.intervalSource==='sample'
}
function intervalFact(part){
  const fact=detailFact('interval','بازهٔ تعویض',part.intervalKm==null?'ثبت نشده':fa(part.intervalKm)+' کیلومتر')
  if(isSampleInterval(part)){
    const note=element('small','بازهٔ پیشنهادی نمونه')
    note.className='sample-origin'
    note.dataset.detail='source'
    fact.querySelector('dd').append(note)
  }
  return fact
}
// This is a historical service snapshot, not a current reminder calculation.
function detailFact(key,label,value,{ltr=false}={}){
  const fact=element('div')
  const title=element('dt',label)
  const body=element('dd')
  body.dataset.detail=key
  if(ltr){
    const isolated=element('bdi',value)
    isolated.dir='ltr'
    body.append(isolated)
  }else body.textContent=value
  fact.append(title,body)
  return fact
}

export function serviceDetail(service) {
  const {specialistName,serviceLocation,parts}=service
  const heading=element('h2','اطلاعات سرویس')
  const metrics=element('dl')
  metrics.className='service-detail-metrics'
  metrics.append(detailFact('date','تاریخ سرویس',jalali(service.date),{ltr:true}),
    detailFact('mileage','کارکرد زمان سرویس',fa(service.serviceKm)+' کیلومتر'))
  const context=element('dl')
  context.className='service-detail-context'
  if(specialistName)context.append(detailFact('specialist','متخصص',specialistName))
  if(serviceLocation)context.append(detailFact('location','محل سرویس',serviceLocation))
  $('serviceDetailContent').replaceChildren(heading,metrics,...(context.children.length?[context]:[]))
  $('serviceDetailParts').replaceChildren(...parts.map(part=>{
    const row=element('article')
    row.className='surface surface--glass service-detail-part stack'
    row.dataset.partType=part.type||'other'
    row.dataset.partId=part.id
    const head=element('div')
    head.className='service-detail-part-heading'
    const icon=element('span')
    icon.className='service-detail-part-icon'
    icon.setAttribute('aria-hidden','true')
    const name=element('h3',part.displayName)
    name.dataset.detail='name'
    head.append(icon,name)
    const dueFacts=element('dl')
    dueFacts.className='service-detail-due'
    dueFacts.append(detailFact('due','موعد بعدی',part.dueKm==null?'موعد ثبت نشده':fa(part.dueKm)+' کیلومتر'),
      intervalFact(part))
    const facts=element('dl')
    facts.className='service-detail-facts'
    facts.append(detailFact('brand','برند',part.brand||'ثبت نشده'),
      detailFact('price','قیمت ثبت‌شده',part.price==null?'ثبت نشده':fa(part.price)+' تومان'))
    row.append(head,dueFacts,facts)
    return row
  }))
}
