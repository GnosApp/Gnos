import { useEffect, useRef, useState } from 'react'
import { Copy, RotateCw, Trash2, FilePlus2, FileInput, CheckSquare, Square, Download } from 'lucide-react'

const THUMB_W = 200 // panel matches the Bookmarks/Forms tabs' 240px width

// Page-management sidebar — thumbnails of every sheet in current order.
// Drag to reorder, hover for rotate/duplicate/delete, click to jump. Insert
// (blank or from another pdf) always lands right after whichever page is
// currently open — that's the "insert here" the user is looking at. A
// select-mode toggle turns on checkboxes for exporting a subset (split).
//
// Header + insert toolbar are fixed; only the thumbnail list scrolls below
// them — closing is the titlebar toggle button only (no in-panel X), same
// as Bookmarks/Forms.
export default function PdfThumbnailPanel({
  resolvePage, sheets, currentIdx, onJump, onReorder, onDelete, onDuplicate, onRotate,
  onInsertBlank, onInsertFile, onExportSelected, isTauri,
}) {
  const [dragIdx, setDragIdx] = useState(null)
  const [overIdx, setOverIdx]  = useState(null)
  const [selectMode, setSelectMode] = useState(false)
  const [selected, setSelected] = useState(() => new Set())
  const fileInputRef = useRef()

  function toggleSelected(i) {
    setSelected(prev => {
      const next = new Set(prev)
      next.has(i) ? next.delete(i) : next.add(i)
      return next
    })
  }

  return (
    <aside style={{
      width: 240, flexShrink: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden',
      background: 'var(--surface)', borderRight: '1px solid var(--border)',
      borderTopRightRadius: 12, borderBottomRightRadius: 12,
    }}>
      <div style={{ padding: '10px 8px 0' }}>
        <span style={{
          display: 'inline-block', fontSize: 11, fontWeight: 700, color: 'var(--accent)',
          background: 'var(--accentSoft, rgba(74,163,255,0.16))', borderRadius: 5, padding: '2px 8px',
          textTransform: 'uppercase', letterSpacing: 0.4,
        }}>Pages</span>

        <div style={{ display: 'flex', gap: 4, marginTop: 8 }}>
          <PanelBtn title="Insert blank page after current" onClick={onInsertBlank}><FilePlus2 size={13} strokeWidth={1.3} /></PanelBtn>
          <PanelBtn title="Insert pages from another PDF, after current"
            onClick={() => isTauri ? onInsertFile() : fileInputRef.current?.click()}>
            <FileInput size={13} strokeWidth={1.3} />
          </PanelBtn>
          <PanelBtn title={selectMode ? 'Done selecting' : 'Select pages to export'} active={selectMode}
            onClick={() => { setSelectMode(m => !m); setSelected(new Set()) }}>
            {selectMode ? <CheckSquare size={13} strokeWidth={1.3} /> : <Square size={13} strokeWidth={1.3} />}
          </PanelBtn>
          {/* Hidden native input covers the non-Tauri/browser-preview path; the
              Tauri path (real app) uses its own open dialog in PdfView instead. */}
          {!isTauri && (
            <input ref={fileInputRef} type="file" accept="application/pdf" style={{ display: 'none' }}
              onChange={e => { const f = e.target.files?.[0]; if (f) onInsertFile(f); e.target.value = '' }} />
          )}
        </div>
      </div>

      <div style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden', padding: '10px 8px', display: 'flex', flexDirection: 'column', gap: selectMode ? 14 : 8 }}>
        {sheets.map((sheet, i) => (
          <Thumb
            key={sheet.id}
            resolvePage={resolvePage}
            sheet={sheet}
            index={i}
            active={i === currentIdx}
            dragging={dragIdx === i}
            dragOver={overIdx === i}
            selectMode={selectMode}
            checked={selected.has(i)}
            onToggleSelect={() => toggleSelected(i)}
            onClick={() => selectMode ? toggleSelected(i) : onJump(i)}
            onRotate={() => onRotate(i)}
            onDuplicate={() => onDuplicate(i)}
            onDelete={() => onDelete(i)}
            onDragStart={() => setDragIdx(i)}
            onDragEnter={() => setOverIdx(i)}
            onDragEnd={() => {
              if (dragIdx !== null && overIdx !== null && dragIdx !== overIdx) onReorder(dragIdx, overIdx)
              setDragIdx(null); setOverIdx(null)
            }}
          />
        ))}

        {selectMode && (
          <button disabled={selected.size === 0} onClick={() => onExportSelected([...selected].sort((a, b) => a - b))}
            style={{ display:'flex', alignItems:'center', justifyContent:'center', gap:6, marginTop:4, padding:'8px 0',
              background: selected.size ? 'var(--accent)' : 'var(--surfaceAlt)', color: selected.size ? 'var(--bg)' : 'var(--textDim)',
              border:'none', borderRadius:7, fontSize:11.5, fontWeight:600, cursor: selected.size ? 'pointer' : 'default' }}>
            <Download size={12} strokeWidth={1.3} /> Export {selected.size || ''} page{selected.size === 1 ? '' : 's'}
          </button>
        )}
      </div>
    </aside>
  )
}

