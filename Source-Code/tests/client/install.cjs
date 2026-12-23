// PWA landing CTA uses synthetic browser events only: no real device install.
const test = require('node:assert/strict')
const { chromium } = require('playwright')
const { createServer } = require('../../server')

async function run() {
  const browser = await chromium.launch({ channel:'chrome' })
  const server = createServer(':memory:')
  try {
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
    const url='http://127.0.0.1:'+server.address().port+'/'
    const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true})
    page.setDefaultTimeout(5000)
    // Suppress the real install event so every state is deterministic.
    await page.addInitScript(()=>{
      window.addEventListener('beforeinstallprompt',event=>{
        if(!event.fixture){event.preventDefault();event.stopImmediatePropagation()}
      },true)
    })
    await page.goto(url)
    await page.waitForSelector('#landingIntro')
    const card=page.locator('#landingInstall')
    const button=page.locator('#installApp')
    const help=page.locator('#installHelp')
    await button.waitFor()
    test.equal(await help.isVisible(),false)
    test.equal(await page.locator('.landing-features article').count(),4)
    test.match(await page.locator('.landing-features article').last().textContent(),/رسیدها و هزینه‌ها/)
    test.equal(await card.evaluate(node=>node.nextElementSibling.matches('.landing-features')),true)
    for(const width of [320,390,550,1050]){
      await page.setViewportSize({width,height:780})
      const boxes=await page.locator('.landing-features article').evaluateAll(items=>items.map(i=>{
        const {x,y,width,height}=i.getBoundingClientRect();return {x,y,width,height}
      }))
      test.ok(Math.abs(boxes[0].y-boxes[1].y)<1)
      test.ok(Math.abs(boxes[2].y-boxes[3].y)<1)
      test.ok(boxes[2].y>boxes[0].y)
      test.ok(Math.abs(boxes[0].width-boxes[3].width)<1)
      test.ok(Math.abs(boxes[0].height-boxes[3].height)<1)
      test.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
    }
    await button.click()
    test.equal(await help.isVisible(),true)
    test.match(await help.textContent(),/منوی مرورگر/)
    test.equal(await button.getAttribute('aria-expanded'),'true')

    async function sendInstallEvent(choice){
      return page.evaluate(outcome=>{
        window.promptRuns=0
        const event=new Event('beforeinstallprompt',{cancelable:true})
        event.fixture=true
        event.prompt=async()=>{window.promptRuns++}
        event.userChoice=Promise.resolve({outcome})
        window.dispatchEvent(event)
        return event.defaultPrevented
      },choice)
    }
    test.equal(await sendInstallEvent('dismissed'),true)
    test.equal(await page.evaluate(()=>promptRuns),0)
    test.equal(await help.isVisible(),false)
    await button.click()
    await page.waitForFunction(()=>window.promptRuns===1)
    test.equal(await card.isVisible(),true)
    test.equal(await sendInstallEvent('accepted'),true)
    await button.click()
    await card.waitFor({state:'hidden'})
    test.equal(await page.evaluate(()=>promptRuns),1)
    // A later install event cannot redisplay the CTA.
    await sendInstallEvent('accepted')
    test.equal(await card.isVisible(),false)
    await page.click('[data-action=landingLogin]')
    await page.waitForSelector('#loginForm')
    await page.click('[data-action=backToLanding]')
    test.equal(await card.isVisible(),false)

    const ios=await browser.newPage({viewport:{width:390,height:844},userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1'})
    await ios.addInitScript(()=>{
      window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();event.stopImmediatePropagation()},true)
    })
    await ios.goto(url)
    await ios.locator('#installApp').click()
    test.match(await ios.locator('#installHelp').textContent(),/Safari/)
    test.match(await ios.locator('#installHelp').textContent(),/اشتراک/)
    test.match(await ios.locator('#installHelp').textContent(),/صفحهٔ اصلی/)
    await ios.evaluate(()=>window.dispatchEvent(new Event('appinstalled')))
    await ios.locator('#landingInstall').waitFor({state:'hidden'})

    const standalone=await browser.newPage()
    await standalone.addInitScript(()=>{
      Object.defineProperty(navigator,'standalone',{value:true})
    })
    await standalone.goto(url)
    await standalone.waitForSelector('#landingIntro')
    test.equal(await standalone.locator('#landingInstall').isVisible(),false)
    await standalone.click('[data-action=landingSignup]')
    await standalone.waitForSelector('#registrationForm')
    console.log('PWA CTA: 4 equal cards, responsive 2x2, deferred prompts, fallback, iOS, install/standalone hiding and unchanged auth passed')
  } finally {
    await browser.close()
    await new Promise(resolve=>server.close(resolve))
  }
}
run().catch(error=>{console.error(error);process.exitCode=1})
