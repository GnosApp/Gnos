import { useEffect } from 'react'
import useAppStore from '@/store/useAppStore'

/** App-wide confirmation, driven by `store.confirm({ title, body, confirmLabel })`,
 *  which resolves to true or false. Cancel has the focus, so Enter is safe. */
export default function ConfirmDialog() {
  const request = useAppStore(s => s.confirmRequest)
  const answer = useAppStore(s => s.answerConfirm)

  useEffect(() => {
    if (!request) return
    const onKey = e => {
      if (e.key !== 'Escape') return
      e.preventDefault(); e.stopPropagation()
      answer(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [request, answer])

  if (!request) return null
  return (
    <div className="confirm-backdrop" onClick={() => answer(false)}>
      <div className="confirm-dialog" role="alertdialog" aria-modal="true"
        aria-labelledby="confirm-title" aria-describedby="confirm-body"
        onClick={e => e.stopPropagation()}>
        <div id="confirm-title" className="confirm-title">{request.title}</div>
        <div id="confirm-body" className="confirm-body">{request.body}</div>
        <div className="confirm-actions">
          <button autoFocus className="confirm-btn" onClick={() => answer(false)}>Cancel</button>
          <button className="confirm-btn danger" onClick={() => answer(true)}>{request.confirmLabel || 'OK'}</button>
        </div>
      </div>
    </div>
  )
}
