---
name: finperiti-brand
description: Apply Finperiti Ltd's brand identity (logo, colors — Petrol #0E4F5E, Jewel Teal #0E9F90, Ink, Steel, Mist — and typography — Manrope, JetBrains Mono) whenever creating or editing a Word document, PowerPoint deck, Excel spreadsheet, or native PDF for or on behalf of Finperiti. Trigger this proactively any time the user is creating a business document, report, proposal, NDA, letter, pitch deck, presentation, budget, financial model, or any other docx/pptx/xlsx/pdf deliverable that represents Finperiti — even if they don't explicitly say "brand this" or "use our template." Also trigger on explicit requests like "use our brand," "Finperiti-style," "apply our branding," or "use the template." Do NOT apply this to documents that are clearly personal, for a different company, or where the user explicitly asks for an unbranded/plain output. Always use this alongside — not instead of — the relevant docx/pptx/xlsx/pdf skill: read that skill first for the mechanics of building the file, then read this skill's format-specific guide for how to layer Finperiti's brand on top.
---

# Finperiti Brand Application

Makes every Finperiti-facing document, deck, spreadsheet, or PDF Claude produces look consistently on-brand — logo, colors, and typography pulled from the company's actual brand book (v1.0, 2026), applied correctly for each file format's own conventions.

## Workflow

1. **Confirm this applies.** If it's ambiguous whether the output is for Finperiti (vs. personal, vs. another company), a quick check with the user is fine — but for anything that reads as a business deliverable in an ongoing Finperiti context, default to applying the brand rather than asking every time.
2. **Read `references/brand-tokens.md`** — the single source of truth for colors, fonts, logo files, and spacing. Every format guide below pulls from it.
3. **Read the base format skill first** (`docx`, `pptx`, `xlsx`, or `pdf` — whichever applies) for the actual file-building mechanics. This skill does not duplicate those instructions.
4. **Read the matching format guide** for how brand applies specifically to that format:
   - Word documents → `references/docx-guide.md`
   - Presentations → `references/pptx-guide.md`
   - Spreadsheets → `references/xlsx-guide.md`
   - Native PDFs → `references/pdf-guide.md` (note: fonts are embedded here, not just referenced — Manrope/JetBrains Mono aren't installed in this environment, so this guide uses Poppins/Courier as embeddable stand-ins; this is different from the other three formats)
5. **Use the logo assets** in `assets/`:
   - `finperiti-logo-primary.png` — dark logo, use on white/light backgrounds
   - `finperiti-logo-white-text.png` — white wordmark with the swirl kept in full color, use on solid Ink/Petrol backgrounds
   - See `references/brand-tokens.md` for exactly which variant fits which background. There is no flat mono-white variant currently — for busy/photo backgrounds, use white-text and double-check contrast in the rendered output.
6. **Optional brand gradient** (Petrol→Teal, 135deg) for hero panels/covers/dividers — generate with `scripts/generate_gradient.py <width> <height> <output_path> [angle_deg]`, never behind body text/data. See `brand-tokens.md` for contrast notes and each format guide for where it's (and isn't) appropriate — the pptx and docx guides in particular have important nuances (accent-stripe avoidance in pptx; the tested working method for text-on-gradient in docx).
7. **Bar/column charts with a single data series should use the brand gradient, not a flat fill** — use `scripts/apply_chart_gradient.py` for pptx (post-processes the chart XML, since pptxgenjs has no gradient API), or `GraphicalProperties.gradFill` directly for xlsx (openpyxl supports this natively — see `xlsx-guide.md`). **Multi-series charts stay flat** — a shared gradient across series makes the legend meaningless; see either format guide for the exact rule.
8. **Build, then QA** — each format guide has brand-specific QA additions layered on top of that format skill's normal QA process (visual render check, contrast check, correct logo variant for the background, etc.).

## Standing rules

- **Every multi-page or substantial deck/document/PDF should open with an explanatory cover page** — not just a plain title. The default template: radial-glow dark background, logo top-right (white-text variant), a small uppercase eyebrow label (Bright Teal, mono), a bold title with one word accented in Bright Teal, a bold explanatory subtitle, an optional lighter tagline, and a footer with confidentiality notice + page number. This was built and verified against a real reference design — see the "Cover page" section in `pptx-guide.md`, `docx-guide.md`, and `pdf-guide.md` for the tested, format-specific implementation of the same pattern. For short/informal outputs this may be overkill — use judgment, same as the letterhead-vs-plain-text call elsewhere in this skill.
- **Multi-page documents (docx, PDF): the logo appears on page 1 only.** For docx specifically: **put the logo inline in the document body (first paragraph, or baked into the cover image above), not in a `Header`** — confirmed with the user that header images can fail to render at all on Word Mobile regardless of how spec-correct the XML is (a known platform limitation, not a generation bug). Body content is reliable across all Word clients. See `docx-guide.md` for the full finding and pattern. PDF's `onFirstPage`/`onLaterPages` callbacks remain fine as-is.

## Quick reference (see brand-tokens.md for full detail)

| Token | Value |
|---|---|
| Petrol (primary) | `#0E4F5E` |
| Jewel Teal (accent) | `#0E9F90` |
| Bright Teal (dark-bg only) | `#5DE6D2` |
| Ink | `#08191C` |
| Steel | `#5B6B7C` |
| Mist | `#EAF0F1` |
| Heading/body font | Manrope |
| Data/label font | JetBrains Mono |

## The one rule that overrides everything else here

Brand styling is always secondary to the underlying document being *correct and functional*. A financial model whose input cells got recolored to match the brand palette instead of the standard blue/black/green/red convention is a worse deliverable, not a better-branded one. When brand and function conflict, function wins — flag the tension to the user rather than silently picking one.
