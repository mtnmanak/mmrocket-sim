"""
Raw text/structure extraction from the AeroTech/RCS document set, for
build-nozzle-db.mjs. Reads only; writes a single JSON document to stdout.

WHY PYTHON, in a repo whose pipeline is otherwise Node (2026-09-08): the source
is 324 vector PDFs whose LIST OF MATERIAL tables have to be read POSITIONALLY,
and the repo has no PDF library at all — `ls node_modules | grep pdf` is empty,
and the house rule is no new app dependencies. PyMuPDF is already installed on
this machine (1.28.0), so the extractor is Python and everything that INTERPRETS
what it finds — the dash-number rule, the Medusa area sums, the join to
motors.json — stays in the .mjs beside the other pipeline scripts.

WHAT IS AND IS NOT DONE HERE. This file extracts FACTS: which words sit in which
table cell, what a store page's summary paragraph says, which numbers a drawing
prints. It makes no judgement about what any of them mean. That split is
deliberate: a judgement call in a language nobody else in this repo reads is a
judgement call nobody will review.

THE ONE HARD PART — reading a drawing's LIST OF MATERIAL. `page.get_text()`
returns the table's words in PDF content order, which jumbles the cells: the
N4000W-PS nozzle row comes back as the description and the part number on two
different lines, and a naive line-adjacency parse resolved a nozzle part in only
27 of the 324 drawings. Two things fix it, and both are needed:

  1. ROTATION. 181 of the 324 drawings are drawn sideways — every line has a
     text direction of (0,-1), so what looks like a "row" of constant y is
     really a COLUMN. `dominant_dir`/`xform` rotate every word's box into
     reading orientation first. Without this the header is never found at all.
  2. Y-CLUSTERING WITH A TOLERANCE. Cells in one row are not at identical y
     (the N4000W-PS part number sits 1.1 pt below its own description), so
     words are clustered into rows within 3 pt rather than bucketed on an exact
     key, and the x-band is clipped to the LIST OF MATERIAL columns using the
     x of the "QTY" header word — otherwise the notes down the left of the
     sheet merge into the table rows.

With both, all 324 drawings yield a header and a nozzle row.

Usage: python extract-nozzle-pdfs.py "<RCS Schematics folder>" ["<instruction sheet>" ...]

Each further argument is an instruction sheet to read, as a path under the set's
`Instructions` folder; build-nozzle-db.mjs passes the ones it transcribes a
nozzle line from (INSTRUCTION_SHEET_NOZZLES), and no other is read.
"""
from datetime import datetime, timezone
import calendar
import email
import email.utils
import glob
import html
import json
import os
import re
import sys

# `import pymupdf`, not `import fitz`. PyMuPDF renamed its module and the old
# name now prints a deprecation warning ON STDOUT — which is this script's
# output channel, so build-nozzle-db.mjs fed that warning to JSON.parse and died
# with "Unexpected token 'w'". Same library, current name (2026-09-13).
import pymupdf as fitz

# THE SAME CHANNEL, the other way in (audit 2026-09-22). MuPDF reports a damaged
# file — a truncated download, a font with no metrics table — as a
# "MuPDF error: ..." line, and PyMuPDF prints those to STDOUT by default. One bad
# PDF among the 1,074 would put that line ahead of the JSON and fail
# build-nozzle-db.mjs's JSON.parse, the very failure the import rule above was
# meant to end. Measured on a truncated copy of a drawing in this set: the line
# went to stdout, and after this call it goes to stderr, which the builder's
# execFileSync passes through to the console while the JSON stays clean.
fitz.set_messages(stream=sys.stderr)


# ----------------------------------------------------------------- PDF tables

def dominant_dir(page):
    """The writing direction most of this page's characters use, rounded."""
    counts = {}
    for block in page.get_text("dict")["blocks"]:
        for line in block.get("lines", []):
            key = tuple(round(v) for v in line["dir"])
            counts[key] = counts.get(key, 0) + sum(len(s["text"]) for s in line.get("spans", []))
    return max(counts.items(), key=lambda kv: kv[1])[0] if counts else (1, 0)


