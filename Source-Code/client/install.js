// Progressive enhancement: the browser controls availability and completion.
export function initInstall() {
  const card = document.getElementById('landingInstall')
  const button = document.getElementById('installApp')
  const help = document.getElementById('installHelp')
  const standalone = window.matchMedia('(display-mode: standalone)')
  let deferred, installed = false, requesting = false
  const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const instructions = isIos
    ? 'صفحه را در Safari باز کنید، دکمهٔ اشتراک‌گذاری را بزنید و «افزودن به صفحهٔ اصلی» (Add to Home Screen) را انتخاب کنید.'
    : 'از منوی مرورگر، «نصب برنامه» (Install app) یا «افزودن به صفحهٔ اصلی» را انتخاب کنید. اگر گزینه‌ای نیست، نصب در این مرورگر در دسترس نیست.'
  function render() {
    card.hidden = installed || standalone.matches || navigator.standalone === true
    button.disabled = requesting
  }
  function showHelp(visible) {
    help.hidden = !visible
    help.textContent = visible ? instructions : ''
    button.setAttribute('aria-expanded', String(visible))
  }
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault()
    if (installed) return
    deferred = event
    showHelp(false)
    render()
  })
  window.addEventListener('appinstalled', () => {
    installed = true
    deferred = null
    showHelp(false)
    render()
  })
  if (standalone.addEventListener) standalone.addEventListener('change', render)
  else standalone.addListener?.(render)
  button.addEventListener('click', async () => {
    if (requesting || card.hidden) return
    if (!deferred) {
      showHelp(help.hidden)
      return
    }
    // A captured prompt is single-use, and must only run from a user gesture.
    const prompt = deferred
    deferred = null
    requesting = true
    showHelp(false)
    render()
    try {
      await prompt.prompt()
      const choice = await prompt.userChoice
      if (choice?.outcome === 'accepted') installed = true
    } catch {
      if (!installed) showHelp(true)
    } finally {
      requesting = false
      render()
    }
  })
  render()
}
