import { passwordControl } from './client/view.js'
import { otpControls } from './client/otp.js'
import { createApi } from './storage.js'
import { operations, pendingOperation } from './client/operations.js'
import { serviceForm } from './client/form.js'
import { integer, fa, persianDigits, groupedDigits, today } from './client/domain.js'
import { byId as $, action, ask, button, message, problems } from './client/view.js'
import { dashboard, partDetail, serviceDetail, serviceRow } from './client/records.js'
import { specialists } from './client/specialists.js'
import { receipt, display } from './client/receipt.js'
import { share } from './client/share.js'
import { initInstall } from './client/install.js'
import { setupOnboarding } from './client/onboarding.js'
import { monthlyReport, monthKey, summarizeMonth } from './client/monthly.js'
import { notificationCenter } from './client/notifications.js'
import { setupSupport } from './client/support.js'

initInstall()

// Keep numeric entry Persian without changing the values accepted by validation.
const groupedFields = 'input[name=currentKm],input[name=serviceKm],input[data-field=price],input[data-field=intervalKm],input[data-vehicle-number]'
const localizedFields = 'input[name=year],#date,'+groupedFields
function localizeInput(event) {
  const input = event.target
  if (event.isComposing || !input.matches?.(localizedFields)) return
  const raw=input.value, grouped=input.matches(groupedFields)
  const value = grouped ? groupedDigits(raw) : persianDigits(raw)
  if (value === raw) return
  const {selectionStart,selectionEnd,selectionDirection} = input
  const digitOffset=pos=>Array.from(raw.slice(0,pos)).filter(c=>/[0-9۰-۹٠-٩]/.test(c)).length
  function position(offset,original){
    if (!grouped || !/^[۰-۹٬]*$/.test(value)) return original
    if (!offset) return 0
    let seen=0
    for(let i=0;i<value.length;i++)if(/[۰-۹]/.test(value[i])&&++seen===offset)return i+1
    return value.length
  }
  input.value = value
  if (selectionStart != null) input.setSelectionRange(position(digitOffset(selectionStart),selectionStart),position(digitOffset(selectionEnd),selectionEnd),selectionDirection)
}
document.addEventListener('input',localizeInput,true)
document.addEventListener('compositionend',localizeInput,true)

let api = createApi()
const notice = $('appNotice')
let me, op, records=[], people=[], current, selected, controller, busy
let newServiceOrigin='homeView'
let activeVehicle, vehicleReady=false, garageDraft, garageEditing
let tab = 'parts', page, previous, partOrigin, activePart
let locationGeneration=0, finishLocation
const origin = ()=>({id:page,scroll:window.scrollY})
function restore(view) {
  show(view.id)
  window.scrollTo(0,view.scroll)
}
const views = document.querySelectorAll('main > section[id$=View]')
const saveBar=document.querySelector('.save-bar')
function syncServiceBar(){
  const vv=window.visualViewport
  const cramped=vv && (vv.height < 420 || (vv.scale>1.15 && vv.height<560) || window.innerHeight-vv.height>180)
  document.body.classList.toggle('service-bar-inline',!!cramped)
  if(saveBar.getBoundingClientRect().height) document.documentElement.style.setProperty('--save-space',(saveBar.offsetHeight+28)+'px')
}
window.addEventListener('resize',syncServiceBar)
window.visualViewport?.addEventListener('resize',syncServiceBar)
if (typeof ResizeObserver==='function') new ResizeObserver(syncServiceBar).observe(saveBar)
const editor = serviceForm(data=>write(data.expectedVersion==null?'services':'services/'+data.id,
  data.expectedVersion==null?'POST':'PUT',data),()=>{
  clearForm()
  show(selected?'serviceDetailView':newServiceOrigin)
})

function guideGo(target){
  if(target==='garage'||(target!=='specialists'&&!vehicleReady)){show('homeView');openGarage();return}
  if(target==='mileage'){show('homeView');action('editMileage').click()}
  else if(target==='service'||target.startsWith('service-')){
    open(null)
    const hints={
      'service-cost':'ابتدا تاریخ و کیلومتر سرویس را وارد کنید. قیمت قطعه در بخش جزئیات قطعه و عکس رسید در پایان فرم اختیاری‌اند.',
      'service-history':'تاریخ و کیلومتر زمان سرویس را بنویسید؛ ثبت سرویس‌های گذشته نیز امکان‌پذیر است.',
      'service-reminders':'تاریخ و کیلومتر زمان سرویس را ثبت کنید؛ در کارت قطعه، بازهٔ تعویض را اگر می‌دانید وارد کنید.'
    }
    if(hints[target]){
      message($('serviceGuideHint'),hints[target])
      $('serviceKm').focus()
    }
  }
  else if(target==='history')recordsTab('history')
  else if(target==='parts')recordsTab('parts')
  else if(target==='report'){
    report.reset();report.update(records)
    show('homeView')
    $('monthTitle').focus({preventScroll:true})
    $('monthlyReport').scrollIntoView({block:'start'})
  }
  else if(target==='specialists')show('specialistsView')
}
const guide=setupOnboarding({
  save:control=>run(async signal=>{await api('onboarding','POST',{}, {signal})},null,null,{control,label:'در حال ذخیره…'}),
  go:guideGo,
})
const report=monthlyReport(()=>recordsTab('history'))
const notifications=notificationCenter(openNotificationItem)
setupSupport({request:(...args)=>api(...args),perform:run,show})
let notificationGeneration=0, notificationController

