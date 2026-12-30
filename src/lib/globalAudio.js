// Shared audio element that persists across AudioPlayerView mounts/unmounts.
// This lets a mini-player continue playback when the user navigates away.
import useAppStore from '@/store/useAppStore'

let _audio = null
// Which book and chapter the element is playing: { id, chapter } | null. Only
// set once the file has loaded and any saved position has been restored, so a
// half-loaded track can never save "0 seconds" over a real position.
let _track = null
let _savedAt = 0

export function getGlobalAudio() {
  if (_audio) return _audio
  _audio = new Audio()
  _audio.addEventListener('timeupdate', () => {
    if (Date.now() - _savedAt > 5000) saveAudioPosition()
  })
  _audio.addEventListener('pause', saveAudioPosition)
  return _audio
}

export const getAudioTrack = () => _track
export function setAudioTrack(track) { _track = track }

/** Listening position is stored where a book keeps its page: whole seconds
 *  into the current chapter. */
export function saveAudioPosition() {
  if (!_track || !_audio) return
  _savedAt = Date.now()
  const seconds = Math.floor(_audio.currentTime || 0)
  const s = useAppStore.getState()
  s.updateBookProgress(_track.id, _track.chapter, seconds)
  s.persistBookProgress(_track.id, _track.chapter, seconds)
}
