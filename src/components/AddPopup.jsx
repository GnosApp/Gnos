import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Archive, Book, Layers, Link as LinkIcon, Music, NotebookText, SquarePen } from 'lucide-react'
import useAppStore from '@/store/useAppStore'
import { useEscape } from '@/lib/useEscape'

// ─────────────────────────────────────────────────────────────────────────────
// AddPopup — the ONE "create new" popup for the whole app. Pass 2 of the
// popup/dropdown revamp (PLAN_POPUP_REVAMP.md): unifies what used to be
// three implementations — SidebarAddPopup (SideNav.jsx), AddPopup +
// LibContextMenu (LibraryView.jsx, the latter a mislabeled duplicate of the
// former found during Pass 1) — each with its own slightly-different choice
// list (SidebarAddPopup was missing "Open File…" entirely; icon choice for
// Audiobook disagreed — Volume2 vs Music; header text disagreed — "Add to
// Library" vs "Add"; icons were muted-gray in one, accent-tinted in the
// other two) and its own CSS (`.add-choice-*`, now harmonized with
// ContextMenu's `.context-menu` chrome so both popup families share one
// visual language, per Pass 1's stated rationale).
//
// Same callback-props shape everywhere — each caller supplies its own
// creation logic (SideNav.jsx's closes the sidebar afterward, LibraryView's
// doesn't) exactly like ContextMenu's `items` are caller-supplied.
//
// `variant`:
//   - 'up'     — absolute, opens upward-right (sidebar footer + button,
//                which sits at the bottom of the screen)
//   - 'down'   — absolute, opens downward-right (a header/toolbar + button)
//   - 'fixed'  — position:fixed at {x,y}, viewport-clamped (right-click)
//   - 'sheet'  — position:relative (mobile bottom-sheet embedding)
//   - 'center' — position:fixed, centered in the viewport (used when there's
//                no natural trigger element to anchor to — e.g. the
//                empty-library "+" or a menu-bar/keyboard "Add" command)
// ─────────────────────────────────────────────────────────────────────────────
export function AddPopup({
  onClose, onAddBook, onAddAudio, onNewNotebook, onNewSketchbook, onNewFlashcardDeck, onNewCollection, onOpenFile,
  variant = 'down', x, y,
}) {
  const ref = useRef()
  useEscape(true, onClose)
  // 'up' only: two-phase render. SideNav's footer (this variant's one call
  // site) sits inside `.sidenav-panel`, which has `overflow: hidden` AND
  // `will-change: transform` — the same trap ContextMenu.jsx was explicitly
  // portaled to document.body to escape (see that file's own comment).
  // `will-change: transform` creates a containing block for `position:fixed`
  // too, not just `absolute`, so switching this variant to `fixed` alone
  // doesn't escape the clip — it has to actually portal. But portaling loses
  // the CSS `right: 0`-against-trigger anchoring 'up' relies on, so phase 1
  // renders normally (invisible) just long enough to measure the trigger's
  // real screen position via `ref.current.parentElement`, then phase 2
  // portals to <body> at that fixed position.
  const [upPos, setUpPos] = useState(null) // {left, bottom} | null while measuring
  useLayoutEffect(() => {
    if (variant !== 'up' || !ref.current) return
    const anchor = ref.current.parentElement.getBoundingClientRect()
    setUpPos({ left: anchor.left, bottom: window.innerHeight - anchor.top + 6 })
  }, [variant])

  useEffect(() => {
    const h = e => { if (ref.current && !ref.current.contains(e.target)) onClose() }
    setTimeout(() => document.addEventListener('mousedown', h), 0)
    return () => document.removeEventListener('mousedown', h)
  }, [onClose])

  useLayoutEffect(() => {
    if (!ref.current) return
    const el = ref.current
    if (variant === 'fixed') {
      const { offsetWidth: w, offsetHeight: h } = el
      el.style.left = Math.max(8, Math.min(x, window.innerWidth - w - 8)) + 'px'
      el.style.top  = Math.max(60, Math.min(y, window.innerHeight - h - 8)) + 'px'
      return
    }
    // 'down' anchors via `right: 0` against its trigger's own offset parent,
    // not the viewport — fine for a titlebar chip near the right edge, but
    // the "+ Add" button is user-draggable into the titlebar's LEFT zone
    // (per the customizable-titlebar feature), where `right: 0` can push
    // this 200px+-wide popup off the left edge with nothing to stop it.
    // ('up' is excluded here — once portaled+fixed via upPos above, it's
    // positioned in viewport coordinates directly, this clamp doesn't apply
    // to it and isn't needed since its one call site is a fixed sidebar
    // width that always fits.) Measure the rendered rect and, only if it
    // actually overflows, override with an explicit `left` clamped to the
    // viewport — same 8px margin ContextMenu.jsx uses.
    if (variant === 'down') {
      const rect = el.getBoundingClientRect()
      if (rect.left < 8) {
        el.style.right = 'auto'
        el.style.left = '8px'
      } else if (rect.right > window.innerWidth - 8) {
        el.style.right = 'auto'
        el.style.left = Math.max(8, window.innerWidth - rect.width - 8) + 'px'
      }
    }
  }, [variant, x, y])

  const choices = [
    { icon: <Book size={16} strokeWidth={1.5} />, label: 'Book', sub: 'EPUB · PDF', action: onAddBook },
    { icon: <Music size={16} strokeWidth={1.5} />, label: 'Audiobook', sub: 'MP3 · M4B · FLAC', action: onAddAudio },
    { icon: <NotebookText size={16} strokeWidth={1.5} />, label: 'Notebook', sub: 'Markdown · live preview', action: onNewNotebook },
    { icon: <SquarePen size={16} strokeWidth={1.5} />, label: 'Sketchbook', sub: 'Excalidraw canvas', action: onNewSketchbook },
    { icon: <Layers size={16} strokeWidth={1.5} />, label: 'Flashcards', sub: 'Spaced repetition', action: onNewFlashcardDeck },
    { icon: <Archive size={16} strokeWidth={1.5} />, label: 'Collection', sub: 'Group items', action: onNewCollection },
  ]

  const posStyle = {
    // Phase 1 (upPos still null): render off-screen-but-in-flow so the
    // measurement effect above can read the trigger's real position without
    // a flash at the wrong spot. Phase 2: real viewport-fixed coordinates.
    up:     upPos ? { position: 'fixed', left: upPos.left, bottom: upPos.bottom } : { position: 'absolute', bottom: 40, right: 0, visibility: 'hidden' },
    down:   { position: 'absolute', top: 'calc(100% + 6px)', right: 0 },
    fixed:  { position: 'fixed', left: x, top: y },
    sheet:  { position: 'relative' },
    center: { position: 'fixed', left: '50%', top: '50%', transform: 'translate(-50%, -50%)' },
  }[variant]

  const menu = (
    <div ref={ref} className="context-menu" style={{ ...posStyle, minWidth: 200, padding: '4px 4px 3px' }}
      onClick={e => e.stopPropagation()}
    >
      <div className="add-choice-header">Add</div>
      {choices.map(({ icon, label, sub, action }) => (
        <button key={label} className="add-choice-btn" onClick={() => { action?.(); onClose() }}>
          {icon}
          <div>
            <div className="add-choice-label">{label}</div>
            {sub && <div className="add-choice-sub">{sub}</div>}
          </div>
        </button>
      ))}
      <div className="ctx-divider" />
      <button className="add-choice-btn" onClick={() => { (onOpenFile || (() => useAppStore.getState().openExternalFile()))(); onClose() }}>
        <LinkIcon size={16} strokeWidth={1.5} />
        <div className="add-choice-label">Open File…</div>
      </button>
    </div>
  )

  // Only 'up' portals (see the trap explained above the measurement effect);
  // every other variant keeps its original in-flow render unchanged.
  return variant === 'up' && upPos ? createPortal(menu, document.body) : menu
}
