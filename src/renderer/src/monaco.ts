import * as monaco from 'monaco-editor'
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker'

// Lorca uses Monaco as a fast file viewer/editor. Syntax highlighting runs on the main thread
// (Monarch tokenizers), so we ship only the base editor worker and skip the language workers
// (ts/css/html/json) - together ~15 MB - that only add IntelliSense and validation. This keeps
// highlighting for every language while cutting the bundle dramatically. The one worker is
// bundled with the app, so the editor still works offline and under the app's CSP.
self.MonacoEnvironment = { getWorker: () => new EditorWorker() }

monaco.editor.defineTheme('pod-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#0d1117',
    'editor.lineHighlightBackground': '#141b24',
    'editorLineNumber.foreground': '#4d5866',
    'editorGutter.background': '#0d1117'
  }
})

export type Monaco = typeof monaco
export { monaco }
