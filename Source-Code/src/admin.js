const {randomBytes,createHash,timingSafeEqual,scrypt}=require('node:crypto')
const derive=require('node:util').promisify(scrypt)
const {fail,fields}=require('./domain')
const hash=s=>createHash('sha256').update(s).digest('hex')
const lifetime=8*60*60*1000
function createAdmin({credential=process.env.SUPPORT_ADMIN_CREDENTIAL,now=Date.now}={}){
  const match=typeof credential==='string'&&credential.match(/^([a-zA-Z0-9_-]{3,40}):([a-f0-9]{32}):([a-f0-9]{128})$/)
  const configured=!!match
  const sessions=new Map(),attempts=new Map()
  const username=match?.[1],salt=configured?Buffer.from(match[2],'hex'):null
  const secret=configured?Buffer.from(match[3],'hex'):null
  function session(req){
    const key=hash(req.headers.cookie?.match(/(?:^|;\s*)support_sid=([a-f0-9]{64})(?:;|$)/)?.[1]??'')
    if(!configured||!sessions.has(key)||sessions.get(key)<=now()){sessions.delete(key);fail(401)}
    return key
  }
  async function login(req,b,ip){
    if(!configured)fail(503)
    fields(b,'username password')
    const time=now()
    for(const [key,value] of attempts)if(value.until<=time)attempts.delete(key)
    for(const key of ['global','ip:'+ip]){
      const value=attempts.get(key)??{until:time+60000,count:0}
      if(value.count>=(key==='global'?30:5))fail(429)
      value.count++;attempts.set(key,value)
    }
    if(typeof b.password!=='string'||b.password.length>128||!b.password.length||typeof b.username!=='string'||b.username.length>40)fail(401)
    const candidate=await derive(b.password,salt,64)
    if(!timingSafeEqual(candidate,secret)||b.username!==username)fail(401)
    const old=req.headers.cookie?.match(/(?:^|;\s*)support_sid=([a-f0-9]{64})(?:;|$)/)?.[1]
    if(old)sessions.delete(hash(old))
    for(const [key,expiry] of sessions)if(expiry<=time)sessions.delete(key)
    // Bound retained sessions; no persisted/admin identity in customer storage.
    if(sessions.size>=50)sessions.delete(sessions.keys().next().value)
    const token=randomBytes(32).toString('hex')
    sessions.set(hash(token),time+lifetime)
    return [200,{username},token,undefined,'support_sid']
  }
  return {configured,async route(req,db,key,b,ip,params,support){
    if(key==='POST /api/admin/login')return login(req,b,ip)
    const token=session(req)
    if(key==='GET /api/admin/session')return [200,{username}]
    if(key==='POST /api/admin/logout'){fields(b,'');sessions.delete(token);return [204,null,'',undefined,'support_sid']}
    if(key==='GET /api/admin/stats'){
      const counts={open:0,in_review:0,closed:0}
      for(const row of db.all('SELECT status,count(*) AS count FROM support_tickets GROUP BY status'))counts[row.status]=row.count
      return [200,{counts}]
    }
    if(/^(GET|POST|PATCH) \/api\/admin\/tickets(?:\/|$)/.test(key))
      return support(db,'support-admin',key.replace('/api/admin/','/api/support/admin/'),b,params,true)
    fail(404)
  }}
}
module.exports={createAdmin}
