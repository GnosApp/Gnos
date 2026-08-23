import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronRight, Check } from 'lucide-react'

// ─────────────────────────────────────────────────────────────────────────────
// ContextMenu — the ONE right-click / dots-menu component for the whole app.
// Pass 1 of the popup/dropdown revamp (PLAN_POPUP_REVAMP.md): unifies what
// used to be three near-identical implementations (SideNavCtxMenu in
// SideNav.jsx, ContextMenu + CtxSubmenu in LibraryView.jsx) into one shared
// component so every menu in the app looks and behaves the same, and the
// next passes (add-popups, settings, edit modals, dropdowns) have a real
// baseline to borrow from.
//
// Item shape: { label, icon?: rawSvgPathString, iconNode?: ReactNode,
//   action?, danger?, disabled?, submenu?: [{ label, action, checked?,
//   iconNode? }] } — or { divider: true } in place of a row, in either the
// top-level list or a submenu. `icon` is a raw `<path>`-only SVG fragment
// (the app-wide convention for menu icons — see project_lucide_icons
// memory) rendered at a fixed 14px/1 stroke so every menu reads as one icon
// system regardless of which view built the items. `iconNode` is the
// escape hatch for a caller that already has a real element to show
// instead (e.g. collection rows via CollectionFace, which can be an emoji,
// a lucide icon, or a color dot depending on the collection) — takes
// priority over `icon` when both are given. A submenu entry whose label
// starts with "#" renders as a color swatch instead of text; one with
// `checked: true` gets a trailing check mark (e.g. "already in this
// collection").
//
// Keyboard: Up/Down moves the highlighted row (wraps, skips disabled),
// Enter activates it (or opens its submenu), Right opens a submenu, Left/
// Escape closes the nearest open layer.
// ─────────────────────────────────────────────────────────────────────────────
export function ContextMenu({ x, y, items, onClose }) {
  const ref = useRef()
  const rowRefs = useRef([]) // row DOM nodes, indexed by item — submenu anchor points
  const [openSub, setOpenSub] = useState(null) // index of the item whose submenu is open
  const [activeIdx, setActiveIdx] = useState(-1)

  useEffect(() => {
    const h = e => { if (ref.current && !ref.current.contains(e.target)) onClose() }
    setTimeout(() => document.addEventListener('mousedown', h), 0)
    return () => document.removeEventListener('mousedown', h)
  }, [onClose])

  useLayoutEffect(() => {
    if (!ref.current) return
    const el = ref.current
    const { offsetWidth: w, offsetHeight: h } = el
    el.style.left = Math.max(8, Math.min(x, window.innerWidth - w - 8)) + 'px'
    el.style.top  = Math.max(60, Math.min(y, window.innerHeight - h - 8)) + 'px'
  }, [x, y])

  function enabledIndices() {
    return items.reduce((acc, it, i) => { if (!it.disabled && !it.divider) acc.push(i); return acc }, [])
  }
  function move(delta) {
    const en = enabledIndices()
    if (!en.length) return
    const pos = en.indexOf(activeIdx)
    const next = pos === -1 ? (delta > 0 ? en[0] : en[en.length - 1]) : en[(pos + delta + en.length) % en.length]
    setActiveIdx(next)
    setOpenSub(null)
  }
  function activate(i) {
    const item = items[i]
    if (!item || item.disabled) return
    if (item.submenu) setOpenSub(i)
    else { item.action?.(); onClose() }
  }
  function onKeyDown(e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1) }
    else if (e.key === 'ArrowRight') { e.preventDefault(); if (activeIdx !== -1 && items[activeIdx]?.submenu) setOpenSub(activeIdx) }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); setOpenSub(null) }
    else if (e.key === 'Enter') { e.preventDefault(); if (activeIdx !== -1) activate(activeIdx) }
    else if (e.key === 'Escape') { e.preventDefault(); onClose() }
  }

  // Portaled to <body> so a `position: fixed` menu always escapes any
  // ancestor that traps it in a local stacking context (e.g. SideNav's
  // `.sidenav-panel` has `will-change: transform`, which was pinning
  // right-click menus opened from inside it behind the rest of the app
  // regardless of z-index).
  return createPortal(
    <div ref={ref} className="context-menu" role="menu" tabIndex={-1} onKeyDown={onKeyDown}
      style={{ position: 'fixed', left: x, top: y }}
    >
      {items.map((item, i) => item.divider ? (
        <div key={i} className="ctx-divider" />
      ) : (
        <div key={i} ref={el => { rowRefs.current[i] = el }} style={{ position: 'relative' }}
          onMouseEnter={() => { setActiveIdx(i); if (item.submenu) setOpenSub(i) }}
          onMouseLeave={() => { if (item.submenu) setOpenSub(null) }}
        >
          <button
            role="menuitem"
            className={`ctx-item${item.danger ? ' danger' : ''}${activeIdx === i ? ' ctx-item-active' : ''}`}
            disabled={item.disabled}
            onClick={() => activate(i)}
          >
            {item.iconNode ? (
              <span className="ctx-item-icon">{item.iconNode}</span>
            ) : item.icon && (
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" className="ctx-item-icon"
                dangerouslySetInnerHTML={{ __html: item.icon }} />
            )}
            <span className="ctx-item-label">{item.label}</span>
            {item.submenu && <ChevronRight size={11} strokeWidth={1.5} className="ctx-item-chevron" />}
          </button>
          {item.submenu && openSub === i && (
            <CtxSubmenu submenu={item.submenu} onClose={onClose} rowRefs={rowRefs} rowIdx={i} />
          )}
        </div>
      ))}
    </div>,
    document.body
  )
}

