import { FileWarning } from 'lucide-react'

/** Fills a note or sketch whose file exists but couldn't be read. There is no
 *  editor behind it on purpose: a blank one would save over the original. */
export default function LoadFailed({ noun, onRetry, onBack }) {
  return (
    <div className="load-failed" role="alert">
      <FileWarning size={30} strokeWidth={1.4} />
      <div className="load-failed-title">Couldn’t open this {noun}</div>
      <div className="load-failed-body">
        Its file is still there and hasn’t been changed. It may still be syncing, or it may be damaged.
      </div>
      <div className="load-failed-actions">
        <button className="load-failed-primary" onClick={onRetry}>Try again</button>
        <button onClick={onBack}>Back to Library</button>
      </div>
    </div>
  )
}