// Reminder reads are non-critical: dashboard data and navigation must remain usable
// even if reminder loading is slow or unavailable. Every response is generation-bound.
async function refreshNotifications(){
  const generation=++notificationGeneration, owner=me.account.id
  notificationController?.abort()
  const requestController=new AbortController()
  notificationController=requestController
  const signal=requestController.signal, requestApi=api
  notifications.state('loading')
  const fresh=()=>generation===notificationGeneration && me?.account.id===owner
  try{
    const data=await requestApi('notifications','GET',undefined,{signal})
    if(fresh()&&!signal.aborted)notifications.update(data)
  }catch(error){
    if(!fresh()||signal.aborted)return
    if(error.status===401){signOut();return}
    notifications.state('error')
  }finally{
    if(notificationController===requestController)notificationController=undefined
  }
}
async function openNotificationItem(item,control){
  if(garageBlocked())return
  const from=origin()
  let openingMileage=false
  const completed=await run(async signal=>{
    const vehicle=me.vehicles.find(v=>v.id===item.vehicleId)
    if(!vehicle)return
    if(activeVehicle?.id!==vehicle.id)bindVehicle(vehicle)
    const data=await refresh(signal)
    if(item.kind==='mileage' && data?.vehicle.id===item.vehicleId){
      show('homeView')
      $('mileageForm').hidden=false
      openingMileage=true
      return
    }
    const part=data?.dueParts.find(row=>row.partKey===item.partKey &&
      ['near','due','overdue'].includes(row.status))
    if(!part){
      show('notificationsView')
      message(notice,'این یادآور دیگر فعال نیست؛ فهرست به‌روز شد.')
      return
    }
    partOrigin=from
    activePart=part.partKey
    partDetail(part,records,openDetail)
    show('partDetailView')
  },null,null,{control,label:'در حال بارگذاری…'})
  if(completed && openingMileage && page==='homeView' && activeVehicle?.id===item.vehicleId) $('currentKm').focus()
}
function refreshVisibleMileageReminders(){
  if(document.visibilityState==='visible' && me && page==='homeView' && !busy && !op?.pending && !notificationController)
    void refreshNotifications()
}
document.addEventListener('visibilitychange',refreshVisibleMileageReminders)
setInterval(refreshVisibleMileageReminders,5*60000)
$('openNotifications').onclick=event=>{
  if(!me||garageBlocked())return
  show('notificationsView')
  run(refreshNotifications,null,null,{control:event.currentTarget,label:'در حال دریافت یادآورها…'})
}
$('closeNotifications').onclick=()=>{show('homeView');$('openNotifications').focus()}
$('retryNotifications').onclick=$('retryNotificationPreferences').onclick=e=>run(refreshNotifications,null,null,{control:e.currentTarget,label:'در حال دریافت یادآورها…'})
$('notificationSettings').onclick=()=>{show('settingsView');$('notificationPreferencesTitle').focus()}
$('notificationPreferencesForm').onsubmit=event=>{
  event.preventDefault()
  if(busy||op?.pending)return
  const preferences=notifications.preferences(), generation=++notificationGeneration
  notificationController?.abort()
  const form=$('notificationPreferencesForm')
  message($('notificationPreferencesError'),'')
  run(async signal=>{
    const data=await api('notifications/preferences','PATCH',preferences,{signal})
    if(generation===notificationGeneration && !signal.aborted){
      notifications.update(data)
      message(notice,'تنظیمات یادآورها ذخیره شد.')
    }
  },form,()=>form.requestSubmit())
}

function show(id) {
  if (me && !vehicleReady && ['recordsView','serviceView','serviceDetailView','partDetailView'].includes(id)) id='homeView'
  if (page==='settingsView' && id!==page) otp.leaveSettings()
  if (page==='specialistsView' && id!==page) invalidateLocation()
  page = id
  for (const node of views) node.hidden = node.id!==id
  $('bottomNav').hidden = !['homeView','recordsView','settingsView','specialistsView'].includes(id)
  for (const node of document.querySelectorAll('[data-view]'))
    node.setAttribute('aria-current',node.dataset.view===page?'page':'false')
  window.scrollTo(0,0)
  $(id).querySelector('h1')?.focus()
  syncServiceBar()
  syncProgressVisibility()
}
function clearForm() {
  editor.clear()
  $('serviceForm').reset()
  $('specialistId').replaceChildren()
  $('partsList').replaceChildren()
  message($('error'),'')
}
for (const input of document.querySelectorAll('input[type=password]')) passwordControl(input)
let signup, signupExpiry
function clearSignup() {
  clearTimeout(signupExpiry)
  signup = null
  $('signupForm').reset()
  $('signupForm').hidden = true
  message($('signupError'),'')
}
function auth(mode) {
  const landing=mode==='landing'
  $('landingIntro').hidden = !landing
  $('authPanel').hidden = landing
  $('authView').setAttribute('aria-labelledby',landing?'landingTitle':'authTitle')
  clearSignup()
  for (const id of ['login','registration','passwordRecovery']) {
    $(id+'Form').hidden = id!==mode
    $(id+'Form').reset()
    message($(id+'Error'),'')
  }
  action('openRegistration').hidden = mode!=='login'
  $('authTitle').textContent = {login:'ورود به حساب',registration:'ثبت‌نام',passwordRecovery:'بازیابی رمز'}[mode] ?? 'ورود به حساب'
  otp.clearRecovery()
  if (!$('authView').hidden) {
    window.scrollTo(0,0)
    $(landing?'landingTitle':'authTitle').focus()
  }
}
function signOut() {
  notificationGeneration++
  notificationController?.abort()
  // Active garage selection is a tab preference, not account data.
  // Clear it when ending the session, but leave unresolved operation IDs intact.
  try { if(me?.account.id)sessionStorage.removeItem('mashin-man:active:'+me.account.id) } catch {}
  controller?.abort()
  clearForm()
  document.body.replaceChildren()
  location.reload()
}
function lock(value) {
  busy = value
  const pending = !!op?.pending
  for (const node of views) node.inert = value || pending
  $('bottomNav').inert = value || pending
  $('specialistForm').inert = value
  $('serviceFields').disabled = value || pending
  $('saveService').disabled = value || pending
  $('saveProgress').hidden = !value || page!=='serviceView'
  $('recoveryView').inert = value
  $('recoveryView').hidden = !pending
  $('recoveryActions').hidden = false
  $('recoveryStatus').textContent = value?'در حال بررسی…':'نتیجه هنوز مشخص نیست.'
  const slot = page==='serviceView' ? retrySlot : $('recoveryActions')
  if (retry.parentElement!==slot) slot.prepend(retry)
  retry.hidden = !pending || value
  if (pending && !value) {
    $('recoveryView').scrollIntoView({block:'nearest'})
    action('checkRecovery').focus({preventScroll:true})
  }
  if (pending && page==='serviceView') {
    $('serviceView').inert = value
    $('cancelService').disabled = action('backFromService').disabled = true
  } else $('cancelService').disabled = action('backFromService').disabled = false
}

