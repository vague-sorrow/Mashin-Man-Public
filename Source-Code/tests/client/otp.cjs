// Q14: real Chrome and HTTP, in-memory database and local delivery only.
const assert = require('node:assert/strict')
const { chromium } = require('playwright')
const { createServer } = require('../../server')
const {addVehicle}=require('./vehicle.cjs')

async function scenario(browser,enabled) {
  let delivered, now=Date.now()
  const provider = {now:()=>now,send:async (_mobile,code)=>{ delivered=code }}
  const server = createServer(':memory:',undefined,undefined,enabled ? provider : undefined)
  const context = await browser.newContext({viewport:{width:390,height:844}})
  try {
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
    const url = 'http://127.0.0.1:'+server.address().port+'/'
    const page = await context.newPage()
    page.setDefaultTimeout(5000)
    const errors = []
    page.on('pageerror',e=>errors.push(e.name))
    const mobile = '09120000011'
    const password = ' test123 '
    const changed = ' changed12 '
    const click = name=>page.click('[data-action='+name+']:visible')
    const reset = page.locator('#passwordRecoveryForm')
    const verify = page.locator('#mobileVerificationForm')
    const submit = form=>form.locator('[type=submit]').click()
    await page.clock.install()
    await page.goto(url)
    await click('landingSignup')
    await page.fill('#registerPhone',mobile)
    await page.fill('#registerPassword',password)
    assert.equal(await page.locator('#registerVehicle').count(),0)
    await submit(page.locator('#registrationForm'))
    await addVehicle(page,'سمند')
    await page.click('[data-view=settingsView]')
    await page.click('#settingsView details:first-of-type summary')
    const me = async()=> (await (await context.request.get(url+'api/me')).json()).account
    const owner = (await me()).id
    const [response] = await Promise.all([
      page.waitForResponse(r=>r.url().endsWith('/me/mobile/request')),submit(verify),
    ])
    assert.equal(response.request().headers()['x-expected-owner'],owner)
    assert.equal(response.status(),enabled?204:503)
    if (enabled) {
      await verify.locator('[name=code]').fill(delivered)
      assert.ok(await verify.locator('[data-resend]').isDisabled())
      await page.clock.fastForward(61000)
      assert.ok(await verify.locator('[data-resend]').isDisabled())
      await submit(verify)
      await verify.waitFor({state:'hidden'})
      assert.ok((await me()).mobileVerifiedAt)
      assert.equal((await me()).id,owner)
    } else await verify.getByRole('alert').filter({hasText:'در دسترس نیست'}).waitFor()
    const other = await browser.newContext()
    if (enabled) {
      const login = await other.request.post(url+'api/auth/login',{
        headers:{origin:url.slice(0,-1)},data:{mobile,password},
      })
      assert.equal(login.status(),200)
      assert.equal((await other.request.get(url+'api/me')).status(),200)
    }
    now+=121000
    await click('signOut')
    await click('landingLogin')
    await click('forgotPassword')
    delivered = undefined
    if(enabled){
      let release
      const gate=new Promise(resolve=>{release=resolve})
      await page.route('**/auth/reset/request',async route=>{await gate;await route.fulfill({status:503})},{times:1})
      await reset.locator('[name=mobile]').fill(mobile)
      try{
        await submit(reset)
        await reset.locator('[type=submit][aria-busy=true]:disabled').waitFor()
      }finally{release()}
      await reset.locator('[type=submit]:enabled:not([aria-busy])').waitFor()
      await page.waitForSelector('#passwordRecoveryError')
    }
    await reset.locator('[name=mobile]').fill(mobile)
    await submit(reset)
    if (!enabled) {
      await page.waitForSelector('#passwordRecoveryError:has-text("در دسترس نیست")')
      assert.equal(await page.isVisible('#passwordRecoveryCode'),false)
      await other.close()
      return
    }
    await reset.getByText('اگر شماره به حساب تأییدشده متصل باشد، کد بازیابی برای آن ارسال می‌شود.').waitFor()
    assert.ok(await reset.locator('[data-resend]').isDisabled())
    const firstCode=delivered
    now+=90000
    await page.clock.fastForward(90000)
    await page.reload()
    await click('landingLogin')
    await click('forgotPassword')
    await reset.locator('[name=mobile]').fill(mobile)
    await submit(reset)
    await page.waitForSelector('#passwordRecoveryCode')
    assert.equal(delivered,firstCode)
    assert.ok(await reset.locator('[data-resend]').isEnabled(),'202 after reload must not force a new two-minute wait')
    const stored=await page.evaluate(()=>({local:Object.keys(localStorage),session:{...sessionStorage},now:Date.now()}))
    assert.deepEqual(stored.local,[])
    assert.deepEqual(Object.keys(stored.session),['mashin-man:reset-request-until'])
    const until=Number(stored.session['mashin-man:reset-request-until'])
    assert.ok(until>stored.now && until<=stored.now+120000)
    const code = reset.locator('[name=code]')
    const secret = reset.locator('[name=password]')
    await code.fill('000000')
    await secret.fill(changed)
    await submit(reset)
    await page.waitForSelector('#passwordRecoveryError')
    assert.equal(await secret.inputValue(),'')
    assert.equal(await code.inputValue(),'')
    await code.fill(delivered)
    await secret.fill(changed)
    await submit(reset)
    await page.waitForSelector('#loginForm')
    assert.equal(await code.inputValue(),'')
    assert.equal(await secret.inputValue(),'')
    assert.equal((await other.request.get(url+'api/me')).status(),401)
    const stranger = await other.newPage()
    let requests = 0
    stranger.on('request',r=>{ if (r.url().endsWith('/auth/reset/request')) requests++ })
    await stranger.clock.install()
    await stranger.goto(url)
    await stranger.click('[data-action=landingLogin]')
    await stranger.click('[data-action=forgotPassword]')
    const unknown = stranger.locator('#passwordRecoveryForm')
    await unknown.locator('[name=mobile]').fill('09120000022')
    await submit(unknown)
    await unknown.getByText('اگر شماره به حساب تأییدشده متصل باشد، کد بازیابی برای آن ارسال می‌شود.').waitFor()
    assert.equal(await unknown.locator('[data-resend]').isDisabled(),true)
    await stranger.clock.fastForward(61000)
    assert.ok(await unknown.locator('[data-resend]').isDisabled())
    await unknown.locator('[data-action=backToLogin]').click()
    await stranger.click('[data-action=forgotPassword]')
    await unknown.locator('[name=mobile]').fill('09120000022')
    await submit(unknown)
    await stranger.waitForSelector('#passwordRecoveryCode')
    assert.equal(requests,1)
    await stranger.clock.fastForward(49000)
    assert.ok(await unknown.locator('[data-resend]').isDisabled())
    await unknown.locator('[name=code]').fill('111111')
    await unknown.locator('[name=password]').fill('temporary')
    await stranger.clock.fastForward(11000)
    assert.ok(await unknown.locator('[type=submit]').isEnabled())
    assert.equal(await stranger.isVisible('#passwordRecoveryCode'),false)
    assert.equal(await unknown.locator('[name=code]').inputValue(),'')
    assert.equal(await unknown.locator('[name=password]').inputValue(),'')
    await submit(unknown)
    await stranger.waitForSelector('#passwordRecoveryCode')
    assert.equal(requests,2)
    await stranger.reload()
    await stranger.click('[data-action=landingLogin]')
    await stranger.click('[data-action=forgotPassword]')
    await unknown.locator('[name=mobile]').fill('09120000023')
    await submit(unknown)
    await stranger.waitForSelector('#passwordRecoveryCode')
    assert.equal(requests,3)
    await stranger.reload()
    await stranger.waitForSelector('#landingIntro')
    assert.ok(await stranger.evaluate(()=>sessionStorage.getItem('mashin-man:reset-request-until')))
    await stranger.clock.fastForward(121000)
    assert.equal(await stranger.evaluate(()=>sessionStorage.getItem('mashin-man:reset-request-until')),null)
    await other.close()
    assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0)
    assert.equal(page.url(),url)
    await page.fill('#loginPhone',mobile)
    await page.fill('#loginPassword',changed)
    await submit(page.locator('#loginForm'))
    await page.waitForSelector('#vehicleModel:text("سمند")')
    assert.equal((await me()).id,owner)
    assert.deepEqual(errors,[])
  } finally {
    await context.close()
    server.close()
  }
}
async function run() {
  const browser = await chromium.launch({channel:'chrome'})
  try {
    for (const enabled of [false,true]) {
      await scenario(browser,enabled)
      console.log('Q14 Chrome passed:',enabled?'injected provider':'disabled')
    }
  } finally { await browser.close() }
}
run().catch(e=>{ console.error(e.name,e.stack.split('\n').find(line=>line.includes('otp.cjs:'))); process.exitCode=1 })
