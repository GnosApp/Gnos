import { useEffect, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import useAppStore from '@/store/useAppStore'
import { loadArchivePointer, loadPreferences } from '@/lib/storage'
import { applyTheme } from '@/lib/themes'
import { migrateSheetsBookId } from '@/lib/pdfSheets'
import { migrateAnnotationsBookId } from '@/lib/pdfAnnotations'
import PdfView from '@/views/PdfView'
import { ContextMenu } from '@/components/ContextMenu'
import { ChevronDown, Import } from 'lucide-react'

// ─────────────────────────────────────────────────────────────────────────────
// QuickViewWindow — dedicated window (label "quickview") for a PDF opened
// straight from Finder. Mounts the real PdfView unmodified against a
// throwaway "scratch" book: id `quickview:<path>`, pdfUrl pointing straight
// at the original file on disk via the asset:// protocol (no copy, no
// archive-folder import). PdfView's own toolbar buttons portal into
// #gnos-quick-access (see QuickAccess.jsx) — that element doesn't exist
// here, so they silently don't render; this shell supplies its own minimal
// top strip instead: a dropdown for save/export/reveal, and Push to Gnos.
//
// Reads/writes to pdf_sheets and pdf_annotations (both keyed by book id, see
// those files) work against the scratch id exactly like a real book — edits
// made before pushing to the library aren't lost, they're migrated over to
// the real id at push time (migrateSheetsBookId / migrateAnnotationsBookId).
// ─────────────────────────────────────────────────────────────────────────────

function scratchId(path) {
  return `quickview:${path}`
}

export default function QuickViewWindow() {
  const [ready, setReady] = useState(false)
  const [path, setPath] = useState(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [pushed, setPushed] = useState(false)
  const [pushing, setPushing] = useState(false)
  const [toast, setToast] = useState(null)
  const menuBtnRef = useRef(null)
  const bookTitle = useAppStore(s => s.activeBook?.title || '')

  // ── Boot: prefs/theme (same shape as SettingsWindowView/ProfileWindowView),
  // then resolve the file path this window was opened with. ──────────────────
  useEffect(() => {
    async function boot() {
      try {
        const archivePath = await loadArchivePointer()
        if (archivePath) useAppStore.setState({ archivePath })
        const prefs = await loadPreferences()
        if (prefs) {
          useAppStore.setState(prefs)
          applyTheme(prefs.themeKey || 'dark', prefs.customThemes || {})
        } else {
          applyTheme('dark')
        }
      } catch (e) { console.warn('[QuickView] boot failed:', e) }

      try {
        const { invoke } = await import('@tauri-apps/api/core')
        const p = await invoke('quick_view_get_path')
        if (p) openPath(p)
      } catch (e) { console.warn('[QuickView] path fetch failed:', e) }

      setReady(true)
    }
    boot()
    document.body.style.background = 'var(--bg)'
  }, [])

  // A second Finder-opened PDF while this window is already showing re-points
  // the same native window (see open_quick_view in lib.rs) and emits this.
  useEffect(() => {
    const unlisten = listen('quickview:open', e => { if (e.payload) openPath(e.payload) })
    return () => { unlisten.then(f => f()) }
  }, [])

  function openPath(p) {
    setPath(p)
    setPushed(false)
    const name = p.split(/[/\\]/).pop() || 'Untitled.pdf'
    const title = name.replace(/\.pdf$/i, '')
    useAppStore.setState({
      activeBook: {
        id: scratchId(p),
        title,
        author: '',
        format: 'pdf',
        pdfUrl: convertFileSrcSafe(p),
        currentChapter: 0,
        currentPage: 0,
        scratch: true, // guards PdfView's auto cover-persist write (see PdfView.jsx)
      },
    })
  }

  function convertFileSrcSafe(p) {
    // Static import would pull @tauri-apps/api/core into this window's
    // bundle just for one call it needs synchronously here — the window
    // label branch in main.jsx exists specifically to keep secondary
    // windows off the main bundle, so resolve it lazily instead.
    try {
      return window.__TAURI_INTERNALS__.convertFileSrc(p)
    } catch {
      return p
    }
  }

  async function pushToGnos() {
    if (!path || pushing) return
    setPushing(true)
    try {
      const { readFile } = await import('@tauri-apps/plugin-fs')
      const bytes = await readFile(path)
      const name = path.split(/[/\\]/).pop() || 'Untitled.pdf'
      const file = new File([bytes], name, { type: 'application/pdf' })
      const { importBooks } = await import('@/lib/bookImport')
      const { added, errors } = await importBooks([file])
      if (errors.length) throw new Error(errors[0])
      const newBook = added[0]
      if (newBook) {
        const oldId = scratchId(path)
        await migrateSheetsBookId(oldId, newBook.id)
        await migrateAnnotationsBookId(oldId, newBook.id)
      }
      setPushed(true)
      setToast('Added to your library')
      setTimeout(() => setToast(null), 2200)
    } catch (e) {
      console.error('[QuickView] push failed:', e)
      setToast('Could not add to library')
      setTimeout(() => setToast(null), 2600)
    } finally {
      setPushing(false)
    }
  }

  function revealInFinder() {
    if (!path) return
    import('@tauri-apps/api/core').then(({ invoke }) => invoke('open_in_finder', { path: path.replace(/[/\\][^/\\]*$/, '') })).catch(() => {})
  }

  function dispatchPdfCmd(cmd) {
    window.dispatchEvent(new CustomEvent('gnos:pdf-cmd', { detail: { cmd } }))
  }

  if (!ready) return <div style={{ height: '100vh', background: 'var(--bg)' }} />

  const menuItems = [
    { label: 'Save', icon: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z"/>', action: () => dispatchPdfCmd('save') },
    { label: 'Export / Share…', icon: '<path d="M12 3v12"/><path d="m8 7 4-4 4 4"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>', action: () => dispatchPdfCmd('export') },
    { divider: true },
    { label: 'Reveal in Finder', icon: '<path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/>', action: revealInFinder },
  ]

  return (
    <div className="qv-root">
      <style>{QV_CSS}</style>
      <div className="qv-titlebar" data-tauri-drag-region>
        <div className="qv-titlebar-name">{bookTitle}</div>
        <div className="qv-titlebar-actions">
          <button
            ref={menuBtnRef}
            className={`qv-btn${menuOpen ? ' active' : ''}`}
            title="PDF actions"
            onClick={() => setMenuOpen(o => !o)}
          >
            Actions <ChevronDown size={13} strokeWidth={1.6} />
          </button>
          <button
            className={`qv-btn qv-btn-accent${pushed ? ' pushed' : ''}`}
            title={pushed ? 'Already in your library' : 'Import this PDF into your Gnos library'}
            disabled={pushing || pushed}
            onClick={pushToGnos}
          >
            <Import size={13} strokeWidth={1.8} />
            {pushed ? 'Added' : pushing ? 'Adding…' : 'Push to Gnos'}
          </button>
        </div>
      </div>

      {menuOpen && menuBtnRef.current && (
        <ContextMenu
          x={menuBtnRef.current.getBoundingClientRect().right - 190}
          y={menuBtnRef.current.getBoundingClientRect().bottom + 6}
          items={menuItems}
          onClose={() => setMenuOpen(false)}
        />
      )}

      <div className="qv-body">
        {path ? <PdfView /> : <div className="qv-empty">No file open</div>}
      </div>

      {toast && <div className="qv-toast">{toast}</div>}
    </div>
  )
}

const QV_CSS = `
  html, body, #root { height: 100%; margin: 0; }
  .qv-root {
    display: flex; flex-direction: column; height: 100vh; overflow: hidden;
    background: var(--bg); color: var(--text);
    font-family: 'Stack Sans Text', 'Satoshi', 'Switzer', -apple-system, system-ui, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .qv-titlebar {
    height: 44px; flex-shrink: 0; display: flex; align-items: center; justify-content: flex-end;
    gap: 8px; padding: 0 14px 0 84px; /* left inset clears the macOS traffic lights */
    border-bottom: 1px solid var(--borderSubtle); background: var(--surface);
  }
  .qv-titlebar-name {
    flex: 1; min-width: 0; font-size: 12.5px; font-weight: 600; color: var(--textDim);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .qv-titlebar-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
  .qv-btn {
    display: flex; align-items: center; gap: 5px;
    background: var(--surfaceAlt); border: 1px solid var(--border); border-radius: 7px;
    color: var(--text); font-size: 12px; font-weight: 500; padding: 5px 10px;
    cursor: pointer; font-family: inherit; transition: background .12s;
  }
  .qv-btn:hover { background: var(--hover); }
  .qv-btn.active { background: var(--hover); }
  .qv-btn:disabled { opacity: .6; cursor: default; }
  .qv-btn-accent {
    background: var(--accent); border-color: var(--accent); color: var(--bg);
  }
  .qv-btn-accent:hover { filter: brightness(1.05); }
  .qv-btn-accent.pushed { background: var(--surfaceAlt); border-color: var(--border); color: var(--textDim); }
  .qv-body { flex: 1; min-height: 0; position: relative; }
  .qv-empty {
    height: 100%; display: flex; align-items: center; justify-content: center;
    color: var(--textDim); font-size: 13px;
  }
  .qv-toast {
    position: absolute; left: 50%; bottom: 22px; transform: translateX(-50%);
    background: var(--surface); border: 1px solid var(--border); border-radius: 9px;
    padding: 8px 16px; font-size: 12.5px; font-weight: 500; box-shadow: 0 6px 20px rgba(0,0,0,.25);
    z-index: 50;
  }
`
