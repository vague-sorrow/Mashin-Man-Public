// Browser signup uses a local provider only. Hosted routing is tested in deploy.test.js.
const { chromium } = require('playwright')
const { createServer } = require('../../server')
const {addVehicle}=require('./vehicle.cjs')
const assert = require('node:assert/strict')

async function run() {
  let code
  const server = createServer(':memory:',undefined,undefined,{
    requireSignup:true, send:async (_,value)=>{code=value},
  })
  const browser = await chromium.launch({channel:'chrome'})
  try {
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
    const url = 'http://127.0.0.1:'+server.address().port+'/'
    const page = await browser.newPage()
    page.setDefaultTimeout(4000)
    await page.goto(url)
    const errors = []
    page.on('pageerror',e=>errors.push(e.name))
    async function eye(id) {
      const input = page.locator('#'+id)
      const toggle = page.locator('button[aria-controls="'+id+'"]')
      await input.fill('test-value')
      await toggle.press('Space')
      assert.equal(await input.getAttribute('type'),'text')
      assert.equal(await toggle.getAttribute('aria-label'),'پنهان کردن رمز عبور')
      assert.equal(await page.evaluate(()=>document.body.textContent.includes('test-value')),false)
      await toggle.press('Enter')
      assert.equal(await input.getAttribute('type'),'password')
      assert.equal(await toggle.getAttribute('type'),'button')
    }
    await page.click('[data-action=landingLogin]')
    await page.waitForSelector('#loginForm:not([inert])')
    for (const width of [320,390,1280]) {
      await page.setViewportSize({width,height:820})
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
        document.querySelector('.brand-mark').naturalWidth>0 && document.dir==='rtl'))
      if (process.env.SIGNUP_SHOTS) await page.locator('main').screenshot({
        path:require('node:path').join(process.env.SIGNUP_SHOTS,'login-'+width+'.png'),
      })
    }
    async function pending(path, selector, label) {
      let release, seen, done, timer
      let intercepted=false
      const gate = new Promise(resolve=>{ release=resolve })
      const arrived = new Promise(resolve=>{ seen=resolve })
      const finished = new Promise(resolve=>{ done=resolve })
      const pattern = '**/api/'+path
      const hold = async route=>{ intercepted=true; seen(); await gate; try { await route.continue() } finally { done() } }
      await page.route(pattern,hold)
      try {
        await page.click(selector)
        await Promise.race([arrived,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Request did not reach the server')),4000)})])
        const control=page.locator(selector)
        assert.equal(await control.getAttribute('aria-busy'),'true')
        assert.equal(await control.textContent(),label)
        assert.equal(await control.isDisabled(),true)
        assert.equal(await page.locator('#authProgress').textContent(),label)
        assert.equal(await control.evaluate(b=>getComputedStyle(b,'::before').animationName),'spinner')
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
      } finally {
        clearTimeout(timer)
        release()
        if(intercepted) await finished
        await page.unroute(pattern,hold)
      }
      await page.waitForFunction(selector=>!document.querySelector(selector).hasAttribute('aria-busy'),selector)
      assert.equal(await page.locator(selector).isDisabled(),false)
      assert.equal(await page.locator('#authProgress').textContent(),'')
    }
    await page.setViewportSize({width:320,height:820})
    await eye('loginPassword')
    await page.fill('#loginPhone','09120000011')
    await pending('auth/login','#loginForm [type=submit]','در حال ورود…')
    await page.waitForSelector('#loginError')

    await page.click('[data-action=forgotPassword]')
    await page.fill('#passwordRecoveryForm [name=mobile]','09120000011')
    await pending('auth/reset/request','#passwordRecoveryForm [type=submit]','در حال ارسال کد…')
    await eye('resetPassword')
    await page.click('#passwordRecoveryForm [data-action=backToLogin]')
    await page.click('[data-action=openRegistration]')
    await eye('registerPassword')
    await page.fill('#registerPhone','09120000011')
    assert.equal(await page.locator('#registerVehicle').count(),0)
    await pending('auth/register','#registrationForm [type=submit]','در حال ارسال کد…')
    await page.waitForSelector('#signupCode')
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    assert.equal((await page.request.get(url+'api/me')).status(),401)
    assert.equal(await page.inputValue('#registerPassword'),'')
    assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0)
    await page.fill('#signupCode','000000')
    await pending('auth/register/confirm','#signupForm [type=submit]','در حال تأیید کد…')
    await page.waitForSelector('#signupError')
    await page.fill('#signupCode',code)
    await pending('auth/register/confirm','#signupForm [type=submit]','در حال تأیید کد…')
    await addVehicle(page,'سمند')
    await page.waitForSelector('#vehicleModel:text("سمند")')
    assert.ok((await (await page.request.get(url+'api/me')).json()).account.mobileVerifiedAt)
    await page.click('[data-view=settingsView]')
    await page.click('[data-action=deleteAccount]')
    await eye('confirmInput')
    await page.click('#confirmDialog [value=cancel]')
    assert.deepEqual(errors,[])
    console.log('Verified signup and four keyboard password toggles passed')
  } finally {
    await browser.close()
    server.close()
  }
}
run().catch(e=>{console.error(e.name,e.stack.split('\n').find(line=>line.includes('signup.cjs:')));process.exitCode=1})
