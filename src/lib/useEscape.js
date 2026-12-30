import { useEffect, useRef } from 'react'

// Everything currently open that Esc should close, oldest first.
const stack = []

function onKeyDown(e) {
  // A field or an inner popup that already dealt with Esc marks it handled.
  if (e.key !== 'Escape' || e.defaultPrevented || !stack.length) return
  e.preventDefault()
  e.stopPropagation()   // don't also close the sidebar, clear a selection, …
  stack[stack.length - 1].current?.()
}

/** While `open`, Esc calls `onClose`. If several things are open, only the one
 *  opened last closes. */
export function useEscape(open, onClose) {
  const latest = useRef(onClose)
  useEffect(() => { latest.current = onClose })
  useEffect(() => {
    if (!open) return
    if (!stack.length) document.addEventListener('keydown', onKeyDown)
    stack.push(latest)
    return () => {
      stack.splice(stack.indexOf(latest), 1)
      if (!stack.length) document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])
}
