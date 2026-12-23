// Q17: local Chrome installability only. No device installation or offline sync.
const assert = require('node:assert/strict')
const { chromium } = require('playwright')
const { createServer } = require('../../server')

async function check() {
  const browser = await chromium.launchPersistentContext('',{channel:'chrome'})
  const server = createServer(':memory:')
  try {
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
    const page = await browser.newPage()
    const cdp = await page.context().newCDPSession(page)
    const url = 'http://127.0.0.1:'+server.address().port+'/'
    await page.goto(url)
    const {data,errors} = await cdp.send('Page.getAppManifest')
    assert.deepEqual(errors,[])
    const manifest = JSON.parse(data)
    assert.deepEqual([manifest.lang,manifest.dir,manifest.display],['fa','rtl','standalone'])
    const response = await page.request.get(url+'manifest.webmanifest')
    assert.match(response.headers()['content-type'],/^application\/manifest\+json/)
    const icons = await page.locator('link[rel=icon],link[rel=apple-touch-icon]').evaluateAll(
      links=>links.map(link=>({src:link.href,sizes:link.sizes.value})))
    assert.equal(icons.length,2)
    for (const {src,sizes} of [...icons,...manifest.icons]) {
      const icon = await page.request.get(new URL(src,url).href)
      assert.equal(icon.headers()['content-type'],'image/png')
      const png = await icon.body()
      assert.equal(png.readUInt32BE(16)+'x'+png.readUInt32BE(20),sizes)
    }
    const alpha = await page.locator('link[rel=icon]').evaluate(async link=>{
      const image=await createImageBitmap(await (await fetch(link.href)).blob())
      const canvas=document.createElement('canvas')
      canvas.width=image.width; canvas.height=image.height
      const ctx=canvas.getContext('2d')
      ctx.drawImage(image,0,0)
      const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data
      const values=[...pixels].filter((_,i)=>i%4===3)
      image.close()
      return [Math.min(...values),Math.max(...values)]
    })
    assert.deepEqual(alpha,[0,255])
    const result = await cdp.send('Page.getInstallabilityErrors')
    assert.deepEqual(result.installabilityErrors,[])
    console.log('Q17 Chrome: manifest, MIME, icon sizes and installability passed')
  } finally {
    await browser.close()
    server.close()
  }
}
check().catch(error=>{console.error(error);process.exitCode=1})
