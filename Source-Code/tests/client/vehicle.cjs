// Test-only HTTP scoping and garage helpers; no production storage of vehicle data.
const assert = require('node:assert/strict')
async function vehicleHeaders(page,url) {
  const response = await page.request.get(url+'api/me')
  assert.equal(response.status(),200)
  const profile=await response.json()
  assert.ok(profile.vehicle?.id)
  return {'x-vehicle-id':profile.vehicle.id}
}
async function addVehicle(page,model) {
  await page.waitForSelector('#garageEmpty')
  await page.click('#addVehicle')
  await page.waitForSelector('#garageView')
  await page.fill('#garageForm [name=model]',model)
  await page.click('#garageForm [type=submit]')
  await page.waitForSelector('#vehicleModel')
  assert.equal((await page.locator('#vehicleModel').textContent()).trim(),model)
}
module.exports={vehicleHeaders,addVehicle}
