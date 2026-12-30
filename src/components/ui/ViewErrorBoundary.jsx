import { Component } from 'react'
import { TriangleAlert } from 'lucide-react'

/** Keeps a crash inside one view from taking the whole window down with it.
 *  Change `resetKey` (a different view or item) to clear the error. */
export default class ViewErrorBoundary extends Component {
  state = { error: null }

  static getDerivedStateFromError(error) { return { error } }

  componentDidCatch(error, info) { console.error('[View] crashed:', error, info?.componentStack) }

  componentDidUpdate(prev) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null })
  }

  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="load-failed" role="alert">
        <TriangleAlert size={30} strokeWidth={1.4} />
        <div className="load-failed-title">This page ran into a problem</div>
        <div className="load-failed-body">The rest of Gnos is still working. Your saved files haven’t been touched.</div>
        <div className="load-failed-body load-failed-detail">{String(this.state.error?.message || this.state.error)}</div>
        <div className="load-failed-actions">
          <button className="load-failed-primary" onClick={() => this.setState({ error: null })}>Try again</button>
          <button onClick={this.props.onBack}>Back to Library</button>
        </div>
      </div>
    )
  }
}
