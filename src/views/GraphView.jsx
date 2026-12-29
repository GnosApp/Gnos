import { useState, useEffect, useRef, useContext, useCallback } from 'react'
import useAppStore from '@/store/useAppStore'
import { PaneContext } from '@/lib/PaneContext'
import { loadNotebookContent } from '@/lib/storage'
import { Toggle, Slider, Select } from '@/components/Controls'
import QuickAccess from '@/components/QuickAccess'
import SegmentedControl from '@/components/SegmentedControl'
import { hexLuminance, isThemeDark, DOT_BASE, DOT_RADIUS, DOT_ALPHA } from '@/lib/canvasSurface'
import { Box, Orbit, RotateCcw, Settings, Share2, Tag } from 'lucide-react'

// ── Constants ──────────────────────────────────────────────────────────────────
const LERP_RATE    = 0.035
const GOLDEN_ANGLE = 2.39996322972865   // radians ≈ 137.5°
const ORBIT_SPEED  = 0.00055            // base rad/frame at r=100
const HUB_ORBIT_R  = 40                 // hub nodes orbit this far from center
const BTN_H        = 28

// Sector anchor definitions for stray (unlinked) nodes
// Each type clusters in a region of "deep space" around the center
const SECTORS = {
  notebook:   { angle: -Math.PI / 2,           dist: 330 },  // top
  book:       { angle: Math.PI * 0.1667,        dist: 390 },  // upper-right
  audio:      { angle: Math.PI * 0.5833,        dist: 370 },  // lower-right
  sketchbook: { angle: Math.PI * 1.0,           dist: 390 },  // left
  flashcard:  { angle: -Math.PI * 0.8333,       dist: 360 },  // upper-left
}

// Visual styling per node type
const NODE_COLORS = {
  notebook:   '#7C6EFA',
  book:       '#4ADE80',
  audio:      '#F472B6',
  sketchbook: '#FB923C',
  flashcard:  '#FACC15',
}

// Light themes get a darkened palette — the raw hues (esp. yellow) wash out
// on light backgrounds.
function darkenHex(hex, f = 0.72) {
  const n = parseInt(hex.slice(1), 16)
  return `#${[(n >> 16) & 255, (n >> 8) & 255, n & 255]
    .map(c => Math.round(c * f).toString(16).padStart(2, '0')).join('')}`
}
const LIGHT_NODE_COLORS = Object.fromEntries(
  Object.entries(NODE_COLORS).map(([k, v]) => [k, darkenHex(v)])
)
// Module-level active palette: tick() refreshes it each frame from the live
// theme; React chrome reads it via activePalette().
let ACTIVE_COLORS = NODE_COLORS
function activePalette() { return isThemeDark() ? NODE_COLORS : LIGHT_NODE_COLORS }

