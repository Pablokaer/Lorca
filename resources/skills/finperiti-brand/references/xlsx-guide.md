# Applying Finperiti Brand to a Spreadsheet (.xlsx)

Read `references/brand-tokens.md` first for actual values. Read the `xlsx` skill first for base spreadsheet mechanics (openpyxl gotchas, recalculation, financial-model color conventions) — this file layers branding on top and does **not** override those mechanics.

## Critical: don't clash with the financial-model color convention

The xlsx skill's financial-model convention (blue = hardcoded inputs, black = formulas, green = cross-sheet links, red = cross-file links, yellow fill = key assumptions) is a **functional** color code that helps readers/auditors understand a model at a glance. **Never replace that with brand colors** — a model where inputs are Petrol instead of blue is actually less usable, not more branded. Brand colors apply to structural/decorative elements (headers, titles, tab colors, chart series), never to the input/formula color-coding itself.

## Where brand applies

**Sheet header/title row:**
- Reserve the top-left corner (roughly cell A1, spanning ~2 rows) exclusively for the logo — don't squeeze it next to or behind a merged title cell, and don't place it in the same column range as a chart. In testing, a small logo (under 100px) placed adjacent to a colored title fill was easy to miss entirely; give it real size (~150-160px wide, keeping native aspect ratio) and its own clear column(s).
- Put the title/report name in a merged cell starting a few columns **after** the logo (e.g. `C1:F1` if the logo occupies `A1:B1`), bold, Ink or Petrol text, left-aligned and vertically centered. Avoid filling this title cell with a solid brand-color background if the logo sits close by — a solid color band and a small logo compete for attention; prefer a plain background with bold colored text instead.
- Set row 1 tall enough (~30-35px height) to give the logo room without looking cramped; a thin gap row (short height) below it before the data starts reads cleaner than jamming the header row directly against the column headers.

**Column headers (row below the title/logo band):**
- Mist (`EAF0F1`) fill, Ink or Petrol bold text — a light, quiet band, not a loud color.

**Sheet tab color:**
- Set the tab color to Petrol (`0E4F5E`) via `worksheet.sheet_properties.tabColor` for brand consistency across multi-sheet workbooks.

**Charts:**
- Series colors in order: Petrol, Jewel Teal, Steel, Evergreen, Coral — same sequence as the pptx guide, for consistency across every Finperiti deliverable.
- Keep chart titles and axis labels legible (dark text, adequate size) — don't sacrifice readability for brand color.

**Borders/gridlines:**
- Table borders in Steel (`5B6B7C`) rather than default black, for a softer, on-brand look — optional, use judgment based on how formal the deliverable is.

## Optional: brand gradient for title banner

If a spreadsheet's title row/banner area is wide enough to be a visual moment, you can use the brand gradient instead of a flat Petrol fill — generate with `scripts/generate_gradient.py`. **Don't overlay title text on top of the inserted image** — openpyxl/Excel float inserted images above the cell grid, so text in the same cells can end up hidden behind the image rather than layered attractively on top of it (this is the same z-order problem as docx, for the same underlying reason: neither format's image layer is built for reliable text-on-image compositing). Instead, place the gradient image and the title text **side by side** — e.g. the gradient as a narrow decorative image in the first column(s), title text in the merged cells beside it — or put the gradient in its own banner row with no text in that row at all, and the title in the row below. This is optional polish either way; a flat Petrol fill with normal cell text is equally on-brand and has none of this friction. **Never** apply the gradient to data cells, input cells, or anywhere it could be mistaken for conditional formatting.

**Bar/column charts — use the gradient for single-series charts.** Per the user's standing preference, a single-series bar/column chart should use the brand gradient rather than a flat Petrol fill. openpyxl supports this natively via `GraphicalProperties.gradFill`:

```python
from openpyxl.chart.shapes import GraphicalProperties
from openpyxl.drawing.fill import GradientFillProperties, GradientStop, LinearShadeProperties

gp = GraphicalProperties()
gp.gradFill = GradientFillProperties(
    gsLst=[GradientStop(pos=0, srgbClr='0E4F5E'), GradientStop(pos=100000, srgbClr='0B7E72')],
    lin=LinearShadeProperties(ang=2700000, scaled=1),
)
chart.series[0].graphicalProperties = gp
```

**Multi-series charts (e.g., Budget vs Actual) keep flat, distinct brand colors per series** — same reasoning as the pptx guide: a shared gradient across series makes the legend meaningless. Only apply `gradFill` when a chart has exactly one series.

## Where NOT to brand

- Do not recolor formula/input cells away from the blue/black/green/red convention.
- Do not apply brand fill colors to cells the user will edit/fill in (those should stay clearly marked per the xlsx skill's own conventions — yellow fill, or whatever the existing file already uses).
- Do not sacrifice number formatting rules (currency, percentages, negative-in-parentheses per the xlsx skill) for a "branded" look — formatting correctness comes first, decoration second.

## QA additions on top of the xlsx skill's standard checks

- Confirm brand colors were applied only to headers/titles/tabs/charts, not to input or formula cells.
- Confirm the logo (if inserted) doesn't overlap or obscure any data cells.
- **Convert to PDF and visually check the logo is actually legible at real size** — don't just confirm the image embedded without errors. A logo under ~100px placed near a solid-fill title cell or close to a chart is easy to functionally lose even though the file technically contains it. Render it, look at it, and confirm a person opening the file would actually notice the branding.
- Run `recalc.py` as usual — branding changes don't affect formulas, but always verify nothing broke.
