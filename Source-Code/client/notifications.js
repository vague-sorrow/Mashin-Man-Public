import { mileageConfirmationLabel } from './mileage-reminders.js'
import { byId as $, button, element, message } from './view.js'
import { fa } from './domain.js'
const labels={near:'نزدیک موعد',due:'موعد رسیده',overdue:'عبور از موعد'}

export function notificationCenter(open){
  const form=$('notificationPreferencesForm')
  function state(value){
    $('notificationsLoading').hidden=value!=='loading'
    $('notificationsError').hidden=value!=='error'
    $('notificationsEmpty').hidden=true
    $('notificationList').replaceChildren()
    $('notificationsCount').hidden=true
    $('openNotifications').setAttribute('aria-label','یادآورها')
    $('notificationPreferencesLoading').hidden=value!=='loading'
    $('retryNotificationPreferences').hidden=value!=='error'
    form.hidden=true
  }
  function update({preferences,items}){
    state('ready')
    $('notificationsCount').textContent=fa(items.length)
    $('notificationsCount').hidden=false
    $('openNotifications').setAttribute('aria-label','یادآورها: '+fa(items.length)+' یادآور فعال')
    $('notificationsEmpty').hidden=items.length!==0
    for(const key of Object.keys(labels))form.elements[key].checked=preferences[key]
    form.elements.mileageIntervalDays.value=String(preferences.mileageIntervalDays??14)
    form.hidden=false
    message($('notificationPreferencesError'),'')
    $('notificationList').replaceChildren(...items.map(item=>{
      const row=button('',event=>open(item,event.currentTarget))
      row.classList.add('notification-card')
      row.dataset.notificationVehicle=item.vehicleId
      if(item.kind==='mileage'){
        row.dataset.notificationKind='mileage'
        row.classList.add('mileage-reminder-card')
        const summary=element('span');summary.className='notification-summary'
        summary.append(element('strong','به‌روزرسانی کارکرد'),element('small',item.vehicleModel))
        const status=element('span',item.currentKm==null?'ثبت کارکرد':'نیاز به تأیید')
        status.className='badge';status.dataset.status='mileage'
        const checked=element('span',mileageConfirmationLabel(item.lastConfirmedAt,item.currentKm))
        checked.className='notification-distance'
        row.append(summary,status,checked)
        return row
      }
      row.dataset.notificationKind='part'
      row.dataset.notificationPart=item.partKey
      const summary=element('span');summary.className='notification-summary'
      summary.append(element('strong',item.partLabel),element('small',item.vehicleModel))
      const status=element('span',labels[item.status]);status.className='badge';status.dataset.status=item.status
      const distance=element('span',item.remainingKm===0?'اکنون موعد تعویض است':item.remainingKm<0?fa(-item.remainingKm)+' کیلومتر از موعد گذشته':fa(item.remainingKm)+' کیلومتر مانده')
      distance.className='notification-distance'
      row.append(summary,status,distance)
      return row
    }))
  }
  return {state,update,preferences:()=>({...Object.fromEntries(Object.keys(labels).map(key=>[key,form.elements[key].checked])),mileageIntervalDays:Number(form.elements.mileageIntervalDays.value)})}
}
