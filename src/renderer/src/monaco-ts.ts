import TsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker'
import type { Monaco } from './monaco'

/**
 * Opt-in TypeScript/JavaScript IntelliSense. This pulls in Monaco's ~12 MB TS worker, so it
 * is a separate lazy chunk loaded only when the user turns IntelliSense on - the default
 * build stays light. Imported dynamically, then the worker factory is swapped in.
 */
let enabled = false
export function enableTsIntelliSense(monaco: Monaco): void {
  if (enabled) return
  enabled = true
  const prev = self.MonacoEnvironment
  self.MonacoEnvironment = {
    getWorker(id: string, label: string) {
      if (label === 'typescript' || label === 'javascript') return new TsWorker()
      return prev && 'getWorker' in prev && prev.getWorker ? prev.getWorker(id, label) : new TsWorker()
    }
  }
  monaco.languages.typescript.typescriptDefaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false })
  monaco.languages.typescript.javascriptDefaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false })
}
