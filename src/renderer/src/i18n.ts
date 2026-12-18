/**
 * Interface translation. Lorca's components are written in English; when Portuguese is chosen,
 * a MutationObserver swaps known UI strings in place. Terminal output, code, file names and
 * anything inside the editor or diffs are never touched.
 */
import { PT_BR, PT_BR_PATTERNS } from './i18n.pt-BR'

const SKIP = '.xterm, .monaco-editor, .diff-body, .check-output, .tree, .change-name, code, pre, kbd, .mono, .cand-files, .review-body, .work-title, .ap-title, .history-list .hit-line, input, textarea'
const ATTRS = ['placeholder', 'title', 'aria-label'] as const

let observer: MutationObserver | null = null
const original = new WeakMap<Node, string>()

function translate(text: string): string | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  const hit = PT_BR[trimmed]
  if (hit) return text.replace(trimmed, hit)
  for (const [re, fn] of PT_BR_PATTERNS) {
    const m = re.exec(trimmed)
    if (m) return text.replace(trimmed, fn(m))
  }
  return null
}

function skip(el: Element | null): boolean {
  return !!el?.closest(SKIP)
}

function visit(node: Node): void {
  if (node.nodeType === Node.TEXT_NODE) {
    if (skip(node.parentElement)) return
    const t = translate(node.nodeValue ?? '')
    if (t !== null && t !== node.nodeValue) {
      if (!original.has(node)) original.set(node, node.nodeValue ?? '')
      node.nodeValue = t
    }
    return
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return
  const el = node as Element
  if (el.matches?.('.xterm, .monaco-editor, .diff-body, .check-output')) return
  for (const a of ATTRS) {
    const v = el.getAttribute(a)
    if (!v) continue
    const t = translate(v)
    if (t !== null && t !== v) el.setAttribute(a, t)
  }
  for (const child of Array.from(el.childNodes)) visit(child)
}

export function startTranslation(language: 'auto' | 'en' | 'pt-BR'): () => void {
  observer?.disconnect()
  observer = null
  const lang = language === 'auto' ? (navigator.language.toLowerCase().startsWith('pt') ? 'pt-BR' : 'en') : language
  document.documentElement.lang = lang === 'pt-BR' ? 'pt-BR' : 'en'
  if (lang !== 'pt-BR') {
    // Switching back to English needs the original strings: a reload is the simplest reliable way.
    if (document.documentElement.dataset.translated) location.reload()
    return () => undefined
  }
  document.documentElement.dataset.translated = '1'
  visit(document.body)
  observer = new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === 'characterData') visit(m.target)
      else if (m.type === 'attributes') visit(m.target)
      else m.addedNodes.forEach(visit)
    }
  })
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: [...ATTRS] })
  return () => observer?.disconnect()
}

export { translate as translateForTest }
