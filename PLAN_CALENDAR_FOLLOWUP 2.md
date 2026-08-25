# Calendar follow-up — build plan

Scope: `src/components/Calendar.jsx` (main file), `src/views/CalendarView.jsx`, possibly `src/App.jsx` (titlebar). Each item below is root-caused against current code, not guessed — file/line refs point at the actual bug.

---

## 1. Views don't fill available height (Week/Day + Year)

**Confirmed bug, same root cause class as the Year-view fix already shipped.** `TimeGrid` (week/day) has a fullHeight branch that *should* stretch:

```js
// Calendar.jsx:941
<div ref={gridRef} style={{...(fh?{flex:1,minHeight:0,overflow:'hidden'}:{maxHeight:440,overflowY:'auto'}),...}}>
```

`fh` (fullHeight) is `true` here — `CalendarView.jsx` passes `<FullCalendar fullHeight />` and wraps it in `flex:1;display:flex;flexDirection:column`. So on paper the flex chain should reach `TimeGrid`. The screenshot shows a real gap below 8:00pm regardless — meaning either:
- an ancestor in the chain (the calendar card's own outer div, or a wrapper) isn't actually participating in flex sizing, so `flex:1` collapses to content height instead of stretching, or
- `TimeGrid`'s `ResizeObserver`-driven `slotH` (Calendar.jsx:848-853) is computing against a stale/wrong `contentRect.height` and landing short.

**Action**: instrument (or just read) the full ancestor chain from `CalendarView`'s `flex:1` div down through the calendar card (`FullCalendar`'s outer `div`, Calendar.jsx ~line 1589) into `TimeGrid`'s `gridRef` div, and confirm every link in that chain has `minHeight:0` where needed (a classic flexbox trap — a flex child without `min-height:0` refuses to shrink below its content size, which silently breaks `flex:1` stretching in a scrolling context). Fix wherever the chain breaks. Apply the same audit to `YearGrid`'s parent chain even though it was patched, and to `MonthGrid` — confirm all three views actually fill the card uniformly, not just Year.

---

## 2. Join calls from the calendar

Confirmed scope: event has a meeting link, calendar shows a **Join** action that opens it.

