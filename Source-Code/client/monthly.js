import { byId as $ } from './view.js'
import { fa, today } from './domain.js'
const format=new Intl.DateTimeFormat('en-u-ca-persian-nu-latn',{timeZone:'UTC',year:'numeric',month:'2-digit'})
const months=['فروردین','اردیبهشت','خرداد','تیر','مرداد','شهریور','مهر','آبان','آذر','دی','بهمن','اسفند']
export function monthKey(date){
  const parts=Object.fromEntries(format.formatToParts(new Date(date)).map(p=>[p.type,p.value]))
  return parts.year+'/'+parts.month
}
export function summarizeMonth(records,key){
  const services=records.filter(r=>monthKey(r.date)===key)
  const parts=services.flatMap(r=>r.parts)
  const known=parts.filter(p=>p.price!=null)
  return {count:services.length,missing:parts.length-known.length,known:known.length,cost:known.reduce((sum,p)=>sum+BigInt(p.price),0n)}
}
export function monthlyReport(openHistory){
  let data=[], keys=[], active
  function render(){
    const {count,cost,missing,known}=summarizeMonth(data,active)
    const [year,month]=active.split('/')
    $('monthLabel').textContent=months[Number(month)-1]+' '+year.replace(/\d/g,n=>'۰۱۲۳۴۵۶۷۸۹'[n])
    $('monthServiceCount').textContent=fa(count)
    $('monthKnownCost').textContent=known?fa(cost)+' تومان':'قیمتی ثبت نشده است'
    $('monthNote').hidden=!count
    $('monthNote').textContent=!count?'':missing?fa(missing)+' قطعه بدون قیمت؛ جمع فقط هزینه‌های ثبت‌شده است.':'جمع از قیمت قطعات ثبت‌شده در سوابق محاسبه شده است.'
    const index=keys.indexOf(active)
    $('previousMonth').disabled=index>=keys.length-1
    $('nextMonth').disabled=index<=0
  }
  $('previousMonth').onclick=()=>{const n=keys.indexOf(active)+1;if(n<keys.length){active=keys[n];render()}}
  $('nextMonth').onclick=()=>{const n=keys.indexOf(active)-1;if(n>=0){active=keys[n];render()}}
  $('monthOpenHistory').onclick=openHistory
  return {reset(){active=undefined},update(records){
    data=records
    keys=[...new Set([monthKey(today()),...records.map(r=>monthKey(r.date))])].sort().reverse()
    if(!keys.includes(active))active=keys[0]
    render()
  }}
}
