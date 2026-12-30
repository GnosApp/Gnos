import { TriangleAlert } from 'lucide-react'

/** Shown in a note or sketch while its latest changes are not on disk. */
export default function SaveFailedBar({ onRetry }) {
  return (
    <div className="save-failed-bar" role="alert">
      <TriangleAlert size={13} strokeWidth={1.4} color="#f0883e" style={{ flexShrink: 0 }} />
      <span style={{ flex: 1 }}>Your latest changes aren’t saved. Keep this open and try again.</span>
      <button onClick={onRetry}>Try again</button>
    </div>
  )
}
