// A small notice for when the 3D view cannot run (so the player is told why they are looking at
// the old 2D map, instead of wondering). Dismissible, with a way to retry or stay on 2D.

export function showRendererNotice(message: string): void {
  if (document.getElementById('renderer-notice')) return
  const el = document.createElement('div')
  el.id = 'renderer-notice'
  el.setAttribute('role', 'status')
  el.style.cssText =
    'position:fixed;left:8px;right:8px;bottom:calc(var(--nav-h, 0px) + 8px);z-index:3000;max-width:560px;padding:10px 12px;' +
    'background:rgba(34,24,14,.97);border:1px solid #8a6a35;color:#e9dcbd;font:13px/1.35 Georgia,serif;border-radius:3px;' +
    'box-shadow:0 6px 18px rgba(0,0,0,.5);display:flex;gap:10px;align-items:flex-start'
  const text = document.createElement('div')
  text.style.flex = '1'
  text.textContent = message
  const close = document.createElement('button')
  close.type = 'button'
  close.textContent = '✕'
  close.setAttribute('aria-label', 'Dismiss')
  close.style.cssText = 'border:0;background:transparent;color:#e9dcbd;font-size:16px;cursor:pointer;padding:0 4px'
  close.addEventListener('click', () => el.remove())
  el.append(text, close)
  document.body.appendChild(el)
}
