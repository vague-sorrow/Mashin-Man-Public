const confirmationDate = new Intl.DateTimeFormat('fa-IR-u-ca-persian',{
  day:'numeric',month:'long',year:'numeric',timeZone:'Asia/Tehran',
})
export function mileageConfirmationLabel(lastConfirmedAt,currentKm){
  if(lastConfirmedAt==null)return currentKm==null?'کارکرد فعلی را ثبت کنید.':'زمان آخرین تأیید کارکرد مشخص نیست.'
  return 'آخرین تأیید کارکرد: '+confirmationDate.format(new Date(lastConfirmedAt))
}
