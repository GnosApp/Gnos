import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { MousePointer2, Highlighter, StickyNote, Type, Pen, Eraser, ImagePlus } from 'lucide-react'

const TOOLS = [
  { key: 'select',    icon: MousePointer2, label: 'Select' },
  { key: 'highlight', icon: Highlighter,   label: 'Highlight' },
  { key: 'note',      icon: StickyNote,    label: 'Note' },
  { key: 'textbox',   icon: Type,          label: 'Text' },
  { key: 'pen',       icon: Pen,           label: 'Pen' },
  { key: 'image',     icon: ImagePlus,     label: 'Image' },
  { key: 'eraser',    icon: Eraser,        label: 'Eraser' },
]
const NEEDS_COLOR = new Set(['highlight', 'note', 'textbox', 'pen'])

// One button, titlebar-budget-friendly: click toggles a horizontal strip of
// all six tools open/closed so any tool is one tap away. The strip is
// `position: fixed`, anchored off the trigger's own rect at open time, so it
// escapes the quick-access strip's width cap (~250px, see
// project_titlebar_zones memory) without widening it.
//
// BUG FIXED HERE ("cycle button should just be a toggle and choose"): this
// used to cycle to the next tool on a plain click and only open the strip on
// a 320ms press-and-hold — click-to-choose-directly wasn't available at all
// without first discovering the hold gesture. Click now always just
// opens/closes the strip; every tool pick is explicit.
//
// The strip stays open across tool picks — picking a tool only selects it,
// it doesn't close the strip. It closes exactly one way: click the trigger
// again. No outside-click auto-close either — deliberate, so lining up
// several tool/color changes in a row doesn't mean re-opening it each time.
export default function PdfToolPicker({ tool, setTool, toolColor, setToolColor, colors }) {
  const [expanded, setExpanded] = useState(false)
  const [anchor, setAnchor] = useState(null)
  const btnRef = useRef()

  const current = TOOLS.find(t => t.key === tool) || TOOLS[0]
  const CurrentIcon = current.icon

  function toggleFlyout() {
    if (expanded) { setExpanded(false); return }
    const r = btnRef.current?.getBoundingClientRect()
    // Centered under the trigger, not left-aligned to it — left-aligning put
    // the strip mostly off the right edge of the window when the trigger
    // sits this far right in the titlebar. Clamped so a trigger near either
    // edge still keeps the ~240px-wide strip fully on screen.
    if (r) {
      const halfWidth = 130
      const center = Math.min(window.innerWidth - halfWidth - 8, Math.max(halfWidth + 8, r.left + r.width / 2))
      setAnchor({ left: center, top: r.bottom + 6 })
    }
    setExpanded(true)
  }

  return (
    <>
      <button
        ref={btnRef}
        className={`gnos-settings-btn pdf-tool-trigger${tool !== 'select' ? ' active' : ''}`}
        title={`${current.label} — click to choose a tool`}
        onClick={toggleFlyout}
        // Held in its own :hover look for as long as the flyout is open —
        // "stay hovered until toggled off," not just while the pointer is
        // physically over the button. Inline, not a CSS class, so it wins
        // over `.gnos-settings-btn.active`'s own accent-colored look too
        // (this trigger stays in the plain-hover style regardless of
        // whether the current tool happens to be non-'select').
        style={expanded ? { background: 'var(--surfaceAlt)', borderColor: 'var(--border)', color: 'var(--text)' } : undefined}
      >
        <CurrentIcon size={14} strokeWidth={1.3} />
      </button>

      {expanded && anchor && createPortal(
        <div className="pdf-tool-flyout" style={{
          position: 'fixed', left: anchor.left, top: anchor.top, transform: 'translateX(-50%)', zIndex: 9999,
          display: 'flex', flexDirection: 'column', gap: 6, padding: 6,
          background: 'color-mix(in srgb, var(--surfaceAlt) 78%, transparent)',
          backdropFilter: 'blur(14px)', WebkitBackdropFilter: 'blur(14px)',
          border: 'none', borderRadius: 10,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {TOOLS.map(t => {
              const Icon = t.icon
              return (
                <button key={t.key} title={t.label}
                  className={`gnos-settings-btn${tool === t.key ? ' active' : ''}`}
                  onClick={() => setTool(t.key)}>
                  <Icon size={14} strokeWidth={1.3} />
                </button>
              )
            })}
          </div>
          {/* Colors live under the tool row, not squeezed alongside it — a
              second row only appears once a color-bearing tool is active. */}
          {NEEDS_COLOR.has(tool) && (
            <>
              <div style={{ height:1, background:'var(--border)' }} />
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '2px 0' }}>
                {Object.entries(colors).map(([key, hex]) => (
                  <button key={key} title={key} onClick={() => setToolColor(key)} style={{
                    width:16, height:16, borderRadius:'50%', background:hex, padding:0, cursor:'pointer',
                    border: toolColor === key ? '2px solid var(--text)' : '1px solid rgba(0,0,0,0.2)',
                  }} />
                ))}
              </div>
            </>
          )}
        </div>,
        document.body
      )}
    </>
  )
}
