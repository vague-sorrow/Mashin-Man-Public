const { fail,check,fields,text,uuid } = require('./domain')
const categories = ['technical','account','suggestion','other']
const statuses = ['open','in_review','closed']
const ticketColumns='id,subject,category,status,createdAt,updatedAt'
const messageColumns='id,role,body,createdAt'
const hour=3600000,day=86400000

function createSupport({staffConfigured=false,now=Date.now}={}) {
  const staffUsage=new Map()
  function staffLimit(owner,time){
    for(const [id,row] of staffUsage)if(row.until<=time)staffUsage.delete(id)
    const row=staffUsage.get(owner)??{until:time+hour,count:0}
    if(row.count>=60)fail(429)
    row.count++
    staffUsage.set(owner,row)
  }
  return (db,owner,key,body,params,staff=false) => db.transaction(()=>{
    const path=key.match(/^(GET|POST|PATCH) \/api\/support\/(admin\/)?tickets(?:\/([^/]+)(\/messages)?)?$/)
    if(!path)fail(404)
    const [,method,admin,id,messagePath]=path
    if(Boolean(admin)!==staff)fail(404)
    const canManage=false
    const role=admin?'staff':'owner',scope=admin?'1=1':'ownerId=?',scopeArgs=admin?[]:[owner]
    const time=now()
    function ticketFor(ticketId){
      const ticket=db.one('SELECT '+ticketColumns+' FROM support_tickets WHERE id=? AND '+scope,ticketId,...scopeArgs)
      if(!ticket)fail(404)
      return ticket
    }
    function messageFor(messageId){
      return db.one('SELECT '+messageColumns+',ticketId,seq FROM support_messages WHERE id=?',messageId)
    }
    function outputMessage(row){
      return {id:row.id,role:row.role,body:row.body,createdAt:row.createdAt}
    }
    for(const name of params.keys())
      check(method==='GET'&&name==='cursor'&&params.getAll(name).length===1,name)
    const cursor=params.has('cursor')?uuid(params.get('cursor'),'cursor').toLowerCase():null
    if(method==='GET'&&!id){
      const previous=cursor?ticketFor(cursor):null
      const rows=db.all('SELECT '+ticketColumns+' FROM support_tickets WHERE '+scope+
        (previous?' AND (createdAt<? OR (createdAt=? AND id<?))':'')+
        ' ORDER BY createdAt DESC,id DESC LIMIT 31',...scopeArgs,...(previous?[previous.createdAt,previous.createdAt,previous.id]:[]))
      const items=rows.slice(0,30)
      return [200,{items,canManage,staffConfigured,nextCursor:rows.length>30?items.at(-1).id:null}]
    }
    if(method==='POST'&&!id&&!admin){
      fields(body,'id subject category message')
      const ticketId=uuid(body.id).toLowerCase(),subject=text(body.subject,'subject',true),
        category=body.category,content=text(body.message,'message',true,4000)
      check(categories.includes(category),'category')
      const existing=db.one('SELECT id,ownerId FROM support_tickets WHERE id=?',ticketId)
      if(existing){
        if(existing.ownerId!==owner)fail(404)
        const old=ticketFor(ticketId),first=messageFor(ticketId)
        if(old.subject!==subject||old.category!==category||first?.ticketId!==ticketId||first.body!==content)fail(409)
        return [200,{ticket:old}]
      }
      if(messageFor(ticketId))fail(409)
      if(db.one('SELECT count(*) n FROM support_tickets WHERE ownerId=? AND createdAt>?',owner,time-day).n>=5)fail(429)
      db.run("INSERT INTO support_tickets(id,ownerId,subject,category,status,createdAt,updatedAt) VALUES(?,?,?,?,'open',?,?)",ticketId,owner,subject,category,time,time)
      db.run("INSERT INTO support_messages(id,ticketId,role,body,createdAt) VALUES(?,?,'owner',?,?)",ticketId,ticketId,content,time)
      return [201,{ticket:ticketFor(ticketId)}]
    }
    if(!id)fail(404)
    const ticketId=uuid(id).toLowerCase()
    const ticket=ticketFor(ticketId)
    if(method==='GET'&&!messagePath){
      const previous=cursor?messageFor(cursor):null
      if(cursor&&previous?.ticketId!==ticketId)fail(404)
      const rows=db.all('SELECT '+messageColumns+' FROM support_messages WHERE ticketId=?'+
        (previous?' AND seq<?':'')+' ORDER BY seq DESC LIMIT 51',ticketId,...(previous?[previous.seq]:[]))
      const messages=rows.slice(0,50).reverse()
      return [200,{ticket,messages,nextCursor:rows.length>50?messages[0].id:null}]
    }
    if(method==='POST'&&messagePath){
      fields(body,'id body')
      const messageId=uuid(body.id).toLowerCase(),content=text(body.body,'body',true,4000)
      const old=messageFor(messageId)
      if(old){
        if(old.ticketId!==ticketId||old.role!==role||old.body!==content)fail(409)
        return [200,{ticket,message:outputMessage(old)}]
      }
      if(ticket.status==='closed')fail(409,undefined,'ticket_closed')
      if(db.one('SELECT count(*) n FROM support_messages WHERE ticketId=?',ticketId).n>=500)fail(429)
      if(admin)staffLimit(owner,time)
      else if(db.one(`SELECT count(*) n FROM support_messages m JOIN support_tickets t ON t.id=m.ticketId
        WHERE t.ownerId=? AND m.role='owner' AND m.createdAt>?`,owner,time-hour).n>=20)fail(429)
      db.run('INSERT INTO support_messages(id,ticketId,role,body,createdAt) VALUES(?,?,?,?,?)',messageId,ticketId,role,content,time)
      db.run('UPDATE support_tickets SET updatedAt=? WHERE id=?',time,ticketId)
      return [201,{ticket:ticketFor(ticketId),message:outputMessage(messageFor(messageId))}]
    }
    if(method==='PATCH'&&!messagePath){
      fields(body,'status')
      check((admin?statuses:['open','closed']).includes(body.status),'status')
      if(!admin&&body.status==='open'&&ticket.status==='in_review')fail(409)
      if(body.status!==ticket.status)
        db.run('UPDATE support_tickets SET status=?,updatedAt=? WHERE id=?',body.status,time,ticketId)
      return [200,{ticket:ticketFor(ticketId)}]
    }
    fail(404)
  })
}
module.exports={createSupport}
