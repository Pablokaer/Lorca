# Applying Finperiti Brand to a Native PDF (.pdf)

Read `references/brand-tokens.md` first for actual values. Read the `pdf` skill first for base PDF mechanics (reportlab Canvas/Platypus, pypdf, gotchas around subscript characters) — this file layers branding on top. This guide is for **creating a PDF directly** (reportlab) — not for filling forms or editing an existing PDF, which stay in the base `pdf` skill's territory.

## Important: fonts are embedded, not just referenced

Unlike docx/pptx/xlsx (where you set a font *name* and the opening application resolves it, possibly substituting if not installed), reportlab **embeds the actual font file** into the PDF at generation time. Manrope and JetBrains Mono are not installed in this environment, so they cannot be embedded — this isn't a "hope it's installed on the other end" situation like the other formats, it's a hard requirement to pick something embeddable now.

**Use Poppins as the standing substitute for Manrope in PDF output specifically.** Poppins is installed with a full weight range (Regular, Medium, Bold, plus italics) at `/usr/share/fonts/truetype/google-fonts/Poppins-*.ttf`, and is visually close to Manrope (both geometric sans faces) — closer than any reportlab base-14 font. Register it once per script:

```python
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont

pdfmetrics.registerFont(TTFont('Poppins', '/usr/share/fonts/truetype/google-fonts/Poppins-Regular.ttf'))
pdfmetrics.registerFont(TTFont('Poppins-Medium', '/usr/share/fonts/truetype/google-fonts/Poppins-Medium.ttf'))
pdfmetrics.registerFont(TTFont('Poppins-Bold', '/usr/share/fonts/truetype/google-fonts/Poppins-Bold.ttf'))
```

If that path doesn't exist in a future environment, fall back to reportlab's built-in `Helvetica`/`Helvetica-Bold` (always available, no embedding needed) rather than failing — but check for Poppins first, don't default to Helvetica out of laziness.

**JetBrains Mono isn't installed either.** For the rare data-label/mono use case, use reportlab's built-in `Courier` (base-14, always available, no embedding required) instead of hunting for a substitute — it's a fine stand-in for the narrow "precise machine-read detail" role this font plays per brand-tokens.md.

## Cover page — explaining what the document is

**Every multi-page Finperiti PDF should open with an explanatory cover page.** Unlike docx, reportlab's direct Canvas drawing means you don't need to bake this into a flat image first — draw the radial-glow background, then the logo and text directly, in order, and it just works (same reliability as the gradient-hero-band section below).

Structure (matches the pptx/docx cover templates in the other guides — same content, same layout logic):
1. **Background**: radial glow, full page — `make_radial_glow(W*3, H*3, center_xy=(0.9, 0.08))` (oversample ~3x page point-dimensions for a crisp `drawImage`, then let reportlab scale down).
2. **Logo** (white-text variant), top-right via `drawImage`.
3. **Eyebrow** — small, letter-spaced, Bright Teal (`#5DE6D2`). `Courier` (built-in, no registration needed) is a fine stand-in for the letter-spaced mono look here since JetBrains Mono isn't installed.
4. **Title lockup** — Poppins-Bold, white base word(s) + one Bright Teal accent word, drawn as two consecutive `drawString` calls with `stringWidth` used to position the second run right after the first.
5. **Subtitle** — Poppins-Bold, smaller, white, one or two lines.
6. **Tagline** — Poppins regular, off-white (`#E8F0EF`).
7. **Footer** — `finperiti® · Confidential` bottom-left, page number bottom-right, both Steel, Poppins.

```python
c.drawImage('cover-bg.png', 0, 0, width=W, height=H)
c.drawImage('assets/finperiti-logo-white-text.png', W-230, H-110, width=180, height=97, mask='auto')

c.setFont('Courier', 9)
c.setFillColor(HexColor('#5DE6D2'))
c.drawString(50, H-160, 'I N V E S T O R   S U M M A R Y   \u00b7   2 0 2 6')

c.setFont('Poppins-Bold', 34)
c.setFillColor(HexColor('#FFFFFF'))
c.drawString(50, H-220, 'finperiti ')
tw = c.stringWidth('finperiti ', 'Poppins-Bold', 34)
c.setFillColor(HexColor('#5DE6D2'))
c.drawString(50+tw, H-220, 'IQ')
# subtitle, tagline, footer follow the same drawString pattern
```

Tested end-to-end and rendered a close match to a real reference design — treat this as the default PDF cover, not a plain title page.

