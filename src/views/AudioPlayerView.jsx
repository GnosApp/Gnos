import { useEffect, useRef, useState } from 'react'
import useAppStore from '@/store/useAppStore'
import { useIsActiveTab } from '@/lib/useIsActiveTab'
import { loadAudioChapter, loadSingleAudioData, addReadingMinutes } from '@/lib/storage'
import { coverBackground } from '@/lib/utils'
import QuickAccess from '@/components/QuickAccess'
import { Slider } from '@/components/Controls'
import { TITLEBAR_H } from '@/App'
import { getGlobalAudio, getAudioTrack, setAudioTrack, saveAudioPosition } from '@/lib/globalAudio'
import { useEscape } from '@/lib/useEscape'
import { useIsMobile } from '@/lib/useIsMobile'
import { BookHeadphones, CircleAlert, Gauge, List, Moon, Pause, Play, RotateCcw, RotateCw, SkipBack, SkipForward, Volume2 } from 'lucide-react'

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]

const fmt = (s) => {
  if (!isFinite(s) || s < 0) return '0:00'
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60)
  return h > 0
    ? `${h}:${String(m).padStart(2,'0')}:${String(sec).padStart(2,'0')}`
    : `${m}:${String(sec).padStart(2,'0')}`
}

export default function AudioPlayerView() {
  const book    = useAppStore(s => s.activeAudioBook)
  const isActive = useIsActiveTab()

  const audioRef    = useRef(getGlobalAudio())
  const chapCacheRef = useRef({})

  const [chapIdx,   setChapIdx]   = useState(0)
  const [speed,     setSpeed]     = useState(() => useAppStore.getState().defaultPlaybackSpeed || 1)
  const [playing,   setPlaying]   = useState(false)
  const [progress,  setProgress]  = useState(0)   // 0–1
  const [timeCur,   setTimeCur]   = useState('0:00')
  const [timeDur,   setTimeDur]   = useState('0:00')
  const [volume,    setVolume]    = useState(1)
  const [audioError, setAudioError] = useState(null)
  const [showSettings, setShowSettings] = useState(false)
  const isMobile = useIsMobile()
  const [chapOpen, setChapOpen] = useState(() => !isMobile && (book?.audioChapters?.length || 0) > 1)

  const chapIdxRef = useRef(0)
  const speedRef    = useRef(speed)
  const loadToken   = useRef(0)
  const chapPanelRef = useRef(null)
  const chapToggleRef = useRef(null)
  chapIdxRef.current = chapIdx
  speedRef.current   = speed

  const chaps = book?.audioChapters
  const isMulti = chaps && chaps.length > 1

  // ── Load chapter ───────────────────────────────────────────────────────────
  useEffect(() => {
    if (!book) return
    // Revoke any Blob URLs created for the previous book to free memory
    for (const src of Object.values(chapCacheRef.current)) {
      if (typeof src === 'string' && src.startsWith('blob:')) {
        try { URL.revokeObjectURL(src) } catch { /* ignore */ }
      }
    }
    chapCacheRef.current = {}
    setChapOpen(!isMobile && (book.audioChapters?.length || 0) > 1)

    // Coming back to the book that is already loaded: carry on, don't restart it.
    const audio = audioRef.current
    const track = getAudioTrack()
    if (track?.id === book.id && audio.src) {
      setChapIdx(track.chapter)
      chapIdxRef.current = track.chapter
      setSpeed(audio.playbackRate)
      speedRef.current = audio.playbackRate
      setPlaying(!audio.paused)
      if (isFinite(audio.duration) && audio.duration) {
        setProgress(audio.currentTime / audio.duration)
        setTimeCur(fmt(audio.currentTime))
        setTimeDur(fmt(audio.duration))
      }
      return
    }

    const st = useAppStore.getState()
    const startSpeed = st.defaultPlaybackSpeed || 1
    speedRef.current = startSpeed
    setSpeed(startSpeed)
    // The open tab holds a copy of the book from when it was opened, so read
    // the position from the library.
    const saved = st.rememberPosition === false ? null : st.library.find(b => b.id === book.id) || book
    const lastIdx = Math.max(0, (book.audioChapters?.length || 1) - 1)
    loadAndPlayChapter(Math.min(saved?.currentChapter || 0, lastIdx), false, saved?.currentPage || 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book?.id])

  async function loadAndPlayChapter(idx, autoplay = true, startAt = 0) {
    const audio = audioRef.current
    const book = useAppStore.getState().activeAudioBook
    if (!audio || !book) return

    const token = ++loadToken.current
    saveAudioPosition()
    setAudioTrack(null)
    audio.pause()
    setPlaying(false)
    setProgress(0)
    setTimeCur('0:00')
    setTimeDur('—')
    setChapIdx(idx)
    chapIdxRef.current = idx

    let src = ''
    const cache = chapCacheRef.current

    if (book.format === 'audiofolder') {
      if (cache[idx]) {
        src = cache[idx]
      } else {
        // Populate from in-memory data first (synchronous)
        if (book.audioChapters?.[idx]?.dataUrl) {
          src = book.audioChapters[idx].dataUrl
          cache[idx] = src
        }
        // Try to upgrade to the persisted version (binary file or legacy data URL)
        try {
          const stored = await loadAudioChapter(book, idx)
          if (stored) {
            const raw = stored.value ?? stored
            let storedSrc = ''
            if (raw instanceof Blob) {
              storedSrc = URL.createObjectURL(raw)
            } else if (typeof raw === 'string') {
              // Could be a bare data URL or JSON-encoded string
              if (raw.startsWith('data:')) {
                storedSrc = raw
              } else {
                try { const p = JSON.parse(raw); storedSrc = typeof p === 'string' ? p : '' } catch { storedSrc = raw }
              }
            }
            if (storedSrc) { src = storedSrc; cache[idx] = src }
          }
        } catch { /* fall through */ }
      }
    } else {
      // Single audio file
      if (cache[0]) {
        src = cache[0]
      } else {
        // Populate synchronously from book object first
        if (book.audioDataUrl) {
          src = book.audioDataUrl
          cache[0] = src
        }
        // Try to upgrade from storage (binary file or legacy data URL)
        try {
          const stored = await loadSingleAudioData(book)
          if (stored) {
            const raw = stored.value ?? stored
            let storedSrc = ''
            if (raw instanceof Blob) {
              storedSrc = URL.createObjectURL(raw)
            } else if (typeof raw === 'string') {
              if (raw.startsWith('data:')) {
                storedSrc = raw
              } else {
                try { const p = JSON.parse(raw); storedSrc = typeof p === 'string' ? p : '' } catch { storedSrc = raw }
              }
            }
            if (storedSrc) { src = storedSrc; cache[0] = src }
          }
        } catch { /* fall through */ }
        if (!src) src = book.audioDataUrl || ''
        if (src) cache[0] = src
      }
    }

    if (token !== loadToken.current) return   // another chapter was picked meanwhile
    if (!src) {
      console.warn('[AudioPlayer] No audio source found for book', book.id)
      setAudioError(true)
      return
    }
    setAudioError(null)

    audio.addEventListener('loadedmetadata', () => {
      if (token !== loadToken.current) return
      // Finished last time — start the chapter again instead of opening at its end.
      if (startAt > 0 && !(audio.duration - startAt < 5)) audio.currentTime = startAt
      setAudioTrack({ id: book.id, chapter: idx })
      saveAudioPosition()
    }, { once: true })
    audio.src = src
    audio.playbackRate = speedRef.current

    // Preload next chapter quietly
    if (book.format === 'audiofolder' && book.audioChapters && idx + 1 < book.audioChapters.length) {
      setTimeout(async () => {
        if (!cache[idx + 1]) {
          try {
            const s = await loadAudioChapter(book, idx + 1)
            if (s) {
              const val = s.value ?? s
              cache[idx + 1] = val instanceof Blob ? URL.createObjectURL(val) : val
            }
          } catch { /* ignore */ }
        }
      }, 5000)
    }

    if (autoplay) {
      audio.play().catch(err => console.warn('[AudioPlayer] play() failed:', err))
    }

    useAppStore.getState().setMiniAudioBook(book)
    useAppStore.getState().setMiniAudioTitle(book.title || '')
  }

  // ── Audio event handlers ───────────────────────────────────────────────────
  useEffect(() => {
    const audio = audioRef.current
    if (!audio) return

    const onTimeUpdate = () => {
      if (!audio.duration || !isFinite(audio.duration)) return
      setProgress(audio.currentTime / audio.duration)
      setTimeCur(fmt(audio.currentTime))
      // Save overall listen progress across all chapters
      const b = useAppStore.getState().activeAudioBook
      if (b?.audioChapters?.length > 1) {
        const totalChaps = b.audioChapters.length
        const chapProgress = (chapIdxRef.current + audio.currentTime / audio.duration) / totalChaps
        useAppStore.getState().updateBook(b.id, { listenProgress: chapProgress })
      } else if (b) {
        useAppStore.getState().updateBook(b.id, { listenProgress: audio.currentTime / audio.duration })
      }
    }
    const onLoaded = () => setTimeDur(fmt(audio.duration))
    const onPlay   = () => { setPlaying(true);  useAppStore.getState().setMiniAudioPlaying(true) }
    const onPause  = () => { setPlaying(false); useAppStore.getState().setMiniAudioPlaying(false) }
    const onEnded  = () => {
      setPlaying(false)
      const b = useAppStore.getState().activeAudioBook
      if (b?.audioChapters && chapIdxRef.current < b.audioChapters.length - 1)
        loadAndPlayChapter(chapIdxRef.current + 1, true)
    }

    audio.addEventListener('timeupdate',    onTimeUpdate)
    audio.addEventListener('loadedmetadata',onLoaded)
    audio.addEventListener('play',          onPlay)
    audio.addEventListener('pause',         onPause)
    audio.addEventListener('ended',         onEnded)
    return () => {
      audio.removeEventListener('timeupdate',    onTimeUpdate)
      audio.removeEventListener('loadedmetadata',onLoaded)
      audio.removeEventListener('play',          onPlay)
      audio.removeEventListener('pause',         onPause)
      audio.removeEventListener('ended',         onEnded)
    }
  }, [])

  // ── Controls ───────────────────────────────────────────────────────────────
  function togglePlay() {
    const audio = audioRef.current
    if (!audio) return

    // Pause is always synchronous — do it immediately
    if (!audio.paused) { audio.pause(); return }

    // Detect un-loaded state: blank src resolves to the page URL in browsers
    const srcIsBlank = !audio.src || audio.src === window.location.href ||
      audio.src === window.location.origin + window.location.pathname ||
      audio.src === window.location.origin + '/'

    if (!srcIsBlank) {
      // Src already set — ensure it's loaded, then play
      if (audio.readyState < 2) {
        // Not yet ready — load then play
        audio.load()
        audio.addEventListener('canplay', () => {
          audio.play().catch(() => loadAndPlayChapter(chapIdxRef.current, true))
        }, { once: true })
        return
      }
      audio.play().catch(() => loadAndPlayChapter(chapIdxRef.current, true))
      return
    }

    // Src is blank — resolve synchronously from cache or book object so
    // audio.play() is called within the same user-gesture stack frame.
    const bk    = useAppStore.getState().activeAudioBook
    const cache = chapCacheRef.current
    const idx   = chapIdxRef.current

    // Helper to extract a playable src string from a raw stored value
    const extractSrc = (raw) => {
      if (!raw) return ''
      if (raw instanceof Blob) return URL.createObjectURL(raw)
      if (typeof raw === 'string') {
        if (raw.startsWith('data:') || raw.startsWith('blob:') || raw.startsWith('http')) return raw
        try { const p = JSON.parse(raw); return typeof p === 'string' ? p : '' } catch { return raw }
      }
      return ''
    }

    const syncSrc = bk?.format === 'audiofolder'
      ? (cache[idx] || extractSrc(bk?.audioChapters?.[idx]?.dataUrl) || '')
      : (cache[0]   || extractSrc(bk?.audioDataUrl) || '')

    if (syncSrc) {
      audio.src = syncSrc
      // Populate cache for future calls
      if (bk?.format === 'audiofolder') { if (!cache[idx]) cache[idx] = syncSrc }
      else { if (!cache[0]) cache[0] = syncSrc }
      audio.playbackRate = speedRef.current
      // play() called synchronously — browser gesture context still alive
      audio.play().catch(err => {
        console.warn('[AudioPlayer] sync play failed, retrying via load:', err)
        loadAndPlayChapter(idx, true)
      })
    } else {
      // Nothing in memory — kick off async load
      loadAndPlayChapter(idx, true)
    }
  }

  function skipBy(sec) {
    const audio = audioRef.current
    if (!audio) return
    audio.currentTime = Math.max(0, Math.min(audio.duration || 0, audio.currentTime + sec))
  }

  function scrubTo(clientX, rect) {
    const audio = audioRef.current
    if (!audio?.duration) return
    const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
    audio.currentTime = pct * audio.duration
  }

  function onProgressPointerDown(e) {
    const track = e.currentTarget
    track.setPointerCapture(e.pointerId)
    scrubTo(e.clientX, track.getBoundingClientRect())
    const onMove = mv => scrubTo(mv.clientX, track.getBoundingClientRect())
    const onUp   = () => { track.removeEventListener('pointermove', onMove); track.removeEventListener('pointerup', onUp) }
    track.addEventListener('pointermove', onMove)
    track.addEventListener('pointerup', onUp)
  }

  function onVolChange(v) {
    setVolume(v)
    if (audioRef.current) audioRef.current.volume = v
  }

  // ── Keyboard shortcuts ─────────────────────────────────────────────────────
  useEffect(() => {
    if (!isActive) return

    const handler = (e) => {
      // Don't steal keys from any text input or contenteditable (e.g. CodeMirror)
      const el = document.activeElement
      const tag = el?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (el?.isContentEditable) return
      if (el?.closest('[contenteditable="true"]')) return

      if (e.key === ' ' || e.code === 'Space') {
        e.preventDefault()
        togglePlay()
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        skipBy(e.shiftKey ? 30 : 10)
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        skipBy(e.shiftKey ? -30 : -10)
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive]) // isActive + togglePlay/skipBy close over refs — intentionally stable

  // ── Listening timer — credits minutes while audio is playing ───────────────
  useEffect(() => {
    if (!playing) return
    const TICK_MS = 60_000
    const interval = setInterval(() => {
      addReadingMinutes(1).catch(() => {})
    }, TICK_MS)
    return () => clearInterval(interval)
  }, [playing])

  useEscape(showSettings, () => setShowSettings(false))
  // ── Close settings on outside click ───────────────────────────────────────
  useEffect(() => {
    if (!showSettings) return
    const h = (e) => {
      if (!e.target.closest('.ap-settings-area')) setShowSettings(false)
    }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [showSettings])

  // ── Close chapters panel on outside click (toggle button excluded, or its
  // own click would immediately reopen what this just closed) ───────────────
  useEffect(() => {
    if (!chapOpen) return
    const h = (e) => {
      // With room to spare the panel sits beside the player and covers nothing,
      // so pressing Play shouldn't put it away.
      if (window.innerWidth >= 900) return
      if (chapPanelRef.current?.contains(e.target)) return
      if (chapToggleRef.current?.contains(e.target)) return
      setChapOpen(false)
    }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [chapOpen])

  // Native "Page Settings…" menu → toggle the audio settings panel
  useEffect(() => {
    const h = (e) => { if (e.detail?.cmd === 'settings') setShowSettings(s => !s) }
    window.addEventListener('gnos:audio-cmd', h)
    return () => window.removeEventListener('gnos:audio-cmd', h)
  }, [])
  const plainCover = coverBackground(book || {})
  const hasCover = !!book?.coverDataUrl

  const chapName = isMulti
    ? (chaps[chapIdx]?.title || `Chapter ${chapIdx + 1}`)
    : ''
  const chapLabel = isMulti
    ? `Chapter ${chapIdx + 1} of ${chaps.length} — ${chapName}`
    : ''

  if (!book) return null

  return (
    <div className="view active" style={{ padding: 0, display: 'flex', flexDirection: 'column' }}>

      {/* ── Header replaced by title bar: chapters + settings in quick access ── */}
      <QuickAccess>
        <button
          ref={chapToggleRef}
          className={`gnos-settings-btn${chapOpen ? ' active' : ''}`}
          title={chapOpen ? 'Hide chapters' : 'Show chapters'}
          onClick={() => setChapOpen(o => !o)}
        >
          <List size={14} strokeWidth={1.7} />
        </button>
        <div className="ap-settings-area" style={{ position: 'relative', flexShrink: 0, display: 'flex' }}>
        <button
          className={`gnos-settings-btn${showSettings ? ' active' : ''}`}
          title="Playback settings"
          onClick={() => setShowSettings(s => !s)}
        >
          <Volume2 size={16} strokeWidth={1.6} />
        </button>

        {/* Settings dropdown */}
        {showSettings && (
          <div style={{
            position: 'absolute', top: 34, right: 0,
            background: 'color-mix(in srgb, var(--surfaceAlt) 78%, transparent)',
            backdropFilter: 'blur(14px)', WebkitBackdropFilter: 'blur(14px)',
            border: 'none',
            borderRadius: 12, padding: 16, minWidth: 280,
            zIndex: 10002,
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.08em', color: 'var(--text)', marginBottom: 8 }}><Gauge size={10} strokeWidth={2} />Playback Speed</div>
            {/* Segmented control — one row, joined */}
            <div style={{ display: 'flex', background: 'var(--surfaceAlt)', border: '1px solid var(--borderSubtle)', borderRadius: 8, padding: 2, marginBottom: 16 }}>
              {SPEEDS.map(s => (
                <button key={s} onClick={() => { speedRef.current = s; setSpeed(s); if (audioRef.current) audioRef.current.playbackRate = s; }}
                  style={{
                    flex: 1, padding: '5px 0', borderRadius: 6, fontSize: 11, fontWeight: 600,
                    border: 'none',
                    background: speed === s ? 'var(--accent)' : 'transparent',
                    color: speed === s ? '#fff' : 'var(--textDim)',
                    cursor: 'pointer', transition: 'background .12s, color .12s', fontFamily: 'inherit',
                    fontVariantNumeric: 'tabular-nums',
                  }}>
                  {s}×
                </button>
              ))}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.08em', color: 'var(--text)', marginBottom: 10 }}><Volume2 size={10} strokeWidth={2} />Volume</div>
            <Slider min={0} max={1} step={0.02}
              value={volume} onChange={onVolChange}
              style={{ width: '100%', marginBottom: 18 }} />

            <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.08em', color: 'var(--text)', marginBottom: 8 }}><Moon size={10} strokeWidth={2} />Sleep Timer</div>
            <div style={{ display: 'flex', background: 'var(--surfaceAlt)', border: '1px solid var(--borderSubtle)', borderRadius: 8, padding: 2 }}>
              {[15, 30, 45, 60, 90].map(m => (
                <button key={m} onClick={() => {
                  if (window._gnosSleepTimer) clearTimeout(window._gnosSleepTimer)
                  window._gnosSleepTimer = setTimeout(() => { if (audioRef.current) audioRef.current.pause() }, m * 60000)
                  setShowSettings(false)
                }} style={{
                  flex: 1, padding: '5px 0', borderRadius: 6, fontSize: 11, fontWeight: 600,
                  border: 'none', background: 'transparent',
                  color: 'var(--text)', cursor: 'pointer', transition: 'background .12s', fontFamily: 'inherit',
                  fontVariantNumeric: 'tabular-nums',
                }}
                  onMouseEnter={e => e.currentTarget.style.background = 'var(--hover)'}
                  onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                >
                  {m}m
                </button>
              ))}
              <button onClick={() => { if (window._gnosSleepTimer) { clearTimeout(window._gnosSleepTimer); window._gnosSleepTimer = null } }} style={{
                flex: 1, padding: '5px 0', borderRadius: 6, fontSize: 11, fontWeight: 600,
                border: 'none', background: 'transparent',
                color: 'var(--textDim)', cursor: 'pointer', fontFamily: 'inherit',
              }}
                onMouseEnter={e => e.currentTarget.style.background = 'var(--hover)'}
                onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
              >Off</button>
            </div>
          </div>
        )}
        </div>
      </QuickAccess>

      <div className={`ap-layout${chapOpen ? ' ap-chapters-open' : ''}`} style={{ flex: 1, overflow: 'hidden' }}>

        {/* ── Chapters sidebar — toggled from the quick-access strip ── */}
        {chapOpen && (
          <aside ref={chapPanelRef} style={{
            // Zen-sidebar language: floating rounded card inset from the right
            // edge (matches body.zen-active .sidenav-panel.pinned, mirrored)
            position: 'fixed', right: 8, top: TITLEBAR_H + 6, bottom: 8, width: 270, zIndex: 1100,
            background: 'color-mix(in srgb, var(--surfaceAlt) 78%, transparent)',
            backdropFilter: 'blur(14px)', WebkitBackdropFilter: 'blur(14px)',
            border: 'none',
            borderRadius: 12,
            display: 'flex', flexDirection: 'column', overflow: 'hidden',
            animation: 'ap-slide-in 0.2s ease',
          }}>
            {/* Integrated header row — no X, closes via click-away or the
                titlebar toggle button (chapToggleRef, excluded above) */}
            <div style={{
              padding: '12px 10px 8px 14px',
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              borderBottom: '1px solid var(--borderSubtle)', flexShrink: 0,
            }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text)' }}>
                <List size={11} strokeWidth={2} />Chapters
              </span>
            </div>
            <div className="ap-chapter-list" style={{ flex: 1, overflow: 'auto', padding: '0 6px 12px' }}>
              {isMulti ? chaps.map((c, i) => (
                <button key={i} className={`ap-chap-item${i === chapIdx ? ' active' : ''}`}
                  onClick={() => loadAndPlayChapter(i, true)}>
                  <span className="ap-chap-num">{i + 1}</span>
                  <span className="ap-chap-name">{c.title || `Chapter ${i + 1}`}</span>
                  {i === chapIdx && playing && (
                    <span className="ap-chap-playing">
                      <span className="ap-chap-bar" />
                      <span className="ap-chap-bar" />
                      <span className="ap-chap-bar" />
                    </span>
                  )}
                </button>
              )) : (
                <button className="ap-chap-item active">
                  <span className="ap-chap-num">1</span>
                  <span className="ap-chap-name">{book.title || 'Track'}</span>
                  {playing && (
                    <span className="ap-chap-playing">
                      <span className="ap-chap-bar" />
                      <span className="ap-chap-bar" />
                      <span className="ap-chap-bar" />
                    </span>
                  )}
                </button>
              )}
            </div>
          </aside>
        )}

        {/* ── Main ── */}
        <main className="ap-main">

          {/* Audio error banner */}
          {audioError && (
            <div style={{
              background: 'rgba(248,81,73,0.12)', border: '1px solid rgba(248,81,73,0.35)',
              borderRadius: 10, padding: '12px 16px', margin: '0 0 16px',
              display: 'flex', alignItems: 'flex-start', gap: 10,
            }}>
              <CircleAlert size={16} strokeWidth={1.4} color="#f85149" style={{ flexShrink: 0, marginTop: 1 }} />
              <div style={{ fontSize: 12, color: 'var(--text)', lineHeight: 1.5 }}>
                <strong style={{ display: 'block', marginBottom: 2 }}>Audio not available</strong>
                <span style={{ color: 'var(--textDim)' }}>
                  Gnos couldn’t find this audio file in your archive. It may have been moved or still be syncing. If it’s gone, import it again.
                </span>
              </div>
            </div>
          )}

          {/* Cover */}
          <div className="ap-cover-wrap">
            <div className={`ap-cover${playing ? ' playing' : ''}`}>
              {hasCover
                ? <img src={book.coverDataUrl} alt="" style={{ width:'100%',height:'100%',objectFit:'cover',borderRadius:10 }} />
                : <div className="ap-cover-placeholder"
                    style={{ width:'100%',height:'100%',background:plainCover,borderRadius:10,display:'flex',alignItems:'center',justifyContent:'center' }}>
                    <BookHeadphones size={68} strokeWidth={3.4} color="#ffffff" />
                  </div>
              }
            </div>
          </div>

          {/* Track info */}
          <div className="ap-track-info">
            <div className="ap-track-title">{book.title || 'Audiobook'}</div>
            <div className="ap-track-author">{book.author || ''}</div>
          </div>

          {/* Utility row — sleep timer + speed, quick access without opening dropdown */}
          <div className="ap-util-row">
            <button
              className={`ap-util-chip${window._gnosSleepTimer ? ' active' : ''}`}
              onClick={() => setShowSettings(s => !s)}
              title="Sleep timer"
            >
              <Moon size={14} strokeWidth={1.8} />
              Sleep timer
            </button>
            <button
              className={`ap-util-chip${speed !== 1 ? ' active' : ''}`}
              onClick={() => {
                const i = SPEEDS.indexOf(speed)
                const next = SPEEDS[(i + 1) % SPEEDS.length]
                speedRef.current = next; setSpeed(next)
                if (audioRef.current) audioRef.current.playbackRate = next
              }}
              title="Playback speed"
            >
              ×{speed} Speed
            </button>
          </div>

        </main>
        {/* Audio element is a global detached node managed by globalAudio.js */}

        {/* Progress furniture (4.5) — quiet corner caption, same treatment as
            the reader's .reader-pagesleft, replacing what used to be an
            inline chapter-label stat row under the track title. */}
        {chapLabel && (
          <button className="ap-pagesleft" onClick={() => setChapOpen(o => !o)} title="Show chapters">
            {`ch ${chapIdx + 1} of ${chaps.length} · ${timeCur} / ${timeDur}`}
          </button>
        )}

        {/* Transport pill (4.3) — one floating bar fixed near the bottom,
            same dark-squared-pill language as .reader-footer/.library-footer
            (inset margin, var(--bg) surface, 8px radius) rather than the
            previous full-width Apple-Music-style centered stack. */}
        <div className="ap-transport-pill">
          <div className="ap-progress-wrap">
            <span className="ap-time">{timeCur}</span>
            <div
              className="ap-progress-bar-track"
              onPointerDown={onProgressPointerDown}
              style={{ position: 'relative', cursor: 'pointer', userSelect: 'none' }}
            >
              <div className="ap-progress-fill" style={{ width: `${progress * 100}%` }} />
              <div className="ap-progress-thumb" style={{
                position: 'absolute',
                left: `${progress * 100}%`,
                top: '50%',
                transform: 'translate(-50%, -50%)',
                pointerEvents: 'none',
              }} />
            </div>
            <span className="ap-time">{timeDur}</span>
          </div>

          <div className="ap-controls">
            <button className="ap-ctrl-btn ap-skip" onClick={() => skipBy(-30)} title="Back 30s">
              <RotateCcw size={18} strokeWidth={1.6}><text x="12" y="15.5" fontSize="7.5" fill="currentColor" stroke="none" fontFamily="sans-serif" textAnchor="middle">30</text></RotateCcw>
            </button>
            <button className="ap-ctrl-btn ap-prev" onClick={() => chapIdx > 0 && loadAndPlayChapter(chapIdx - 1, true)} title="Previous chapter">
              <SkipBack size={18} strokeWidth={1.6} fill="currentColor" />
            </button>
            <button className="ap-ctrl-btn ap-play-pause" onClick={togglePlay} title={playing ? 'Pause' : 'Play'}>
              {playing
                ? <Pause size={26} strokeWidth={1.6} style={{ display: 'block' }} />
                : <Play size={26} strokeWidth={1.6} style={{ display: 'block', marginLeft: 2 }} />
              }
            </button>
            <button className="ap-ctrl-btn ap-next"
              onClick={() => isMulti && chapIdx < chaps.length - 1 && loadAndPlayChapter(chapIdx + 1, true)}
              title="Next chapter">
              <SkipForward size={18} strokeWidth={1.6} fill="currentColor" />
            </button>
            <button className="ap-ctrl-btn ap-skip" onClick={() => skipBy(30)} title="Forward 30s">
              <RotateCw size={18} strokeWidth={1.6}><text x="12" y="15.5" fontSize="7.5" fill="currentColor" stroke="none" fontFamily="sans-serif" textAnchor="middle">30</text></RotateCw>
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}