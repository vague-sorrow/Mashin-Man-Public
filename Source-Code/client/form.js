import { byId as $, action, ask, message, due, problems } from './view.js'
import { today, jalali, iso, integer, fa, preview, labels, partKey, validate, groupedDigits } from './domain.js'

import { picker } from './receipt.js'
import { choiceControl } from './choices.js'
import { editSpecialist } from './specialists.js'

export function serviceForm(save, leave) {
  const form = $('serviceForm')
  const list = $('partsList')
  const photo = picker()
  let manual
  action('addSpecialist',form).onclick = ()=>editSpecialist(manual,chooseSpecialist)
  function chooseSpecialist(person) {
    dirty = true
    manual = person
    const select = $('specialistId')
    select.querySelector('[value="new"]')?.remove()
    select.add(new Option(person.name,'new'))
    select.value = 'new'
    if (person.address) $('serviceLocation').value = person.address
    specialistChoice.sync()
  }
  const total = $('serviceTotal')
  const prepared = $('pendingMileage')
  let original, current, pending, dirty, specialists
  const cards = () => Array.from(list.children)
  const field = (row,name) => row.querySelector('[data-field="'+name+'"]')
  const specialistChoice = choiceControl($('specialistId'),'انتخاب متخصص')
  const fix = action('correctMileage')
  function initialMileage(){
    try { return Math.max(current ?? 0,integer($('serviceKm').value) ?? 0)||'' }
    catch { return current ?? '' }
  }
  fix.onclick = ()=>ask('کارکرد فعلی به‌روز شود؟',value=>{
    pending = value
    dirty = true
    read()
  },'کارکرد فعلی خودرو',initialMileage(),raw=>{
    const value = integer(raw)
    if (value == null || value < integer($('serviceKm').value)) throw Error('کارکرد کمتر از کیلومتر سرویس است.')
    return value
  })

  $('cancelPendingMileage').onclick = ()=>{ pending=null; dirty=true; read(); fix.focus() }

  function add(old = {}) {
    const row = $('partTemplate').content.firstElementChild.cloneNode(true)
    row.dataset.partId = old.id ?? crypto.randomUUID()
    row.open = true
    for (const name of ['type','customName','brand','price','intervalKm','noDueDate']) {
      const input = field(row,name)
      const id = name+'-'+row.dataset.partId
      row.querySelectorAll('label[for]').forEach(label=>{
        if (label.htmlFor === (input.id || name)) label.htmlFor = id
      })
      input.id = id
      if (name === 'noDueDate') input.checked = !!old.noDueDate
      else input.value = name === 'intervalKm' && old.intervalSource === 'sample' ? '' : ['price','intervalKm'].includes(name) ? groupedDigits(old[name]) : old[name] ?? ''
    }
    const remove = row.querySelector('[data-action=removePart]')
    remove.type = 'button'
    remove.onclick = ()=>{
      if (cards().length <= 1) return
      row.remove()
      dirty = true
      read()
    }
    list.append(row)
    choiceControl(field(row,'type'),'انتخاب قطعه')
    read()
    if (!old.id) field(row,'type').choiceTrigger.focus()
  }

  function read(submit=false) {
    const errors = []
    function parse(field,fn,partId) {
      try { return fn() }
      catch (e) { errors.push({field,partId,message:e.message}); return null }
    }
    const date = parse('date',()=>iso($('date').value))
    const serviceKm = parse('serviceKm',()=>integer($('serviceKm').value))
    fix.hidden = date !== today()
    if (fix.hidden) pending = null
    const pendingCurrentKm = pending
    $('cancelPendingMileage').hidden = pendingCurrentKm == null
    $('serviceCurrentMileage').textContent = current==null ? 'ثبت نشده' : fa(current)+' کیلومتر'
    const mismatch = serviceKm!=null && (pendingCurrentKm ?? current)!=null && serviceKm>(pendingCurrentKm ?? current)
    $('mileageMismatch').hidden = !mismatch
    if (mismatch && date!==today()) $('mileageMismatch').textContent='کیلومتر این سرویس بالاتر از کارکرد فعلی است. برای سرویس گذشته اطلاعات سرویس یا کارکرد خودرو را اصلاح کنید.'
    else $('mileageMismatch').textContent='کیلومتر این سرویس بالاتر از کارکرد فعلی است. برای ثبت، کارکرد فعلی را به‌روز کنید.'
    specialistChoice.sync()
    prepared.textContent = pendingCurrentKm == null ? '' : 'کارکرد آمادهٔ ثبت '+fa(pendingCurrentKm)
    prepared.hidden = !prepared.textContent
    let sum = 0
    let priced = false
    const rows = cards()
    $('partCount').textContent = fa(rows.length)+' قطعه'
    $('addPart').disabled = rows.length >= 30
    const parts = rows.map(row=>{
      const id = row.dataset.partId
      const old = original.parts?.find(p=>p.id===id)
      const get = name => field(row,name).value.trim() || null
      const type = get('type')
      field(row,'type').syncChoice?.()
      field(row,'customName').disabled = type !== 'other'
      field(row,'customName').closest('label').hidden = type !== 'other'
      const customName = type === 'other' ? get('customName') : null
      const noDueDate = field(row,'noDueDate').checked
      field(row,'intervalKm').disabled = noDueDate
      row.querySelector('[data-action=removePart]').disabled = rows.length===1
      const price = parse('price',()=>integer(get('price') ?? '',1e12),id)
      if (price != null) { sum += price; priced = true }
      let intervalKm = noDueDate ? null : parse('intervalKm',()=>integer(get('intervalKm') ?? '',1e6,1),id)
      const key = partKey({type,customName})
      const preserveInterval = !!old && key === old.partKey && noDueDate === old.noDueDate &&
        intervalKm === (old.intervalSource === 'sample' ? null : old.intervalKm)
      if (preserveInterval) intervalKm = old.intervalKm
      const part = {id,type,customName,brand:get('brand'),price,intervalKm,noDueDate,preserveInterval}
      const result = preview({...part,intervalSource:preserveInterval ? old.intervalSource:null},serviceKm,pendingCurrentKm ?? current)
      const text = due(result)
      message(row.querySelector('[data-part-due]'),serviceKm==null?'':text)
      message(row.querySelector('[data-part-name]'),labels[key] ?? customName ?? 'قطعه')
      message(row.querySelector('[data-part-summary]'),[price==null?'':fa(price)+' تومان',text].filter(Boolean).join(' · '))
      return part
    })
    total.textContent = !priced?'قیمتی ثبت نشده است':fa(sum)+' تومان'
    const draft = {id:original.id,expectedVersion:original.version ?? null,date,serviceKm,parts,
      expectedCurrentKm:current,pendingCurrentKm,specialistId:$('specialistId').value==='new'?null:$('specialistId').value || null,
      serviceLocation:$('serviceLocation').value.trim() || null,newSpecialist:$('specialistId').value==='new'?manual:null}
    if (submit) {
      if (photo.processing) errors.push({field:'receiptImage',message:'کمی صبر کنید تا عکس آماده شود.'})
      const invalidKm = errors.some(error=>error.field==='serviceKm')
      errors.push(...validate(draft).filter(error=>!invalidKm || error.field!=='serviceKm'))
      showErrors(errors)
      if (!errors.length) save(draft)
    }
  }
  function showErrors(errors) {
    for (const row of cards()) field(row,'error').textContent = ''
    message($('error'),errors[0]?.message)
    problems(form,errors)
  }
  form.oninput = ()=>{ dirty=true; read() }
  $('specialistId').onchange = event=>{

    const address = specialists.find(s=>s.id===event.target.value)?.address
    if (address) $('serviceLocation').value = address
  }
  form.onsubmit = e=>{ e.preventDefault(); read(true) }
  $('saveService').type = 'submit'
  $('addPart').type = $('cancelService').type = 'button'
  $('addPart').onclick = ()=>{ if (cards().length<30) { dirty=true; add() } }
  $('cancelService').onclick = ()=>dirty ? ask('از تغییرات ذخیره‌نشده صرف‌نظر می‌کنید؟',leave) : leave()
  action('backFromService').onclick = $('cancelService').onclick
  return {
    chooseSpecialist,
    open(service,currentKm,people) {
      form.reset()
      list.replaceChildren()
      original = service ?? {id:crypto.randomUUID()}

      manual = null
      specialists = people
      current = currentKm
      dirty = false
      pending = null
      $('date').value = jalali(original.date ?? today())
      $('serviceKm').value = groupedDigits(original.serviceKm)
      $('serviceLocation').value = original.serviceLocation ?? ''
      $('specialistId').replaceChildren(new Option('بدون متخصص',''),...people.map(s=>new Option(s.name,s.id)))
      $('specialistId').value = original.specialistId ?? ''
      for (const part of original.parts ?? [{}]) add(part)
      showErrors([])
    },
    get file() { return photo.file },
    clear() {
      photo.clear()
      original = current = pending = specialists = null
      dirty = false
      manual = null
      prepared.textContent = total.textContent = ''
      problems(form,[])
    },
    showErrors,
    refresh(km) { current=km; read() },
    get dirty() { return dirty },
    get original() { return original },
  }
}
