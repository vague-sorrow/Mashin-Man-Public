import { fa } from './domain.js'
import { action, byId as $, message, element, stamp } from './view.js'

export function summary(service, prices, location) {
  const lines = ['ماشین من',stamp(service)]
  if (location && service.serviceLocation) lines.push(service.serviceLocation)
  for (const part of service.parts) {
    lines.push([part.displayName,part.brand].filter(Boolean).join(' · '))
    const due = part.dueKm == null ? 'موعد ثبت نشده':'موعد بعدی '+fa(part.dueKm)+' کیلومتر'
    lines.push(prices && part.price!=null ? due+' · '+fa(part.price)+' تومان' : due)
  }
  return lines
}

export async function png(service, prices, location) {
  const canvas = element('canvas')
  canvas.width = 1080
  const context = canvas.getContext('2d')
  const font = '36px Vazirmatn, sans-serif'
  await document.fonts.load(font,'ماشین من')
  await document.fonts.ready
  context.font = font
  const lines = []
  for (const text of summary(service,prices,location)) {
    let line = ''
    for (const word of text.split(/(\s+)/)) {
      if (context.measureText(line+word).width>950) {
        if (line) lines.push(line)
        line = ''
      }
      for (const char of word) {
        if (context.measureText(line+char).width>950) {
          lines.push(line)
          line = ''
        }
        line += char
      }
    }
    lines.push(line)
  }
  canvas.height = 100+lines.length*64
  context.font = font
  context.direction = 'rtl'
  context.textAlign = 'right'
  context.fillStyle = '#fff'
  context.fillRect(0,0,canvas.width,canvas.height)
  context.fillStyle = '#0F766E'
  context.fillRect(0,0,canvas.width,120)
  lines.forEach((line,i)=>{
    context.fillStyle = i===0?'white':'#142D34'
    context.fillText(line,1020,80+i*64)
  })
  return canvas.toDataURL('image/png')
}

export function share(service) {
  const dialog = $('shareDialog')
  const preview = $('sharePreview')
  const download = action('downloadShare')
  const native = action('nativeShare')
  const price = $('sharePrices')
  const location = $('shareLocation')
  let version = 0
  let file
  async function render() {
    const id = ++version
    preview.hidden = native.hidden = download.disabled = true
    message($('shareStatus'),'در حال ساخت تصویر…')
    try {
      const src = await png(service,price.checked,location.checked)
      if (src==='data:,') throw Error()
      const blob = await (await fetch(src)).blob()
      if (id!==version || !dialog.open) return
      file = new File([blob],'mashin-man.png',{type:'image/png'})
      preview.src = src
      preview.hidden = download.disabled = false
      native.hidden = !navigator.canShare?.({files:[file]})
      message($('shareStatus'),'')
    } catch { message($('shareStatus'),'ساخت تصویر ممکن نشد.') }
  }
  download.onclick = ()=>{
    const a = element('a')
    a.download = file.name
    a.href = preview.src
    a.click()
  }
  native.onclick = ()=>navigator.share({files:[file]}).catch(e=>{
    if (e.name!=='AbortError') message($('shareStatus'),'اشتراک‌گذاری ممکن نشد.')
  })
  dialog.onclose = ()=>{
    version++
    preview.removeAttribute('src')
    file = null
    price.onchange = location.onchange = null
  }
  price.checked = location.checked = false
  price.onchange = location.onchange = render
  dialog.showModal()
  render()
}
