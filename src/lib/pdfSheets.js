// PDF page-management model for PdfView — reorder / delete / duplicate /
// rotate / insert blank / insert-from-another-file.
//
// The unit of edit is a "sheet": one output page. `source` says where its
// content comes from: 'main' (the book's own pdf — `srcIndex` is the 0-based
// page index into it), 'blank' (a fresh blank page — `blankSize` is its
// {w,h} in pt), or an external-doc key (a page inserted from a DIFFERENT
// pdf the user picked — `srcIndex` indexes THAT file, and the file's bytes
// live in PdfView's in-memory extraDocs registry, keyed the same way; they
// are NOT persisted — an insert-from-file only survives until the next Save
// bakes it into the book's own pdf, or the app restarts). A duplicated page
// is just two sheets with the same source+srcIndex. Deleting a page removes
// its sheet from the array — the original bytes are never touched until
// export bakes a new file.
//
// Extra `rotation` (0/90/180/270, added on top of the page's own /Rotate) is
// baked at export and previewed on the thumbnail only — the main reading
// canvas always renders the page's native rotation, so annotation geometry
// (stored in raw PDF user-space, see pdfAnnotations.js) never has to account
// for it.
import { getJSON, setJSON } from '@/lib/storage'

const KEY = 'pdf_sheets'

let _cache = null
async function loadAll() {
  if (!_cache) _cache = (await getJSON(KEY, null)) || {}
  return _cache
}
async function saveAll() {
  await setJSON(KEY, _cache || {})
}

function newId() {
  return `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

export function defaultSheets(numPages) {
  return Array.from({ length: numPages }, (_, i) => ({
    id: `s${i}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
    source: 'main', srcIndex: i, rotation: 0,
  }))
}

// Stable key for annotation lookup — one page's worth of annotations follow
// it regardless of reorder. Blank pages have no shared "source page" to key
// off of, so each blank sheet is its own independent key.
export function sheetPageKey(sheet) {
  if (sheet.source === 'blank') return `blank:${sheet.id}`
  return `${sheet.source}:${sheet.srcIndex}`
}

export async function loadSheets(bookId, numPages) {
  const all = await loadAll()
  const saved = all[bookId]
  if (Array.isArray(saved) && saved.length) {
    // Back-compat: sheets saved before `source` existed were always 'main'.
    return saved.map(s => s.source ? s : { ...s, source: 'main' })
  }
  return defaultSheets(numPages)
}

export async function saveSheets(bookId, sheets) {
  const all = await loadAll()
  all[bookId] = sheets
  await saveAll()
}

export async function clearSheets(bookId) {
  const all = await loadAll()
  delete all[bookId]
  await saveAll()
}

// Re-keys a quick-view scratch book's sheets to the real library id assigned
// on import, so page reorder/delete/rotate done before "Push to Gnos" isn't
// lost. No-op if the scratch id never had any (the common case — most PDFs
// are opened, read, and pushed without touching the page-management panel).
export async function migrateSheetsBookId(oldId, newId) {
  const all = await loadAll()
  if (!(oldId in all)) return
  all[newId] = all[oldId]
  delete all[oldId]
  await saveAll()
}

export function reorderSheets(sheets, fromIdx, toIdx) {
  const next = sheets.slice()
  const [moved] = next.splice(fromIdx, 1)
  next.splice(toIdx, 0, moved)
  return next
}

export function deleteSheet(sheets, idx) {
  return sheets.filter((_, i) => i !== idx)
}

export function duplicateSheet(sheets, idx) {
  const next = sheets.slice()
  const src = next[idx]
  next.splice(idx + 1, 0, { ...src, id: newId() })
  return next
}

export function rotateSheet(sheets, idx, delta) {
  return sheets.map((s, i) => i === idx
    ? { ...s, rotation: ((s.rotation + delta) % 360 + 360) % 360 }
    : s)
}

export function blankSheet(w, h) {
  return { id: newId(), source: 'blank', srcIndex: null, rotation: 0, blankSize: { w, h } }
}

export function externalSheet(extKey, pageIndex) {
  return { id: newId(), source: extKey, srcIndex: pageIndex, rotation: 0 }
}

// Inserts one or more new sheets right after `idx` (-1 = at the very start).
export function insertSheetsAfter(sheets, idx, newSheets) {
  const next = sheets.slice()
  next.splice(idx + 1, 0, ...newSheets)
  return next
}

// True once sheets diverge from the original 1:1, unrotated order — gates
// whether the export pipeline needs to run at all vs. just reading the file.
export function sheetsAreEdited(sheets, numPages) {
  if (sheets.length !== numPages) return true
  return sheets.some((s, i) => s.source !== 'main' || s.srcIndex !== i || s.rotation !== 0)
}
