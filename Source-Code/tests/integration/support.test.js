const test=require('node:test')
const assert=require('node:assert/strict')
const {randomUUID:uuid}=require('node:crypto')
const {mkdtempSync,rmSync}=require('node:fs')
const {tmpdir}=require('node:os')
const {join}=require('node:path')
const http=require('node:http')
const {DatabaseSync}=require('node:sqlite')
const {createServer}=require('../../server')
const customer={mobile:'09120000111',password:'support test'}
const foreign={...customer,mobile:'09120000112'}
const staff={...customer,mobile:'09120000113'}
const credentials={username:'demo-support-admin',password:'support fixture - not production'}
const salt='18'.repeat(16)
const credential=credentials.username+':'+salt+':'+require('node:crypto').scryptSync(credentials.password,Buffer.from(salt,'hex'),64).toString('hex')
const day=24*60*60*1000
const ticket=(subject='نمونه')=>({id:uuid(),subject,category:'technical',message:'توضیح مشکل'})

async function setup(t, initialAllowlist=''){
  const dir=mkdtempSync(join(tmpdir(),'mashin-support-')),file=join(dir,'test.sqlite')
  let server,origin,now=Date.UTC(2026,0,1),allowlist=initialAllowlist,deliveries=0
  async function close(){if(server){await new Promise(resolve=>server.close(resolve));server=null}}
  async function start(next=allowlist){
    allowlist=next
    server=createServer(file,undefined,undefined,{send:()=>{deliveries++}},undefined,{now:()=>now,supportAdminCredential:allowlist})
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
    origin='http://127.0.0.1:'+server.address().port
  }
  t.after(async()=>{await close();rmSync(dir,{recursive:true,force:true})})
  function client(){
    let cookie=''
    return async function api(path,method='GET',body,status=200,extra={}){
      const data=body===undefined?undefined:JSON.stringify(body)
      const headers={origin,cookie,'content-type':'application/json',...extra}
      if(data!==undefined)headers['content-length']=Buffer.byteLength(data)
      const res=await new Promise((resolve,reject)=>http.request(origin+'/api/'+path,{method,headers},resolve).on('error',reject).end(data))
      const bytes=await require('node:stream/consumers').text(res)
      const result=bytes?JSON.parse(bytes):null
      assert.equal(res.statusCode,status,JSON.stringify({path,result}))
      assert.equal(res.headers['cache-control'],'no-store')
      if(res.headers['set-cookie'])cookie=res.headers['set-cookie'][0].split(';')[0]
      return result
    }
  }
  await start()
  return {file,start,close,client,tick:n=>{now+=n},deliveries:()=>deliveries}
}
const path='support/tickets'
const adminPath='admin/tickets'
const register=(api,details)=>api('auth/register','POST',details,201)
const detail=(api,id,admin=false)=>api((admin?adminPath:path)+'/'+id)
const reply=(api,id,data,admin=false,status=201)=>api((admin?adminPath:path)+'/'+id+'/messages','POST',data,status)
const status=(api,id,value,code=200)=>api(adminPath+'/'+id,'PATCH',{status:value},code)