// Any CSS hex colour → [r,g,b], or null.
function hexRgb(hex) {
  let h = (hex || '').trim().replace('#', '')
  if (/^[0-9a-f]{3}$/i.test(h)) h = [...h].map(c => c + c).join('')
  if (!/^[0-9a-f]{6}$/i.test(h)) return null
  const n = parseInt(h, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}
// `amount` of colour laid over the background, as one OPAQUE colour. Nodes and
// edges are drawn with this instead of globalAlpha so nothing shows through.
function tint(color, bg, amount) {
  const c = hexRgb(color), b = hexRgb(bg)
  if (!c || !b) return color
  const t = Math.max(0, Math.min(1, amount))
  return `rgb(${c.map((v, i) => Math.round(b[i] + (v - b[i]) * t)).join(',')})`
}

const ALL_TYPES = ['notebook','book','audio','sketchbook','flashcard']

const TYPE_LABELS = {
  notebook:   'Notebook',
  book:       'Book',
  audio:      'Audio',
  sketchbook: 'Sketchbook',
  flashcard:  'Flashcard',
}

const DEFAULT_SETTINGS = {
  orbitSpeed:          1.0,       // multiplier on ORBIT_SPEED
  lerpRate:            1.0,       // multiplier on LERP_RATE
  nodeSizeMul:         1.0,       // multiplier on base node radii
  orbitRadiusMul:      1.0,       // multiplier on each node's orbit radius
  hubOrbitR:           40,        // hub-to-hub orbit radius (px)
  clusterSpacing:      28,        // stray cluster spiral step (px)
  showLabels:         'linked',   // 'always' | 'linked' | 'hovered'
  showEdges:           true,
  showCollectionEdges: true,      // dashed bonds between items in same collection
  collectionEdgeOpacity: 1.0,
  showSectorLabels:    true,
  showLegend:          true,
  edgeOpacityMul:      1.0,       // multiplier on edge alpha
  glowEnabled:         true,
  focusZoom:           true,      // animate camera to focused node
}

function nodeRadius(node, mul = 1) {
  if (node.isHub) return 16 * mul
  if (node.linkCount > 0) return 9 * mul
  return 6 * mul
}

function headerBtn(active = false) {
  return {
    height: BTN_H, padding: '0 10px', fontSize: 11, fontWeight: 600, border: '1px solid',
    borderColor: active ? 'var(--accent)' : 'var(--border)',
    background: active ? 'color-mix(in srgb, var(--accent) 18%, transparent)' : 'none',
    color: active ? 'var(--accent)' : 'var(--textDim)',
    borderRadius: 7, cursor: 'pointer', fontFamily: 'inherit',
    display: 'flex', alignItems: 'center', gap: 5,
    transition: 'border-color 0.12s, background 0.12s, color 0.12s',
  }
}

// ── Main component ─────────────────────────────────────────────────────────────
export default function GraphView() {
  const paneTabId      = useContext(PaneContext)
  const navigate       = useAppStore(s => s.navigate)
  const notebooks      = useAppStore(s => s.notebooks)
  const library        = useAppStore(s => s.library)
  const sketchbooks    = useAppStore(s => s.sketchbooks)
  const flashcardDecks = useAppStore(s => s.flashcardDecks)

  const collections    = useAppStore(s => s.collections)

  const canvasRef   = useRef(null)
  const settingsBtnRef = useRef(null)
  const containerRef = useRef(null)

  // All mutable simulation state lives here — no React re-renders per frame
  const simRef = useRef({
    nodes:   [],
    edges:   [],
    clock:   0,
    camera:  { x: 0, y: 0, zoom: 1 },
    hovered: null,        // node id
    selected: null,       // node id — focused node
    focusAnim: null,      // { tx, ty, tz, startX, startY, startZ, t0, dur }
    pan:     null,
    dragNode: null,
    pointerDown: null,
  })

  // Settings: settingsRef is read every frame by the animation loop (no re-render overhead).
  // React state `settings` is the UI mirror — update both together via `applySettings`.
  const settingsRef = useRef({ ...DEFAULT_SETTINGS })
  const [settings, setSettings] = useState({ ...DEFAULT_SETTINGS })

  function applySettings(patch) {
    Object.assign(settingsRef.current, patch)
    setSettings(s => ({ ...s, ...patch }))
  }

  // Seeds from `pendingGraphTab` when set — a one-shot handoff GraphView3D.jsx
  // writes right before navigating here off its own Tags segment, so "Tags
  // opens the same panel from either view" lands on the Tags tab instead of
  // always resetting to 2D. Cleared immediately so it doesn't stick around
  // for the NEXT unrelated navigation into this view.
  const [graphTab,     setGraphTab]     = useState(() => {
    const pending = useAppStore.getState().pendingGraphTab
    if (pending) { useAppStore.setState({ pendingGraphTab: null }); return pending }
    return '2d'
  })
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [loading,      setLoading]      = useState(true)
  const [nodeCount,    setNodeCount]    = useState(0)
  const [edgeCount,    setEdgeCount]    = useState(0)
  const [focusedNode,  setFocusedNode]  = useState(null)  // node object for the info panel

  // ── Filter state ───────────────────────────────────────────────────────────────
  const [filterTypes,      setFilterTypes]      = useState(() => new Set(ALL_TYPES))
  const [filterCollection, setFilterCollection] = useState(null)
  const [filterTags,       setFilterTags]       = useState(() => new Set())
  const [filterSearch,     setFilterSearch]     = useState('')
  const [filterLinked,     setFilterLinked]     = useState('all')
  const [allTags,          setAllTags]          = useState([])
  const [tagFrequencies,   setTagFrequencies]   = useState({})

  const rafRef       = useRef(null)
  const graphTabRef  = useRef(graphTab)  // readable inside RAF without closure staleness
  const spawnRef     = useRef(null)   // timeout handle for node-by-node spawn
  const allNodesRef  = useRef([])     // full unfiltered node list

  // Keep graphTabRef in sync so RAF tick can read it without stale closure
  useEffect(() => { graphTabRef.current = graphTab }, [graphTab])

  // Drip nodes in one-at-a-time, oldest → newest
  const startSpawn = useCallback((nodes) => {
    clearTimeout(spawnRef.current)
    const sim = simRef.current
    sim.nodes = []
    sim.selected = null
    setFocusedNode(null)

    // Sort oldest → newest so history "builds up" visually
    const sorted = [...nodes].sort((a, b) =>
      new Date(a.updatedAt || 0) - new Date(b.updatedAt || 0)
    )
    // NOTE: allNodesRef.current is set by buildGraph (full unfiltered list), not here

    // Scale interval so the full animation is ~2.5s regardless of library size
    const interval = Math.max(20, Math.min(120, 2500 / Math.max(sorted.length, 1)))

    let i = 0
    function next() {
      if (i >= sorted.length) return
      const node = sorted[i++]
      node.spawnProgress = 0
      sim.nodes.push(node)
      spawnRef.current = setTimeout(next, interval)
    }
    next()
  }, [])

  function toggleType(type) {
    setFilterTypes(prev => {
      const next = new Set(prev)
      if (next.has(type)) { if (next.size > 1) next.delete(type) }
      else next.add(type)
      return next
    })
  }

  function toggleTag(tag) {
    setFilterTags(prev => {
      const next = new Set(prev)
      if (next.has(tag)) next.delete(tag)
      else next.add(tag)
      return next
    })
  }


  // ── Graph builder ──────────────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false

    async function buildGraph() {
      setLoading(true)
      const nodesMap = new Map()

      // Helper: add a node
      function addNode(id, title, type, updatedAt) {
        nodesMap.set(id, {
          id, title, type,
          x: (Math.random() - 0.5) * 300,
          y: (Math.random() - 0.5) * 300,
          tx: 0, ty: 0,
          angle: Math.random() * Math.PI * 2,
          radius: 42 + Math.random() * 32,
          parents: [], children: [],
          linkCount: 0,
          isHub: false,
          sectorIdx: 0, sectorType: type,
          updatedAt: updatedAt || 0,
          dragged: false, dragX: 0, dragY: 0,
        })
      }

      for (const nb of notebooks)      addNode(nb.id, nb.title, 'notebook',   nb.updatedAt)
      for (const b  of library)        addNode(b.id,  b.title,  b.type === 'audio' ? 'audio' : 'book', b.updatedAt)
      for (const sb of sketchbooks)    addNode(sb.id, sb.title, 'sketchbook', sb.updatedAt)
      for (const fd of flashcardDecks) addNode(fd.id, fd.title, 'flashcard',  fd.updatedAt)

      // Pull any tags already stored in notebook metadata
      for (const nb of notebooks) {
        const node = nodesMap.get(nb.id)
        if (node && nb.tags?.length) {
          node.tags = nb.tags.map(t => t.toLowerCase())
        }
      }

      // Scan notebook contents for [[wikilinks]] and ::tags
      const edges = []
      const wikiRE = /\[\[([^\]|#]+?)(?:[|#][^\]]+)?\]\](?:\([^)]*\))?/g
      const tagRE  = /::([a-zA-Z0-9_-]+)/g

      for (const nb of notebooks) {
        if (cancelled) return
        try {
          const content = await loadNotebookContent(nb.id)
          if (!content) continue
          const fromNode = nodesMap.get(nb.id)
          let m

          // Wikilinks → edges
          wikiRE.lastIndex = 0
          while ((m = wikiRE.exec(content)) !== null) {
            const linkTitle = m[1].trim().toLowerCase()
            for (const [targetId, targetNode] of nodesMap) {
              if (targetId !== nb.id && (targetNode.title || '').trim().toLowerCase() === linkTitle) {
                if (!edges.some(e => e.fromId === nb.id && e.toId === targetId)) {
                  edges.push({ fromId: nb.id, toId: targetId })
                  if (fromNode && !fromNode.children.includes(targetId)) fromNode.children.push(targetId)
                  if (targetNode && !targetNode.parents.includes(nb.id))  targetNode.parents.push(nb.id)
                }
                break
              }
            }
          }

          // Inline ::tags
          if (fromNode) {
            tagRE.lastIndex = 0
            while ((m = tagRE.exec(content)) !== null) {
              const tag = m[1].toLowerCase()
              if (!fromNode.tags) fromNode.tags = []
              if (!fromNode.tags.includes(tag)) fromNode.tags.push(tag)
            }
          }
        } catch { /* content unavailable */ }
      }

      // Weak bonds: items sharing a collection get dashed edges
      for (const col of collections) {
        const members = col.items.filter(id => nodesMap.has(id))
        if (members.length < 2) continue
        // ≤8 items → all pairs; >8 → ring to avoid O(N²) clutter
        const pairs = members.length <= 8
          ? members.flatMap((a, i) => members.slice(i + 1).map(b => [a, b]))
          : members.map((id, i) => [id, members[(i + 1) % members.length]])
        for (const [fromId, toId] of pairs) {
          if (!edges.some(e =>
            (e.fromId === fromId && e.toId === toId) ||
            (e.fromId === toId   && e.toId === fromId)
          )) {
            edges.push({ fromId, toId, isWeak: true, color: col.color || null })
          }
        }
      }

      if (cancelled) return

      // Compute link counts and hub status
      for (const node of nodesMap.values()) {
        node.linkCount = node.parents.length + node.children.length
        // MOC = no parents, 2+ children (it's a hub of a cluster)
        node.isHub = node.parents.length === 0 && node.children.length >= 2
      }

      // Single isolated notebooks with many cross-links can also be hubs
      // (treat any node with linkCount >= 4 as hub even if it has parents)
      for (const node of nodesMap.values()) {
        if (node.linkCount >= 4) node.isHub = true
      }

      // Assign sector indices for stray (unlinked) nodes, sorted by updatedAt desc
      // Most recent files sit at the center of their nebula
      const strayByType = {}
      for (const node of nodesMap.values()) {
        if (node.linkCount === 0) {
          if (!strayByType[node.type]) strayByType[node.type] = []
          strayByType[node.type].push(node)
        }
      }
      for (const nodes of Object.values(strayByType)) {
        nodes.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))
        nodes.forEach((n, i) => { n.sectorIdx = i })
      }

      // Seed hub positions evenly around center so they start spread out
      const hubs = [...nodesMap.values()].filter(n => n.isHub)
      hubs.forEach((n, i) => {
        const a = (i / Math.max(hubs.length, 1)) * Math.PI * 2
        n.x = Math.cos(a) * (hubs.length > 1 ? HUB_ORBIT_R : 0)
        n.y = Math.sin(a) * (hubs.length > 1 ? HUB_ORBIT_R : 0)
        n.tx = n.x; n.ty = n.y
      })

      const sim = simRef.current
      sim.edges = edges
      sim.clock = 0

      // Store full unfiltered list — getFilteredNodes reads from here
      allNodesRef.current = [...nodesMap.values()]

      // Gather all unique tags and their frequencies across all nodes
      const tagSet = new Set()
      const tagFreqMap = {}
      for (const node of nodesMap.values()) {
        node.tags?.forEach(t => {
          tagSet.add(t)
          tagFreqMap[t] = (tagFreqMap[t] || 0) + 1
        })
      }
      setAllTags([...tagSet].sort())
      setTagFrequencies(tagFreqMap)

      setNodeCount(nodesMap.size)
      setEdgeCount(edges.length)
      setLoading(false)

      // Always spawn the full set here; filter effect handles reactive filtering
      startSpawn([...nodesMap.values()])
    }

    buildGraph()
    return () => { cancelled = true; clearTimeout(spawnRef.current) }
  }, [notebooks, library, sketchbooks, flashcardDecks, collections])

  // Re-apply filters whenever any filter changes
  useEffect(() => {
    if (allNodesRef.current.length === 0) return
    const filtered = allNodesRef.current.filter(n => {
      if (!filterTypes.has(n.type)) return false
      if (filterCollection) {
        const col = collections.find(c => c.id === filterCollection)
        if (col && !col.items.includes(n.id)) return false
      }
      if (filterTags.size > 0 && !n.tags?.some(t => filterTags.has(t))) return false
      if (filterSearch.trim()) {
        if (!(n.title || '').toLowerCase().includes(filterSearch.trim().toLowerCase())) return false
      }
      if (filterLinked === 'linked'   && n.linkCount === 0) return false
      if (filterLinked === 'unlinked' && n.linkCount >  0) return false
      return true
    })
    startSpawn(filtered)
  }, [filterTypes, filterCollection, filterTags, filterSearch, filterLinked])

  // ── Animation / render loop ────────────────────────────────────────────────────
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    function resizeCanvas() {
      const container = canvas.parentElement
      if (!container) return
      const dpr = window.devicePixelRatio || 1
      const w = container.offsetWidth
      const h = container.offsetHeight
      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width  = w * dpr
        canvas.height = h * dpr
        canvas.style.width  = w + 'px'
        canvas.style.height = h + 'px'
      }
    }

    resizeCanvas()
    const ro = new ResizeObserver(resizeCanvas)
    ro.observe(canvas.parentElement)

    // Sleep instead of spinning: when the canvas is hidden (inactive tab —
    // TabPane keeps views mounted with display:none), the window is
    // backgrounded, or the Tags tab is showing, drop from 60fps rAF to a 300ms
    // poll. A hidden graph used to burn CPU/GPU forever.
    let sleepTimer = null
    function tick() { try {
      if (document.hidden || canvas.offsetWidth === 0 || graphTabRef.current === 'tags') {
        sleepTimer = setTimeout(() => { rafRef.current = requestAnimationFrame(tick) }, 300)
        return
      }
      const sim  = simRef.current
      const cfg  = settingsRef.current
      const ctx  = canvas.getContext('2d')
      const dpr  = window.devicePixelRatio || 1
      const W    = canvas.offsetWidth
      const H    = canvas.offsetHeight

      // ── Focus animation (smooth zoom-to-node) ──────────────────────────────
      if (sim.focusAnim) {
        const fa  = sim.focusAnim
        const raw = Math.min((performance.now() - fa.t0) / fa.dur, 1)
        const t   = raw < 0.5 ? 2 * raw * raw : -1 + (4 - 2 * raw) * raw  // ease-in-out
        sim.camera.x    = fa.startX + (fa.tx - fa.startX) * t
        sim.camera.y    = fa.startY + (fa.ty - fa.startY) * t
        sim.camera.zoom = fa.startZ + (fa.tz - fa.startZ) * t
        if (raw >= 1) sim.focusAnim = null
      }

      const cx   = W / 2 + sim.camera.x
      const cy   = H / 2 + sim.camera.y
      const z    = sim.camera.zoom

      // Read theme colors once per frame (cheap — just a map lookup in the browser)
      const style     = getComputedStyle(document.documentElement)
      const textColor = style.getPropertyValue('--text').trim()    || '#1a1a1a'
      const bgColor   = style.getPropertyValue('--bg').trim()      || '#f5f0e8'
      const accentCol = style.getPropertyValue('--accent').trim()  || '#388bfd'
      ACTIVE_COLORS   = (hexLuminance(bgColor) ?? 0) <= 128 ? NODE_COLORS : LIGHT_NODE_COLORS

      sim.clock += 1

      const nodesMap   = new Map(sim.nodes.map(n => [n.id, n]))
      const hubR       = cfg.hubOrbitR
      const orbitMul   = cfg.orbitSpeed
      const lerpRate   = LERP_RATE * cfg.lerpRate
      const clusterSpc = cfg.clusterSpacing

      // ── Update targets ─────────────────────────────────────────────────────
      const hubs = sim.nodes.filter(n => n.isHub)

      for (const node of sim.nodes) {
        if (node.dragged) {
          node.x = node.dragX;  node.y = node.dragY
          node.tx = node.dragX; node.ty = node.dragY
          continue
        }
        // Pinned nodes stay where the user dropped them
        if (node.pinned) continue

        if (node.isHub) {
          if (hubs.length === 1) {
            node.tx = 0; node.ty = 0
          } else {
            // node.hubOrbitR overrides the global setting when user has repositioned this hub
            const r      = node.hubOrbitR ?? hubR
            const hubIdx = hubs.indexOf(node)
            const baseA  = (hubIdx / hubs.length) * Math.PI * 2
            const speed  = ORBIT_SPEED * orbitMul * (100 / Math.max(r, 1))
            node.angle   = baseA + sim.clock * speed + (node.hubAngleOffset ?? 0)
            node.tx = Math.cos(node.angle) * r
            node.ty = Math.sin(node.angle) * r
          }
        } else if (node.linkCount === 0) {
          const sector  = SECTORS[node.sectorType] || SECTORS.notebook
          const anchorX = Math.cos(sector.angle) * sector.dist
          const anchorY = Math.sin(sector.angle) * sector.dist
          const si      = node.sectorIdx
          const r       = clusterSpc * Math.sqrt(si + 0.5)
          const gAngle  = si * GOLDEN_ANGLE
          node.tx = anchorX + r * Math.cos(gAngle)
          node.ty = anchorY + r * Math.sin(gAngle)
        } else {
          let px = 0, py = 0, pCount = 0
          for (const parentId of node.parents) {
            const p = nodesMap.get(parentId)
            if (p) { px += p.x; py += p.y; pCount++ }
          }
          if (pCount === 0) { px = 0; py = 0; pCount = 1 }
          else { px /= pCount; py /= pCount }

          const r     = node.radius * cfg.orbitRadiusMul
          const speed = ORBIT_SPEED * orbitMul * (100 / Math.max(r, 30))
          node.angle += speed
          node.tx = px + Math.cos(node.angle) * r
          node.ty = py + Math.sin(node.angle) * r
        }

        node.x += (node.tx - node.x) * lerpRate
        node.y += (node.ty - node.y) * lerpRate
        if ((node.spawnProgress ?? 1) < 1)
          node.spawnProgress = Math.min((node.spawnProgress ?? 0) + 0.055, 1)
      }

      // Keep linked nodes apart, with room for a label underneath. Strays are
      // already spaced by their spiral.
      const linked = sim.nodes.filter(n => n.linkCount > 0 || n.isHub)
      for (let i = 0; i < linked.length; i++) {
        for (let j = i + 1; j < linked.length; j++) {
          const a = linked[i], b = linked[j]
          let dx = b.x - a.x, dy = b.y - a.y
          const gap = nodeRadius(a, cfg.nodeSizeMul) + nodeRadius(b, cfg.nodeSizeMul) + 58
          if (Math.abs(dx) > gap || Math.abs(dy) > gap) continue
          let d = Math.hypot(dx, dy)
          if (d >= gap) continue
          if (d < 0.01) { dx = Math.cos(i + j); dy = Math.sin(i + j); d = 1 }
          const push = (gap - d) * 0.12
          const ux = (dx / d) * push, uy = (dy / d) * push
          if (sim.dragNode?.id !== a.id) { a.x -= ux; a.y -= uy }
          if (sim.dragNode?.id !== b.id) { b.x += ux; b.y += uy }
        }
      }

      // ── Render ─────────────────────────────────────────────────────────────
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, W, H)

      ctx.save()
      ctx.translate(cx, cy)
      ctx.scale(z, z)

      // Build focus context: which nodes are "lit" when something is selected
      const sel     = sim.selected
      const selNode = sel ? nodesMap.get(sel) : null
      const litIds  = sel ? new Set([sel]) : null
      if (selNode) {
        selNode.parents.forEach(id => litIds.add(id))
        selNode.children.forEach(id => litIds.add(id))
      }
      // Hover context (no selection): softly dim non-neighbors of the hovered node
      const hovNode = !sel && sim.hovered ? nodesMap.get(sim.hovered) : null
      const hovIds  = hovNode ? new Set([hovNode.id, ...hovNode.parents, ...hovNode.children]) : null
      // Labels fade in with zoom so the zoomed-out view stays clean
      const labelFade = Math.max(0, Math.min(1, (z - 0.45) / 0.3))

      // Pass 1: weak collection bonds (dashed, low alpha — drawn below strong edges)
      if (cfg.showEdges && cfg.showCollectionEdges) {
        ctx.setLineDash([3 / z, 4 / z])
        for (const edge of sim.edges) {
          if (!edge.isWeak) continue
          const from = nodesMap.get(edge.fromId)
          const to   = nodesMap.get(edge.toId)
          if (!from || !to) continue
          const edgeSp = Math.min(from.spawnProgress ?? 1, to.spawnProgress ?? 1)
          if (edgeSp <= 0) continue
          const isConnected = sel && (edge.fromId === sel || edge.toId === sel)
          const isDimmed    = sel && !isConnected
          let alpha = 0.10 * cfg.collectionEdgeOpacity * edgeSp
          if (isConnected) alpha = 0.32 * edgeSp
          if (isDimmed)    alpha *= 0.04
          ctx.beginPath()
          ctx.moveTo(from.x, from.y)
          ctx.lineTo(to.x, to.y)
          ctx.strokeStyle = tint(edge.color || textColor, bgColor, alpha * 1.6)
          ctx.lineWidth = 1 / z
          ctx.stroke()
        }
        ctx.setLineDash([])
      }

      // Pass 2: strong wikilink edges
      if (cfg.showEdges) {
        for (const edge of sim.edges) {
          if (edge.isWeak) continue
          const from = nodesMap.get(edge.fromId)
          const to   = nodesMap.get(edge.toId)
          if (!from || !to) continue
          const edgeSp = Math.min(from.spawnProgress ?? 1, to.spawnProgress ?? 1)
          if (edgeSp <= 0) continue

          const isConnected = sel && (edge.fromId === sel || edge.toId === sel)
          const isDimmed    = sel && !isConnected

          const dx    = to.x - from.x
          const dy    = to.y - from.y
          const dist  = Math.hypot(dx, dy) || 1
          const naturalDist  = Math.hypot(to.tx - from.tx, to.ty - from.ty) || dist
          const stretchRatio = dist / naturalDist

          const mx   = (from.x + to.x) / 2
          const my   = (from.y + to.y) / 2
          const perp = { x: -(dy / dist), y: dx / dist }
          const bow  = dist * 0.12 * Math.min(Math.max(stretchRatio - 1, 0), 1)
          const cpx  = mx + perp.x * bow
          const cpy  = my + perp.y * bow

          let alpha = (0.55 + (stretchRatio - 1) * 0.35) * cfg.edgeOpacityMul * edgeSp
          if (isConnected) alpha = Math.max(alpha, 0.75 * edgeSp)
          if (isDimmed)    alpha *= 0.06
          // Hover: boost edges touching the hovered node, soften the rest
          if (hovIds) {
            const touchesHover = edge.fromId === sim.hovered || edge.toId === sim.hovered
            if (touchesHover) alpha = Math.max(alpha, 0.7 * edgeSp)
            else alpha *= 0.3
          }
          alpha = Math.min(alpha, 0.92)

          ctx.beginPath()
          ctx.moveTo(from.x, from.y)
          ctx.quadraticCurveTo(cpx, cpy, to.x, to.y)
          ctx.strokeStyle = isConnected
            ? tint(accentCol, bgColor, Math.min(alpha, 0.9))
            : tint(textColor, bgColor, alpha * 0.42)
          ctx.lineWidth = (isConnected ? 2.25 : 1.5) / z
          ctx.lineCap   = 'round'
          ctx.stroke()
        }
      }

      // Nodes — hubs last so they render on top
      const sorted = [...sim.nodes].sort((a, b) => (a.isHub ? 1 : 0) - (b.isHub ? 1 : 0))
      const nMul   = cfg.nodeSizeMul
      const labels = []

      for (const node of sorted) {
        const color      = ACTIVE_COLORS[node.type] || '#888'
        const sp         = node.spawnProgress ?? 1
        const r          = nodeRadius(node, nMul) * sp
        const hovered    = sim.hovered === node.id
        const isSelected = node.id === sel
        const isLit      = !sel || litIds.has(node.id)
        const hoverDim   = hovIds && !hovIds.has(node.id) ? 0.35 : 1
        const dimAlpha   = (isLit ? 1 : 0.1) * hoverDim * sp

        // Solid disc with a background-coloured gap, so edges stop cleanly at
        // the node instead of running into (or through) it.
        const gapW = 3 / z
        ctx.beginPath()
        ctx.arc(node.x, node.y, r + gapW, 0, Math.PI * 2)
        ctx.fillStyle = bgColor
        ctx.fill()
        ctx.beginPath()
        ctx.arc(node.x, node.y, r, 0, Math.PI * 2)
        ctx.fillStyle = tint(color, bgColor, dimAlpha)
        ctx.fill()

        // One crisp ring marks a hub, a hovered node or the selection
        if (hovered || isSelected || (node.isHub && cfg.glowEnabled)) {
          ctx.beginPath()
          ctx.arc(node.x, node.y, r + gapW + 1 / z, 0, Math.PI * 2)
          ctx.strokeStyle = tint(color, bgColor, (hovered || isSelected ? 1 : 0.4) * dimAlpha)
          ctx.lineWidth   = 2 / z
          ctx.stroke()
        }

        // Labels — always show for selected/connected nodes, otherwise respect setting
        const sl = cfg.showLabels
        const showLabel = isSelected || isLit && (
          hovered
          || (sl === 'always')
          || (sl === 'linked' && (node.isHub || (node.linkCount > 0 && z >= 0.65)))
        )
        // Ambient labels (not selected/hovered/hub) fade in with zoom
        const ambient    = !isSelected && !hovered && !node.isHub
        const labelAlpha = ambient ? labelFade : 1
        if (showLabel && isLit && labelAlpha > 0.02) {
          labels.push({
            node, color, isSelected, top: node.y + r + 7 / z, alpha: dimAlpha * labelAlpha,
            rank: isSelected ? 3 : hovered ? 2 : node.isHub ? 1 : 0,
          })
        } else node.labelVis = 0
      }

      // Labels: plain type with a background-coloured outline, like a map. Most
      // important first; a label that would land on another label or on a node
      // fades out until there is room for it.
      labels.sort((a, b) => b.rank - a.rank || b.node.linkCount - a.node.linkCount || (a.node.id < b.node.id ? -1 : 1))
      const taken = []
      ctx.textAlign    = 'center'
      ctx.textBaseline = 'top'
      ctx.lineJoin     = 'round'
      for (const { node, color, isSelected, top, alpha, rank } of labels) {
        const fSize = (rank ? 12.5 : 11) / z
        ctx.font    = `${rank ? 650 : 500} ${fSize}px 'Stack Sans Text', system-ui, -apple-system, sans-serif`
        const max   = node.isHub ? 26 : 22
        const raw   = node.title || ''
        const label = raw.length > max ? raw.slice(0, max - 1).trimEnd() + '…' : raw
        const hw    = ctx.measureText(label).width / 2 + 3 / z
        const box   = [node.x - hw, top - 2 / z, node.x + hw, top + fSize + 3 / z]
        const hits  = rank < 2 && (
          taken.some(b => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])
          || sorted.some(n => n !== node && Math.hypot(
            n.x - Math.max(box[0], Math.min(n.x, box[2])),
            n.y - Math.max(box[1], Math.min(n.y, box[3]))) < nodeRadius(n, nMul))
        )
        if (!hits) taken.push(box)
        node.labelVis = (node.labelVis ?? 0) + ((hits ? 0 : 1) - (node.labelVis ?? 0)) * 0.14
        if (node.labelVis < 0.02) continue
        ctx.globalAlpha = Math.min(1, alpha * node.labelVis)
        ctx.strokeStyle = bgColor
        ctx.lineWidth   = 4 / z
        ctx.strokeText(label, node.x, top)
        ctx.fillStyle   = isSelected ? color : textColor
        ctx.fillText(label, node.x, top)
      }
      ctx.globalAlpha  = 1
      ctx.textBaseline = 'alphabetic'

      // Sector anchor labels
      if (cfg.showSectorLabels && z < 0.9) {
        ctx.font      = `600 ${11 / z}px 'Stack Sans Text', system-ui, sans-serif`
        ctx.textAlign = 'center'
        for (const [type, sector] of Object.entries(SECTORS)) {
          const ax = Math.cos(sector.angle) * sector.dist
          const ay = Math.sin(sector.angle) * sector.dist
          const hasStrays = sim.nodes.some(n => n.sectorType === type && n.linkCount === 0)
          if (!hasStrays) continue
          ctx.fillStyle = `${ACTIVE_COLORS[type]}55`
          ctx.fillText(TYPE_LABELS[type] + 's', ax, ay - 28 / z)
        }
      }

      ctx.restore()

      rafRef.current = requestAnimationFrame(tick)
    } catch (err) {
      console.error('[Nebuli] render tick error:', err)
      rafRef.current = requestAnimationFrame(tick)
    } }

    rafRef.current = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(rafRef.current)
      clearTimeout(sleepTimer)
      ro.disconnect()
    }
  }, [])   // canvas is stable — no deps needed

  // ── Pointer interaction ────────────────────────────────────────────────────────
  const hitTest = useCallback((canvasX, canvasY) => {
    const sim = simRef.current
    const W   = canvasRef.current?.offsetWidth  || 0
    const H   = canvasRef.current?.offsetHeight || 0
    const cx  = W / 2 + sim.camera.x
    const cy  = H / 2 + sim.camera.y
    const z   = sim.camera.zoom
    // Convert canvas coords → world coords
    const wx  = (canvasX - cx) / z
    const wy  = (canvasY - cy) / z
    for (let i = sim.nodes.length - 1; i >= 0; i--) {
      const n = sim.nodes[i]
      const r = nodeRadius(n) + 4   // a little extra hit area
      if (Math.hypot(wx - n.x, wy - n.y) <= r / Math.min(z, 1)) return n
    }
    return null
  }, [])

  const toWorldCoords = useCallback((canvasX, canvasY) => {
    const sim = simRef.current
    const W   = canvasRef.current?.offsetWidth  || 0
    const H   = canvasRef.current?.offsetHeight || 0
    const cx  = W / 2 + sim.camera.x
    const cy  = H / 2 + sim.camera.y
    const z   = sim.camera.zoom
    return { x: (canvasX - cx) / z, y: (canvasY - cy) / z }
  }, [])

  function onPointerDown(e) {
    if (e.button !== 0 && e.button !== 1) return
    e.preventDefault()
    const canvas = canvasRef.current
    const rect   = canvas.getBoundingClientRect()
    const cx     = e.clientX - rect.left
    const cy     = e.clientY - rect.top
    const sim    = simRef.current

    sim.pointerDown = { x: cx, y: cy, time: Date.now(), button: e.button }

    // Middle mouse or alt+left = pan mode
    if (e.button === 1 || e.altKey) {
      sim.pan = { startX: cx, startY: cy, camX0: sim.camera.x, camY0: sim.camera.y }
      canvas.style.cursor = 'grabbing'
      return
    }

    // Check if a node was hit
    const node = hitTest(cx, cy)
    if (node) {
      const wc = toWorldCoords(cx, cy)
      node.dragged    = true
      node.dragX      = node.x
      node.dragY      = node.y
      node.unpinnedX  = node.x   // snapshot for drag-distance check on release
      node.unpinnedY  = node.y
      sim.dragNode = { id: node.id, ox: wc.x - node.x, oy: wc.y - node.y }
      canvas.style.cursor = 'grabbing'
    } else {
      // Background pan
      sim.pan = { startX: cx, startY: cy, camX0: sim.camera.x, camY0: sim.camera.y }
      canvas.style.cursor = 'grabbing'
    }
  }

  function onPointerMove(e) {
    const canvas = canvasRef.current
    const rect   = canvas.getBoundingClientRect()
    const cx     = e.clientX - rect.left
    const cy     = e.clientY - rect.top
    const sim    = simRef.current

    if (sim.pan) {
      sim.camera.x = sim.pan.camX0 + (cx - sim.pan.startX)
      sim.camera.y = sim.pan.camY0 + (cy - sim.pan.startY)
      return
    }

    if (sim.dragNode) {
      const wc = toWorldCoords(cx, cy)
      const node = sim.nodes.find(n => n.id === sim.dragNode.id)
      if (node) {
        node.dragX = wc.x - sim.dragNode.ox
        node.dragY = wc.y - sim.dragNode.oy
        node.x     = node.dragX
        node.y     = node.dragY
      }
      return
    }

    // Hover detection
    const hit = hitTest(cx, cy)
    sim.hovered = hit?.id ?? null
    canvas.style.cursor = hit ? 'pointer' : 'default'
  }

  function onPointerUp(e) {
    const canvas = canvasRef.current
    const rect   = canvas.getBoundingClientRect()
    const cx     = e.clientX - rect.left
    const cy     = e.clientY - rect.top
    const sim    = simRef.current
    const pd     = sim.pointerDown

    // Release drag — re-anchor orbital parameters to the dropped position
    if (sim.dragNode) {
      const node = sim.nodes.find(n => n.id === sim.dragNode.id)
      if (node) {
        const moved = Math.hypot(node.x - (node.unpinnedX ?? node.x), node.y - (node.unpinnedY ?? node.y))
        node.dragged = false

        if (moved > 4) {
          const nodesMap = new Map(sim.nodes.map(n => [n.id, n]))

          if (node.isHub) {
            // Store per-node orbit radius from the drop distance
            node.hubOrbitR = Math.max(10, Math.hypot(node.x, node.y))
            // Re-anchor angle offset so the hub continues from here
            const hubs    = sim.nodes.filter(n => n.isHub)
            const hubIdx  = hubs.indexOf(node)
            const baseA   = (hubIdx / Math.max(hubs.length, 1)) * Math.PI * 2
            const speed   = ORBIT_SPEED * settingsRef.current.orbitSpeed * (100 / Math.max(node.hubOrbitR, 1))
            node.hubAngleOffset = Math.atan2(node.y, node.x) - (baseA + sim.clock * speed)

          } else if (node.linkCount > 0) {
            // Recompute angle + radius relative to weighted parent midpoint
            let px = 0, py = 0, pCount = 0
            for (const parentId of node.parents) {
              const p = nodesMap.get(parentId)
              if (p) { px += p.x; py += p.y; pCount++ }
            }
            if (pCount === 0) { px = 0; py = 0 }
            else { px /= pCount; py /= pCount }

            const dx = node.x - px
            const dy = node.y - py
            node.angle  = Math.atan2(dy, dx)
            node.radius = Math.max(20, Math.hypot(dx, dy))   // no upper cap

          } else {
            // Stray node — pin it (formula-driven target, can't infer intent)
            node.pinned = true
            node.tx = node.x
            node.ty = node.y
          }
        }
      }
      sim.dragNode = null
    }

    sim.pan = null
    canvas.style.cursor = sim.hovered ? 'pointer' : 'default'

    // Click detection: small movement + fast release = click
    if (pd && Math.hypot(cx - pd.x, cy - pd.y) < 6 && Date.now() - pd.time < 400) {
      const node = hitTest(cx, cy)
      if (node) {
        if (node.id === sim.selected) {
          // Second click on same node → open it
          openNode(node)
        } else {
          focusNode(node)
        }
      } else {
        // Click on background → deselect
        sim.selected = null
        setFocusedNode(null)
      }
    }

    sim.pointerDown = null
  }

  function onWheel(e) {
    e.preventDefault()
    const canvas = canvasRef.current
    const rect   = canvas.getBoundingClientRect()
    const sim    = simRef.current

    const factor = e.deltaY < 0 ? 1.1 : 0.909
    const newZ   = Math.min(Math.max(sim.camera.zoom * factor, 0.18), 5)

    // Zoom toward cursor position
    const mx    = e.clientX - rect.left
    const my    = e.clientY - rect.top
    const W     = canvas.offsetWidth
    const H     = canvas.offsetHeight
    const scale = newZ / sim.camera.zoom

    // Zoom toward cursor: keep the world point under the mouse stationary
    sim.camera.x = mx - (mx - (W / 2 + sim.camera.x)) * scale - W / 2
    sim.camera.y = my - (my - (H / 2 + sim.camera.y)) * scale - H / 2
    sim.camera.zoom = newZ
  }

  function openNode(node) {
    const s = useAppStore.getState()
    if (node.type === 'notebook') {
      const nb = s.notebooks.find(n => n.id === node.id)
      if (!nb) return
      if (paneTabId) {
        s.updateTab?.(paneTabId, { view: 'notebook', activeNotebook: nb })
        s.setView('notebook')
      } else {
        s.navigate({ view: 'notebook', activeNotebook: nb })
      }
    } else if (node.type === 'book' || node.type === 'audio') {
      const b = s.library.find(x => x.id === node.id)
      if (!b) return
      if (b.type === 'audio') {
        if (paneTabId) { s.updateTab?.(paneTabId, { view: 'audioplayer', activeAudioBook: b }); s.setView('audioplayer') }
        else s.navigate({ view: 'audioplayer', activeAudioBook: b })
      } else {
        if (paneTabId) { s.updateTab?.(paneTabId, { view: 'reader', activeBook: b }); s.setView('reader') }
        else s.navigate({ view: 'reader', activeBook: b })
      }
    } else if (node.type === 'sketchbook') {
      const sb = s.sketchbooks.find(x => x.id === node.id)
      if (!sb) return
      if (paneTabId) { s.updateTab?.(paneTabId, { view: 'sketchbook', activeSketchbook: sb }); s.setView('sketchbook') }
      else s.navigate({ view: 'sketchbook', activeSketchbook: sb })
    } else if (node.type === 'flashcard') {
      const fd = s.flashcardDecks.find(x => x.id === node.id)
      if (!fd) return
      if (paneTabId) { s.updateTab?.(paneTabId, { view: 'flashcards', activeFlashcardDeck: fd }); s.setView('flashcards') }
      else s.navigate({ view: 'flashcards', activeFlashcardDeck: fd })
    }
  }

  // ── Focus a node: animate camera to it and highlight connections ─────────────
  function focusNode(node) {
    const sim    = simRef.current
    const canvas = canvasRef.current
    if (!canvas) return

    sim.selected = node.id
    setFocusedNode(node)

    if (!settingsRef.current.focusZoom) return  // zoom disabled — just highlight

    // Zoom level that fits the node + its neighbours comfortably
    const connectedCount = node.parents.length + node.children.length
    const targetZoom     = connectedCount > 6 ? 1.2 : connectedCount > 2 ? 1.6 : 2.2

    // camera.x = -node.x * zoom  →  centers the node at canvas midpoint
    sim.focusAnim = {
      tx:     -node.x * targetZoom,
      ty:     -node.y * targetZoom,
      tz:     targetZoom,
      startX: sim.camera.x,
      startY: sim.camera.y,
      startZ: sim.camera.zoom,
      t0:     performance.now(),
      dur:    520,
    }
  }

  // ── Escape deselects ──────────────────────────────────────────────────────────
  useEffect(() => {
    function onKey(e) {
      if (e.key === 'Escape') {
        simRef.current.selected = null
        setFocusedNode(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // ── Reset camera ─────────────────────────────────────────────────────────────
  function resetCamera() {
    simRef.current.camera = { x: 0, y: 0, zoom: 1 }
    simRef.current.clock  = 0
    startSpawn(allNodesRef.current)
  }

  // ── Render ─────────────────────────────────────────────────────────────────────
  return (
    <div style={{ display:'flex', flexDirection:'column', height:'100%', background:'var(--bg)', userSelect:'none' }}>

      {/* Actions — portaled into the global header (view-level headers are gone) */}
      <QuickAccess>
        <div style={{ display:'flex', alignItems:'center', gap:6 }}>
          {/* Reset camera — reload glyph */}
          <button onClick={resetCamera} style={{ ...headerBtn(), padding:'0 8px' }} title="Reset camera">
            <RotateCcw size={13} strokeWidth={1.5} />
          </button>

          {/* Settings — gear */}
          <button ref={settingsBtnRef} onClick={() => setSettingsOpen(o => !o)} style={{ ...headerBtn(settingsOpen), padding:'0 8px' }} title="Nebuli settings">
            <Settings size={13} strokeWidth={1.3} />
          </button>

          {/* BUG FIXED HERE ("keep the 2d/3d/tags segments visible on both
              the 2d and 3d views, ordered 2d · 3d · tags"): this control
              used to be [Connections · Tags · 3D], and GraphView3D.jsx's own
              copy had only a single "back to 2D" button with no Tags option
              at all — a guest already in 3D had no way to reach Tags short
              of switching to 2D first. Both views now render the identical
              3-segment set, same order, same icons/labels; GraphView3D.jsx's
              own mirror of this block has the matching comment. */}
          <SegmentedControl
            value={graphTab}
            onChange={v => {
              // '3d' is a momentary action, not a real tab — it never
              // becomes the selected value, it just cycles the view.
              if (v === '3d') {
                if (paneTabId) useAppStore.getState().updateTab?.(paneTabId, { view: 'graph3d' })
                else navigate({ view: 'graph3d' })
                return
              }
              setGraphTab(v)
            }}
            options={[
              { value:'2d', label:'2D', icon:(
                <Share2 size={14} strokeWidth={1.4} />
              )},
              { value:'3d', label:'Switch to 3D graph', icon:(
                <Box size={14} strokeWidth={1.4} />
              )},
              { value:'tags', label:'Tags', icon:(
                <Tag size={14} strokeWidth={1.4} />
              )},
            ]} />
        </div>
      </QuickAccess>

      {/* Canvas container */}
      <div ref={containerRef} style={{ flex:1, position:'relative', overflow:'hidden', background:'var(--bg)' }}>

        {/* Dot-grid background — shared canvas-surface constants (matches sketchbook) */}
        <div style={{
          position:'absolute', inset:0, pointerEvents:'none',
          backgroundImage:`radial-gradient(circle, var(--border) ${DOT_RADIUS}px, transparent ${DOT_RADIUS}px)`,
          backgroundSize:`${DOT_BASE}px ${DOT_BASE}px`, opacity:DOT_ALPHA,
        }} />

        <canvas
          ref={canvasRef}
          style={{ position:'absolute', inset:0, display: graphTab === 'tags' ? 'none' : undefined }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerLeave={onPointerUp}
          onWheel={onWheel}
        />

        {/* Tags — full-area separate view, not an overlay on the canvas */}
        {graphTab === 'tags' && !loading && (
          <div style={{ position:'absolute', inset:0, overflow:'auto' }}>
            <TagsHeatmap tagFrequencies={tagFrequencies}
              onTagClick={tag => { setFilterTags(new Set([tag])); setGraphTab('2d') }} />
          </div>
        )}

        {/* Loading state */}
        {loading && (
          <div style={{
            position:'absolute', inset:0, display:'flex', flexDirection:'column',
            alignItems:'center', justifyContent:'center', gap:14,
            background:'rgba(0,0,0,0.18)', pointerEvents:'none',
          }}>
            <div style={{
              width:32, height:32, borderRadius:'50%',
              border:'2px solid var(--border)', borderTopColor:'var(--accent)',
              animation:'spin 0.9s linear infinite',
            }} />
            <span style={{ fontSize:13, color:'var(--textDim)' }}>Building knowledge graph…</span>
            <style>{`@keyframes spin { to { transform: rotate(360deg) } }`}</style>
          </div>
        )}

        {/* Bottom-left: legend when idle, info panel when a node is focused — hidden on tags tab */}
        {!loading && graphTab !== 'tags' && (
          <div style={{ position:'absolute', bottom:14, left:14, maxWidth:300 }}>
            {focusedNode ? (
              <NodeInfoPanel
                node={focusedNode}
                allNodes={simRef.current.nodes}
                onOpen={() => openNode(focusedNode)}
                onUnpin={() => {
                  const n = simRef.current.nodes.find(x => x.id === focusedNode.id)
                  if (n) {
                    n.pinned = false
                    n.hubAngleOffset = 0
                    n.hubOrbitR = undefined
                    n.angle  = Math.random() * Math.PI * 2
                    n.radius = 42 + Math.random() * 32
                  }
                }}
                onClose={() => { simRef.current.selected = null; setFocusedNode(null) }}
              />
            ) : settings.showLegend ? (
              <div style={{
                background:'var(--surface)', border:'none',
                borderRadius:10, padding:'8px 12px', display:'flex', gap:10,
                flexWrap:'wrap', pointerEvents:'none',
              }}>
                {Object.entries(activePalette()).map(([type, color]) => (
                  <div key={type} style={{ display:'flex', alignItems:'center', gap:5 }}>
                    <div style={{ width:8, height:8, borderRadius:'50%', background:color, flexShrink:0 }} />
                    <span style={{ fontSize:10, color:'var(--textDim)', fontWeight:500 }}>
                      {TYPE_LABELS[type]}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        )}

        {/* Controls hint — bottom-right, hidden while a node is focused or on tags tab */}
        {!loading && !focusedNode && graphTab !== 'tags' && (
          <div style={{
            position:'absolute', bottom:14, right:14,
            fontSize:10, color:'var(--textDim)', textAlign:'right',
            lineHeight:1.6, pointerEvents:'none',
          }}>
            {nodeCount} nodes · {edgeCount} links<br/>
            Scroll to zoom · Drag to pan · Click node to focus
          </div>
        )}

        {/* Settings panel */}
        {settingsOpen && (
          <NebuliSettings
            settings={settings}
            onChange={applySettings}
            onClose={() => setSettingsOpen(false)}
            excludeRef={settingsBtnRef}
            filterTypes={filterTypes}
            filterCollection={filterCollection}
            filterTags={filterTags}
            filterSearch={filterSearch}
            filterLinked={filterLinked}
            allTags={allTags}
            collections={collections}
            onToggleType={toggleType}
            onToggleTag={toggleTag}
            onSetCollection={setFilterCollection}
            onSetSearch={setFilterSearch}
            onSetLinked={setFilterLinked}
            onClearFilters={() => {
              setFilterTypes(new Set(ALL_TYPES))
              setFilterCollection(null)
              setFilterTags(new Set())
              setFilterSearch('')
              setFilterLinked('all')
            }}
          />
        )}
      </div>
    </div>
  )
}

// ── Settings panel ─────────────────────────────────────────────────────────────
function NebuliSettings({
  settings, onChange, onClose, excludeRef,
  filterTypes, filterCollection, filterTags, filterSearch, filterLinked,
  allTags, collections,
  onToggleType, onToggleTag, onSetCollection, onSetSearch, onSetLinked, onClearFilters,
}) {
  const hasActiveFilters = filterTypes.size < ALL_TYPES.length || filterCollection || filterTags.size > 0 || filterSearch.trim() || filterLinked !== 'all'

  // Click-away closes the panel (the gear button that opened it toggles its
  // own way, so it's excluded from the outside-click check).
  const panelRef = useRef(null)
  useEffect(() => {
    const h = e => {
      if (panelRef.current?.contains(e.target)) return
      if (excludeRef?.current?.contains(e.target)) return
      onClose?.()
    }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [onClose, excludeRef])

  return (
    <div ref={panelRef} style={{
      position: 'absolute', top: 0, right: 0, bottom: 0,
      width: 272,
      background: 'color-mix(in srgb, var(--surfaceAlt) 78%, transparent)',
      backdropFilter: 'blur(14px)', WebkitBackdropFilter: 'blur(14px)',
      border: 'none', borderRight: 'none',
      borderRadius: '14px 0 0 14px',
      display: 'flex', flexDirection: 'column',
      zIndex: 20,
    }}>
      {/* Panel header */}
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: '0 14px', height: 44, borderBottom: '1px solid var(--border)', flexShrink: 0,
      }}>
        <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)', letterSpacing: '0.03em' }}>
          Nebuli Settings
        </span>
      </div>

      {/* Scrollable body */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '10px 14px 20px' }}>

        <SettingsSection label="Simulation">
          {/* Motion presets — one-tap orbitSpeed + lerpRate combos */}
          <div style={{ display: 'flex', gap: 4, marginBottom: 10 }}>
            {[
              ['Calm',      { orbitSpeed: 0.4, lerpRate: 0.6 }],
              ['Default',   { orbitSpeed: 1.0, lerpRate: 1.0 }],
              ['Energetic', { orbitSpeed: 1.8, lerpRate: 1.6 }],
            ].map(([label, vals]) => {
              const active = settings.orbitSpeed === vals.orbitSpeed && settings.lerpRate === vals.lerpRate
              return (
                <button key={label} onClick={() => onChange(vals)} style={{
                  flex: 1, height: 26, borderRadius: 7, cursor: 'pointer', fontFamily: 'inherit',
                  fontSize: 11, fontWeight: active ? 600 : 400,
                  background: active ? 'color-mix(in srgb, var(--accent) 18%, transparent)' : 'var(--surfaceAlt)',
                  border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
                  color: active ? 'var(--accent)' : 'var(--textDim)',
                  transition: 'all 0.1s',
                }}>{label}</button>
              )
            })}
          </div>
          <SliderRow
            label="Orbit Speed"
            value={settings.orbitSpeed}
            min={0} max={3} step={0.05}
            display={v => `${v.toFixed(2)}×`}
            onChange={v => onChange({ orbitSpeed: v })}
          />
          <SliderRow
            label="Smoothness"
            value={settings.lerpRate}
            min={0.05} max={2} step={0.05}
            display={v => `${v.toFixed(2)}×`}
            onChange={v => onChange({ lerpRate: v })}
          />
          <SliderRow
            label="Orbit Radius"
            value={settings.orbitRadiusMul}
            min={0.3} max={2.5} step={0.05}
            display={v => `${v.toFixed(2)}×`}
            onChange={v => onChange({ orbitRadiusMul: v })}
          />
          <SliderRow
            label="Hub Spacing"
            value={settings.hubOrbitR}
            min={0} max={200} step={5}
            display={v => `${v}px`}
            onChange={v => onChange({ hubOrbitR: v })}
          />
          <SliderRow
            label="Cluster Spacing"
            value={settings.clusterSpacing}
            min={10} max={80} step={2}
            display={v => `${v}px`}
            onChange={v => onChange({ clusterSpacing: v })}
          />
        </SettingsSection>

        <SettingsSection label="Visuals">
          <SliderRow
            label="Node Size"
            value={settings.nodeSizeMul}
            min={0.4} max={2.5} step={0.05}
            display={v => `${v.toFixed(2)}×`}
            onChange={v => onChange({ nodeSizeMul: v })}
          />
          <SliderRow
            label="Edge Opacity"
            value={settings.edgeOpacityMul}
            min={0} max={3} step={0.05}
            display={v => `${v.toFixed(2)}×`}
            onChange={v => onChange({ edgeOpacityMul: v })}
          />
          <ToggleRow label="Show Edges"         value={settings.showEdges}        onChange={v => onChange({ showEdges: v })} />
          <ToggleRow label="Collection Bonds"  value={settings.showCollectionEdges} onChange={v => onChange({ showCollectionEdges: v })} />
          {settings.showCollectionEdges && (
            <SliderRow
              label="Bond Opacity"
              value={settings.collectionEdgeOpacity}
              min={0} max={3} step={0.05}
              display={v => `${v.toFixed(2)}×`}
              onChange={v => onChange({ collectionEdgeOpacity: v })}
            />
          )}
          <ToggleRow label="Hub Rings"            value={settings.glowEnabled}      onChange={v => onChange({ glowEnabled: v })} />
          <ToggleRow label="Focus Zoom"          value={settings.focusZoom}        onChange={v => onChange({ focusZoom: v })} />
          <ToggleRow label="Sector Labels"       value={settings.showSectorLabels} onChange={v => onChange({ showSectorLabels: v })} />
          <ToggleRow label="Legend"              value={settings.showLegend}       onChange={v => onChange({ showLegend: v })} />
        </SettingsSection>

        <SettingsSection label="Labels">
          {[['always','Always'],['linked','Linked & hovered'],['hovered','Hovered only']].map(([k,l]) => (
            <button key={k} onClick={() => onChange({ showLabels: k })} style={{
              width: '100%', textAlign: 'left', padding: '6px 10px', marginBottom: 3,
              background: settings.showLabels === k ? 'color-mix(in srgb, var(--accent) 18%, transparent)' : 'var(--surfaceAlt)',
              border: `1px solid ${settings.showLabels === k ? 'var(--accent)' : 'var(--border)'}`,
              borderRadius: 7, cursor: 'pointer', fontFamily: 'inherit',
              fontSize: 11, fontWeight: settings.showLabels === k ? 600 : 400,
              color: settings.showLabels === k ? 'var(--accent)' : 'var(--textDim)',
              transition: 'all 0.1s',
            }}>{l}</button>
          ))}
        </SettingsSection>

        <SettingsSection label="Filters">

          {/* Type toggles */}
          <div style={{ marginBottom: 10 }}>
            <span style={{ fontSize: 11, color: 'var(--text)', fontWeight: 500, display: 'block', marginBottom: 6 }}>File Type</span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {ALL_TYPES.map(type => {
                const active = filterTypes.has(type)
                const color  = activePalette()[type]
                return (
                  <button key={type} onClick={() => onToggleType(type)} style={{
                    height: 22, padding: '0 8px', fontSize: 10, fontWeight: 600, cursor: 'pointer',
                    borderRadius: 20, border: `1.5px solid ${active ? color : 'var(--border)'}`,
                    background: active ? `${color}22` : 'none',
                    color: active ? color : 'var(--textDim)',
                    display: 'flex', alignItems: 'center', gap: 4, transition: 'all 0.1s', fontFamily: 'inherit',
                  }}>
                    <div style={{ width: 6, height: 6, borderRadius: '50%', background: active ? color : 'var(--border)', flexShrink: 0 }} />
                    {TYPE_LABELS[type]}
                  </button>
                )
              })}
            </div>
          </div>

          {/* Connections */}
          <div style={{ marginBottom: 10 }}>
            <span style={{ fontSize: 11, color: 'var(--text)', fontWeight: 500, display: 'block', marginBottom: 6 }}>Connections</span>
            <div style={{ display: 'flex', gap: 3 }}>
              {[['all','All'],['linked','Linked only'],['unlinked','Unlinked only']].map(([k,l]) => (
                <button key={k} onClick={() => onSetLinked(k)} style={{
                  flex: 1, padding: '5px 0', fontSize: 10, fontWeight: 600, cursor: 'pointer',
                  borderRadius: 6, border: '1px solid',
                  borderColor: filterLinked===k ? 'var(--accent)' : 'var(--border)',
                  background: filterLinked===k ? 'color-mix(in srgb, var(--accent) 18%, transparent)' : 'none',
                  color: filterLinked===k ? 'var(--accent)' : 'var(--textDim)',
                  fontFamily: 'inherit', transition: 'all 0.1s',
                }}>{l}</button>
              ))}
            </div>
          </div>

          {/* Search */}
          <div style={{ marginBottom: 10 }}>
            <span style={{ fontSize: 11, color: 'var(--text)', fontWeight: 500, display: 'block', marginBottom: 6 }}>Search</span>
            <input
              type="text"
              placeholder="Filter by name…"
              value={filterSearch}
              onChange={e => onSetSearch(e.target.value)}
              style={{
                width: '100%', height: 28, padding: '0 8px', fontSize: 11, boxSizing: 'border-box',
                background: 'var(--surfaceAlt)', border: '1px solid var(--border)',
                borderRadius: 6, color: 'var(--text)', outline: 'none', fontFamily: 'inherit',
              }}
            />
          </div>

          {/* Collection */}
          {collections.length > 0 && (
            <div style={{ marginBottom: 10 }}>
              <span style={{ fontSize: 11, color: 'var(--text)', fontWeight: 500, display: 'block', marginBottom: 6 }}>Collection</span>
              <Select
                value={filterCollection || ''}
                onChange={v => onSetCollection(v || null)}
                style={{
                  width: '100%', fontSize: 11, boxSizing: 'border-box',
                  color: filterCollection ? 'var(--accent)' : 'var(--text)',
                }}
              >
                <option value="">All Collections</option>
                {collections.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </div>
          )}

          {/* Tags */}
          {allTags.length > 0 && (
            <div style={{ marginBottom: 6 }}>
              <span style={{ fontSize: 11, color: 'var(--text)', fontWeight: 500, display: 'block', marginBottom: 6 }}>Tags</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {allTags.map(tag => {
                  const active = filterTags.has(tag)
                  return (
                    <button key={tag} onClick={() => onToggleTag(tag)} style={{
                      height: 20, padding: '0 7px', fontSize: 9, fontWeight: 600, cursor: 'pointer',
                      borderRadius: 20, border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
                      background: active ? 'color-mix(in srgb, var(--accent) 22%, transparent)' : 'none',
                      color: active ? 'var(--accent)' : 'var(--textDim)',
                      fontFamily: 'inherit', transition: 'all 0.1s',
                    }}>#{tag}</button>
                  )
                })}
              </div>
            </div>
          )}

          {/* Clear filters */}
          {hasActiveFilters && (
            <button onClick={onClearFilters} style={{
              marginTop: 4, width: '100%', padding: '6px 0', fontSize: 10, fontWeight: 600,
              background: 'none', border: '1px solid var(--accent)', borderRadius: 6,
              cursor: 'pointer', fontFamily: 'inherit', color: 'var(--accent)',
            }}>Clear Filters</button>
          )}

        </SettingsSection>

        {/* Reset to defaults */}
        <button
          onClick={() => onChange({ ...DEFAULT_SETTINGS })}
          style={{
            marginTop: 6, width: '100%', padding: '7px 0', fontSize: 11, fontWeight: 600,
            background: 'none', border: '1px solid var(--border)', borderRadius: 8,
            cursor: 'pointer', fontFamily: 'inherit', color: 'var(--textDim)',
            transition: 'border-color 0.12s, color 0.12s',
          }}
          onMouseEnter={e => { e.currentTarget.style.borderColor='var(--accent)'; e.currentTarget.style.color='var(--accent)' }}
          onMouseLeave={e => { e.currentTarget.style.borderColor='var(--border)'; e.currentTarget.style.color='var(--textDim)' }}
        >
          Reset to Defaults
        </button>
      </div>
    </div>
  )
}

function SettingsSection({ label, children }) {
  return (
    <div style={{ marginBottom: 18 }}>
      <div style={{
        fontSize: 10, fontWeight: 700, color: 'var(--textDim)',
        textTransform: 'uppercase', letterSpacing: '0.08em',
        marginBottom: 8, paddingBottom: 5,
        borderBottom: '1px solid var(--border)',
      }}>
        {label}
      </div>
      {children}
    </div>
  )
}

function SliderRow({ label, value, min, max, step, display, onChange }) {
  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
        <span style={{ fontSize: 11, color: 'var(--text)', fontWeight: 500 }}>{label}</span>
        <span style={{ fontSize: 11, color: 'var(--accent)', fontWeight: 600, minWidth: 38, textAlign: 'right' }}>
          {display ? display(value) : value}
        </span>
      </div>
      <Slider
        min={min} max={max} step={step}
        value={value}
        onChange={onChange}
        style={{ width: '100%' }}
      />
    </div>
  )
}

function ToggleRow({ label, value, onChange }) {
  return (
    <div style={{
      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      marginBottom: 8,
    }}>
      <span style={{ fontSize: 11, color: 'var(--text)', fontWeight: 500 }}>{label}</span>
      <Toggle on={!!value} onChange={onChange} />
    </div>
  )
}

function NodeChip({ node }) {
  const c = activePalette()[node.type] || '#888'
  const raw = node.title || ''
  const t = raw.length > 18 ? raw.slice(0, 17) + '…' : raw
  return (
    <span style={{
      fontSize:10, padding:'2px 8px', borderRadius:20,
      background:`${c}1a`, color:c, fontWeight:600,
      border:`1px solid ${c}33`, whiteSpace:'nowrap',
    }}>{t}</span>
  )
}

// ── Node info panel ────────────────────────────────────────────────────────────
function NodeInfoPanel({ node, allNodes, onOpen, onUnpin, onClose }) {
  const color       = activePalette()[node.type] || '#888'
  const typeLabel   = TYPE_LABELS[node.type]  || node.type
  const totalConns  = node.parents.length + node.children.length

  // Resolve connected node titles from the live sim nodes array
  const nodeMap     = new Map(allNodes.map(n => [n.id, n]))
  const parentNodes = node.parents.map(id => nodeMap.get(id)).filter(Boolean)
  const childNodes  = node.children.map(id => nodeMap.get(id)).filter(Boolean)
  const isPinned    = nodeMap.get(node.id)?.pinned ?? false

  // Click-away closes the panel. The graph canvas manages its own
  // click/deselect logic already, so clicks on it are left alone here.
  const panelRef = useRef(null)
  useEffect(() => {
    const h = e => {
      if (panelRef.current?.contains(e.target)) return
      if (e.target.closest?.('canvas')) return
      onClose?.()
    }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [onClose])

  return (
    <div ref={panelRef} style={{
      background: 'color-mix(in srgb, var(--surfaceAlt) 78%, transparent)',
      backdropFilter: 'blur(14px)', WebkitBackdropFilter: 'blur(14px)',
      border: 'none',
      borderRadius: 14, padding: '14px 16px',
      width: 260,
      zIndex: 30,
      animation: 'fadeUp 0.18s ease-out both',
    }}>
      <style>{`@keyframes fadeUp { from { opacity:0; transform:translateY(6px) } to { opacity:1; transform:translateY(0) } }`}</style>

      {/* Header row */}
      <div style={{ display:'flex', alignItems:'flex-start', gap:10, marginBottom:10 }}>
        <div style={{
          width: 10, height: 10, borderRadius: '50%', background: color,
          marginTop: 3, flexShrink: 0,
        }} />
        <div style={{ flex:1, minWidth:0 }}>
          <div style={{ fontSize:13, fontWeight:700, color:'var(--text)', lineHeight:1.3, wordBreak:'break-word' }}>
            {node.title}
          </div>
          <div style={{ fontSize:10, color:'var(--textDim)', marginTop:2, fontWeight:500 }}>
            {typeLabel} · {totalConns} connection{totalConns !== 1 ? 's' : ''}
          </div>
        </div>
      </div>

      {/* Orbital relationships */}
      <div style={{ marginBottom:12, display:'flex', flexDirection:'column', gap:8 }}>

        {/* What this node orbits around */}
        {parentNodes.length > 0 && (
          <div>
            <div style={{ display:'flex', alignItems:'center', gap:5, marginBottom:5 }}>
              <Orbit size={10} strokeWidth={1.2} color={color} style={{ flexShrink: 0 }} />
              <span style={{ fontSize:9, fontWeight:700, color:'var(--text)', textTransform:'uppercase', letterSpacing:'0.08em' }}>
                Orbits around
              </span>
            </div>
            <div style={{ display:'flex', flexWrap:'wrap', gap:4 }}>
              {parentNodes.slice(0, 5).map(n => (
                <NodeChip key={n.id} node={n} />
              ))}
              {parentNodes.length > 5 && <span style={{ fontSize:10, color:'var(--textDim)', alignSelf:'center' }}>+{parentNodes.length-5} more</span>}
            </div>
          </div>
        )}

        {/* What orbits this node */}
        {childNodes.length > 0 && (
          <div>
            <div style={{ display:'flex', alignItems:'center', gap:5, marginBottom:5 }}>
              <Orbit size={10} strokeWidth={1.2} color={color} style={{ flexShrink: 0, transform: 'scaleX(-1)' }} />
              <span style={{ fontSize:9, fontWeight:700, color:'var(--text)', textTransform:'uppercase', letterSpacing:'0.08em' }}>
                Orbited by
              </span>
            </div>
            <div style={{ display:'flex', flexWrap:'wrap', gap:4 }}>
              {childNodes.slice(0, 5).map(n => (
                <NodeChip key={n.id} node={n} />
              ))}
              {childNodes.length > 5 && <span style={{ fontSize:10, color:'var(--textDim)', alignSelf:'center' }}>+{childNodes.length-5} more</span>}
            </div>
          </div>
        )}

        {/* Stray / unlinked */}
        {parentNodes.length === 0 && childNodes.length === 0 && (
          <div style={{ fontSize:11, color:'var(--textDim)', fontStyle:'italic' }}>
            Unlinked
          </div>
        )}

        {/* Hub with no parents */}
        {node.isHub && parentNodes.length === 0 && childNodes.length > 0 && null /* already shown above */}
      </div>

      {/* Action buttons */}
      <div style={{ display:'flex', gap:6 }}>
        <button
          onClick={onOpen}
          style={{
            flex:1, padding:'7px 0', fontSize:11, fontWeight:700,
            background: color, border:'none', borderRadius:8,
            cursor:'pointer', fontFamily:'inherit', color:'#fff',
            letterSpacing:'0.02em', boxShadow:`0 2px 8px ${color}55`,
            transition:'opacity 0.12s',
          }}
          onMouseEnter={e => e.currentTarget.style.opacity='0.85'}
          onMouseLeave={e => e.currentTarget.style.opacity='1'}
        >
          Open
        </button>
        {isPinned && (
          <button
            onClick={onUnpin}
            style={{
              padding:'7px 10px', fontSize:11, fontWeight:600,
              background:'none', border:'1px solid var(--border)', borderRadius:8,
              cursor:'pointer', fontFamily:'inherit', color:'var(--textDim)',
              transition:'border-color 0.12s, color 0.12s', whiteSpace:'nowrap',
            }}
            onMouseEnter={e => { e.currentTarget.style.borderColor='var(--accent)'; e.currentTarget.style.color='var(--accent)' }}
            onMouseLeave={e => { e.currentTarget.style.borderColor='var(--border)'; e.currentTarget.style.color='var(--textDim)' }}
            title="Release this node back into orbit"
          >
            Unpin
          </button>
        )}
      </div>
    </div>
  )
}

// ── Tags heatmap overlay ───────────────────────────────────────────────────────
function TagsHeatmap({ tagFrequencies, onTagClick }) {
  const [sortMode, setSortMode] = useState('count')  // 'count' | 'alpha'
  const [minCount, setMinCount] = useState(1)
  const [search,   setSearch]   = useState('')
  const allEntries = Object.entries(tagFrequencies).sort((a, b) => b[1] - a[1])
  const maxCount = allEntries.length ? allEntries[0][1] : 1
  const q = search.trim().toLowerCase()
  const entries = allEntries
    .filter(([tag, count]) => count >= minCount && (!q || tag.toLowerCase().includes(q)))
    .sort((a, b) => sortMode === 'alpha' ? a[0].localeCompare(b[0]) : b[1] - a[1])
  if (allEntries.length === 0) {
    return (
      <div style={{
        position:'absolute', inset:0, display:'flex', alignItems:'center', justifyContent:'center',
        pointerEvents:'none',
      }}>
        <span style={{ fontSize:13, color:'var(--textDim)' }}>No tags found in your library.</span>
      </div>
    )
  }
  const maxFreq = maxCount
  const HEAT_COLORS = ['#6366f1','#818cf8','#a78bfa','#c084fc','#e879f9','#f472b6']
  const inputStyle = {
    background:'var(--surface)', border:'1px solid var(--border)', borderRadius:8,
    color:'var(--text)', fontSize:12, padding:'6px 10px', fontFamily:'inherit', outline:'none',
  }
  return (
    <div style={{
      position:'absolute', inset:0, overflowY:'auto',
      background:'radial-gradient(ellipse at 50% 40%, color-mix(in srgb, var(--surfaceAlt) 55%, var(--bg)) 0%, var(--bg) 70%)',
      padding:'24px 40px 32px',
      display:'flex', flexDirection:'column', gap:18,
    }}>
      {/* Controls row */}
      <div style={{ display:'flex', alignItems:'center', gap:10, flexWrap:'wrap' }}>
        <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Filter tags…"
          style={{ ...inputStyle, width:180 }} />
        <SegmentedControl
          options={[{ value:'count', label:'Count' }, { value:'alpha', label:'A–Z' }]}
          value={sortMode} onChange={setSortMode} />
        {maxCount > 1 && (
          <label style={{ display:'flex', alignItems:'center', gap:7, fontSize:11, color:'var(--textDim)' }}>
            Min uses
            <input type="range" min="1" max={maxCount} value={minCount}
              onChange={e=>setMinCount(Number(e.target.value))}
              style={{ width:110, accentColor:'var(--accent)' }} />
            <span style={{ fontVariantNumeric:'tabular-nums', width:16 }}>{minCount}</span>
          </label>
        )}
        <span style={{ fontSize:11, color:'var(--textDim)', marginLeft:'auto' }}>
          {entries.length} of {allEntries.length} tags
        </span>
      </div>
      {/* Tinted chips — size by frequency bucket; click filters the graph */}
      <div style={{ display:'flex', flexWrap:'wrap', gap:8, alignItems:'center' }}>
        {entries.map(([tag, count]) => {
          const ratio = count / maxFreq   // 0..1
          const tier  = Math.floor(ratio * (HEAT_COLORS.length - 1))
          const color = HEAT_COLORS[tier]
          const fs    = 11 + Math.round(ratio * 6)   // 11 → 17px, bucketed
          return (
            <button key={tag} title={`${count} file${count !== 1 ? 's' : ''} — click to filter the graph`}
              onClick={() => onTagClick?.(tag)}
              style={{
                fontSize: fs, fontWeight: ratio > 0.5 ? 700 : 600, fontFamily:'inherit',
                color: `color-mix(in srgb, ${color} 70%, var(--text))`,
                background: `color-mix(in srgb, ${color} 14%, var(--surface))`,
                border: `1px solid color-mix(in srgb, ${color} 35%, transparent)`,
                borderRadius: 999, padding: '3px 11px', lineHeight: 1.4,
                cursor: 'pointer', transition: 'transform 0.1s, border-color 0.1s',
              }}
              onMouseEnter={e=>{ e.currentTarget.style.transform='scale(1.06)'; e.currentTarget.style.borderColor=color }}
              onMouseLeave={e=>{ e.currentTarget.style.transform='scale(1)'; e.currentTarget.style.borderColor=`color-mix(in srgb, ${color} 35%, transparent)` }}>
              {tag}
              <sup style={{ fontSize: 8, opacity: 0.7, marginLeft: 3, fontWeight: 500 }}>{count}</sup>
            </button>
          )
        })}
        {entries.length === 0 && (
          <span style={{ fontSize:12, color:'var(--textDim)' }}>No tags match.</span>
        )}
      </div>
      {/* Bar chart for top 20 */}
      {entries.length > 1 && (
        <div style={{ marginTop: 8 }}>
          <div style={{ fontSize:10, fontWeight:700, color:'var(--text)', textTransform:'uppercase', letterSpacing:'0.07em', marginBottom:10 }}>
            Top {Math.min(entries.length, 20)} Tags
          </div>
          <div style={{ display:'flex', flexDirection:'column', gap:5 }}>
            {entries.slice(0, 20).map(([tag, count]) => {
              const ratio = count / maxFreq
              const tier  = Math.floor(ratio * (HEAT_COLORS.length - 1))
              const color = HEAT_COLORS[tier]
              return (
                <div key={tag} style={{ display:'flex', alignItems:'center', gap:8 }}>
                  <span style={{ fontSize:11, color:'var(--text)', width:120, flexShrink:0, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{tag}</span>
                  <div style={{ flex:1, height:8, background:'var(--surfaceAlt)', borderRadius:4, overflow:'hidden' }}>
                    <div style={{
                      height:'100%', width:'100%', borderRadius:4,
                      transformOrigin:'left', transform:`scaleX(${ratio})`,
                      background:color,
                      boxShadow: ratio > 0.7 ? `0 0 6px ${color}88` : 'none',
                      transition:'transform 0.3s ease',
                    }} />
                  </div>
                  <span style={{ fontSize:10, color:'var(--textDim)', width:24, textAlign:'right', flexShrink:0 }}>{count}</span>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
