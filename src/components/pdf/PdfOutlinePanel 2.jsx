import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'

// Bookmarks / table-of-contents panel, from the PDF's own outline
// (pdf.getOutline()) when it has one. Header is fixed; closing is the
// titlebar toggle button only (no in-panel X) — click it again to close.
export default function PdfOutlinePanel({ pdf, onJump }) {
  const [items, setItems] = useState(null) // null = loading, [] = none

  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        const outline = await pdf.getOutline()
        if (cancelled) return
        setItems(outline || [])
      } catch { if (!cancelled) setItems([]) }
    }
    load()
    return () => { cancelled = true }
  }, [pdf])

  async function jump(item) {
    try {
      let dest = item.dest
      if (typeof dest === 'string') dest = await pdf.getDestination(dest)
      if (!dest) return
      const srcIndex = await pdf.getPageIndex(dest[0])
      onJump(srcIndex)
    } catch { /* unresolvable dest — ignore */ }
  }

  return (
    <aside style={{
      width: 240, flexShrink: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden',
      background: 'var(--surface)', borderRight: '1px solid var(--border)',
      borderTopRightRadius: 12, borderBottomRightRadius: 12,
    }}>
      <div style={{ padding: '10px 10px 8px' }}>
        <span style={{
          display: 'inline-block', fontSize: 11, fontWeight: 700, color: 'var(--accent)',
          background: 'var(--accentSoft, rgba(74,163,255,0.16))', borderRadius: 5, padding: '2px 8px',
          textTransform: 'uppercase', letterSpacing: 0.4,
        }}>Bookmarks</span>
      </div>
      <div style={{ flex: 1, overflowY: 'auto', padding: '0 4px 8px' }}>
        {items === null && <div style={{ padding: '4px 10px', fontSize: 12, color: 'var(--textDim)' }}>Loading…</div>}
        {items?.length === 0 && <div style={{ padding: '4px 10px', fontSize: 12, color: 'var(--textDim)' }}>This PDF has no bookmarks.</div>}
        {items?.map((item, i) => <OutlineNode key={i} item={item} depth={0} onJump={jump} />)}
      </div>
    </aside>
  )
}

function OutlineNode({ item, depth, onJump }) {
  const [open, setOpen] = useState(true)
  const hasKids = item.items && item.items.length > 0
  return (
    <div>
      <div
        onClick={() => onJump(item)}
        style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '4px 10px', paddingLeft: 10 + depth * 14,
          cursor: 'pointer', fontSize: 12, color: 'var(--text)', borderRadius: 5 }}
      >
        {hasKids
          ? <ChevronRight size={11} style={{ flexShrink: 0, transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 0.1s' }}
              onClick={e => { e.stopPropagation(); setOpen(o => !o) }} />
          : <span style={{ width: 11, flexShrink: 0 }} />
        }
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.title}</span>
      </div>
      {hasKids && open && item.items.map((child, i) => <OutlineNode key={i} item={child} depth={depth + 1} onJump={onJump} />)}
    </div>
  )
}
