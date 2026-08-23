// Bakes PdfView's edit model (page sheets + annotations) into real PDF bytes
// via pdf-lib. Runs fully client-side — no network, matches the Tauri app's
// local-only requirement.
//
// Coordinate note: pdf-lib's draw*() calls and pdf.js's
// `viewport.convertToPdfPoint()` both work in the page's own default
// (unrotated) content-stream space, so annotation geometry captured in
// pdfAnnotations.js needs no transform here even for a page carrying extra
// rotation — the rotation flag spins the whole page, content and annotations
// together, at view time.
import { PDFDocument, rgb, degrees, StandardFonts } from 'pdf-lib'
import { sheetPageKey } from '@/lib/pdfSheets'
import { dataUrlToBytes } from '@/lib/storage'

function hexToRgb01(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '')
  if (!m) return rgb(1, 0.85, 0.1)
  const n = parseInt(m[1], 16)
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255)
}

/**
 * @param {Uint8Array} mainBytes the book's own pdf
 * @param {Record<string, Uint8Array>} extraSourceBytes other pdfs pages were
 *   inserted from, keyed by the same `source` string those sheets carry
 * @param {{id:string, source:string, srcIndex:number|null, rotation:number, blankSize?:{w:number,h:number}}[]} sheets
 * @param {Record<string, any[]>} annotationsByPage keyed by sheetPageKey()
 * @returns {Promise<Uint8Array>}
 */
export async function bakePdf(mainBytes, extraSourceBytes, sheets, annotationsByPage) {
  const srcDocs = { main: await PDFDocument.load(mainBytes, { ignoreEncryption: true }) }
  for (const [key, bytes] of Object.entries(extraSourceBytes || {})) {
    srcDocs[key] = await PDFDocument.load(bytes, { ignoreEncryption: true })
  }

  const outDoc = await PDFDocument.create()

  const allAnns = sheets.flatMap(s => annotationsByPage[sheetPageKey(s)] || [])
  const needsFont = allAnns.some(a => a.type === 'note' || a.type === 'text')
  const font = needsFont ? await outDoc.embedFont(StandardFonts.Helvetica) : null
  // Cache embedded images by dataUrl — the same inserted image often repeats
  // across pages/annotations.
  const imageCache = new Map()
  async function embedImage(dataUrl) {
    if (imageCache.has(dataUrl)) return imageCache.get(dataUrl)
    const bytes = dataUrlToBytes(dataUrl)
    const img = /^data:image\/png/i.test(dataUrl) ? await outDoc.embedPng(bytes) : await outDoc.embedJpg(bytes)
    imageCache.set(dataUrl, img)
    return img
  }

  for (const sheet of sheets) {
    let page
    if (sheet.source === 'blank') {
      const { w, h } = sheet.blankSize || { w: 612, h: 792 }
      page = outDoc.addPage([w, h])
    } else {
      const doc = srcDocs[sheet.source]
      if (!doc) continue // source doc missing (e.g. an insert-from-file whose bytes didn't survive a reload) — skip rather than crash the export
      const [copied] = await outDoc.copyPages(doc, [sheet.srcIndex])
      page = outDoc.addPage(copied)
    }

    if (sheet.rotation) {
      const base = page.getRotation().angle || 0
      page.setRotation(degrees((base + sheet.rotation) % 360))
    }

    const anns = annotationsByPage[sheetPageKey(sheet)] || []
    for (const a of anns) {
      try { await drawAnnotation(page, a, font, embedImage) } catch { /* one bad annotation shouldn't sink the export */ }
    }
  }

  return outDoc.save()
}

async function drawAnnotation(page, a, font, embedImage) {
  if (a.type === 'highlight') {
    const color = hexToRgb01(a.color)
    for (const r of a.rects || []) {
      const x = Math.min(r.x0, r.x1), y = Math.min(r.y0, r.y1)
      const width = Math.abs(r.x1 - r.x0), height = Math.abs(r.y1 - r.y0)
      if (width <= 0 || height <= 0) continue
      page.drawRectangle({ x, y, width, height, color, opacity: 0.35 })
    }
  } else if (a.type === 'draw') {
    const pts = a.points || []
    if (pts.length < 2) return
    const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ')
    page.drawSvgPath(d, {
      borderColor: hexToRgb01(a.color),
      borderWidth: a.width || 2,
      borderOpacity: 0.9,
      color: undefined,
    })
  } else if (a.type === 'note') {
    const color = hexToRgb01(a.color)
    page.drawCircle({ x: a.x, y: a.y, size: 8, color, opacity: 0.9 })
    if (font) {
      page.drawText('N', { x: a.x - 3, y: a.y - 3.5, size: 8, font, color: rgb(1, 1, 1) })
    }
  } else if (a.type === 'text') {
    if (!font || !a.text) return
    const size = a.fontSize || 14
    const lines = a.text.split('\n')
    lines.forEach((line, i) => {
      page.drawText(line, { x: a.x, y: a.y - i * size * 1.25, size, font, color: hexToRgb01(a.color) })
    })
  } else if (a.type === 'image') {
    if (!a.dataUrl) return
    const img = await embedImage(a.dataUrl)
    page.drawImage(img, { x: a.x, y: a.y - a.h, width: a.w, height: a.h })
  }
}