// Portaled to <body> (its own top-level sibling of the parent menu, not a
// DOM child) so its backdrop-filter samples real page content instead of
// the parent .context-menu's already-translucent pixels — nesting inside
// the parent compounded the two blurs into a flat, over-transparent look
// that never actually read as frosted glass. Position is computed from the
// hovered row's rect (rowRefs/rowIdx — there's no longer a CSS-relative
// parent to anchor `left: 100%` against) rather than laid out in-flow. The
// row node is read from the ref inside this effect, not during render.
function CtxSubmenu({ submenu, onClose, rowRefs, rowIdx }) {
  const ref = useRef()
  useLayoutEffect(() => {
    const el = ref.current
    const anchorEl = rowRefs.current[rowIdx]
    if (!el || !anchorEl) return
    const anchorRect = anchorEl.getBoundingClientRect()
    const margin = 8
    el.style.maxHeight = ''; el.style.overflowY = ''
    let left = anchorRect.right - 4
    let top = anchorRect.top - 4
    el.style.left = left + 'px'
    el.style.top = top + 'px'
    let r = el.getBoundingClientRect()
    // Flip to the anchor row's left edge if it would overflow the right side.
    if (r.right > window.innerWidth - margin) {
      left = anchorRect.left - r.width + 4
      el.style.left = left + 'px'
      r = el.getBoundingClientRect()
    }
    // Taller than the viewport: pin near the top and let it scroll. Otherwise
    // just nudge it up by however much it overflows the bottom.
    if (r.height > window.innerHeight - 2 * margin) {
      el.style.top = margin + 'px'
      el.style.maxHeight = (window.innerHeight - 2 * margin) + 'px'
      el.style.overflowY = 'auto'
    } else if (r.bottom > window.innerHeight - margin) {
      el.style.top = (window.innerHeight - margin - r.height) + 'px'
    }
  }, [rowRefs, rowIdx])
  return createPortal(
    <div ref={ref} className="context-menu ctx-submenu" role="menu" style={{ position: 'fixed' }}>
      {submenu.map((sub, j) => {
        if (sub.divider) return <div key={j} className="ctx-divider" />
        const isSwatch = sub.label?.startsWith('#')
        return (
          <button key={j} role="menuitem" className="ctx-item"
            onClick={() => { sub.action(); onClose() }}>
            {sub.iconNode ? (
              <span className="ctx-item-icon">{sub.iconNode}</span>
            ) : isSwatch && <span className="ctx-item-swatch" style={{ background: sub.label }} />}
            <span className="ctx-item-label">{isSwatch ? '' : sub.label}</span>
            {sub.checked && <Check size={12} strokeWidth={2} className="ctx-item-chevron" />}
          </button>
        )
      })}
      {submenu.length === 0 && (
        <div className="ctx-item-empty">No collections</div>
      )}
    </div>,
    document.body
  )
}
