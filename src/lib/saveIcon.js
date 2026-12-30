// The titlebar save mark. Notes and sketches share it, and in split view each
// pane has its own, so it is addressed by element id.
const timers = new Map()

/** state: 'saving' (ring appears), 'saved' (tick, then fades), 'failed' (hidden —
 *  the view shows its own message, and no tick may suggest the work is safe). */
export function setSaveIcon(id, state) {
  const el = document.getElementById(id || 'nb-save-icon')
  if (!el) return
  if (state === 'saving') {
    if (el.classList.contains('vis')) return
    el.classList.remove('anim', 'closing'); void el.offsetWidth
    el.classList.add('vis')
    return
  }
  clearTimeout(timers.get(el.id))
  el.classList.remove('anim', 'vis', 'closing')
  if (state === 'failed') return
  void el.offsetWidth
  el.classList.add('anim', 'vis')
  timers.set(el.id, setTimeout(() => {
    el.classList.remove('anim')
    el.classList.add('closing')
    timers.set(el.id, setTimeout(() => el.classList.remove('vis', 'closing'), 450))
  }, 600))
}