- Add a `meetingUrl` field to the event form shape (`EventModal`'s `useState` at Calendar.jsx:157-174), alongside `location` — a plain URL input, not auto-detected from `location` (don't try to regex-sniff Zoom/Meet links out of the location field; that's fragile and the plan's own location field is free text).
- UI row: same `rowStyle` pattern as Location — an icon (lucide `Video` or `Link` — check what's already imported before adding a new one) + URL input. Consider co-locating with the Location row (icon+input side by side, similar to how Location already has a conditional "directions" button) rather than a whole new row, to avoid re-growing the popup height problem item 4 already fixed once.
- When `meetingUrl` is set, surface a **Join** button:
  - In `EventModal`'s header or the location row itself (quick one-click).
  - On the rendered event block in Month/Week/Day grids too (`TimeGrid`'s timed-event render, Calendar.jsx ~1030-1060, and `MonthGrid`'s event pill) — at minimum a small icon badge; a full inline "Join" button on tiny month/week chips is probably too cramped, so scope that to a badge that opens on click, full button reserved for the popup.
- Opening: reuse the existing `openMaps`-style pattern (`import('@tauri-apps/api/core').then(({invoke}) => invoke('plugin:shell|open', {path: url}))`), not a raw `window.open` (this app already routes all external opens through the Tauri shell plugin for consistency — see `openMaps`/`openMapsEv` in EventModal and TimeGrid).
- `.ics` round-trip: add `URL:` line to `eventToIcs` (Calendar.jsx ~line 925ish) and parse `URL` back out in `parseIcs` — mirrors exactly how `attendees`/`timezone` were added in the prior session, same pattern to copy.
- Store default: `meetingUrl: event?.meetingUrl || ''`.

---

## 3. Popup covers the event it's editing

**Confirmed bug**, not cosmetic. `EventModal`'s positioning (Calendar.jsx:229-237) sets the panel's `left`/`top` directly from `anchor.x`/`anchor.y` — and every call site passes the *click point on the event itself* as that anchor (e.g. `TimeGrid`'s event-block `onClick`: `anchor:{x:e.clientX,y:e.clientY}`, Calendar.jsx ~1057). That means the popup's top-left corner renders exactly where the user clicked — i.e., on top of the event block, not beside it.

**Fix**: offset the popup away from the anchor point instead of placing a corner exactly on it. Concretely, in the `useLayoutEffect` at Calendar.jsx:226-238:
- Add a fixed offset (e.g. `OFFSET_X = 16`) so the popup opens to the right of the click point by default, flipping to the left if it would overflow the right edge (same flip logic `CtxSubmenu` in `ContextMenu.jsx` already uses for submenus — reuse that pattern, don't reinvent).
- For month/week/day event clicks specifically, an even better anchor is the *clicked element's own bounding rect* (already available via `e.currentTarget.getBoundingClientRect()`) rather than the raw pointer coordinates — position the popup just outside that rect (right edge preferred, left edge as fallback) so it never overlaps the block regardless of where inside it the user clicked. This needs updating every `anchor:{x:e.clientX,y:e.clientY}` call site to pass a rect-based anchor instead — there are several (MonthGrid pill click, TimeGrid all-day click, TimeGrid timed-event click, search jump-to-event, keyboard `N` shortcut, toolbar "+Event" button already does this correctly via `getBoundingClientRect()` — copy that one's pattern to the others).

---

## 4. Custom recurrence panel is too wide

**Confirmed bug.** Recurrence and Reminder were paired into a single half-width row each (Calendar.jsx:360-379, from the density pass). But the "Custom…" expansion panel (Calendar.jsx:380 onward) was left as a full-body-width sibling block, unscoped to the recurrence column that triggered it — so it visually "expands too far right" relative to the half-width control above it.

**Fix**: nest the custom-recurrence panel inside the recurrence half of the paired row (same `flex:1,minWidth:0` wrapper as the recurrence `<select>`), so it renders directly under just that column, not the full row width. Verify the day-picker button row inside it (`S M T W T F S`) still has room at half-width — may need to shrink those buttons further or wrap to reflow; check visually once nested.

---

## 5. Color picker doesn't span the full row width

Row structure (Calendar.jsx:417-428) looks structurally correct (`flex:1` wrapper, same `rowStyle` as every other row) — the likely cause is the selected swatch's `boxShadow` ring (`0 0 0 2px var(--surface),0 0 0 3.5px ${c}`, line 424) rendering *outside* the 18px circle's box without any reserved layout space, visually eating into the icon-to-swatches gap and making the row read as starting short of where input rows start. Two things to check at implementation time (don't guess further without eyes on the real render):
- Whether the icon (`Palette`, 14px) plus its `iconStyle` gap actually lines up with every other row's icon — if some other row's icon column is a different effective width, that alone would misalign the swatch row versus, say, the input rows above/below it.
- Whether the `boxShadow` ring on the first/selected swatch is being clipped or is pushing visual weight left because it has no padding buffer — consider adding a couple px of left padding on the swatch wrapper or reducing the ring's spread so it doesn't read as an alignment bug.

Fix once the actual cause is confirmed visually — this is the one item in this plan where the write-up flags a *hypothesis*, not a nailed-down root cause, unlike items 1-4.

---

## 6. Remove Copy button; add Cmd+C / Cmd+V and Option-drag duplicate

Current button (Calendar.jsx:473-483, `<Copy>` icon in EventModal's footer) calls `onDuplicate(form, anchor)` → `handleDuplicate` (Calendar.jsx:1515) which opens a fresh popover pre-filled from the current event minus `id`/`createdAt`/`source`. That handler is reusable — only the *trigger* changes.

- **Remove** the footer Copy button and its `onDuplicate` prop plumbing through the button itself (keep `handleDuplicate` — it's needed by the new triggers).
- **Cmd+C / Cmd+V**: extend `FullCalendar`'s existing keyboard-shortcut effect (Calendar.jsx ~1600-1620, the one handling arrow-keys/T/N/Escape) to also handle:
  - `Cmd+C` (or `Ctrl+C` on non-mac) while `editingEvent` is open and not `isNew` → store the current event in a `copiedEventRef` (a plain ref, not clipboard API — this is app-internal, not system clipboard, matching how e.g. `lastDeletedRef` already works for undo-delete).
  - `Cmd+V` while *not* typing and a `copiedEventRef` exists → open a new popover pre-filled from the copied event at the current `viewDate`'s date (or the day under the cursor if hovering the grid — simplest correct v1 is "paste onto whatever date is currently in view", refine later if wanted).
  - This needs care: the existing shortcut effect currently returns early whenever `editingEvent` is truthy (Calendar.jsx: `if (isTyping || editingEvent) return`) specifically to avoid double-handling Escape/typing — Cmd+C needs to be allowed *through* that guard while the modal is open (since you copy while looking at the event), but Cmd+V should probably work both with and without the modal open. Needs its own conditional branch, not just loosening the existing guard wholesale.
- **Option-drag duplicate**: extend `TimeGrid`'s existing `onEventDragStart`/move logic (Calendar.jsx ~890-940). When a move-drag starts with `e.altKey` (Option on mac) true:
  - Don't mutate the original event's time on drop — instead call the same `handleDuplicate`-style creation path with the *new* dragged-to time, leaving the original untouched.
  - Needs a visual tell during the drag (e.g. a "+" cursor or ghost-outline styling) so the user knows they're duplicating, not moving — check how Finder/Google Calendar signal this (typically a small "+" badge near the cursor) and match that convention loosely.
  - Same treatment for `MonthGrid`'s HTML5-DnD-based reschedule (Calendar.jsx `rescheduleEvent`) — `e.altKey` isn't available on `dragstart`/`drop` the same way, but *is* readable on `dragover`/`drop`'s native event — confirm during implementation which handler actually has reliable access to modifier-key state for HTML5 DnD (this is a known cross-browser inconsistency; may need `dataTransfer` tricks or tracking `keydown`/`keyup` for Alt state separately alongside the drag).

---

## 7. Cross-day drag in week view

**Explicitly deferred, not forgotten** — 5.6's own scoping note (Calendar.jsx:830-833) says: *"same-day only for v1... cross-day drag is a real fast-follow, not built here."* This request is exactly that fast-follow.

Current `onEventDragStart` (Calendar.jsx ~890) tracks `deltaSlots` (vertical, within one day column) via `pointermove`/`pointerup` on `document`, with the dragged event's `dateKey` fixed at drag-start. To support dragging across day columns:
- Track the pointer's current day-column (via `document.elementFromPoint` or comparing `clientX` against each column's `getBoundingClientRect()`, similar to how `MonthGrid`'s `onDragOver` currently detects which cell is being hovered) alongside the vertical slot delta.
- On drop, compute both new `date` and new `startTime`/`endTime` together — this touches the same "keep or discard stored-date bucketing" tradeoff that timezone conversion (5.7) already had to make a call on (see Calendar.jsx's `toHomeTzTime` comment block, ~line 1080-1090) — a same-session precedent exists for "display-only, don't restructure the underlying date-bucketing logic" if this needs to make a similar call. Actually mutating `date` on drop is more straightforward than that case though, since this is a real edit (not a display conversion), so just reassign `date` directly like `MonthGrid`'s `rescheduleEvent` already does.
- Cross-timezone events currently opt out of drag entirely (`draggable = ... && (!ev.timezone || ev.timezone===homeTz)`, Calendar.jsx ~915) — that boundary stays; don't try to solve cross-day + cross-timezone dragging in the same pass.

---

## Suggested build order

1. **Item 1** (fill-height audit) — do first; every other view fix builds on a correctly-sized grid, and it's a diagnosis-then-patch job, not new feature work.
2. **Item 3** (popup covering event) — real UX bug, cheap, high-value fix (anchor offset + rect-based anchoring at each call site).
3. **Item 4** (custom recurrence width) — small, mechanical (move a block inside a wrapper).
4. **Item 5** (color picker alignment) — needs live visual inspection first; do after 3/4 so the popup's layout has already stabilized (don't chase an alignment bug while the popup's own box model is still shifting from other fixes).
5. **Item 6** (remove Copy button, Cmd+C/V, Option-drag) — self-contained, reuses existing `handleDuplicate`.
6. **Item 2** (join calls) — new field + `.ics` round-trip, moderate size, no dependency on the others.
7. **Item 7** (cross-day week drag) — do last; the most interaction-code-heavy item, and per 5.6's original ordering logic (touching drag internals repeatedly is wasted work if done before the popup/positioning bugs above are settled).

Nothing here needs a new dependency or touches the data model beyond item 2's `meetingUrl` field (additive, same shape as `attendees`/`timezone` were).
