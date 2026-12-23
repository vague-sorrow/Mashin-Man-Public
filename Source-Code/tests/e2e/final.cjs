// Final regression checks: local synthetic data, no SMS and no live mutations.
const {chromium}=require('playwright')
const {createServer}=require('../../server')
const {vehicleHeaders}=require('../client/vehicle.cjs')
const assert=require('node:assert/strict')
async function run(){
  const browser=await chromium.launch({channel:'chrome'})
  const server=createServer(':memory:')
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
    const url='http://127.0.0.1:'+server.address().port+'/'
    const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true})
    page.setDefaultTimeout(5000)
    const registration=await page.request.post(url+'api/auth/register',{
      headers:{origin:url.slice(0,-1)},
      data:{mobile:'09120000032',password:'local-test-password',model:'test-car',currentKm:64000},
    })
    assert.equal(registration.status(),201)
    await page.route('**/api/dashboard',async route=>route.fulfill({
      status:500,contentType:'application/json',
      body:JSON.stringify({error:{code:'internal',message:'temporary test failure'}}),
    }),{times:1})
    await page.goto(url)
    await page.waitForSelector('#dashboardError')
    assert.equal((await page.request.get(url+'api/me')).status(),200)
    await page.click('[data-action=retryDashboard]')
    await page.waitForSelector('#dashboardContent')
    assert.equal(await page.locator('#dashboardError').isVisible(),false)
    console.log('Q28 HTTP 500 dashboard retry preserves authenticated session')
    await page.tap('#openServiceForm')
    await page.fill('#serviceKm','64000')
    await page.locator('#partsList [data-field=type]').selectOption('engine_oil')
    let posts=0,release
    const gate=new Promise(resolve=>{release=resolve})
    await page.route('**/api/services',async route=>{
      if(route.request().method()!=='POST') return route.continue()
      posts++
      await gate
      await route.continue()
    })
    const button=page.locator('#saveService')
    await button.scrollIntoViewIfNeeded()
    const point=await button.boundingBox()
    assert.ok(point)
    try {
      await page.touchscreen.tap(point.x+point.width/2,point.y+point.height/2)
      await page.waitForFunction(()=>document.querySelector('#saveService').disabled)
      await page.touchscreen.tap(point.x+point.width/2,point.y+point.height/2)
    } finally { release() }
    await page.waitForSelector('#homeView')
    const result=await (await page.request.get(url+'api/services',{headers:await vehicleHeaders(page,url)})).json()
    assert.equal(posts,1)
    assert.equal(result.items.length,1)
    console.log('Q06 two touch events produce one HTTP POST and one persisted service')
  }finally{
    await browser.close()
    await new Promise(resolve=>server.close(resolve))
  }
}
run().catch(error=>{console.error(error);process.exitCode=1})
