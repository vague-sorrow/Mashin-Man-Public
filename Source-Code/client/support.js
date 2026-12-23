import { byId as $,button,element,message } from './view.js'
const labels={technical:'مشکل فنی',account:'حساب و ورود',suggestion:'پیشنهاد',other:'سایر'}
const statuses={open:'باز',in_review:'در حال بررسی',closed:'بسته'}
const tones={open:'near',in_review:'due',closed:'remaining'}
const date=new Intl.DateTimeFormat('fa-IR-u-ca-persian',{year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'Asia/Tehran'})
const dateText=value=>date.format(new Date(value))
export const shortReference=id=>id.replaceAll('-','').slice(0,12).toUpperCase().replace(/(.{6})(.{6})/,'$1-$2')
const base='support/tickets'
const withCursor=(path,cursor)=>cursor?path+'?'+new URLSearchParams({cursor}):path
export function setupSupport({request,perform,show}){
 let active=null,activeStatus=null,threadCursor=null,cursor=null,createDraft,replyDraft
 const createForm=$('supportCreateForm'),replyForm=$('supportReplyForm')
 function required(form,error,fields){
   const inputs=fields.map(name=>form.elements[name])
   for(const input of inputs){
     const hint=input.getAttribute('aria-describedby')
     function clear(){
       input.removeAttribute('aria-invalid')
       if(hint)input.setAttribute('aria-describedby',hint)
       else input.removeAttribute('aria-describedby')
       if(!form.querySelector('[aria-invalid=true]'))message(error,'')
     }
     input.addEventListener('input',()=>{if(input.value.trim())clear()})
     form.addEventListener('reset',clear)
   }
   return text=>{
     const missing=inputs.filter(input=>!input.value.trim())
     if(!missing.length)return true
     message(error,text)
     for(const input of missing){
       input.setAttribute('aria-invalid','true')
       const ids=new Set((input.getAttribute('aria-describedby')||'').split(' ').filter(Boolean))
       input.setAttribute('aria-describedby',[...ids.add(error.id)].join(' '))
     }
     missing[0].focus()
     return false
   }
 }
 const validCreate=required(createForm,$('supportCreateError'),['subject','message'])
 const validReply=required(replyForm,$('supportReplyError'),['body'])
 function card(ticket){
   const row=button('',()=>openTicket(ticket.id))
   row.classList.add('support-ticket-card')
   const title=element('strong',ticket.subject)
   const badge=element('span',statuses[ticket.status]);badge.className='badge';badge.dataset.status=tones[ticket.status]
   const info=element('small',labels[ticket.category]+' · '+dateText(ticket.updatedAt));info.className='muted'
   row.append(title,badge,info)
   return row
 }
 async function loadList(append=false){
   const list=$('supportList'),loading=$('supportListLoading'),error=$('supportListError')
   if(!append){list.replaceChildren();cursor=null}
   loading.hidden=false;error.hidden=true;$('supportEmpty').hidden=true;$('supportMore').hidden=true
   const ok=await perform(async signal=>{
      const data=await request(withCursor(base,append?cursor:null),'GET',undefined,{signal})
      list.append(...data.items.map(card))
      cursor=data.nextCursor
      $('supportMore').hidden=!cursor
      $('supportEmpty').hidden=list.childElementCount!==0
      $('supportAvailability').textContent=data.staffConfigured
          ?'پاسخ تیم پشتیبانی در همین قسمت نمایش داده می‌شود.'
          :'درخواست‌ها اینجا ذخیره می‌شوند؛ دسترسی تیم پشتیبانی هنوز فعال نشده و پس از فعال شدن قابل بررسی‌اند.'
   })
   loading.hidden=true
   if(!ok)error.hidden=false
 }
 async function openList(){
   active=null;show('supportView');await loadList();$('supportTitle')?.focus()
 }
 function messageNode(item){
   const row=element('li');row.className='support-message';row.dataset.role=item.role
   const header=element('div');header.className='support-message-heading'
   header.append(element('strong',item.role==='staff'?'پشتیبانی':'شما'),element('small',dateText(item.createdAt)))
   row.append(header,element('p',item.body));return row
 }
 function renderTicket(data,older=false){
   message($('supportThreadNotice'),'')
   const {ticket,messages,nextCursor}=data
   $('supportTicketSubject').textContent=ticket.subject
   $('supportTicketCategory').textContent=labels[ticket.category]
   $('supportTicketStatus').textContent=statuses[ticket.status]
   $('supportTicketStatus').dataset.status=tones[ticket.status]
   $('supportTicketUpdated').textContent='آخرین تغییر: '+dateText(ticket.updatedAt)
   const reference=element('bdi',shortReference(ticket.id));reference.title=ticket.id
   $('supportTicketReference').replaceChildren('کد پیگیری: ',reference)
   activeStatus=ticket.status
   const closed=activeStatus==='closed'
   $('supportTicketToggle').textContent=closed?'باز کردن مجدد':'بستن درخواست'
   $('supportTicketToggle').className=closed?'button button--secondary':'button button--text'
   replyForm.hidden=closed;$('supportClosedNotice').hidden=!closed
   $('supportReplyHint').textContent='رمز عبور، کد پیامک یا اطلاعات حساس را ننویسید.'
   const list=$('supportMessages')
   if(older)list.prepend(...messages.map(messageNode));else list.replaceChildren(...messages.map(messageNode))
   threadCursor=nextCursor
   $('supportOlderMessages').hidden=!threadCursor
   $('supportTicketContent').hidden=false
 }
 async function fetchThread(signal,older=false){
   const data=await request(withCursor(base+'/'+active,older?threadCursor:null),'GET',undefined,{signal})
   renderTicket(data,older)
 }
 async function loadThread(older=false){
   $('supportThreadLoading').hidden=false;$('supportThreadError').hidden=true
   const ok=await perform(signal=>fetchThread(signal,older))
   $('supportThreadLoading').hidden=true
   if(!ok)$('supportThreadError').hidden=false
 }
 function prepareThread(id){
   active=id;activeStatus=null;threadCursor=null;replyDraft=null
   $('supportTicketContent').hidden=true;$('supportTicketSubject').textContent=''
   $('supportMessages').replaceChildren();replyForm.reset()
   message($('supportReplyError'),'');message($('supportThreadNotice'),'')
   show('supportTicketView')
 }
 async function openTicket(id){prepareThread(id);await loadThread();$('supportTicketMode')?.focus()}
 $('openSupport').onclick=()=>{message($('supportCreateError'),'');openList()}
 $('backSupport').onclick=()=>show('settingsView')
 $('backSupportTicket').onclick=openList
 $('retrySupportList').onclick=()=>loadList()
 $('retrySupportThread').onclick=()=>loadThread()
 $('refreshSupportTicket').onclick=()=>loadThread()
 $('supportTicketToggle').onclick=async()=>{
   const status=activeStatus==='closed'?'open':'closed'
   const id=active
   const ok=await perform(async signal=>{
     await request(base+'/'+id,'PATCH',{status},{signal})
     await fetchThread(signal)
     message($('supportThreadNotice'),status==='closed'?'درخواست بسته شد.':'درخواست دوباره باز شد.')
   },null,null,{control:$('supportTicketToggle'),label:'در حال تغییر وضعیت…'})
   if(ok)$('supportTicketToggle').focus()
 }
 $('supportMore').onclick=()=>loadList(true)
 $('supportOlderMessages').onclick=()=>loadThread(true)
 $('newSupportTicket').onclick=()=>{createForm.hidden=false;$('supportSubject').focus()}
 $('cancelSupportCreate').onclick=()=>{
   createDraft=null;createForm.reset();message($('supportCreateError'),'');createForm.hidden=true;$('newSupportTicket').focus()
 }
 createForm.onsubmit=async event=>{
   event.preventDefault()
   const fields={subject:createForm.elements.subject.value.trim(),category:createForm.elements.category.value,message:createForm.elements.message.value.trim()}
   if(!validCreate('موضوع و شرح درخواست را وارد کنید.'))return
   const signature=JSON.stringify(fields)
   if(createDraft?.signature!==signature)createDraft={signature,id:crypto.randomUUID()}
   const payload={...fields,id:createDraft.id}
   message($('supportCreateError'),'')
   const ok=await perform(async signal=>{
     const {ticket}=await request(base,'POST',payload,{signal})
     const data=await request(base+'/'+ticket.id,'GET',undefined,{signal})
     createDraft=null;createForm.reset();createForm.hidden=true
     prepareThread(ticket.id);renderTicket(data);message($('supportThreadNotice'),'درخواست ذخیره شد.')
   },createForm,()=>createForm.requestSubmit(),{control:event.submitter,label:'در حال ثبت درخواست…'})
   if(ok)$('supportTicketMode')?.focus()
 }
 replyForm.onsubmit=event=>{
   event.preventDefault()
   const body=replyForm.elements.body.value.trim()
   if(!validReply('متن پیام را وارد کنید.'))return
   if(replyDraft?.body!==body)replyDraft={id:crypto.randomUUID(),body}
   const payload={...replyDraft};message($('supportReplyError'),'')
   perform(async signal=>{
     try{await request(base+'/'+active+'/messages','POST',payload,{signal})}
     catch(error){if(error.code==='ticket_closed'){await fetchThread(signal);error.message='این درخواست بسته است؛ برای ارسال پیام دوباره بازش کنید.'}throw error}
     await fetchThread(signal);replyDraft=null;replyForm.reset();message($('supportThreadNotice'),'پیام ثبت شد.')
   },replyForm,()=>replyForm.requestSubmit(),{control:event.submitter,label:'در حال ارسال پیام…'})
 }
}