def xform(direction):
    """Rotation that carries `direction` to (1,0), i.e. to normal reading order."""
    if direction == (0, -1):
        return lambda x, y: (-y, x)
    if direction == (0, 1):
        return lambda x, y: (y, -x)
    if direction == (-1, 0):
        return lambda x, y: (-x, -y)
    return lambda x, y: (x, y)


def norm_words(page):
    """Every word as (x0, y0, x1, y1, text) in reading orientation."""
    f = xform(dominant_dir(page))
    out = []
    for word in page.get_text("words"):
        x0, y0, x1, y1, text = word[:5]
        a = f(x0, y0)
        b = f(x1, y1)
        out.append((min(a[0], b[0]), min(a[1], b[1]), max(a[0], b[0]), max(a[1], b[1]), text))
    return out


# A LIST OF MATERIAL row, once its cells are back in order:
#   QTY | PART NUMBER | DESCRIPTION ... | ITEM
# The part number allows "()" because the 98 mm modified-mould parts are
# written 01800-4(M); it allows "/" and "." because 03040-9, 98FSDSS and
# ISP28-601901 all appear in the same column.
LOM_ROW = re.compile(r'^(\d+)\s+([A-Z0-9][A-Z0-9\-./()]*)\s+(.+?)\s+(\d+)$')


def cluster_rows(words, ytol):
    """Group words by the running centre line, in visual order."""
    cur, cur_y = [], None
    for w in sorted(words, key=lambda w: w[1] + w[3]):
        centre = (w[1] + w[3]) / 2
        if cur_y is None or abs(centre - cur_y) <= ytol:
            cur.append(w)
            cur_y = centre if cur_y is None else (cur_y * (len(cur) - 1) + centre) / len(cur)
        else:
            yield cur
            cur, cur_y = [w], centre
    if cur:
        yield cur


def lom_word_rows(words, ytol=3.0):
    """LIST OF MATERIAL rows in coordinate order, or None without a LOM header."""
    labels = (w for w in words if w[4].upper() in ('QTY', 'DESCRIPTION', 'NUMBER', 'PART'))
    for group in cluster_rows(labels, ytol):
        texts = {w[4].upper() for w in group}
        if 'QTY' in texts and 'DESCRIPTION' in texts and ('NUMBER' in texts or 'PART' in texts):
            qty_x = min(w[0] for w in group if w[4].upper() == 'QTY')
            # Clip to the table's own columns; the left of the sheet is notes and views.
            band = (w for w in words if w[0] >= qty_x - 10)
            return [sorted(row, key=lambda w: w[0]) for row in cluster_rows(band, ytol)]
    return None


def lom_rows(page, ytol=3.0):
    """Reconstructed LIST OF MATERIAL text rows, or None if this page has no LOM."""
    rows = lom_word_rows(norm_words(page), ytol)
    return None if rows is None else [" ".join(w[4] for w in row) for row in rows]


def page_text(doc):
    """All of a document's text, whitespace collapsed."""
    return re.sub(r'\s+', ' ', " ".join(p.get_text() for p in doc)).strip()


# ------------------------------------------------------------- store pages

def mhtml_text(path):
    """Visible text and the recorded UTC capture date of a saved store page."""
    msg = email.message_from_bytes(open(path, 'rb').read())
    try:
        captured = email.utils.parsedate_to_datetime(msg.get('Date', ''))
        if captured.tzinfo is None:
            captured = datetime.fromtimestamp(calendar.timegm(captured.timetuple()), timezone.utc)
        read_on = captured.astimezone(timezone.utc).date().isoformat()
    except (ValueError, OverflowError, OSError):
        read_on = None
    body = None
    for part in msg.walk():
        if part.get_content_type() == 'text/html':
            body = part.get_payload(decode=True).decode('utf-8', 'replace')
            break
    if body is None:
        return '', read_on
    text = re.sub(r'(?is)<(script|style)[^>]*>.*?</\1>', ' ', body)
    text = re.sub(r'(?s)<[^>]+>', ' ', text)
    return re.sub(r'\s+', ' ', html.unescape(text)).strip(), read_on


