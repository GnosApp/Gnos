// PDF annotation model for PdfView — highlights, sticky notes, freehand
// drawing. Geometry is stored in raw PDF user-space points (the page's own
// coordinate system: origin at the page's lower-left corner, y-up, unscaled),
// via pdf.js's `viewport.convertToPdfPoint(cssX, cssY)`. That space survives
// zoom and pan untouched and lines up directly with pdf-lib's page space at
// export — see pdfExport.js.
//
// Keyed by [bookId][pageKey] — pageKey comes from pdfSheets.sheetPageKey(),
// NOT the sheet's array position — so annotations follow a page through
// reorder, and a duplicated page naturally shares them with its source.
import { getJSON, setJSON } from '@/lib/storage'

const KEY = 'pdf_annotations'

let _cache = null
async function loadAll() {
  if (!_cache) _cache = (await getJSON(KEY, null)) || {}
  return _cache
}
async function saveAll() {
  await setJSON(KEY, _cache || {})
}

export async function loadAnnotations(bookId) {
  const all = await loadAll()
  return all[bookId] || {}
}

export async function saveAnnotations(bookId, byPage) {
  const all = await loadAll()
  all[bookId] = byPage
  await saveAll()
}

// Re-keys a quick-view scratch book's annotations to the real library id
// assigned on import — see migrateSheetsBookId in pdfSheets.js (same shape,
// kept alongside its own KEY/_cache rather than shared, same as every other
// pair of functions in these two sibling files).
export async function migrateAnnotationsBookId(oldId, newId) {
  const all = await loadAll()
  if (!(oldId in all)) return
  all[newId] = all[oldId]
  delete all[oldId]
  await saveAll()
}

export function newId() {
  return `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

export const HIGHLIGHT_COLORS = {
  yellow: '#f5d90a',
  green:  '#3ddc84',
  blue:   '#4aa3ff',
  pink:   '#ff6fa5',
}

export function addAnnotation(byPage, srcIndex, anno) {
  const list = byPage[srcIndex] || []
  return { ...byPage, [srcIndex]: [...list, anno] }
}

export function removeAnnotation(byPage, srcIndex, id) {
  const list = byPage[srcIndex] || []
  return { ...byPage, [srcIndex]: list.filter(a => a.id !== id) }
}

export function updateAnnotation(byPage, srcIndex, id, patch) {
  const list = byPage[srcIndex] || []
  return { ...byPage, [srcIndex]: list.map(a => a.id === id ? { ...a, ...patch } : a) }
}
