// Searching inside notes. Note text isn't kept in memory, so read each file
// once and remember it until the note changes.
import { useEffect, useState } from 'react'
import { loadNotebookContent } from '@/lib/storage'

const MIN_QUERY = 2
const texts = new Map()   // id → { stamp, text, lower }

async function noteText(note) {
  const stamp = `${note.updatedAt || ''}:${note.wordCount || 0}`
  const known = texts.get(note.id)
  if (known?.stamp === stamp) return known
  const raw = await loadNotebookContent(note.id, { strict: true })
  const text = String(raw || '').replace(/^# .+\n/, '').replace(/\s+/g, ' ')
  const entry = { stamp, text, lower: text.toLowerCase() }
  texts.set(note.id, entry)
  return entry
}

function snippet({ text }, at, length) {
  const from = Math.max(0, at - 24)
  const to = Math.min(text.length, at + length + 48)
  return `${from > 0 ? '…' : ''}${text.slice(from, to).trim()}${to < text.length ? '…' : ''}`
}

const NONE = { query: '', hits: new Map(), searching: false }

/** Notes whose text contains `query`: { hits: Map(id → snippet), searching }. */
export function useNoteTextSearch(notebooks, query) {
  const q = query.trim().toLowerCase()
  const active = q.length >= MIN_QUERY
  const [state, setState] = useState(NONE)

  useEffect(() => {
    if (!active) return
    let cancelled = false
    const timer = setTimeout(async () => {
      const queue = [...(notebooks || [])]
      const hits = new Map()
      const worker = async () => {
        while (!cancelled && queue.length) {
          const note = queue.shift()
          try {
            const entry = await noteText(note)
            const at = entry.lower.indexOf(q)
            if (at !== -1) hits.set(note.id, snippet(entry, at, q.length))
          } catch { /* unreadable right now — try again next search */ }
        }
      }
      await Promise.all(Array.from({ length: 6 }, worker))
      if (!cancelled) setState({ query: q, hits, searching: false })
    }, 150)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [notebooks, q, active])

  if (!active) return NONE
  // Results for the previous letters would flash the wrong notes.
  return state.query === q ? state : { hits: NONE.hits, searching: true }
}
