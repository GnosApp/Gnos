import { useState, useEffect, useRef, useContext, useCallback, Suspense } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { OrbitControls, Billboard, Text } from '@react-three/drei'
import { EffectComposer, Bloom } from '@react-three/postprocessing'
import * as THREE from 'three'
import useAppStore from '@/store/useAppStore'
import { PaneContext } from '@/lib/PaneContext'
import { loadNotebookContent } from '@/lib/storage'
import { Toggle, Slider, Select } from '@/components/Controls'
import QuickAccess from '@/components/QuickAccess'
import SegmentedControl from '@/components/SegmentedControl'
import { isThemeDark } from '@/lib/canvasSurface'
import { RotateCcw, Settings, Share2, Box, Tag } from 'lucide-react'

// ── Constants ──────────────────────────────────────────────────────────────
const BTN_H = 28
const ALL_TYPES = ['notebook', 'book', 'audio', 'sketchbook', 'flashcard']

// Muted/pastel palette — no neon. Same hues as the 2D view, desaturated and
// lightened so nothing reads as glowing/saturated even before bloom.
const NODE_COLORS = {
  notebook: '#A79BF0', book: '#8FCBA6', audio: '#E8A7C6',
  sketchbook: '#EFAE7A', flashcard: '#E6CD82',
}
// Light mode used to just darken the dark-mode pastels by a flat 28%
// (darkenHex) — that keeps every hue's original low saturation, so on a
// light/white background they all still read as similar washed-out mid-tones
// with barely any separation between types. This is a hand-picked palette
// instead: same hue family per type (so it's still recognizably "the same
// graph"), but pushed to real saturation and a contrast-appropriate lightness
// for a light background, so the five types are actually distinguishable at
// a glance instead of nearly-identical dots.
const LIGHT_NODE_COLORS = {
  notebook: '#6D4FD6', book: '#1E8E5A', audio: '#C23B7C',
  sketchbook: '#C1670F', flashcard: '#9C7E00',
}
function activePalette() { return isThemeDark() ? NODE_COLORS : LIGHT_NODE_COLORS }

const TYPE_LABELS = {
  notebook: 'Notebook', book: 'Book', audio: 'Audio',
  sketchbook: 'Sketchbook', flashcard: 'Flashcard',
}

// Settings panel field names are kept from the old orbit-ring model so the UI
// doesn't need touching — meanings are repurposed for the force simulation:
//   orbitSpeed     → simulation speed multiplier
//   lerpRate       → damping tightness (higher = snappier / less smoothing)
//   orbitRadiusMul → overall spread (scales both repulsion reach and edge rest length)
//   clusterSpacing → base repulsion distance between any two nodes
const DEFAULT_SETTINGS = {
  orbitSpeed: 0.1, lerpRate: 1.0, nodeSizeMul: 1.0, orbitRadiusMul: 1.0,
  clusterSpacing: 15,
  showLabels: 'linked', showEdges: true, showCollectionEdges: true,
  collectionEdgeOpacity: 1.0, edgeOpacityMul: 1.0,
  glowEnabled: true, autoRotate: false,
}
// Warm-start always runs at full speed regardless of the (now much slower)
// live default above — it's 180 offscreen iterations meant to converge the
// layout before first paint, not something the user watches happen.
const WARMSTART_SETTINGS = { ...DEFAULT_SETTINGS, orbitSpeed: 1.0 }

