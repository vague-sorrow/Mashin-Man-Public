// Runs in the head before style.css so the chosen theme is applied on first paint.
(() => {
  const key = 'mashin-theme'
  const root = document.documentElement
  const modes = ['system', 'light', 'dark']
  const device = window.matchMedia?.('(prefers-color-scheme: dark)')
  const valid = value => modes.includes(value) ? value : 'system'
  let preference = 'system'
  try { preference = valid(localStorage.getItem(key)) } catch { /* Device preference remains in memory. */ }
  function render() {
    const theme = preference === 'system' ? (device?.matches ? 'dark' : 'light') : preference
    root.dataset.theme = theme
    root.dataset.themePreference = preference
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#0d1b20' : '#0f766e')
    const chosen = document.querySelector('#appearanceSettings input[value="' + preference + '"]')
    if (chosen) chosen.checked = true
  }
  function setPreference(value) {
    preference = valid(value)
    try { localStorage.setItem(key, preference) } catch { /* Theme still works for this document. */ }
    render()
  }
  render()
  if (device?.addEventListener) device.addEventListener('change', render)
  else device?.addListener?.(render)
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) {
      preference = valid(event.key === key ? event.newValue : null)
      render()
    }
  })
  function configureSettings() {
    const group = document.getElementById('appearanceSettings')
    if (!group) return
    group.addEventListener('change', event => {
      if (event.target.matches('input[name="appearanceTheme"]') && event.target.checked)
        setPreference(event.target.value)
    })
    render()
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', configureSettings, { once: true })
  else configureSettings()
})()
