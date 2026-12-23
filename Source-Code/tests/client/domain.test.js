import test from 'node:test'
import assert from 'node:assert/strict'
import { today, iso, jalali, integer, preview, validate, groupedDigits, persianDigits } from '../../client/domain.js'

test('Q03 Tehran midnight, leap day, future and exact numbers', () => {
  assert.equal(today(new Date('2025-03-20T20:30Z')), '2025-03-21')
  assert.equal(iso('۱۴۰۳/۱۲/۳۰'), '2025-03-20')
  assert.equal(iso(jalali('1900-01-01')), '1900-01-01')
  for (const date of ['1402/12/30','1403/13/1','1500/1/1']) assert.throws(()=>iso(date))
  assert.equal(integer('٠۱۲'),12)
  assert.equal(integer(''),null)
  for (const n of ['-1','1.5','1e3','10000000']) assert.throws(()=>integer(n))
})

test('Grouped numeric inputs preserve Persian digits, value and year formatting',()=>{
  assert.equal(groupedDigits('50000000'),'۵۰٬۰۰۰٬۰۰۰')
  assert.equal(groupedDigits('٢٠٠٠٠٠'),'۲۰۰٬۰۰۰')
  assert.equal(groupedDigits('۱۴٬۰۰۰'),'۱۴٬۰۰۰')
  assert.equal(integer(groupedDigits('50000000'),1e12),50000000)
  assert.equal(integer('۲۰۰٬۰۰۰'),200000)
  assert.equal(persianDigits(1400),'۱۴۰۰')
  assert.throws(()=>integer('۱٬۲'))
  assert.throws(()=>integer(groupedDigits('1.5')))
})

test('Q01 Q02 Q04 Q05 equivalent parts, limits and due boundaries', () => {
  const part = {id:'a',type:'engine_oil',intervalKm:null,price:0}
  assert.equal(preview(part,64000,68500).status,'near')
  assert.equal(preview(part,64000,69000).status,'due')
  assert.equal(preview({...part,noDueDate:true},64000,null).status,'no_due')
  const draft = {parts:[part,{id:'b',type:'other',customName:'روغن‌موتور'}],
    serviceKm:64000,expectedCurrentKm:60000,pendingCurrentKm:null}
  assert.deepEqual(validate(draft).map(e=>e.partId),[undefined,'a','b'])
  draft.parts.pop()
  draft.pendingCurrentKm=64200
  assert.deepEqual(validate(draft),[])
})

import { summary } from '../../client/share.js'
test('D09 Q18 summary excludes receipt and private fields with opt-in price and location',()=>{
  const service = {date:'2025-03-21',serviceKm:0,serviceLocation:'محل',receiptImage:'secret',
    specialistName:'private',parts:Array.from({length:30},()=>({displayName:'آ'.repeat(120),price:0}))}
  const lines = summary(service,false,false)
  assert.equal(lines.length,62)
  assert.equal(lines[2],'آ'.repeat(120))
  assert.doesNotMatch(lines.join(' '),/secret|private|محل|تومان/)
  assert.match(summary(service,true,true).join(' '),/محل.*۰ تومان/)
})
