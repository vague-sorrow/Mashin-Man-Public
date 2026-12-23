import { byId as $, action, ask, message } from './view.js'

export function picker() {
  const input = $('receiptImage')
  const preview = $('receiptPreview')
  const image = preview.querySelector('img')
  action('replaceReceipt').onclick = ()=>input.click()
  action('removeReceipt').onclick = ()=>ask('عکس انتخاب‌شده کنار گذاشته شود؟',clear)
  let generation = 0
  let file
  function clear() {
    generation++
    input.value = ''
    file = null
    preview.hidden = true
    image.removeAttribute('src')
    message($('receiptError'),'')
  }
  input.onchange = async ()=>{
    const id = ++generation
    const candidate = input.files[0]
    file = null
    preview.hidden = true
    if (!candidate) return
    if (!input.accept.split(',').includes(candidate.type) || candidate.size>2097152) {
      clear()
      message($('receiptError'),'فقط JPEG، PNG یا WebP تا ۲ مگابایت مجاز است.')
      return
    }
    try {
      await display(candidate,image)
      if (id!==generation) return
      file = candidate
      preview.hidden = false
      message($('receiptError'),'')
    } catch {
      if (id===generation) {
        clear()
        message($('receiptError'),'عکس قابل خواندن نیست.')
      }
    }
  }
  return {
    clear,
    get file() { return file },
    get processing() { return !!input.files.length && !file },
  }
}

export function receipt(api, service, method, file, signal) {
  const headers = method==='GET' ? {} : {'X-Expected-Receipt-Version':String(service.receiptVersion)}
  return api('services/'+service.id+'/receipt',method,file,{headers,signal})
}

export async function display(blob,image) {
  const url = URL.createObjectURL(blob)
  try {
    image.src = url
    await image.decode()
  } finally { URL.revokeObjectURL(url) }
}