test('support persists owner tickets and private conversation, staff login is independent from all customer identities',async t=>{
  const {file,start,close,client,tick,deliveries}=await setup(t,credential)
  const a=client(),b=client(),operator=client(),guest=client(),staffClient=client()
  await guest(path,'GET',undefined,401)
  await guest(path,'POST',ticket(),401)
  const owner=(await register(a,customer)).account.id
  const other=(await register(b,foreign)).account.id
  const staffOwner=(await register(operator,staff)).account.id
  assert.deepEqual(await a(path),{items:[],canManage:false,staffConfigured:true,nextCursor:null})
  assert.equal((await operator(path)).canManage,false)
  await operator(adminPath,'GET',undefined,401)
  const draft=ticket('خطای <img src=x> ثبت سرویس')
  for(const data of [{...draft,ownerId:other},{...draft,status:'closed'},{...draft,category:'invalid'},{...draft,subject:'x'.repeat(121)},{...draft,message:'x'.repeat(4001)}])
    await a(path,'POST',data,422)
  const created=(await a(path,'POST',draft,201)).ticket
  assert.equal(created.id,draft.id)
  assert.equal(created.status,'open')
  assert.deepEqual((await a(path,'POST',draft,200)).ticket,created)
  await a(path,'POST',{...draft,subject:'تغییر'},409)
  await a(path,'POST',ticket(),401,{'x-expected-owner':other})
  assert.equal((await b(path)).items.length,0)
  await b(path+'/'+draft.id,'GET',undefined,404)
  await b(path+'/'+draft.id+'/messages','POST',{id:uuid(),body:'foreign'},404)
  await a(adminPath,'GET',undefined,401)
  await a(adminPath+'/'+draft.id,'PATCH',{status:'closed'},401)
  await b(path+'/'+draft.id,'PATCH',{status:'closed'},404)
  await a(path+'/'+draft.id,'PATCH',{status:'in_review'},422)
  const ownerClosed=await a(path+'/'+draft.id,'PATCH',{status:'closed'})
  assert.equal(ownerClosed.ticket.status,'closed')
  assert.deepEqual((await a(path+'/'+draft.id,'PATCH',{status:'closed'})).ticket,ownerClosed.ticket)
  await reply(a,draft.id,{id:uuid(),body:'should fail'},false,409)
  await a(path+'/'+draft.id,'PATCH',{status:'open'})
  const follow={id:uuid(),body:'پیگیری مالک'}
  assert.equal((await reply(a,draft.id,follow)).message.role,'owner')
  await reply(a,draft.id,follow,false,200)
  await close()
  let db=new DatabaseSync(file)
  db.prepare('UPDATE accounts SET mobileVerifiedAt=? WHERE id=?').run(new Date().toISOString(),staffOwner)
  db.close()
  await start()
  assert.equal((await operator(path)).canManage,false)
  await operator('support/admin/tickets','GET',undefined,404)
  await operator(adminPath,'GET',undefined,401)
  await staffClient('admin/login','POST',{...credentials,password:'wrong'},401)
  await staffClient('admin/login','POST',credentials,200)
  await staffClient('me','GET',undefined,401)
  assert.equal((await staffClient(adminPath)).items[0].id,draft.id)
  assert.deepEqual((await staffClient('admin/stats')).counts,{open:1,in_review:0,closed:0})
  assert.equal((await operator(path)).items.length,0)
  tick(1000)
  const reviewed=await status(staffClient,draft.id,'in_review')
  assert.equal(reviewed.ticket.status,'in_review')
  await a(path+'/'+draft.id,'PATCH',{status:'open'},409)
  const staffReply={id:uuid(),body:'مشکل را بررسی می‌کنیم.'}
  const staffMessage=(await reply(staffClient,draft.id,staffReply,true)).message
  assert.equal(staffMessage.role,'staff')
  assert.deepEqual(Object.keys(staffMessage).sort(),['body','createdAt','id','role'])
  await reply(staffClient,draft.id,staffReply,true,200)
  await status(staffClient,draft.id,'invalid',422)
  tick(1000)
  await status(staffClient,draft.id,'closed')
  const thread=await detail(a,draft.id)
  assert.equal(thread.ticket.status,'closed')
  assert.deepEqual(thread.messages.map(m=>m.role),['owner','owner','staff'])
  assert.deepEqual(thread.messages.map(m=>m.body),[draft.message,follow.body,staffReply.body])
  for(const privateValue of [customer.mobile,staff.mobile,owner,staffOwner,'mobileVerifiedAt','passwordHash'])
    assert.ok(!JSON.stringify(thread).includes(privateValue))
  assert.ok(!JSON.stringify(await staffClient(adminPath)).includes(owner))
  tick(1000)
  await reply(a,draft.id,{id:uuid(),body:'هنوز مشکل باقی است'},false,409)
  await reply(staffClient,draft.id,{id:uuid(),body:'new response'},true,409)
  await reply(staffClient,draft.id,staffReply,true,200)
  assert.equal((await detail(a,draft.id)).ticket.status,'closed')
  await a(path+'/'+draft.id,'PATCH',{status:'open'})
  assert.equal((await reply(a,draft.id,{id:uuid(),body:'هنوز مشکل باقی است'})).ticket.status,'open')
  await a(path+'/'+draft.id,'PATCH',{status:'closed'})
  assert.deepEqual((await staffClient('admin/stats')).counts,{open:0,in_review:0,closed:1})
  await status(staffClient,draft.id,'open')
  await staffClient('admin/logout','POST',{},204)
  await staffClient(adminPath,'GET',undefined,401)
  await staffClient('admin/login','POST',credentials)
  tick(8*3600000+1)
  await staffClient(adminPath,'GET',undefined,401)
  await close();await start('invalid,'+staff.mobile)
  assert.equal((await operator(path)).canManage,false)
  assert.equal((await a(path)).staffConfigured,false)
  await operator(adminPath,'GET',undefined,401)
  await staffClient('admin/login','POST',credentials,503)
  await a('me','DELETE',{password:customer.password},204)
  await close()
  db=new DatabaseSync(file)
  try{
    assert.equal(db.prepare('SELECT count(*) AS n FROM support_tickets').get().n,0)
    assert.equal(db.prepare('SELECT count(*) AS n FROM support_messages').get().n,0)
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,7)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{db.close()}
  assert.equal(deliveries(),0)
})

