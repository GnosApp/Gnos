import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@/styles/global.css'
import useAppStore from '@/store/useAppStore'
import { applyCachedTheme } from '@/lib/themes'
window.__appStore = useAppStore

// Paint the last-used theme synchronously, before React mounts, so the first
// frame already shows the chosen theme instead of flashing default dark.
applyCachedTheme()

// Secondary windows (quick note popup, settings, profile) run the same bundle —
// the Tauri window label picks which root component mounts.
let windowLabel = 'main'
try {
  windowLabel = window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label || 'main'
} catch { /* browser dev — treat as main */ }

const root = createRoot(document.getElementById('root'))

// Each root is a dynamic import so a window only downloads/parses its own chunk.
// The main App drags in the entire heavy dep tree (Excalidraw, CodeMirror,
// mermaid, KaTeX…); statically importing it here meant the lightweight
// quicknote/settings/profile windows paid to parse all of it before first
// paint — the reason the profile window felt slow to open. Branching on the
// window label BEFORE importing keeps those windows off App's chunk entirely.
// Dev-only Stage-2 proof rigs (PLAN_CONCURRENCY.md §6 step 6) — not linked
// from any UI, opted into via a URL param. Routed here rather than as an
// early-return inside App()'s render body: window.location.search is fixed
// for the life of a mounted root in this SPA (no client-side routing ever
// changes it), so the two outcomes never actually disagree on hook count in
// practice — but branching here instead sidesteps the question entirely.
// Remove once step 6 is retired.
const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null
const yjsProof = params?.get('yjsProof') === '1'
const yjsRelay = params?.get('yjsRelay') === '1'

async function mount() {
  let Root
  if (yjsProof) {
    ({ default: Root } = await import('@/dev/YjsProofHarness'))
  } else if (yjsRelay) {
    ({ default: Root } = await import('@/dev/YjsRelayHarness'))
  } else if (windowLabel === 'quicknote') {
    ({ default: Root } = await import('@/views/QuickNoteView'))
  } else if (windowLabel === 'settings') {
    ({ default: Root } = await import('@/views/SettingsWindowView'))
  } else if (windowLabel === 'profile') {
    ({ default: Root } = await import('@/views/ProfileWindowView'))
  } else if (windowLabel === 'quickview') {
    ({ default: Root } = await import('@/views/QuickViewWindow'))
  } else {
    // Excalidraw styles are only needed by the main app's sketchbook view.
    await import('@excalidraw/excalidraw/index.css')
    ;({ default: Root } = await import('./App.jsx'))
  }
  const { IconDefaults } = await import('@/components/icons')
  root.render(
    <StrictMode>
      <IconDefaults>
        <Root />
      </IconDefaults>
    </StrictMode>,
  )
}

mount()
