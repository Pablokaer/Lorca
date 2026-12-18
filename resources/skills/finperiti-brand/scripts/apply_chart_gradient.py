#!/usr/bin/env python3
"""
Applies the Finperiti brand gradient (Petrol -> Teal, ~135deg) to bar/column
chart series in a .pptx file, by post-processing the chart XML directly.
pptxgenjs has no gradient-fill API at all (see pptx skill gotchas), so this
is the only way to get a gradient onto a native PowerPoint chart rather than
falling back to a rendered image (which the pptx skill also advises against
for native-chartable content).

IMPORTANT RULE: only apply this to charts with a SINGLE data series. A
multi-series chart (e.g. Budget vs Actual) needs distinct flat colors per
series so the legend stays meaningful — applying the same gradient to every
series makes them visually indistinguishable. This script enforces that by
default; pass --force to override for a specific series index if you have
a deliberate reason to.

Usage:
  python3 apply_chart_gradient.py <deck.pptx> [--chart N] [--series N] [--force]

  <deck.pptx>   path to the pptx, edited in place
  --chart N     which chart part to target if a deck has more than one
                (1-based, matches ppt/charts/chartN.xml); default: all charts
  --series N    which series within the chart to target (0-based);
                default: only series 0, and only if the chart has exactly
                one series (use --force to bypass the single-series check)
"""
import sys
import re
import zipfile
import shutil
import argparse

PETROL = '0E4F5E'
TEAL_END = '0B7E72'
ANGLE_OOXML = 2700000  # 45deg in 60,000ths-of-a-degree units; visually close to the brand's diagonal

GRAD_XML = (
    '<a:gradFill><a:gsLst>'
    f'<a:gs pos="0"><a:srgbClr val="{PETROL}"/></a:gs>'
    f'<a:gs pos="100000"><a:srgbClr val="{TEAL_END}"/></a:gs>'
    '</a:gsLst>'
    f'<a:lin ang="{ANGLE_OOXML}" scaled="1"/>'
    '</a:gradFill>'
)

SOLID_FILL_RE = re.compile(r'<a:solidFill><a:srgbClr val="[0-9A-Fa-f]{6}"/></a:solidFill>')
SERIES_RE = re.compile(r'<c:ser>.*?</c:ser>', re.DOTALL)


def process_chart_xml(xml, series_filter, force):
    series_blocks = list(SERIES_RE.finditer(xml))
    if not series_blocks:
        return xml, 0

    if series_filter is None:
        if len(series_blocks) > 1 and not force:
            print(f"  Skipping: chart has {len(series_blocks)} series — pass --series N --force "
                  f"to target one deliberately, or leave multi-series charts with flat brand colors.")
            return xml, 0
        target_indices = [0] if len(series_blocks) >= 1 else []
    else:
        if len(series_blocks) > 1 and not force:
            print(f"  Refusing: chart has {len(series_blocks)} series, --series requires --force too.")
            return xml, 0
        target_indices = [series_filter]

    changed = 0
    out = xml
    offset = 0
    for i in target_indices:
        if i >= len(series_blocks):
            continue
        block = series_blocks[i]
        block_text = block.group(0)
        new_block_text, n = SOLID_FILL_RE.subn(GRAD_XML, block_text, count=1)
        if n:
            start, end = block.start() + offset, block.end() + offset
            out = out[:start] + new_block_text + out[end:]
            offset += len(new_block_text) - len(block_text)
            changed += 1
    return out, changed


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('pptx_path')
    ap.add_argument('--chart', type=int, default=None)
    ap.add_argument('--series', type=int, default=None)
    ap.add_argument('--force', action='store_true')
    args = ap.parse_args()

    tmp_path = args.pptx_path + '.tmp'
    shutil.copy(args.pptx_path, tmp_path)

    with zipfile.ZipFile(tmp_path, 'r') as zin:
        names = zin.namelist()
        chart_parts = sorted(n for n in names if re.match(r'ppt/charts/chart\d+\.xml$', n))
        contents = {n: zin.read(n) for n in names}

    total_changed = 0
    for idx, part in enumerate(chart_parts, start=1):
        if args.chart is not None and idx != args.chart:
            continue
        xml = contents[part].decode('utf-8')
        new_xml, changed = process_chart_xml(xml, args.series, args.force)
        if changed:
            contents[part] = new_xml.encode('utf-8')
            total_changed += changed
            print(f"{part}: applied gradient to {changed} series")

    with zipfile.ZipFile(args.pptx_path, 'w', zipfile.ZIP_DEFLATED) as zout:
        for name, data in contents.items():
            zout.writestr(name, data)

    print(f"Done. {total_changed} series updated across {len(chart_parts)} chart part(s).")


if __name__ == '__main__':
    main()