# The product's OWN summary, cut off before "Related Products" — the related
# block quotes six other parts' dimensions and would poison every match.
SUMMARY = re.compile(r'Summary (.*?) (?:Updating Order Details|Related Products|Customer Reviews)')
PRODUCT_CODE = re.compile(r'Product Code:\s*([A-Za-z0-9][A-Za-z0-9\-]*)')

# A three-decimal (or two-decimal) inch callout on a drawing. Bare, unlabelled:
# the drawings dimension the part with leader lines, so these are only ever used
# to CONFIRM a number a labelled source already gave.
CALLOUT = re.compile(r'(?<![\d.])(\d{0,2}\.\d{2,3})(?![\d])')
with open(os.path.join(os.path.dirname(__file__), 'nozzle-measurement.json'), encoding='utf8') as grammar_file:
    MEASUREMENT = json.load(grammar_file)

# Read the whole labelled token before validating it, including malformed fractions and exponents.
FRACTION_TAIL = MEASUREMENT['fractionTail'].replace('{slash}', MEASUREMENT['slash'])
MEASUREMENT_END = rf"(?!{MEASUREMENT['adjacent']}|{FRACTION_TAIL})"
NUMBER_TOKEN = rf"({MEASUREMENT['numberLike']}(?:{FRACTION_TAIL})*)"
MEASUREMENT_TOKEN = rf"(?<!{MEASUREMENT['adjacent']}){NUMBER_TOKEN}"
FRACTION_PREFIX = re.compile(MEASUREMENT['fractionPrefix'].replace('{slash}', MEASUREMENT['slash']) + r'$')
DECIMAL = re.compile(MEASUREMENT['decimal'])
NOZZLE_PART = re.compile(r'(?:0\d{4}|ISP[\dA-Z-]+|Q-[\dA-Z]+)(?:-[\dA-Z]+)?')
DASH_PART = re.compile(r'(?:0\d{4}|ISP[\dA-Z-]+)-[\w()]+')
DASH_THROAT = re.compile(r'^NOZZLE\s+DRILLED\s+' + NUMBER_TOKEN + MEASUREMENT_END)
DASH_EXIT = re.compile(MEASUREMENT_TOKEN + r'"?\s*(?:EXIT|De)\b', re.I)
TITLE_DIMENSION = re.compile(MEASUREMENT_TOKEN + r'"\s*(EXIT|THROAT)\b', re.I)
# AeroTech's own statement of the rule this database rests on.
DASH_RULE = re.compile(r'DASH NUMBERS INDICATE IN-HOUSE MACHINING OF THROAT DIAMETER', re.I)


def measurement_matches(pattern, text, start=0):
    # Python re cannot use this variable-width prefix in a lookbehind.
    for match in pattern.finditer(text, start):
        if not FRACTION_PREFIX.search(text, 0, match.start(1)):
            yield match


def dash_descriptions(lines, parts, centre):
    """Pair a dash part with its nearest nozzle description to the right."""
    candidates = []
    for part_index, part in enumerate(parts):
        for line_index, line in enumerate(lines):
            cells = [w for w in line if w[0] >= part[2]]
            if not cells or cells[0][4] != 'NOZZLE':
                continue
            offset = abs(centre(cells[0]) - centre(part))
            if offset <= 6.5:
                candidates.append((offset, part_index, line_index, cells))
    # Claim aligned cells first so an offset in one row cannot steal a
    # description already aligned with the next part.
    used_parts, used_lines = set(), set()
    for _, part_index, line_index, cells in sorted(candidates):
        if part_index in used_parts or line_index in used_lines:
            continue
        used_parts.add(part_index)
        used_lines.add(line_index)
        yield part_index, cells


