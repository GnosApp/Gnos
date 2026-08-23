import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'

// Full-document text search — extracts each original page's text lazily
// (cached across searches within one session) and lists matches with a
// snippet. Jump targets are ORIGINAL page indices (srcIndex); PdfView
// resolves them to the current sheet position.
export default function PdfSearchPanel({ pdf, numSrcPages, onJump, onClose }) {
  const [query, setQuery]   = useState('')
  const [matches, setMatches] = useState([])
  const [activeIdx, setActiveIdx] = useState(-1)
  const [searching, setSearching] = useState(false)
  const cacheRef = useRef({}) // srcIndex -> lowercased page text
  const runId = useRef(0)
  const inputRef = useRef()
  const panelRef = useRef(null)

  useEffect(() => { inputRef.current?.focus() }, [])

  // Click-away closes the panel — no X button.
  useEffect(() => {
    const h = e => { if (!panelRef.current?.contains(e.target)) onClose?.() }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [onClose])

  useEffect(() => {
    const q = query.trim().toLowerCase()
    const myRun = ++runId.current
    let cancelled = false

    if (!q) {
      // Defer — setState synchronously inside an effect body (outside a
      // callback) is a footgun the hooks lint rejects even for a plain clear.
      queueMicrotask(() => { if (!cancelled && runId.current === myRun) { setMatches([]); setActiveIdx(-1) } })
      return () => { cancelled = true }
    }
    async function run() {
      setSearching(true)
      const found = []
      for (let i = 0; i < numSrcPages; i++) {
        if (cancelled || runId.current !== myRun) return
        let text = cacheRef.current[i]
        if (text === undefined) {
          try {
            const page = await pdf.getPage(i + 1)
            const content = await page.getTextContent()
            text = content.items.map(it => it.str).join(' ')
          } catch { text = '' }
          cacheRef.current[i] = text
        }
        const lower = text.toLowerCase()
        let from = 0
        while (true) {
          const at = lower.indexOf(q, from)
          if (at < 0) break
          const start = Math.max(0, at - 24)
          const snippet = (start > 0 ? '…' : '') + text.slice(start, at + q.length + 24) + (at + q.length + 24 < text.length ? '…' : '')
          found.push({ srcIndex: i, snippet })
          from = at + q.length
          if (found.length > 400) break // runaway guard on pathological queries
        }
        if (i % 6 === 0) await new Promise(r => setTimeout(r, 0)) // yield to keep UI responsive
      }
      if (!cancelled && runId.current === myRun) {
        setMatches(found)
        setActiveIdx(found.length ? 0 : -1)
        setSearching(false)
        if (found.length) onJump(found[0].srcIndex)
      }
    }
    run()
    return () => { cancelled = true }
  }, [query, pdf, numSrcPages, onJump])

  function go(delta) {
    if (!matches.length) return
    const next = ((activeIdx + delta) % matches.length + matches.length) % matches.length
    setActiveIdx(next)
    onJump(matches[next].srcIndex)
  }

  return (
    <div ref={panelRef} style={{
      position: 'absolute', top: 8, right: 8, zIndex: 20, width: 320, maxHeight: '70%',
      display: 'flex', flexDirection: 'column',
      background: 'color-mix(in srgb, var(--surfaceAlt) 78%, transparent)',
      backdropFilter: 'blur(14px)', WebkitBackdropFilter: 'blur(14px)',
      border: 'none', borderRadius: 10,
      overflow: 'hidden',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '8px 8px 8px 12px', borderBottom: matches.length ? '1px solid var(--border)' : 'none' }}>
        <input
          ref={inputRef}
          value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') go(e.shiftKey ? -1 : 1); if (e.key === 'Escape') onClose() }}
          placeholder="Search document…"
          style={{ flex: 1, background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', fontSize: 12, padding: '5px 8px', outline: 'none' }}
        />
        <span style={{ fontSize: 10.5, color: 'var(--textDim)', minWidth: 44, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
          {searching ? '…' : matches.length ? `${activeIdx + 1}/${matches.length}` : query ? '0/0' : ''}
        </span>
        <IconBtn title="Previous match" onClick={() => go(-1)}><ChevronUp size={13} strokeWidth={1.3} /></IconBtn>
        <IconBtn title="Next match" onClick={() => go(1)}><ChevronDown size={13} strokeWidth={1.3} /></IconBtn>
      </div>
      {matches.length > 0 && (
        <div style={{ overflowY: 'auto', padding: '4px 0' }}>
          {matches.map((m, i) => {
            const active = i === activeIdx
            return (
              <div key={i} onClick={() => { setActiveIdx(i); onJump(m.srcIndex) }}
                style={{ padding: '6px 12px', cursor: 'pointer', fontSize: 11.5, lineHeight: 1.4,
                  background: active ? 'color-mix(in srgb, var(--accent) 16%, transparent)' : 'transparent',
                  color: active ? 'var(--text)' : 'var(--textDim)' }}>
                <span style={{ color: active ? 'var(--accent)' : 'var(--text)', fontWeight: 600, marginRight: 6 }}>p.{m.srcIndex + 1}</span>
                {m.snippet}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function IconBtn({ children, onClick, title }) {
  return (
    <button title={title} onClick={onClick} style={{
      width: 22, height: 22, display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: 'none', border: 'none', color: 'var(--textDim)', cursor: 'pointer', borderRadius: 4, flexShrink: 0,
    }}>
      {children}
    </button>
  )
}
