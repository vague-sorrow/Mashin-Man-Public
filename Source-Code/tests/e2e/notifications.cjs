// In-app notifications aggregate actual due parts across an owner's garage.
const {chromium}=require('playwright')
const {createServer}=require('../../server')
const assert=require('node:assert/strict')
const {randomUUID}=require('node:crypto')
const fa=n=>n.toLocaleString('fa-IR')
async function run(){
  const browser=await chromium.launch({channel:'chrome'})
  let smsSent=0
  const server=createServer(':memory:',undefined,undefined,{send:async()=>{smsSent++}})
  try {
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
    const url='http://127.0.0.1:'+server.address().port+'/'
    const context=await browser.newContext({viewport:{width:390,height:844}})
    const page=await context.newPage()
    page.setDefaultTimeout(7000)
    const errors=[]
    page.on('pageerror',e=>errors.push(e.message))
    const phone='09120000062',otherPhone='09120000063',password='local-notifications-test'
    const origin=url.slice(0,-1)
    async function register(mobile){
      const r=await page.request.post(url+'api/auth/register',{headers:{origin},data:{mobile,password}})
      assert.equal(r.status(),201)
      return r.json()
    }
    async function addCar(model,currentKm) {
      const id=randomUUID()
      const r=await page.request.post(url+'api/vehicles',{headers:{origin},data:{id,model,currentKm}})
      assert.equal(r.status(),201)
      return id
    }
    async function service(vehicleId,currentKm,parts){
      const r=await page.request.post(url+'api/services',{headers:{origin,'x-vehicle-id':vehicleId},data:{
        id:randomUUID(),operationId:randomUUID(),date:'2024-03-20',expectedVersion:null,
        expectedCurrentKm:currentKm,pendingCurrentKm:null,serviceKm:9000,specialistId:null,newSpecialist:null,
        serviceLocation:null,parts:parts.map(([type,intervalKm,noDueDate=false])=>({
          id:randomUUID(),type,intervalKm,noDueDate,preserveInterval:false,
        })),
      }})
      assert.equal(r.status(),201,await r.text())
    }
    const bell=page.locator('#openNotifications')
    const count=page.locator('#notificationsCount')
    const list=page.locator('#notificationList [data-notification-vehicle][data-notification-part]')
    const waitCount=async n=>{
      await page.waitForFunction(n=>{
        const el=document.querySelector('#notificationsCount')
        return el&&!el.hidden&&el.textContent.trim()===n
      },fa(n))
    }
    const open=async()=>{
      await bell.click()
      await page.locator('#notificationsView').waitFor()
      await page.locator('#notificationsLoading').waitFor({state:'hidden'})
      assert.equal(await page.locator('#notificationsError').isVisible(),false)
    }
    const home=async()=>{
      await page.click('#closeNotifications')
      await page.locator('#homeView').waitFor()
    }
    await register(phone)
    await page.goto(url)
    await page.locator('#garageEmpty').waitFor()
    await waitCount(0)
    await open()
    await page.locator('#notificationsEmpty').waitFor()
    assert.equal(await list.count(),0)
    await home()
    const a=await addCar('سمند',10000)
    const b=await addCar('دنا',10500)
    // A: overdue oil, due filter, near cabin, remaining air. B: near air, no_due cabin, more overdue pad.
    await service(a,10000,[['engine_oil',500],['oil_filter',1000],['air_filter',10000],['cabin_filter',1100]])
    await service(b,10500,[['air_filter',1800],['cabin_filter',null,true],['front_brake_pad',700]])
    await page.reload()
    await bell.waitFor()
    await waitCount(5)
    await open()
    await list.first().waitFor()
    assert.equal(await list.count(),5)
    const items=await list.evaluateAll(rows=>rows.map(row=>({
      vehicleId:row.dataset.notificationVehicle,partKey:row.dataset.notificationPart,
      text:row.textContent, status:row.dataset.status??row.querySelector('[data-status]')?.dataset.status,
    })))
    assert.deepEqual(items.map(i=>i.status),['overdue','overdue','due','near','near'])
    assert.deepEqual(items.map(i=>i.vehicleId),[b,a,a,a,b])
    assert.deepEqual(new Set(items.map(i=>i.vehicleId)),new Set([a,b]))
    assert.ok(items.every(i=>i.text.includes(i.vehicleId===a?'سمند':'دنا')))
    assert.ok(items.some(i=>i.text.includes('روغن موتور')))
    assert.ok(items.some(i=>i.text.includes('فیلتر هوا')))
    assert.ok(items.every(i=>!/خوانده نشده|خوانده‌نشده/.test(i.text)))
    for(const width of [320,390]){
      await page.setViewportSize({width,height:844})
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
    }
    // Opening an alert of the other car must switch to that car and open its real part details.
    await list.filter({hasText:'دنا'}).filter({hasText:'فیلتر هوا'}).click()
    await page.locator('#partDetailView').waitFor()
    assert.match(await page.locator('#partDetailContent').textContent(),/فیلتر هوا/)
    assert.equal(await page.locator('#partDetailContent [data-status]').getAttribute('data-status'),'near')
    await page.click('#partDetailView [data-action=back]')
    await page.locator('#notificationsView').waitFor()
    await home()
    await page.waitForSelector('#vehicleModel:text-is("دنا")')
    await waitCount(5)
    // Turn off the three kinds independently and verify persisted filtering across reload.
    const prefs=page.locator('#notificationPreferencesForm')
    async function setPreference(name,value){
      await page.click('[data-view=settingsView]')
      await prefs.waitFor()
      assert.equal(await prefs.getByRole('switch').count(),3)
      assert.equal(await prefs.locator('[name='+name+']').evaluate(el=>getComputedStyle(el).appearance),'none')
      await prefs.locator('[name='+name+']').setChecked(value)
      await prefs.locator('[type=submit]').click()
      await page.click('[data-view=homeView]')
    }
    await setPreference('near',false)
    await waitCount(3)
    await setPreference('due',false)
    await waitCount(2)
    await setPreference('overdue',false)
    await waitCount(0)
    await page.reload()
    await bell.waitFor()
    await waitCount(0)
    await open()
    await page.locator('#notificationsEmpty').waitFor()
    assert.equal(await list.count(),0)
    await home()
    await page.click('[data-view=settingsView]')
    for(const name of ['near','due','overdue']) assert.equal(await prefs.locator('[name='+name+']').isChecked(),false)
    await setPreference('near',true)
    await waitCount(2)
    await open()
    assert.equal(await list.count(),2)
    assert.equal(await list.first().getAttribute('data-notification-vehicle'),a)
    assert.equal(await list.last().getAttribute('data-notification-vehicle'),b)
    await home()
    // B's 300-km-near air filter becomes due via real mileage form, no reload.
    // Due is currently disabled, so owner-wide count drops immediately.
    await page.click('[data-action=editMileage]')
    await page.fill('#currentKm','10800')
    await page.click('#updateKm')
    await page.waitForSelector('#vehicleMileage:has-text("۱۰٬۸۰۰")')
    await waitCount(1)
    await setPreference('due',true)
    await waitCount(3)
    await open()
    const bDue=list.filter({hasText:'دنا'})
    assert.equal(await bDue.count(),1)
    assert.equal(await bDue.locator('[data-status]').getAttribute('data-status'),'due')
    await home()
    // Capture a real owner A notification response, delay delivery to the page.
    // The dashboard and logout/login must work even while this read is unresolved.
    let release, markCaptured, markDone, timer
    const gate=new Promise(resolve=>{release=resolve})
    const captured=new Promise(resolve=>{markCaptured=resolve})
    const done=new Promise(resolve=>{markDone=resolve})
    await page.route('**/api/notifications',async route=>{
      try{
        const response=await route.fetch()
        assert.equal((await response.json()).items.length,3)
        markCaptured()
        await gate
        // Aborted on logout is valid and preferable; generation guards also reject stale data.
        await route.fulfill({response}).catch(()=>{})
      } finally {markDone()}
    },{times:1})
    await page.reload()
    try{
      await Promise.race([captured,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Notification hold did not capture response')),7000)})])
      await page.locator('#dashboardContent').waitFor()
      await page.locator('#vehicleContent').waitFor()
      await page.click('[data-view=settingsView]')
      await page.click('[data-action=signOut]')
      await page.locator('#landingIntro').waitFor()
      assert.equal(await bell.isVisible(),false)
      // Create other account through real API; enter via UI rather than reloading old document.
      await register(otherPhone)
      await page.click('[data-action=landingLogin]')
      await page.fill('#loginPhone',otherPhone)
      await page.fill('#loginPassword',password)
      await page.click('#loginForm [type=submit]')
      await page.locator('#garageEmpty').waitFor()
      await waitCount(0)
    } finally {
      clearTimeout(timer)
      release()
      await done
    }
    await waitCount(0)
    await open()
    await page.locator('#notificationsEmpty').waitFor()
    assert.equal(await list.count(),0)
    assert.equal(smsSent,0)
    assert.deepEqual(errors,[])
    console.log('Notifications: owner-wide real counts/order, models/details, preferences + reload, live mileage refresh, delayed response, no-car & account isolation, logout, no SMS, responsive passed')
  } finally {await browser.close();await new Promise(resolve=>server.close(resolve))}
}
run().catch(error=>{console.error(error);process.exitCode=1})
