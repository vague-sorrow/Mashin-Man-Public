// Browser test: device-local theme, no real users or provider calls.
const assert=require('node:assert/strict')
const {chromium}=require('playwright')
const {createServer}=require('../../server')
const {join}=require('node:path')
const {tmpdir}=require('node:os')
const rgba=s=>s.match(/[\d.]+/g).map(Number)
function luminance(rgb){
  const v=rgb.slice(0,3).map(c=>c/255).map(c=>c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4)
  return v[0]*.2126+v[1]*.7152+v[2]*.0722
}
async function contrast(locator,min=4.5){
  const {fg,bg}=await locator.evaluate(node=>{
    const fg=getComputedStyle(node).color
    let cur=node,bg
    while(cur){
      bg=getComputedStyle(cur).backgroundColor
      if(bg!=='rgba(0, 0, 0, 0)'&&bg!=='transparent')break
      cur=cur.parentElement
    }
    return {fg,bg}
  })
  const x=luminance(rgba(fg)), y=luminance(rgba(bg))
  assert.ok((Math.max(x,y)+.05)/(Math.min(x,y)+.05)>=min,JSON.stringify({fg,bg}))
}
async function theme(page,name,preference=name){
  await page.waitForFunction(({name,preference})=>document.documentElement.dataset.theme===name &&
    document.documentElement.dataset.themePreference===preference,{name,preference})
  assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).colorScheme),name)
}
async function run(){
  const browser=await chromium.launch({channel:'chrome'})
  const server=createServer(':memory:')
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
    const url='http://127.0.0.1:'+server.address().port+'/'
    const context=await browser.newContext({viewport:{width:390,height:844},colorScheme:'dark',reducedMotion:'reduce'})
    const page=await context.newPage()
    page.setDefaultTimeout(5000)
    await page.goto(url)
    await page.waitForSelector('#landingIntro')
    await theme(page,'dark','system')
    assert.match(await page.locator('meta[name=theme-color]').getAttribute('content'),/^#0[0-9a-f]{5}$/i)
    await contrast(page.locator('.landing-benefit .landing-checks li').first())
    await contrast(page.locator('.landing-features article p').first())
    await page.screenshot({path:join(tmpdir(),'mashin-theme-landing.png'),fullPage:true})
    await page.click('[data-action=landingLogin]')
    await page.waitForSelector('#loginForm')
    await contrast(page.locator('#loginPhone'))
    await contrast(page.locator('#loginForm button[type=submit]'))
    const register=await page.request.post(url+'api/auth/register',{headers:{origin:url.slice(0,-1)},data:{mobile:'09120000885',password:'theme test password',model:'test-car',currentKm:60000}})
    assert.equal(register.status(),201)
    const profile=await register.json()
    await page.request.post(url+'api/onboarding',{headers:{origin:url.slice(0,-1),'x-expected-owner':profile.account.id},data:{}})
    await page.reload()
    await page.waitForSelector('#dashboardContent')
    await theme(page,'dark','system')
    await contrast(page.locator('.month-stats strong').first())
    await page.screenshot({path:join(tmpdir(),'mashin-theme-dashboard.png'),fullPage:true})
    await page.click('[data-view=settingsView]')
    const group=page.locator('#appearanceSettings')
    await group.waitFor()
    assert.ok(await page.evaluate(()=>Boolean(document.querySelector('#accountForm').compareDocumentPosition(document.querySelector('#appearanceSettings')) & Node.DOCUMENT_POSITION_FOLLOWING)))
    assert.ok(await page.evaluate(()=>Boolean(document.querySelector('#settingsGarageTitle').compareDocumentPosition(document.querySelector('#appearanceSettings')) & Node.DOCUMENT_POSITION_FOLLOWING)))
    assert.equal(await group.getByRole('radio',{checked:true}).getAttribute('value'),'system')
    await contrast(group.locator('label').first())
    assert.equal(await page.locator('#vehicleSettings').count(),0)
    await page.locator('summary').filter({hasText:'حریم خصوصی'}).click()
    await page.locator('.privacy-list').waitFor()
    assert.equal(await page.locator('.privacy-list li').count(),5)
    await contrast(page.locator('.privacy-list strong').first())
    assert.match(await page.locator('.privacy-list').textContent(),/نسخه‌های پشتیبان/)
    await page.locator('summary').filter({hasText:'حریم خصوصی'}).click()
    await page.screenshot({path:join(tmpdir(),'mashin-theme-settings.png'),fullPage:true})
    await group.locator('input[value=light]').check()
    await theme(page,'light')
    await page.reload()
    await page.waitForSelector('#dashboardContent')
    await theme(page,'light')
    await page.click('[data-view=settingsView]')
    assert.equal(await group.getByRole('radio',{checked:true}).getAttribute('value'),'light')
    await group.locator('input[value=dark]').focus()
    await page.keyboard.press('Space')
    await theme(page,'dark')
    await page.emulateMedia({colorScheme:'light'})
    await theme(page,'dark')
    await group.locator('input[value=system]').check()
    await theme(page,'light','system')
    await page.emulateMedia({colorScheme:'dark'})
    await theme(page,'dark','system')
    // Settings remain per device, not per account, and need no API request.
    const other=await page.context().newPage()
    other.setDefaultTimeout(5000)
    await other.goto(url)
    await other.waitForSelector('#dashboardContent')
    await group.locator('input[value=dark]').check()
    await theme(other,'dark')
    await other.close()
    for(const width of [320,390,1040]){
      await page.setViewportSize({width,height:844})
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
    }
    // All status badges remain legible at ordinary text size.
    await page.evaluate(()=>{
      const row=document.createElement('div');row.id='themeFixtureBadges'
      for(const status of ['near','due','overdue','remaining','unknown_mileage']){
        const b=document.createElement('span');b.className='badge';b.dataset.status=status;b.textContent=status;row.append(b)
      }
      document.querySelector('#settingsView').append(row)
    })
    for(const badge of await page.locator('#themeFixtureBadges .badge').all()) await contrast(badge)
    await page.click('[data-view=homeView]')
    await page.click('#openServiceForm')
    await page.fill('#serviceKm','58000')
    await contrast(page.locator('#serviceKm'))
    await page.click('#partsList .choice-trigger')
    await contrast(page.locator('#choiceItems button').first())
    await page.locator('#choiceItems button').filter({hasText:'روغن موتور'}).click()
    await page.fill('[data-field=intervalKm]','10000')
    await contrast(page.locator('[data-part-due]'))
    await page.screenshot({path:join(tmpdir(),'mashin-theme-service.png'),fullPage:true})
    await page.click('#saveService')
    await page.waitForSelector('#homeView')
    // A browser denying localStorage still follows the system and can use the app.
    const blocked=await browser.newPage({colorScheme:'dark'})
    blocked.addInitScript(()=>{
      const deny=()=>{throw new DOMException('blocked','SecurityError')}
      Storage.prototype.getItem=deny;Storage.prototype.setItem=deny
    })
    await blocked.goto(url)
    await blocked.waitForSelector('#landingIntro')
    await theme(blocked,'dark','system')
    await blocked.click('[data-action=landingLogin]')
    await blocked.waitForSelector('#loginForm')
    console.log('Theme: system follows OS, explicit persistence, keyboard, cross-tab, denied storage, RTL widths, contrast, real landing/settings/records flow passed')
  }finally{ await browser.close();await new Promise(resolve=>server.close(resolve)) }
}
run().catch(error=>{console.error(error);process.exitCode=1})