def nozzle_geometry(doc):
    """Read the title above SCALE and the dash table's same-row cells separately."""
    result = {'dashRows': []}
    for page in doc:
        words = norm_words(page)
        centre = lambda w: (w[1] + w[3]) / 2
        table_y = [centre(row[0]) for row in lom_word_rows(words) or []
                   if LOM_ROW.fullmatch(' '.join(w[4] for w in row))]
        dash_parts = sorted((w for w in words if DASH_PART.fullmatch(w[4])), key=centre)
        lines = [sorted(row, key=lambda w: w[0]) for row in cluster_rows(words, 2.0)]
        # A drilled description belongs to the table even when its offset is
        # too large to assign it to a specific dash part.
        for index, line in enumerate(lines):
            start = next((a for a, b in zip(line, line[1:]) if a[4] == 'NOZZLE' and b[4] == 'DRILLED'
                          and any(part[2] <= a[0] for part in dash_parts)), None)
            if start is None:
                continue
            table_y.append(centre(start))
            # An ITEM number may follow the description on its line.
            description = [w for w in line if w[0] >= start[0]]
            if description[-1][4].isdecimal():
                description.pop()
            if description[-1][4].endswith(','):
                # The rest of a wrapped description starts near its left edge,
                # within one row pitch below it.
                continuation = next((w for following in lines[index + 1:] for w in following
                                     if abs(w[0] - start[0]) <= 10 and centre(w) - centre(start) <= 12), None)
                if continuation is not None:
                    table_y.append(centre(continuation))
        for part_index, cells in sorted(dash_descriptions(lines, dash_parts, centre)):
            part = dash_parts[part_index]
            description = ' '.join(w[4] for w in cells)
            table_y.append(centre(cells[0]))
            throat = DASH_THROAT.match(description)
            if throat and DECIMAL.fullmatch(throat[1]):
                exit_d = next((m for m in measurement_matches(DASH_EXIT, description, throat.end())
                               if DECIMAL.fullmatch(m[1])), None)
                row = [part[4], throat[1]]
                if exit_d:
                    row.append(exit_d[1])
                result['dashRows'].append(row)
        for scale in (w for w in words if w[4] == 'SCALE'):
            x, y = scale[0], centre(scale)
            # The RCS title cell is above SCALE / SHEET, below the LOM table.
            if not any(w[4] == 'SHEET' and w[0] > x and abs(centre(w) - y) < 4 for w in words):
                continue
            # The dash table's part column is left of SCALE. Its lowest part
            # bounds the title even if the description lacks a drilled throat
            # or the dimension cell is vertically offset within the row.
            title_top = max((part[3] for part in dash_parts if part[2] < x - 2
                             and 5 < y - centre(part) <= 48), default=y - 48)
            title = [w for w in words if w[0] >= x - 2 and title_top <= centre(w) < y - 5
                     and not any(abs(centre(w) - row_y) <= 3 for row_y in table_y)]
            parts = [w[4] for w in title if NOZZLE_PART.fullmatch(w[4])]
            # This cell may contain a title for a part identified only by filename.
            if len(parts) == 1:
                result['titlePartNo'] = parts[0]
            title_text = ' '.join(w[4] for line in cluster_rows(title, 3.0)
                                  for w in sorted(line, key=lambda w: w[0]))
            for match in measurement_matches(TITLE_DIMENSION, title_text):
                number, kind = match.groups()
                if DECIMAL.fullmatch(number):
                    value = float(number)
                    if 0 < value < float('inf'):
                        result.setdefault(f'title{kind.title()}In', value)
    return result


# A row of the REVISIONS block every RCS drawing carries:
#   "FUTURE C PER EO 'C', NEW HIGH POWER NOZZLE 8 / 19 / 04"
# Added 2026-09-08. It is the only thing on a sheet that dates its own content,
# and without it the build picked between two sheets for one motor by FILENAME
# ("New" beats "Original"), which is blind to a dated engineering order. The
# K1100T is the case: its -L sheet carries the 2004 "NEW HIGH POWER NOZZLE"
# revision and the 01670-3 that goes with it, while -M/-S/-X stop at a 2002
# delay-system revision and still show the Medusa. Majority-of-sheets voted
# 3-1 for the superseded part.
REVISION = re.compile(
    r'FUTURE\s+([A-Z])\b(.{0,80}?)(\d{1,2}\s*/\s*\d{1,2}\s*/\s*\d{2,4})')
# Which revisions are ABOUT the nozzle — the word in the revision's own text.
REV_NOZZLE = re.compile(r'NOZZLE', re.I)

