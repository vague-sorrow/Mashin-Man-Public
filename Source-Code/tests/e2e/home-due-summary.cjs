// Real browser regression for compact, truthful dashboard due states.
const {chromium}=require('playwright')
const {createServer}=require('../../server')
const assert=require('node:assert/strict')
const {randomUUID}=require('node:crypto')
const fs=require('node:fs')
const path=require('node:path')
const out=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'mashin-home-due-'))
const fa=n=>n.toLocaleString('fa-IR')
async function run(){
  const browser=await chromium.launch({channel:'chrome'})
  const server=createServer(':memory:')
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
    const url='http://127.0.0.1:'+server.address().port+'/'
    const origin=url.slice(0,-1)
    const page=await browser.newPage({viewport:{width:390,height:844},colorScheme:'light',reducedMotion:'reduce'})
    page.setDefaultTimeout(7000)
    const errors=[]
    page.on('pageerror',e=>errors.push(e.message))
    const registered=await page.request.post(url+'api/auth/register',{headers:{origin},data:{
      mobile:'09120000069',password:'home-due-local-test',
    }})
    assert.equal(registered.status(),201)
    async function seed(model,currentKm,parts){
      const vehicleId=randomUUID()
      const car=await page.request.post(url+'api/vehicles',{headers:{origin},data:{id:vehicleId,model,currentKm}})
      assert.equal(car.status(),201)
      const response=await page.request.post(url+'api/services',{headers:{origin,'x-vehicle-id':vehicleId},data:{
        id:randomUUID(),operationId:randomUUID(),date:'2025-01-03',serviceKm:9000,expectedVersion:null,
        expectedCurrentKm:currentKm,pendingCurrentKm:null,specialistId:null,newSpecialist:null,serviceLocation:null,
        parts:parts.map(p=>({id:randomUUID(),noDueDate:false,preserveInterval:false,...p})),
      }})
      assert.equal(response.status(),201,await response.text())
      return vehicleId
    }
    const healthy=await seed('خودروی سالم',10000,[
      {type:'engine_oil',intervalKm:5000},{type:'oil_filter',intervalKm:9000},
    ])
    const urgent=await seed('خودروی نیازمند سرویس',10000,[
      {type:'engine_oil',intervalKm:500},{type:'oil_filter',intervalKm:1000},
      {type:'air_filter',intervalKm:1300},{type:'front_brake_pad',intervalKm:5000},
      {type:'cabin_filter',noDueDate:true},
    ])
    const unknown=await seed('خودروی کارکرد نامشخص',null,[
      {type:'engine_oil',intervalKm:5000},{type:'cabin_filter',noDueDate:true},
    ])
    const noDue=await seed('خودروی بدون موعد',10000,[{type:'oil_filter',noDueDate:true}])
    const mixed=await seed('خودروی موعد ناقص',10000,[
      {type:'engine_oil',intervalKm:5000},{type:'cabin_filter',noDueDate:true},
    ])
    const summary=page.locator('#status')
    const message=page.locator('#homeDueMessage')
    const cards=page.locator('#dueKm article')
    const note=page.locator('.home-due-note')
    const viewAll=page.locator('#homeDue [data-action=viewAllParts]')
    const screenshot=async(name)=>page.screenshot({path:path.join(out,name+'.png'),fullPage:true})
    async function choose(id,model){
      const btn=page.locator('#garageList [data-vehicle-id="'+id+'"]')
      if(await btn.getAttribute('aria-pressed')!=='true')await btn.click()
      await page.waitForSelector('#vehicleModel:text-is("'+model+'")')
      await page.locator('#homeDue').waitFor()
      assert.equal(await btn.getAttribute('aria-pressed'),'true')
    }
    async function counts(expected){
      const values=await summary.locator('[data-status]').evaluateAll(rows=>rows.map(n=>[n.dataset.status,n.querySelector('[data-count]').textContent.trim()]))
      assert.equal(values.length,Object.keys(expected).length)
      for(const [key,n] of Object.entries(expected)){
        const value=values.find(v=>v[0]===key)
        assert.ok(value,'missing '+key)
        assert.equal(value[1],fa(n))
      }
      for(const [status,label] of values)assert.doesNotMatch(label,/(^|[^۰-۹])۰($|[^۰-۹])/)
    }
    async function checkLayout(name){
      for(const colorScheme of ['light','dark']){
        await page.emulateMedia({colorScheme,reducedMotion:'reduce'})
        await page.waitForFunction(s=>document.documentElement.dataset.theme===s,colorScheme)
        for(const width of [320,390,1280]){
          await page.setViewportSize({width,height:844})
          assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
          if((colorScheme==='light'&&width===390)||(colorScheme==='dark'&&width===1280))await screenshot(name+'-'+colorScheme+'-'+width)
        }
      }
      await page.emulateMedia({colorScheme:'light',reducedMotion:'reduce'})
      await page.setViewportSize({width:390,height:844})
    }
    await page.goto(url)
    await page.locator('#garageTitle').waitFor()
    await page.click('#garageTitle')
    await page.locator('#garageList [aria-pressed=true]').waitFor()
    await choose(healthy,'خودروی سالم')
    await counts({remaining:2})
    assert.equal(await cards.count(),0)
    assert.equal(await note.isVisible(),true)
    assert.equal(await message.getAttribute('data-state'),'healthy')
    assert.equal((await note.textContent()).trim(),'فعلاً موعد فوری ندارید.')
    await viewAll.click()
    await page.locator('#partsPanel').waitFor()
    assert.equal(await page.locator('#allPartsList article').count(),2)
    await page.click('[data-view=homeView]')
    await checkLayout('healthy')
    await choose(urgent,'خودروی نیازمند سرویس')
    await counts({due:1,overdue:1,near:1,remaining:1,no_due:1})
    assert.equal(await cards.count(),3)
    assert.deepEqual(await cards.locator('[data-status]').evaluateAll(rows=>rows.map(n=>n.dataset.status)),['due','overdue','near'])
    assert.match(await cards.nth(0).locator('[data-value=distance]').textContent(),/اکنون موعد|موعد/)
    assert.match(await cards.nth(1).locator('[data-value=distance]').textContent(),new RegExp(fa(500)))
    assert.match(await cards.nth(2).locator('[data-value=distance]').textContent(),new RegExp(fa(300)))
    assert.equal(await note.isVisible(),false)
    assert.equal(await message.isVisible(),false)
    await checkLayout('urgent')
    await viewAll.click()
    await page.locator('#partsPanel').waitFor()
    assert.equal(await page.locator('#allPartsList article').count(),5)
    await page.click('[data-view=homeView]')
    await choose(unknown,'خودروی کارکرد نامشخص')
    await counts({unknown_mileage:1,no_due:1})
    assert.equal(await message.getAttribute('data-state'),'unknown')
    assert.equal((await note.textContent()).trim(),'برای محاسبهٔ فاصله تا موعد، کارکرد فعلی را وارد کنید.')
    assert.equal(await cards.count(),1)
    assert.match(await cards.first().locator('[data-value=due]').textContent(),new RegExp(fa(14000)))
    await checkLayout('unknown')
    await choose(noDue,'خودروی بدون موعد')
    await counts({no_due:1})
    assert.equal(await cards.count(),0)
    assert.equal(await note.isVisible(),true)
    assert.equal(await message.getAttribute('data-state'),'unconfigured')
    assert.equal((await note.textContent()).trim(),'هنوز موعد تعویضی برای قطعات تعیین نشده است.')
    await checkLayout('no-due')
    await choose(mixed,'خودروی موعد ناقص')
    await counts({remaining:1,no_due:1})
    assert.equal(await cards.count(),0)
    assert.equal((await note.textContent()).trim(),'برای قطعات دارای موعد، فعلاً موعد فوری ندارید؛ برای سایر قطعات موعد تعویض تعیین کنید.')
    assert.deepEqual(errors,[])
    console.log('Home due summary: healthy, overdue/due/near, unknown and no-due truthfulness, counts and navigation, responsive themes passed')
    console.log('Screenshots:',out)
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve))}
}
run().catch(error=>{console.error(error);process.exitCode=1})
