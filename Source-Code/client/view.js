import { fa, jalali, groupedDigits } from './domain.js'

export const byId = id => document.getElementById(id)
export function element(tag, text = '') {
  const node = document.createElement(tag)
  node.textContent = text
  return node
}
export function button(text, action) {
  const node = element('button',text)
  node.className = 'button button--secondary'
  node.type = 'button'
  node.onclick = action
  return node
}

export function dueFields(part) {
  const {remainingKm:n, status, dueKm, intervalKm, intervalSource} = part
  if (dueKm == null) return {next:'موعد ثبت نشده'}
  const source = intervalSource === 'sample' ? 'بازهٔ پیشنهادی نمونه' : 'بازهٔ ثبت‌شده توسط مالک'
  const distance = {
    due:'موعد رسیده', unknown_mileage:'کارکرد فعلی را وارد کنید',
    near:'نزدیک موعد · '+fa(n ?? 0)+' کیلومتر مانده',
    remaining:fa(n ?? 0)+' کیلومتر مانده', overdue:fa(Math.abs(n))+' کیلومتر از موعد گذشته',
  }
  return {next:'موعد بعدی '+fa(dueKm)+' کیلومتر',source:source+' '+fa(intervalKm),status:distance[status]}
}

export function due(part) {
  const {next,source,status} = dueFields(part)
  return [next,source,status].filter(Boolean).join(' · ')
}

export function stamp(row) {
  return jalali(row.date)+' · '+fa(row.serviceKm)+' کیلومتر'
}

export function problems(root, errors) {
  root.querySelectorAll('[data-problem]').forEach(node=>node.remove())
  root.querySelectorAll('[aria-invalid=true]').forEach(node=>node.removeAttribute('aria-invalid'))
  let first
  for (const {partId,field,message} of errors) {
    const card = partId && root.querySelector('[data-part-id="'+CSS.escape(partId)+'"]')
    const key = CSS.escape(field)
    const input = card ? card.querySelector('[data-field="'+key+'"]') :
      root.querySelector('#'+key+', [name="'+key+'"]')
    if (card) {
      card.open = true
      const output = card.querySelector('[data-field=error]')
      if (output) output.textContent = message
    }
    if (!input) continue
    for (let node=input.parentElement; node && node!==root; node=node.parentElement)
      if (node.tagName==='DETAILS') node.open=true
    const hint = element('span',message)
    hint.className = 'field-error'
    hint.dataset.problem = ''
    hint.setAttribute('role','alert')
    input.setAttribute('aria-invalid','true')
    const target=input.choiceTrigger ?? input
    target.setAttribute('aria-invalid','true')
    target.after(hint)
    first ??= target
  }
  first?.focus()
}

export const action = (name,root=document)=>root.querySelector('[data-action="'+name+'"]')
export const clone = id=>byId(id).content.firstElementChild.cloneNode(true)
export function message(node,text) {
  node.textContent = text
  node.hidden = !text
}
export function passwordControl(input) {
  const wrapper = element('div')
  wrapper.className = 'password-control'
  const toggle = button('',()=>setVisible(input.type==='password'))
  toggle.className = 'password-eye'
  toggle.setAttribute('aria-controls',input.id)
  toggle.innerHTML = '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/><path class="slash" d="M3 3L21 21"/></svg>'
  input.before(wrapper)
  wrapper.append(input,toggle)
  function setVisible(visible) {
    input.type = visible ? 'text':'password'
    toggle.setAttribute('aria-label',visible?'پنهان کردن رمز عبور':'نمایش رمز عبور')
  }
  const hide = ()=>{ if (!toggle.hidden) setVisible(false) }
  input.form.addEventListener('reset',hide)
  input.form.addEventListener('submit',hide)
  window.addEventListener('pagehide',hide)
  hide()
  return toggle
}

export function ask(title, accept, label='', initial='', validate) {
  const dialog = byId('confirmDialog')
  const input = byId('confirmInput')
  byId('confirmTitle').textContent = title
  byId('confirmInputField').hidden = !label
  byId('confirmInputField').querySelector('label').textContent = label
  const eye = input.parentElement.querySelector('.password-eye') ?? passwordControl(input)
  eye.hidden = !label || !!validate
  input.type = eye.hidden ? 'text' : 'password'
  input.toggleAttribute('data-vehicle-number',!!validate)
  input.inputMode = validate ? 'numeric' : ''
  input.value = validate ? groupedDigits(initial) : initial
  message(byId('confirmInputError'),'')
  dialog.querySelector('form').onsubmit = e=>{
    e.preventDefault()
    if (e.submitter?.value!=='confirm') return dialog.close()
    let result = input.value
    try { if (validate) result = validate(result) }
    catch (error) { message(byId('confirmInputError'),error.message); return }
    dialog.close()
    accept(result)
  }
  dialog.onclose = ()=>{ input.value=''; input.form.reset() }
  dialog.showModal()
  if (label) input.focus()
}
