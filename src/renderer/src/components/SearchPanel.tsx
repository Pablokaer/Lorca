import { useState } from 'react'
import type { SearchHit } from '@shared/types'
import { errMsg, useStore } from '../store'

/** Project-wide search and replace across files. */
export function SearchPanel({ projectId }: { projectId: string }): JSX.Element {
  const set = useStore((s) => s.set)
  const showToast = useStore((s) => s.showToast)
  const [query, setQuery] = useState('')
  const [replacement, setReplacement] = useState('')
  const [regex, setRegex] = useState(false)
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [hits, setHits] = useState<SearchHit[]>([])
  const [busy, setBusy] = useState(false)
  const [searched, setSearched] = useState(false)

  async function find(): Promise<void> {
    if (!query) return
    setBusy(true)
    try {
      const r = await window.pod.search.find(projectId, query, { regex, caseSensitive })
      setHits(r)
      setSearched(true)
    } catch (e) {
      showToast(errMsg(e))
    } finally {
      setBusy(false)
    }
  }

  async function replaceAll(): Promise<void> {
    if (!query || !hits.length) return
    const files = [...new Set(hits.map((h) => h.file))]
    if (!confirm(`Replace "${query}" with "${replacement}" in ${files.length} file(s)? This edits the files on disk.`)) return
    setBusy(true)
    try {
      const r = await window.pod.search.replace(projectId, query, replacement, files, { regex, caseSensitive })
      showToast(`Replaced ${r.replacements} occurrence(s) in ${r.files} file(s).`)
      await find()
    } catch (e) {
      showToast(errMsg(e))
    } finally {
      setBusy(false)
    }
  }

  const byFile = new Map<string, SearchHit[]>()
  for (const h of hits) byFile.set(h.file, [...(byFile.get(h.file) ?? []), h])

  return (
    <div className="center-view search-panel">
      <div className="center-head">
        <h2>Search</h2>
        <button className="btn small ghost" onClick={() => set({ center: null })}>
          Back to terminal
        </button>
      </div>
      <div className="search-controls">
        <input
          autoFocus
          placeholder="Find in project…"
          value={query}
          aria-label="Search query"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && find()}
        />
        <input
          placeholder="Replace with…"
          value={replacement}
          aria-label="Replacement text"
          onChange={(e) => setReplacement(e.target.value)}
        />
        <label className="chk">
          <input type="checkbox" checked={regex} onChange={(e) => setRegex(e.target.checked)} /> Regex
        </label>
        <label className="chk">
          <input type="checkbox" checked={caseSensitive} onChange={(e) => setCaseSensitive(e.target.checked)} /> Case
        </label>
        <button className="btn small" disabled={busy || !query} onClick={find}>
          Search
        </button>
        <button className="btn small" disabled={busy || !hits.length} onClick={replaceAll}>
          Replace all
        </button>
      </div>
      <div className="search-results">
        {searched && !hits.length && <p className="muted">No matches.</p>}
        {[...byFile.entries()].map(([file, list]) => (
          <div key={file} className="search-file">
            <div className="search-file-name">{file}</div>
            {list.slice(0, 50).map((h, i) => (
              <button
                key={i}
                className="search-hit"
                onClick={() => set({ center: { kind: 'editor', path: `${file}` } })}
                title="Open in editor"
              >
                <span className="search-line-no">{h.line}</span>
                <span className="search-line">{h.text}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}
