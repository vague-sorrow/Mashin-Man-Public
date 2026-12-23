import { byId as $, clone, action, button, ask, message } from './view.js'
import { fa } from './domain.js'

export function editSpecialist(person,save) {
  const form = $('specialistForm')
  const dialog = $('specialistDialog')
  const id = person?.id ?? crypto.randomUUID()
  message($('specialistFormError'),'')
  $('specialistFormTitle').textContent = person?'ویرایش متخصص':'افزودن متخصص'
  for (const input of form.querySelectorAll('[name]')) input.value = person?.[input.name] ?? ''
  form.onsubmit = async event=>{
    event.preventDefault()
    if (event.submitter?.value==='cancel') return dialog.close()
    const data = Object.fromEntries([...new FormData(form)].map(([k,v])=>[k,v.trim() || null]))
    if (!data.name) return message($('specialistFormError'),'نام متخصص را وارد کنید.')
    const ok = await save({...data,id})
    if (ok!==false) dialog.close()
  }
  dialog.oncancel = event=>{if(form.inert)event.preventDefault()}
  dialog.onclose = ()=>{form.reset(); form.onsubmit=null}
  dialog.showModal()
}

export function specialists(people,visit,request) {
  const save = person=>editSpecialist(person,({id,...data})=>{
    if (!person) return request('','POST',{id,...data})
    for (const key of Object.keys(data)) if (person[key]===data[key]) delete data[key]
    return request('/'+id,'PATCH',data)
  })
  action('addSpecialist',$('specialistsView')).onclick = ()=>save()
  $('specialistsEmpty').hidden = !!people.length
  $('specialistVisits').hidden = true
  $('specialistsList').replaceChildren(...people.map(person=>{
    const row = clone('specialistCardTemplate')
    const value = key=>row.querySelector('[data-value="'+key+'"]')
    message(value('name'),person.name)
    message(value('type'),[person.category,person.notes].filter(Boolean).join(' · '))
    message(value('visitCount'),fa(person.visitCount)+' مراجعه')
    message(value('address'),person.address)
    message(value('phone'),person.phone)
    const phone=row.querySelector('[data-specialist-phone]')
    phone.hidden=!person.phone
    if (person.phone) phone.href='tel:'+encodeURIComponent(person.phone)
    action('viewSpecialist',row).onclick = e=>visit(person,e.currentTarget)
    const edit=button('ویرایش',()=>save(person)), remove=button('حذف',()=>
      ask('متخصص حذف شود؟ سوابق سرویس باقی می‌مانند.',()=>request('/'+person.id,'DELETE',undefined,remove)))
    edit.className='button button--text specialist-edit'
    remove.className='button button--text specialist-delete'
    row.querySelector('.specialist-card-actions').append(edit,remove)
    return row
  }))
}
