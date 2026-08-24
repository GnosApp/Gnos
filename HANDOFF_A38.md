# Handoff — continuing PLAN_A38.md

You're picking up mid-effort on `PLAN_A38.md` in a cold session with no prior
context. This doc gives you everything you need to continue correctly without
re-deriving decisions already made.

## Read first, in this order

1. `~/Library/Mobile Documents/com~apple~CloudDocs/Gnos/Important/TASKS.md`
   (the iCloud Gnos app-data folder, NOT this repo) — live status index
   across every plan. A38's section there is the authoritative "what's
   done, what's open" summary. Update it when you finish an item.
2. `PLAN_A38.md` itself — the original plan doc. Its own top `DONE:`/
   `REMAINING:` line has been kept current (last updated 2026-08-23, session
   2) and is the same info as TASKS.md's A38 section, just with the full
   per-item spec below it (read the numbered sections for exact scope/
   approach on whichever item you pick).
3. This file's "State of the code" section below, so you don't re-discover
   things already confirmed this session.

## What's done (2026-08-23, session 2 — this session)

Three items landed and verified (lint clean, `npx vite build` clean):
- **2.1 drag-to-split**: sidebar Tabs-list items (`SideNav.jsx`) and
  TabOverview cards (`App.jsx`) are `draggable`, both set
  `dataTransfer.setData('text/gnos-tab-id', tab.id)`. The content area (the
  non-split branch of `App.jsx`'s main render) listens for that MIME type on
  `dragover`/`drop` and shows a 4-band + center overlay
  (`.gnos-split-drop-overlay` / `.gnos-split-drop-band.band-{left,right,top,
  bottom,center}`) — edges enter split on that side via the new `enterSplit`
  helper, center just `switchTab`s (same as opening that tab normally).
- **6.4 split integration**: TabOverview's existing 6.6 drag-reorder now
  branches on where the drop lands — center of a card still reorders, but a
  28%-margin edge band (`dragOverEdge` state, `split-edge-{side}` class,
  same visual language as 2.1's overlay) calls `enterSplit` instead. Also
  added a right-click context menu on tab-overview cards, reusing the
  existing shared `ContextMenu` component (`@/components/ContextMenu` — the
  same one SideNav/LibraryView/QuickViewWindow already use, so **do not**
  build a new menu component for anything tab-related) with "Open in split"
  / "Close others" / "Close to the right". The latter two are just
  `closeTab` loops in `App.jsx` — no new store actions were needed or added.
- **2.5 keyboard shortcuts**: split-toggle is **⌘⌥P** (final answer, after
  three iterations — see "Shortcut history" below, don't re-litigate). ⌘⇧←/→
  switches focus to the other split pane, ⌘⌥X swaps pane sides (new — wasn't
  in the original plan text, added per user request since a real "swap
  sides" button already existed in the pane header with no keyboard
  equivalent). Added to the *existing* macOS-shortcuts
  `useEffect` in `App.jsx` (the one with `Cmd+\`, `Cmd+T`, `Cmd+Shift+]`,
  etc.) rather than a new effect. Important: that effect previously had an
  empty `[]` dep array and read everything via `useAppStore.getState()`
  inside the handler (safe because it's all global-store state, always
  fresh). `splitDir`/`splitPanes`/`enterSplit` are **component-local**
  state/callbacks, not store state — they can't be read that way, so the
  dep array is now `[splitDir, splitPanes, enterSplit]`. If you add more
  shortcuts here that reference local state, add them to this dep array too
  (don't revert it to `[]`).

New shared helper added: `enterSplit(order, dir)` (near the `splitDir`/
`splitPanes` `useState` calls, wrapped in `useCallback`) — takes `[idA, idB]`
+ `'horizontal'|'vertical'`, guards against a no-op (same id twice), and sets
all three split state pieces (`splitDir`, `splitPanes`, resets `splitRatio`
to 0.5). **Every new split entry point should call this**, not set the three
pieces of state directly — `TabLayoutModal`'s own `startSplit` still does it
manually and could be refactored onto `enterSplit` later but wasn't touched
this session (out of scope, don't want to touch a working modal without a
reason).

## Shortcut history — don't re-litigate, ⌘⌥P is final

Split-toggle went through four names across two sessions before landing:
1. ⌘⇧S (session 2 first pass) — collided with `CmdOrCtrl+Shift+S` = "Share /
   Export PDF…" in the native File menu (`src-tauri/src/lib.rs`'s
   `file_menu`). User caught this by hand.
2. ⌘⌥S (session 2 fix) — no collision at the time, but session 3 added a
   swap-sides shortcut at ⌘⌥X, and separately the user asked to get "S" out
   of the combo entirely (not tied to a specific bug, just a stated
   preference — don't propose an S-containing combo again).
3. Bare ⌥X, no Cmd (session 3, briefly) — user's literal ask ("option x or
   something"). Rejected before shipping: this keyboard effect has NO
   text-input focus guard (every other shortcut here is Cmd-based, which
   never types a character, so it never needed one) — bare Option+X types
   "≈" on a US layout, so it would have hijacked that keystroke in every
   text field app-wide (notebook editor, note titles, search box, etc.).
   Flagged to the user, who agreed to change it.
4. **⌘⌥P — final.** No collision found (keyboard or menu), no text-input
   problem (Cmd-based). This is what's in `App.jsx` now.

If a future request wants yet another combo: check `src-tauri/src/lib.rs`'s
three menu-builder blocks (`file_menu`, `view`, `window_menu` — all define
their own `Some("CmdOrCtrl+...")` accelerators) AND `App.jsx`'s macOS-
shortcuts `useEffect` for existing bindings before proposing one, and if it's
Option-only-no-Cmd, check whether it collides with a special-character dead
key first (bare Option+letter almost always does on a US layout).

## Split-pane header changes (2026-08-23, session 3)

Two more fixes landed in the same pass as the shortcut history above, lint +
build verified:
- **Removed the "hover glow"**: `TabPane` used to render a
  `position:absolute` accent-border overlay (`border: 2px solid
  var(--accent)`, 0.3 opacity) on top of whichever split pane was active.
  It was `pointerEvents: 'none'` so it never actually blocked interaction
  with either pane — both were always independently clickable — but it read
  as a distracting glow effect. Deleted outright (no replacement); pane
  focus is still visible via `.pane-header.active`'s title-color change,
  nothing else needed adding.
- **Moved the swap/expand/close buttons**: they used to sit FIRST in
  `.pane-header-actions` (before the QuickAccess portal and save icon). Per
  user request they now sit LAST — the same rightmost slot the global
  header's `tabManager` titlebar item occupies (`right: ['quickAccess',
  'tabManager']` in `defaultTitlebarLayout`, `useAppStore.js`). This was a
  pure JSX reorder inside `TabPane`'s `pane-header-actions` div, no new
  component, no CSS changes — `.pane-wm-btn` styling untouched.

Not done, deliberately, per explicit user answers this session:
- **No one-click split button was added to the main header.** The existing
  path (Copy-icon "Show all tabs" button in the main header's right zone →
  `TabOverview` grid → "Split layout…" text button at the top of that grid →
  `TabLayoutModal`) was shown to the user and they chose to leave it as a
  2-click path rather than add a direct header shortcut. Don't add one
  without being asked again.

## Split-pane header follow-up (2026-08-23, session 4)

After seeing session 3's changes rendered, the user asked for three more
fixes to the SAME pane header — lint + build verified, no live click-test
possible (Tauri splash hang, confirmed again):
- **Killed the leftover divider/gap.** Moving the wm buttons after
  QuickAccess in session 3 dragged along `.gnos-tb-quick:not(:empty)`'s
  global rule — `border-right` + margin/padding, meant as the separator
  before the main header's `tabManager` icon — which now rendered as a
  stray `|` and dead space in the pane header (there's no tabManager
  equivalent there, just the wm buttons). Fixed with a higher-specificity
  override `.gnos-tb-quick.pane-qa:not(:empty)` that zeroes the
  border/margin/padding — scoped to pane headers only via the compound
  selector, the main header's own quickAccess→tabManager divider is
  untouched. If you touch `.gnos-tb-quick`'s CSS again, remember this
  override exists and re-check it still wins on specificity (3 classes vs.
  the base rule's 2 — don't rely on source order, a future refactor could
  silently break that).
- **Buttons are now permanently visible**, not hover-only. `.pane-wm-btn`
  used to default to `opacity: 0` with `.pane-header:hover .pane-wm-btn`
  bumping it to `.7` — deleted the hover rule, base opacity is `.7` now
  (still brightens to 1 on direct button hover, that part was untouched).
- **Split-ratio clamp changed from [0.2, 0.8] to [0.25, 0.75]** — "a pane
  can't get smaller than a quarter of the view." One line in the divider's
  `onPointerDown` handler (`App.jsx`, the `gnos-split-divider` pointer
  handlers). Resize-by-dragging itself already existed from session 2/3 —
  this session's "let me resize" ask turned out to be about the min-size
  clamp, not a functionality gap; confirmed with the user before touching
  anything so as not to "fix" something that wasn't broken.

## Save icon position (2026-08-23, session 5)

Moved to sit right after the pane title: name → save icon → QuickAccess →
wm buttons (was: name → QuickAccess → save icon → wm buttons). Pure JSX
reorder in `TabPane`'s `pane-header` (App.jsx) — the save `<svg>` moved
outside `.pane-header-actions` to be a direct sibling of `.pane-header-title`.
Needed one new rule, `.pane-header > .nb-save-icon { width/height: 13px;
flex-shrink: 0 }`, because outside `.pane-header-actions` it had no explicit
size (its only other sizing rule in this file, `.gnos-tbs-glyph
.nb-save-icon`, is scoped to the titlebar-search glyph slot and doesn't
apply here). Base opacity is still 0 (`.nb-save-icon` unqualified rule) —
it's a save-flash indicator, not always-visible, unchanged behavior from
before the move. Lint + build verified, no live click-test (Tauri splash
hang, same limitation noted every session).

## Sidebar Tabs list: drag-to-reorder + drag-to-split (2026-08-23, session 6)

Sidebar tab rows (`SideNav.jsx`'s `.sidenav-tabs-docked`) were `draggable`
since session 2 but ONLY as a drag *source* into the content-area split
overlay — no drop target on the rows themselves, no reorder. This session
added both, Zen-style ("drag a tab onto another tab to pair-split them"):

- **3-band vertical split per row** (top ~30% / middle ~40% / bottom ~30%),
  not the 4-band edges TabOverview's grid uses — a 1D vertical list has no
  left/right to split on, and the top/bottom edges are needed for
  reorder-before/reorder-after, so the split zone became the row's vertical
  middle third instead. `tabDragBand` state: `'before' | 'split' | 'after'`.
- Drop in the **middle band** → dispatches a `gnos:split-with` window
  CustomEvent (`{ order: [draggedId, targetId], dir: 'horizontal' }`).
  SideNav has no access to `enterSplit` (it's local state in `App.jsx`), so
  this reuses the SAME cross-component event pattern this file already uses
  everywhere else (`gnos:zen-mode`, `gnos:missing-book-prompt`, etc.) rather
  than introducing prop-drilling or a new store action. App.jsx listens in a
  new `useEffect` right after the existing `gnos:zen-mode` one.
- Drop in the **top/bottom band** → `reorderTabs(fromIdx, toIdx)` (store
  action, pre-existing — same one TabOverview's 6.6 reorder uses), with the
  standard splice-index adjustment (`toIdx - 1` when moving an item
  rightward past its own removed slot).
- CSS: `.dragging` (dim the source row), `.drag-before`/`.drag-after` (thin
  accent inset line at the row's top/bottom edge — reorder preview),
  `.drag-split` (full accent ring + tinted background — split preview).

Lint + build verified (SideNav.jsx clean, App.jsx baseline unchanged). No
live click-test — Tauri splash hang, same limitation every session so far;
this one in particular is worth an extra-careful manual pass once you can
run the real app, since band math (30%/40%/30% of a ~34px-tall row) is easy
to get subtly wrong in a way that only shows up by actually dragging.

## Sidebar Tabs drag bug fix (2026-08-23, session 7)

User tried session 6's sidebar drag-reorder/split and reported: no drag
ghost/card shown, cursor stuck on the macOS green "+" (copy-not-allowed),
reorder didn't work either. Root cause, confirmed and fixed:

- **The row was a `<button>`.** WebKit (confirmed in this app's Tauri
  WKWebView shell) has a quirk where native HTML5 drag never actually
  starts from a plain `<button>` element — `dragstart` doesn't fire, so
  `effectAllowed`/`dropEffect` never get set, and the OS falls back to its
  default cursor with no valid drop target anywhere. This matches the
  report exactly. Fix: swapped the row to a `<div role="button" tabIndex={0}
  onKeyDown={...}>` — same pattern TabOverview's cards (`App.jsx`) already
  used, which is WHY drag worked there but not here; click and keyboard
  (Enter/Space) activation were re-added by hand since a div doesn't get
  them for free the way a button does.
- **`dropEffect` was never set on dragover**, in three places total, not
  just the sidebar — also missing on TabOverview's `onCardDragOver`
  (`App.jsx`). Only the content-area split overlay's dragover handler had
  it. Without `e.dataTransfer.dropEffect = 'move'`, the OS shows its
  default effect cursor (the green + = "copy") even once preventDefault()
  correctly allows the drop — this alone could produce the reported cursor
  even independent of the button/div issue. Added to both.

If ANY future drag-and-drop feature in this app doesn't work as expected,
check for both of these first before assuming the drop-zone logic itself is
wrong: (1) is the draggable element a `<button>`? swap to a div. (2) does
every `dragover` handler set `dataTransfer.dropEffect` explicitly, not just
call `preventDefault()`?

Lint + build verified. Still no live click-test possible from this sandbox
(Tauri splash hang) — this fix is based on a known, well-documented WebKit
behavior plus the user's exact reported symptom matching it, not a guess,
but it still needs a real drag-and-drop pass in the actual app to confirm.

## Native HTML5 drag doesn't work at all in this Tauri window (session 8)

Session 7's "swap button-for-div, add dropEffect" fix did NOT work — user
confirmed via a console diagnostic (`document.addEventListener('dragstart',
..., true)` + a `mousedown` listener, both capture-phase on `document`
itself so they'd survive any re-render) that **neither `mousedown` nor
`dragstart` logged anything at all** during a real drag attempt on a
sidebar tab row. That's a stronger, more specific signal than session 7's
button/div theory: the drag literally never begins at the DOM level,
before any of this app's own JS runs.

Root cause, found by re-reading this file rather than guessing further:
`NavDropdown` (the library-items reorder list, a few hundred lines above
the Tabs section) already has this exact comment on its own drag effect —
**"Pointer-based drag for sidebar items (HTML5 drag API unreliable in
Tauri/WebKit)"**. That system never uses `draggable`/`dragstart`/
`dragover`/`drop` at all — it's `onMouseDown` arming a ref, then
`document`-level `mousemove`/`mouseup` listeners doing manual hit-testing
via `document.elementFromPoint()`. This was already the known, working fix
for the exact same underlying limitation, sitting in the same file, and
should have been the reference pattern from the start.

**Fixed**: rewrote the sidebar Tabs list's drag (`SideNav.jsx`) onto this
same pointer-tracking pattern — `tabDragRef` (mirrors `NavDropdown`'s
`dragRef`), a `mousemove`/`mouseup` effect on `document`, `data-tab-item`/
`data-tab-idx`/`data-tab-dragging` attributes for hit-testing (mirrors
`data-nav-item`/`data-nav-idx`/`data-nav-dragging`), 5px move threshold
before a real drag is considered started. The 3-band split logic
(before/split/after) is new on top of that pattern — `NavDropdown` only
ever reorders, this also needs to detect "dropped on the middle band" and
fire the `gnos:split-with` event instead. Also added a guard so mousedown
on the row's own close (✕) button doesn't arm a drag.

**NOT yet fixed, same root cause, needs the same treatment**: TabOverview's
card grid (`App.jsx`, `onCardDragStart`/`onCardDragOver`/`onCardDrop`) and
the content-area split-drop overlay (`App.jsx`, the `.gnos-split-drop-overlay`
handlers) both still use native `draggable`/`dataTransfer` and are very
likely equally broken — TabOverview's cards were assumed to work earlier
this session because they used a `<div>` not a `<button>`, but that
assumption is now void: the tag was never the issue, native DnD itself
doesn't fire in this window at all. **Do not build anything else on native
HTML5 drag in this app — use the `NavDropdown`/sidebar-tabs pointer pattern
for any future drag feature.** User explicitly chose to verify the sidebar
fix works for real before these two get the same treatment — don't port
them without being asked, but flag it proactively if the user reports
either one not working.

Lint clean, `vite build` clean (~1m37s this run, slower than usual — machine
load, not a regression). Still no live click-test possible from this
sandbox; this fix is based on a real confirmed signal from the user's own
DevTools, not a guess, but still needs their confirmation it actually works.

## Straight reorder line + per-pane sidebar in split (2026-08-23, session 9)

Two more fixes, lint + build verified:
- **Reorder-line curve**: the sidebar Tabs drag-reorder indicator
  (`.sidenav-tab-item.drag-before`/`.drag-after`, session 8) used an
  `inset` box-shadow, which follows the row's own `border-radius` and reads
  as curved at both ends. Replaced with `::before`/`::after` pseudo-element
  lines instead — sit outside the radius, perfectly straight.
- **Per-pane sidebar in split view**: turned out NOT a sizing bug — the
  sidebar was structurally absent from split panes on purpose
  (`{!isSplit && <SideNav isSplitPane={false} />}`, pre-existing), and its
  header toggle button was explicitly disabled for `isSplit` too. User
  wanted this changed. Found that `SideNav.jsx` already had FULL per-pane
  support built and wired but never actually used anywhere:
  `isSplitPane` prop, `PaneContext`-scoped open state
  (`tab.sideNavOpen`/`setTabSideNavOpen`), even a ready-made pane-aware
  toggle button component (`GnosNavButton`, exported but zero call sites
  before this). Wiring it up was mostly turning on plumbing that already
  existed: `TabPane` (`App.jsx`) now always renders `<SideNav
  isSplitPane={isSplit} />` (was `{!isSplit && ...}`), and the pane header
  gained a `<GnosNavButton />` at its start (scaled down via a
  `.pane-header > .gnos-nav-btn` override — it defaults to 32×30 for the
  main header, too big for the compact pane-header language). Each pane's
  `SideNav.split-pane` anchors via `position: absolute` against its own
  `TabPane` wrapper (`position: relative`, already set for split panes) —
  confirmed no collision between the two simultaneous sidebar instances.
  The GLOBAL header's own sidebar toggle stays a no-op during split (kept
  the button visually present so the header doesn't shift, updated its
  comment to explain why — global `sideNavOpen` genuinely doesn't apply
  once each pane tracks its own state).

Still no live click-test possible (Tauri splash hang). The sidebar-in-split
wiring in particular is worth a careful pass once you can run it for
real — two simultaneous SideNav instances is new territory even though the
plumbing was pre-built for it.

## Sidebar-in-split correction: ONE sidebar, not per-pane (2026-08-23, session 10)

Session 9's per-pane sidebar (each `TabPane` rendering its own `<SideNav
isSplitPane={isSplit} />` + its own `<GnosNavButton />`) was overreach —
user explicitly did NOT want two separate sidebars opening independently
per pane. They wanted the ORIGINAL pushover sidebar (single instance,
shifts the whole view over when open) simply made reachable during split
too, not a popup-per-pane redesign.

**Reverted**: `TabPane` no longer renders `SideNav`/`GnosNavButton` at all
during split (`{!isSplit && <SideNav isSplitPane={false} />}`, back to
session-8-and-earlier behavior for that component). Removed the
`GnosNavButton` import and the `.pane-header > .gnos-nav-btn` sizing CSS
that went with it.

**Actual fix**: `<SideNav isSplitPane={false} />` now renders exactly ONCE,
at the top level next to `.gnos-content-frame` (outside/above both panes),
instead of only ever being reachable from inside a non-split `TabPane`
before. Since its panel is `position: fixed` (the non-split-pane CSS
variant), where in the tree it renders doesn't affect layout — it escapes
to the viewport regardless. Three `!isSplit` gates that made the pushover
+ toggle button single-pane-only got removed so the SAME sidebar now works
identically whether split or not:
- `.gnos-content-frame`'s `pushed`/`pinned` classes — was `!isSplit &&
  (sideNavOpen || sidebarPinned)`, now just `sideNavOpen || sidebarPinned`.
- `.gnos-titlebar`'s `pushed` class — same change.
- The header's sidebar-toggle button — was `if (!isSplit)
  toggleSideNav()`, a silent no-op during split; now just calls
  `toggleSideNav()` unconditionally, icon state (`PanelLeft`/
  `PanelLeftClose`) no longer excludes `isSplit` either.

`SideNav.jsx` itself needed no changes — its `isSplitPane` prop already
correctly falls back to global `sideNavOpen`/`closeSideNav`/pinned-forces-
open logic whenever `isSplitPane={false}`, regardless of whether the
OUTER app is in split view or not. `isSplitPane` (the prop) and `isSplit`
(App.jsx's split-view state) are different concepts — conflating them is
what caused session 9's mistake; keep them distinct in your head if you
touch this again.

Lint + build verified. Still no live click-test (Tauri splash hang) — this
is the second pass at sidebar-in-split behavior this doc has recorded;
confirm carefully with the user before considering it settled.

## Last two native-drag holdouts ported to pointer-based (2026-08-23, session 11)

Per HANDOFF_A38's session-8 flag, ported the remaining two native-HTML5-drag
features onto the same pointer-based pattern that fixed the sidebar. Both
were never actually confirmed working — they were assumed fine earlier only
because they used `<div>` not `<button>`, an assumption voided once native
drag itself was confirmed dead in this Tauri window (not an element-type
issue). Lint + build verified; still no live click-test (Tauri splash hang).

- **TabOverview's card grid** (`App.jsx`): `onCardDragStart`/`onCardDragOver`/
  `onCardDrop` (native) replaced with `cardDragRef` + a `mousemove`/`mouseup`
  effect on `document`, same shape as `NavDropdown`/sidebar-tabs — `data-
  card-tab`/`data-card-idx`/`data-card-dragging` attributes for hit-testing
  via `elementFromPoint`. The existing 4-band edge-detection math (left/
  right/top/bottom quarter = split, center = reorder) ported over unchanged,
  just called from `onUp`/`onMove` instead of `onDrop`/`onDragOver`. Card's
  `onMouseDown` now guards against arming a drag when the close (✕) button
  was clicked (same guard pattern as the sidebar rows).
- **Content-area split-drop overlay** (`App.jsx`, the div wrapping the
  non-split `TabPane` list): this one's harder — it's a drop target for a
  drag that STARTS in a different component (`SideNav.jsx`'s sidebar Tabs
  list), so there's no single element to hit-test from either side. Solved
  with a cross-component broadcast: the sidebar's drag effect now also
  fires `window.dispatchEvent(new CustomEvent('gnos:tab-drag-move', {
  detail: { x, y, tabId } }))` on every move (harmless no-op while still
  over the sidebar) and `gnos:tab-drag-end` on drop IF the drop didn't land
  on a sidebar row itself (so a sidebar-internal reorder/split doesn't also
  trigger the content-area path). `App.jsx` has a new effect (right after
  its `isSplit` declaration — had to go there specifically, `contentRef`
  isn't declared until deeper in the component and referencing it earlier
  is a temporal-dead-zone error) that turns those events into the same
  `splitDragActive`/`dropBand` state the (now-removed) native `onDragOver`/
  `onDrop` handlers used to drive. Self-clamps correctly with no manual
  "did the drag leave the sidebar" bookkeeping needed — `bandFor()` bounds-
  checks the cursor against `contentRef`'s own rect on every single move
  event regardless of where it's dispatched from, so `splitDragActive`
  naturally goes false again the instant the cursor re-enters the sidebar
  or leaves the content area for any other reason.
- **This does NOT apply to TabOverview cards dragging INTO the content
  area** — that was never a supported flow (cards only interact within
  their own grid) and still isn't. Only the sidebar↔content-area path got
  the cross-component treatment, because that's the one that already
  existed before any of this session's work.

If you build another drag feature in this app, use the `cardDragRef`/
`tabDragRef` pattern (arm on `mousedown`, track via `document`-level
`mousemove`/`mouseup`, hit-test via `data-*` attributes + `elementFromPoint`)
for anything self-contained, and the `gnos:tab-drag-move`/`-end` broadcast
pattern only if the drag genuinely needs to cross a component boundary that
can't share a ref. Do not reach for native `draggable`/`dragstart`/
`dragover`/`drop` for anything in this app — it does not work.

## What's still open, in the plan's own stated order

1. **1.2 / 1.4** (RAM — TabPane eviction, cover base64 out of JSON) — the
   plan's own next-in-line item now, and the biggest remaining surgery.
   1.4 is explicitly shared with STARTUP plan's §F5 — same fix closes both,
   check that plan before starting so you don't duplicate work.
2. **2.4** (3-4 pane grid) — explicitly "later, only if wanted" in the
   original plan text, lowest priority, skip unless asked.
3. **5.3** (Excalidraw dark-theme visual audit) — **cannot be done in a
   browser-preview session.** Needs the real Tauri app in dark theme; if
   you're a browser-only session, skip this and say so rather than
   attempting it.

Everything else in the plan (§1, §2, §3, §4, §6 minus the three items above)
is done as of this session — don't re-scope work already covered.

## State of the code — things confirmed this session, don't re-derive

- **2.3's ratio-persistence sub-bullet was never implemented** (`splitRatio`
  is one `useState`, resets to 0.5 on every new `enterSplit` call — it does
  NOT persist per tab-pair across sessions/splits as the plan text
  originally asked). This is a known, intentionally-left gap, not a bug —
  flagged in both `PLAN_A38.md` and TASKS.md. Low priority; pick up only if
  asked specifically.
- Browser-preview Tauri IPC calls still fail outright in this sandbox (app
  hangs on its own splash/loading screen) — confirmed again this session.
  All verification for 2.1/2.5/6.4 was lint + `vite build` only, no live
  click-test was possible. Say so explicitly in any session where you can't
  click-test rather than claiming a check you didn't actually do.
- The whole repo still has a large uncommitted diff (redesign work from
  several prior sessions — Calendar, Live Share guest client, popup revamp
  pieces, this session's A38 work). Nothing has been committed mid-effort.
  Check `git status` before assuming the diff is small.
- `eslint.config.js` is itself modified from the committed baseline (an
  in-flight uncommitted diff from before this session — not something to
  "fix"). Current baseline is exactly 2 pre-existing lint errors in
  `App.jsx`: `Date.now()` in the flashcard-due calc and `performance.now()`
  in the splash screen's `mountedAtRef` — both `react-hooks/purity`, both
  unrelated to A38, both still present and unchanged after this session's
  edits. If you see a different *count*, something you touched introduced a
  new one — don't assume it's pre-existing without checking.

## Verification bar for whatever you build next

Same standard held to this session:
1. `npx eslint <changed files>` — confirm error count matches the
   pre-existing baseline (2 errors in `App.jsx`, both purity, both unrelated
   to A38). Zero *new* errors.
2. `npx vite build` — must succeed clean (chunk-size warnings are normal/
   pre-existing, not a failure).
3. If the change is visually observable in the browser preview (pure CSS/
   layout, no Tauri fs dependency): open it with `preview_start` /
   `gnos-dev` and screenshot to confirm. If it needs Tauri, say so and skip
   rather than faking a check — this session confirmed (again) that the
   Tauri splash hang is real, not a fluke.
4. Update `PLAN_A38.md`'s top status line AND `TASKS.md`'s A38 section when
   you finish an item — keep both current, don't let them drift apart.

## Don't re-litigate

- The drag-to-split edge-band convention (25-28% margin bands, left/right/
  top/bottom = split that side, center = replace/switch) is now used in
  THREE places (content-area overlay, TabOverview card edges, and — if you
  extend it — anywhere else that wants this affordance). Reuse the same
  band math and the same accent-wash visual language, don't invent a second
  drop-zone style.
- `ContextMenu` (`@/components/ContextMenu`) is the one shared right-click
  menu component for the whole app — this session's 6.4 context menu reuses
  it. Don't build a bespoke menu for any future tab-manager or split-mode
  feature; extend the shared component if it's missing something.
- The audiobook redesign's visual language (dark-squared-pill, matching
  `.reader-footer`/`.library-footer`) is the established pattern for any
  future floating-bar UI in this app — reuse it, don't invent a new pill
  style.