## Letterhead pattern (Canvas API)

**Same standing rule as docx: the logo appears on page 1 only — later pages get no header, just the footer.** For a single-page Canvas document this is moot (there's only one page), but for multi-page Platypus documents, reportlab actually makes this easier than docx: `SimpleDocTemplate.build()` takes separate `onFirstPage` and `onLaterPages` callbacks by design, so just don't draw the logo in the `onLaterPages` one.

```python
def first_page(c, doc):
    c.drawImage('assets/finperiti-logo-primary.png', 50, H-90, width=120, height=65, mask='auto')
    c.setStrokeColor(HexColor('#0E9F90'))
    c.setLineWidth(2)
    c.line(50, H-100, W-50, H-100)
    draw_footer(c, doc)  # footer still every page

def later_pages(c, doc):
    draw_footer(c, doc)  # footer only — no logo, no accent rule

doc.build(story, onFirstPage=first_page, onLaterPages=later_pages)
```

For raw single-page Canvas use (no Platypus flow), the header/footer snippet below still applies as-is since there's only one page to consider.

```python
from reportlab.pdfgen import canvas
from reportlab.lib.colors import HexColor

c = canvas.Canvas('output.pdf', pagesize=letter)
W, H = letter

# Logo, top-left
c.drawImage('assets/finperiti-logo-primary.png', 50, H-90, width=120, height=65, mask='auto')

# Teal accent rule beneath (same letterhead convention as docx — fine for documents, unlike slides)
c.setStrokeColor(HexColor('#0E9F90'))
c.setLineWidth(2)
c.line(50, H-100, W-50, H-100)

# Footer: page number + confidentiality line, Steel color, small size
c.setFont('Poppins', 8)
c.setFillColor(HexColor('#5B6B7C'))
c.drawCentredString(W/2, 40, f'Finperiti Ltd · Confidential · Page {page_num} of {total_pages}')
```

## Gradient hero band — the reliable approach

**Good news: PDF is the easiest of the four formats for text-over-gradient.** reportlab's Canvas draws directly in call order with no floating-object/anchor ambiguity (unlike docx, where the equivalent attempt silently failed to render at all — see docx-guide.md). Draw the gradient image, then draw the text on top in a later call — it just works:

```python
import sys
sys.path.insert(0, 'finperiti-brand/scripts')
from generate_gradient import make_gradient

grad_img = make_gradient(900, 150, 135)
grad_img.save('hero.png')
c.drawImage('hero.png', 50, H-280, width=W-100, height=90, mask='auto')

c.setFont('Poppins-Bold', 22)
c.setFillColor(HexColor('#FFFFFF'))  # contrast-safe across this gradient — see brand-tokens.md
text = 'Q3 2026 Investor Update'
tw = c.stringWidth(text, 'Poppins-Bold', 22)
c.drawString((W - tw) / 2, H - 240, text)
```

Still verify it worked rather than trusting it looks right — render to an image and check that white pixels in the band region are a small percentage (a few percent, real letterforms) rather than a large block (a silent failure, as happened with the docx floating-image attempt). A quick pixel check is cheap insurance:

```python
# crop the known band region from a rendered page image, then:
white_pct = 100 * white_mask.sum() / white_mask.size
# expect a few percent, not 30%+
```

**Never use the gradient behind body paragraphs or a table** — hero/divider treatment only, same rule as every other format.

## Charts in PDF

reportlab's native chart support (`reportlab.graphics.charts`) is primitive compared to pptx/xlsx's charting. For anything beyond a very simple bar chart, it's more reliable to generate the chart as an image (matplotlib, with brand colors: Petrol/Jewel Teal/Steel/Evergreen/Coral in that sequence for categorical data) and embed it via `drawImage`, rather than fighting reportlab's chart flowables. Single-series gradient bars (matching the pptx/xlsx gradient rule) are possible via a matplotlib colormap trick but are enough extra effort that flat brand colors are a reasonable default for PDF charts unless the user specifically asks for the gradient treatment here too.

## QA additions on top of the pdf skill's standard checks

- Render to images (`pdftoppm`) and pixel-check any text-on-gradient placement as shown above — don't assume it worked.
- Confirm Poppins actually embedded (not silently substituted) by checking the PDF's font list: `pypdf`'s `reader.pages[0]['/Resources']['/Font']` or simply that text renders instead of boxes/missing-glyph markers.
- Confirm logo aspect ratio wasn't distorted by mismatched width/height in `drawImage`.
