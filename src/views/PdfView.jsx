import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import useAppStore from '@/store/useAppStore'
import { loadPdfJs, openPdf } from '@/lib/pdfjs'
import { dataUrlToBytes, loadPdfSourceBytes, savePdfEdits } from '@/lib/storage'
import { generateCoverColor } from '@/lib/utils'
import QuickAccess from '@/components/QuickAccess'
import PdfThumbnailPanel from '@/components/pdf/PdfThumbnailPanel'
import PdfOutlinePanel from '@/components/pdf/PdfOutlinePanel'
import PdfSearchPanel from '@/components/pdf/PdfSearchPanel'
import PdfToolPicker from '@/components/pdf/PdfToolPicker'
import PdfFormPanel from '@/components/pdf/PdfFormPanel'
import {
  defaultSheets, loadSheets, saveSheets, clearSheets, sheetsAreEdited, sheetPageKey,
  reorderSheets, deleteSheet, duplicateSheet, rotateSheet, blankSheet, externalSheet, insertSheetsAfter,
} from '@/lib/pdfSheets'
import {
  loadAnnotations, saveAnnotations, newId as newAnnoId, addAnnotation,
  removeAnnotation, updateAnnotation, HIGHLIGHT_COLORS,
} from '@/lib/pdfAnnotations'
import { bakePdf } from '@/lib/pdfExport'
import { Book, ChevronLeft, ChevronRight, LayoutGrid, ListTree, Search, Share, ClipboardList, Trash2 } from 'lucide-react'

// ── Debounced progress persistence ─────────────────────────────────────────────
// persistLibrary() writes the entire library JSON. Page turns are rapid, so
// coalesce them and flush on unmount so the last page still sticks.
let _flushTimer = null
function queueProgressFlush() {
  clearTimeout(_flushTimer)
  _flushTimer = setTimeout(() => {
    _flushTimer = null
    useAppStore.getState().persistLibrary()
  }, 1000)
}
function flushProgressNow() {
  if (!_flushTimer) return
  clearTimeout(_flushTimer)
  _flushTimer = null
  useAppStore.getState().persistLibrary()
}

// Shortest distance from point (px,py) to segment (x1,y1)-(x2,y2) — eraser hit-testing.
function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1
  const lenSq = dx * dx + dy * dy
  let t = lenSq ? ((px - x1) * dx + (py - y1) * dy) / lenSq : 0
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy))
}

const TOOL_CURSOR = { select: 'default', highlight: 'text', note: 'copy', textbox: 'text', pen: 'crosshair', image: 'crosshair', eraser: 'cell' }
const OVERLAY_ACTIVE_TOOLS = ['pen', 'note', 'textbox', 'image', 'eraser']

// A blank inserted page has no pdf.js page object to call getViewport() on
// (PageViewport isn't part of pdfjs-dist's public exports), so this stands
// in for one. Blank pages always carry rotation 0, so the transform is just
// pdf.js's own unrotated math: scale, and flip the y-axis (PDF space is
// bottom-left-origin/y-up, viewport space is top-left-origin/y-down).
function makeFlatViewport(width, height, scale) {
  return {
    width: width * scale, height: height * scale, scale,
    convertToViewportPoint: (x, y) => [x * scale, height * scale - y * scale],
    convertToPdfPoint: (x, y) => [x / scale, height - y / scale],
  }
}

function uint8ToBase64(bytes) {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk))
  return btoa(binary)
}

function naturalImageSize(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight })
    img.onerror = reject
    img.src = dataUrl
  })
}

// Browser-preview fallback for image insert (the real Tauri app uses its
// native file dialog instead — see placeImageAt below).
function pickImageFileBrowser() {
  return new Promise(resolve => {
    const input = document.createElement('input')
    input.type = 'file'; input.accept = 'image/png,image/jpeg'; input.style.display = 'none'
    input.onchange = () => {
      const f = input.files?.[0]
      document.body.removeChild(input)
      if (!f) { resolve(null); return }
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.onerror = () => resolve(null)
      reader.readAsDataURL(f)
    }
    document.body.appendChild(input)
    input.click()
  })
}

