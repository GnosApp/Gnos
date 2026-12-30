import { create } from 'zustand'
import { loadLibrary, saveLibrary, patchReadingProgress, loadNotebooksMeta, saveNotebooksMeta, loadPreferences, savePreferences, loadSketchbooksMeta, saveSketchbooksMeta, migrateBooksToFlat, migrateNotebooksToFolders, migrateSketchbooksToFolders, migrateSketchbooksToFlat, migrateAudiobooksToFlat, saveArchivePointer, loadArchivePointer, resetBaseDir, cleanupTrash, cleanupLegacyNotebookFiles, migrateNotebooksToFlat, migrateNotebookFoldersToIndex, migrateRootFilesToInternal, migrateTypeMetaCachesToInternal, migrateCachesToLocal, migrateCollectionMembershipToFolders, syncFolderCollections, collectionFolderKey, isReservedCollectionName, getJSON, setJSON, loadCalendarEvents, saveCalendarEvents, loadCalendars, saveCalendars } from '@/lib/storage'
import { applyTheme, BUILT_IN_THEMES } from '@/lib/themes'
import { makeId } from '@/lib/utils'

// ── DEV: Representative seed data (skips onboarding for mobile testing) ───────
const SEED_LIBRARY = [
  { id: 'seed_book_1', title: 'Dune', author: 'Frank Herbert', format: 'epub', totalChapters: 2, currentChapter: 0, currentPage: 0, addedAt: '2024-11-01T10:00:00Z', hasAudio: false, coverDataUrl: null, pdfDataUrl: null },
  { id: 'seed_book_2', title: 'The Name of the Wind', author: 'Patrick Rothfuss', format: 'epub', totalChapters: 92, currentChapter: 0, currentPage: 0, addedAt: '2024-11-05T10:00:00Z', hasAudio: false, coverDataUrl: null, pdfDataUrl: null },
  { id: 'seed_book_3', title: 'Meditations', author: 'Marcus Aurelius', format: 'txt', totalChapters: 12, currentChapter: 0, currentPage: 0, addedAt: '2024-12-10T10:00:00Z', hasAudio: false, coverDataUrl: null, pdfDataUrl: null },
  { id: 'seed_book_4', title: 'Thinking, Fast and Slow', author: 'Daniel Kahneman', format: 'epub', totalChapters: 38, currentChapter: 7, currentPage: 1, addedAt: '2025-01-03T10:00:00Z', hasAudio: false, coverDataUrl: null, pdfDataUrl: null },
  { id: 'seed_book_5', title: 'The Pragmatic Programmer', author: 'David Thomas, Andrew Hunt', format: 'epub', totalChapters: 53, currentChapter: 0, currentPage: 0, addedAt: '2025-02-14T10:00:00Z', hasAudio: false, coverDataUrl: null, pdfDataUrl: null },
]
const SEED_NOTEBOOKS = [
  { id: 'seed_nb_1', title: 'Reading Notes', wordCount: 840, createdAt: '2024-11-15T10:00:00Z', updatedAt: '2025-03-01T10:00:00Z' },
  { id: 'seed_nb_2', title: 'Ideas', wordCount: 220, createdAt: '2025-01-10T10:00:00Z', updatedAt: '2025-04-01T10:00:00Z' },
]
const wantSamples = () => { try { return !localStorage.getItem('gnos_no_samples') } catch { return true } }
let noticeTimer = null
const SEED_SKETCHBOOKS = [
  { id: 'seed_sb_1', title: 'Diagrams', createdAt: '2025-02-01T10:00:00Z', updatedAt: '2025-02-20T10:00:00Z', coverColor: '#0d5eaf' },
]

// ── Titlebar layout ───────────────────────────────────────────────────────────
// Ordered zones. Ids are rendered from a registry in App.jsx. 'search' must stay
// in center; anything in `tray` is hidden from the title bar.

// 'home' lives in the sidebar's own top strip now (Sidenav.jsx), not as a
// customizable titlebar chip — dropped from this list so migrateTitlebarLayout
// strips it out of any layout persisted before that change (no duplicates).
export const TITLEBAR_MOVABLE_IDS = ['save', 'arrows', 'add', 'quickAccess', 'tabManager']

export function defaultTitlebarLayout() {
  return {
    // 'home' moved to the sidebar's own top strip (see Sidenav.jsx) — it's no
    // longer a titlebar item by default. Still a valid customizable item id
    // for anyone who explicitly re-adds it via Customize Toolbar.
    left:   ['save'],
    center: ['arrows', 'search', 'add'],
    right:  ['quickAccess', 'tabManager'],
    tray:   [],
  }
}

// Accepts a stored layout (new format) or the legacy titlebarItems boolean map.
// Always returns a complete, sanitized layout: every known id appears exactly
// once, unknown ids are dropped, and 'search' is forced into center.
export function migrateTitlebarLayout(titlebarLayout, legacyItems) {
  const def = defaultTitlebarLayout()

  if (titlebarLayout && Array.isArray(titlebarLayout.left)) {
    const seen = new Set()
    const out = { left: [], center: [], right: [], tray: [] }
    for (const zone of ['left', 'center', 'right', 'tray']) {
      for (const id of titlebarLayout[zone] || []) {
        if (seen.has(id)) continue
        if (id === 'search' || TITLEBAR_MOVABLE_IDS.includes(id)) { out[zone].push(id); seen.add(id) }
      }
    }
    // Anything missing goes back to its default zone (tray never gains items silently).
    for (const zone of ['left', 'center', 'right']) {
      for (const id of def[zone]) if (!seen.has(id)) { out[zone].push(id); seen.add(id) }
    }
    // Search is not movable — pin it to the center (default position if lost).
    if (!out.center.includes('search')) {
      for (const zone of ['left', 'right', 'tray']) {
        const i = out[zone].indexOf('search')
        if (i >= 0) out[zone].splice(i, 1)
      }
      out.center.splice(Math.min(1, out.center.length), 0, 'search')
    }
    return out
  }

  // Legacy boolean map: false → tray, order comes from the defaults.
  if (legacyItems) {
    const out = { left: [], center: [], right: [], tray: [] }
    for (const zone of ['left', 'center', 'right']) {
      for (const id of def[zone]) {
        if (id !== 'search' && legacyItems[id] === false) out.tray.push(id)
        else out[zone].push(id)
      }
    }
    return out
  }

  return def
}

// ─────────────────────────────────────────────────────────────────────────────
// App-wide state store
// ─────────────────────────────────────────────────────────────────────────────

// Moving files between collections reads and rewrites the shared indexes, so two
// moves at once would lose one of the updates. Run them one after another.
let collectionWork = Promise.resolve()
function queueCollectionWork(fn) {
  const run = collectionWork.then(fn)
  collectionWork = run.catch(err => console.warn('[Gnos] collection update failed', err))
  return collectionWork
}

/** Why a collection can't be called `name`, or null if it can. */
function collectionNameProblem(name, collections, ownId = null) {
  if (isReservedCollectionName(name)) return `A collection can’t be called “${name}”. Gnos uses that name itself.`
  const key = collectionFolderKey(name)
  return collections.some(c => c.id !== ownId && collectionFolderKey(c.name) === key)
    ? `You already have a collection called “${name}”.` : null
}

