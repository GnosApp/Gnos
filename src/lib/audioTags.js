// ─────────────────────────────────────────────────────────────────────────────
// audioTags.js
// Minimal, dependency-free reader for embedded cover art in audio files.
// Covers the two formats Gnos actually imports:
//   - ID3v2 (mp3)       → APIC frame
//   - MP4 / M4A / M4B   → moov.udta.meta.ilst.covr atom
// Not a general tag library — just enough to pull front-cover art bytes out
// so importAudioFile() can populate coverDataUrl. Returns null on anything
// unrecognized/malformed rather than throwing, since missing art is fine.
// ─────────────────────────────────────────────────────────────────────────────

const textDecoder = new TextDecoder('latin1')

function bytesToDataUrl(bytes, mime) {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk))
  }
  return `data:${mime};base64,${btoa(binary)}`
}

// ── ID3v2 (mp3) ─────────────────────────────────────────────────────────────
// Header: "ID3", ver(2), flags(1), size(4, synchsafe)
// Frame:  id(4), size(4, synchsafe in v2.4 / plain in v2.3), flags(2)
// APIC:   encoding(1), mime(cstr), pictureType(1), description(cstr), data...

function synchsafeToInt(b0, b1, b2, b3) {
  return ((b0 & 0x7f) << 21) | ((b1 & 0x7f) << 14) | ((b2 & 0x7f) << 7) | (b3 & 0x7f)
}

function readCString(view, offset, end, encoding) {
  // encoding 0/3 = latin1/utf8 (single-byte null terminator), 1/2 = utf16 (double-byte)
  const wide = encoding === 1 || encoding === 2
  let i = offset
  if (wide) {
    while (i + 1 < end && !(view.getUint8(i) === 0 && view.getUint8(i + 1) === 0)) i += 2
    return i + 2
  }
  while (i < end && view.getUint8(i) !== 0) i++
  return i + 1
}

function parseID3v2Cover(buf) {
  const view = new DataView(buf)
  if (view.byteLength < 10) return null
  if (textDecoder.decode(new Uint8Array(buf, 0, 3)) !== 'ID3') return null

  const majorVer = view.getUint8(3)
  const flags = view.getUint8(5)
  const tagSize = synchsafeToInt(view.getUint8(6), view.getUint8(7), view.getUint8(8), view.getUint8(9))
  let offset = 10
  const tagEnd = Math.min(10 + tagSize, view.byteLength)

  // Extended header (skip if present)
  if (flags & 0x40) {
    const extSize = majorVer >= 4
      ? synchsafeToInt(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3))
      : view.getUint32(offset)
    offset += extSize
  }

  while (offset + 10 <= tagEnd) {
    const frameId = textDecoder.decode(new Uint8Array(buf, offset, 4))
    if (!/^[A-Z0-9]{4}$/.test(frameId)) break // padding or corruption

    const frameSize = majorVer >= 4
      ? synchsafeToInt(view.getUint8(offset + 4), view.getUint8(offset + 5), view.getUint8(offset + 6), view.getUint8(offset + 7))
      : view.getUint32(offset + 4)
    const frameFlags = view.getUint16(offset + 8)
    const frameStart = offset + 10
    const frameEnd = frameStart + frameSize

    if (frameId === 'APIC' && frameSize > 0 && frameEnd <= tagEnd) {
      // Unsynchronisation per-frame (v2.4 flag bit) isn't unwound here — rare
      // in practice for APIC frames from modern encoders; skip if flagged
      // to avoid returning corrupted image bytes.
      const unsynced = majorVer >= 4 && (frameFlags & 0x0002)
      if (!unsynced) {
        try {
          const encoding = view.getUint8(frameStart)
          let p = frameStart + 1
          const mimeEnd = readCString(view, p, frameEnd, 0) // MIME is always latin1/ASCII
          const mime = textDecoder.decode(new Uint8Array(buf, p, mimeEnd - p - 1)) || 'image/jpeg'
          p = mimeEnd + 1 // skip picture type byte
          const descEnd = readCString(view, p, frameEnd, encoding)
          const dataStart = descEnd
          if (dataStart < frameEnd) {
            const bytes = new Uint8Array(buf, dataStart, frameEnd - dataStart)
            return bytesToDataUrl(bytes, mime.startsWith('image/') ? mime : 'image/jpeg')
          }
        } catch { /* fall through to next frame / formats */ }
      }
    }

    offset = frameEnd
  }
  return null
}

// ── MP4 / M4A / M4B ───────────────────────────────────────────────────────────
// Box-based (atom) format: size(4) + type(4) + payload, recursing into
// container boxes until moov > udta > meta > ilst > covr > data.

const MP4_CONTAINERS = new Set(['moov', 'udta', 'meta', 'ilst'])

function parseMp4Cover(buf) {
  const view = new DataView(buf)

  function walk(start, end, path) {
    let offset = start
    while (offset + 8 <= end) {
      const size = view.getUint32(offset)
      const type = textDecoder.decode(new Uint8Array(buf, offset + 4, 4))
      if (size < 8 || offset + size > end) break
      const boxEnd = offset + size
      let payloadStart = offset + 8

      if (type === 'meta' && path[path.length - 1] === 'udta') {
        payloadStart += 4 // meta has a 4-byte version/flags field before its children
      }

      if (type === 'covr') {
        // covr contains one or more 'data' atoms
        let p = payloadStart
        while (p + 16 <= boxEnd) {
          const dSize = view.getUint32(p)
          const dType = textDecoder.decode(new Uint8Array(buf, p + 4, 4))
          if (dType === 'data' && dSize > 16) {
            const dataFlags = view.getUint32(p + 8) // 13 = jpeg, 14 = png
            const imgStart = p + 16
            const imgEnd = p + dSize
            const bytes = new Uint8Array(buf, imgStart, imgEnd - imgStart)
            const mime = dataFlags === 14 ? 'image/png' : 'image/jpeg'
            return bytesToDataUrl(bytes, mime)
          }
          if (dSize < 8) break
          p += dSize
        }
        return null
      }

      if (MP4_CONTAINERS.has(type)) {
        const found = walk(payloadStart, boxEnd, [...path, type])
        if (found) return found
      }

      offset = boxEnd
    }
    return null
  }

  try {
    return walk(0, view.byteLength, [])
  } catch {
    return null
  }
}

// ── Public API ─────────────────────────────────────────────────────────────
// Reads only the region of the file likely to hold tags (ID3 lives at the
// very start of mp3; MP4 atoms can be anywhere but files are typically small
// enough here to read whole — callers pass the full ArrayBuffer).

export function extractEmbeddedCover(arrayBuffer, ext) {
  try {
    if (ext === 'mp3') return parseID3v2Cover(arrayBuffer)
    if (ext === 'm4a' || ext === 'm4b' || ext === 'mp4') return parseMp4Cover(arrayBuffer)
    // Other formats (wav/ogg/flac/aac/opus) rarely carry cover art in a form
    // worth the parsing surface here — skip.
    return null
  } catch {
    return null
  }
}
