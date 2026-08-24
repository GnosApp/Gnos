// Simple toast notification — matches the original .toast CSS class

// `actionLabel`/`onAction` are optional — adds a trailing button (e.g.
// "Undo") without changing anything for the existing message-only callers.
export default function Toast({ message, error, actionLabel, onAction }) {
  if (!message) return null
  return (
    <div className={`toast${error ? ' error' : ''}`} style={{ zIndex: 'var(--z-toast)', display: 'flex', alignItems: 'center', gap: 10 }}>
      {!error && <div className="spinner" />}
      <span>{message}</span>
      {actionLabel && onAction && (
        <button onClick={onAction}
          style={{ background: 'none', border: 'none', color: 'var(--accent)', fontWeight: 700, fontSize: 'inherit', cursor: 'pointer', padding: 0, fontFamily: 'inherit', flexShrink: 0 }}>
          {actionLabel}
        </button>
      )}
    </div>
  )
}