let activeProgress
function syncProgressVisibility() {
  const status=$('authProgress')
  if(!status)return
  const control=activeProgress?.control
  const visible=control?.isConnected && control.getClientRects().length && !control.closest('[hidden]')
  const fallback=Boolean(activeProgress && (!visible || activeProgress.rich) && page!=='authView')
  status.classList.toggle('request-progress',fallback)
  status.classList.toggle('sr-only',!fallback)
}
function operationProgress(loading,root) {
  const focused=document.activeElement?.closest('button')
  const candidate=loading?.control ?? root?.querySelector('button[type=submit]:not([value=cancel])') ?? focused
  const control=candidate instanceof HTMLButtonElement && candidate.isConnected ? candidate : null
  const label=loading?.label ?? (root?'در حال ذخیره…':'در حال انجام…')
  const status=$('authProgress')
  const simple=control && !control.childElementCount
  const original=control?.textContent
  const wasDisabled=control?.disabled
  activeProgress={control,rich:!!control && !simple}
  if(control){
    // Keep icon/card children and existing accessible names intact.
    if(simple)control.textContent=label
    else control.setAttribute('data-progress-rich','')
    control.disabled=true
    control.setAttribute('aria-busy','true')
  }
  status.textContent=label
  syncProgressVisibility()
  return ()=>{
    // OTP and other controllers may have changed the next action in flight.
    if(control){
      if(simple && control.textContent===label)control.textContent=original
      control.disabled=wasDisabled
      control.removeAttribute('aria-busy')
      control.removeAttribute('data-progress-rich')
    }
    activeProgress=null
    status.textContent=''
    syncProgressVisibility()
  }
}

async function run(task,root,retry,loading) {
  if (busy) return false
  controller?.abort()
  controller = new AbortController()
  const {signal} = controller
  const finishProgress = operationProgress(loading,root)
  lock(true)
  notice.className = 'notice notice--success'
  message(notice,'')
  try {
    if(me){
      const profile=await read('me',signal)
      if(profile.account.id!==me.account.id){signOut();return false}
      me.account=profile.account
      me.vehicles=profile.vehicles??(profile.vehicle?[profile.vehicle]:[])
    }
    await task(signal)
    return true
  } catch (e) {
    if (signal.aborted) return false
    if (e.status===401 && me) return signOut()
    let text = e.status ? e.message : 'ارتباط برقرار نشد. دوباره تلاش کنید.'
    if (root===$('registrationForm') && e.status===429) text = 'تعداد درخواست‌ها محدود است. برای ارسال دوباره دست‌کم یک دقیقه صبر کنید.'
    if (root===$('registrationForm') && e.status===503) text = 'ارسال کد ثبت‌نام در دسترس نیست. بعداً تلاش کنید.'
    if (root===$('signupForm') && e.status===422) text = 'تأیید انجام نشد. کد را بررسی کنید یا از ورود و بازیابی رمز استفاده کنید.'
    lock(false)
    notice.className = 'notice notice--error'
    message(notice,text)
    if (root) {
      problems(root,e.errors ?? [])
      const output = $(root.id.replace('Form','Error')) ?? $(root.id+'Error')
      if (output && output!==root) message(output,text)
    }
    if (page==='serviceView') {
      message($('error'),text)
      if (e.errors?.length) editor.showErrors(e.errors)
    }
    if (me && $('dashboardContent').hidden) {
      $('dashboardLoading').hidden = true
      $('dashboardError').hidden = false
    }
    if (e.status===409 && me && op && !op.pending) {
      lock(true)
      try {
        await refresh(signal)
        if (page==='serviceView') editor.refresh(current)
        if (page==='serviceDetailView') {
          const fresh = records.find(s=>s.id===selected.id)
          if (fresh) await detail(fresh,signal)
          else show('homeView')
        }
      } catch (error) {
        if (error.status===401) return signOut()
        notice.append(' بازخوانی ناموفق بود.')
      }
    }
    if (retry && !op?.pending && !e.status) notice.append(button('تلاش مجدد',retry))
    return false
  } finally {
    finishProgress()
    if (!signal.aborted) lock(false)
  }
}

