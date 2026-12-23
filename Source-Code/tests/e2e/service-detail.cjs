// Real local browser/HTTP/SQLite service detail layout and action regression.
const {chromium}=require('playwright')
const {createServer}=require('../../server')
const assert=require('node:assert/strict')
const {randomUUID}=require('node:crypto')
const fs=require('node:fs')
const path=require('node:path')
const out=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'mashin-detail-qa-'))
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
    page.on('pageerror',e=>{errors.push(e.message);console.error('Page error:',e.message)})
    const registration=await page.request.post(url+'api/auth/register',{headers:{origin},data:{
      mobile:'09120000065',password:'local-service-detail-test',model:'سمند',currentKm:10000,
    }})
    assert.equal(registration.status(),201)
    const profile=await registration.json(),vehicleId=profile.vehicle.id
    const headers={origin,'x-vehicle-id':vehicleId}
    async function create(date,serviceKm,parts,more={}){
      const response=await page.request.post(url+'api/services',{headers,data:{
        id:randomUUID(),operationId:randomUUID(),date,serviceKm,expectedVersion:null,
        expectedCurrentKm:10000,pendingCurrentKm:null,specialistId:null,newSpecialist:null,serviceLocation:null,
        parts:parts.map(p=>({id:randomUUID(),noDueDate:false,preserveInterval:false,...p})),...more,
      }})
      assert.equal(response.status(),201,await response.text())
      return (await response.json()).service
    }
    const old=await create('2025-01-03',8000,[{type:'cabin_filter',noDueDate:true},{type:'engine_oil',brand:'روغن قدیمی',price:65000,intervalKm:2000}])
    const recent=await create('2025-02-04',9000,[
      {type:'engine_oil',brand:'برند آزمایشی',price:0},
      {type:'oil_filter',price:125000,intervalKm:3000},
      {type:'other',customName:'قطعهٔ سفارشی با نام بلند برای بررسی شکستن متن',noDueDate:true},
      {type:'front_brake_pad',intervalKm:1300},
    ],{newSpecialist:{id:randomUUID(),name:'متخصص آزمایشی',address:'خیابان آزمون'},serviceLocation:'تعمیرگاه نمونه در بلوار آزمون'})
    async function read(id=recent.id){
      const response=await page.request.get(url+'api/services/'+id,{headers})
      assert.equal(response.status(),200)
      return (await response.json()).service
    }
    async function list(){
      const response=await page.request.get(url+'api/services',{headers})
      assert.equal(response.status(),200)
      return (await response.json()).items
    }
    assert.deepEqual(recent.parts.map(p=>p.intervalSource),['sample','owner',null,'owner'])
    async function noSource(root){
      assert.equal(await root.locator('[data-value=source],[data-detail=source]').isVisible(),false)
      assert.equal(await root.getByText('مبنای بازه',{exact:true}).isVisible(),false)
      assert.doesNotMatch(await root.innerText(),/ثبت‌شده توسط مالک/)
    }
    await page.goto(url)
    await page.click('[data-view=recordsView]')
    await page.click('[aria-controls=partsPanel]')
    const dueCards=page.locator('#allPartsList article')
    await dueCards.first().waitFor()
    const dueOil=dueCards.filter({has:page.locator('[data-value=name]',{hasText:'روغن موتور'})})
    const nearCard=dueCards.filter({has:page.locator('[data-value=name]',{hasText:'لنت ترمز جلو'})})
    const shown=(root,key)=>root.locator('[data-value='+key+']')
    const expectedDate=await page.evaluate(async d=>(await import('/client/domain.js')).jalali(d),recent.date)
    assert.match(await shown(dueOil,'due').textContent(),new RegExp(fa(14000)))
    assert.equal(await shown(dueOil,'interval').isVisible(),false)
    assert.equal(await shown(dueOil,'source').isVisible(),false)
    assert.equal(await dueOil.getByText('مبنای بازه',{exact:true}).isVisible(),false)
    await noSource(nearCard)
    await noSource(dueCards.filter({has:page.locator('[data-value=name]',{hasText:'قطعهٔ سفارشی'})}))
    await page.screenshot({path:path.join(out,'due-cards-390.png'),fullPage:true})
    assert.match(await shown(dueOil,'lastService').textContent(),new RegExp(expectedDate))
    assert.match(await shown(dueOil,'lastMileage').textContent(),new RegExp(fa(9000)))
    assert.equal((await shown(dueOil,'lastService').textContent()).includes(fa(9000)),false)
    assert.equal((await shown(dueOil,'lastMileage').textContent()).includes(expectedDate),false)
    assert.equal(await shown(nearCard,'status').getAttribute('data-status'),'near')
    assert.match(await shown(nearCard,'status').textContent(),/نزدیک موعد/)
    assert.match(await shown(nearCard,'distance').textContent(),new RegExp(fa(300)))
    await dueOil.locator('[data-action=viewPart]').click()
    await page.locator('#partDetailView').waitFor()
    // A screen-reader-only rule used to visually clip this label despite DOM visibility.
    assert.equal(await page.locator('#partDetailContent .due-card-next dt').evaluate(el=>{
      const css=getComputedStyle(el),box=el.getBoundingClientRect()
      return css.position!=='absolute'&&css.clipPath==='none'&&box.width>1&&box.height>1
    }),true)
    assert.match(await shown(page.locator('#partDetailContent'),'due').textContent(),new RegExp(fa(14000)))
    assert.match(await shown(page.locator('#partDetailContent'),'interval').textContent(),new RegExp(fa(5000)))
    assert.equal(await shown(page.locator('#partDetailContent'),'source').isVisible(),true)
    const dividers=await page.locator('#partDetailContent .due-card-facts > div:not(.due-card-next)').evaluateAll(rows=>rows.map(row=>getComputedStyle(row).borderBlockStartWidth))
    assert.deepEqual(dividers,['1px','1px','1px'])
    const partHistory=page.locator('#partHistoryList .part-history-card')
    assert.equal(await partHistory.count(),2)
    const partFact=(index,key)=>partHistory.nth(index).locator('[data-detail='+key+']')
    assert.match(await partFact(0,'name').textContent(),/روغن موتور/)
    assert.match(await partFact(0,'brand').textContent(),/برند آزمایشی/)
    assert.match(await partFact(0,'price').textContent(),/۰\s*تومان/)
    assert.match(await partFact(0,'due').textContent(),new RegExp(fa(14000)))
    assert.equal(await partFact(0,'source').isVisible(),true)
    assert.match(await partFact(0,'source').textContent(),/پیشنهادی نمونه/)
    assert.match(await partFact(0,'location').textContent(),/تعمیرگاه نمونه/)
    assert.match(await partFact(1,'brand').textContent(),/روغن قدیمی/)
    assert.match(await partFact(1,'price').textContent(),new RegExp(fa(65000)))
    assert.match(await partFact(1,'due').textContent(),new RegExp(fa(10000)))
    await noSource(partHistory.nth(1))
    assert.equal(await partHistory.locator('[data-status]').count(),0)
    await page.screenshot({path:path.join(out,'part-detail-390.png'),fullPage:true})
    await page.click('#partDetailView [data-action=back]')
    await page.locator('#partsPanel').waitFor()
    await page.click('[aria-controls=historyPanel]')
    const history=page.locator('#historyList article')
    await history.first().waitFor()
    assert.equal(await history.count(),2)
    assert.deepEqual(await history.first().locator('[data-value=parts] li').allTextContents(),
      ['روغن موتور','فیلتر روغن','قطعهٔ سفارشی با نام بلند برای بررسی شکستن متن','و ۱ قطعهٔ دیگر'])
    assert.equal(await history.first().locator('[data-action=viewService]').isVisible(),true)
    await page.screenshot({path:path.join(out,'timeline-390.png'),fullPage:true})
    const open=async index=>{
      await history.nth(index).locator('[data-action=viewService]').click()
      await page.locator('#serviceDetailView').waitFor()
    }
    const detail=page.locator('#serviceDetailContent')
    const parts=page.locator('#serviceDetailParts article.service-detail-part')
    const field=(root,key)=>root.locator('[data-detail='+key+']')
    const value=async(root,key)=> (await field(root,key).textContent()).trim()
    const textHas=async(root,key,re)=>assert.match(await value(root,key),re)
    const missing=/ثبت نشده/
    const goBack=async()=>{
      await page.click('#serviceDetailView [data-action=back]')
      await page.locator('#historyPanel').waitFor()
    }
    // A sparse record must render explicit missing states rather than fake details.
    await open(1)
    assert.equal(await field(detail,'specialist').count(),0)
    assert.equal(await field(detail,'location').count(),0)
    const sparse=parts.first()
    await textHas(sparse,'due',/موعد ثبت نشده/)
    for(const key of ['interval','brand','price'])await textHas(sparse,key,missing)
    await noSource(sparse)
    assert.equal(await page.locator('#savedReceipt').isVisible(),false)
    assert.match(await page.locator('#savedReceiptNotice').textContent(),missing)
    await goBack()
    // A complete record keeps date and mileage structurally distinct.
    await open(0)
    const date=await page.evaluate(async date=>(await import('/client/domain.js')).jalali(date),recent.date)
    const dateNode=field(detail,'date'),kmNode=field(detail,'mileage')
    assert.equal(await dateNode.count(),1)
    assert.equal(await kmNode.count(),1)
    assert.ok((await dateNode.textContent()).includes(date))
    assert.ok((await kmNode.textContent()).includes(fa(9000)))
    assert.equal((await dateNode.textContent()).includes(fa(9000)),false)
    assert.equal((await kmNode.textContent()).includes(date),false)
    await textHas(detail,'specialist',/متخصص آزمایشی/)
    await textHas(detail,'location',/تعمیرگاه نمونه در بلوار آزمون/)
    assert.equal(await parts.count(),4)
    const oil=parts.filter({has:page.locator('[data-detail=name]',{hasText:'روغن موتور'})})
    const filter=parts.filter({has:page.locator('[data-detail=name]',{hasText:'فیلتر روغن'})})
    const custom=parts.filter({has:page.locator('[data-detail=name]',{hasText:'قطعهٔ سفارشی'})})
    await textHas(oil,'due',new RegExp(fa(14000)))
    await textHas(oil,'interval',new RegExp(fa(5000)))
    assert.equal(await field(oil,'source').isVisible(),true)
    assert.equal(await value(oil,'source'),'بازهٔ پیشنهادی نمونه')
    assert.equal(await oil.getByText('مبنای بازه',{exact:true}).isVisible(),false)
    await textHas(oil,'brand',/برند آزمایشی/)
    await textHas(oil,'price',/۰\s*تومان/)
    await textHas(filter,'due',new RegExp(fa(12000)))
    await textHas(filter,'interval',new RegExp(fa(3000)))
    await noSource(filter)
    await textHas(filter,'brand',missing)
    await textHas(filter,'price',new RegExp(fa(125000)))
    await textHas(custom,'due',/موعد ثبت نشده/)
    for(const key of ['interval','brand','price'])await textHas(custom,key,missing)
    await noSource(custom)
    const icons=await parts.evaluateAll(rows=>rows.map(row=>{
      const icon=row.querySelector('.service-detail-part-icon')
      return {type:row.dataset.partType,url:getComputedStyle(icon).backgroundImage,
        inline:[...row.querySelectorAll('img')].map(i=>i.getAttribute('src'))}
    }))
    assert.deepEqual(icons.map(i=>i.type),['engine_oil','oil_filter','other','front_brake_pad'])
    for(const [index,filename] of ['engine-oil.svg','oil-filter.svg','part.svg','brake.svg'].entries()){
      assert.ok(JSON.stringify(icons[index]).includes(filename),JSON.stringify(icons[index]))
    }
    const receipt=page.locator('#serviceReceipt'),retry=page.locator('[data-action=retryReceipt]')
    assert.equal(await page.locator('#savedReceipt').isVisible(),false)
    assert.match(await page.locator('#savedReceiptNotice').textContent(),missing)
    assert.match(await retry.textContent(),/افزودن عکس رسید/)
    const remove=page.locator('[data-action=removeSavedReceipt]')
    assert.equal(await remove.isVisible(),false)
    const receiptBox=await receipt.boundingBox()
    assert.ok(receiptBox && receiptBox.height<280,'empty receipt section should remain compact')
    const edit=page.locator('[data-action=editService]'),share=page.locator('[data-action=shareService]'),del=page.locator('[data-action=deleteService]')
    assert.ok((await edit.getAttribute('class')).includes('button--primary'))
    assert.ok((await del.getAttribute('class')).includes('button--danger'))
    for(const scheme of ['light','dark']){
      await page.emulateMedia({colorScheme:scheme,reducedMotion:'reduce'})
      await page.waitForFunction(scheme=>document.documentElement.dataset.theme===scheme,scheme)
      for(const width of [320,390,1280]){
        await page.setViewportSize({width,height:844})
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
        const e=await edit.boundingBox(),s=await share.boundingBox(),d=await del.boundingBox()
        assert.ok(e&&s&&d&&Math.abs(e.width-s.width)<2&&Math.abs(e.y-s.y)<2&&d.y>=e.y+e.height)
        assert.ok(e.height>=44&&s.height>=44&&d.height>=44)
        if((scheme==='light'&&width===390)||(scheme==='dark'&&width===1280)){
          await page.screenshot({path:path.join(out,scheme+'-'+width+'.png'),fullPage:true})
        }
      }
    }
    await page.setViewportSize({width:390,height:844})
    const png=async color=>Buffer.from(await page.evaluate(color=>{
      const canvas=document.createElement('canvas');canvas.width=40;canvas.height=24
      const context=canvas.getContext('2d');context.fillStyle=color;context.fillRect(0,0,40,24)
      return canvas.toDataURL('image/png').split(',')[1]
    },color),'base64')
    async function receiptBytes(){
      const response=await page.request.get(url+'api/services/'+recent.id+'/receipt',{headers})
      assert.equal(response.status(),200)
      return response.body()
    }
    async function upload(bytes,prior){
      const chooser=page.waitForEvent('filechooser')
      await retry.click()
      const response=page.waitForResponse(r=>r.url().endsWith('/receipt')&&r.request().method()==='PUT')
      await (await chooser).setFiles({name:'receipt.png',mimeType:'image/png',buffer:bytes})
      const result=await response
      assert.equal(result.status(),200)
      assert.equal(result.request().headers()['x-expected-receipt-version'],String(prior))
      await page.locator('#savedReceipt').waitFor()
      await page.waitForFunction(()=>document.querySelector('#savedReceipt').naturalWidth===40)
      assert.match(await retry.textContent(),/تعویض عکس رسید/)
      assert.deepEqual(await receiptBytes(),bytes)
      const fresh=await read()
      assert.equal(fresh.receiptVersion,prior+1)
      assert.equal(fresh.version,recent.version)
    }
    const firstImage=await png('#0f766e'),secondImage=await png('#ff0000')
    await upload(firstImage,0)
    await upload(secondImage,1)
    await page.screenshot({path:path.join(out,'dark-390-receipt.png'),fullPage:true})
    await remove.click()
    await page.waitForSelector('#confirmDialog[open]')
    await page.click('#confirmDialog [value=cancel]')
    assert.equal((await read()).receiptVersion,2)
    assert.deepEqual(await receiptBytes(),secondImage)
    await remove.click()
    const deleted=page.waitForResponse(r=>r.url().endsWith('/receipt')&&r.request().method()==='DELETE')
    await page.click('#confirmAction')
    const deletedResponse=await deleted
    assert.equal(deletedResponse.status(),200)
    assert.equal(deletedResponse.request().headers()['x-expected-receipt-version'],'2')
    await page.waitForFunction(()=>document.querySelector('#savedReceipt').hidden)
    assert.equal((await read()).receiptVersion,3)
    assert.equal((await read()).hasReceipt,false)
    assert.equal(await remove.isVisible(),false)
    await share.click()
    await page.waitForSelector('#sharePreview')
    assert.ok(await page.locator('#sharePreview').evaluate(async image=>{await image.decode();return image.naturalWidth>0}))
    await page.click('#shareDialog [value=close]')
    assert.equal((await read()).version,recent.version)
    await edit.click()
    await page.locator('#serviceForm').waitFor()
    assert.equal(await page.locator('#serviceKm').inputValue(),'۹٬۰۰۰')
    const card=page.locator('#partsList [data-part-id]').first()
    await card.locator('[data-part-options] summary').click()
    await card.locator('[data-field=brand]').fill('برند ویرایش‌شده')
    await page.click('#saveService')
    await page.waitForSelector('#serviceDetailParts:has-text("برند ویرایش‌شده")')
    assert.equal((await read()).version,recent.version+1)
    assert.equal((await read()).receiptVersion,3)
    await del.click()
    await page.waitForSelector('#confirmDialog[open]')
    await page.click('#confirmDialog [value=cancel]')
    assert.equal((await list()).length,2)
    assert.equal(await page.locator('#serviceDetailView').isVisible(),true)
    await del.click()
    await page.click('#confirmAction')
    await page.waitForSelector('#historyPanel')
    assert.deepEqual((await list()).map(row=>row.id),[old.id])
    assert.deepEqual(errors,[])
    console.log('Service detail: real data/empty states, part icons and due, zero cost, receipt upload/replace/delete versions, edit/share/delete confirmations, light/dark responsive passed')
    console.log('Screenshots:',out)
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve))}
}
run().catch(error=>{console.error(error);process.exitCode=1})