function Thumb({ resolvePage, sheet, index, active, dragging, dragOver, selectMode, checked, onToggleSelect, onClick, onRotate, onDuplicate, onDelete, onDragStart, onDragEnter, onDragEnd }) {
  const canvasRef = useRef()
  const [hover, setHover] = useState(false)

  useEffect(() => {
    let cancelled = false
    async function render() {
      try {
        const resolved = await resolvePage(sheet)
        if (cancelled || !canvasRef.current) return
        const canvas = canvasRef.current
        const ctx = canvas.getContext('2d')
        if (resolved.blank) {
          const scale = THUMB_W / resolved.width
          canvas.width = THUMB_W
          canvas.height = Math.round(resolved.height * scale)
          ctx.fillStyle = '#fff'
          ctx.fillRect(0, 0, canvas.width, canvas.height)
          return
        }
        const raw = resolved.page.getViewport({ scale: 1 })
        const scale = THUMB_W / raw.width
        const viewport = resolved.page.getViewport({ scale })
        canvas.width = viewport.width
        canvas.height = viewport.height
        await resolved.page.render({ canvas, canvasContext: ctx, viewport }).promise
      } catch { /* thumbnail is best-effort */ }
    }
    render()
    return () => { cancelled = true }
  }, [resolvePage, sheet])

  return (
    <div
      draggable
      onDragStart={onDragStart}
      onDragEnter={onDragEnter}
      onDragOver={e => e.preventDefault()}
      onDragEnd={onDragEnd}
      onClick={onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        position: 'relative', cursor: selectMode ? 'pointer' : 'grab', borderRadius: 8, padding: 6,
        background: checked ? 'var(--accentSoft, rgba(74,163,255,0.16))' : active ? 'var(--accentSoft, rgba(74,163,255,0.14))' : 'transparent',
        border: `1px solid ${checked || active ? 'var(--accent)' : 'transparent'}`,
        opacity: dragging ? 0.4 : 1,
        outline: dragOver ? '2px dashed var(--accent)' : 'none',
        transition: 'background 0.12s, border-color 0.12s',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'center', background: '#fff', borderRadius: 3, overflow: 'hidden', boxShadow: '0 1px 4px rgba(0,0,0,0.25)' }}>
        <canvas ref={canvasRef} style={{ display: 'block', maxWidth: '100%', transform: `rotate(${sheet.rotation}deg)` }} />
      </div>
      <div style={{ textAlign: 'center', fontSize: 10, color: 'var(--textDim)', marginTop: 5, fontVariantNumeric: 'tabular-nums' }}>
        {index + 1}
      </div>
      {selectMode && (
        <div onClick={e => { e.stopPropagation(); onToggleSelect() }} style={{
          position: 'absolute', top: 10, left: 10, width: 18, height: 18, borderRadius: 5,
          background: checked ? 'var(--accent)' : 'rgba(255,255,255,0.9)', border: '1px solid var(--border)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
          boxShadow: '0 1px 4px rgba(0,0,0,0.25)',
        }}>
          {checked && <CheckSquare size={12} strokeWidth={1.3} color="var(--bg)" />}
        </div>
      )}
      {!selectMode && hover && (
        <div style={{
          position: 'absolute', top: 10, right: 10, display: 'flex', gap: 4,
          background: 'color-mix(in srgb, var(--surfaceAlt) 78%, transparent)',
          backdropFilter: 'blur(14px)', WebkitBackdropFilter: 'blur(14px)',
          borderRadius: 6, padding: 3,
        }}>
          <IconBtn title="Rotate" onClick={e => { e.stopPropagation(); onRotate() }}><RotateCw size={11} strokeWidth={1.3} /></IconBtn>
          <IconBtn title="Duplicate" onClick={e => { e.stopPropagation(); onDuplicate() }}><Copy size={11} strokeWidth={1.3} /></IconBtn>
          <IconBtn title="Delete" danger onClick={e => { e.stopPropagation(); onDelete() }}><Trash2 size={11} strokeWidth={1.3} /></IconBtn>
        </div>
      )}
    </div>
  )
}

function PanelBtn({ children, onClick, title, active }) {
  return (
    <button title={title} onClick={onClick} style={{
      flex: 1, height: 24, display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: active ? 'var(--accentSoft, rgba(74,163,255,0.16))' : 'var(--surfaceAlt)',
      border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
      color: active ? 'var(--accent)' : 'var(--textDim)', borderRadius: 5, cursor: 'pointer', padding: 0,
    }}>
      {children}
    </button>
  )
}

function IconBtn({ children, onClick, title, danger }) {
  return (
    <button title={title} onClick={onClick} style={{
      width: 18, height: 18, display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: 'none', border: 'none', borderRadius: 4,
      color: danger ? '#f85149' : 'var(--text)', cursor: 'pointer', padding: 0,
    }}>
      {children}
    </button>
  )
}
