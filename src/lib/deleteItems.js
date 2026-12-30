// One path for deleting library items. The library's card menus, multi-select
// bar and the sidebar all come through here, so each one asks, reports and
// undoes the same way.
import useAppStore from '@/store/useAppStore'
import { moveToTrash } from '@/lib/storage'

const KINDS = {
  book:       { list: 'library',        noun: 'book',        remove: 'removeBook',       persist: 'persistLibrary' },
  audio:      { list: 'library',        noun: 'audiobook',   remove: 'removeBook',       persist: 'persistLibrary' },
  notebook:   { list: 'notebooks',      noun: 'note',        remove: 'removeNotebook',   persist: 'persistNotebooks' },
  sketchbook: { list: 'sketchbooks',    noun: 'sketch',      remove: 'removeSketchbook', persist: 'persistSketchbooks' },
  deck:       { list: 'flashcardDecks', noun: 'deck',        remove: 'removeDeck',       persist: 'persistFlashcardDecks' },
}

/** Look an id up across the library. Returns `{ kind, item }` or null. */
export function findLibraryItem(id) {
  const s = useAppStore.getState()
  const book = s.library.find(b => b.id === id)
  if (book) return { kind: book.type === 'audio' ? 'audio' : 'book', item: book }
  for (const kind of ['notebook', 'sketchbook', 'deck']) {
    const item = s[KINDS[kind].list].find(x => x.id === id)
    if (item) return { kind, item }
  }
  return null
}

function putBack(kind, item, index) {
  const { list } = KINDS[kind]
  useAppStore.setState(s => {
    if (s[list].some(x => x.id === item.id)) return {}
    const next = [...s[list]]
    next.splice(Math.min(index, next.length), 0, item)
    return { [list]: next }
  })
}

function confirmCopy(targets) {
  const decks = targets.filter(t => t.kind === 'deck').length
  if (targets.length === 1) {
    const { kind, item } = targets[0]
    const cards = item.cards?.length || 0
    return {
      title: `Delete “${item.title || 'Untitled'}”?`,
      body: kind === 'deck'
        ? `This deck and its ${cards} ${cards === 1 ? 'card' : 'cards'} will be deleted permanently.`
        : `The ${KINDS[kind].noun} file will move to the Trash.`,
    }
  }
  return {
    title: `Delete ${targets.length} items?`,
    body: decks === targets.length
      ? 'The decks and their cards will be deleted permanently.'
      : decks
        ? `Files will move to the Trash. ${decks === 1 ? 'The deck' : `The ${decks} decks`} will be deleted permanently.`
        : 'Their files will move to the Trash.',
  }
}

/**
 * Delete library items by id. Asks first for anything Undo alone can't cover
 * (books, audiobooks, decks, or several items at once), then reports the result.
 * Resolves to true when at least one item was deleted.
 */
export async function deleteItems(ids, { skipConfirm = false } = {}) {
  const store = useAppStore.getState()
  const targets = [...new Set(ids)].map(findLibraryItem).filter(Boolean)
  if (!targets.length) return false

  const single = targets.length === 1 ? targets[0] : null
  const needsConfirm = !skipConfirm && !(single && (single.kind === 'notebook' || single.kind === 'sketchbook'))
  if (needsConfirm && !(await store.confirm({ ...confirmCopy(targets), confirmLabel: 'Delete' }))) return false

  const done = []
  const failed = []
  for (const { kind, item } of targets) {
    const k = KINDS[kind]
    const index = useAppStore.getState()[k.list].findIndex(x => x.id === item.id)
    if (index < 0) continue
    let restore = null
    let trashed = 0
    if (kind === 'deck') {
      useAppStore.getState().removeDeck(item.id)
      if ((await useAppStore.getState().persistFlashcardDecks()) === false) {
        putBack(kind, item, index)
        failed.push(item)
        continue
      }
      restore = async () => {}
    } else {
      const res = await moveToTrash(kind, item.id, item)
      if (!res.ok) { failed.push(item); continue }
      restore = res.restore
      trashed = res.trashed
      useAppStore.getState()[k.remove](item.id)
    }
    done.push({ kind, item, index, restore, trashed })
  }

  const persistKinds = async () => {
    const fns = new Set(done.map(d => KINDS[d.kind].persist))
    for (const fn of fns) await useAppStore.getState()[fn]()
  }
  if (done.length) {
    // The sample notes come back whenever a library is empty. Once someone has
    // deleted something, an empty library is what they asked for.
    try { localStorage.setItem('gnos_no_samples', '1') } catch { /* private mode */ }
    await persistKinds().catch(err => console.warn('[Gnos] persist after delete failed', err))
  }

  if (failed.length) {
    const what = failed.length === 1 ? `“${failed[0].title || 'Untitled'}”` : `${failed.length} items`
    store.showNotice({ message: `Couldn’t delete ${what}. Nothing was lost — try again.`, error: true }, 8000)
    return done.length > 0
  }

  const canUndo = done.every(d => d.restore)
  const inTrash = done.some(d => d.trashed > 0)
  const what = done.length === 1 ? `“${done[0].item.title || 'Untitled'}”` : `${done.length} items`
  store.showNotice({
    message: inTrash && !done.some(d => d.kind === 'deck') ? `Moved ${what} to the Trash` : `Deleted ${what}`,
    ...(canUndo ? {
      actionLabel: 'Undo',
      onAction: async () => {
        const lost = []
        // Last removed goes back first, so every saved index is right again.
        for (const d of [...done].reverse()) {
          try { await d.restore(); putBack(d.kind, d.item, d.index) }
          catch (err) { console.warn('[Gnos] undo delete failed', err); lost.push(d) }
        }
        await persistKinds().catch(err => console.warn('[Gnos] persist after undo failed', err))
        if (lost.length) useAppStore.getState().showNotice({ message: 'Couldn’t undo. You can still get the file back from the Trash.', error: true }, 8000)
      },
    } : {}),
  }, canUndo ? 8000 : 4000)
  return true
}

/** Delete a collection but keep everything in it. Asks first. Resolves to true
 *  when it was deleted. */
export async function deleteCollection(id) {
  const store = useAppStore.getState()
  const col = store.collections.find(c => c.id === id)
  if (!col) return false
  const items = (col.items || []).filter(findLibraryItem)
  const hasSubs = store.collections.some(c => c.parentId === id)
  const kept = items.length === 0 ? 'It’s empty.'
    : items.length === 1 ? 'The item inside stays in your library.'
      : `The ${items.length} items inside stay in your library.`
  const ok = await store.confirm({
    title: `Delete “${col.name}”?`,
    body: hasSubs ? `${kept} Collections inside it move up a level.` : kept,
    confirmLabel: 'Delete',
  })
  if (!ok) return false

  store.removeCollection(id)
  for (const itemId of items) await store._moveItemToCollection(itemId, null)
  await store.persistCollections()
  const { removeCollectionFolder } = await import('@/lib/storage')
  const removed = await removeCollectionFolder(col.name)
  store.showNotice({
    message: removed
      ? `Deleted “${col.name}”`
      : `Deleted “${col.name}”. Its folder stays in your archive because other files are in it.`,
  }, removed ? 3000 : 7000)
  return true
}
