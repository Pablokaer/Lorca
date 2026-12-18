# Applying Finperiti Brand to a Word Document (.docx)

Read `references/brand-tokens.md` first for the actual color/font/logo values. This file covers *where* and *how* to apply them in a docx built with the `docx` npm library (see the `docx` skill for the base mechanics — read that skill first for general docx creation, this layers branding on top).

## Cover page — explaining what the document is

**Every multi-page Finperiti document should open with an explanatory cover page**, not just a title. Given everything below (live text over a floating gradient doesn't render; headers can fail entirely on Word Mobile), the reliable pattern is to **bake the entire cover — background, logo, and all text — into one flat image with PIL**, then insert it as a single full-bleed image on page 1, before the normal content begins on page 2+.

Structure (matches the pptx cover template in `pptx-guide.md` — same content, adapted to a portrait page):
1. **Background**: radial glow (`generate_gradient.py <w> <h> <path> --radial`), sized to the page's pixel dimensions (e.g. 1700×2200 for a portrait letter-ratio page).
2. **Logo** (white-text variant), composited on with `Image.paste(logo, (x,y), logo)` — top-right.
3. **Eyebrow, title lockup (accent word in Bright Teal), subtitle, tagline** — all drawn with `ImageDraw.text()` in Poppins (Manrope isn't installed — same substitution as the gradient-hero-title case later in this guide).
4. **Footer line baked in too** (since this is a flat image, not a live Word footer) — `finperiti® · Confidential` / page number.

```python
from PIL import Image, ImageDraw, ImageFont
import sys
sys.path.insert(0, 'finperiti-brand/scripts')
from generate_gradient import make_radial_glow

W, H = 1700, 2200  # match the page's aspect ratio (e.g. 8.5x11 -> keep W/H = 8.5/11)
bg = make_radial_glow(W, H, center_xy=(0.88, 0.06)).convert('RGBA')

logo = Image.open('finperiti-brand/assets/finperiti-logo-white-text.png').convert('RGBA')
logo_w = 480
logo_h = int(logo_w * logo.size[1] / logo.size[0])
bg.paste(logo.resize((logo_w, logo_h), Image.LANCZOS), (W - logo_w - 90, 70), logo.resize((logo_w, logo_h), Image.LANCZOS))

draw = ImageDraw.Draw(bg)
# eyebrow, title (white + Bright Teal accent word), subtitle, tagline, footer — see pptx-guide.md for exact copy structure
bg.convert('RGB').save('cover.png')
```

Then embed it as the entire first page's content:

```javascript
children: [
  new Paragraph({
    children: [ new ImageRun({ data: coverBuffer, type: 'png', transformation: { width: 816, height: 1056 } }) ],
    // NOTE: width/height are in pixels-at-96dpi, NOT points — for a full-bleed letter
    // page (8.5x11in) that's 816x1056, not the page's point dimensions (612x792).
    // Getting this wrong leaves a visible unfilled margin around the image.
  }),
  new Paragraph({ children: [new PageBreak()] }),
  // page 2 content in a second section, as usual
]
```

Set that first section's page margins to 0 so the image can bleed to the edges; the second section (page 2+) goes back to normal margins. This was tested end-to-end (built, rendered, and visually confirmed matching a real reference design) and sidesteps every issue found elsewhere in this guide, since it's just one static image, not live text-on-image or a header.

## Critical: header images may not render at all on Word Mobile

**Tested finding, confirmed by the user directly:** even a structurally-correct two-section approach (above) showed **no logo on any page** when opened in the Word mobile app (iOS/Android). This traces to a well-documented, longstanding limitation — Microsoft's own support documentation and numerous user reports confirm the mobile Word apps have a materially weaker rendering engine for header/footer regions than desktop Word, including cases of embedded header images simply not displaying, independent of how correct the underlying file is. **This is a client-side rendering gap, not something fixable by generating better XML** — don't keep iterating on header structure if a user reports this; it's very likely the mobile app itself, not the file.

**The reliable workaround: don't put the logo in a header region at all.** Place it as a normal inline image in the document **body** — the very first element on page 1, styled to look like a letterhead (left-aligned, teal accent rule beneath it via a paragraph border) — rather than using the `Header`/`Footer` API. Body content renders consistently across desktop, web, and mobile Word clients, unlike headers.

```javascript
children: [
  new Paragraph({
    children: [ new ImageRun({ data: logoBuffer, type: 'png', transformation: { width: 120, height: 65 } }) ],
    alignment: AlignmentType.LEFT,
    spacing: { after: 120 },
    border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: BRAND.jewelTeal, space: 8 } },
  }),
  // title, body content follows normally
]
```

This means the "first page only" rule becomes simpler too: since the logo now lives in normal body flow rather than a header, it naturally only appears once, wherever you place that paragraph — no header/section trickery needed at all.

**The footer (page numbers, confidentiality line) can stay as a real `Footer`** — but given the header-image finding, treat footer reliability on mobile as unconfirmed too until a user explicitly confirms it. If someone reports a missing footer on mobile as well, the same inline-body fallback applies: put "Finperiti Ltd · Confidential" as a normal last line of body text instead of a Footer object.

## Standard letterhead pattern (first page)

**Logo block** (first page only, inline in the body — not a `Header`, per above):
- Finperiti logo, left-aligned, ~120x65px (matches the logo's native aspect ratio — recompute if using a different asset), via `ImageRun` as the first paragraph in the document body.
- A thin single-line rule beneath it in Jewel Teal (`0E9F90`), using that same paragraph's `border.bottom` (`BorderStyle.SINGLE`, size 6, space 8). This rule is a letterhead convention and is fine in documents — note this is different from slides, where the pptx skill explicitly forbids accent stripes/lines under titles. Don't carry that slide rule over here; the two mediums have different conventions.

**Footer** (every page):
- `Finperiti Ltd · Confidential · Page {CURRENT} of {TOTAL}` centered, Steel color (`5B6B7C`), small size (16 half-points ≈ 8pt).
- Use `PageNumber.CURRENT` / `PageNumber.TOTAL_PAGES` docx primitives, not hardcoded numbers.
- Render the numeral runs in JetBrains Mono (per brand-tokens.md's rule that mono is for precise/machine-read details); the surrounding words stay in Manrope.
- A subtle top border in Mist (`EAF0F1`) separates the footer from body text.

**Document title**: bold, Ink color (`08191C`), centered, ~16pt (size 32 half-points).

**Section headings**: bold, Petrol color (`0E4F5E`), Manrope, ~12pt (size 24 half-points).

**Body text**: Manrope, default black or Ink, justified alignment, ~160 twips spacing after each paragraph.

## Optional: brand gradient for hero elements

For a cover page or section-divider, use the brand gradient (see `brand-tokens.md`) as a hero band with the title layered on top, white, centered.

**Tested finding: don't use a floating image with `behindDocument: true` plus a separate live text run on top** — in this environment's docx→PDF rendering pipeline that combination silently fails (the image doesn't render at all), leaving white text invisible against the blank page. This looked like it should work and didn't; verify with a pixel-level check (not just visual assumption) if you ever revisit it.

**What actually works: bake the title text into the gradient image itself** with PIL, then insert that single flat image as a normal inline (non-floating) `ImageRun`. Manrope isn't installed as a system font in this environment, so use **Poppins Bold** as the closest available substitute for this specific baked-text case only (Poppins and Manrope are both geometric sans faces and read very similarly at display sizes) — this is a deliberate, narrow exception to the "always set font: Manrope" rule elsewhere in this guide, made only because the alternative (the floating/live-text approach) doesn't render at all.

```python
from PIL import Image, ImageDraw, ImageFont
draw = ImageDraw.Draw(gradient_img)  # from generate_gradient.py
font = ImageFont.truetype('/usr/share/fonts/truetype/google-fonts/Poppins-Bold.ttf', 72)
bbox = draw.textbbox((0, 0), text, font=font)
tw, th = bbox[2]-bbox[0], bbox[3]-bbox[1]
draw.text(((W-tw)/2 - bbox[0], (H-th)/2 - bbox[1]), text, fill='white', font=font)
```

After generating, verify it's real text and not a rendering failure: check that white pixels are a small percentage of the image (a few percent, not a large block) and that per-row white-pixel counts vary — a solid rectangle of white means something failed silently, not that you have a title.

**Never use the gradient as a fill behind body paragraphs or a table** — it's a hero/divider treatment only, not a running-content background.

## Implementation notes

- Set `font: 'Manrope'` on every `TextRun` (headings and body). Set color via the `color` property using the hex **without** the `#` prefix (docx-js convention).
- Embed the logo with `ImageRun({ data: <buffer>, type: 'png', transformation: { width, height } })` as an ordinary body paragraph (see "Critical: header images may not render at all on Word Mobile" above) — not inside a `Header`.
- Build the `Footer` with multiple `TextRun`s so the numeral children can carry a different font (JetBrains Mono) than the surrounding label text (Manrope).
- After generating, convert to PDF and visually inspect (per the docx skill's QA process) — specifically check: logo isn't stretched/distorted, the teal rule sits cleanly under the logo with no overlap, footer page numbers render correctly on every page, and heading colors are actually Petrol/Ink rather than Word's default theme blue (a common miss if the `color` prop was left off a TextRun). **Also confirm with the user directly if they're on Word Mobile** — this environment can only verify LibreOffice rendering, and mobile Word has shown real gaps that passed every check available here.

## When NOT to apply full letterhead branding

For very short/informal outputs (e.g., a one-paragraph internal note), a full header/footer treatment may be overkill — use judgment, and if in doubt, ask whether this is an external-facing or formal document (full branding) versus an internal draft (branding optional, but Manrope + Petrol headings are still a nice light touch and cost nothing extra).
