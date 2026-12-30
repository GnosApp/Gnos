// Pure utility functions — no DOM, no React, no side-effects.
// Safe to import anywhere including workers.

// ── File reading ──────────────────────────────────────────────────────────────

export function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error('FileReader failed'))
    reader.readAsDataURL(file)
  })
}

// ── String helpers ────────────────────────────────────────────────────────────

export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function naturalCompare(a, b) {
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' })
}

export function truncate(str, max) {
  return str.length > max ? str.slice(0, max) + '…' : str
}

// ── Cover colours ─────────────────────────────────────────────────────────────

// One flat colour per cover, like notes, sketches and decks. All are dark enough
// for white text. The default note purple is left out so books stand apart.
const BOOK_COLORS = [
  '#0d5eaf', '#1a6b3a', '#7a1f6e', '#a32626', '#00707a',
  '#8a4b14', '#3f4a9e', '#5d4037', '#37505c', '#94305c',
]

function hashSeed(str = '') {
  let hash = 0
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash) + str.charCodeAt(i)
    hash |= 0
  }
  return Math.abs(hash)
}

/** The cover colour for a book without artwork. The same title always gets the
 *  same colour. */
export function bookCoverColor(title = '') {
  return BOOK_COLORS[hashSeed(title) % BOOK_COLORS.length]
}

/** The background a library item's cover has when it has no image. One place, so
 *  the sidebar, search, collection previews and cards always agree. */
export function coverBackground(item) {
  const isDeck = item._isDeck || item._isFd || Array.isArray(item.cards)
  if (isDeck) return item.color || '#6b3fa0'
  if (item._isSketchbook || item._isSb) return item.coverColor || item.gnos_canvasBg || '#0d5eaf'
  if (item._isNotebook || item._isNb) return item.coverColor || '#2d1b69'
  if (item.type === 'audio' && item.coverColor) return item.coverColor
  return bookCoverColor(item.title)
}

/** Font size for a title on a cover: smaller when its longest word would
 *  otherwise be cut in two ("Lighthou/se"). */
export function coverTitleSize(title = '', { base = 13, min = 7.5, fits = 8 } = {}) {
  const longest = Math.max(0, ...String(title).split(/[\s-]+/).map(w => w.length))
  return longest <= fits ? base : Math.max(min, Math.round(base * fits / longest * 10) / 10)
}

// ── Time formatting ───────────────────────────────────────────────────────────

export function formatTime(seconds) {
  if (!isFinite(seconds) || seconds < 0) return '0:00'
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = Math.floor(seconds % 60)
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  return `${m}:${String(s).padStart(2, '0')}`
}

// ── ID generation ─────────────────────────────────────────────────────────────

export function makeId(prefix = 'id') {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
}

// ── Audio file detection ──────────────────────────────────────────────────────

export const AUDIO_EXTENSIONS = /\.(mp3|m4b|m4a|wav|ogg|flac|aac|opus)$/i

export function isAudioFile(filename) {
  return AUDIO_EXTENSIONS.test(filename)
}

export function cleanFilename(filename) {
  return filename
    .replace(AUDIO_EXTENSIONS, '')
    .replace(/[_-]/g, ' ')
    .trim()
}