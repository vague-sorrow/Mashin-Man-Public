import { byId as $, element, button, message } from './view.js'

const generic = 'اگر شماره به حساب تأییدشده متصل باشد، کد بازیابی برای آن ارسال می‌شود.'

function verificationForm() {
  const form = element('form')
  form.id = 'mobileVerificationForm'
  form.className = 'stack disclosure-content'
  form.setAttribute('aria-label','تأیید اختیاری شماره موبایل')
  const label = element('label','کد شش‌رقمی تأیید موبایل')
  label.className = 'field'
  const code = element('input')
  code.name = 'code'
  code.inputMode = 'numeric'
  code.dir = 'ltr'
  code.autocomplete = 'one-time-code'
  label.append(code)
  const submit = button('تأیید شماره موبایل')
  submit.type = 'submit'
  const error = element('p')
  error.className = 'notice notice--error'
  error.setAttribute('role','alert')
  form.append(label,error,submit)
  $('accountForm').after(form)
  return form
}

export function otpControls(run,post,verified,resetDone) {
  const verification = verificationForm()
  const recovery = $('passwordRecoveryForm')
  const clearVerification = bind(verification,false)
  $('accountForm').closest('details').addEventListener('toggle',event=>{
    if (!event.target.open) verification.elements.code.value = ''
  })
  const clearRecovery = bind(recovery,true)
  window.addEventListener('pagehide',()=>{clearVerification(); clearRecovery()})
  return {
    clearRecovery,
    leaveSettings() { verification.elements.code.value = '' },
    account(account) {
      verification.hidden = !!account.mobileVerifiedAt
      if (verification.hidden) clearVerification()
    },
  }

  function bind(form,reset) {
    const {code,mobile,password} = form.elements
    code.maxLength = 6
    const fields = reset ? $('passwordRecoveryCode') : code.parentElement
    const submit = form.querySelector('[type=submit]')
    const error = form.querySelector('[role=alert]')
    const status = element('p')
    const hint = element('small','کد شش‌رقمی تا ۲ دقیقه معتبر است.'+(reset?' رمز جدید باید ۸ تا ۱۲۸ نویسه باشد.':''))
    hint.id = form.id+'Hint'
    fields.append(hint)
    code.setAttribute('aria-describedby',hint.id)
    password?.setAttribute('aria-describedby',hint.id)
    status.className = 'notice'
    status.setAttribute('role','status')
    const resend = button('ارسال مجدد',()=>send(false,resend))
    resend.dataset.resend = ''
    fields.before(status)
    submit.after(resend)
    const requestLabel = reset?'دریافت کد بازیابی':'تأیید شماره موبایل (اختیاری)'
    const confirmLabel = reset?'ذخیرهٔ رمز جدید':'تأیید کد'
    const path = reset?'auth/reset/':'me/mobile/'
    const resetDeadlines = new Map()
    // A reload loses the per-number timers. A generic 202 cannot confirm a fresh code.
    const marker='mashin-man:reset-request-until'
    let previousUntil=0,markerTimer
    function removeMarker(){
      clearTimeout(markerTimer)
      previousUntil=0
      try{sessionStorage.removeItem(marker)}catch{}
    }
    function scheduleMarker(until) {
      clearTimeout(markerTimer)
      markerTimer=setTimeout(()=>{
        try{if(Number(sessionStorage.getItem(marker))===until)removeMarker()}catch{}
      },Math.max(0,until-Date.now()))
    }
    function storeMarker(until) {
      try{sessionStorage.setItem(marker,String(until));scheduleMarker(until)}catch{}
    }
    if(reset){
      try{previousUntil=Number(sessionStorage.getItem(marker))}
      catch{previousUntil=Date.now()+120000}
      if(!Number.isFinite(previousUntil)||previousUntil<=Date.now()||previousUntil>Date.now()+120000)removeMarker()
      else scheduleMarker(previousUntil)
      form.querySelector('[data-action=backToLogin]').addEventListener('click',removeMarker)
    }
    let timer, expires, nextSend = 0

    function forget() {
      code.value = ''
      if (password) password.value = ''
    }
    function clear() {
      clearInterval(timer)
      forget()
      if (mobile) mobile.readOnly = false
      fields.hidden = resend.hidden = true
      submit.textContent = requestLabel
      message(error,'')
      message(status,'')
    }
    function tick() {
      const remaining = Math.ceil((nextSend-Date.now())/1000)
      if (!resend.hasAttribute('aria-busy')) resend.disabled = remaining>0
      const label = reset ? 'درخواست دوباره' : 'ارسال مجدد'
      if (resend.getAttribute('aria-busy')!=='true') resend.textContent = remaining>0 ? label+' پس از '+remaining.toLocaleString('fa-IR')+' ثانیه' : label
      if (Date.now()>=expires) {
        if(reset)removeMarker()
        clear()
        message(error,'برای ادامه دوباره درخواست کد بدهید.')
      }
    }
    function showCode() {
      if (mobile) mobile.readOnly = true
      fields.hidden = resend.hidden = false
      submit.textContent = confirmLabel
      message(status,reset ? generic : 'کد تأیید را تا ۲ دقیقه وارد کنید.')
      clearInterval(timer)
      tick()
      timer = setInterval(tick,1000)
    }
    async function send(confirm,trigger=submit) {
      if (confirm && Date.now()>=expires) return tick()
      const number = mobile?.value.trim().replace(/[۰-۹٠-٩]/g,c=>String(c.charCodeAt(0)&15)).replace(/^\+98/,'0')
      const deadline = resetDeadlines.get(number)
      if (!confirm && reset && Date.now()<deadline) {
        storeMarker(deadline)
        expires = nextSend = deadline
        showCode()
        code.focus()
        return
      }
      if (!confirm && !reset && Date.now()<nextSend) {
        message(error,'برای دریافت دوبارهٔ کد تا پایان دو دقیقه صبر کنید.')
        return
      }
      message(error,'')
      const data = reset ? {mobile:mobile.value.trim()} : {}
      if (confirm) {
        data.code = code.value.trim()
        if (reset) data.password = password.value
      }
      if (trigger===resend) clearInterval(timer)
      forget()
      let focus
      await run(async signal=>{
        try {
          await post(path+(confirm ? (reset?'confirm':'verify'):'request'),data,signal)
        } catch (e) {
          if (e.status===401) throw e
          const reason = {
            503:'سرویس پیامک در دسترس نیست. بعداً تلاش کنید.',
            429:'تعداد تلاش‌ها بیش از حد مجاز است. کمی بعد تلاش کنید.',
            422:!confirm?'شماره موبایل را بررسی کنید.':e.errors?.some(item=>item.field==='password')
              ?'رمز جدید باید ۸ تا ۱۲۸ نویسه باشد.':'کد اشتباه است یا اعتبار آن تمام شده است.',
          }
          message(error,reason[e.status] ?? 'ارتباط برقرار نشد. دوباره تلاش کنید.')
          focus = confirm ? code : mobile ?? submit
          return
        } finally {
          delete data.password
          delete data.code
        }
        if (confirm) {
          clear()
          resetDeadlines.delete(number)
          if (reset) {
            removeMarker()
            resetDone()
          } else await verified(signal)
          return
        }
        expires = Date.now()+120000
        const uncertain = reset && Date.now()<previousUntil
        if (reset) {
          storeMarker(expires)
        }
        nextSend = uncertain ? 0 : expires
        if (reset && !uncertain) {
          resetDeadlines.set(number,expires)
          setTimeout(()=>resetDeadlines.delete(number),120000)
        }
        showCode()
        if (uncertain) message(status,'اگر قبلاً کد گرفته‌اید، مهلت آن با درخواست دوباره تمدید نمی‌شود. در صورت نیاز دوباره درخواست بدهید.')
        focus = code
      },null,null,{control:trigger,label:confirm?(reset?'در حال تغییر رمز…':'در حال تأیید کد…'):'در حال ارسال کد…'})
      if (trigger===resend && !fields.hidden) {
        tick()
        clearInterval(timer)
        if (!fields.hidden) timer=setInterval(tick,1000)
      }
      if (confirm && !focus) focus = reset ? $('loginPhone') : $('settingsTitle')
      focus?.focus()
    }
    form.onsubmit = e=>{ e.preventDefault(); send(!fields.hidden) }
    clear()
    return clear
  }
}
