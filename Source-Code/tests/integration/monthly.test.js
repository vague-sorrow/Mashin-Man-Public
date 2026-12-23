const test=require('node:test')
const assert=require('node:assert/strict')
test('monthly report groups Persian calendar months, not Gregorian boundaries',async()=>{
  const {monthKey,summarizeMonth}=await import('../../client/monthly.js')
  assert.equal(monthKey('2026-04-05'),'1405/01')
  assert.equal(monthKey('2026-05-05'),'1405/02')
  const records=[
    {date:'2026-04-05',parts:[{price:0},{price:12000},{price:null}]},
    {date:'2026-04-10',parts:[{price:5000}]},
    {date:'2026-05-05',parts:[{price:999999}]},
  ]
  assert.deepEqual(summarizeMonth(records,'1405/01'),{count:2,missing:1,known:3,cost:17000n})
  assert.deepEqual(summarizeMonth(records,'1405/03'),{count:0,missing:0,known:0,cost:0n})
  assert.deepEqual(summarizeMonth([{date:'2026-04-05',parts:[{price:null}]}],'1405/01'),{count:1,missing:1,known:0,cost:0n})
})
