// Local in-app reminder flow, controlled server clock, no SMS or real user data.
const {chromium}=require('playwright')
const {createServer}=require('../../server')
const {randomUUID}=require('node:crypto')
const assert=require('node:assert/strict')
const fa=n=>n.toLocaleString('fa-IR')
async function run(){
  let clock=Date.UTC(2026,0,1),sms=0
  const server=createServer(':memory:',undefined,undefined,{send:()=>{sms++}},undefined,{now:()=>clock})
  const browser=await chromium.launch({channel:'chrome'})
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
    const url='http://127.0.0.1:'+server.address().port+'/'
    const page=await browser.newPage({viewport:{width:390,height:844},colorScheme:'dark'})
    page.setDefaultTimeout(5000)
    const origin=url.slice(0,-1), ownerHeaders={origin}
    const registered=await page.request.post(url+'api/auth/register',{headers:ownerHeaders,data:{mobile:'09120000103',password:'local-reminder-test'}})
    assert.equal(registered.status(),201)
    const owner=(await registered.json()).account.id
    ownerHeaders['x-expected-owner']=owner
    await page.request.post(url+'api/onboarding',{headers:ownerHeaders,data:{}})
    const a=randomUUID(),b=randomUUID()
    for(const [id,model,currentKm] of [[a,'سمند',10000],[b,'دنا',null]]){
      assert.equal((await page.request.post(url+'api/vehicles',{headers:ownerHeaders,data:{id,model,currentKm}})).status(),201)
    }
    await page.goto(url)
    await page.locator('#dashboardContent').waitFor()
    const count=async n=>page.waitForFunction(n=>!document.querySelector('#notificationsCount').hidden&&document.querySelector('#notificationsCount').textContent===n,fa(n))
    const rows=page.locator('#notificationList [data-notification-kind=mileage]')
    async function open(){
      await page.click('#openNotifications')
      await page.waitForSelector('#notificationsView')
      await page.waitForSelector('#notificationsLoading',{state:'hidden'})
    }
    await count(1);await open()
    assert.equal(await rows.count(),1)
    assert.equal(await rows.first().getAttribute('data-notification-vehicle'),b)
    assert.match(await rows.first().textContent(),/کارکرد/)
    await rows.first().click()
    await page.waitForSelector('#mileageForm')
    assert.equal((await page.locator('#vehicleModel').textContent()).trim(),'دنا')
    assert.equal(await page.locator('#currentKm').evaluate(n=>document.activeElement===n),true)
    await page.fill('#currentKm','5000')
    await page.click('#updateKm')
    await count(0)
    assert.match(await page.locator('#vehicleMileageChecked').textContent(),/آخرین تأیید/)
    clock+=7*86400000
    async function preference(value,n){
      await page.click('[data-view=settingsView]')
      const prefs=page.locator('#notificationPreferencesForm')
      await prefs.waitFor()
      await prefs.locator('input[name=mileageIntervalDays][value="'+value+'"]').check()
      await prefs.locator('[type=submit]').click()
      await page.click('[data-view=homeView]')
      await count(n)
    }
    await preference(7,2)
    await open()
    assert.equal(await rows.count(),2)
    await rows.filter({hasText:'سمند'}).click()
    await page.waitForSelector('#mileageForm')
    assert.equal((await page.locator('#vehicleModel').textContent()).trim(),'سمند')
    assert.match(await page.locator('#currentKm').inputValue(),/۱۰.?۰۰۰/)
    await page.click('#updateKm')
    await count(1)
    await preference(0,0)
    await page.reload()
    await page.locator('#dashboardContent').waitFor()
    await count(0)
    await page.click('[data-view=settingsView]')
    assert.equal(await page.locator('input[name=mileageIntervalDays][value="0"]').isChecked(),true)
    for(const width of [320,390,1040]){
      await page.setViewportSize({width,height:844})
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
    }
    assert.equal(sms,0)
    console.log('Mileage reminders: no value, per-car click/focus, confirmation, seven-day threshold, off, persistence and responsive controls passed')
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve))}
}
run().catch(error=>{console.error(error);process.exitCode=1})