function nodeRadius(node, mul = 1) {
  if (node.isHub) return 9 * mul
  if (node.linkCount > 0) return 5.6 * mul
  return 4.2 * mul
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

// ── Layout: force-directed macro layer + orbital micro layer ───────────────
// Two layers, matching how the 2D "Nebuli" view splits the same problem:
//
// MACRO — hubs and stray (unlinked) nodes only. Free particles in 3D volume:
// pairwise repulsion keeps different clusters apart, edge springs (between
// two hubs) pull related clusters together. This is what decides WHERE each
// cluster sits relative to the others, and is what fixed the old flat-plane
// look — hubs spread out in true 3D instead of a shared ring.
//
// MICRO — every other node (has parents, isn't a hub) doesn't join the force
// sim at all. It orbits the live centroid of its parents on a perfectly
// circular path, same as the 2D view's "children orbit their parent" — but
// each node gets its own random 3D orbit AXIS (not a shared Y-up axis), so a
// hub's children swarm it from every direction at once, like a Dyson sphere,
// instead of all tracing the same flat ring. Orbit radius is small by
// design — that's what "clumps" a cluster tightly around its hub instead of
// scattering it.
//
// Macro repulsion is RANGE-LIMITED (REPEL_MAX_DIST) — the same fix every
// real force-graph library uses (d3-force's `distanceMax`, Gephi/ForceAtlas2,
// ngraph). Uncapped 1/d² repulsion never reaches zero, so summed over many
// pairs it can out-push what a single spring pulls back with, and the whole
// graph diffuses outward forever. Capping the range means far-apart pairs
// exert zero force, so the system actually reaches equilibrium instead.
const REPEL_K        = 480   // pairwise repulsion strength (macro layer only)
const REPEL_MAX_DIST = 180   // repulsion is zero beyond this distance
const SPRING_K  = 0.032      // edge spring stiffness (hub-to-hub edges, and collection edges below)
const STRONG_REST = 20       // rest length for real (wikilink) edges — hub-to-hub only; parent→child uses the orbit radius instead
const WEAK_REST    = 18      // rest length for weak (same-collection) edges — collections cluster fairly tight, just no orbit
const WEAK_SPRING_MUL = 0.6  // still softer than a real link, but firm enough to actually hold the tight distance
// File type is the least important clustering signal — real relationships
// (orbit) and shared collections (WEAK_REST above) both dominate it — but it
// still nudges same-type hubs/stray nodes a little closer over long range,
// only kicking in past TYPE_ATTRACT_MIN_DIST so it never fights repulsion or
// a real bond at close range.
const TYPE_ATTRACT_K = 0.0035
const TYPE_ATTRACT_MIN_DIST = 40
const RECENTER_K = 0.002     // rigid whole-graph drift correction, not shaping (see stepMacro)
const MAX_SPEED = 6          // velocity clamp so a fresh/warm-start sim can't explode
const ORBIT_ANGULAR_SPEED = 0.006   // base radians/frame for the micro orbit layer
const BELT_RADIUS_BASE = 24   // clears two stray-node radii (4.2+4.2=8.4) with room to spare — easy to click/select individually

// Uniform-random point on the unit sphere — used as a personal orbit axis
// (each node) or a shared one (a whole collection belt).
function randomUnitVector() {
  const z = Math.random() * 2 - 1, theta = Math.random() * Math.PI * 2
  const r = Math.sqrt(Math.max(0, 1 - z * z))
  return { x: r * Math.cos(theta), y: r * Math.sin(theta), z }
}

// Orthonormal basis perpendicular to `axis` — lets a node's orbit circle
// sit in ANY plane (any axis direction), which is the actual "any direction,
// like a dyson sphere" mechanic: every node picks its own random axis at
// creation, so a swarm of children collectively surrounds their parent from
// every side instead of all sharing one flat ring.
function tangentBasis(axis) {
  const up = Math.abs(axis.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 }
  const ux = axis.y * up.z - axis.z * up.y, uy = axis.z * up.x - axis.x * up.z, uz = axis.x * up.y - axis.y * up.x
  const ulen = Math.hypot(ux, uy, uz) || 1
  const u = { x: ux / ulen, y: uy / ulen, z: uz / ulen }
  const vx = axis.y * u.z - axis.z * u.y, vy = axis.z * u.x - axis.x * u.z, vz = axis.x * u.y - axis.y * u.x
  const v = { x: vx, y: vy, z: vz }
  return { u, v }
}

// MACRO layer: repulsion + springs between hubs/stray nodes only.
function stepMacro(nodes, edges, cfg) {
  const speedMul  = cfg.orbitSpeed
  const damping   = Math.min(0.9, Math.max(0.55, 0.85 - (cfg.lerpRate - 1) * 0.12))
  const spread    = cfg.orbitRadiusMul
  const repelDist = cfg.clusterSpacing

  const macro = nodes.filter(node => node.isHub || (node.linkCount === 0 && !node.beltAnchorId))
  const n = macro.length
  for (let i = 0; i < n; i++) { macro[i].fx = 0; macro[i].fy = 0; macro[i].fz = 0 }

  // Pairwise repulsion — O(n²) over the macro set only (hubs + stray nodes),
  // which is a small fraction of the graph; orbiting children never enter
  // this loop at all. Range-capped (see comment above REPEL_MAX_DIST), but
  // the cap FADES OUT over its last 20% rather than cutting off sharply —
  // a hard on/off boundary is exactly what caused the jitter this replaces:
  // a node sitting near the line got pulled in below it, pushed back out
  // above it, forever, once per frame. Same pass also carries the weak
  // same-type attraction (TYPE_ATTRACT_K above), ramped in the same way.
  const maxDist    = REPEL_MAX_DIST * spread
  const fadeStart  = maxDist * 0.8
  const attractEnd = TYPE_ATTRACT_MIN_DIST * 2   // attraction ramps 0→full over [MIN_DIST, attractEnd]
  for (let i = 0; i < n; i++) {
    const a = macro[i]
    for (let j = i + 1; j < n; j++) {
      const b = macro[j]
      let dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z
      let distSq = dx * dx + dy * dy + dz * dz
      if (distSq < 0.01) { dx = (Math.random() - 0.5); dy = (Math.random() - 0.5); dz = (Math.random() - 0.5); distSq = 0.01 }
      const dist = Math.sqrt(distSq)
      if (dist < maxDist) {
        const falloff = dist > fadeStart ? (maxDist - dist) / (maxDist - fadeStart) : 1
        const f = ((REPEL_K * repelDist * spread) / distSq) * falloff
        const fx = (dx / dist) * f, fy = (dy / dist) * f, fz = (dz / dist) * f
        if (!a.dragged && !a.pinned) { a.fx += fx; a.fy += fy; a.fz += fz }
        if (!b.dragged && !b.pinned) { b.fx -= fx; b.fy -= fy; b.fz -= fz }
      }
      if (a.type === b.type && dist > TYPE_ATTRACT_MIN_DIST) {
        const ramp = Math.min(1, (dist - TYPE_ATTRACT_MIN_DIST) / (attractEnd - TYPE_ATTRACT_MIN_DIST))
        const tf = TYPE_ATTRACT_K * repelDist * ramp
        const tfx = (dx / dist) * tf, tfy = (dy / dist) * tf, tfz = (dz / dist) * tf
        if (!a.dragged && !a.pinned) { a.fx -= tfx; a.fy -= tfy; a.fz -= tfz }
        if (!b.dragged && !b.pinned) { b.fx += tfx; b.fy += tfy; b.fz += tfz }
      }
    }
  }

  // Edge springs — only meaningful between two macro-set nodes (e.g. a hub
  // linking to another hub). An edge touching an orbiting child is handled
  // entirely by the micro layer instead.
  const macroIds = new Set(macro.map(node => node.id))
  const nodesMap = new Map(nodes.map(node => [node.id, node]))
  for (const edge of edges) {
    if (!macroIds.has(edge.fromId) || !macroIds.has(edge.toId)) continue
    const a = nodesMap.get(edge.fromId), b = nodesMap.get(edge.toId)
    if (!a || !b) continue
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z
    const dist = Math.hypot(dx, dy, dz) || 0.01
    const rest = (edge.isWeak ? WEAK_REST : STRONG_REST) * spread
    const k    = SPRING_K * (edge.isWeak ? WEAK_SPRING_MUL : 1)
    const f    = k * (dist - rest)
    const fx = (dx / dist) * f, fy = (dy / dist) * f, fz = (dz / dist) * f
    if (!a.dragged && !a.pinned) { a.fx += fx; a.fy += fy; a.fz += fz }
    if (!b.dragged && !b.pinned) { b.fx -= fx; b.fy -= fy; b.fz -= fz }
  }

  for (let i = 0; i < n; i++) {
    const a = macro[i]
    if (a.dragged || a.pinned) continue
    a.vx = (a.vx + a.fx * speedMul) * damping
    a.vy = (a.vy + a.fy * speedMul) * damping
    a.vz = (a.vz + a.fz * speedMul) * damping
    const speed = Math.hypot(a.vx, a.vy, a.vz)
    if (speed > MAX_SPEED) { const s = MAX_SPEED / speed; a.vx *= s; a.vy *= s; a.vz *= s }
    // Dead-zone — once a node is basically at rest, snap the remaining
    // sub-pixel velocity to zero instead of letting it dither forever at
    // floating-point scale (reads as jitter even though it's motionless
    // for any practical purpose).
    else if (speed < 0.004) { a.vx = 0; a.vy = 0; a.vz = 0 }
    a.x += a.vx
    a.y += a.vy
    a.z += a.vz
  }

  // Recenter the MACRO layer as a rigid body, not each node individually —
  // a per-node pull toward the origin fights every non-circular topology
  // (chains, stars, disconnected clusters) and rounds everything into a
  // sphere. Shifting every macro node by the same small offset keeps the
  // constellation drifting back near the origin without touching its shape,
  // which is left entirely to repulsion + edge springs. Orbiting children
  // don't need their own recenter — they're positioned relative to their
  // parent's (already-recentered) position each frame regardless.
  if (n > 0) {
    let cx = 0, cy = 0, cz = 0
    for (let i = 0; i < n; i++) { cx += macro[i].x; cy += macro[i].y; cz += macro[i].z }
    cx /= n; cy /= n; cz /= n
    const dx = -cx * RECENTER_K, dy = -cy * RECENTER_K, dz = -cz * RECENTER_K
    for (let i = 0; i < n; i++) {
      const a = macro[i]
      if (a.dragged || a.pinned) continue
      a.x += dx; a.y += dy; a.z += dz
    }
  }
}

// MICRO layer: every node that has parents and isn't a hub orbits the live
// centroid of its parents, each on its own random 3D axis (tangentBasis)
// so a swarm of children surrounds their hub from every direction — the
// "dyson sphere" mechanic — instead of a single shared flat ring.
function applyOrbits(nodes, cfg) {
  const speedMul = cfg.orbitSpeed
  const spread   = cfg.orbitRadiusMul
  const nodesMap = new Map(nodes.map(node => [node.id, node]))

  for (const node of nodes) {
    if (node.isHub) continue
    if (node.dragged || node.pinned) continue

    // Real relationships always win; a collection belt only applies to a
    // node with no wikilink parents at all (see the belt-assignment pass
    // in buildGraph, which never touches a linkCount>0 node in the first
    // place — this mirrors that same priority here).
    let parentNodes
    if (node.linkCount > 0) {
      parentNodes = node.parents.map(pid => nodesMap.get(pid)).filter(Boolean)
    } else if (node.beltAnchorId) {
      const anchor = nodesMap.get(node.beltAnchorId)
      parentNodes = anchor ? [anchor] : []
    } else {
      continue
    }
    if (parentNodes.length === 0) continue   // filtered out / orphaned this frame — leave it where it was

    node.orbitPhase = (node.orbitPhase ?? 0) + ORBIT_ANGULAR_SPEED * speedMul
    const cosP = Math.cos(node.orbitPhase), sinP = Math.sin(node.orbitPhase)
    const r = node.orbitRadius * spread

    // Two parents: a real ellipse with BOTH parents as its foci, not a
    // circle around their midpoint — a node linked to two hubs actually
    // traces a path anchored to each of them (like a body orbiting a
    // binary pair), instead of orbiting an arbitrary point in the empty
    // space between two clusters that may be nowhere near either one.
    if (parentNodes.length === 2) {
      const [p1, p2] = parentNodes
      const cx = (p1.x + p2.x) / 2, cy = (p1.y + p2.y) / 2, cz = (p1.z + p2.z) / 2
      const fx = p2.x - p1.x, fy = p2.y - p1.y, fz = p2.z - p1.z
      const focalDist = Math.hypot(fx, fy, fz)
      const c = focalDist / 2   // linear eccentricity — half the focus-to-focus distance
      if (c > 0.01) {
        const major = { x: fx / focalDist, y: fy / focalDist, z: fz / focalDist }
        // Minor axis: the node's own random axis, projected perpendicular
        // to the major axis — this is what lets different two-parent nodes
        // bulge their ellipse out in different directions around the same
        // F1–F2 line rather than all sharing one flat plane.
        let mx = node.orbitAxis.x - major.x * (node.orbitAxis.x * major.x + node.orbitAxis.y * major.y + node.orbitAxis.z * major.z)
        let my = node.orbitAxis.y - major.y * (node.orbitAxis.x * major.x + node.orbitAxis.y * major.y + node.orbitAxis.z * major.z)
        let mz = node.orbitAxis.z - major.z * (node.orbitAxis.x * major.x + node.orbitAxis.y * major.y + node.orbitAxis.z * major.z)
        let mlen = Math.hypot(mx, my, mz)
        if (mlen < 0.01) {
          // orbitAxis happened to line up with the major axis — fall back to
          // any vector guaranteed not parallel to it (same trick tangentBasis
          // uses), rather than a fixed (y,-x,0) which is itself degenerate
          // whenever major points straight along Z.
          const fallback = Math.abs(major.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 }
          mx = fallback.y * major.z - fallback.z * major.y
          my = fallback.z * major.x - fallback.x * major.z
          mz = fallback.x * major.y - fallback.y * major.x
          mlen = Math.hypot(mx, my, mz) || 1
        }
        const minor = { x: mx / mlen, y: my / mlen, z: mz / mlen }
        const a = c + r   // semi-major axis — orbitRadius controls how far it bulges past a straight line between the two parents
        const b = Math.sqrt(Math.max(a * a - c * c, 0.01))   // semi-minor axis
        node.x = cx + major.x * a * cosP + minor.x * b * sinP
        node.y = cy + major.y * a * cosP + minor.y * b * sinP
        node.z = cz + major.z * a * cosP + minor.z * b * sinP
        continue
      }
      // Parents coincide — falls through to the centroid/circle path below,
      // which degenerates to a plain circle exactly like the single-parent case.
    }

    // One parent, a collection anchor, 3+ parents, or two coincident
    // parents: orbit the centroid on a plain circle, this node's own
    // random axis either way (real parent or collection anchor) — same
    // code path, same swarm-in-3D-volume behavior for both.
    let px = 0, py = 0, pz = 0
    for (const p of parentNodes) { px += p.x; py += p.y; pz += p.z }
    px /= parentNodes.length; py /= parentNodes.length; pz /= parentNodes.length
    const { u, v } = tangentBasis(node.orbitAxis)
    node.x = px + r * (cosP * u.x + sinP * v.x)
    node.y = py + r * (cosP * u.y + sinP * v.y)
    node.z = pz + r * (cosP * u.z + sinP * v.z)
  }
}

// ── Main component ──────────────────────────────────────────────────────────
export default function GraphView3D() {
  const paneTabId      = useContext(PaneContext)
  const notebooks       = useAppStore(s => s.notebooks)
  const library         = useAppStore(s => s.library)
  const sketchbooks     = useAppStore(s => s.sketchbooks)
  const flashcardDecks  = useAppStore(s => s.flashcardDecks)
  const collections     = useAppStore(s => s.collections)

  const simRef = useRef({
    nodes: [], edges: [], clock: 0,
    hovered: null, selected: null,
    dragNode: null,
  })

  const settingsRef = useRef({ ...DEFAULT_SETTINGS })
  const [settings, setSettings] = useState({ ...DEFAULT_SETTINGS })
  function applySettings(patch) {
    Object.assign(settingsRef.current, patch)
    setSettings(s => ({ ...s, ...patch }))
  }

  const [settingsOpen, setSettingsOpen] = useState(false)
  const [loading, setLoading]           = useState(true)
  const [nodeCount, setNodeCount]       = useState(0)
  const [edgeCount, setEdgeCount]       = useState(0)
  const [focusedNode, setFocusedNode]   = useState(null)
  const [, forceTick]                   = useState(0)  // bumped by canvas on select/hover change

  const [filterTypes, setFilterTypes]           = useState(() => new Set(ALL_TYPES))
  const [filterCollection, setFilterCollection] = useState(null)
  const [filterTags, setFilterTags]             = useState(() => new Set())
  const [filterSearch, setFilterSearch]         = useState('')
  const [filterLinked, setFilterLinked]         = useState('all')
  const [allTags, setAllTags]                   = useState([])

  const allNodesRef = useRef([])
  const resetRef    = useRef(() => {})
  const settingsBtnRef = useRef(null)

  // ── Graph builder — same parsing rules as the 2D Nebuli view ────────────────
  useEffect(() => {
    let cancelled = false
    async function buildGraph() {
      setLoading(true)
      const nodesMap = new Map()

      function addNode(id, title, type, updatedAt) {
        nodesMap.set(id, {
          id, title, type,
          x: (Math.random() - 0.5) * 80, y: (Math.random() - 0.5) * 80, z: (Math.random() - 0.5) * 80,
          vx: 0, vy: 0, vz: 0, fx: 0, fy: 0, fz: 0,
          orbitAxis: randomUnitVector(),   // this node's personal orbit plane, when it orbits solo
          orbitPhase: Math.random() * Math.PI * 2,
          // Must clear hub radius (9) + orbiter radius (5.6) = 14.6 or the
          // sphere meshes visibly overlap ("colliding with its sun") — 20-28
          // is the tightest range that stays clear of that with real margin.
          orbitRadius: 20 + Math.random() * 8,
          parents: [], children: [], linkCount: 0, isHub: false,
          updatedAt: updatedAt || 0,
          dragged: false, spawnProgress: 1,
        })
      }
      for (const nb of notebooks)      addNode(nb.id, nb.title, 'notebook',   nb.updatedAt)
      for (const b  of library)        addNode(b.id,  b.title,  b.type === 'audio' ? 'audio' : 'book', b.updatedAt)
      for (const sb of sketchbooks)    addNode(sb.id, sb.title, 'sketchbook', sb.updatedAt)
      for (const fd of flashcardDecks) addNode(fd.id, fd.title, 'flashcard',  fd.updatedAt)

      for (const nb of notebooks) {
        const node = nodesMap.get(nb.id)
        if (node && nb.tags?.length) node.tags = nb.tags.map(t => t.toLowerCase())
      }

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

      for (const col of collections) {
        const members = col.items.filter(id => nodesMap.has(id))
        if (members.length < 2) continue
        const pairs = members.length <= 8
          ? members.flatMap((a, i) => members.slice(i + 1).map(b => [a, b]))
          : members.map((id, i) => [id, members[(i + 1) % members.length]])
        for (const [fromId, toId] of pairs) {
          if (!edges.some(e => (e.fromId === fromId && e.toId === toId) || (e.fromId === toId && e.toId === fromId))) {
            edges.push({ fromId, toId, isWeak: true, color: col.color || null })
          }
        }
      }

      if (cancelled) return

      for (const node of nodesMap.values()) {
        node.linkCount = node.parents.length + node.children.length
        node.isHub = node.parents.length === 0 && node.children.length >= 2
      }
      for (const node of nodesMap.values()) {
        if (node.linkCount >= 4) node.isHub = true
      }

      // Collections read as a moving cluster, not a frozen constellation of
      // springs holding still — one member of each collection (the
      // "anchor") stays a normal free-floating stray node in the macro
      // layer (so the cluster as a whole still gets pushed around by
      // repulsion/type-attraction like anything else); every other member
      // orbits that anchor's live position, each on its OWN random 3D axis
      // — the same swarm mechanic a hub's children use — so they surround
      // it as a cluster in real volume instead of tracing one shared flat
      // ring (a single shared axis reads as a disk/rings-of-Saturn, which
      // isn't the goal here). Real relationships (linkCount>0) always take
      // priority — a node already orbiting a wikilink parent never also
      // joins a collection cluster.
      const usedInBelt = new Set()
      for (const col of collections) {
        const eligible = col.items
          .map(id => nodesMap.get(id))
          .filter(n => n && n.linkCount === 0 && !usedInBelt.has(n.id))
        if (eligible.length < 2) continue
        const [anchor, ...followers] = eligible
        usedInBelt.add(anchor.id)
        anchor.collectionName = col.name
        anchor.collectionColor = col.color || null
        followers.forEach(node => {
          usedInBelt.add(node.id)
          node.beltAnchorId = anchor.id
          node.collectionName = col.name
          node.collectionColor = col.color || null
          // orbitAxis/orbitPhase stay this node's own random values from
          // creation — only the radius changes, to the tighter collection
          // distance rather than the wider hub-orbit one.
          node.orbitRadius = BELT_RADIUS_BASE + Math.sqrt(followers.length) * 4
        })
      }

      // Warm-start the force simulation synchronously (no rendering, pure
      // math) so the graph opens already clustered by relationship instead
      // of animating in from a random scatter — and so the initial camera
      // auto-frame measures the settled layout, not the starting jitter.
      const allNodesArr = [...nodesMap.values()]
      for (let i = 0; i < allNodesArr.length; i++) {
        allNodesArr[i].vx = 0; allNodesArr[i].vy = 0; allNodesArr[i].vz = 0
      }
      for (let step = 0; step < 180; step++) {
        stepMacro(allNodesArr, edges, WARMSTART_SETTINGS)
        applyOrbits(allNodesArr, WARMSTART_SETTINGS)
      }

      const sim = simRef.current
      sim.edges = edges
      sim.clock = 0
      allNodesRef.current = [...nodesMap.values()]

      const tagSet = new Set()
      for (const node of nodesMap.values()) {
        node.tags?.forEach(t => tagSet.add(t))
      }
      setAllTags([...tagSet].sort())
      setNodeCount(nodesMap.size)
      setEdgeCount(edges.length)
      setLoading(false)

      sim.nodes = [...nodesMap.values()].map(n => ({ ...n, spawnProgress: 1 }))
    }
    buildGraph()
    return () => { cancelled = true }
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
      if (filterSearch.trim() && !(n.title || '').toLowerCase().includes(filterSearch.trim().toLowerCase())) return false
      if (filterLinked === 'linked'   && n.linkCount === 0) return false
      if (filterLinked === 'unlinked' && n.linkCount >  0) return false
      return true
    })
    simRef.current.nodes = filtered
    simRef.current.selected = null
    setFocusedNode(null)
  }, [filterTypes, filterCollection, filterTags, filterSearch, filterLinked])

  function openNode(node) {
    const s = useAppStore.getState()
    if (node.type === 'notebook') {
      const nb = s.notebooks.find(n => n.id === node.id); if (!nb) return
      if (paneTabId) { s.updateTab?.(paneTabId, { view: 'notebook', activeNotebook: nb }); s.setView('notebook') }
      else s.navigate({ view: 'notebook', activeNotebook: nb })
    } else if (node.type === 'book' || node.type === 'audio') {
      const b = s.library.find(x => x.id === node.id); if (!b) return
      if (b.type === 'audio') {
        if (paneTabId) { s.updateTab?.(paneTabId, { view: 'audioplayer', activeAudioBook: b }); s.setView('audioplayer') }
        else s.navigate({ view: 'audioplayer', activeAudioBook: b })
      } else {
        if (paneTabId) { s.updateTab?.(paneTabId, { view: 'reader', activeBook: b }); s.setView('reader') }
        else s.navigate({ view: 'reader', activeBook: b })
      }
    } else if (node.type === 'sketchbook') {
      const sb = s.sketchbooks.find(x => x.id === node.id); if (!sb) return
      if (paneTabId) { s.updateTab?.(paneTabId, { view: 'sketchbook', activeSketchbook: sb }); s.setView('sketchbook') }
      else s.navigate({ view: 'sketchbook', activeSketchbook: sb })
    } else if (node.type === 'flashcard') {
      const fd = s.flashcardDecks.find(x => x.id === node.id); if (!fd) return
      if (paneTabId) { s.updateTab?.(paneTabId, { view: 'flashcards', activeFlashcardDeck: fd }); s.setView('flashcards') }
      else s.navigate({ view: 'flashcards', activeFlashcardDeck: fd })
    }
  }

  function focusNode(node) {
    simRef.current.selected = node.id
    setFocusedNode(node)
  }

  useEffect(() => {
    function onKey(e) {
      if (e.key === 'Escape') { simRef.current.selected = null; setFocusedNode(null) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const hasActiveFilters = filterTypes.size < ALL_TYPES.length || filterCollection || filterTags.size > 0 || filterSearch.trim() || filterLinked !== 'all'

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--bg)', userSelect: 'none' }}>
      <QuickAccess>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button onClick={() => resetRef.current()} style={{ ...headerBtn(), padding: '0 8px' }} title="Reset camera">
            <RotateCcw size={13} strokeWidth={1.5} />
          </button>
          <button ref={settingsBtnRef} onClick={() => setSettingsOpen(o => !o)} style={{ ...headerBtn(settingsOpen), padding: '0 8px' }} title="Nebuli 3D settings">
            <Settings size={13} strokeWidth={1.3} />
          </button>

          {/* BUG FIXED HERE ("keep the 2d/3d/tags segments visible on both
              the 2d and 3d views, ordered 2d · 3d · tags"): this used to be
              a single "back to 2D" button with no Tags option — a guest
              already in 3D had no way to reach Tags short of switching to
              2D first. Now the identical 3-segment set GraphView.jsx's own
              control shows, same order/icons/labels; '3d' here is the
              selected segment (this IS the 3D view) instead of GraphView's
              own momentary '3d' action. Tags navigates to the 2D view (the
              only place the Tags heatmap panel actually renders — see this
              file's own header on why 3D doesn't duplicate it) with
              `pendingGraphTab` set first, so it lands straight on the Tags
              tab instead of resetting to 2D's default view — "opens the
              same panel from either view." */}
          <SegmentedControl
            value="3d"
            onChange={v => {
              if (v === '3d') return // already here
              if (v === 'tags') useAppStore.setState({ pendingGraphTab: 'tags' })
              if (paneTabId) useAppStore.getState().updateTab?.(paneTabId, { view: 'graph' })
              else useAppStore.getState().navigate({ view: 'graph' })
            }}
            options={[
              { value:'2d', label:'Switch to 2D graph', icon:(
                <Share2 size={14} strokeWidth={1.4} />
              )},
              { value:'3d', label:'3D', icon:(
                <Box size={14} strokeWidth={1.4} />
              )},
              { value:'tags', label:'Tags', icon:(
                <Tag size={14} strokeWidth={1.4} />
              )},
            ]} />
        </div>
      </QuickAccess>

      <div style={{ flex: 1, position: 'relative', overflow: 'hidden', background: 'var(--bg)' }}>
        {!loading && (
          <Canvas
            camera={{ position: [0, 25, 130], fov: 55, near: 1, far: 4000 }}
            gl={{ antialias: true, alpha: true }}
            style={{ position: 'absolute', inset: 0 }}
          >
            <Suspense fallback={null}>
              <SceneContent
                simRef={simRef}
                settingsRef={settingsRef}
                onHoverChange={() => forceTick(t => t + 1)}
                onFocus={focusNode}
                onOpen={openNode}
                onDeselect={() => { simRef.current.selected = null; setFocusedNode(null) }}
                resetRef={resetRef}
              />
            </Suspense>
          </Canvas>
        )}

        {loading && (
          <div style={{
            position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column',
            alignItems: 'center', justifyContent: 'center', gap: 14,
            background: 'rgba(0,0,0,0.18)', pointerEvents: 'none',
          }}>
            <div style={{
              width: 32, height: 32, borderRadius: '50%',
              border: '2px solid var(--border)', borderTopColor: 'var(--accent)',
              animation: 'spin 0.9s linear infinite',
            }} />
            <span style={{ fontSize: 13, color: 'var(--textDim)' }}>Building knowledge graph…</span>
            <style>{`@keyframes spin { to { transform: rotate(360deg) } }`}</style>
          </div>
        )}

        {!loading && (
          <div style={{ position: 'absolute', bottom: 14, left: 14, maxWidth: 300 }}>
            {focusedNode ? (
              <NodeInfoPanel
                node={focusedNode}
                allNodes={simRef.current.nodes}
                onOpen={() => openNode(focusedNode)}
                onUnpin={() => {
                  const n = simRef.current.nodes.find(x => x.id === focusedNode.id)
                  if (n) n.pinned = false
                }}
                onClose={() => { simRef.current.selected = null; setFocusedNode(null) }}
              />
            ) : (
              <div style={{
                background: 'var(--surface)', border: 'none',
                borderRadius: 10, padding: '8px 12px', display: 'flex', gap: 10,
                flexWrap: 'wrap', pointerEvents: 'none',
              }}>
                {Object.entries(activePalette()).map(([type, color]) => (
                  <div key={type} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                    <div style={{ width: 8, height: 8, borderRadius: '50%', background: color, flexShrink: 0 }} />
                    <span style={{ fontSize: 10, color: 'var(--textDim)', fontWeight: 500 }}>{TYPE_LABELS[type]}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {!loading && !focusedNode && (
          <div style={{
            position: 'absolute', bottom: 14, right: 14,
            fontSize: 10, color: 'var(--textDim)', textAlign: 'right',
            lineHeight: 1.6, pointerEvents: 'none',
          }}>
            {nodeCount} nodes · {edgeCount} links<br />
            Scroll to zoom · Drag to orbit · Drag node to move · Click to focus
          </div>
        )}

        {settingsOpen && (
          <Nebuli3DSettings
            settings={settings} onChange={applySettings} onClose={() => setSettingsOpen(false)}
            excludeRef={settingsBtnRef}
            filterTypes={filterTypes} filterCollection={filterCollection} filterTags={filterTags}
            filterSearch={filterSearch} filterLinked={filterLinked}
            allTags={allTags} collections={collections}
            onToggleType={type => setFilterTypes(prev => {
              const next = new Set(prev)
              if (next.has(type)) { if (next.size > 1) next.delete(type) } else next.add(type)
              return next
            })}
            onToggleTag={tag => setFilterTags(prev => {
              const next = new Set(prev)
              if (next.has(tag)) next.delete(tag); else next.add(tag)
              return next
            })}
            onSetCollection={setFilterCollection}
            onSetSearch={setFilterSearch}
            onSetLinked={setFilterLinked}
            onClearFilters={() => {
              setFilterTypes(new Set(ALL_TYPES)); setFilterCollection(null)
              setFilterTags(new Set()); setFilterSearch(''); setFilterLinked('all')
            }}
            hasActiveFilters={hasActiveFilters}
          />
        )}
      </div>
    </div>
  )
}

// ── Scene: owns the R3F render loop, camera controls, and pointer logic ──────
function SceneContent({ simRef, settingsRef, onHoverChange, onFocus, onOpen, onDeselect, resetRef }) {
  const { camera, gl, raycaster, pointer } = useThree()
  const controlsRef = useRef(null)
  const dragPlane   = useRef(new THREE.Plane())
  const dragPoint   = useRef(new THREE.Vector3())
  const meshRefs    = useRef(new Map())   // node id → mesh ref
  const groupRef    = useRef(null)

  // Frame the camera to fit whatever nodes currently exist — the force
  // simulation's settled spread varies with node/edge count, so a fixed
  // camera pose doesn't reliably fit it. Compute an actual bounding sphere.
  const frameToFit = useCallback(() => {
    const nodes = simRef.current.nodes
    const controls = controlsRef.current
    if (!controls) return
    if (nodes.length === 0) {
      camera.position.set(0, 25, 130)
      controls.target.set(0, 0, 0)
      controls.update()
      return
    }
    let cx = 0, cy = 0, cz = 0
    for (const n of nodes) { cx += n.x; cy += n.y; cz += n.z }
    cx /= nodes.length; cy /= nodes.length; cz /= nodes.length
    let maxR = 1
    for (const n of nodes) {
      const d = Math.hypot(n.x - cx, n.y - cy, n.z - cz)
      if (d > maxR) maxR = d
    }
    const fovRad = (camera.fov * Math.PI) / 180
    const dist   = Math.max((maxR / Math.sin(fovRad / 2)) * 1.35, 40)
    const dir    = new THREE.Vector3(0.4, 0.55, 1).normalize()
    camera.position.set(cx + dir.x * dist, cy + dir.y * dist, cz + dir.z * dist)
    controls.target.set(cx, cy, cz)
    // OrbitControls owns the camera via its own internal spherical state —
    // setting camera.position/target only sticks once .update() re-derives
    // that state from the new position/target we just wrote.
    controls.update()
  }, [camera, simRef])

  // Auto-frame once real mesh positions exist — doing this in a mount effect
  // raced the first commit (meshRefs weren't attached / OrbitControls hadn't
  // finished its own first update yet), so it's a one-shot flag inside the
  // frame loop instead: fires on the first tick, after everything is live.
  const framedOnceRef = useRef(false)
  useEffect(() => { resetRef.current = frameToFit }, [frameToFit, resetRef])

  // NOTE: no theme-color polling here (unlike the 2D GraphView, which reads
  // getComputedStyle every frame inside its own already-running render
  // loop — cheap, since that loop runs regardless). This view's node/edge
  // colors are NOT currently re-derived from CSS theme variables at all
  // (see NodeMesh/EdgesLayer — colors come from cfg/node data, not
  // getComputedStyle), so a light/dark theme toggle doesn't repaint the 3D
  // scene live yet. A `themeTick` state + 500ms setInterval used to live
  // here to force a re-render on an assumed-future theme hookup that was
  // never actually wired up — pure wasted re-renders with no effect,
  // removed. Wiring live theme colors into the Three.js materials (mirroring
  // 2D's ACTIVE_COLORS swap) is real follow-up work, not a one-line fix.

  // Node pointer interaction (drag-to-move / click-to-focus / hover)
  const onNodePointerDown = useCallback((e, node) => {
    e.stopPropagation()
    if (e.button !== 0) return
    const sim = simRef.current
    sim.dragNode = node.id
    node.dragged = true
    if (controlsRef.current) controlsRef.current.enabled = false
    // Drag plane faces the camera, passing through the node's current position
    const normal = new THREE.Vector3()
    camera.getWorldDirection(normal)
    dragPlane.current.setFromNormalAndCoplanarPoint(normal, new THREE.Vector3(node.x, node.y, node.z))
    node._dragStart = { x: node.x, y: node.y, z: node.z }
  }, [camera, simRef])

  const onPointerMove = useCallback(() => {
    const sim = simRef.current
    if (sim.dragNode == null) return
    const node = sim.nodes.find(n => n.id === sim.dragNode)
    if (!node) return
    raycaster.setFromCamera(pointer, camera)
    if (raycaster.ray.intersectPlane(dragPlane.current, dragPoint.current)) {
      node.x = dragPoint.current.x
      node.y = dragPoint.current.y
      node.z = dragPoint.current.z
    }
  }, [camera, pointer, raycaster, simRef])

  const onPointerUp = useCallback(() => {
    const sim = simRef.current
    if (sim.dragNode == null) return
    const node = sim.nodes.find(n => n.id === sim.dragNode)
    if (node) {
      node.dragged = false
      node.vx = 0; node.vy = 0; node.vz = 0
      const start = node._dragStart
      const moved = start ? Math.hypot(node.x - start.x, node.y - start.y, node.z - start.z) : 999
      // A deliberate drag (not just a click) fixes the node in place — the
      // force sim leaves it alone from here; "Unpin" in the info panel
      // releases it back into the simulation.
      if (moved > 3) node.pinned = true
    }
    sim.dragNode = null
    if (controlsRef.current) controlsRef.current.enabled = true
  }, [simRef])

  useEffect(() => {
    const el = gl.domElement
    el.addEventListener('pointermove', onPointerMove)
    el.addEventListener('pointerup', onPointerUp)
    el.addEventListener('pointerleave', onPointerUp)
    return () => {
      el.removeEventListener('pointermove', onPointerMove)
      el.removeEventListener('pointerup', onPointerUp)
      el.removeEventListener('pointerleave', onPointerUp)
    }
  }, [gl, onPointerMove, onPointerUp])

  // ── Per-frame simulation update (macro force layer + orbital micro layer) ──
  useFrame(() => {
    const sim = simRef.current
    const cfg = settingsRef.current
    sim.clock += 1

    stepMacro(sim.nodes, sim.edges, cfg)
    applyOrbits(sim.nodes, cfg)

    // Push positions into meshes (imperative — no React re-render per frame)
    for (const node of sim.nodes) {
      const ref = meshRefs.current.get(node.id)
      if (ref?.current) ref.current.position.set(node.x, node.y, node.z)
    }

    if (!framedOnceRef.current) { framedOnceRef.current = true; frameToFit() }

    // Camera focus follow
    if (sim.selected && controlsRef.current) {
      const node = sim.nodes.find(n => n.id === sim.selected)
      if (node) {
        controlsRef.current.target.lerp(new THREE.Vector3(node.x, node.y, node.z), 0.08)
        controlsRef.current.update()
      }
    }

    if (cfg.autoRotate && controlsRef.current) {
      controlsRef.current.autoRotate = true
      controlsRef.current.autoRotateSpeed = 0.6
    } else if (controlsRef.current) {
      controlsRef.current.autoRotate = false
    }
  })

  const palette = isThemeDark() ? NODE_COLORS : LIGHT_NODE_COLORS
  const sim = simRef.current
  const cfg = settingsRef.current

  return (
    <>
      <ambientLight intensity={0.7} />
      <pointLight position={[100, 150, 100]} intensity={0.6} />

      <OrbitControls
        ref={controlsRef}
        enablePan enableZoom enableRotate
        dampingFactor={0.12} enableDamping
        minDistance={8} maxDistance={2000}
      />

      <group ref={groupRef}>
        {settingsRef.current.showEdges && (
          <EdgesLayer simRef={simRef} settingsRef={settingsRef} />
        )}

        {sim.nodes.map(node => (
          <NodeMesh
            key={node.id}
            node={node}
            color={palette[node.type] || '#888'}
            simRef={simRef}
            settingsRef={settingsRef}
            meshRefs={meshRefs}
            onPointerDownNode={onNodePointerDown}
            onHoverChange={onHoverChange}
            onClick={() => {
              if (node.id === sim.selected) onOpen(node)
              else onFocus(node)
            }}
          />
        ))}
      </group>

      {/* Background click deselects */}
      <mesh position={[0, 0, -1500]} onClick={onDeselect}>
        <planeGeometry args={[8000, 8000]} />
        <meshBasicMaterial visible={false} />
      </mesh>

      {cfg.glowEnabled && isThemeDark() && (
        <EffectComposer multisampling={0}>
          <Bloom mipmapBlur luminanceThreshold={0.55} luminanceSmoothing={0.2} intensity={0.9} />
        </EffectComposer>
      )}
    </>
  )
}

// Labels follow the theme: text colour, outlined in the page colour.
function themeVar(name, fallback) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback
}

function NodeMesh({ node, color, simRef, settingsRef, meshRefs, onPointerDownNode, onHoverChange, onClick }) {
  const ref = useRef(null)
  useEffect(() => {
    meshRefs.current.set(node.id, ref)
    return () => meshRefs.current.delete(node.id)
  }, [node.id, meshRefs])

  const [hovered, setHovered] = useState(false)
  const sim = simRef.current
  const cfg = settingsRef.current
  const isSelected = sim.selected === node.id
  const isDimmed   = sim.selected && !isSelected &&
    !(sim.nodes.find(n => n.id === sim.selected)?.parents.includes(node.id)) &&
    !(sim.nodes.find(n => n.id === sim.selected)?.children.includes(node.id))
  const r = nodeRadius(node, cfg.nodeSizeMul)

  const showLabel = isSelected || node.isHub || hovered ||
    (cfg.showLabels === 'always') ||
    (cfg.showLabels === 'linked' && node.linkCount > 0)

  return (
    // Position lives on this group (moved imperatively each frame via
    // meshRefs) — the mesh and label both stay at local-origin offsets so
    // the billboard label tracks the node instead of sitting near world 0.
    <group ref={ref}>
      <mesh
        onPointerDown={e => onPointerDownNode(e, node)}
        onPointerOver={e => { e.stopPropagation(); setHovered(true); sim.hovered = node.id; onHoverChange() }}
        onPointerOut={e => { e.stopPropagation(); setHovered(false); if (sim.hovered === node.id) sim.hovered = null; onHoverChange() }}
        onClick={e => { e.stopPropagation(); onClick() }}
      >
        <sphereGeometry args={[r, node.isHub ? 20 : 12, node.isHub ? 20 : 12]} />
        <meshStandardMaterial
          color={color}
          emissive={color}
          emissiveIntensity={isSelected ? 1.4 : node.isHub ? 0.9 : hovered ? 0.7 : 0.15}
          transparent
          opacity={isDimmed ? 0.15 : 1}
          roughness={0.4}
          metalness={0.1}
        />
      </mesh>
      {showLabel && !isDimmed && (
        <Billboard position={[0, r + 6, 0]}>
          <Text
            fontSize={node.isHub || isSelected ? 7 : 5.5}
            color={isSelected ? color : themeVar('--text', '#1a1a1a')}
            outlineWidth={0.6}
            outlineColor={themeVar('--bg', '#f5f0e8')}
            anchorX="center" anchorY="bottom"
            maxWidth={80}
          >
            {(node.title || '').length > 22 ? node.title.slice(0, 21) + '…' : node.title}
          </Text>
        </Billboard>
      )}
    </group>
  )
}

// Edges drawn as a single BufferGeometry line-segment set, rebuilt each frame
// from live node positions — imperative, like the 2D canvas pass, to avoid
// per-edge React overhead.
// #rrggbb → normalized [r,g,b] floats for a vertex-color buffer attribute.
function hexToRgb01(hex, fallback) {
  const m = typeof hex === 'string' && hex.match(/^#([0-9a-f]{6})$/i)
  if (!m) return fallback
  const n = parseInt(m[1], 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}
const WEAK_EDGE_FALLBACK_RGB = [0.4, 0.4, 0.4]

function EdgesLayer({ simRef, settingsRef }) {
  const strongRef = useRef(null)
  const weakRef   = useRef(null)

  useFrame(() => {
    const sim = simRef.current
    const cfg = settingsRef.current
    const nodesMap = new Map(sim.nodes.map(n => [n.id, n]))

    const strongPts = []
    const weakPts    = []
    const weakColors = []   // collection color per edge, so a cluster's lines read as "the same collection" at a glance
    for (const edge of sim.edges) {
      const from = nodesMap.get(edge.fromId)
      const to   = nodesMap.get(edge.toId)
      if (!from || !to) continue
      if (edge.isWeak) {
        weakPts.push(from.x, from.y, from.z, to.x, to.y, to.z)
        const rgb = hexToRgb01(edge.color, WEAK_EDGE_FALLBACK_RGB)
        weakColors.push(...rgb, ...rgb)
      } else {
        strongPts.push(from.x, from.y, from.z, to.x, to.y, to.z)
      }
    }

    if (strongRef.current) {
      strongRef.current.geometry.setAttribute('position', new THREE.Float32BufferAttribute(strongPts, 3))
      strongRef.current.geometry.attributes.position.needsUpdate = true
      strongRef.current.visible = strongPts.length > 0
    }
    if (weakRef.current) {
      weakRef.current.geometry.setAttribute('position', new THREE.Float32BufferAttribute(weakPts, 3))
      weakRef.current.geometry.setAttribute('color', new THREE.Float32BufferAttribute(weakColors, 3))
      weakRef.current.geometry.attributes.position.needsUpdate = true
      weakRef.current.geometry.attributes.color.needsUpdate = true
      weakRef.current.visible = cfg.showCollectionEdges && weakPts.length > 0
    }
  })

  return (
    <>
      <lineSegments ref={strongRef}>
        <bufferGeometry />
        <lineBasicMaterial color={isThemeDark() ? '#6b7280' : '#9aa1ab'} />
      </lineSegments>
      <lineSegments ref={weakRef}>
        <bufferGeometry />
        <lineBasicMaterial vertexColors transparent opacity={0.4} />
      </lineSegments>
    </>
  )
}

// ── Node info panel (matches 2D panel; no pin/unpin — 3D pins on drag-release only) ──
function NodeChip({ node }) {
  const c = activePalette()[node.type] || '#888'
  const raw = node.title || ''
  const t = raw.length > 18 ? raw.slice(0, 17) + '…' : raw
  return (
    <span style={{
      fontSize: 10, padding: '2px 8px', borderRadius: 20,
      background: `${c}1a`, color: c, fontWeight: 600,
      border: `1px solid ${c}33`, whiteSpace: 'nowrap',
    }}>{t}</span>
  )
}

function NodeInfoPanel({ node, allNodes, onOpen, onUnpin, onClose }) {
  const color      = activePalette()[node.type] || '#888'
  const typeLabel  = TYPE_LABELS[node.type] || node.type
  const totalConns = node.parents.length + node.children.length
  const nodeMap    = new Map(allNodes.map(n => [n.id, n]))
  const parentNodes = node.parents.map(id => nodeMap.get(id)).filter(Boolean)
  const childNodes  = node.children.map(id => nodeMap.get(id)).filter(Boolean)
  const isPinned    = nodeMap.get(node.id)?.pinned ?? false

  // Click-away closes the panel. The R3F canvas manages its own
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
      borderRadius: 14, padding: '14px 16px', width: 260,
      zIndex: 30, animation: 'fadeUp 0.18s ease-out both',
    }}>
      <style>{`@keyframes fadeUp { from { opacity:0; transform:translateY(6px) } to { opacity:1; transform:translateY(0) } }`}</style>
      <div style={{ marginBottom: 10 }}>
        <div style={{ fontSize: 13, fontWeight: 700, color, lineHeight: 1.3, wordBreak: 'break-word' }}>{node.title}</div>
        <div style={{ fontSize: 10, color: 'var(--textDim)', marginTop: 2, fontWeight: 500 }}>
          {typeLabel} · {totalConns} connection{totalConns !== 1 ? 's' : ''}
        </div>
      </div>
      <div style={{ marginBottom: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
        {parentNodes.length > 0 && (
          <div>
            <div style={{ fontSize: 9, fontWeight: 700, color: 'var(--text)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 5 }}>Orbits around</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {parentNodes.slice(0, 5).map(n => <NodeChip key={n.id} node={n} />)}
              {parentNodes.length > 5 && <span style={{ fontSize: 10, color: 'var(--textDim)', alignSelf: 'center' }}>+{parentNodes.length - 5} more</span>}
            </div>
          </div>
        )}
        {childNodes.length > 0 && (
          <div>
            <div style={{ fontSize: 9, fontWeight: 700, color: 'var(--text)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 5 }}>Orbited by</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {childNodes.slice(0, 5).map(n => <NodeChip key={n.id} node={n} />)}
              {childNodes.length > 5 && <span style={{ fontSize: 10, color: 'var(--textDim)', alignSelf: 'center' }}>+{childNodes.length - 5} more</span>}
            </div>
          </div>
        )}
        {parentNodes.length === 0 && childNodes.length === 0 && !node.collectionName && (
          <div style={{ fontSize: 11, color: 'var(--textDim)', fontStyle: 'italic' }}>Unlinked</div>
        )}
        {node.collectionName && (
          <div>
            <div style={{ fontSize: 9, fontWeight: 700, color: 'var(--text)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 5 }}>Collection</div>
            <span style={{ fontSize: 11, fontWeight: 600, color: node.collectionColor || 'var(--textDim)' }}>
              {node.collectionName}
            </span>
          </div>
        )}
      </div>
      <div style={{ display: 'flex', gap: 6 }}>
        <button onClick={onOpen} style={{
          flex: 1, padding: '7px 0', fontSize: 11, fontWeight: 700,
          background: color, border: 'none', borderRadius: 8, cursor: 'pointer',
          fontFamily: 'inherit', color: '#fff', letterSpacing: '0.02em', boxShadow: `0 2px 8px ${color}55`,
        }}>Open</button>
        {isPinned && (
          <button onClick={onUnpin} title="Release this node back into the simulation" style={{
            padding: '7px 10px', fontSize: 11, fontWeight: 600,
            background: 'none', border: '1px solid var(--border)', borderRadius: 8,
            cursor: 'pointer', fontFamily: 'inherit', color: 'var(--textDim)', whiteSpace: 'nowrap',
          }}>Unpin</button>
        )}
      </div>
    </div>
  )
}

// ── Settings panel (same layout/patterns as 2D Nebuli settings) ──────────────
function SettingsSection({ label, children }) {
  return (
    <div style={{ marginBottom: 18 }}>
      <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--text)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 8, paddingBottom: 5, borderBottom: '1px solid var(--border)' }}>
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
        <span style={{ fontSize: 11, color: 'var(--accent)', fontWeight: 600, minWidth: 38, textAlign: 'right' }}>{display ? display(value) : value}</span>
      </div>
      <Slider min={min} max={max} step={step} value={value} onChange={onChange} style={{ width: '100%' }} />
    </div>
  )
}
function ToggleRow({ label, value, onChange }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
      <span style={{ fontSize: 11, color: 'var(--text)', fontWeight: 500 }}>{label}</span>
      <Toggle on={!!value} onChange={onChange} />
    </div>
  )
}

function Nebuli3DSettings({
  settings, onChange, onClose, excludeRef,
  filterTypes, filterCollection, filterTags, filterSearch, filterLinked,
  allTags, collections,
  onToggleType, onToggleTag, onSetCollection, onSetSearch, onSetLinked, onClearFilters,
  hasActiveFilters,
}) {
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
      position: 'absolute', top: 0, right: 0, bottom: 0, width: 272,
      background: 'color-mix(in srgb, var(--surfaceAlt) 78%, transparent)',
      backdropFilter: 'blur(14px)', WebkitBackdropFilter: 'blur(14px)',
      border: 'none', borderRight: 'none',
      borderRadius: '14px 0 0 14px',
      display: 'flex', flexDirection: 'column', zIndex: 20,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 14px', height: 44, borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
        <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)', letterSpacing: '0.03em' }}>Nebuli 3D Settings</span>
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: '10px 14px 20px' }}>
        <SettingsSection label="Simulation">
          <SliderRow label="Orbit Speed" value={settings.orbitSpeed} min={0} max={3} step={0.05} display={v => `${v.toFixed(2)}×`} onChange={v => onChange({ orbitSpeed: v })} />
          <SliderRow label="Smoothness" value={settings.lerpRate} min={0.05} max={2} step={0.05} display={v => `${v.toFixed(2)}×`} onChange={v => onChange({ lerpRate: v })} />
          <SliderRow label="Orbit Radius" value={settings.orbitRadiusMul} min={0.3} max={2.5} step={0.05} display={v => `${v.toFixed(2)}×`} onChange={v => onChange({ orbitRadiusMul: v })} />
          <SliderRow label="Cluster Spacing" value={settings.clusterSpacing} min={5} max={40} step={1} display={v => `${v}u`} onChange={v => onChange({ clusterSpacing: v })} />
          <ToggleRow label="Auto-rotate camera" value={settings.autoRotate} onChange={v => onChange({ autoRotate: v })} />
        </SettingsSection>

        <SettingsSection label="Visuals">
          <SliderRow label="Node Size" value={settings.nodeSizeMul} min={0.4} max={2.5} step={0.05} display={v => `${v.toFixed(2)}×`} onChange={v => onChange({ nodeSizeMul: v })} />
          <ToggleRow label="Show Edges" value={settings.showEdges} onChange={v => onChange({ showEdges: v })} />
          <ToggleRow label="Collection Bonds" value={settings.showCollectionEdges} onChange={v => onChange({ showCollectionEdges: v })} />
          <ToggleRow label="Bloom Glow" value={settings.glowEnabled} onChange={v => onChange({ glowEnabled: v })} />
        </SettingsSection>

        <SettingsSection label="Labels">
          {[['always', 'Always'], ['linked', 'Linked & hovered'], ['hovered', 'Hovered only']].map(([k, l]) => (
            <button key={k} onClick={() => onChange({ showLabels: k })} style={{
              width: '100%', textAlign: 'left', padding: '6px 10px', marginBottom: 3,
              background: settings.showLabels === k ? 'color-mix(in srgb, var(--accent) 18%, transparent)' : 'var(--surfaceAlt)',
              border: `1px solid ${settings.showLabels === k ? 'var(--accent)' : 'var(--border)'}`,
              borderRadius: 7, cursor: 'pointer', fontFamily: 'inherit',
              fontSize: 11, fontWeight: settings.showLabels === k ? 600 : 400,
              color: settings.showLabels === k ? 'var(--accent)' : 'var(--textDim)',
            }}>{l}</button>
          ))}
        </SettingsSection>

        <SettingsSection label="Filters">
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
                    background: active ? `${color}22` : 'none', color: active ? color : 'var(--textDim)',
                    display: 'flex', alignItems: 'center', gap: 4, fontFamily: 'inherit',
                  }}>
                    <div style={{ width: 6, height: 6, borderRadius: '50%', background: active ? color : 'var(--border)', flexShrink: 0 }} />
                    {TYPE_LABELS[type]}
                  </button>
                )
              })}
            </div>
          </div>

          <div style={{ marginBottom: 10 }}>
            <span style={{ fontSize: 11, color: 'var(--text)', fontWeight: 500, display: 'block', marginBottom: 6 }}>Connections</span>
            <div style={{ display: 'flex', gap: 3 }}>
              {[['all', 'All'], ['linked', 'Linked only'], ['unlinked', 'Unlinked only']].map(([k, l]) => (
                <button key={k} onClick={() => onSetLinked(k)} style={{
                  flex: 1, padding: '5px 0', fontSize: 10, fontWeight: 600, cursor: 'pointer',
                  borderRadius: 6, border: '1px solid', borderColor: filterLinked === k ? 'var(--accent)' : 'var(--border)',
                  background: filterLinked === k ? 'color-mix(in srgb, var(--accent) 18%, transparent)' : 'none',
                  color: filterLinked === k ? 'var(--accent)' : 'var(--textDim)', fontFamily: 'inherit',
                }}>{l}</button>
              ))}
            </div>
          </div>

          <div style={{ marginBottom: 10 }}>
            <span style={{ fontSize: 11, color: 'var(--text)', fontWeight: 500, display: 'block', marginBottom: 6 }}>Search</span>
            <input type="text" placeholder="Filter by name…" value={filterSearch} onChange={e => onSetSearch(e.target.value)}
              style={{ width: '100%', height: 28, padding: '0 8px', fontSize: 11, boxSizing: 'border-box', background: 'var(--surfaceAlt)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', outline: 'none', fontFamily: 'inherit' }} />
          </div>

          {collections.length > 0 && (
            <div style={{ marginBottom: 10 }}>
              <span style={{ fontSize: 11, color: 'var(--text)', fontWeight: 500, display: 'block', marginBottom: 6 }}>Collection</span>
              <Select value={filterCollection || ''} onChange={v => onSetCollection(v || null)}
                style={{ width: '100%', fontSize: 11, boxSizing: 'border-box', color: filterCollection ? 'var(--accent)' : 'var(--text)' }}>
                <option value="">All Collections</option>
                {collections.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </div>
          )}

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
                      color: active ? 'var(--accent)' : 'var(--textDim)', fontFamily: 'inherit',
                    }}>#{tag}</button>
                  )
                })}
              </div>
            </div>
          )}

          {hasActiveFilters && (
            <button onClick={onClearFilters} style={{
              marginTop: 4, width: '100%', padding: '6px 0', fontSize: 10, fontWeight: 600,
              background: 'none', border: '1px solid var(--accent)', borderRadius: 6,
              cursor: 'pointer', fontFamily: 'inherit', color: 'var(--accent)',
            }}>Clear Filters</button>
          )}
        </SettingsSection>

        <button onClick={() => onChange({ ...DEFAULT_SETTINGS })} style={{
          marginTop: 6, width: '100%', padding: '7px 0', fontSize: 11, fontWeight: 600,
          background: 'none', border: '1px solid var(--border)', borderRadius: 8,
          cursor: 'pointer', fontFamily: 'inherit', color: 'var(--textDim)',
        }}>Reset to Defaults</button>
      </div>
    </div>
  )
}