const useAppStore = create((set, get) => ({

  // ── View routing ────────────────────────────────────────────────────────────
  view: 'library',
  activeLibTab: 'library',
  setView: (view) => set(s => ({ view, tabs: s.tabs.map(t => t.id === s.activeTabId ? { ...t, view } : t) })),
  setActiveLibTab: (tab) => set({ activeLibTab: tab }),

  // ── Side nav ────────────────────────────────────────────────────────────────
  sideNavOpen: false,
  openSideNav:  () => set(s => ({ sideNavOpen: true, tabs: s.tabs.map(t => t.id === s.activeTabId ? { ...t, sideNavOpen: true } : t) })),
  closeSideNav: () => set(s => ({ sideNavOpen: false, tabs: s.tabs.map(t => t.id === s.activeTabId ? { ...t, sideNavOpen: false } : t) })),
  toggleSideNav: () => set(s => { const next = !s.sideNavOpen; return { sideNavOpen: next, tabs: s.tabs.map(t => t.id === s.activeTabId ? { ...t, sideNavOpen: next } : t) } }),
  /** Open/close sidebar for a specific tab by id */
  setTabSideNavOpen: (tabId, open) => set(s => ({
    sideNavOpen: tabId === s.activeTabId ? open : s.sideNavOpen,
    tabs: s.tabs.map(t => t.id === tabId ? { ...t, sideNavOpen: open } : t),
  })),

  // ── Tabs (max 2) ─────────────────────────────────────────────────────────────
  // Each tab: { id, view, activeLibTab, activeBook, activeNotebook, activeAudioBook, activeSketchbook }
  tabs: [{ id: 'tab_main', view: 'library', activeLibTab: 'library', activeBook: null, activeNotebook: null, activeAudioBook: null, activeSketchbook: null, activeFlashcardDeck: null, sideNavOpen: false }],
  activeTabId: 'tab_main',

  /** Snapshot current view state into the active tab, then switch to target tab */
  switchTab(targetId) {
    const s = get()
    const updatedTabs = s.tabs.map(t =>
      t.id === s.activeTabId
        ? { ...t, view: s.view, activeLibTab: s.activeLibTab, activeBook: s.activeBook, activeNotebook: s.activeNotebook, activeAudioBook: s.activeAudioBook, activeSketchbook: s.activeSketchbook, activeFlashcardDeck: s.activeFlashcardDeck, sideNavOpen: s.sideNavOpen }
        : t
    )
    const target = updatedTabs.find(t => t.id === targetId)
    if (!target) return
    set({
      tabs: updatedTabs,
      activeTabId: targetId,
      view: target.view,
      activeLibTab: target.activeLibTab,
      activeBook: target.activeBook,
      activeNotebook: target.activeNotebook,
      activeAudioBook: target.activeAudioBook,
      activeSketchbook: target.activeSketchbook,
      activeFlashcardDeck: target.activeFlashcardDeck,
      sideNavOpen: target.sideNavOpen ?? false,
    })
  },

  /** Open a new tab (no limit). */
  openNewTab(snapshot = {}) {
    const s = get()
    // Save current state into active tab
    const updatedTabs = s.tabs.map(t =>
      t.id === s.activeTabId
        ? { ...t, view: s.view, activeLibTab: s.activeLibTab, activeBook: s.activeBook, activeNotebook: s.activeNotebook, activeAudioBook: s.activeAudioBook, activeSketchbook: s.activeSketchbook, activeFlashcardDeck: s.activeFlashcardDeck }
        : t
    )
    const newTab = {
      id: makeId('tab'),
      view: snapshot.view || 'library',
      activeLibTab: snapshot.activeLibTab || 'library',
      activeBook: snapshot.activeBook || null,
      activeNotebook: snapshot.activeNotebook || null,
      activeAudioBook: snapshot.activeAudioBook || null,
      activeSketchbook: snapshot.activeSketchbook || null,
      activeFlashcardDeck: snapshot.activeFlashcardDeck || null,
      sideNavOpen: false,
    }
    // Always append — no tab limit
    const finalTabs = [...updatedTabs, newTab]
    set({
      tabs: finalTabs,
      activeTabId: newTab.id,
      view: newTab.view,
      activeLibTab: newTab.activeLibTab,
      activeBook: newTab.activeBook,
      activeNotebook: newTab.activeNotebook,
      activeAudioBook: newTab.activeAudioBook,
      activeSketchbook: newTab.activeSketchbook,
      activeFlashcardDeck: newTab.activeFlashcardDeck,
    })
  },

  /** Directly update a specific tab's snapshot without switching to it.
   *  Used by split-pane views to keep their own state independent. */
  updateTab(tabId, patch) {
    set(s => ({
      tabs: s.tabs.map(t => t.id === tabId ? { ...t, ...patch } : t),
    }))
  },

  /** Reorder tabs by swapping indices */
  reorderTabs: (fromIdx, toIdx) => set(s => {
    const tabs = [...s.tabs]
    const [moved] = tabs.splice(fromIdx, 1)
    tabs.splice(toIdx, 0, moved)
    return { tabs }
  }),

  // ── Per-tab navigation history ────────────────────────────────────────────
  tabHistories: {},

  /** Navigate to a new view state, pushing the current state onto the back stack.
   *  Also updates the active tab's snapshot so TabPane renders the correct view. */
  navigate: (patch) => {
    const s = get()
    const curState = {
      view: s.view, activeLibTab: s.activeLibTab, activeBook: s.activeBook,
      activeNotebook: s.activeNotebook, activeAudioBook: s.activeAudioBook,
      activeSketchbook: s.activeSketchbook, activeFlashcardDeck: s.activeFlashcardDeck,
    }
    const tabId = s.activeTabId
    const hist = s.tabHistories[tabId] || { back: [], forward: [] }
    set({
      ...patch,
      tabs: s.tabs.map(t => t.id === tabId ? { ...t, ...patch } : t),
      tabHistories: {
        ...s.tabHistories,
        [tabId]: { back: [...hist.back, curState], forward: [] },
      },
    })
  },

  goBack: () => {
    const s = get()
    const tabId = s.activeTabId
    const hist = s.tabHistories[tabId]
    if (!hist || !hist.back.length) return
    const curState = {
      view: s.view, activeLibTab: s.activeLibTab, activeBook: s.activeBook,
      activeNotebook: s.activeNotebook, activeAudioBook: s.activeAudioBook,
      activeSketchbook: s.activeSketchbook, activeFlashcardDeck: s.activeFlashcardDeck,
    }
    const snapshot = hist.back[hist.back.length - 1]
    set({
      view: snapshot.view, activeLibTab: snapshot.activeLibTab, activeBook: snapshot.activeBook,
      activeNotebook: snapshot.activeNotebook, activeAudioBook: snapshot.activeAudioBook,
      activeSketchbook: snapshot.activeSketchbook, activeFlashcardDeck: snapshot.activeFlashcardDeck,
      tabs: s.tabs.map(t => t.id === tabId ? { ...t, view: snapshot.view, activeLibTab: snapshot.activeLibTab, activeBook: snapshot.activeBook, activeNotebook: snapshot.activeNotebook, activeAudioBook: snapshot.activeAudioBook, activeSketchbook: snapshot.activeSketchbook, activeFlashcardDeck: snapshot.activeFlashcardDeck } : t),
      tabHistories: {
        ...s.tabHistories,
        [tabId]: { back: hist.back.slice(0, -1), forward: [curState, ...hist.forward] },
      },
    })
  },

  goForward: () => {
    const s = get()
    const tabId = s.activeTabId
    const hist = s.tabHistories[tabId]
    if (!hist || !hist.forward.length) return
    const curState = {
      view: s.view, activeLibTab: s.activeLibTab, activeBook: s.activeBook,
      activeNotebook: s.activeNotebook, activeAudioBook: s.activeAudioBook,
      activeSketchbook: s.activeSketchbook, activeFlashcardDeck: s.activeFlashcardDeck,
    }
    const snapshot = hist.forward[0]
    set({
      view: snapshot.view, activeLibTab: snapshot.activeLibTab, activeBook: snapshot.activeBook,
      activeNotebook: snapshot.activeNotebook, activeAudioBook: snapshot.activeAudioBook,
      activeSketchbook: snapshot.activeSketchbook, activeFlashcardDeck: snapshot.activeFlashcardDeck,
      tabs: s.tabs.map(t => t.id === tabId ? { ...t, view: snapshot.view, activeLibTab: snapshot.activeLibTab, activeBook: snapshot.activeBook, activeNotebook: snapshot.activeNotebook, activeAudioBook: snapshot.activeAudioBook, activeSketchbook: snapshot.activeSketchbook, activeFlashcardDeck: snapshot.activeFlashcardDeck } : t),
      tabHistories: {
        ...s.tabHistories,
        [tabId]: { back: [...hist.back, curState], forward: hist.forward.slice(1) },
      },
    })
  },

  /** Close a tab, switch to the remaining one */
  closeTab(tabId) {
    const s = get()
    if (s.tabs.length <= 1) return // never close the last tab
    const remaining = s.tabs.filter(t => t.id !== tabId)
    const next = remaining[0]
    set({
      tabs: remaining,
      activeTabId: next.id,
      view: next.view,
      activeLibTab: next.activeLibTab,
      activeBook: next.activeBook,
      activeNotebook: next.activeNotebook,
      activeAudioBook: next.activeAudioBook,
      activeSketchbook: next.activeSketchbook,
      activeFlashcardDeck: next.activeFlashcardDeck,
    })
  },

  // ── Library ─────────────────────────────────────────────────────────────────
  library: [],
  setLibrary: (library) => set({ library }),
  addBook: (book) => set(s => ({ library: [...s.library, book] })),
  updateBook: (id, patch) => set(s => ({
    library: s.library.map(b => b.id === id ? { ...b, ...patch } : b),
  })),
  removeBook: (id) => set(s => {
    const updatedTabs = s.tabs.map(t =>
      t.activeBook?.id === id ? { ...t, view: 'library', activeBook: null } : t
    )
    const activeAffected = s.activeBook?.id === id
    return {
      library: s.library.filter(b => b.id !== id),
      tabs: updatedTabs,
      ...(activeAffected ? { view: 'library', activeBook: null } : {}),
    }
  }),
  reorderLibrary: (fromIdx, toIdx) => set(s => {
    const lib = [...s.library]
    const [moved] = lib.splice(fromIdx, 1)
    lib.splice(toIdx, 0, moved)
    return { library: lib }
  }),

  // ── Notebooks ───────────────────────────────────────────────────────────────
  notebooks: [],
  setNotebooks: (notebooks) => set({ notebooks }),
  addNotebook: (nb) => set(s => ({ notebooks: [nb, ...s.notebooks] })),
  updateNotebook: (id, patch) => set(s => ({
    notebooks: s.notebooks.map(n => n.id === id ? { ...n, ...patch } : n),
  })),
  removeNotebook: (id) => set(s => {
    const updatedTabs = s.tabs.map(t =>
      t.activeNotebook?.id === id ? { ...t, view: 'library', activeNotebook: null } : t
    )
    const activeAffected = s.activeNotebook?.id === id
    return {
      notebooks: s.notebooks.filter(n => n.id !== id),
      tabs: updatedTabs,
      ...(activeAffected ? { view: 'library', activeNotebook: null } : {}),
    }
  }),
  reorderNotebooks: (fromIdx, toIdx) => set(s => {
    const nbs = [...s.notebooks]
    const [moved] = nbs.splice(fromIdx, 1)
    nbs.splice(toIdx, 0, moved)
    return { notebooks: nbs }
  }),

  // ── Active reader ────────────────────────────────────────────────────────────
  activeBook: null,
  chapters: [],
  currentChapter: 0,
  currentPage: 0,
  setActiveBook: (book) => set({ activeBook: book }),
  setChapters: (chapters) => set({ chapters }),
  setCurrentChapter: (n) => set({ currentChapter: n }),
  setCurrentPage: (n) => set({ currentPage: n }),

  // ── Active notebook ──────────────────────────────────────────────────────────
  activeNotebook: null,
  setActiveNotebook: (nb) => set({ activeNotebook: nb }),

  // ── Sketchbooks ──────────────────────────────────────────────────────────────
  sketchbooks: [],
  activeSketchbook: null,
  setSketchbooks: (sketchbooks) => set({ sketchbooks }),
  setActiveSketchbook: (sb) => set({ activeSketchbook: sb }),
  addSketchbook: (sb) => set(s => ({ sketchbooks: [sb, ...s.sketchbooks] })),
  updateSketchbook: (id, patch) => set(s => ({
    sketchbooks: s.sketchbooks.map(sb => sb.id === id ? { ...sb, ...patch } : sb),
  })),
  removeSketchbook: (id) => set(s => {
    const updatedTabs = s.tabs.map(t =>
      t.activeSketchbook?.id === id ? { ...t, view: 'library', activeSketchbook: null } : t
    )
    const activeAffected = s.activeSketchbook?.id === id
    return {
      sketchbooks: s.sketchbooks.filter(sb => sb.id !== id),
      tabs: updatedTabs,
      ...(activeAffected ? { view: 'library', activeSketchbook: null } : {}),
    }
  }),
  reorderSketchbooks: (fromIdx, toIdx) => set(s => {
    const sbs = [...s.sketchbooks]
    const [moved] = sbs.splice(fromIdx, 1)
    sbs.splice(toIdx, 0, moved)
    return { sketchbooks: sbs }
  }),

  // ── App-wide notice + confirmation ─────────────────────────────────────────
  // Rendered once in App.jsx, so any view (or the sidebar) can use them.
  notice: null, // { message, error, actionLabel, onAction }
  showNotice: (notice, ms = 4000) => {
    clearTimeout(noticeTimer)
    set({ notice })
    noticeTimer = setTimeout(() => set({ notice: null }), ms)
  },
  dismissNotice: () => { clearTimeout(noticeTimer); set({ notice: null }) },
  confirmRequest: null, // { title, body, confirmLabel, resolve }
  confirm: (request) => new Promise(resolve => {
    get().confirmRequest?.resolve(false)
    set({ confirmRequest: { ...request, resolve } })
  }),
  answerConfirm: (ok) => {
    get().confirmRequest?.resolve(ok)
    set({ confirmRequest: null })
  },

  // ── Flashcard Decks ────────────────────────────────────────────────────────
  flashcardDecks: [],
  activeFlashcardDeck: null,
  setFlashcardDecks: (flashcardDecks) => set({ flashcardDecks }),
  setActiveFlashcardDeck: (deck) => set({ activeFlashcardDeck: deck }),
  addDeck: (deck) => set(s => ({ flashcardDecks: [deck, ...s.flashcardDecks] })),
  updateDeck: (id, patch) => set(s => ({
    flashcardDecks: s.flashcardDecks.map(d => d.id === id ? { ...d, ...patch } : d),
  })),
  removeDeck: (id) => set(s => ({
    flashcardDecks: s.flashcardDecks.filter(d => d.id !== id),
    tabs: s.tabs.map(t => t.activeFlashcardDeck?.id === id ? { ...t, view: 'library', activeFlashcardDeck: null } : t),
    ...(s.activeFlashcardDeck?.id === id ? { view: 'library', activeFlashcardDeck: null } : {}),
  })),
  reorderFlashcardDecks: (fromIdx, toIdx) => set(s => {
    const fds = [...s.flashcardDecks]
    const [moved] = fds.splice(fromIdx, 1)
    fds.splice(toIdx, 0, moved)
    return { flashcardDecks: fds }
  }),

  // ── External file references ────────────────────────────────────────────────
  // .md files edited in place from outside the archive. { id:'ext_…', path, title, pinned, addedAt }
  externalRefs: [],
  setExternalRefs: (externalRefs) => set({ externalRefs }),
  addExternalRef: (ref) => set(s => ({ externalRefs: [ref, ...s.externalRefs.filter(r => r.path !== ref.path)] })),
  updateExternalRef: (id, patch) => set(s => ({ externalRefs: s.externalRefs.map(r => r.id === id ? { ...r, ...patch } : r) })),
  removeExternalRef: (id) => set(s => ({ externalRefs: s.externalRefs.filter(r => r.id !== id) })),
  toggleExternalPin: (id) => set(s => ({ externalRefs: s.externalRefs.map(r => r.id === id ? { ...r, pinned: !r.pinned } : r) })),
  async persistExternalRefs() {
    const { saveExternalRefs } = await import('@/lib/storage')
    // Persist pinned refs only — unpinned are transient "open once" sessions.
    await saveExternalRefs(get().externalRefs.filter(r => r.pinned))
  },
  /** Pick a .md from disk and open it in a notebook tab (edits write back to the
   *  original path). Returns the ref, or null if cancelled. */
  async openExternalFile() {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog')
      const sel = await open({ multiple: false, title: 'Open Markdown File',
        filters: [{ name: 'Markdown', extensions: ['md', 'markdown', 'mdx', 'txt'] }] })
      if (!sel) return null
      const path = String(sel)
      const s = get()
      const existing = s.externalRefs.find(r => r.path === path)
      let ref = existing
      if (!ref) {
        const name = (path.split(/[/\\]/).pop() || 'Untitled').replace(/\.(md|markdown|mdx|txt)$/i, '')
        ref = { id: `ext_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, path, title: name, pinned: false, addedAt: new Date().toISOString() }
        s.addExternalRef(ref)
      }
      s.setActiveNotebook(ref)
      s.navigate({ view: 'notebook', activeNotebook: ref })
      return ref
    } catch (err) { console.warn('[Gnos] openExternalFile failed', err); return null }
  },

  // ── Collections ─────────────────────────────────────────────────────────────
  collections: [],
  setCollections: (collections) => set({ collections }),
  addCollection: (newCol) => {
    // Each collection is its own folder, so two can't share a name.
    let name = newCol.name, n = 2
    while (collectionNameProblem(name, get().collections)) name = `${newCol.name} ${n++}`
    const col = { ...newCol, name }
    const ids = new Set(col.items || [])
    set(s => ({ collections: [col, ...s.collections.map(c => ids.size ? { ...c, items: c.items.filter(i => !ids.has(i)) } : c)] }))
    // Created with items already in it: their files have to follow, or the
    // next launch finds them somewhere else and empties the collection.
    if (ids.size) for (const id of ids) get().syncCollectionFolders(col.name, id)
    else import('@/lib/storage').then(m => m.ensureCollectionFolder(col.name)).catch(() => {})
  },
  updateCollection: (id, patch) => {
    const prev = get().collections.find(c => c.id === id)
    if (patch?.name && prev?.name && patch.name !== prev.name) {
      const problem = collectionNameProblem(patch.name, get().collections, id)
      if (problem) {
        get().showNotice({ message: problem, error: true }, 5000)
        patch = { ...patch, name: prev.name }
      }
    }
    set(s => ({
      collections: s.collections.map(c => c.id === id ? { ...c, ...patch } : c),
    }))
    // Renaming a collection renames its folder and repoints everything inside.
    // Books and audio record their collection by name on the item itself.
    if (patch?.name && prev?.name && patch.name !== prev.name) {
      queueCollectionWork(async () => {
        await (await import('@/lib/storage')).ensureCollectionFolder(patch.name, prev.name)
        if (!get().library.some(b => b.collection === prev.name)) return
        set(s => ({ library: s.library.map(b => b.collection === prev.name ? { ...b, collection: patch.name } : b) }))
        await get().persistLibrary()
      })
    }
  },
  /** Drops the collection itself. Use deleteCollection (lib/deleteItems) from
   *  the UI — it also asks first and moves the files out of the folder. */
  removeCollection: (id) => set(s => {
    const gone = s.collections.find(c => c.id === id)
    return {
      collections: s.collections.filter(c => c.id !== id)
        .map(c => c.parentId === id ? { ...c, parentId: gone?.parentId || null } : c),
      ...(s.activeCollectionId === id ? { activeCollectionId: null } : {}),
    }
  }),
  // A collection is a real folder, and an item lives in exactly ONE of them —
  // so adding to a collection removes it from any other and MOVES the file.
  addToCollection: (collectionId, itemId) => {
    const col = get().collections.find(c => c.id === collectionId)
    set(s => ({
      collections: s.collections.map(c =>
        c.id === collectionId
          ? (c.items.includes(itemId) ? c : { ...c, items: [...c.items, itemId] })
          : { ...c, items: c.items.filter(i => i !== itemId) }   // one collection per item
      ),
    }))
    if (col) get().syncCollectionFolders(col.name, itemId)
  },
  /** Physically move an item into its collection's folder (async, non-blocking).
   *  A96 — collections now cover all 4 content types, not just notebooks.
   *  Looks the item up by id to find its type and routes to the matching
   *  mover; see _moveItemToCollection. */
  async syncCollectionFolders(collectionName, itemId) {
    try {
      const storageMod = await import('@/lib/storage')
      await queueCollectionWork(() => storageMod.ensureCollectionFolder(collectionName))
      await get()._moveItemToCollection(itemId, collectionName, storageMod)
      await get().persistCollections?.()
    } catch (err) { console.warn('[Gnos] collection folder sync failed', err) }
  },
  /** Shared by syncCollectionFolders/removeFromCollection. Notebooks/
   *  sketchbooks are index-backed — the mover itself updates their index
   *  entry, nothing else to do. Books/audio have no index (A96) — their
   *  `collection` field lives directly on the library.json item, so a
   *  successful move patches that field into the store + persists it here. */
  _moveItemToCollection(itemId, collectionName, storageMod) {
    return queueCollectionWork(() => get()._moveItemNow(itemId, collectionName, storageMod))
  },
  async _moveItemNow(itemId, collectionName, storageMod) {
    try {
      const s = get()
      const m = storageMod || await import('@/lib/storage')
      if (s.notebooks.some(n => n.id === itemId)) {
        await m.moveNotebookToCollection(itemId, collectionName)
        return
      }
      if (s.sketchbooks.some(sb => sb.id === itemId)) {
        await m.moveSketchbookToCollection(itemId, collectionName)
        return
      }
      const book = s.library.find(b => b.id === itemId)
      if (book) {
        const mover = book.type === 'audio' ? m.moveAudioToCollection : m.moveBookToCollection
        const ok = await mover(book, collectionName)
        if (ok) {
          set(st => ({ library: st.library.map(b => b.id === itemId ? { ...b, collection: collectionName || null } : b) }))
          await get().persistLibrary?.()
        }
      }
    } catch (err) { console.warn('[Gnos] _moveItemToCollection failed', err) }
  },
  removeFromCollection: (collectionId, itemId) => {
    set(s => ({
      collections: s.collections.map(c =>
        c.id === collectionId
          ? { ...c, items: c.items.filter(i => i !== itemId) }
          : c
      ),
    }))
    // Leaving a collection moves the file back to its type's default folder.
    get()._moveItemToCollection(itemId, null)
  },
  /** Move itemId so it sits at the position of targetItemId within the collection's items. */
  reorderCollectionItems: (collectionId, itemId, targetItemId) => set(s => ({
    collections: s.collections.map(c => {
      if (c.id !== collectionId) return c
      const items = [...c.items]
      const fi = items.indexOf(itemId)
      const ti = items.indexOf(targetItemId)
      if (fi === -1 || ti === -1) return c
      items.splice(fi, 1)
      items.splice(ti, 0, itemId)
      return { ...c, items }
    }),
  })),
  moveCollection: (collectionId, newParentId) => set(s => {
    // Reject moves that would create a cycle (new parent is itself or a descendant)
    let p = newParentId
    while (p) {
      if (p === collectionId) return {}
      p = s.collections.find(c => c.id === p)?.parentId || null
    }
    return {
      collections: s.collections.map(c =>
        c.id === collectionId ? { ...c, parentId: newParentId || null } : c
      ),
    }
  }),

  // ── Calendar events ──────────────────────────────────────────────────────────
  calendarEvents: [],
  setCalendarEventsStore: (events) => set({ calendarEvents: events }),
  async persistCalendarEvents() { await saveCalendarEvents(get().calendarEvents) },

  // ── Calendars (5.4 — multi-calendar support) ────────────────────────────────
  // { id, name, color, visible }[]. Every event's `calendarId` (null/'default'
  // for pre-existing events) should resolve to one of these; EventKit system
  // calendars get their own entries too (grouped client-side by e.calendar —
  // see Calendar.jsx's sysEvents effect), so a user can hide e.g. a noisy
  // "Holidays" or "Work" macOS calendar the same way as an app-native one.
  calendars: [],
  setCalendars: (calendars) => { set({ calendars }); saveCalendars(calendars).catch(() => {}) },
  addCalendar: (cal) => {
    set(s => ({ calendars: [...s.calendars, cal] }))
    saveCalendars(get().calendars).catch(() => {})
  },
  updateCalendar: (id, patch) => {
    set(s => ({ calendars: s.calendars.map(c => c.id === id ? { ...c, ...patch } : c) }))
    saveCalendars(get().calendars).catch(() => {})
  },
  removeCalendar: (id) => {
    set(s => ({ calendars: s.calendars.filter(c => c.id !== id) }))
    saveCalendars(get().calendars).catch(() => {})
  },
  toggleCalendarVisible: (id) => {
    set(s => ({ calendars: s.calendars.map(c => c.id === id ? { ...c, visible: !c.visible } : c) }))
    saveCalendars(get().calendars).catch(() => {})
  },

  // ── Active audio book ────────────────────────────────────────────────────────
  activeAudioBook: null,
  setActiveAudioBook: (book) => set({ activeAudioBook: book }),

  // ── Notes (keyed by bookId) ──────────────────────────────────────────────────
  notes: {},
  setNotes: (notes) => set({ notes }),
  addNote: (bookId, note) => set(s => ({
    notes: { ...s.notes, [bookId]: [...(s.notes[bookId] ?? []), note] },
  })),

  // ── Reader preferences ───────────────────────────────────────────────────────
  themeKey: 'dark',
  customThemes: {},
  fontSize: 18,
  lineSpacing: 1.7,
  fontFamily: 'Georgia, serif',
  tapToTurn: true,
  twoPage: false,
  justifyText: true,
  highlightWords: false,
  underlineLine: false,
  pageTransition: 'slide',
  fontWeight: 400,
  // Notebook prefs
  defaultViewMode: 'live',
  autosave: true,
  nbFontSize: 15,
  smartListContinuation: true,
  syntaxAutocomplete: true,
  // TTS prefs
  ttsEnabled: false,
  ttsVoice: '',
  ttsSpeed: 1,
  ttsRate: 1.0,
  piperVoice: '',
  // Audio prefs
  rememberPosition: true,
  defaultPlaybackSpeed: 1,
  // Calendar prefs
  calendarStartHour: 0,
  calendarEndHour: 24,
  calendarWeekStart: 0,
  calendarTimeFormat: '12h', // '12h' | '24h'
  // 'consistent' — fixed px-per-hour regardless of calendarStartHour/EndHour;
  // wider ranges scroll instead of squeezing rows shorter. 'proportional' —
  // the previous behavior, hour rows stretch/shrink to fit the visible
  // container so the whole day range is always on screen without scrolling.
  calendarHourSpacing: 'consistent',
  defaultEventDuration: 60,   // minutes — new timed events prefill to this length
  defaultReminderMinutes: null, // minutes before event, null = no reminder (5.1 not yet built)
  // Cross-tab notebook content sync — holds the most recently saved text per notebook id
  // so other tabs showing the same notebook can detect and apply the new content.
  notebookContentCache: {},
  setNotebookContentCache: (id, text) => set(s => ({
    notebookContentCache: { ...s.notebookContentCache, [id]: { text, ts: Date.now() } },
  })),

  // ── Plugin system ─────────────────────────────────────────────────────────────
  // installedPlugins: manifests discovered on disk (community) or bundled
  // enabledPluginIds: persisted set of ids the user has turned on
  installedPlugins: [],       // [{ id, name, version, description, bundled, error }]
  enabledPluginIds: [],       // [id, ...]  — persisted to prefs
  setInstalledPlugins: (list) => set({ installedPlugins: list }),
  setPluginEnabled: (id, enabled) => set(s => {
    const ids = enabled
      ? [...new Set([...s.enabledPluginIds, id])]
      : s.enabledPluginIds.filter(x => x !== id)
    get().persistPreferences()
    return { enabledPluginIds: ids }
  }),

  // Active collection workspace (null = Home / show all)
  activeCollectionId: null,
  setActiveCollectionId: (id) => set({ activeCollectionId: id }),

  // Filter persistence
  libSubFilter: 'all',
  setLibSubFilter: (f) => { set({ libSubFilter: f }); get().persistPreferences() },

  // Unified cross-type order for the main library tab
  unifiedLibraryOrder: [],
  setUnifiedLibraryOrder: (order) => set({ unifiedLibraryOrder: order }),

  // Quick note popup — custom save folder ('' = save into the archive as notebooks)
  quickNoteDir: '',

  // Quick note popup — show the fanned-card peek behind the active note
  quickNoteFanEnabled: true,

  // Sidebar behaviour: false = floating overlay that hides, true = always present (pinned)
  sidebarPinned: false,

  // Titlebar layout — ordered zones, customized via right-click → Customize Toolbar.
  // 'search' is a fixed member of center (guarded in the customize page).
  // The sidebar toggle is not part of the model — it always renders first on the left.
  titlebarLayout: defaultTitlebarLayout(),
  setTitlebarLayout: (titlebarLayout) => set({ titlebarLayout }),

  // Titlebar search-bar extras set by the active view — { text } and/or
  // { dropdown: { items: [{ id, label }], activeId, onSelect } }
  titlebarMeta: null,
  setTitlebarMeta: (titlebarMeta) => set({ titlebarMeta }),

  // Creation behaviour
  openOnCreate: true,
  setPreference: (key, value) => set({ [key]: value }),
  setPref: (key, value) => set({ [key]: value }),
  updateBookProgress: (id, chapter, page) => set(s => ({
    library: s.library.map(b => b.id === id ? { ...b, currentChapter: chapter, currentPage: page } : b),
  })),
  /** Persist ONE book's reading position to its own small file — NOT
   *  persistLibrary(), which rewrites the entire library array. Reading
   *  position autosaves constantly while a book is open; doing that against
   *  the whole array was fine until one entry bloated to hundreds of MB
   *  (A83) and every position tick paid to rewrite it. See storage.js's
   *  reading_progress section. */
  async persistBookProgress(id, chapter, page) {
    await patchReadingProgress(id, { currentChapter: chapter, currentPage: page })
  },

  // ── Ollama (optional AI) ─────────────────────────────────────────────────────
  ollamaUrl: '',
  ollamaModel: 'llama3',

  // One-shot handoff: GraphView3D.jsx's own Tags segment sets this right
  // before navigating to the 2D graph view, so GraphView.jsx's `graphTab`
  // seeds onto Tags instead of always resetting to 2D — "Tags opens the
  // same panel from either view." Read once (in GraphView's own useState
  // initializer) and cleared immediately after — never persisted, never
  // meant to outlive that one navigation.
  pendingGraphTab: null,

  // A sketch or deck waiting for its name: { type: 'sketchbook' | 'flashcard',
  // item, tabId } | null. App.jsx shows the dialog; the item only joins the
  // library once that's confirmed (see lib/createItems). Never persisted.
  pendingNewItem: null,

  // ── Mini audio player ────────────────────────────────────────────────────────
  miniAudioBook: null,
  miniAudioPlaying: false,
  miniAudioTitle: '',
  setMiniAudioBook: (book) => set({ miniAudioBook: book }),
  setMiniAudioPlaying: (v) => set({ miniAudioPlaying: v }),
  setMiniAudioTitle: (t) => set({ miniAudioTitle: t }),

  // ── User profile & archive ──────────────────────────────────────────────────────
  username: '',
  archivePath: '',
  onboardingComplete: false,
  // Live Share identity — host's own color/icon (PALETTE[0]/'user' matches
  // NoteCollabPanel.jsx's old hardcoded defaults, kept as fallback so an
  // unset pref reads identically to pre-this-change behavior).
  collabColor: '#3b82f6',
  collabIcon: 'user',
  setUsername: (username) => set({ username }),
  setArchivePath: (archivePath) => set({ archivePath }),
  setOnboardingComplete: (v) => {
    set({ onboardingComplete: v })
    if (v) localStorage.setItem('gnos_onboarding_done', '1')
    get().persistPreferences()
  },

  // ── Async actions ─────────────────────────────────────────────────────────────

  /** @param {string} [archiveOverride] Archive to boot against, instead of
   *  whatever the pointer file / prefs say. Passed by the archive switchers
   *  (SideNav, and the settings window via App.jsx's prefs-updated listener),
   *  which re-run init() to rebuild every collection against the newly-chosen
   *  folder. Needed because preferences live INSIDE the archive: reading them
   *  from the new archive yields THAT folder's `archivePath` field, which is
   *  stale (it names wherever the folder used to live) or empty (a fresh
   *  archive) — so without the override, init() would happily switch itself
   *  straight back and the user's choice would appear not to take. The
   *  override wins over both the pointer and prefs, and is written to the
   *  pointer file before the heavy scans so the choice survives a restart
   *  even if those scans fail; callers persist it into prefs themselves. */
  async init(archiveOverride) {
    // ── Step 1: read the pointer file from appDataDir/gnos/archive_path.json ──
    // This is a tiny file that always lives in the default location regardless
    // of where the user's archive is. It tells us the archive path so we can
    // point storage there before loading anything else.
    const savedArchivePath = archiveOverride || await loadArchivePointer()
    if (savedArchivePath) {
      // Set archivePath in the store NOW so getBaseDir() resolves to the archive
      set({ archivePath: savedArchivePath })
      resetBaseDir()
    }

    // ── Step 2: preferences first (one small file) so the theme + prefs paint
    //           immediately, instead of waiting on the heavy folder scans below. ──
    const prefs = await loadPreferences()

    if (prefs) {
      const {
        themeKey = 'dark', customThemes = {},
        fontSize = 18, lineSpacing = 1.7, fontFamily = 'Georgia, serif',
        tapToTurn = true, twoPage = false,
        justifyText = true, highlightWords = false, underlineLine = false, pageTransition = 'slide', fontWeight = 400,
        defaultViewMode = 'live', autosave = true, smartListContinuation = true, syntaxAutocomplete = true, nbFontSize = 15,
        rememberPosition = true, defaultPlaybackSpeed = 1,
        ttsEnabled = false, ttsVoice = '', ttsSpeed = 1, ttsRate = 1.0, piperVoice = '',
        ollamaUrl = '', ollamaModel = 'llama3',
        username = '', archivePath = '', onboardingComplete = false,
        collabColor = '#3b82f6', collabIcon = 'user',
        libSubFilter = 'all',
        calendarStartHour = 0, calendarEndHour = 24, calendarWeekStart = 0, calendarTimeFormat = '12h',
        calendarHourSpacing = 'consistent',
        defaultEventDuration = 60, defaultReminderMinutes = null,
        unifiedLibraryOrder = [], openOnCreate = true,
        enabledPluginIds = [],
        activeCollectionId = null,
        quickNoteDir = '',
        quickNoteFanEnabled = true,
        sidebarPinned = false,
        titlebarItems = null,
        titlebarLayout = null,
      } = prefs
      // archivePath from prefs wins over the pointer (they should match, but prefs is authoritative)
      set({ themeKey, customThemes, fontSize, lineSpacing, fontFamily,
            tapToTurn, twoPage, justifyText, highlightWords, underlineLine, pageTransition, fontWeight,
            defaultViewMode, autosave, smartListContinuation, syntaxAutocomplete, nbFontSize,
            rememberPosition, defaultPlaybackSpeed,
            ttsEnabled, ttsVoice, ttsSpeed, ttsRate, piperVoice,
            ollamaUrl, ollamaModel, username, collabColor, collabIcon, libSubFilter,
            calendarStartHour, calendarEndHour, calendarWeekStart, calendarTimeFormat, calendarHourSpacing,
            defaultEventDuration, defaultReminderMinutes,
            unifiedLibraryOrder, openOnCreate, enabledPluginIds, activeCollectionId,
            quickNoteDir, quickNoteFanEnabled, sidebarPinned,
            titlebarLayout: migrateTitlebarLayout(titlebarLayout, titlebarItems),
            // Pinned sidebar starts open
            ...(sidebarPinned ? { sideNavOpen: true } : {}),
            // An explicit override (the user just picked this folder) beats the
            // prefs file we just read OUT of that folder — see init()'s doc.
            archivePath: archiveOverride || archivePath || savedArchivePath,
            // A brand-new archive has no prefs of its own, so its
            // onboardingComplete reads false and would bounce an established
            // user back into onboarding. Switching archives is not a reset.
            onboardingComplete: archiveOverride ? true : onboardingComplete })
      applyTheme(themeKey, customThemes)
    } else {
      applyTheme('dark')
      // Same guard as the prefs branch: an archive with no prefs file at all
      // is a fresh folder, not a first run of the app. Step 1 already set
      // archivePath from the override; keep the user out of onboarding too.
      if (archiveOverride) set({ onboardingComplete: true })
    }

    // An explicit switch is a durable choice, so write it to the pointer file
    // immediately — before the heavy scans below, which can throw on a folder
    // that turns out to be unreadable. Getting the pointer down first means a
    // relaunch still comes up pointing at what the user picked, rather than
    // silently reverting to the old archive.
    // (saveArchivePointer logs and swallows its own failures.)
    if (archiveOverride) await saveArchivePointer(archiveOverride)

    // ── Step 3: FAST PASS — paint from the single-file flat indexes so the real
    //           library/notebooks appear on first frame. These are one JSON read
    //           each (vs. N per-folder meta.json scans), so they resolve well
    //           before the ~350ms splash fades. May be slightly stale — Step 4
    //           reconciles. Never persisted. ──
    const [fastLib, fastNb, fastSk, collections, flashcardDecks, calendarEvents, calendars] = await Promise.all([
      getJSON('library', []),
      getJSON('notebooks_meta', []),
      getJSON('sketchbooks_meta', []),
      getJSON('collections_meta', []),
      getJSON('flashcard_decks', []),
      loadCalendarEvents(),
      loadCalendars(),
    ])
    getJSON('external_refs', []).then(refs => { if (Array.isArray(refs) && refs.length) set({ externalRefs: refs }) }).catch(() => {})
    // A 'default' calendar always exists — pre-existing events (calendarId
    // null/'default' from before this feature) resolve to it instead of
    // silently disappearing once calendar visibility filtering is live.
    const calendarsWithDefault = (calendars?.length)
      ? calendars
      : [{ id: 'default', name: 'Calendar', color: '#3B82F6', visible: true }]
    set({
      library:    (fastLib?.length) ? fastLib : [],
      notebooks:  (fastNb?.length)  ? fastNb  : wantSamples() ? SEED_NOTEBOOKS : [],
      sketchbooks:(fastSk?.length)  ? fastSk  : wantSamples() ? SEED_SKETCHBOOKS : [],
      collections: collections ?? [],
      flashcardDecks: flashcardDecks ?? [],
      calendarEvents: calendarEvents ?? [],
      calendars: calendarsWithDefault,
    })
    if (!calendars?.length) saveCalendars(calendarsWithDefault).catch(() => {})

    // ── Step 3.5: relocate root-level bookkeeping into _internal/ BEFORE the
    //           reconcile pass below reads nb_index/sketches_index/etc. Must be
    //           AWAITED here, not fired-and-forgotten after — on the first
    //           launch after A87 shipped, running it after let the reconcile
    //           pass find _internal/nb_index.json missing (not moved yet),
    //           treat every real note/sketchbook as an orphan, and mass-adopt
    //           them with fresh ids; the migration then ran, saw its own
    //           freshly-written (bad) file at the destination, and skipped —
    //           stranding the real data at root. See A93. ──
    await migrateRootFilesToInternal().catch(err => console.warn('[Gnos] _internal migration error:', err))
    await migrateTypeMetaCachesToInternal().catch(err => console.warn('[Gnos] type-meta cache migration error:', err))
    await migrateCachesToLocal().catch(err => console.warn('[Gnos] local cache migration error:', err))

    // ── Step 4: RECONCILE — authoritative folder scans (self-heal trash/renames,
    //           attach book covers). Overwrites the fast-pass data once ready. ──
    const [library, notebooks, sketchbooks] = await Promise.all([
      loadLibrary(),
      loadNotebooksMeta(),
      loadSketchbooksMeta(),
    ])
    set({
      library:    (library?.length)    ? library    : [],
      notebooks:  (notebooks?.length)  ? notebooks  : wantSamples() ? SEED_NOTEBOOKS : [],
      sketchbooks:(sketchbooks?.length)? sketchbooks : wantSamples() ? SEED_SKETCHBOOKS : [],
    })
    const booksFlatP = migrateBooksToFlat(library ?? [])
      .then(r => { if (r?.migrated) console.info(`[Gnos] Flattened ${r.migrated} book(s)`) })
      .catch(err => console.warn('[Gnos] Book migration error:', err))
    const notebookFoldersP = migrateNotebooksToFolders(notebooks ?? []).catch(err => console.warn('[Gnos] Notebook migration error:', err))
    const sketchFlatP = migrateSketchbooksToFolders(sketchbooks ?? [])
      .then(() => migrateSketchbooksToFlat())
      .then(r => { if (r?.migrated) console.info(`[Gnos] Flattened ${r.migrated} sketchbook(s) → single .excalidraw files`) })
      .catch(err => console.warn('[Gnos] Sketchbook migration error:', err))
    const audioFlatP = migrateAudiobooksToFlat(library ?? [])
      .then(r => { if (r?.migrated) console.info(`[Gnos] Flattened ${r.migrated} audiobook(s)`) })
      .catch(err => console.warn('[Gnos] Audio migration error:', err))
    cleanupTrash().catch(err => console.debug('[Gnos] Trash cleanup error:', err))
    const notebookChainP = cleanupLegacyNotebookFiles()
      .then(r => { if (r?.removed) console.info(`[Gnos] Removed ${r.removed} legacy notebook junk file(s) → OS Trash`) })
      .then(() => migrateNotebooksToFlat())
      .then(r => { if (r?.migrated) console.info(`[Gnos] Flattened ${r.migrated} notebook(s) → single .md files`) })
      .then(() => migrateNotebookFoldersToIndex())
      .then(r => { if (r?.migrated) console.info(`[Gnos] Indexed ${r.migrated} folder-note(s), dropped their meta.json`) })
      .catch(err => console.debug('[Gnos] Notebook flatten/cleanup error:', err))
    // A folder at archive root IS a collection, full stop — sync collections_meta
    // against disk (registers folders dropped in externally, fixes notebook/
    // sketchbook membership to match physical location), THEN backfill any
    // pre-A96 membership whose file was never physically moved. Both wait for
    // every flatten migration above so paths resolve against their final
    // on-disk shape (fire-and-forget overall, just internally sequenced).
    Promise.allSettled([booksFlatP, notebookFoldersP, sketchFlatP, audioFlatP, notebookChainP])
      .then(() => syncFolderCollections())
      .then(() => getJSON('collections_meta', []))
      .then(collections => { if (collections?.length) set({ collections }) })
      .then(() => migrateCollectionMembershipToFolders())
      .catch(err => console.warn('[Gnos] collection sync/backfill error:', err))
  },

  /** Re-scan notebook folders so markdown edited outside the app (synced from
   *  another device, edited in another editor) shows up without a restart.
   *  Cheap: syncNotebooksFromDisk only rewrites meta for files whose mtime is
   *  newer than the recorded sync stamp. */
  async rescanNotebooks() {
    try {
      const notebooks = await loadNotebooksMeta()
      if (notebooks?.length) set({ notebooks })
      // Same "folder on disk = collection" reconciliation as init() — cheap,
      // and means a folder (or a file dropped into one) shows up live instead
      // of needing a relaunch.
      await syncFolderCollections()
      const collections = await getJSON('collections_meta', [])
      if (collections?.length) set({ collections })
    } catch (err) { console.debug('[Gnos] rescanNotebooks failed', err) }
  },

  /** Re-read every on-disk collection this store owns and overwrite the live
   *  state with it — the same "reconcile" reads init() does at Step 4, minus
   *  the one-time migrations/seeds. Exists for the two-real-windows case (a
   *  second WebviewWindow of the full app, e.g. via the dock's "New Window"):
   *  each window has its own in-memory store hydrated from disk at its own
   *  boot time, with no live sync between them, so edits made in one window
   *  are invisible in the other until something re-reads disk. This is that
   *  re-read — called on window focus (App.jsx), throttled the same way
   *  rescanNotebooks already was, so switching back to a window you'd left
   *  picks up whatever the OTHER window saved while you were gone. It is
   *  still a last-write-wins race if both windows are edited at the same
   *  moment rather than one-at-a-time — this narrows that window, it doesn't
   *  close it. Superset of rescanNotebooks; call this instead of that one
   *  from anywhere that wants the full picture, not just notebooks. */
  async refreshFromDisk() {
    try {
      const [library, notebooks, sketchbooks, collections, flashcardDecks, calendarEvents, calendars] = await Promise.all([
        loadLibrary(),
        loadNotebooksMeta(),
        loadSketchbooksMeta(),
        getJSON('collections_meta', []),
        getJSON('flashcard_decks', []),
        loadCalendarEvents(),
        loadCalendars(),
      ])
      set({
        ...(library?.length ? { library } : {}),
        ...(notebooks?.length ? { notebooks } : {}),
        ...(sketchbooks?.length ? { sketchbooks } : {}),
        ...(collections?.length ? { collections } : {}),
        ...(flashcardDecks ? { flashcardDecks } : {}),
        ...(calendarEvents ? { calendarEvents } : {}),
        ...(calendars?.length ? { calendars } : {}),
      })
    } catch (err) { console.debug('[Gnos] refreshFromDisk failed', err) }
  },

  /** User-invoked "reload the library from disk" (Cmd+R / View ▸ Reload
   *  Library). Deliberately stronger than refreshFromDisk in two ways:
   *
   *   1. It runs syncFolderCollections() first, so files/folders added or
   *      removed OUTSIDE the app (synced from another device, moved in
   *      Finder) are reconciled before we read the indexes back — a plain
   *      index read would miss them entirely.
   *   2. It assigns every collection UNCONDITIONALLY, where refreshFromDisk
   *      skips empty arrays (`...(library?.length ? …)`). That guard is
   *      right for the focus-triggered refresh — an empty read there is far
   *      more likely a half-written index than a real emptying, and blanking
   *      the user's library on a stray focus event would be alarming. But it
   *      also means deletions made elsewhere never disappear from this
   *      window. When the user explicitly asks to reload, an empty result IS
   *      the answer, so it wins.
   *
   *  `reloading` drives the spinner/disabled state in the UI and guards
   *  against overlapping runs from key-repeat on the shortcut. */
  reloading: false,
  async reloadLibrary() {
    if (get().reloading) return
    set({ reloading: true })
    try {
      // Reconcile disk → collections_meta BEFORE reading the indexes, so
      // externally-added folders/notes are already registered by the time we
      // load. Non-fatal: a failure here just means we reload the indexes as
      // they stand.
      try { await syncFolderCollections() }
      catch (err) { console.debug('[Gnos] reloadLibrary: folder sync failed', err) }
      const [library, notebooks, sketchbooks, collections, flashcardDecks, calendarEvents, calendars] = await Promise.all([
        loadLibrary(),
        loadNotebooksMeta(),
        loadSketchbooksMeta(),
        getJSON('collections_meta', []),
        getJSON('flashcard_decks', []),
        loadCalendarEvents(),
        loadCalendars(),
      ])
      set({
        library: library || [],
        notebooks: notebooks || [],
        sketchbooks: sketchbooks || [],
        collections: collections || [],
        flashcardDecks: flashcardDecks || [],
        calendarEvents: calendarEvents || [],
        calendars: calendars || [],
      })
    } catch (err) {
      console.warn('[Gnos] reloadLibrary failed', err)
    } finally {
      set({ reloading: false })
    }
  },

  async persistLibrary() {
    await saveLibrary(get().library)
  },
  async persistNotebooks() {
    await saveNotebooksMeta(get().notebooks)
  },
  async persistSketchbooks() {
    await saveSketchbooksMeta(get().sketchbooks)
  },
  async persistFlashcardDecks() {
    return setJSON('flashcard_decks', get().flashcardDecks)
  },
  async persistCollections() {
    await setJSON('collections_meta', get().collections)
  },
  async persistPreferences() {
    const s = get()
    await savePreferences({
      themeKey: s.themeKey, customThemes: s.customThemes,
      fontSize: s.fontSize, lineSpacing: s.lineSpacing, fontFamily: s.fontFamily,
      tapToTurn: s.tapToTurn, twoPage: s.twoPage,
      justifyText: s.justifyText, highlightWords: s.highlightWords, underlineLine: s.underlineLine, pageTransition: s.pageTransition, fontWeight: s.fontWeight,
      defaultViewMode: s.defaultViewMode, autosave: s.autosave,
      smartListContinuation: s.smartListContinuation, syntaxAutocomplete: s.syntaxAutocomplete, nbFontSize: s.nbFontSize,
      rememberPosition: s.rememberPosition, defaultPlaybackSpeed: s.defaultPlaybackSpeed,
      ttsEnabled: s.ttsEnabled, ttsVoice: s.ttsVoice, ttsSpeed: s.ttsSpeed, ttsRate: s.ttsRate, piperVoice: s.piperVoice,
      ollamaUrl: s.ollamaUrl, ollamaModel: s.ollamaModel,
      username: s.username, archivePath: s.archivePath, onboardingComplete: s.onboardingComplete,
      collabColor: s.collabColor, collabIcon: s.collabIcon,
      libSubFilter: s.libSubFilter,
      calendarStartHour: s.calendarStartHour, calendarEndHour: s.calendarEndHour, calendarWeekStart: s.calendarWeekStart, calendarTimeFormat: s.calendarTimeFormat, calendarHourSpacing: s.calendarHourSpacing,
      defaultEventDuration: s.defaultEventDuration, defaultReminderMinutes: s.defaultReminderMinutes,
      unifiedLibraryOrder: s.unifiedLibraryOrder, openOnCreate: s.openOnCreate,
      enabledPluginIds: s.enabledPluginIds,
      activeCollectionId: s.activeCollectionId,
      quickNoteDir: s.quickNoteDir,
      quickNoteFanEnabled: s.quickNoteFanEnabled,
      quickNoteSize: s.quickNoteSize,
      sidebarPinned: s.sidebarPinned,
      titlebarLayout: s.titlebarLayout,
    })
    // Always keep the pointer file up to date so init() can find the archive on next launch
    if (s.archivePath) {
      await saveArchivePointer(s.archivePath)
    }
  },
  setTheme(key) {
    const { customThemes } = get()
    set({ themeKey: key })
    applyTheme(key, customThemes)
    get().persistPreferences()
  },
}))

export default useAppStore

import { useShallow } from 'zustand/react/shallow'
export const useAppStoreShallow = (selector) => useAppStore(useShallow(selector))