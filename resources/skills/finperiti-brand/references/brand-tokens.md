# Finperiti Brand Tokens (from Brandbook v1.0, 2026)

Single source of truth for colors, fonts, logo usage, and spacing. All three format guides (docx/pptx/xlsx) pull from this file — if the brand book is ever updated, update here first.

## Colors

| Name | Hex | Role |
|---|---|---|
| Ink | `#08191C` | Dark backgrounds, primary body text on dark, deepest value in the system |
| Petrol | `#0E4F5E` | **Primary brand color.** Buttons, headings, key surfaces, logo wordmark |
| Jewel Teal | `#0E9F90` | **Accent.** Highlights, accents, charts. Needs dark text on top when used as a fill |
| Steel | `#5B6B7C` | Secondary text, borders, dividers, muted UI |
| Mist | `#EAF0F1` | Light surfaces, section bands, card fills |
| White | `#FFFFFF` | Space and clarity, default canvas |
| Evergreen | `#1C7A5B` | **Reserved — success states only** (validated/submitted/compliant). Never a brand-hero color |
| Coral | `#E0A48A` | **Reserved — caution/warning only.** Use sparingly, never as a hero color |
| Bright Teal | `#5DE6D2` | **Dark backgrounds only.** Eyebrows, accents, and highlights on Ink/Petrol — too light to sit on white. Used for eyebrow labels and single-word title accents on cover pages (see the cover-page template in `pptx-guide.md`) |

Contrast pairs that pass WCAG AA (from the brand book, §06):
- White on Petrol — 9.1:1 (AAA) — buttons, headers
- White on Ink — 17:1 (AAA) — body on dark
- Ink on Teal (Jewel Teal) — 5.5:1 (AA) — accent fills
- Petrol on White — 9.1:1 (AAA) — headings on light
- Steel on White — 5.5:1 (AA) — secondary text
- White on Jewel Teal is AA **only at large/display sizes** (3.3:1) — never for small body text; use Ink on Teal instead for small text.

## Typography

- **Manrope** — primary typeface. Headings 700-800 weight, body 400 weight, line-height 1.5-1.6 for body copy.
- **JetBrains Mono** — for precise/machine-read details only: dates in data tables, codes, hex values, metrics, page numbers. Not for body prose.
- Both fonts are set by name in generated files. If the viewing machine doesn't have them installed, Word/PowerPoint/Excel silently substitutes a fallback — this is normal and not a bug to fix.

## Logo

Two variants, each for a specific background:

- **Primary** (`assets/finperiti-logo-primary.png`) — Petrol wordmark, colored petrol-to-teal swirl. Use on white/Mist/light backgrounds.
- **White-text** (`assets/finperiti-logo-white-text.png`) — white wordmark, swirl keeps its full petrol-to-teal color gradient. Use on Ink or Petrol solid-fill backgrounds — slide covers, document title bands, dark headers.

Pick the variant by what's behind it: white/light → primary; dark solid brand color → white-text.

There is currently no separate flat mono-white logo for busy or photographic backgrounds. If a dark, busy, or photo background comes up, use white-text and check contrast carefully in the render — if the swirl's darker petrol tones disappear into the background, flag it to the user rather than silently forcing a poor-contrast placement.

- **Never recolor, stretch, rotate, or add effects to the logo.**
- Minimum clear space on all sides = the cap-height of the wordmark.
- Minimum size: 120px on screen, 28mm in print.
- Never place the primary (dark-wordmark) logo on a dark or low-contrast background.

## Brand gradient

Two variants:

**Linear** — `linear-gradient(135deg, #0E4F5E 0%, #0B7E72 100%)` — Petrol to Teal, echoing the logo swirl. Per the brand book: use for hero panels, dividers, and key surfaces — **never behind body text or as a button fill.**

**Radial glow** — a dark panel (Ink `#08191C` at the far corner) with a lighter teal highlight (~`#6EAF9B`) glowing from one corner (typically top-right, near the logo). This is the style used for product/document **cover pages** specifically (see the cover-page template in `pptx-guide.md`) — moodier and more "hero" than the flat linear gradient, which stays reserved for simpler bands/dividers.

Measured contrast for white text/logo elements placed on top of the linear gradient: 9.1:1 at the Petrol end, 4.95:1 at the Teal end — both pass WCAG AA, so **white text and the white-text logo variant are safe anywhere on this gradient.** (If the gradient stops are ever changed, re-check contrast — this isn't guaranteed for an arbitrary gradient.) The radial glow is dark enough throughout that white text is always safe on it too — even its lightest point is closer to Petrol than to Jewel Teal in luminance.

**How to render either:** none of docx, pptx (pptxgenjs has no gradient-fill support at all), or Excel render a live CSS-style gradient reliably. Generate with `scripts/generate_gradient.py`:
- Linear: `generate_gradient.py <width> <height> <output_path> [angle_deg]`
- Radial glow: `generate_gradient.py <width> <height> <output_path> --radial`

and embed that image — this renders identically across all formats rather than fighting each library's partial/inconsistent gradient support.

**Where it's appropriate:**
- Full-bleed hero panels: a cover page band, a title slide background, a section-divider slide.
- Divider surfaces: a band separating sections, not a thin decorative line.

**Where it's NOT appropriate:**
- Never behind body text, bullet lists, table/data content, or as a button/form-field fill (per the brand book).
- Never as a thin accent stripe/border on a slide — see `pptx-guide.md` for why this specific brand element conflicts with the pptx skill's own anti-decoration rules, and how to reconcile that.

## Spacing scale (4px base unit)

2xs=4px, xs=8px, sm=12px, md=16px (base), lg=24px, xl=32px, 2xl=48px, 3xl=64px, 4xl=96px.

## Brand "don't"s that apply everywhere

- Don't recolor the wordmark or swirl mark.
- Don't use Evergreen or Coral as hero/primary colors — they're reserved for status states.
- Don't default to a warm-neutral/cream background — use white, Mist, or the brand palette.
- Don't use the light/primary logo on a busy or low-contrast background.
