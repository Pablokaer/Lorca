import { Component, type ErrorInfo, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import '@xterm/xterm/css/xterm.css'
import './styles.css'
import { App } from './App'
import { useStore } from './store'

/** Keeps a bug in one screen from blanking the whole window; agents keep running either way. */
class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }
  componentDidCatch(error: Error, info: ErrorInfo): void {
    void window.pod.ui.reportError(error.message, `${error.stack ?? ''}\n${info.componentStack ?? ''}`)
  }
  render(): ReactNode {
    if (!this.state.error) return this.props.children
    return (
      <div className="crash">
        <h2>Something in Lorca&apos;s window broke</h2>
        <p className="muted">Your agents are still running. Reloading the window reconnects to them.</p>
        <pre className="check-output">{this.state.error.message}</pre>
        <div className="row">
          <button className="btn primary" onClick={() => location.reload()}>
            Reload the window
          </button>
          <button className="btn" onClick={() => this.setState({ error: null })}>
            Try to continue
          </button>
        </div>
      </div>
    )
  }
}

// Errors outside React (event handlers, promises) are logged and shown briefly instead of failing silently.
window.addEventListener('error', (e) => {
  void window.pod.ui.reportError(String(e.message), e.error?.stack)
})
window.addEventListener('unhandledrejection', (e) => {
  const msg = String((e.reason as Error)?.message ?? e.reason).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
  void window.pod.ui.reportError(msg, (e.reason as Error)?.stack)
  useStore.getState().showToast(msg)
})

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
)
