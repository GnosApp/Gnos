// One path for making new library items. Every Add menu, shortcut and empty
// screen comes through here, so names, colours, collections and "Open on
// create" behave the same everywhere.
import useAppStore from '@/store/useAppStore'
import { makeId } from '@/lib/utils'

const COLORS = {
  sketchbook: ['#2d1b69', '#0d5eaf', '#1a6b3a', '#7a1f6e', '#b91c1c', '#1565c0', '#6b3fa0', '#2e7d32'],
  flashcard:  ['#6b3fa0', '#0d5eaf', '#1a6b3a', '#7a1f6e', '#b91c1c', '#1565c0', '#2e7d32', '#c0392b'],
  collection: ['#388bfd', '#e05c7a', '#4a7c3f', '#e8922a', '#8250df', '#f0883e', '#56d4dd'],
}
const pick = (kind, count) => COLORS[kind][(count || 0) % COLORS[kind].length]

const KINDS = {
  notebook:   { add: 'addNotebook',   persist: 'persistNotebooks',      active: 'activeNotebook' },
  sketchbook: { add: 'addSketchbook', persist: 'persistSketchbooks',    active: 'activeSketchbook' },
  flashcard:  { add: 'addDeck',       persist: 'persistFlashcardDecks', active: 'activeFlashcardDeck' },
}

function open(patch, tabId) {
  const s = useAppStore.getState()
  // In split view the Add menu may belong to the pane that isn't active.
  if (tabId && tabId !== s.activeTabId) s.switchTab(tabId)
  useAppStore.getState().navigate(patch)
}

function commit(kind, item, tabId) {
  const s = useAppStore.getState()
  const k = KINDS[kind]
  s[k.add](item)
  s[k.persist]()
  if (s.activeCollectionId) { s.addToCollection(s.activeCollectionId, item.id); s.persistCollections() }
  if (s.openOnCreate) open({ view: kind, [k.active]: item }, tabId)
  else window.dispatchEvent(new CustomEvent('gnos:item-created', { detail: { id: item.id } }))
  return item
}

/** Notes start straight away; the first line you type names them. */
export function createNotebook(tabId) {
  const now = new Date().toISOString()
  return commit('notebook', { id: makeId('nb'), title: 'Untitled', wordCount: 0, createdAt: now, updatedAt: now }, tabId)
}

/** Sketches and decks ask for a name first. Nothing exists until the dialog is
 *  confirmed (App.jsx calls finishNewItem), so Cancel leaves nothing behind. */
export function startNewItem(type, tabId) {
  const s = useAppStore.getState()
  const now = new Date().toISOString()
  const item = type === 'sketchbook'
    ? { id: makeId('sb'), title: 'Untitled Sketch', createdAt: now, updatedAt: now, coverColor: pick('sketchbook', s.sketchbooks?.length) }
    : { id: makeId('deck'), title: 'Untitled Deck', cards: [], color: pick('flashcard', s.flashcardDecks?.length), createdAt: now, updatedAt: now }
  useAppStore.setState({ pendingNewItem: { type, item, tabId } })
}

export function finishNewItem({ type, item, tabId }, { coverColor, ...changes }) {
  // A deck keeps its cover colour in `color`; everything else in `coverColor`.
  const color = coverColor === undefined ? {} : type === 'flashcard' ? { color: coverColor } : { coverColor }
  return commit(type, { ...item, ...changes, ...color }, tabId)
}

/** Adds a collection and returns it as stored — its name may gain a number. */
export function createCollection({ items = [], show = false, tabId } = {}) {
  const s = useAppStore.getState()
  const id = makeId('col')
  s.addCollection({ id, name: 'New Collection', items, color: pick('collection', s.collections?.length), createdAt: new Date().toISOString() })
  s.persistCollections()
  if (show) open({ view: 'library', activeLibTab: 'collections' }, tabId)
  return useAppStore.getState().collections.find(c => c.id === id)
}