export default function PdfView() {
  const activeBook = useAppStore(s => s.activeBook)
  const setView    = useAppStore(s => s.setView)

  const [pdf,         setPdf]         = useState(null)
  const [srcNumPages, setSrcNumPages] = useState(0) // pages in the ORIGINAL file
  const [sheets,      setSheetsState] = useState([]) // display order — one entry per output page
  const [annotations, setAnnotationsState] = useState({}) // { [srcIndex]: [...] }
  const [pageNum,     setPageNum]     = useState(1) // 1-based position in `sheets`
  const [loading,     setLoading]     = useState(true)
  const [error,       setError]       = useState(null)
  const [scale,       setScale]       = useState(1.0)
  const [fitScale,    setFitScale]    = useState(1.0)
  const [pageInput,   setPageInput]   = useState(null)
  const [coverDataUrl, setCoverDataUrl] = useState(null)
  const [pagenumHover, setPagenumHover] = useState(false)
  const [viewport,    setViewport]    = useState(null) // last-rendered pdf.js viewport, for coord conversion

  const [sidePanel,   setSidePanel]   = useState(null) // null | 'thumbs' | 'outline' | 'forms'
  const [showSearch,  setShowSearch]  = useState(false)
  const [tool,        setTool]        = useState('select') // select | highlight | note | textbox | pen | image | eraser
  const [toolColor,   setToolColor]   = useState('yellow')
  const [drawPreview, setDrawPreview] = useState(null) // CSS-space points while a pen stroke is in progress
  const [editingNote, setEditingNote] = useState(null) // { id, x, y (css px), text }
  const [editingText, setEditingText] = useState(null) // { id, x, y (css px), text }
  const [selectedAnno, setSelectedAnno] = useState(null) // annotation id under the select tool — click again / Delete key removes it
  const [dragState, setDragState] = useState(null) // { id, dx, dy } — PDF-space offset while a shape is being dragged, for live rendering
  const [saving,      setSaving]      = useState(false)
  const [toast,       setToast]       = useState(null)

  const canvasRef    = useRef()
  const textLayerRef = useRef()
  const renderTask   = useRef(null)
  const textLayer    = useRef(null)
  const pdfRef       = useRef(null)
  const drawPointsRef = useRef(null)
  const erasingRef   = useRef(false)
  // Note/text-box popup textareas — see the focus-stealing fix on their
  // `useEffect`s below (search "BUG FIXED HERE") for why these are refs +
  // a deferred manual .focus() instead of the textarea's own `autoFocus`.
  const noteTextareaRef = useRef(null)
  const boxTextareaRef  = useRef(null)
  const dragRef       = useRef(null) // { id, startCss:{x,y}, moved }
  // Pages inserted from another PDF ("insert from file") — session-only,
  // keyed by the same `source` string those sheets carry. Not persisted
  // (see pdfSheets.js header comment); a Save bakes them into the book's own
  // file and clears this out.
  const extraDocsRef  = useRef({}) // { [key]: pdfjs document }
  const extraBytesRef = useRef({}) // { [key]: Uint8Array }

  const [c1, c2] = generateCoverColor(activeBook?.title || '')
  const bookId = activeBook?.id
  const currentSheet   = sheets[pageNum - 1] || null
  const currentPageKey = currentSheet ? sheetPageKey(currentSheet) : 'main:0'

  // Resolves a sheet to something renderable: a real pdf.js page (main doc or
  // an inserted-file doc) or a `{blank:true, width, height}` descriptor.
  // Shared by the main viewer's render effect and the thumbnail panel so
  // both agree on where a sheet's content actually comes from.
  const resolvePage = useCallback(async (sheet) => {
    if (sheet.source === 'blank') {
      const { w, h } = sheet.blankSize || { w: 612, h: 792 }
      return { blank: true, width: w, height: h }
    }
    const doc = sheet.source === 'main' ? pdf : extraDocsRef.current[sheet.source]
    if (!doc) return { blank: true, width: 612, height: 792 } // source doc not loaded (e.g. stale insert-from-file after a restart) — degrade to a blank placeholder rather than crash
    const page = await doc.getPage(sheet.srcIndex + 1)
    return { page }
  }, [pdf])

  // ── Load PDF ───────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!activeBook) return
    let cancelled = false

    async function load() {
      setLoading(true)
      setError(null)
      try {
        // pdfUrl is an asset:// URL for <bookDir>/source.pdf (see loadLibrary).
        // pdfDataUrl only exists for a book imported earlier in this session,
        // before the next loadLibrary swaps it for the file.
        const src = activeBook.pdfUrl || activeBook.pdfDataUrl || activeBook.rawDataUrl || null

        if (!src) {
          setError('This PDF was imported before Gnos began saving the original file, so only its text was kept. Re-import the PDF to view its pages.')
          setLoading(false)
          return
        }

        // pdf.js streams from a URL; only a session-local data: URL needs `data`.
        // Never atob() the whole document — that was a second full copy in memory.
        const pdfDoc = await openPdf(
          src.startsWith('data:') ? { data: dataUrlToBytes(src) } : { url: src }
        )
        if (cancelled) return

        pdfRef.current = pdfDoc
        setPdf(pdfDoc)
        setSrcNumPages(pdfDoc.numPages)
        // Insert-from-file pages don't survive a reload (see pdfSheets.js) —
        // start this book's session with a clean registry.
        extraDocsRef.current = {}
        extraBytesRef.current = {}

        const loadedSheets = await loadSheets(activeBook.id, pdfDoc.numPages)
        const loadedAnns   = await loadAnnotations(activeBook.id)
        if (cancelled) return
        setSheetsState(loadedSheets)
        setAnnotationsState(loadedAnns)

        const savedSrc = activeBook.currentChapter || 0
        const foundPos = loadedSheets.findIndex(s => s.source === 'main' && s.srcIndex === savedSrc)
        const startPage = foundPos >= 0 ? foundPos + 1 : Math.max(1, Math.min(savedSrc + 1, loadedSheets.length))
        setPageNum(startPage)

        // Compute fit scale + cover thumb from whichever MAIN-doc page now
        // sits first (a blank/external page up front — unusual, but
        // possible after a reorder — has no bytes to derive a cover from).
        try {
          const coverSrcIndex = loadedSheets.find(s => s.source === 'main')?.srcIndex ?? 0
          const firstPage = await pdfDoc.getPage(coverSrcIndex + 1)
          const rawViewport = firstPage.getViewport({ scale: 1 })
          const containerEl = document.getElementById('pdf-main-container')
          const availW = containerEl ? containerEl.clientWidth  - 48 : window.innerWidth  - 48
          const availH = containerEl ? containerEl.clientHeight - 48 : window.innerHeight - 96
          const scaleW = availW / rawViewport.width
          const scaleH = availH / rawViewport.height
          const computed = Math.min(scaleW, scaleH, 2.5)
          setFitScale(computed)
          setScale(computed)

          // Render cover thumbnail at high quality
          const thumbScale = Math.min(280 / rawViewport.width, 380 / rawViewport.height)
          const dpr = window.devicePixelRatio || 1
          const thumbVp = firstPage.getViewport({ scale: thumbScale * dpr })
          const offscreen = document.createElement('canvas')
          offscreen.width  = thumbVp.width
          offscreen.height = thumbVp.height
          const octx = offscreen.getContext('2d')
          await firstPage.render({ canvas: offscreen, canvasContext: octx, viewport: thumbVp }).promise
          const thumbUrl = offscreen.toDataURL('image/jpeg', 0.9)
          setCoverDataUrl(thumbUrl)
          // Scratch quick-view books (see QuickViewWindow.jsx) aren't in the
          // library — nothing to patch, and persisting would just rewrite
          // the on-disk library unchanged every time a quick-view opens.
          if (!activeBook.coverDataUrl && !activeBook.scratch) {
            useAppStore.getState().updateBook(activeBook.id, { coverDataUrl: thumbUrl })
            useAppStore.getState().persistLibrary()
          }
        } catch { /* non-fatal */ }

        setLoading(false)
      } catch (err) {
        if (!cancelled) {
          console.error('[PdfView] load error:', err)
          setError(`Failed to load PDF: ${err.message}`)
          setLoading(false)
        }
      }
    }

    load()
    return () => { cancelled = true }
  }, [activeBook, bookId])

  // ── Render page (high-DPI + text layer) ────────────────────────────────────
  useEffect(() => {
    if (!pdf || !canvasRef.current || loading || !currentSheet) return
    let cancelled = false

    async function renderCurrentPage() {
      if (renderTask.current) {
        renderTask.current.cancel()
        renderTask.current = null
      }

      // Clear text layer
      if (textLayerRef.current) textLayerRef.current.innerHTML = ''

      try {
        const resolved = await resolvePage(currentSheet)
        if (cancelled) return

        // Blank inserted page — no pdf.js page to render; paint white and
        // skip the text layer entirely.
        if (resolved.blank) {
          const { width: w, height: h } = resolved
          const containerEl = document.getElementById('pdf-main-container')
          const availW = containerEl ? containerEl.clientWidth  - 48 : window.innerWidth  - 48
          const availH = containerEl ? containerEl.clientHeight - 48 : window.innerHeight - 96
          const autoFit = Math.min(availW / w, availH / h, 2.5)
          setFitScale(prev => Math.abs(prev - autoFit) > 0.02 ? autoFit : prev)

          const dpr = window.devicePixelRatio || 1
          const cssW = w * scale, cssH = h * scale
          const canvas = canvasRef.current
          const ctx = canvas.getContext('2d')
          canvas.width  = Math.floor(cssW * dpr)
          canvas.height = Math.floor(cssH * dpr)
          canvas.style.width  = cssW + 'px'
          canvas.style.height = cssH + 'px'
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
          ctx.fillStyle = '#fff'
          ctx.fillRect(0, 0, cssW, cssH)

          if (textLayerRef.current) {
            textLayerRef.current.innerHTML = ''
            textLayerRef.current.style.width  = cssW + 'px'
            textLayerRef.current.style.height = cssH + 'px'
          }
          if (cancelled) return
          setViewport(makeFlatViewport(w, h, scale))
          return
        }

        const page = resolved.page
        const containerEl = document.getElementById('pdf-main-container')
        const availW = containerEl ? containerEl.clientWidth  - 48 : window.innerWidth  - 48
        const availH = containerEl ? containerEl.clientHeight - 48 : window.innerHeight - 96
        const rawVp  = page.getViewport({ scale: 1 })
        const scaleW = availW / rawVp.width
        const scaleH = availH / rawVp.height
        const autoFit = Math.min(scaleW, scaleH, 2.5)
        setFitScale(prev => Math.abs(prev - autoFit) > 0.02 ? autoFit : prev)

        // Use devicePixelRatio for high-DPI rendering
        const dpr = window.devicePixelRatio || 1
        const pageViewport = page.getViewport({ scale })
        const canvas   = canvasRef.current
        const ctx      = canvas.getContext('2d')

        // Physical pixels (sharp on retina)
        canvas.width  = Math.floor(pageViewport.width  * dpr)
        canvas.height = Math.floor(pageViewport.height * dpr)
        // CSS size stays at logical pixels
        canvas.style.width  = pageViewport.width  + 'px'
        canvas.style.height = pageViewport.height + 'px'
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

        renderTask.current = page.render({ canvas, canvasContext: ctx, viewport: pageViewport })
        await renderTask.current.promise
        renderTask.current = null

        // ── Text layer for copy-paste ────────────────────────────────────
        if (textLayerRef.current) {
          const pdfjsLib = await loadPdfJs()
          if (cancelled) return

          const tl = textLayerRef.current
          tl.innerHTML = ''
          tl.style.width  = pageViewport.width  + 'px'
          tl.style.height = pageViewport.height + 'px'
          // v5 names this --total-scale-factor (was --scale-factor in 3.x)
          tl.style.setProperty('--total-scale-factor', pageViewport.scale)

          // v5: TextLayer class replaces the old renderTextLayer() function.
          // It streams the text content itself, so no getTextContent() here.
          textLayer.current?.cancel()
          const layer = new pdfjsLib.TextLayer({
            textContentSource: page.streamTextContent(),
            container: tl,
            viewport: pageViewport,
          })
          textLayer.current = layer
          await layer.render()
          if (cancelled) layer.cancel()
        }

        if (cancelled) return
        setViewport(pageViewport)

        if (currentSheet.source === 'main') {
          useAppStore.getState().updateBookProgress(bookId, currentSheet.srcIndex, 0)
          // Debounced: persistLibrary serializes the WHOLE library to disk, and
          // this used to fire on every single page turn.
          queueProgressFlush()
        }
      } catch (err) {
        if (err?.name !== 'RenderingCancelledException') {
          console.warn('[PdfView] render error:', err)
        }
      }
    }

    renderCurrentPage()
    return () => {
      cancelled = true
      if (renderTask.current) { renderTask.current.cancel(); renderTask.current = null }
      if (textLayer.current)  { textLayer.current.cancel();  textLayer.current  = null }
    }
  }, [pdf, currentSheet, scale, bookId, loading, resolvePage])

  // Flush any pending progress write when the viewer closes.
  useEffect(() => flushProgressNow, [])

  // ── Keyboard nav ───────────────────────────────────────────────────────────
  useEffect(() => {
    const handler = (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return
      if ((e.metaKey || e.ctrlKey) && e.key === 'f') { e.preventDefault(); setShowSearch(true); return }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedAnno) {
        e.preventDefault()
        handleDeleteAnnotation(selectedAnno)
        setSelectedAnno(null)
        return
      }
      if (e.key === 'Escape') { setShowSearch(false); setSidePanel(null); setEditingNote(null); setEditingText(null); setSelectedAnno(null); return }
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') setPageNum(p => Math.min(p + 1, sheets.length))
      if (e.key === 'ArrowLeft'  || e.key === 'ArrowUp')   setPageNum(p => Math.max(p - 1, 1))
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheets.length, selectedAnno])

  // BUG FIXED HERE ("textboxes do not add text at all, cycles immediately
  // back to the cursor"): the textarea's own `autoFocus` was racing a real
  // browser default action, not a React quirk — the click that PLACES the
  // note/text-box is a `pointerdown` whose TARGET is the SVG overlay, which
  // isn't focusable. `autoFocus` runs synchronously inside React's commit,
  // so the textarea DOES gain focus for a moment — but the same pointerdown
  // event's own native default action (still being dispatched, runs AFTER
  // all JS listeners return) blurs whatever's now focused, since focus
  // moved there mid-dispatch of a mousedown whose target isn't itself
  // focusable — a standard, unavoidable piece of DOM behavior, not
  // something `preventDefault()` inside the SAME handler reliably beats
  // (timing varies by pointerdown vs. mousedown across engines). For the
  // TEXTBOX case specifically, that instant blur ran straight into
  // `commitBoxText`'s onBlur handler, which deletes an empty box — so the
  // box vanished within the same tick it was created, before a single
  // keystroke was possible. The 'note' case never visibly "failed" the
  // same way only because its icon renders unconditionally and its onBlur
  // has no delete-if-empty side effect — but its textarea was just as
  // unfocused, which is why hovering a fresh note never had any real text
  // to show either.
  //
  // Fix: focus imperatively, one tick AFTER this render's commit AND after
  // the browser's own pointerdown default action has already run (a
  // `setTimeout(…, 0)`, not `autoFocus`/a layout effect) — going LAST wins
  // regardless of what blurred it in between.
  // Keyed on the id only, deliberately, on both effects below: the
  // editingNote/editingText object's own identity changes on every
  // keystroke (onChange's setEditingNote(n => ({...n, text}))), and
  // refocusing on every keystroke would be actively wrong here, not just
  // wasteful — it'd steal the caret back to the end of the text (or reset
  // selection) after every character typed.
  useEffect(() => {
    if (!editingNote) return
    const t = setTimeout(() => noteTextareaRef.current?.focus(), 0)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingNote?.id])
  useEffect(() => {
    if (!editingText) return
    const t = setTimeout(() => boxTextareaRef.current?.focus(), 0)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingText?.id])

  // Selection doesn't follow you — a new page or switching off the select
  // tool clears it, so the delete chip never lingers pointed at the wrong thing.
  useEffect(() => { setSelectedAnno(null) }, [pageNum, tool])

  // ── Native menu / ⌘S bridge — App.jsx routes the macOS File > Save /
  // Export PDF As… items (and their CmdOrCtrl+S / CmdOrCtrl+Shift+S
  // accelerators) here as a plain window event while this view is active. ──
  useEffect(() => {
    const handler = (e) => {
      if (e.detail?.cmd === 'save') handleSave()
      if (e.detail?.cmd === 'export') handleShare() // Export + Share are one button/action now
    }
    window.addEventListener('gnos:pdf-cmd', handler)
    return () => window.removeEventListener('gnos:pdf-cmd', handler)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeBook, sheets, annotations, saving, pdf])

  // ── Page-management ops ──────────────────────────────────────────────────
  function persistSheets(next) {
    setSheetsState(next)
    if (bookId) saveSheets(bookId, next).catch(() => {})
  }
  function persistAnnotations(next) {
    setAnnotationsState(next)
    if (bookId) saveAnnotations(bookId, next).catch(() => {})
  }
  // Applies a sheet mutation, then keeps the reader pinned to the same sheet
  // (tracked by id) rather than snapping back to a raw index.
  function applySheetOp(next, fallbackIdx) {
    const currentId = sheets[pageNum - 1]?.id
    persistSheets(next)
    let pos = next.findIndex(s => s.id === currentId)
    if (pos < 0) pos = Math.min(fallbackIdx, next.length - 1)
    setPageNum(Math.max(1, pos + 1))
  }
  const handleReorder   = (from, to) => applySheetOp(reorderSheets(sheets, from, to), to)
  const handleDeleteSheet = (idx) => { if (sheets.length > 1) applySheetOp(deleteSheet(sheets, idx), idx) }
  const handleDuplicateSheet = (idx) => applySheetOp(duplicateSheet(sheets, idx), idx)
  const handleRotateSheet = (idx) => applySheetOp(rotateSheet(sheets, idx, 90), idx)
  const handleJumpThumb = (idx) => setPageNum(idx + 1)
  // Search and the outline panel only ever look at the MAIN doc's own pages.
  const handleJumpSrcIndex = (srcIndex) => {
    const idx = sheets.findIndex(s => s.source === 'main' && s.srcIndex === srcIndex)
    if (idx >= 0) setPageNum(idx + 1)
  }

  // Insert a blank page (matching the current page's size) right after the
  // one being viewed. pageNum stays put — applySheetOp pins to the sheet id
  // you were already looking at, not a raw index.
  async function handleInsertBlank() {
    if (!currentSheet) return
    let w = 612, h = 792
    try {
      const resolved = await resolvePage(currentSheet)
      if (resolved.blank) { w = resolved.width; h = resolved.height }
      else { const vp = resolved.page.getViewport({ scale: 1 }); w = vp.width; h = vp.height }
    } catch { /* fall back to Letter size */ }
    const idx = pageNum - 1
    applySheetOp(insertSheetsAfter(sheets, idx, [blankSheet(w, h)]), idx + 1)
  }

  // Insert every page of another PDF right after the one being viewed — the
  // practical shape of "merge two documents" here: pick the file, its pages
  // land inline, Save (or Export) bakes it all into one real pdf.
  async function handleInsertFile(browserFile) {
    try {
      let bytes
      if (browserFile) {
        bytes = new Uint8Array(await browserFile.arrayBuffer())
      } else if (typeof window.__TAURI_INTERNALS__ !== 'undefined') {
        const { open } = await import('@tauri-apps/plugin-dialog')
        const path = await open({ multiple: false, filters: [{ name: 'PDF', extensions: ['pdf'] }] })
        if (!path) return
        const { readFile } = await import('@tauri-apps/plugin-fs')
        bytes = await readFile(path)
      } else {
        return
      }
      const doc = await openPdf({ data: bytes })
      const key = `ext_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`
      extraDocsRef.current[key] = doc
      extraBytesRef.current[key] = bytes
      const newSheets = Array.from({ length: doc.numPages }, (_, i) => externalSheet(key, i))
      const idx = pageNum - 1
      applySheetOp(insertSheetsAfter(sheets, idx, newSheets), idx + 1)
      flashToast(`Inserted ${doc.numPages} page${doc.numPages === 1 ? '' : 's'}`)
    } catch (err) {
      console.error('[PdfView] insert file failed', err)
      flashToast('Insert failed')
    }
  }

  // Split — bakes just the checked thumbnails into a brand-new file. Always
  // Save-As (never overwrites the book's own pdf).
  async function handleExportSelected(indices) {
    if (!indices.length || saving) return
    setSaving(true)
    try {
      const subset = indices.map(i => sheets[i]).filter(Boolean)
      const out = await buildExportBytes(subset)
      const fileName = `${(activeBook.title || 'document').replace(/[/\\:*?"<>|]/g, '_')} (${subset.length} pages).pdf`
      await writePdfOut(out, fileName)
      flashToast(`Exported ${subset.length} page${subset.length === 1 ? '' : 's'}`)
    } catch (err) {
      console.error('[PdfView] export selected failed', err)
      flashToast('Export failed')
    } finally {
      setSaving(false)
    }
  }

  // ── Annotation ops ────────────────────────────────────────────────────────
  function handlePageMouseUp() {
    if (tool !== 'highlight' || !viewport || !canvasRef.current) return
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed) return
    if (!textLayerRef.current || !textLayerRef.current.contains(sel.anchorNode)) return
    const range = sel.getRangeAt(0)
    const clientRects = Array.from(range.getClientRects())
    if (!clientRects.length) return
    const canvasRect = canvasRef.current.getBoundingClientRect()
    const rects = clientRects.map(r => {
      const [x0, y0] = viewport.convertToPdfPoint(r.left - canvasRect.left, r.top - canvasRect.top)
      const [x1, y1] = viewport.convertToPdfPoint(r.right - canvasRect.left, r.bottom - canvasRect.top)
      return { x0, y0, x1, y1 }
    })
    const anno = { id: newAnnoId(), type: 'highlight', color: HIGHLIGHT_COLORS[toolColor] || toolColor, rects }
    persistAnnotations(addAnnotation(annotations, currentPageKey, anno))
    sel.removeAllRanges()
  }

  function eraseAt(cssX, cssY) {
    if (!viewport) return
    const hits = []
    for (const a of pageAnns()) {
      if (a.type === 'highlight') {
        for (const r of a.rects) {
          const [ax, ay] = viewport.convertToViewportPoint(r.x0, r.y0)
          const [bx, by] = viewport.convertToViewportPoint(r.x1, r.y1)
          if (cssX >= Math.min(ax, bx) - 4 && cssX <= Math.max(ax, bx) + 4 && cssY >= Math.min(ay, by) - 4 && cssY <= Math.max(ay, by) + 4) { hits.push(a.id); break }
        }
      } else if (a.type === 'draw') {
        for (let i = 0; i < a.points.length - 1; i++) {
          const [x1, y1] = viewport.convertToViewportPoint(a.points[i].x, a.points[i].y)
          const [x2, y2] = viewport.convertToViewportPoint(a.points[i + 1].x, a.points[i + 1].y)
          if (distToSegment(cssX, cssY, x1, y1, x2, y2) < 9) { hits.push(a.id); break }
        }
      } else if (a.type === 'note') {
        const [cx, cy] = viewport.convertToViewportPoint(a.x, a.y)
        if (Math.hypot(cssX - cx, cssY - cy) < 12) hits.push(a.id)
      } else if (a.type === 'text') {
        const [tx, ty] = viewport.convertToViewportPoint(a.x, a.y)
        const fontPx = (a.fontSize || 14) * viewport.scale
        const w = Math.max(20, (a.text || '').length * fontPx * 0.55)
        if (cssX >= tx - 4 && cssX <= tx + w + 4 && cssY >= ty - fontPx - 4 && cssY <= ty + 4) hits.push(a.id)
      } else if (a.type === 'image') {
        const [tx, ty] = viewport.convertToViewportPoint(a.x, a.y)
        const [bx, by] = viewport.convertToViewportPoint(a.x + a.w, a.y - a.h)
        if (cssX >= Math.min(tx, bx) && cssX <= Math.max(tx, bx) && cssY >= Math.min(ty, by) && cssY <= Math.max(ty, by)) hits.push(a.id)
      }
    }
    if (hits.length) persistAnnotations(hits.reduce((acc, id) => removeAnnotation(acc, currentPageKey, id), annotations))
  }
  function pageAnns() { return annotations[currentPageKey] || [] }

  // Image tool — click captures the drop point immediately (synchronous),
  // then the file dialog runs async and the annotation lands once a file's
  // actually picked. Natural size, capped so a huge photo doesn't swallow
  // the page.
  async function placeImageAt(x, y) {
    try {
      let dataUrl
      if (typeof window.__TAURI_INTERNALS__ !== 'undefined') {
        const { open } = await import('@tauri-apps/plugin-dialog')
        const path = await open({ multiple: false, filters: [{ name: 'Image', extensions: ['png', 'jpg', 'jpeg'] }] })
        if (!path) return
        const { readFile } = await import('@tauri-apps/plugin-fs')
        const bytes = await readFile(path)
        const mime = /\.png$/i.test(path) ? 'image/png' : 'image/jpeg'
        dataUrl = `data:${mime};base64,${uint8ToBase64(bytes)}`
      } else {
        dataUrl = await pickImageFileBrowser()
        if (!dataUrl) return
      }
      const { w: nw, h: nh } = await naturalImageSize(dataUrl)
      const maxDim = 200
      const f = Math.min(1, maxDim / Math.max(nw, nh))
      const anno = { id: newAnnoId(), type: 'image', x, y, w: nw * f, h: nh * f, dataUrl }
      persistAnnotations(addAnnotation(annotations, currentPageKey, anno))
    } catch (err) {
      console.error('[PdfView] place image failed', err)
      flashToast('Could not add image')
    }
  }

  function handleOverlayPointerDown(e) {
    if (!canvasRef.current || !viewport) return
    // Belt-and-suspenders alongside the deferred-focus fix on the
    // editingNote/editingText effects above — suppresses this SAME event's
    // own native default action (which is what steals focus back off a
    // freshly-mounted textarea), on top of that fix outracing it either way.
    e.preventDefault()
    const rect = canvasRef.current.getBoundingClientRect()
    const cssX = e.clientX - rect.left, cssY = e.clientY - rect.top
    if (tool === 'pen') {
      drawPointsRef.current = [{ x: cssX, y: cssY }]
      setDrawPreview(drawPointsRef.current)
    } else if (tool === 'note') {
      const [x, y] = viewport.convertToPdfPoint(cssX, cssY)
      const id = newAnnoId()
      const anno = { id, type: 'note', color: HIGHLIGHT_COLORS[toolColor] || toolColor, x, y, text: '' }
      persistAnnotations(addAnnotation(annotations, currentPageKey, anno))
      setEditingNote({ id, x: cssX, y: cssY, text: '' })
      // Back to select right away — a stray click while the editor's open
      // (common: clicking to place the caret, or to click away when done)
      // used to drop a second empty note instead of just doing nothing.
      setTool('select')
    } else if (tool === 'textbox') {
      const [x, y] = viewport.convertToPdfPoint(cssX, cssY)
      const id = newAnnoId()
      const anno = { id, type: 'text', color: HIGHLIGHT_COLORS[toolColor] || toolColor, x, y, text: '', fontSize: 14 }
      persistAnnotations(addAnnotation(annotations, currentPageKey, anno))
      setEditingText({ id, x: cssX, y: cssY, text: '' })
      setTool('select')
    } else if (tool === 'image') {
      const [x, y] = viewport.convertToPdfPoint(cssX, cssY)
      placeImageAt(x, y)
      setTool('select')
    } else if (tool === 'eraser') {
      erasingRef.current = true
      eraseAt(cssX, cssY)
    }
  }
  function handleOverlayPointerMove(e) {
    if (!canvasRef.current) return
    const rect = canvasRef.current.getBoundingClientRect()
    const cssX = e.clientX - rect.left, cssY = e.clientY - rect.top
    if (tool === 'pen' && drawPointsRef.current) {
      drawPointsRef.current = [...drawPointsRef.current, { x: cssX, y: cssY }]
      setDrawPreview(drawPointsRef.current)
    } else if (tool === 'eraser' && erasingRef.current) {
      eraseAt(cssX, cssY)
    }
  }
  function handleOverlayPointerUp() {
    if (tool === 'eraser') { erasingRef.current = false; return }
    if (tool !== 'pen') return
    const pts = drawPointsRef.current
    drawPointsRef.current = null
    setDrawPreview(null)
    if (!pts || pts.length < 2 || !viewport) return
    const pdfPoints = pts.map(p => { const [x, y] = viewport.convertToPdfPoint(p.x, p.y); return { x, y } })
    const anno = { id: newAnnoId(), type: 'draw', color: HIGHLIGHT_COLORS[toolColor] || toolColor, width: 2, points: pdfPoints }
    persistAnnotations(addAnnotation(annotations, currentPageKey, anno))
  }
  function handleDeleteAnnotation(id) {
    persistAnnotations(removeAnnotation(annotations, currentPageKey, id))
  }

  // Returns a COPY of an annotation translated by a PDF-space (dx, dy) —
  // used only for live rendering while a drag is in progress; the real
  // geometry isn't touched until the drag commits.
  function applyDelta(a, dx, dy) {
    if (a.type === 'highlight') return { ...a, rects: a.rects.map(r => ({ x0: r.x0 + dx, y0: r.y0 + dy, x1: r.x1 + dx, y1: r.y1 + dy })) }
    if (a.type === 'draw') return { ...a, points: a.points.map(p => ({ x: p.x + dx, y: p.y + dy })) }
    if (a.type === 'note' || a.type === 'text' || a.type === 'image') return { ...a, x: a.x + dx, y: a.y + dy }
    return a
  }
  // The effective annotation to render — mid-drag, shifted to its live position.
  function effAnno(a) { return dragState && dragState.id === a.id ? applyDelta(a, dragState.dx, dragState.dy) : a }

  // One gesture, two outcomes — same pattern Figma/Illustrator use: press on
  // a shape, then either release without moving (= select, or open the
  // note/text editor if that tool's still active) or drag past a small
  // threshold (= move it). Pointer capture keeps move/up events targeting
  // this same shape even once the cursor's left its small hit-area.
  // Reopens the note/text popup editor on an EXISTING annotation, for
  // re-editing — not the placement path (that's handleOverlayPointerDown's
  // own `setEditingNote`/`setEditingText` calls, which create the
  // annotation first). Pulled out so both the "tool's still active" click
  // path below AND the new double-click path (works under the select tool
  // too — see openEditor's own call site) share one implementation.
  function openEditor(a) {
    if (!viewport) return
    const [cx, cy] = viewport.convertToViewportPoint(a.x, a.y)
    if (a.type === 'note') setEditingNote({ id: a.id, x: cx, y: cy, text: a.text })
    else if (a.type === 'text') setEditingText({ id: a.id, x: cx, y: cy, text: a.text })
  }
  function handleShapePointerDown(a, e) {
    e.stopPropagation() // never let this bubble to the SVG root's placement handler — you're touching something that already exists, not asking to place something new here
    if (tool !== 'select') {
      // Not dragging outside select — just the existing click-to-edit (note/text) behavior.
      e.preventDefault() // same native-focus-steal risk as handleOverlayPointerDown — see its own comment
      openEditor(a)
      return
    }
    e.currentTarget.setPointerCapture?.(e.pointerId)
    const rect = canvasRef.current.getBoundingClientRect()
    dragRef.current = { id: a.id, startCss: { x: e.clientX - rect.left, y: e.clientY - rect.top }, moved: false }
  }
  function handleShapePointerMove(e) {
    const d = dragRef.current
    if (!d || !viewport || !canvasRef.current) return
    const rect = canvasRef.current.getBoundingClientRect()
    const curCss = { x: e.clientX - rect.left, y: e.clientY - rect.top }
    if (!d.moved && Math.hypot(curCss.x - d.startCss.x, curCss.y - d.startCss.y) < 4) return // below the drag threshold — could still just be a click
    d.moved = true
    const [sx, sy] = viewport.convertToPdfPoint(d.startCss.x, d.startCss.y)
    const [cx, cy] = viewport.convertToPdfPoint(curCss.x, curCss.y)
    setDragState({ id: d.id, dx: cx - sx, dy: cy - sy })
  }
  function handleShapePointerUp(a, e) {
    e.currentTarget.releasePointerCapture?.(e.pointerId)
    const d = dragRef.current
    dragRef.current = null
    if (d?.moved) {
      // Commit — the live-rendered offset becomes the real, persisted geometry.
      setDragState(current => {
        if (current && current.id === a.id) {
          persistAnnotations(updateAnnotation(annotations, currentPageKey, a.id, applyDelta(a, current.dx, current.dy)))
        }
        return null
      })
      setSelectedAnno(a.id)
      return
    }
    setDragState(null)
    // A clean click (no drag) — select tool behavior.
    setSelectedAnno(a.id)
  }

  // Screen-space (CSS px, relative to the canvas) bounding box for any
  // annotation type — drives both the select-tool outline and its delete
  // chip's position.
  function annoScreenBounds(a) {
    if (!viewport) return null
    if (a.type === 'highlight') {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
      for (const r of a.rects || []) {
        const [ax, ay] = viewport.convertToViewportPoint(r.x0, r.y0)
        const [bx, by] = viewport.convertToViewportPoint(r.x1, r.y1)
        minX = Math.min(minX, ax, bx); maxX = Math.max(maxX, ax, bx)
        minY = Math.min(minY, ay, by); maxY = Math.max(maxY, ay, by)
      }
      if (!isFinite(minX)) return null
      return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
    }
    if (a.type === 'draw') {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
      for (const p of a.points || []) {
        const [x, y] = viewport.convertToViewportPoint(p.x, p.y)
        minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y)
      }
      if (!isFinite(minX)) return null
      return { x: minX - 4, y: minY - 4, w: maxX - minX + 8, h: maxY - minY + 8 }
    }
    if (a.type === 'note') {
      const [cx, cy] = viewport.convertToViewportPoint(a.x, a.y)
      return { x: cx - 9, y: cy - 9, w: 18, h: 18 }
    }
    if (a.type === 'text') {
      const [tx, ty] = viewport.convertToViewportPoint(a.x, a.y)
      const fontPx = (a.fontSize || 14) * viewport.scale
      const lines = (a.text || '').split('\n')
      const w = Math.max(20, ...lines.map(l => l.length * fontPx * 0.55))
      return { x: tx, y: ty - fontPx, w, h: lines.length * fontPx * 1.25 }
    }
    if (a.type === 'image') {
      const [tx, ty] = viewport.convertToViewportPoint(a.x, a.y)
      const [bx, by] = viewport.convertToViewportPoint(a.x + a.w, a.y - a.h)
      return { x: Math.min(tx, bx), y: Math.min(ty, by), w: Math.abs(bx - tx), h: Math.abs(by - ty) }
    }
    return null
  }
  // Ref callback for the note/text-box editor popups below — both are
  // position:fixed at a raw PDF-space-derived {left, top} with no bounds
  // check, so an annotation placed near a page edge (a completely normal
  // place to add one) could render its popup partially or fully off-screen.
  // Same 8px viewport margin ContextMenu.jsx uses. Measures the REAL
  // rendered rect rather than a guessed width, since the text-box editor is
  // user-resizable (resize: 'both'). useCallback keeps this ref's identity
  // stable across re-renders — every keystroke in the note/text-box
  // textarea re-renders this component, and an unstable ref-callback
  // identity would make React detach+reattach (re-firing this clamp) on
  // every one of those, fighting an in-progress resize/reposition instead
  // of only clamping once when the popup first mounts.
  const clampToViewport = useCallback((el) => {
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.right > window.innerWidth - 8) {
      el.style.left = Math.max(8, window.innerWidth - rect.width - 8) + 'px'
    } else if (rect.left < 8) {
      el.style.left = '8px'
    }
    if (rect.bottom > window.innerHeight - 8) {
      el.style.top = Math.max(8, window.innerHeight - rect.height - 8) + 'px'
    } else if (rect.top < 8) {
      el.style.top = '8px'
    }
  }, [])

  function commitNoteText() {
    if (!editingNote) return
    persistAnnotations(updateAnnotation(annotations, currentPageKey, editingNote.id, { text: editingNote.text }))
    setEditingNote(null)
  }
  function commitBoxText() {
    if (!editingText) return
    const trimmed = editingText.text
    if (!trimmed.trim()) {
      persistAnnotations(removeAnnotation(annotations, currentPageKey, editingText.id))
    } else {
      persistAnnotations(updateAnnotation(annotations, currentPageKey, editingText.id, { text: trimmed }))
    }
    setEditingText(null)
  }

  // ── Save / Export ─────────────────────────────────────────────────────────
  function flashToast(msg) { setToast(msg); setTimeout(() => setToast(null), 2200) }

  async function buildExportBytes(sheetsToUse) {
    const bytes = await loadPdfSourceBytes(activeBook)
    const extras = { ...extraBytesRef.current }
    return bakePdf(bytes, extras, sheetsToUse || sheets, annotations)
  }

  // Shared by Export and Split — native Save dialog in Tauri, a plain
  // download in the browser preview.
  async function writePdfOut(bytes, fileName) {
    if (typeof window.__TAURI_INTERNALS__ !== 'undefined') {
      const { save } = await import('@tauri-apps/plugin-dialog')
      const path = await save({ defaultPath: fileName, filters: [{ name: 'PDF', extensions: ['pdf'] }] })
      if (!path) return
      const { writeFile } = await import('@tauri-apps/plugin-fs')
      await writeFile(path, bytes)
    } else {
      const blob = new Blob([bytes], { type: 'application/pdf' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url; a.download = fileName; a.click()
      URL.revokeObjectURL(url)
    }
  }

  // Overwrite the book's own source.pdf with the baked edits. The edit model
  // (sheets/annotations/inserted-file registry) is then reset — those edits
  // are now permanent page content in the new file, not a pending overlay,
  // so keeping the old model around would double-apply it next launch.
  async function handleSave() {
    if (!activeBook || saving || !pdf) return
    setSaving(true)
    try {
      const out = await buildExportBytes()
      await savePdfEdits(activeBook, out)
      await clearSheets(bookId)
      await saveAnnotations(bookId, {})
      extraDocsRef.current = {}
      extraBytesRef.current = {}
      const newDoc = await openPdf({ data: out })
      pdfRef.current = newDoc
      setPdf(newDoc)
      setSrcNumPages(newDoc.numPages)
      const fresh = defaultSheets(newDoc.numPages)
      setSheetsState(fresh)
      setAnnotationsState({})
      setPageNum(p => Math.max(1, Math.min(p, fresh.length)))
      flashToast('Saved')
    } catch (err) {
      console.error('[PdfView] save failed', err)
      flashToast('Save failed')
    } finally {
      setSaving(false)
    }
  }

  // One button, both jobs. Bakes the edits to a temp file, original book
  // pdf untouched either way, then:
  //   1. macOS: the REAL system share sheet (NSSharingServicePicker —
  //      AirDrop, Mail, Messages, Notes, any installed share extension).
  //      This is the one bit of new native UI code in this app and I have
  //      no way to click-test it myself here — first real run, please check
  //      it actually opens.
  //   2. If that errors (not macOS, or the native call fails): reveal the
  //      file selected in Finder/Explorer — right-click → Share still gets
  //      you the OS share sheet, just one extra click.
  //   3. If that's unavailable too (browser preview, no Tauri): fall back
  //      to a plain Save-As dialog — still gets the file, just not "shared."
  async function handleShare() {
    if (!activeBook || saving) return
    setSaving(true)
    try {
      const out = await buildExportBytes()
      const fileName = `${(activeBook.title || 'document').replace(/[/\\:*?"<>|]/g, '_')}.pdf`
      if (isTauri) {
        const { tempDir, join } = await import('@tauri-apps/api/path')
        const { writeFile } = await import('@tauri-apps/plugin-fs')
        const { invoke } = await import('@tauri-apps/api/core')
        const path = await join(await tempDir(), fileName)
        await writeFile(path, out)
        try {
          await invoke('share_file', { path })
        } catch {
          await invoke('reveal_file_selected', { path })
          flashToast('Selected in Finder — right-click to Share')
        }
      } else {
        await writePdfOut(out, fileName)
      }
    } catch (err) {
      console.error('[PdfView] share failed', err)
      flashToast('Share failed')
    } finally {
      setSaving(false)
    }
  }

  // A pdf-lib PDFForm fill (PdfFormPanel) writes straight to the book's own
  // file, bypassing this pipeline — reload so the open doc matches disk.
  async function handleFormApplied() {
    try {
      const bytes = await loadPdfSourceBytes(activeBook)
      const newDoc = await openPdf({ data: bytes })
      pdfRef.current = newDoc
      setPdf(newDoc)
      setSrcNumPages(newDoc.numPages)
      setSheetsState(defaultSheets(newDoc.numPages))
      flashToast('Form values saved')
    } catch (err) {
      console.error('[PdfView] reload after form apply failed', err)
    }
  }

  const numPages = sheets.length
  const pageAnnList = pageAnns()
  const hasPendingEdits = sheetsAreEdited(sheets, srcNumPages) || Object.values(annotations).some(list => list?.length > 0)
  const isTauri = typeof window.__TAURI_INTERNALS__ !== 'undefined'

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div style={{ display:'flex', flexDirection:'column', height:'100%', background:'var(--readerBg)', color:'var(--text)' }}>

      {/* View-specific buttons in the title bar's quick-access strip.
          Zoom/fit moved to a floating pill over the page (see below); Save
          lives in the macOS File menu + ⌘S (App.jsx → gnos:pdf-cmd), not here. */}
      <QuickAccess>
        <button className={`gnos-settings-btn${sidePanel === 'thumbs' ? ' active' : ''}`} title="Pages"
          onClick={() => setSidePanel(p => p === 'thumbs' ? null : 'thumbs')}>
          <LayoutGrid size={14} strokeWidth={1.3} />
        </button>
        <button className={`gnos-settings-btn${sidePanel === 'outline' ? ' active' : ''}`} title="Bookmarks"
          onClick={() => setSidePanel(p => p === 'outline' ? null : 'outline')}>
          <ListTree size={14} strokeWidth={1.3} />
        </button>
        <button className={`gnos-settings-btn${showSearch ? ' active' : ''}`} title="Search (⌘F)"
          onClick={() => setShowSearch(s => !s)}>
          <Search size={14} strokeWidth={1.3} />
        </button>
        <button className={`gnos-settings-btn${sidePanel === 'forms' ? ' active' : ''}`} title="Form fields"
          onClick={() => setSidePanel(p => p === 'forms' ? null : 'forms')}>
          <ClipboardList size={14} strokeWidth={1.3} />
        </button>
        <PdfToolPicker tool={tool} setTool={setTool} toolColor={toolColor} setToolColor={setToolColor} colors={HIGHLIGHT_COLORS} />
        <button className="gnos-settings-btn" title="Share or export a copy — original untouched" disabled={saving} onClick={handleShare}>
          <Share size={14} strokeWidth={1.3} />
        </button>
      </QuickAccess>

      {/* Body: optional side panel + main viewer */}
      <div style={{ flex:1, display:'flex', minHeight:0, overflow:'hidden' }}>
        {sidePanel === 'thumbs' && pdf && (
          <PdfThumbnailPanel
            resolvePage={resolvePage} sheets={sheets} currentIdx={pageNum - 1}
            onJump={handleJumpThumb} onReorder={handleReorder}
            onDelete={handleDeleteSheet} onDuplicate={handleDuplicateSheet} onRotate={handleRotateSheet}
            onInsertBlank={handleInsertBlank} onInsertFile={handleInsertFile} onExportSelected={handleExportSelected}
            isTauri={isTauri}
          />
        )}
        {sidePanel === 'outline' && pdf && (
          <PdfOutlinePanel pdf={pdf} onJump={handleJumpSrcIndex} />
        )}
        {sidePanel === 'forms' && activeBook && (
          <PdfFormPanel activeBook={activeBook} hasPendingEdits={hasPendingEdits} onApplied={handleFormApplied} />
        )}

        <main id="pdf-main-container" style={{ flex:1, overflow:'auto', position:'relative', display:'flex', alignItems:'flex-start', justifyContent:'center', padding:'24px 16px', background:'var(--readerBg)' }}>
          {showSearch && pdf && (
            <PdfSearchPanel pdf={pdf} numSrcPages={srcNumPages} onJump={handleJumpSrcIndex} onClose={() => setShowSearch(false)} />
          )}

          {toast && (
            <div style={{ position:'absolute', top:8, left:'50%', transform:'translateX(-50%)', zIndex:21,
              background:'var(--surface)', border:'1px solid var(--border)', borderRadius:8, padding:'4px 12px',
              fontSize:11.5, color:'var(--textDim)', boxShadow:'0 4px 16px rgba(0,0,0,0.25)' }}>
              {toast}
            </div>
          )}

          {/* Left margin hover chevron — Books-style, no footer bar */}
          {!loading && !error && (
            <div
              onClick={() => setPageNum(p => Math.max(1, p - 1))}
              className="reader-margin-zone reader-margin-zone--left"
              style={{ position:'absolute', top:0, bottom:0, left:0, width:'12%', zIndex:10,
                display:'flex', alignItems:'center', justifyContent:'center', cursor: pageNum <= 1 ? 'default' : 'pointer' }}
            >
              {pageNum > 1 && <ChevronLeft className="reader-margin-arrow" size={28} strokeWidth={2.5} />}
            </div>
          )}
          {/* Right margin hover chevron */}
          {!loading && !error && (
            <div
              onClick={() => setPageNum(p => Math.min(numPages, p + 1))}
              className="reader-margin-zone reader-margin-zone--right"
              style={{ position:'absolute', top:0, bottom:0, right:0, width:'12%', zIndex:10,
                display:'flex', alignItems:'center', justifyContent:'center', cursor: pageNum >= numPages ? 'default' : 'pointer' }}
            >
              {pageNum < numPages && <ChevronRight className="reader-margin-arrow" size={28} strokeWidth={2.5} />}
            </div>
          )}

          {loading && (
            <div style={{ display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', height:'100%', gap:20 }}>
              <div style={{ width:140, height:190, borderRadius:8, overflow:'hidden', display:'flex', alignItems:'flex-end', padding:0, boxSizing:'border-box', boxShadow:'0 8px 32px rgba(0,0,0,0.3)', background:`linear-gradient(135deg,${c1},${c2})` }}>
                {coverDataUrl
                  ? <img src={coverDataUrl} alt="" style={{ width:'100%', height:'100%', objectFit:'cover' }} />
                  : <span style={{ color:'rgba(255,255,255,0.9)', fontSize:11, fontWeight:700, fontFamily:'Georgia,serif', lineHeight:1.3, padding:12 }}>{activeBook?.title}</span>
                }
              </div>
              <div style={{ display:'flex', alignItems:'center', gap:8, color:'var(--textDim)', fontSize:12 }}>
                <div className="spinner" /><span>Loading PDF…</span>
              </div>
            </div>
          )}

          {error && (
            <div style={{ display:'flex', flexDirection:'column', alignItems:'center', gap:16, padding:40, textAlign:'center' }}>
              <Book size={48} strokeWidth={1.6} style={{ opacity: 0.3 }} />
              <p style={{ color:'var(--textDim)', fontSize:13, maxWidth:340, lineHeight:1.6 }}>{error}</p>
              <button onClick={() => setView('library')} style={{ background:'var(--accent)', color:'var(--bg)', border:'none', borderRadius:8, padding:'8px 18px', cursor:'pointer', fontSize:13 }}>
                Back to Library
              </button>
            </div>
          )}

          {!loading && !error && (
            <div
              style={{ position: 'relative', boxShadow:'0 8px 40px rgba(0,0,0,0.4)', borderRadius:2, overflow:'hidden', background:'#fff', display:'inline-block', cursor: TOOL_CURSOR[tool] }}
              onMouseUp={handlePageMouseUp}
              onClick={() => { if (tool === 'select') setSelectedAnno(null) }}
            >
              <canvas ref={canvasRef} style={{ display: 'block' }} />
              {/* Text layer for copy-paste — positioned exactly over the canvas.
                  Positioning and the transparent text come from the bundled
                  pdf_viewer.css; the old inline opacity:0.2 was a stand-in for
                  that stylesheet and left ghost text visible over the page. */}
              <div ref={textLayerRef} className="textLayer" />

              {/* Annotation overlay — highlights/notes/text/drawing, positioned
                  in PDF user-space and converted to viewport px on every render
                  so it stays correct across zoom. Root pointer-events is off
                  for the select/highlight tools so clicks/selection pass
                  through to the text layer beneath; individual shapes opt
                  back in so they're clickable under select (delete) or their
                  own placing tool (re-edit note/text). */}
              {viewport && (
                <svg
                  width={viewport.width} height={viewport.height}
                  style={{ position:'absolute', top:0, left:0, zIndex:6, pointerEvents: OVERLAY_ACTIVE_TOOLS.includes(tool) ? 'auto' : 'none' }}
                  onPointerDown={handleOverlayPointerDown}
                  onPointerMove={handleOverlayPointerMove}
                  onPointerUp={handleOverlayPointerUp}
                >
                  {pageAnnList.map(raw => {
                    const a = effAnno(raw) // live-shifted while raw.id is mid-drag, else identical to raw
                    const dragHandlers = {
                      onPointerDown: e => handleShapePointerDown(raw, e),
                      onPointerMove: handleShapePointerMove,
                      onPointerUp: e => handleShapePointerUp(raw, e),
                    }
                    if (a.type === 'highlight') {
                      return a.rects.map((r, i) => {
                        const [ax, ay] = viewport.convertToViewportPoint(r.x0, r.y0)
                        const [bx, by] = viewport.convertToViewportPoint(r.x1, r.y1)
                        return (
                          <rect key={`${a.id}_${i}`} x={Math.min(ax, bx)} y={Math.min(ay, by)} width={Math.abs(bx - ax)} height={Math.abs(by - ay)}
                            fill={a.color} opacity={0.35}
                            style={{ pointerEvents: tool === 'select' ? 'auto' : 'none', cursor: tool === 'select' ? 'grab' : 'default' }}
                            {...dragHandlers} />
                        )
                      })
                    }
                    if (a.type === 'draw') {
                      const pts = a.points.map(p => viewport.convertToViewportPoint(p.x, p.y).join(',')).join(' ')
                      return (
                        <polyline key={a.id} points={pts} fill="none" stroke={a.color} strokeWidth={a.width || 2}
                          strokeLinecap="round" strokeLinejoin="round"
                          style={{ pointerEvents: tool === 'select' ? 'auto' : 'none', cursor: tool === 'select' ? 'grab' : 'default' }}
                          {...dragHandlers} />
                      )
                    }
                    if (a.type === 'note') {
                      const [cx, cy] = viewport.convertToViewportPoint(a.x, a.y)
                      return (
                        // BUG FIXED HERE ("notes display what they say"): the
                        // icon alone gives no way to read a note's content
                        // without opening its editor — a native SVG <title>
                        // is a real (browser-rendered) hover tooltip, no new
                        // UI needed. Falls back to a placeholder for a note
                        // that's still empty, so hovering a fresh one doesn't
                        // just show blank.
                        //
                        // BUG FIXED HERE TOO ("text box actually function" —
                        // same root cause on both types): re-editing only
                        // ever worked while the note/text TOOL was still the
                        // active tool (handleShapePointerDown's `tool !==
                        // 'select'` branch) — the moment placing a note reset
                        // the tool to 'select' (which happens immediately,
                        // see handleOverlayPointerDown), clicking that same
                        // note again only ever selected/dragged it, with no
                        // way back into its text at all. Double-click now
                        // reopens the editor regardless of which tool is
                        // active, the common convention (Preview.app,
                        // Acrobat) and independent of the select-tool's own
                        // single-click-to-select/drag behavior.
                        <g key={a.id} style={{ pointerEvents:'auto', cursor: tool === 'select' ? 'grab' : 'pointer' }} {...dragHandlers} onDoubleClick={e => { e.stopPropagation(); openEditor(a) }}>
                          <title>{a.text?.trim() ? a.text : 'Empty note — double-click to edit'}</title>
                          <rect x={cx - 9} y={cy - 9} width={18} height={18} rx={3} fill={a.color} stroke="#fff" strokeWidth={1.5} />
                          <text x={cx} y={cy + 3.5} textAnchor="middle" fontSize={10} fontWeight={700} fill="#1a1a1a">N</text>
                        </g>
                      )
                    }
                    if (a.type === 'text') {
                      const [tx, ty] = viewport.convertToViewportPoint(a.x, a.y)
                      const fontPx = (a.fontSize || 14) * viewport.scale
                      const lines = (a.text || '').split('\n')
                      return (
                        // Double-click to re-edit — see the 'note' case above for why.
                        <g key={a.id} style={{ pointerEvents:'auto', cursor: tool === 'select' ? 'grab' : 'pointer' }} {...dragHandlers} onDoubleClick={e => { e.stopPropagation(); openEditor(a) }}>
                          {lines.map((line, i) => (
                            <text key={i} x={tx} y={ty + i * fontPx * 1.25} fontSize={fontPx} fill={a.color}>{line}</text>
                          ))}
                        </g>
                      )
                    }
                    if (a.type === 'image') {
                      const [tx, ty] = viewport.convertToViewportPoint(a.x, a.y)
                      const [bx, by] = viewport.convertToViewportPoint(a.x + a.w, a.y - a.h)
                      return (
                        <image key={a.id} href={a.dataUrl} preserveAspectRatio="none"
                          x={Math.min(tx, bx)} y={Math.min(ty, by)} width={Math.abs(bx - tx)} height={Math.abs(by - ty)}
                          style={{ pointerEvents: tool === 'select' ? 'auto' : 'none', cursor: tool === 'select' ? 'grab' : 'default' }}
                          {...dragHandlers} />
                      )
                    }
                    return null
                  })}
                  {/* Select-tool outline — the only visual feedback that
                      something's selected now that a click no longer
                      deletes on the spot (see handleShapePointerUp). Tracks
                      the live drag position via effAnno. */}
                  {tool === 'select' && selectedAnno && (() => {
                    const raw = pageAnnList.find(a => a.id === selectedAnno)
                    const b = raw && annoScreenBounds(effAnno(raw))
                    if (!b) return null
                    return (
                      <rect x={b.x - 4} y={b.y - 4} width={b.w + 8} height={b.h + 8} rx={3}
                        fill="none" stroke="var(--accent)" strokeWidth={1.5} strokeDasharray="4 3" pointerEvents="none" />
                    )
                  })()}
                  {drawPreview && drawPreview.length > 1 && (
                    <polyline points={drawPreview.map(p => `${p.x},${p.y}`).join(' ')} fill="none"
                      stroke={HIGHLIGHT_COLORS[toolColor]} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" opacity={0.85} />
                  )}
                </svg>
              )}

              {/* Delete chip for the selected annotation — portaled to
                  <body> (see popups below) so it's never clipped by this
                  page card's overflow:hidden near an edge. */}
              {tool === 'select' && selectedAnno && !dragState && viewport && canvasRef.current && (() => {
                const anno = pageAnnList.find(a => a.id === selectedAnno)
                const b = anno && annoScreenBounds(anno)
                if (!b) return null
                const canvasBox = canvasRef.current.getBoundingClientRect()
                return createPortal(
                  <button
                    onClick={() => { handleDeleteAnnotation(selectedAnno); setSelectedAnno(null) }}
                    title="Delete (or press Delete/Backspace)"
                    style={{
                      position: 'fixed', left: canvasBox.left + b.x + b.w + 4, top: canvasBox.top + b.y - 4,
                      zIndex: 9999, width: 22, height: 22, borderRadius: 6, padding: 0,
                      background: '#f85149', border: '1.5px solid #fff', color: '#fff',
                      display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
                      boxShadow: '0 2px 8px rgba(0,0,0,0.35)',
                    }}
                  >
                    <Trash2 size={12} strokeWidth={1.6} />
                  </button>,
                  document.body
                )
              })()}

              {/* Popups below float free of the page — portaled to <body> at
                  `position:fixed`, not clipped by this card's overflow:hidden
                  (which near a page edge used to cut the editor off) and not
                  scrolled/zoomed with the page underneath. */}
              {editingNote && canvasRef.current && (() => {
                const box = canvasRef.current.getBoundingClientRect()
                return createPortal(
                  <div onClick={e => e.stopPropagation()}
                    ref={clampToViewport}
                    style={{
                    position:'fixed', left: box.left + editingNote.x + 12, top: Math.max(4, box.top + editingNote.y - 8), zIndex:9999, width:200,
                    background:'color-mix(in srgb, var(--surfaceAlt) 78%, transparent)',
                    backdropFilter:'blur(14px)', WebkitBackdropFilter:'blur(14px)',
                    border:'none', borderRadius:8, padding:8,
                  }}>
                    <textarea ref={noteTextareaRef} rows={3} value={editingNote.text}
                      onChange={e => {
                        const text = e.target.value
                        setEditingNote(n => ({ ...n, text }))
                        // Write-through on every keystroke, not just on blur/Done — a note
                        // that only saved on a clean blur was too easy to lose (switching
                        // pages, closing the panel, anything that skipped the blur).
                        persistAnnotations(updateAnnotation(annotations, currentPageKey, editingNote.id, { text }))
                      }}
                      placeholder="Note…"
                      style={{ width:'100%', boxSizing:'border-box', background:'var(--bg)', border:'1px solid var(--border)', borderRadius:4, color:'var(--text)', fontSize:11, padding:'4px 6px', fontFamily:'inherit', resize:'none', outline:'none' }} />
                    <div style={{ display:'flex', justifyContent:'space-between', marginTop:6 }}>
                      <button onClick={() => { handleDeleteAnnotation(editingNote.id); setEditingNote(null) }}
                        style={{ background:'none', border:'none', color:'#f85149', fontSize:11, cursor:'pointer', padding:0 }}>Delete</button>
                      <button onClick={commitNoteText}
                        style={{ background:'none', border:'none', color:'var(--accent)', fontSize:11, fontWeight:600, cursor:'pointer', padding:0 }}>Done</button>
                    </div>
                  </div>,
                  document.body
                )
              })()}

              {/* Text-box editor. Sized and bordered to actually stand out
                  (thin dashed 1px read as "invisible" in practice) — solid
                  accent border + a soft shadow, so it's obvious something
                  landed the moment you click with the Text tool. */}
              {editingText && canvasRef.current && (() => {
                const box = canvasRef.current.getBoundingClientRect()
                return createPortal(
                  <div onClick={e => e.stopPropagation()}
                    ref={clampToViewport}
                    style={{ position:'fixed', left: box.left + editingText.x, top: box.top + editingText.y - 12, zIndex:9999 }}>
                    <textarea ref={boxTextareaRef} rows={2} value={editingText.text}
                      onChange={e => {
                        const text = e.target.value
                        setEditingText(t => ({ ...t, text }))
                        persistAnnotations(updateAnnotation(annotations, currentPageKey, editingText.id, { text }))
                      }}
                      onBlur={commitBoxText}
                      onKeyDown={e => { if (e.key === 'Escape') commitBoxText() }}
                      placeholder="Type…"
                      style={{
                        minWidth:140, minHeight:32, background:'#fff', border:'2px solid var(--accent)', borderRadius:6,
                        color:'#1a1a1a', fontSize:14, padding:'5px 7px', fontFamily:'inherit', resize:'both', outline:'none',
                        boxShadow:'0 8px 24px rgba(0,0,0,0.35)',
                      }} />
                  </div>,
                  document.body
                )
              })()}

              {/* Page furniture — Books-style quiet numbers on the paper, no footer bar.
                  Nav = margin hover chevrons, keys, trackpad; jump = click the page number. */}
              <span className="reader-pagenum" style={{ left: '50%', cursor: 'pointer' }}
                onMouseEnter={() => setPagenumHover(true)}
                onMouseLeave={() => setPagenumHover(false)}
                onClick={() => setPageInput(pageNum)}>
                {pageInput !== null
                  ? <input type="number" min={1} max={numPages} value={pageInput} autoFocus
                      style={{ width:44, background:'transparent', border:'none', borderBottom:'1px solid var(--textDim)', color:'var(--text)', fontSize:'inherit', textAlign:'center', outline:'none', padding:'0 2px' }}
                      onClick={e => e.stopPropagation()}
                      onChange={e => setPageInput(e.target.value)}
                      onBlur={e => { const n = parseInt(e.target.value, 10); if (n >= 1 && n <= numPages) setPageNum(n); setPageInput(null) }}
                      onKeyDown={e => { if (e.key === 'Enter') { const n = parseInt(e.target.value, 10); if (n >= 1 && n <= numPages) setPageNum(n); setPageInput(null) } if (e.key === 'Escape') setPageInput(null) }} />
                  : (pagenumHover ? `${pageNum} of ${numPages}` : `${pageNum}`)
                }
              </span>
              <span className="reader-pagesleft">
                {numPages - pageNum <= 0 ? 'last page' : numPages - pageNum === 1 ? '1 page left' : `${numPages - pageNum} pages left`}
              </span>
            </div>
          )}

          {/* Zoom/fit — Excalidraw-style floating pill, bottom-left of the page area */}
          {!loading && !error && (
            <div style={{
              position:'absolute', left:14, bottom:14, zIndex:15, display:'flex', alignItems:'center',
              background:'var(--surface)', border:'1px solid var(--border)', borderRadius:8,
              boxShadow:'0 4px 16px rgba(0,0,0,0.25)', overflow:'hidden',
            }}>
              <button onClick={() => setScale(s => Math.max(0.3, +(s - 0.15).toFixed(2)))} title="Zoom out"
                style={{ width:28, height:28, background:'none', border:'none', color:'var(--text)', fontSize:15, cursor:'pointer' }}>−</button>
              <button onClick={() => setScale(fitScale)} title="Fit to screen"
                style={{ height:28, padding:'0 8px', background:'none', border:'none', borderLeft:'1px solid var(--border)', borderRight:'1px solid var(--border)', color:'var(--textDim)', fontSize:11, fontWeight:600, fontVariantNumeric:'tabular-nums', cursor:'pointer', minWidth:44 }}>
                {Math.round(scale * 100)}%
              </button>
              <button onClick={() => setScale(s => Math.min(3, +(s + 0.15).toFixed(2)))} title="Zoom in"
                style={{ width:28, height:28, background:'none', border:'none', color:'var(--text)', fontSize:15, cursor:'pointer' }}>+</button>
            </div>
          )}
        </main>
      </div>
    </div>
  )
}
