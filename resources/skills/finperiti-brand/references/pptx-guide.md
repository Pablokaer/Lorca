# Applying Finperiti Brand to a Presentation (.pptx)

Read `references/brand-tokens.md` first for actual values. Read the `pptx` skill first for base deck-building mechanics (pptxgenjs gotchas, chart setup, QA) — this file layers branding on top and does **not** repeat those mechanics.

## Important: slides have different rules than documents

The pptx skill explicitly forbids decorative accent lines/stripes under titles or along edges — these read as "AI-generated filler." **Do not** try to recreate the docx letterhead's teal underline-below-logo pattern on slides. Brand presence on slides comes from: the logo mark itself, the color palette, and typography — not from bars/stripes.

## Deck-wide setup

- `pres.layout = 'LAYOUT_WIDE'` (13.3" × 7.5") unless the user specifies otherwise — gives more room for the logo and content to breathe.
- Hex colors for pptxgenjs: no `#`, no 8-digit/alpha values (see pptx skill gotchas) — e.g. `"0E4F5E"` not `"#0E4F5E"`.

## Title/cover slide

- Background: Ink (`08191C`) or Petrol (`0E4F5E`) solid fill, OR white/Mist — pick one per deck, don't mix cover treatments across decks.
- On a solid Ink/Petrol dark cover: use `finperiti-logo-white-text.png` (white wordmark, full-color swirl).
- On a light cover: use `finperiti-logo-primary.png`.
- There's currently no separate flat mono-white logo for busy/photographic dark backgrounds — if that situation comes up, use white-text and check the rendered contrast carefully; flag it to the user if it doesn't read cleanly.
- Title text: Manrope, bold/800 weight, White (on dark) or Ink (on light).
- Avoid the generic "logo top-left + big centered title" template look — consider the logo placed with intention (e.g., bottom-corner anchor with generous whitespace, or integrated into a title lockup) per the pptx skill's general "don't create boring slides" guidance.

## Content slides

- Section/slide titles: Manrope bold, Petrol (`0E4F5E`) on white/Mist backgrounds, or White on dark backgrounds — never low-contrast combinations.
- Body text: Manrope regular, Ink or a dark neutral, 14-16pt.
- Small logo mark (primary or reversed depending on slide background) in a consistent corner across all content slides — small and quiet, not the hero treatment reserved for the cover.

## Cover page template — explaining what the document/deck is

**Every Finperiti deck (and, per below, every multi-page document/PDF too) should open with an explanatory cover page** in this style, not just a plain title slide. This is a richer pattern than the simple gradient-cover described earlier in this file — use this one by default; the simpler version is still fine for quick/informal decks where this feels like overkill.

