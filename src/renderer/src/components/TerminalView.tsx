import { useEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { SearchAddon } from '@xterm/addon-search'
import { WebglAddon } from '@xterm/addon-webgl'
import { getTerminal, registerTerminal } from '../terminals'
import { useStore } from '../store'
import { clipboardKey, isAppShortcut } from '../keys'

const THEME = {
  background: '#0d1117',
  foreground: '#d6dde6',
  cursor: '#7ee0c3',
  selectionBackground: '#2b3a4d',
  black: '#1b2129',
  brightBlack: '#5c6773',
  red: '#ff6b6b',
  green: '#7ee0a1',
  yellow: '#f2cc60',
  blue: '#6cb6ff',
  magenta: '#d2a8ff',
  cyan: '#7ee0c3',
  white: '#d6dde6',
  brightWhite: '#ffffff'
}

export type Slot = 'hidden' | 'full' | 'left' | 'right'

export function TerminalView({ id, slot, focused }: { id: string; slot: Slot; focused: boolean }): JSX.Element {
  const visible = slot !== 'hidden'
  const host = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!host.current) return
    const existing = getTerminal(id)
    if (existing) {
      // The terminal already exists (e.g. a reviewer shown again): move it into this host.
      if (existing.term.element && existing.term.element.parentElement !== host.current) host.current.appendChild(existing.term.element)
      const ro = new ResizeObserver(() => {
        if (host.current && host.current.offsetWidth > 0) {
          try {
            existing.fit.fit()
          } catch {
            /* not laid out yet */
          }
        }
      })
      ro.observe(host.current)
      return () => ro.disconnect()
    }
    const term = new Terminal({
      fontFamily: '"JetBrains Mono", "SF Mono", Menlo, Consolas, monospace',
      fontSize: 13,
      lineHeight: 1.2,
      cursorBlink: true,
      scrollback: 10000,
      allowProposedApi: true,
      theme: THEME
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.loadAddon(new WebLinksAddon((_e, uri) => window.pod.openExternal(uri)))
    term.open(host.current)
    // Correct widths for the symbols agent TUIs draw (spinners, box drawing, emoji).
    try {
      term.loadAddon(new Unicode11Addon())
      term.unicode.activeVersion = '11'
    } catch {
      /* keep default widths */
    }
    // GPU rendering when available; falls back to the DOM renderer otherwise.
    try {
      const gl = new WebglAddon()
      gl.onContextLoss(() => gl.dispose())
      term.loadAddon(gl)
    } catch {
      /* no WebGL: the default renderer works everywhere */
    }
    const search = new SearchAddon()
    term.loadAddon(search)

    // Ctrl/Cmd+K must not reach the shell; the window-level listener in App opens the overlay.
    // App-wide shortcuts must not reach the shell; App's window listener handles them.
    term.attachCustomKeyEventHandler((e) => {
      if (e.type === 'keydown' && clipboardKey(e)) {
        const k = e.key.toLowerCase()
        if (k === 'c') {
          const sel = term.getSelection()
          if (sel) void window.pod.ui.clipboardWrite(sel)
        } else void window.pod.ui.clipboardRead().then((t) => t && term.paste(t))
        e.preventDefault()
        return false
      }
      return !isAppShortcut(e)
    })
    term.onData((d) => {
      // A stopped tab (its process died while Lorca was closed) wakes on the first keystroke.
      const s = useStore.getState().sessions.find((x) => x.id === id)
      if (s?.stopped) {
        void window.pod.pty.revive(id)
        return
      }
      window.pod.pty.write(id, d)
    })
    term.onResize(({ cols, rows }) => window.pod.pty.resize(id, cols, rows))
    registerTerminal(id, term, fit, search)

    const ro = new ResizeObserver(() => {
      if (host.current && host.current.offsetWidth > 0) {
        try {
          fit.fit()
        } catch {
          /* not laid out yet */
        }
      }
    })
    ro.observe(host.current)
    return () => ro.disconnect()
  }, [id])

  useEffect(() => {
    if (!visible) return
    const e = getTerminal(id)
    if (!e) return
    requestAnimationFrame(() => {
      try {
        e.fit.fit()
      } catch {
        /* ignore */
      }
      window.pod.pty.resize(id, e.term.cols, e.term.rows)
      if (focused) e.term.focus()
    })
  }, [visible, slot, focused, id])

  const style: React.CSSProperties =
    slot === 'hidden'
      ? { display: 'none' }
      : slot === 'left'
        ? { right: 'calc(50% + 4px)' }
        : slot === 'right'
          ? { left: 'calc(50% + 4px)' }
          : {}
  return (
    <div
      className={`terminal-host ${slot === 'left' || slot === 'right' ? 'split' : ''} ${focused && slot !== 'full' ? 'focused' : ''}`}
      ref={host}
      style={style}
      onMouseDown={() => {
        const st = useStore.getState()
        const s = st.sessions.find((x) => x.id === id)
        if (s && st.activeSession[s.projectId] !== id) st.setActiveSession(s.projectId, id)
      }}
    />
  )
}
