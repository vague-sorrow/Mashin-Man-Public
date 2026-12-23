import { byId as $, action } from './view.js'

let selected=null
const dialog=$('choiceSheet')
const list=$('choiceItems')
const search=$('choiceSearch')
function close(){
  dialog.close()
}
action('closeChoice',dialog).onclick=close
dialog.addEventListener('close',()=>{
  const trigger=selected?.choiceTrigger
  selected=null
  search.value=''
  list.replaceChildren()
  trigger?.focus({preventScroll:true})
})
function render(){
  if (!selected) return
  const q=search.value.trim().toLocaleLowerCase('fa')
  list.replaceChildren()
  const options=[...selected.options].filter(o=>!o.disabled && (o.value || !selected.required) && o.label.toLocaleLowerCase('fa').includes(q))
  for(const option of options){
    const node=document.createElement('button')
    node.type='button'
    node.className='choice-option button button--secondary'
    node.setAttribute('aria-pressed',String(option.value===selected.value))
    const icon=document.createElementNS('http://www.w3.org/2000/svg','svg')
    icon.setAttribute('class','icon')
    icon.setAttribute('aria-hidden','true')
    const use=document.createElementNS('http://www.w3.org/2000/svg','use')
    use.setAttribute('href','#icon-tools')
    icon.append(use)
    const label=document.createElement('span');label.textContent=option.label
    node.append(icon,label)
    node.onclick=()=>{
      const input=selected
      input.value=option.value
      input.dispatchEvent(new Event('input',{bubbles:true}))
      input.dispatchEvent(new Event('change',{bubbles:true}))
      input.syncChoice()
      close()
    }
    list.append(node)
  }
  if(!options.length){const p=document.createElement('p');p.className='muted';p.textContent='نتیجه‌ای یافت نشد.';list.append(p)}
}
search.oninput=render
export function choiceControl(input,title){
  const trigger=document.createElement('button')
  trigger.className='choice-trigger button button--secondary'
  trigger.type='button'
  trigger.setAttribute('aria-haspopup','dialog')
  trigger.setAttribute('aria-controls','choiceSheet')
  const label=document.createElement('span')
  const arrow=document.createElementNS('http://www.w3.org/2000/svg','svg')
  arrow.setAttribute('class','icon')
  arrow.setAttribute('aria-hidden','true')
  const use=document.createElementNS('http://www.w3.org/2000/svg','use')
  use.setAttribute('href','#icon-chevron')
  arrow.append(use)
  trigger.append(label,arrow)
  input.classList.add('choice-native')
  input.tabIndex=-1
  input.setAttribute('aria-hidden','true')
  if(input.parentElement.tagName==='LABEL'){
    const old=input.parentElement
    const field=document.createElement('div')
    field.className=old.className
    field.append(...old.childNodes)
    old.replaceWith(field)
  }
  input.before(trigger)
  input.choiceTrigger=trigger
  const sync=()=>{
    label.textContent=input.selectedOptions[0]?.label || title
    trigger.setAttribute('aria-label',title+'، '+label.textContent)
    trigger.disabled=input.disabled
  }
  input.syncChoice=sync
  input.addEventListener('change',sync)
  input.addEventListener('input',sync)
  trigger.onclick=()=>{
    selected=input
    $('choiceTitle').textContent=title
    search.value=''
    render()
    dialog.showModal()
    search.focus()
  }
  sync()
  return {sync}
}
