import {byId as $,element,button} from './view.js'
import {shortReference} from './support.js'
const labels={open:'باز',in_review:'در حال بررسی',closed:'بسته'}
const categories={technical:'مشکل فنی',account:'حساب و ورود',suggestion:'پیشنهاد',other:'سایر'}
const tones={open:'near',in_review:'due',closed:'remaining'}
const date=new Intl.DateTimeFormat('fa-IR-u-ca-persian',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Tehran'})
const fmt=n=>n.toLocaleString('fa-IR')
let cursor=null,threadCursor=null,ticketId=null,draft=null,busy=false
let listController
const panels=['adminLogin','adminDashboard','adminThread']
function view(id){for(const p of panels)$(p).hidden=p!==id;$('adminLogout').hidden=id==='adminLogin'}
function notice(text=''){$('adminNotice').textContent=text;$('adminNotice').hidden=!text}
function signOut(){$('adminRetry').hidden=true;ticketId=cursor=threadCursor=draft=null;$('adminTickets').replaceChildren();$('adminMessages').replaceChildren();$('adminSubject').textContent='';$('adminReference').textContent='';$('adminMeta').textContent='';$('adminReplyForm').reset();for(const n of document.querySelectorAll('[data-count]'))n.textContent='—';view('adminLogin')}
async function request(path,method='GET',data){
  const parent=listController?.signal,controller=new AbortController()
  const abort=()=>controller.abort()
  if(parent?.aborted)abort()
  else parent?.addEventListener('abort',abort,{once:true})
  const timeout=setTimeout(abort,20000)
  try{
    const response=await fetch('/api/admin/'+path,{method,signal:controller.signal,credentials:'same-origin',headers:data===undefined?{}:{'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)})
    if(response.status===401){signOut();throw Object.assign(Error('نام کاربری، رمز عبور یا نشست معتبر نیست.'),{status:401})}
    if(!response.ok){let payload;try{payload=await response.json()}catch{};throw Object.assign(Error(payload?.error?.message||'دریافت اطلاعات انجام نشد.'),{code:payload?.error?.code})}
    return response.status===204?null:await response.json()
  }catch(error){
    if(controller.signal.aborted || error instanceof TypeError || error instanceof SyntaxError)
      throw Object.assign(Error('ارتباط برقرار نشد. دوباره تلاش کنید.'),{transport:true})
    throw error
  }finally{
    clearTimeout(timeout)
    parent?.removeEventListener('abort',abort)
  }
}
async function run(fn,control=document.activeElement,label='در حال دریافت…'){
  if(busy)return
  busy=true;notice()
  const controls=[...document.querySelectorAll('button, input, textarea, select')].filter(n=>!n.disabled)
  controls.forEach(n=>n.disabled=true)
  const trigger=control?.matches('button') ? control : null
  const original=trigger?.textContent
  const plain=trigger && !trigger.childElementCount
  trigger?.setAttribute('aria-busy','true')
  if(plain)trigger.textContent=label
  $('adminProgress').textContent=label
  try{await fn()}catch(e){notice(e.message||'ارتباط برقرار نشد.')}finally{
    if(plain && trigger.textContent===label)trigger.textContent=original
    trigger?.removeAttribute('aria-busy')
    $('adminProgress').textContent=''
    controls.forEach(n=>n.disabled=false)
    busy=false
    const exitRequested=listController?.signal.aborted
    listController?.abort()
    listController=null
    if(exitRequested)run(logout,$('adminLogout'),'در حال خروج…')
  }
}
const query=(base,value)=>base+(value?'?'+new URLSearchParams({cursor:value}):'')
function ticketCard(ticket){
  const card=button('',event=>run(()=>openThread(ticket.id),event.currentTarget))
  card.classList.add('support-ticket-card')
  const badge=element('span',labels[ticket.status]);badge.className='badge';badge.dataset.status=tones[ticket.status]
  card.append(element('strong',ticket.subject),badge,element('small',categories[ticket.category]+' · '+date.format(ticket.updatedAt)))
  return card
}
async function list(append=false){
  let data,stats
  listController=new AbortController()
  $('adminLogout').disabled=false
  try{
    [data,stats]=await Promise.all([request(query('tickets',append?cursor:null)),request('stats')])
  }catch(error){
    if(listController.signal.aborted)return
    $('adminRefresh').textContent='تلاش مجدد'
    throw error
  }
  $('adminRefresh').textContent='به‌روزرسانی'
  if(!append)$('adminTickets').replaceChildren()
  $('adminTickets').append(...data.items.map(ticketCard))
  cursor=data.nextCursor;$('adminMore').hidden=!cursor;$('adminEmpty').hidden=!!$('adminTickets').childElementCount
  for(const [state,count] of Object.entries(stats.counts))document.querySelector('[data-count='+state+']').textContent=fmt(count)
  view('adminDashboard')
}
function messageRow(item){
  const row=element('li');row.className='support-message';row.dataset.role=item.role
  const heading=element('div');heading.className='support-message-heading'
  heading.append(element('strong',item.role==='staff'?'پشتیبانی':'درخواست‌کننده'),element('small',date.format(item.createdAt)))
  row.append(heading,element('p',item.body));return row
}
async function thread(older=false){
  const data=await request(query('tickets/'+ticketId,older?threadCursor:null))
  const {ticket,messages}=data
  $('adminSubject').textContent=ticket.subject
  $('adminReference').textContent=shortReference(ticket.id);$('adminReference').title=ticket.id
  $('adminMeta').textContent=categories[ticket.category]+' · '+date.format(ticket.updatedAt)
  $('adminThreadStatus').textContent=labels[ticket.status];$('adminThreadStatus').dataset.status=tones[ticket.status]
  $('adminStatusForm').elements.status.value=ticket.status
  $('adminReplyForm').hidden=ticket.status==='closed'
  $('adminClosedNotice').hidden=ticket.status!=='closed'
  const nodes=messages.map(messageRow)
  if(older)$('adminMessages').prepend(...nodes);else $('adminMessages').replaceChildren(...nodes)
  threadCursor=data.nextCursor;$('adminOlder').hidden=!threadCursor
  view('adminThread')
}
async function openThread(id){ticketId=id;threadCursor=null;draft=null;$('adminReplyForm').reset();await thread()}
async function dashboard(){
  view('adminDashboard')
  $('adminEmpty').hidden=$('adminMore').hidden=true
  await list()
}
$('adminLogin').onsubmit=event=>{
  event.preventDefault()
  const data=Object.fromEntries(new FormData(event.currentTarget))
  run(async()=>{
    try{await request('login','POST',data)}catch(error){
      if(!error.transport)throw error
      // The server may have issued a session before the response was lost.
      // Do not retry credentials; probe the existing cookie or offer recovery.
      if(!await checkSession())throw error
    }finally{$('adminPassword').value=''}
    await dashboard()
  },event.submitter,'در حال ورود…')
}
async function logout(){
  await request('logout','POST',{})
  signOut()
}
$('adminLogout').onclick=()=>{
  if(listController)return listController.abort()
  run(logout,$('adminLogout'),'در حال خروج…')
}
$('adminRefresh').onclick=$('adminBack').onclick=e=>run(()=>list(),e.currentTarget)
$('adminMore').onclick=e=>run(()=>list(true),e.currentTarget)
$('adminOlder').onclick=e=>run(()=>thread(true),e.currentTarget)
$('adminReplyForm').onsubmit=e=>{e.preventDefault();const body=$('adminReply').value.trim();if(!body)return notice('متن پاسخ را وارد کنید.');if(draft?.body!==body)draft={id:crypto.randomUUID(),body};run(async()=>{try{await request('tickets/'+ticketId+'/messages','POST',draft)}catch(error){if(error.code==='ticket_closed'){await thread();error.message='درخواست بسته است؛ ابتدا وضعیت را باز کنید.'}throw error}await thread();draft=null;$('adminReplyForm').reset()},e.submitter,'در حال ارسال…')}
$('adminStatusForm').onsubmit=e=>{e.preventDefault();const status=$('adminStatusForm').elements.status.value;run(async()=>{await request('tickets/'+ticketId,'PATCH',{status});await thread()},e.submitter,'در حال ذخیره…')}
async function checkSession(){
  try{await request('session')}catch(error){
    if(error.status===401)return false
    $('adminRetry').hidden=false
    $('adminLogout').hidden=false
    throw error
  }
  $('adminRetry').hidden=true
  return true
}
async function restore(){
  if(await checkSession())await dashboard()
}
$('adminRetry').onclick=e=>run(restore,e.currentTarget,'در حال بررسی نشست…')
run(restore)
