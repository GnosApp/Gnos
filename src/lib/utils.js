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

const COVER_PALETTES = [
  // Blues
  ['#0d2137', '#1565c0'], ['#0a1628', '#0d5eaf'],
  // Purples
  ['#2a0a3e', '#7b2d8b'], ['#1c0a2e', '#5c35a0'],
  // Greens
  ['#0a2213', '#1b6b3a'], ['#082a10', '#2e7d32'],
  // Reds / Crimsons
  ['#2a0808', '#8b1a1a'], ['#1e0505', '#b71c1c'],
  // Teals / Cyans
  ['#062020', '#00695c'], ['#041c1c', '#006064'],
  // Oranges / Ambers
  ['#1e0f00', '#e65100'], ['#1a0c00', '#bf360c'],
  // Pinks / Roses
  ['#2a0820', '#880e4f'], ['#1e061a', '#ad1457'],
  // Indigos
  ['#080e2a', '#283593'], ['#0a0f26', '#1a237e'],
  // Warm earth
  ['#1a0f00', '#5d4037'], ['#140800', '#4e342e'],
  // Slate
  ['#0d1117', '#263238'], ['#111827', '#1e3a5f'],
]

export function generateCoverColor(title = '') {
  let hash = 0
  for (let i = 0; i < title.length; i++) {
    hash = ((hash << 5) - hash) + title.charCodeAt(i)
    hash |= 0
  }
  return COVER_PALETTES[Math.abs(hash) % COVER_PALETTES.length]
}

// ── Silk-style placeholder cover ────────────────────────────────────────────
// Soft, low-contrast, multi-hue satin blend — muted instead of a saturated
// two-stop gradient, so it reads as fabric/light rather than a flat swatch.
// Same title always produces the same result (seeded from the title hash).

function hashSeed(str = '') {
  let hash = 0
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash) + str.charCodeAt(i)
    hash |= 0
  }
  return Math.abs(hash)
}

// Muted hue families (HSL hue degrees) — kept desaturated + mid-lightness so
// blends stay soft like silk rather than punchy like a poster.
const SILK_HUES = [210, 250, 280, 320, 20, 45, 165, 190]

export function generateSilkCover(title = '') {
  const seed = hashSeed(title)
  const h1 = SILK_HUES[seed % SILK_HUES.length]
  const h2 = SILK_HUES[(seed >> 3) % SILK_HUES.length]
  const angle = 20 + (seed % 140) // 20–160deg diagonal flow
  const c1 = `hsl(${h1} 38% 22%)`
  const c2 = `hsl(${h2} 32% 34%)`
  const c3 = `hsl(${(h1 + h2) / 2} 26% 44%)`
  // Two soft radial highlights (sheen) layered over a diagonal base blend
  return [
    `radial-gradient(circle at ${20 + (seed % 30)}% ${15 + (seed % 20)}%, hsla(${h2} 40% 70% / 0.22), transparent 55%)`,
    `radial-gradient(circle at ${70 - (seed % 25)}% ${80 - (seed % 20)}%, hsla(${h1} 35% 60% / 0.16), transparent 60%)`,
    `linear-gradient(${angle}deg, ${c1}, ${c3} 50%, ${c2})`,
  ].join(', ')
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