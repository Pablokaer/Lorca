import { useEffect, useRef, useState } from 'react'
import { errMsg, useStore } from '../store'
import { Icon } from './Icon'

type Monaco = typeof import('monaco-editor')

/** Loaded on first use so the editor's large bundle does not slow down start-up. */
let monacoPromise: Promise<Monaco> | null = null
const loadMonaco = (): Promise<Monaco> => (monacoPromise ??= import('../monaco').then((m) => m.monaco))

export function EditorView({ projectId, path }: { projectId: string; path: string }): JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const editorRef = useRef<import('monaco-editor').editor.IStandaloneCodeEditor | null>(null)
  const mtime = useRef<number>(0)
  const saved = useRef<string>('')
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [changedOnDisk, setChangedOnDisk] = useState(false)
  const [blameOn, setBlameOn] = useState(false)
  const blameDecos = useRef<string[]>([])
  const { set, showToast } = useStore.getState()
  const name = path.split(/[\\/]/).pop()

  const toggleBlame = async (): Promise<void> => {
    const ed = editorRef.current
    if (!ed) return
    if (blameOn) {
      blameDecos.current = ed.deltaDecorations(blameDecos.current, [])
      setBlameOn(false)
      return
    }
    try {
      const lines = await window.pod.blame(projectId, path)
      const monaco = await loadMonaco()
      const decos = lines.map((b) => ({
        range: new monaco.Range(b.line, 1, b.line, 1),
        options: {
          isWholeLine: true,
          glyphMarginClassName: 'blame-glyph',
          glyphMarginHoverMessage: {
            value: `**${b.author || 'uncommitted'}** · ${b.commit} · ${b.time ? new Date(b.time).toISOString().slice(0, 10) : ''}\n\n${b.summary}`
          }
        }
      }))
      ed.updateOptions({ glyphMargin: true })
      blameDecos.current = ed.deltaDecorations(blameDecos.current, decos)
      setBlameOn(true)
      if (!lines.length) showToast('No blame data (file may be untracked).')
    } catch (e) {
      showToast(errMsg(e))
    }
  }

  const save = async (): Promise<void> => {
    const ed = editorRef.current
    if (!ed) return
    try {
      const content = ed.getValue()
      mtime.current = await window.pod.fs.write(projectId, path, content, mtime.current)
      saved.current = content
      setDirty(false)
      setChangedOnDisk(false)
      showToast(`Saved ${name}`)
    } catch (e) {
      setError(errMsg(e))
    }
  }
  const saveRef = useRef(save)
  saveRef.current = save

  const load = async (): Promise<void> => {
    try {
      const [monaco, file] = await Promise.all([loadMonaco(), window.pod.fs.read(projectId, path)])
      // Opt-in TS/JS IntelliSense: load the heavy worker only when the user enabled it.
      if (useStore.getState().settings?.editorIntelliSense) await import('../monaco-ts').then((m) => m.enableTsIntelliSense(monaco)).catch(() => undefined)
      mtime.current = file.mtimeMs
      saved.current = file.content
      setError(null)
      setDirty(false)
      setChangedOnDisk(false)
      if (!host.current) return
      const uri = monaco.Uri.file(path)
      let model = monaco.editor.getModel(uri)
      if (model) model.setValue(file.content)
      else model = monaco.editor.createModel(file.content, undefined, uri)
      if (!editorRef.current) {
        const ed = monaco.editor.create(host.current, {
          model,
          theme: 'pod-dark',
          automaticLayout: true,
          fontFamily: '"JetBrains Mono", "SF Mono", Menlo, Consolas, monospace',
          fontSize: 13,
          minimap: { enabled: false },
          scrollBeyondLastLine: false,
          renderWhitespace: 'selection',
          tabSize: 2
        })
        ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void saveRef.current())
        ed.onDidChangeModelContent(() => setDirty(ed.getValue() !== saved.current))
        editorRef.current = ed
      } else editorRef.current.setModel(model)
      editorRef.current.focus()
    } catch (e) {
      setError(errMsg(e))
    }
  }

  useEffect(() => {
    void load()
  }, [path])

  useEffect(
    () => () => {
      editorRef.current?.getModel()?.dispose()
      editorRef.current?.dispose()
      editorRef.current = null
    },
    []
  )

  // Notice when the agent edits the open file.
  useEffect(
    () =>
      window.pod.fs.onChanged(async () => {
        try {
          const f = await window.pod.fs.read(projectId, path)
          if (Math.abs(f.mtimeMs - mtime.current) > 1 && f.content !== saved.current) {
            if (editorRef.current && editorRef.current.getValue() === saved.current) void load()
            else setChangedOnDisk(true)
          }
        } catch {
          /* file removed or unreadable */
        }
      }),
    [projectId, path]
  )

  const close = (): void => {
    if (dirty && !confirm(`Discard unsaved changes to ${name}?`)) return
    set({ center: null })
  }

  return (
    <div className="diff-view editor-view">
      <div className="diff-head">
        <span className="diff-file">
          {name}
          {dirty && <span className="dirty-dot" title="Unsaved changes" />}
        </span>
        <span className="muted small editor-path" title={path}>
          {path}
        </span>
        <span className="spacer" />
        {changedOnDisk && (
          <button className="btn small" onClick={() => void load()} title="The file changed on disk">
            Reload from disk
          </button>
        )}
        <button className={`btn small ${blameOn ? '' : 'ghost'}`} onClick={toggleBlame} title="Show who last changed each line">
          Blame
        </button>
        <button className="btn small primary" disabled={!dirty} onClick={save}>
          Save <kbd className="kbd-inline">{window.pod.platform === 'darwin' ? '⌘S' : 'Ctrl S'}</kbd>
        </button>
        <button className="btn small ghost" onClick={() => window.pod.fs.open(projectId, path)}>
          Open in default app
        </button>
        <button className="icon-btn" onClick={close} title="Close">
          <Icon name="close" />
        </button>
      </div>
      {error && <div className="error pad">{error}</div>}
      <div className="editor-host" ref={host} />
    </div>
  )
}
