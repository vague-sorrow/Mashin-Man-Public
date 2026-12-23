// Delayed requests exercise customer controls through real HTTP and a local in-memory DB.
const {chromium}=require('playwright')
const {createServer}=require('../../server')
const assert=require('node:assert/strict')
async function run(){
  const browser=await chromium.launch({channel:'chrome'})
  const server=createServer(':memory:')
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
    const url='http://127.0.0.1:'+server.address().port+'/'
    const page=await browser.newPage({viewport:{width:390,height:844}})
    page.setDefaultTimeout(7000)
    const account=await page.request.post(url+'api/auth/register',{
      headers:{origin:url.slice(0,-1)},data:{mobile:'09120000067',password:'progress-test-password'}
    })
    assert.equal(account.status(),201)
    await page.goto(url)
    await page.waitForSelector('#garageEmpty')
    async function pending(path,method,selector,trigger,label,{fail=false}={}){
      const control=page.locator(selector)
      let release,arrived,timer,requests=0
      const gate=new Promise(resolve=>{release=resolve})
      const seen=new Promise(resolve=>{arrived=resolve})
      const pattern='**/api/'+path
      const handler=async route=>{
        if(route.request().method()!==method)return route.continue()
        requests++;arrived()
        await gate
        if(fail)return route.fulfill({status:500,contentType:'application/json',body:JSON.stringify({error:{code:'internal',message:'temporary test failure'}})})
        return route.continue()
      }
      await page.route(pattern,handler)
      try{
        await trigger()
        await Promise.race([seen,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("Expected delayed request did not arrive: "+path)),5000)})])
        assert.equal(await control.getAttribute('aria-busy'),'true',selector+' indicates progress')
        assert.equal(await control.isDisabled(),true,selector+' prevents duplicate submit')
        assert.match(await control.textContent(),new RegExp(label),selector+' readable waiting label')
        await control.evaluate(node=>node.click())
        assert.equal(requests,1)
      }finally{clearTimeout(timer);release()}
      await page.waitForFunction(s=>{
        const n=document.querySelector(s)
        return !n || n.getAttribute('aria-busy')!=='true'
      },selector)
      await page.unroute(pattern,handler)
      assert.equal(requests,1)
    }
    await page.click('#addVehicle')
    await page.fill('#garageForm [name=model]','خودروی تست')
    await page.fill('#garageForm [name=currentKm]','60000')
    await pending('vehicles','POST','#garageForm [type=submit]',()=>page.click('#garageForm [type=submit]'),'در حال ذخیره')
    await page.waitForSelector('#homeView')
    await page.click('[data-action=editMileage]')
    await page.fill('#currentKm','62000')
    await pending('vehicle/mileage','PATCH','#updateKm',()=>page.click('#updateKm'),'در حال به‌روزرسانی')
    await page.waitForSelector('#vehicleMileage:has-text("۶۲٬۰۰۰")')
    await page.click('[data-view=settingsView]')
    const accountDetails=page.locator('#accountForm').locator('..')
    if(!await page.locator('#accountForm [name=name]').isVisible())await accountDetails.locator('summary').click()
    await page.fill('#accountForm [name=name]','نمونه')
    await pending('me','PATCH','#accountForm [type=submit]',()=>page.click('#accountForm [type=submit]'),'در حال ذخیره',{fail:true})
    assert.equal(await page.locator('#accountForm [type=submit]').isDisabled(),false)
    assert.equal(await page.locator('#appNotice').isVisible(),true)
    await pending('me','PATCH','#accountForm [type=submit]',()=>page.click('#accountForm [type=submit]'),'در حال ذخیره')
    await page.waitForSelector('#notificationPreferencesForm')
    await page.locator('#notificationPreferencesForm [name=near]').uncheck()
    await pending('notifications/preferences','PATCH','#notificationPreferencesForm [type=submit]',
      ()=>page.click('#notificationPreferencesForm [type=submit]'),'در حال ذخیره')
    await page.click('[data-view=homeView]')
    await page.click('#openServiceForm')
    await page.fill('#serviceKm','62000')
    await page.locator('#partsList [data-field=type]').selectOption('engine_oil')
    await pending('services','POST','#saveService',()=>page.click('#saveService'),'در حال ذخیره')
    await page.waitForSelector('#homeView')
    await page.locator('#appNotice button').click()
    await page.waitForSelector('#serviceDetailView')
    const png=Buffer.from(await page.evaluate(()=>{
      const can=document.createElement('canvas');can.width=40;can.height=40
      can.getContext('2d').fillRect(0,0,40,40)
      return can.toDataURL('image/png').split(',')[1]
    }),'base64')
    const receipt='[data-action=retryReceipt]'
    await pending('services/*/receipt','PUT',receipt,async()=>{
      const chooser=page.waitForEvent('filechooser')
      await page.click(receipt)
      await (await chooser).setFiles({name:'synthetic.png',mimeType:'image/png',buffer:png})
    },'در حال ذخیره')
    await page.waitForSelector('#savedReceipt')
    await page.locator('#serviceDetailView [data-action=back]').click()
    await page.click('[data-view=specialistsView]')
    await page.click('#specialistsView [data-action=addSpecialist]')
    await page.fill('#specialistForm [name=name]','متخصص نمونه')
    await pending('specialists','POST','#specialistForm [type=submit]:not([value=cancel])',
      ()=>page.click('#specialistForm [type=submit]:not([value=cancel])'),'در حال ذخیره')
    await page.waitForSelector('#specialistDialog',{state:'hidden'})
    console.log('Delayed customer writes: garage, mileage, profile error/retry, reminders, service, receipt and specialist show progress, block duplicate requests and recover')
  }finally{
    await browser.close()
    await new Promise(resolve=>server.close(resolve))
  }
}
run().catch(error=>{console.error(error);process.exitCode=1})