test('support ticket paging, strict input limits, idempotency and durable creation/reply throttles',async t=>{
  const {start,close,client,tick}=await setup(t)
  const a=client(),b=client()
  await register(a,customer);await register(b,foreign)
  assert.equal((await a(path)).staffConfigured,false)
  assert.equal((await a(path)).canManage,false)
  await a(adminPath,'GET',undefined,401)
  const first=ticket('اول')
  await a(path,'POST',first,201)
  for(let i=0;i<4;i++)await a(path,'POST',ticket('نمونه '+i),201)
  await a(path,'POST',ticket('اضافی'),429)
  await a(path,'POST',first,200)
  await close();await start()
  await a(path,'POST',ticket('اضافی'),429)
  await a(path+'?cursor='+uuid(),'GET',undefined,404)
  await a(path+'?unknown=1','GET',undefined,422)
  for(let i=0;i<26;i++){
    if(i%5===0)tick(day+1)
    await a(path,'POST',ticket('روز '+i),201)
  }
  const page1=await a(path),page2=await a(path+'?cursor='+page1.nextCursor)
  assert.equal(page1.items.length,30)
  assert.equal(page2.items.length,1)
  assert.equal(page2.nextCursor,null)
  assert.equal(new Set([...page1.items,...page2.items].map(t=>t.id)).size,31)
  assert.ok([...page1.items,...page2.items].some(ticket=>ticket.id===first.id))
  await b(path+'?cursor='+page1.nextCursor,'GET',undefined,404)
  const message={id:uuid(),body:'پیام'}
  for(const invalid of [{...message,role:'staff'},{...message,body:' '},{...message,body:'x'.repeat(4001)}])
    await reply(a,first.id,invalid,false,422)
  tick(3600000+1)
  await reply(a,first.id,message)
  for(let i=0;i<19;i++)await reply(a,first.id,{id:uuid(),body:'پیام '+i})
  await reply(a,first.id,{id:uuid(),body:'زیاد'},false,429)
  await reply(a,first.id,message,false,200)
  await close();await start()
  await reply(a,first.id,{id:uuid(),body:'زیاد'},false,429)
  for(let day=0;day<2;day++){
    tick(3600000+1)
    for(let i=0;i<20;i++)await reply(a,first.id,{id:uuid(),body:'پیام بعدی '+i})
  }
  const detail1=await detail(a,first.id),detail2=await a(path+'/'+first.id+'?cursor='+detail1.nextCursor)
  assert.equal(detail1.messages.length,50)
  assert.equal(detail2.messages.length,11)
  assert.equal(detail2.nextCursor,null)
  assert.equal(detail2.messages[0].body,first.message)
  assert.equal(new Set([...detail1.messages,...detail2.messages].map(m=>m.id)).size,61)
})

test('admin rejects repeated invalid login attempts and foreign origin',async t=>{
  const {client,tick}=await setup(t,credential)
  const a=client()
  await a('admin/login','POST',credentials,400,{origin:'https://external.invalid'})
  for(let i=0;i<5;i++)await a('admin/login','POST',{...credentials,password:'wrong'},401)
  await a('admin/login','POST',credentials,429)
  tick(60001)
  await a('admin/login','POST',credentials)
  await a('admin/session')
})