const read = (path,signal)=>api(path,'GET',undefined,{signal})
function syncVehicleControls() {
  $('vehicleContent').hidden=!vehicleReady
  $('settingsManageVehicles').hidden=!activeVehicle
  $('settingsGarageHint').textContent=activeVehicle?'خودروهای خود را اضافه، انتخاب یا ویرایش کنید.':'برای شروع، نخستین خودرو را اضافه کنید؛ انجام این کار اختیاری است.'
  document.querySelector('[data-view="recordsView"]').disabled=!vehicleReady
}
const garageDisclosure=$('garageDisclosure')
$('garageTitle').addEventListener('click',event=>{
  if(me&&!me.vehicles.length)event.preventDefault()
})
garageDisclosure.addEventListener('toggle',()=>{
  if(me&&!me.vehicles.length&&!garageDisclosure.open)garageDisclosure.open=true
})
function renderGarage() {
  const empty=!me.vehicles.length
  $('garageActiveModel').textContent=activeVehicle?'خودروی فعال: '+activeVehicle.model:'خودرویی ثبت نشده'
  $('garageVehicleCount').textContent=fa(me.vehicles.length)+' خودرو'
  $('garageToggle').hidden=empty
  if(empty){
    garageDisclosure.open=true
    $('garageTitle').setAttribute('aria-disabled','true')
  }else $('garageTitle').removeAttribute('aria-disabled')
  $('garageEmpty').hidden=!empty
  $('editActiveVehicle').hidden=!activeVehicle
  $('garageList').replaceChildren(...me.vehicles.map(vehicle=>{
    const control=button('',()=>switchVehicle(vehicle,control))
    control.classList.add('garage-choice')
    control.dataset.vehicleId=vehicle.id
    const label=document.createElement('span')
    label.textContent=vehicle.model+(vehicle.year?' · '+persianDigits(vehicle.year):'')
    control.append(label)
    const active=vehicle.id===activeVehicle?.id
    control.setAttribute('aria-pressed',String(active))
    if(active){
      const badge=document.createElement('small')
      badge.textContent='فعال'
      control.append(badge)
    }
    return control
  }))
  syncVehicleControls()
}
function persistActive() {
  try {
    const key='mashin-man:active:'+me.account.id
    if(activeVehicle)sessionStorage.setItem(key,activeVehicle.id)
    else sessionStorage.removeItem(key)
  }catch{}
}
function bindVehicle(vehicle) {
  const nextApi=createApi(fetch,me.account.id,vehicle?.id)
  const nextOp=operations(nextApi,me.account.id,localStorage,vehicle?.id)
  activeVehicle=vehicle??null
  vehicleReady=false
  api=nextApi
  op=nextOp
  persistActive()
  clearForm()
  selected=previous=partOrigin=activePart=null
  current=null
  records=[];people=[]
  report.reset()
  report.update([])
  $('mileageForm').hidden=true
  $('savedReceipt').hidden=true
  $('savedReceipt').removeAttribute('src')
  $('specialistVisits').hidden=true
  $('specialistVisits').dataset.person=''
  for(const id of ['historyList','allPartsList','recentHistoryList','dueKm','status','serviceDetailParts','serviceDetailContent','partDetailContent','partHistoryList','specialistVisitsList'])
    $(id).replaceChildren()
  $('dashboardContent').hidden=true
  $('dashboardLoading').hidden=false
  $('dashboardError').hidden=true
  syncVehicleControls()
}
function garageBlocked(){
  if(busy || op?.pending)return true
  if(pendingOperation(me.account.id).operationId){
    notice.className='notice notice--error'
    message(notice,'عملیات در انتظار است؛ برای بررسی نتیجه ابتدا صفحه را بازخوانی کنید.')
    return true
  }
  return false
}
function switchVehicle(vehicle,control) {
  if(garageBlocked() || vehicle.id===activeVehicle?.id) return
  run(async signal=>{
    bindVehicle(vehicle)
    show('homeView')
    await refresh(signal)
    document.querySelector('[data-vehicle-id="'+CSS.escape(vehicle.id)+'"]')?.focus()
  },null,null,{control,label:'در حال بارگذاری خودرو…'})
}
function openGarage(vehicle=null){
  if(garageBlocked())return
  garageEditing=vehicle
  garageDraft=vehicle?.id??crypto.randomUUID()
  const form=$('garageForm')
  form.reset();problems(form,[]);message($('garageError'),'')
  $('garageFormTitle').textContent=vehicle?'ویرایش خودرو':'افزودن خودرو'
  form.elements.model.value=vehicle?.model??''
  form.elements.year.value=persianDigits(vehicle?.year)
  form.elements.currentKm.value=''
  form.elements.currentKm.disabled=!!vehicle
  $('garageMileageField').hidden=!!vehicle
  $('cancelGarage').textContent=vehicle?'انصراف':'بعداً'
  show('garageView')
}
$('addVehicle').onclick=$('settingsAddVehicle').onclick=()=>openGarage()
$('settingsManageVehicles').onclick=()=>{
  show('homeView')
  garageDisclosure.open=true
  $('garageTitle').focus()
}
$('editActiveVehicle').onclick=()=>openGarage(activeVehicle)
$('backGarage').onclick=$('cancelGarage').onclick=()=>show('homeView')
$('garageForm').onsubmit=event=>{
  event.preventDefault()
  const form=$('garageForm'),model=form.elements.model.value.trim()
  problems(form,[]);message($('garageError'),'')
  if(!model)return problems(form,[{field:'model',message:'مدل خودرو را وارد کنید.'}])
  const data={model}
  for(const field of ['year',...(garageEditing?[]:['currentKm'])]){
    try{data[field]=integer(form.elements[field].value,field==='year'?9999:9999999)}
    catch(error){return problems(form,[{field,message:error.message}])}
  }
  if(garageBlocked())return
  const editing=garageEditing,id=garageDraft
  run(async signal=>{
    const result=await api(editing?'vehicles/'+id:'vehicles',editing?'PATCH':'POST',editing?data:{...data,id},{signal})
    const first=!me.vehicles.length
    me.vehicles=result.vehicles
    if(first)garageDisclosure.open=false
    if(editing){activeVehicle=result.vehicle;vehicleReady=false}
    else bindVehicle(result.vehicle)
    show('homeView')
    await refresh(signal)
    message(notice,editing?'مشخصات خودرو ذخیره شد.':'خودرو اضافه شد.')
  },form,()=>form.requestSubmit())
}
async function refresh(signal) {
  // Keep the active vehicle explicitly pinned; never adopt another tab's/default car.
  const [data,list,saved] = activeVehicle ?
    await Promise.all(['dashboard','services','specialists'].map(path=>read(path,signal))) :
    [null,{items:[]},await read('specialists',signal)]
  if (signal.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
  if(data && data.vehicle.id!==activeVehicle?.id) throw Error('پاسخ خودرو با انتخاب فعلی یکسان نیست.')
  current = data?.vehicle.currentKm??null
  records = list.items
  people = saved.items
  vehicleReady=!!data
  if(data)activeVehicle=data.vehicle
  guide.update({hasVehicle:!!data,model:data?.vehicle.model,currentKm:current,serviceCount:records.length,hasPartStatus:!!data?.dueParts.length,hasConfiguredDue:!!data?.dueParts.some(part=>part.dueKm!=null),monthServiceCount:summarizeMonth(records,monthKey(today())).count})
  report.update(records)
  if(data)dashboard(data,records,openDetail,part=>{
    partOrigin = origin()
    activePart = part.partKey
    partDetail(part,records,openDetail)
    show('partDetailView')
  })
  if (data && previous?.id==='partDetailView') {
    const part = data.dueParts.find(p=>p.partKey===activePart)
    if (part) partDetail(part,records,openDetail)
    else previous = partOrigin
  }
  const visitsVisible = !$('specialistVisits').hidden
  specialists(people,(person,control)=>run(async signal=>{
    $('specialistVisits').dataset.person = person.id
    const {visits} = await read('specialists/'+person.id,signal)
    $('specialistVisits').hidden = false
    $('specialistVisitsList').replaceChildren(...visits.map(s=>serviceRow(s,openDetail)))
  },null,null,{control,label:'در حال دریافت سوابق…'}),(path,method,body,control)=>run(async signal=>{
    await api('specialists'+path,method,body,{signal})
    await refresh(signal)
  },$('specialistForm'),null,{control,label:method==='DELETE'?'در حال حذف…':'در حال ذخیره…'}))
  const personId = $('specialistVisits').dataset.person
  if (visitsVisible && people.some(p=>p.id===personId)) {
    const visits = records.filter(s=>s.specialistId===personId)
    $('specialistVisits').hidden = false
    $('specialistVisitsList').replaceChildren(...visits.map(s=>serviceRow(s,openDetail)))
  }
  $('accountPhone').textContent = me.account.mobile
  $('phoneUnverified').hidden = !!me.account.mobileVerifiedAt
  $('phoneVerified').hidden = !me.account.mobileVerifiedAt
  otp.account(me.account)
  for (const input of document.querySelectorAll('#accountForm [name]'))
    input.value = me.account[input.name] ?? ''
  $('dashboardLoading').hidden=$('dashboardError').hidden=true
  $('dashboardContent').hidden=false
  renderGarage()
  void refreshNotifications()
  return data
}

function open(service) {
  if(!vehicleReady)return show('homeView')
  selected = service
  newServiceOrigin=page==='recordsView'?'recordsView':'homeView'
  message($('serviceGuideHint'),'')
  editor.open(service,current,people)
  $('serviceTitle').textContent = service?'ویرایش سرویس':'ثبت سرویس'
  show('serviceView')
}
function openDetail(service,control) {
  if(!vehicleReady || !records.some(row=>row.id===service?.id))return
  previous = origin()
  run(signal=>detail(service,signal),null,null,{control,label:'در حال دریافت جزئیات…'})
}
const remove = button('حذف عکس',()=>ask('عکس رسید حذف شود؟',()=>run(async signal=>{
  await receipt(api,selected,'DELETE',undefined,signal)
  await refresh(signal)
  await detail(records.find(s=>s.id===selected.id),signal)
},null,null,{control:remove,label:'در حال حذف عکس…'})))
remove.className='button button--text service-detail-remove'
remove.dataset.action='removeSavedReceipt'
$('receiptActions').append(remove)
$('reloadSavedReceipt').onclick=e=>run(signal=>detail(selected,signal),null,null,{control:e.currentTarget,label:'در حال دریافت عکس…'})
async function detail(service,signal) {
  selected = service
  serviceDetail(service)
  show('serviceDetailView')
  const image = $('savedReceipt')
  image.hidden = true
  image.removeAttribute('src')
  $('serviceReceipt').hidden = false
  remove.hidden = !service.hasReceipt
  $('reloadSavedReceipt').hidden=true
  const upload=action('retryReceipt')
  upload.hidden=false
  upload.textContent=service.hasReceipt?'تعویض عکس رسید':'افزودن عکس رسید'
  message($('savedReceiptNotice'),service.hasReceipt?'در حال دریافت عکس…':'رسیدی ثبت نشده است.')
  if (service.hasReceipt) {
    try{
      await display(await receipt(api,service,'GET',undefined,signal),image)
      if (signal.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
      image.hidden=false
      message($('savedReceiptNotice'),'')
    }catch(error){
      if(signal.aborted||error.status===401)throw error
      image.hidden=true
      message($('savedReceiptNotice'),'دریافت عکس انجام نشد. دوباره تلاش کنید.')
      $('reloadSavedReceipt').hidden=false
    }
  }
}
action('retryReceipt').onclick = ()=>{
  const service = selected
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = $('receiptImage').accept
  input.onchange = ()=>{
    const file = input.files[0]
    if (!file || selected!==service || page!=='serviceDetailView') return
    if (!input.accept.split(',').includes(file.type) || file.size>2097152)
      return message($('savedReceiptNotice'),'فقط JPEG، PNG یا WebP تا ۲ مگابایت مجاز است.')
    run(async signal=>{
      await receipt(api,service,'PUT',file,signal)
      await refresh(signal)
      await detail(records.find(row=>row.id===service.id),signal)
    },null,null,{control:action('retryReceipt'),label:'در حال ذخیرهٔ عکس…'})
  }
  input.click()
}
action('editService').onclick = ()=>open(selected)
action('shareService').onclick = ()=>share(selected)
action('deleteService').onclick = ()=>ask('این نوبت و رسید آن حذف شوند؟',()=>
  write('services/'+selected.id,'DELETE',{expectedVersion:selected.version}))
action('back',$('serviceDetailView')).onclick = ()=>restore(previous)
action('back',$('partDetailView')).onclick = ()=>restore(partOrigin)

async function complete(outcome,signal) {
  if (outcome.state==='unknown') return
  if (outcome.state==='cancelled') {
    message(notice,'عملیات لغو شد.')
    if ($('dashboardContent').hidden) await refresh(signal)
    return
  }
  const {result} = outcome
  const editing = !!editor.original?.version
  const file = editor.file
  const receiptVersion = editor.original?.receiptVersion ?? 0
  clearForm()
  $('mileageForm').hidden = true
  show('homeView')
  message(notice,result.deleted?'نوبت حذف شده است.':'ذخیره شد.')
  let conflict = false
  if (file && result.service && !result.deleted) {
    try {
      await receipt(api,{id:result.id,receiptVersion},'PUT',file,signal)
      notice.append(' رسید ذخیره شد.')
    } catch (e) {
      if (e.status===401) throw e
      conflict = e.status===409
      notice.append(' رسید ذخیره نشد. از جزئیات نوبت دوباره اقدام کنید.')
    }
  }
  await refresh(signal)
  const saved = records.find(s=>s.id===result.id)
  if (saved && !editing) notice.append(button('جزئیات نوبت',()=>openDetail(saved)))
  if (result.deleted && previous) restore(previous)
  if (saved && (editing || conflict)) {
    if (!editing) previous = origin()
    await detail(saved,signal)
  }
}
function write(path,method,data) {
  if(!vehicleReady || !activeVehicle)return
  const mileage=path==='vehicle/mileage'
  const control=mileage?$('updateKm'):method==='DELETE'?action('deleteService'):$('saveService')
  const label=mileage?'در حال به‌روزرسانی…':method==='DELETE'?'در حال حذف…':'در حال ذخیره…'
  run(async signal=>{
    await complete(await op.start(path,method,data),signal)
  },mileage?$('mileageForm'):null,()=>page==='serviceView' ? $('serviceForm').requestSubmit() : reload(),{control,label})
}
function resolve(method,control) {
  run(async signal=>complete(await op[method](),signal),null,reload,{control,label:method==='cancel'?'در حال لغو…':method==='retry'?'در حال تلاش مجدد…':'در حال بررسی…'})
}
const retry = action('retrySave')
const retrySlot = retry.parentElement
retry.onclick = ()=>resolve('retry',retry)
action('checkRecovery').onclick = e=>resolve('check',e.currentTarget)
action('cancelRecovery').onclick = e=>resolve('cancel',e.currentTarget)
async function session(data,signal) {
  me = data
  me.vehicles=data.vehicles??(data.vehicle?[data.vehicle]:[])
  garageDisclosure.open=!me.vehicles.length
  let preferred
  try {preferred=sessionStorage.getItem('mashin-man:active:'+me.account.id)}catch{}
  const pending=pendingOperation(me.account.id)
  // Before v7 the sole vehicle was implicit; always recover it first.
  const target=pending.operationId?pending.vehicleId:preferred
  if(pending.vehicleId && !me.vehicles.some(v=>v.id===pending.vehicleId))
    throw Object.assign(Error('خودروی عملیات در انتظار یافت نشد؛ عملیات جدید انجام نمی‌شود.'),{status:409})
  bindVehicle(me.vehicles.find(v=>v.id===target)??me.vehicles[0])
  show('homeView')
  await refresh(signal)
  const outcome = op.pending && await op.check()
  // The optional guide must never hold authenticated navigation behind a slow read.
  const owner=me.account.id, sessionApi=api
  sessionApi('onboarding').then(state=>{
    if(me?.account.id===owner && typeof state.completed==='boolean')guide.status(state.completed)
  }).catch(()=>{})
  if (outcome) await complete(outcome,signal)
}
function reload() { run(refresh,null,reload) }
action('retryDashboard').onclick = reload

for (const mode of ['login','registration','account']) {
  const form = $(mode+'Form')
  form.onsubmit = event=>{
    event.preventDefault()
    const data = Object.fromEntries(new FormData(form))
    for (const key in data) if (data[key]==='' && key!=='password') data[key]=null
    problems(form,[])
    message($(mode+'Error'),'')
    run(async signal=>{
      if (mode==='login'||mode==='registration') {
        const result = await api(mode==='login'?'auth/login':'auth/register','POST',data)
        if (mode==='registration' && result.challengeId) {
          signup = {mobile:data.mobile,challengeId:result.challengeId}
          form.elements.password.value = ''
          form.hidden = true
          $('signupForm').hidden = false
          $('authTitle').textContent = 'تأیید موبایل'
          signupExpiry = setTimeout(()=>{
            editSignup()
            message($('registrationError'),'زمان تأیید تمام شد. دوباره درخواست بدهید.')
          },120000)
          requestAnimationFrame(()=>$('signupCode').focus())
          return
        }
        form.reset()
        await session(result,signal)
      } else {
        const profile=await api('me','PATCH',data,{signal})
        me.account=profile.account
        await refresh(signal)
        message(notice,'ذخیره شد.')
      }
    },form,()=>me?reload():form.requestSubmit(),{
      control:form.querySelector('[type=submit]'),label:mode==='login'?'در حال ورود…':mode==='registration'?'در حال ارسال کد…':'در حال ذخیره…',
    })
  }
}
function editSignup() {
  clearSignup()
  $('authTitle').textContent = 'ثبت‌نام'
  $('registrationForm').hidden = false
  $('registerPassword').focus()
}
action('openSignupDraft').onclick = editSignup
$('signupForm').onsubmit = event=>{
  event.preventDefault()
  if (!signup) return
  const code = $('signupCode').value
  $('signupCode').value = ''
  message($('signupError'),'')
  run(async signal=>{
    const data = await api('auth/register/confirm','POST',{...signup,code},{signal})
    clearSignup()
    $('registrationForm').reset()
    await session(data,signal)
  },$('signupForm'),null,{control:$('signupForm').querySelector('[type=submit]'),label:'در حال تأیید کد…'})
}
action('openRegistration').onclick = ()=>auth('registration')
action('landingSignup').onclick = $('landingBottomSignup').onclick = ()=>auth('registration')
action('landingLogin').onclick = ()=>auth('login')
action('backToLanding').onclick = ()=>auth('landing')
action('forgotPassword').onclick = ()=>auth('passwordRecovery')
const otp = otpControls(run,(path,data,signal)=>api(path,'POST',data,{signal}),async signal=>{
  const profile=await read('me',signal)
  me.account=profile.account
  otp.account(me.account)
  $('phoneUnverified').hidden = !!me.account.mobileVerifiedAt
  $('phoneVerified').hidden = !me.account.mobileVerifiedAt
  message(notice,'شماره موبایل تأیید شد.')
},()=>{
  auth('login')
  message(notice,'رمز عبور تغییر کرد. با رمز جدید وارد شوید.')
})
for (const node of document.querySelectorAll('[data-action=backToLogin]')) node.onclick=()=>auth('login')
action('signOut').onclick = e=>run(async()=>{ await api('auth/logout','POST'); signOut() },null,null,{control:e.currentTarget,label:'در حال خروج…'})
action('deleteAccount').onclick = e=>{
  const control=e.currentTarget
  ask('حساب و همه اطلاعات آن حذف شوند؟',password=>
    run(async()=>{await api('me','DELETE',{password}); signOut()},$('confirmDialog'),null,{control,label:'در حال حذف حساب…'}),'رمز عبور')
}

function recordsTab(name) {
  if(!vehicleReady)return show('homeView')
  tab = name
  for (const key of ['parts','history']) {
    $(key+'Panel').hidden = key!==tab
    document.querySelector('[aria-controls="'+key+'Panel"]').setAttribute('aria-pressed',String(key===tab))
  }
  show('recordsView')
}
for (const node of document.querySelectorAll('[data-view]')) node.onclick = ()=>show(node.dataset.view)
for (const node of document.querySelectorAll('[data-action=viewAllParts]')) node.onclick = ()=>recordsTab('parts')
for (const node of document.querySelectorAll('[data-action=viewAllHistory]')) node.onclick = ()=>recordsTab('history')
const picker = $('specialistsView')
const find = action('findSpecialist',$('serviceForm'))
const results = picker.querySelector('.specialist-search-results')
const search = $('specialistSearchForm')
let pickerScroll
function closePicker() {
  picker.classList.remove('specialist-picker--service')
  $('specialistsTitle').textContent = 'متخصصان من'
  search.reset()
  search.hidden = results.hidden = $('specialistSearchError').hidden = true
  choices.replaceChildren()
  results.replaceChildren()
  show('serviceView')
  window.scrollTo(0,pickerScroll)
  find.focus({preventScroll:true})
}
picker.querySelector('.specialist-picker-back').onclick = closePicker
const choices = document.createElement('div')
function invalidateLocation(){
  locationGeneration++
  finishLocation?.()
}
function searchNearby(area,control,fromLocation=false) {
  if(!fromLocation)invalidateLocation()
  const query = $('specialistQuery').value.trim()
  if (!area && !query) { message($('locationHint'),'شهر یا محله را وارد کنید یا موقعیت فعلی را انتخاب کنید.'); return }
  run(async signal=>{
    const path = area ? 'specialists/search?'+new URLSearchParams({term:'خدمات خودرو',lat:area.lat.toFixed(6),lng:area.lng.toFixed(6)})
      : query ? 'specialists/geocode?'+new URLSearchParams({query}) : 'specialists/search'
    choices.replaceChildren()
    syncProgressVisibility()
    $('specialistSearchError').hidden = true
    try {
      const {items} = await read(path,signal)
      const areas = query && !area
      const available = items.filter(item=>areas ? Number.isFinite(item.lat) && Number.isFinite(item.lng) : item.name)
      if (!available.length) choices.textContent = 'نتیجه‌ای یافت نشد.'
      for (const item of available) {
        const title = [item.name,item.address].filter(Boolean).join(' · ')
        choices.append(button(title,event=>{
          if (areas) return searchNearby(item,event.currentTarget)
          if (!picker.classList.contains('specialist-picker--service')) {
            ask('این متخصص به فهرست شما اضافه شود؟',()=>run(async signal=>{
              await api('specialists','POST',{id:crypto.randomUUID(),name:item.name,address:item.address,neshanId:item.neshanId},{signal})
              await refresh(signal)
              search.hidden=results.hidden=true
              message(notice,'متخصص اضافه شد.')
            }))
            return
          }
          closePicker()
          editor.chooseSpecialist({id:crypto.randomUUID(),name:item.name,address:item.address,neshanId:item.neshanId})
        }))
      }
    } catch (error) {
      if (![422,429,503].includes(error.status)) throw error
      message($('specialistSearchError'),error.status===429?'درخواست‌های زیادی ارسال شده. کمی صبر کنید و دوباره تلاش کنید.':'جست‌وجوی نزدیک در دسترس نیست. می‌توانید متخصص را دستی اضافه کنید.')
    }
  },null,null,{control:control??search.querySelector('[type=submit]'),label:'در حال جست‌وجو…'})
}
search.onsubmit = e=>{e.preventDefault(); searchNearby(null,e.submitter)}
action('nearMe').onclick = e=>{
  const hint=$('locationHint')
  if (!navigator.geolocation) return message(hint,'موقعیت در این مرورگر در دسترس نیست. شهر یا محله را وارد کنید.')
  const control=e.currentTarget
  if(control.disabled)return
  invalidateLocation()
  const generation=locationGeneration,label=control.textContent
  control.disabled=true
  control.setAttribute('aria-busy','true')
  control.textContent='در حال دریافت موقعیت…'
  message(hint,'در حال دریافت موقعیت…')
  const finish=()=>{
    if(finishLocation!==finish)return
    finishLocation=null
    control.disabled=false
    control.removeAttribute('aria-busy')
    control.textContent=label
  }
  finishLocation=finish
  navigator.geolocation.getCurrentPosition(position=>{
    if(generation!==locationGeneration)return
    finish()
    if(page!=='specialistsView' || search.hidden) return
    message(hint,'موقعیت دریافت شد.')
    searchNearby({lat:position.coords.latitude,lng:position.coords.longitude},control,true)
  },()=>{
    if(generation!==locationGeneration)return
    finish();message(hint,'موقعیت در دسترس نیست. شهر یا محله را وارد کنید.')
  },{timeout:10000,maximumAge:0})
}
action('findSpecialist',picker).onclick = ()=>{
  search.hidden = results.hidden = false
  results.replaceChildren(choices)
  searchNearby()
}
find.onclick = ()=>{
  pickerScroll = window.scrollY
  picker.classList.add('specialist-picker--service')
  $('specialistsTitle').textContent = 'یافتن متخصص نزدیک'
  show('specialistsView')
  $('bottomNav').hidden = true
  search.hidden = results.hidden = false
  results.replaceChildren(choices,button('افزودن دستی',()=>{
    closePicker()
    action('addSpecialist',$('serviceForm')).click()
  }),button('انصراف',closePicker))
  searchNearby()
}

$('recordsAddService').onclick = $('openServiceForm').onclick = action('openServiceForm').onclick = ()=>open(null)
action('editMileage').onclick = ()=>{ if(!vehicleReady)return; $('mileageForm').hidden=false; $('currentKm').focus() }
action('cancelMileage').onclick = ()=>{ $('mileageForm').hidden=true; $('currentKm').value=groupedDigits(current) }
$('mileageForm').onsubmit = e=>{
  e.preventDefault()
  problems($('mileageForm'),[])
  try {
    const currentKm = integer($('currentKm').value)
    if (currentKm==null) throw Error('کارکرد را وارد کنید.')
    write('vehicle/mileage','PATCH',{currentKm,expectedCurrentKm:current})
  } catch (e) { problems($('mileageForm'),[{field:'currentKm',message:e.message}]) }
}
window.addEventListener('beforeunload',e=>{
  if ((page==='serviceView' || picker.classList.contains('specialist-picker--service')) && editor.dirty) {e.preventDefault(); e.returnValue=true}
})
window.addEventListener('pageshow',e=>{ if (e.persisted) location.reload() })
function start() {
  auth('landing')
  show('authView')
  $('startupSplash').hidden=false
  run(async signal=>{
    let data
    try { data = await read('me',signal) }
    catch (e) { if (e.status===401) return; throw e }
    await session(data,signal)
  },null,start).finally(()=>{$('startupSplash').hidden=true})
}
start()