Structure, top to bottom:
1. **Background**: the radial glow variant (`generate_gradient.py <w> <h> <path> --radial`), not the flat linear gradient — moodier, more "hero" than a flat band.
2. **Logo**, top-right, white-text variant (colored swirl reads well against this dark background) — generously sized, roughly 2.6"×1.42" on a 13.333"×7.5" slide.
3. **Eyebrow label** — small, uppercase, letter-spaced, JetBrains Mono, Bright Teal (`5DE6D2`) — a category/date tag like "INVESTOR SUMMARY · 2026". This is the one place Bright Teal is used for text at small size (per brand-tokens.md, it's dark-background-only).
4. **Title lockup** — the product or document name, large and bold (Manrope, ~44pt): the base name in white, with **one accent word in Bright Teal** — e.g. "finperiti **IQ**" or "Q3 **Update**". Pick whichever word in the title deserves the visual emphasis; don't force it if the title doesn't have a natural single-word accent candidate — a plain white title is fine too.
5. **Subtitle** — one or two lines, bold white, ~26pt — the actual explanatory hook ("Catch every costly error — before the regulators do."). This is the part that does the "explaining what it is" work; don't skip it in favor of just a title.
6. **Tagline** (optional) — smaller, regular weight, off-white (~`E8F0EF`, not pure white — a slightly muted tone reads as secondary), ~15pt — three or four short declarative phrases separated by periods, not a sentence.
7. **Footer** — bottom-left: `finperiti® · Confidential` in Steel, small. Bottom-right: page number in JetBrains Mono, Steel, small.

```javascript
const bg = 'radial-bg.png';  // from generate_gradient.py --radial, sized to slide dims
s.addImage({ path: bg, x: 0, y: 0, w: 13.333, h: 7.5 });
s.addImage({ path: 'assets/finperiti-logo-white-text.png', x: 9.9, y: 0.5, w: 2.6, h: 1.42 });
s.addText('INVESTOR SUMMARY  ·  2026', { x: 0.49, y: 1.85, w: 5, h: 0.35, fontFace: 'JetBrains Mono', fontSize: 11, color: '5DE6D2', charSpacing: 2 });
s.addText([{ text: 'finperiti ', options: { color: 'FFFFFF' } }, { text: 'IQ', options: { color: '5DE6D2' } }],
  { x: 0.49, y: 2.35, w: 10, h: 1.0, fontFace: 'Manrope', bold: true, fontSize: 44 });
s.addText('Catch every costly error —\nbefore the regulators do.',
  { x: 0.49, y: 3.55, w: 9, h: 1.1, fontFace: 'Manrope', bold: true, fontSize: 26, color: 'FFFFFF', lineSpacing: 34 });
s.addText('Deterministic. Battle-hardened. Built to scale globally.',
  { x: 0.49, y: 5.55, w: 9, h: 0.4, fontFace: 'Manrope', fontSize: 15, color: 'E8F0EF' });
s.addText('finperiti® · Confidential', { x: 0.49, y: 7.15, w: 4, h: 0.3, fontFace: 'Manrope', fontSize: 9, color: '5B6B7C' });
s.addText('01', { x: 12.6, y: 7.15, w: 0.6, h: 0.3, fontFace: 'JetBrains Mono', fontSize: 9, color: '5B6B7C', align: 'right' });
```

This was built and tested against a real reference design and rendered a close visual match (colors, layout, and lockup structure all confirmed) — treat this as the default cover-page pattern rather than reinventing one per deck.

## Optional: brand gradient for hero slides (linear variant — dividers, not covers)

The brand book calls for the Petrol→Teal gradient as a signature graphic device (see `brand-tokens.md`), and even names a "spectrum bar" thin accent-strip use. **Don't build that as a thin stripe on a slide** — the pptx skill explicitly flags accent stripes/bars (edge stripes, header/footer bars, sidebar strips) as an "AI-generated filler" pattern to avoid, and that rule takes precedence over the brand book's literal "strip" framing for this format. Reconcile the two by using the gradient as a **full-bleed background**, not a strip:

- A title/cover slide: full-slide gradient background image (generate with `scripts/generate_gradient.py` at slide dimensions, e.g. 13.3"×7.5" at 150dpi ≈ 1995×1125px), with white title text and the white-text logo on top — both are contrast-safe across this gradient (see brand-tokens.md).
- A section-divider slide (between major parts of a deck): same full-bleed treatment, section title only, no body content.
- **Never** as a thin line/stripe under a title, along an edge, or as a sidebar — on slides, that pattern reads as generic AI output regardless of whether the colors are on-brand.
- **Never** behind bullet lists, charts, or any slide with body content — gradient hero slides are for cover/divider moments only, not content-heavy slides.

## Bar/column chart fills — use the gradient for single-series charts

Per the user's standing preference: **any single-series bar or column chart should use the brand gradient instead of a flat color fill.** pptxgenjs has no gradient-fill API (confirmed — its `chartColors` only accepts flat hex), so this requires post-processing the generated chart XML directly.

Workflow:
1. Build the chart normally with pptxgenjs (flat `chartColors` as usual — this is just the starting point).
2. Run `python3 finperiti-brand/scripts/apply_chart_gradient.py <deck.pptx>` after `writeFile()`.
3. Re-run `validate.py` afterward — the script only edits chart XML text, but always confirm nothing broke.

**Multi-series charts (e.g., Budget vs Actual, or any chart with a legend distinguishing series) keep flat, distinct brand colors per series — do not gradient them.** Applying the same gradient to every series makes them visually indistinguishable and defeats the legend. The script enforces this automatically (it refuses multi-series charts unless you pass `--series N --force` for a deliberate single-series override within a multi-series chart object). If a chart genuinely has multiple series, leave it exactly as covered in the "Charts" section above (flat sequence: Petrol, Jewel Teal, Steel, Evergreen, Coral).

## Charts

- `chartColors` array, in order: Petrol (`0E4F5E`), Jewel Teal (`0E9F90`), Steel (`5B6B7C`), Evergreen (`1C7A5B`), Coral (`E0A48A`) — this matches the brand book's categorical data-viz sequence (§07). Don't substitute pptxgenjs defaults.
- For a sequential/intensity scale (e.g., heatmap-style), go from Petrol (low) toward a lighter teal tint (high), per the brand book's sequential ramp.
- Follow the pptx skill's chart-quality rules regardless of color (titles, data labels, quiet gridlines, etc.) — brand color is layered on top of those, not a replacement for them.

## Fonts

- Set `fontFace: 'Manrope'` for all text objects; body-heavy slides can fall back to a clean system sans if Manrope renders oddly in a specific text box (rare, but check the rendered images).
- JetBrains Mono only for small data labels/metrics call-outs where precision matters (e.g., a KPI number), not for slide titles or body prose.

## QA additions on top of the pptx skill's standard visual QA

- Confirm the correct logo variant (primary vs reversed) is used per slide background — a dark logo on a dark background is invisible and easy to miss in a quick render check.
- Confirm chart colors follow the brand sequence rather than pptxgenjs defaults.
- Confirm no accent stripes/bars crept in (re-check against the pptx skill's explicit prohibition).