# The motor a sheet's own TITLE BLOCK names. Added 2026-10-01, because a FILE
# NAME is not the sheet: DMS Motor Designs/38mm/H218T-14A.pdf is titled
# H219T-14A. The two families title a sheet differently, so each form has its
# own pattern:
#
#   DMS          "H219T-14A DMS™ MOTOR ASSEMBLY"
#   reload kit   "HP 54/1706 MOTOR WITH K1100T-L RMS-PLUS™ RELOAD KIT ASSY DWG",
#                "RMS-29/40-120 MOTOR WITH 2-GRAIN G53-5FJ RELOAD KIT ASSY DWG"
#   LMS          "HP 54MM S/U K250W-P LOADABLE MOTOR SYSTEM ASSY DWG"
#
# On these sheets "MOTOR WITH" and "S/U" appear in the title block and nowhere
# else. "MOTOR ASSEMBLY" does not: every reload-kit sheet's notes open "NOTES:
# 1. MOTOR ASSEMBLY SHOWN WITH ...", and two sheets, one in each family, add
# "BEFORE PROCEEDING WITH MOTOR ASSEMBLY!". So THE DESIGNATION MUST LOOK LIKE
# ONE: an impulse letter, then the thrust. The first pattern took any word
# before "MOTOR ASSEMBLY" and read "1." on all 324 reload-kit sheets and "WITH"
# on those two, while this comment said it found exactly one title on each
# sheet. Only the two DMS joins read it, so no row moved, but a join resting on
# a reload kit's title block could never have held.
#
# Read on all 375 sheets on 2026-10-01, these find exactly one title on each.
# It is not the file's designation on 43. On 38 reload-kit sheets only the delay
# or plug tag differs (H165R for H165R-L, K1800ST-P for K1800ST-PS). On five the
# rest differs too, as the sheets print it: H218T-14A.pdf is titled H219T-14A,
# I205W-14A.pdf I205NT-14A, M1340W-PS.pdf M1340W-PS-PS, K1000T-P K1000W-P and
# M1075DM-PS M1075M-PS. Reported, never trusted on its own: the I205W sheet's
# grains and length are the I205W's whatever its title says, so the builder uses
# this only to check an entry that quotes it.

# A designation as a title block prints one: "K1100T-L", "C3.4-PT",
# "HP-G138T-14A", "M1340W-PS-PS".
DESIGNATION = r'((?:HP-)?[A-O]\d+(?:\.\d+)?[A-Z]*(?:-[A-Z0-9]+)*)'
LMS_TITLE = re.compile(r'S/U\s+' + DESIGNATION + r'\s+LOADABLE MOTOR SYSTEM\b')
TITLE_BLOCKS = (
    re.compile(DESIGNATION + r'\s+(?:DMS\S*\s+)?MOTOR\s+ASSEMBLY'),
    re.compile(r'MOTOR\s+WITH\s+(?:\d+-GRAIN\s+)?' + DESIGNATION),
    re.compile(r'S/U\s+' + DESIGNATION),
)


def title_block_designations(text):
    """The motors the sheet's title block names, in the order its text gives them."""
    found = sorted((m.start(1), m.group(1)) for pattern in TITLE_BLOCKS for m in pattern.finditer(text))
    return [name for _, name in found]


def revisions(text):
    """Every REVISIONS row as {letter, text, date, isoDate, mentionsNozzle}.

    `isoDate` is sortable; a two-digit year is 19xx for 90-99 and 20xx below
    that, which covers 1990-2089 and therefore every sheet in this set (the
    oldest is 1999). Rows whose date will not parse keep isoDate None and sort
    last, so a broken date can never win a pick.
    """
    out = []
    for letter, body, date in REVISION.findall(re.sub(r'\s+', ' ', text)):
        parts = [p.strip() for p in date.split('/')]
        iso = None
        if len(parts) == 3 and all(p.isdigit() for p in parts):
            mm, dd, yy = (int(p) for p in parts)
            year = yy if yy > 99 else (1900 + yy if yy >= 90 else 2000 + yy)
            if 1 <= mm <= 12 and 1 <= dd <= 31:
                iso = '%04d-%02d-%02d' % (year, mm, dd)
        body = body.strip(' ,-')
        out.append({'letter': letter, 'text': body, 'date': date.strip(),
                    'isoDate': iso, 'mentionsNozzle': bool(REV_NOZZLE.search(body))})
    return out


def main(root, instruction_files=()):
    out = {'root': os.path.abspath(root), 'assemblies': [], 'specPages': [],
           'nozzleDrawings': [], 'certNozzles': [], 'instructionSheets': []}

    # TWO DOCUMENT FAMILIES, read the same way (2026-09-13).
    #
    # "Motor Assembly Drawings" is the reload kit's parts list, so it exists
    # only for RELOADABLE motors. "DMS Motor Designs" is the same drawing, in
    # the same LIST OF MATERIAL format, for AeroTech's single-use DMS line —
    # 51 sheets, 29 mm to 152 mm, and 50 of them name a nozzle part from the
    # very same families (01500, 01550, 01670, 01770, 01800, 01880).
    #
    # THIS FOLDER WAS FOUND ON 2026-09-08 AND NOT READ FOR FIVE DAYS. The gap
    # note in nozzles.json recorded that it existed, quoted the M1340W-PS
    # nozzle row out of it, and deferred it as "a decision rather than a fix" —
    # a deferral that was never put to the owner, so it was not a decision, it
    # was a drop. Eric asked the obvious question on 2026-09-13: the motor
    # designs carry the nozzle part number, which is the whole method, so why
    # were they not read? No good answer. They are read now.
    #
    # The difference that matters downstream: a DMS folder is the CASING SIZE
    # ("29mm"), not a reload case family ("RMS-29-180 High Power"), so the
    # folder cannot tie-break the catalogue join the way it does for reloadable
    # sheets. `docFamily` is carried so the .mjs can tell them apart.
    for family, sub in (('reloadable', 'Motor Assembly Drawings'), ('dms', 'DMS Motor Designs')):
        asm_root = os.path.join(root, sub)
        for path in sorted(glob.glob(os.path.join(asm_root, '**', '*.pdf'), recursive=True)):
            rel = os.path.relpath(path, asm_root).replace(os.sep, '/')
            doc = fitz.open(path)
            rows, found_header = [], False
            for page in doc:
                page_rows = lom_rows(page)
                if page_rows is None:
                    continue
                found_header = True
                for line in page_rows:
                    m = LOM_ROW.match(line)
                    if not m:
                        continue
                    rows.append({'qty': m.group(1), 'part': m.group(2),
                                 'desc': m.group(3).strip(), 'item': m.group(4), 'raw': line})
            text = page_text(doc)
            # Does the designation the filename claims actually appear on the sheet?
            # Provenance, not parsing: a filename is a claim until the drawing agrees.
            designation = re.sub(r'\s*\([^)]*\)\s*$', '', os.path.basename(path)[:-4])
            designation = re.sub(r'\s+(?:2-Grain|LMS)\b.*$', '', designation, flags=re.I)
            designation = re.sub(r'\s+Assembly.*$', '', designation, flags=re.I)
            # DMS filenames add a note after the designation on two sheets
            # ("O5500X-PS dimensioned", "O6000W-P exterior dimensions"); strip it so
            # the two O5500X-PS sheets resolve to one motor instead of two.
            designation = re.sub(r'\s+(?:dimensioned|exterior dimensions).*$', '', designation, flags=re.I).strip()
            squash = lambda s: re.sub(r'[^A-Z0-9]', '', s.upper())
            # The sheet often prints the motor WITHOUT the delay tag the filename
            # carries ("H165R" for H165R-L) or with a different one (the K1800ST-PS
            # sheet says K1800ST-P, and so does thrustcurve.org), so the stem is
            # reported separately rather than counted as a failure to corroborate.
            stem = re.sub(r'-(?:S|M|L|X|P|PS|\d+A)$', '', designation)
            # caseFolder is the first path segment of a nested sheet. The
            # builder refuses sheets with no casing size before joining them.
            nested = '/' in rel
            out['assemblies'].append({
                'file': rel,
                'docFamily': family,
                'caseFolder': rel.split('/')[0] if nested else '',
                'atFamilyRoot': not nested,
                'designationFromFile': designation,
                'foundLomHeader': found_header,
                'designationOnSheet': squash(designation) in squash(text),
                'designationStemOnSheet': squash(stem) in squash(text),
                'titleBlockDesignations': title_block_designations(text),
                'lmsTitleDesignations': LMS_TITLE.findall(text),
                'revisions': revisions(text),
                'lomRows': rows,
            })

    # INSTRUCTION SHEETS, only the ones the builder names (2026-10-01). A reload
    # kit's instruction sheet sometimes carries the motor's own parts list, and
    # for L1365M-PS that list is the only document naming its nozzle. Reading
    # all 213 takes about 40 s, and several carry a GENERIC drawing ("MAY BE A
    # GENERIC REPRESENTATION"), so none is read unless asked for. Two tables sit
    # side by side on those pages, so a row here can hold one line of each: the
    # rows are reported as read, and the builder checks its transcription
    # against them rather than parsing them.
    ins_root = os.path.join(root, 'Instructions')
    for rel in instruction_files:
        path = os.path.join(ins_root, rel)
        if not os.path.isfile(path):
            out['instructionSheets'].append({'file': rel, 'found': False, 'pages': []})
            continue
        pages = []
        for number, page in enumerate(fitz.open(path), start=1):
            rows = lom_rows(page)
            if rows is not None:
                pages.append({'page': number, 'rows': rows})
        out['instructionSheets'].append({'file': rel, 'found': True, 'pages': pages})

    noz_root = os.path.join(root, 'Nozzles')
    for path in sorted(glob.glob(os.path.join(noz_root, '*.mhtml'))):
        text, read_on = mhtml_text(path)
        code = PRODUCT_CODE.search(text)
        summary = SUMMARY.search(text)
        out['specPages'].append({
            'file': 'Nozzles/' + os.path.basename(path),
            'productCode': code.group(1) if code else None,
            'readOn': read_on,
            'title': os.path.basename(path)[:-6].replace('_', '"'),
            'summary': summary.group(1).strip() if summary else None,
        })

    # Tripoli's certification letters carry two fields nothing else in the set
    # does: "Nozzle Throat Diameter (in)" and "Nozzle Exit Cone Diameter (in)",
    # measured by the certifying body rather than stated by the maker. Only 12
    # of the 312 letters have them and every one is a 1997-2001 test, so they
    # are a CROSS-CHECK on an independent source, never an input — the builder
    # compares and reports, and the current drawings win.
    out['certNozzles'] = []
    cert_root = os.path.join(root, 'Cert Docs')
    for path in sorted(glob.glob(os.path.join(cert_root, '**', '*.pdf'), recursive=True)):
        text = page_text(fitz.open(path))
        decimal = '(' + MEASUREMENT['decimal'] + ')' + MEASUREMENT_END
        throat = re.search(r'Nozzle Throat Diameter \(in\):\s*' + decimal, text)
        exit_d = re.search(r'Nozzle Exit Cone Diameter \(in\):\s*' + decimal, text)
        if not (throat and exit_d and all(0 < float(m[1]) < float('inf') for m in (throat, exit_d))):
            continue
        tested = re.search(r'Test Date:\s*([\d/]+)', text)
        until = re.search(r'Certified Until:\s*([\d/]+)', text)
        out['certNozzles'].append({
            'file': os.path.relpath(path, root).replace(os.sep, '/'),
            'designation': os.path.basename(path)[:-4],
            'throatIn': float(throat.group(1)),
            'exitIn': float(exit_d.group(1)),
            'testDate': tested.group(1) if tested else None,
            'certifiedUntil': until.group(1) if until else None,
        })

    for path in sorted(glob.glob(os.path.join(noz_root, '*.pdf'))):
        with fitz.open(path) as doc:
            text = page_text(doc)
            geometry = nozzle_geometry(doc)
        out['nozzleDrawings'].append({
            'file': 'Nozzles/' + os.path.basename(path),
            'callouts': sorted({float(v) for v in CALLOUT.findall(text)}),
            **geometry,
            'statesDashNumberRule': bool(DASH_RULE.search(text)),
            'revisions': revisions(text),
            'text': text,
        })

    json.dump(out, sys.stdout, indent=1)


if __name__ == '__main__':
    if len(sys.argv) < 2:
        sys.exit('usage: extract-nozzle-pdfs.py "<RCS Schematics folder>" ["<instruction sheet>" ...]')
    main(sys.argv[1], sys.argv[2:])
