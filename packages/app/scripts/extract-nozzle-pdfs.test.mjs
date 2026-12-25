import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import measurementCases from './nozzle-measurement.test.json' with { type: 'json' };

/**
 * extract-nozzle-pdfs.py's STDOUT IS A JSON CHANNEL, and nothing else may reach
 * it (audit 2026-09-22).
 *
 * build-nozzle-db.mjs does `JSON.parse(execFileSync(python, [extractor]))`, so
 * a single stray line ahead of the document fails the whole build. That
 * happened once through the old `import fitz` deprecation warning; the second
 * way in was MuPDF's own "MuPDF error: ..." lines, which PyMuPDF prints to
 * stdout by default and which any damaged PDF in a 1,074-file download
 * produces. The extractor now routes them to stderr.
 *
 * RUNS ONLY WHERE THE EXTRACTOR CAN. It needs Python with PyMuPDF, which exist
 * on the machine that holds `docs/RCS Schematics` and nowhere else — not on CI,
 * and not on the laptop — exactly like the builder itself. Where they are
 * missing the extractor cannot run at all, so there is no channel to check;
 * this is the check for the one machine where a damaged PDF can reach it.
 */
const here = dirname(fileURLToPath(import.meta.url));
const python = process.env.PYTHON ?? 'python';
const hasPyMuPDF = spawnSync(python, ['-c', 'import pymupdf'], { stdio: 'ignore' }).status === 0;
const hasPython = hasPyMuPDF || spawnSync(python, ['-c', 'pass'], { stdio: 'ignore' }).status === 0;

// The compiler's symbol tables are available without importing PyMuPDF or any
// of the other script dependencies.
const CHECK_PYTHON = `
import builtins, symtable, sys, tokenize

def problems(source, filename):
    compile(source, filename, 'exec')
    module = symtable.symtable(source, filename, 'exec')
    defined = set(vars(builtins)) | {'__file__', '__name__'}
    defined.update(s.get_name() for s in module.get_symbols() if s.is_assigned() or s.is_imported())

    def visit(scope):
        for symbol in scope.get_symbols():
            name = symbol.get_name()
            if symbol.is_referenced() and symbol.is_global() and name not in defined:
                yield f'{filename}:{max(1, scope.get_lineno())}: undefined name {name}'
        for child in scope.get_children():
            yield from visit(child)

    return list(visit(module))

failures = []
for filename in sys.argv[1:]:
    if filename == '-':
        source = sys.stdin.read()
    else:
        with tokenize.open(filename) as script:
            source = script.read()
    try:
        failures.extend(problems(source, filename))
    except SyntaxError as err:
        failures.append(f'{filename}:{err.lineno}: {err.msg}')
if failures:
    sys.exit('\\n'.join(failures))
`;

it('enables the tracked Python check when Python runs without PyMuPDF', () => {
  const source = readFileSync(new URL(import.meta.url), 'utf8');
  expect(source).toMatch(/^it\.runIf\(hasPython\)\('checks syntax and undefined globals in every tracked Python script/m);
  if (!hasPython) return;
  const args = ['-I', '-S', '-B', '-c'];
  const pdf = spawnSync(python, [...args, 'import pymupdf'], { encoding: 'utf8' });
  expect(pdf.status).toBe(1);
  expect(pdf.stderr).toContain("No module named 'pymupdf'");
  const run = spawnSync(python, [...args, CHECK_PYTHON, '-'], {
    input: 'def write():\n    jsno.dump({}, None)\n', encoding: 'utf8',
  });
  expect(run.status).toBe(1);
  expect(run.stderr).toContain('undefined name jsno');
});

it.runIf(hasPython)('checks syntax and undefined globals in every tracked Python script without importing dependencies', { timeout: 30_000 }, () => {
  const cwd = dirname(dirname(dirname(here)));
  const files = execFileSync('git', ['ls-files', '-z', '--', '*.py'], { cwd, encoding: 'utf8' })
    .split('\0').filter(Boolean);
  expect(files).toContain('packages/app/scripts/extract-nozzle-pdfs.py');
  const run = spawnSync(python, ['-B', '-c', CHECK_PYTHON, ...files], { cwd, encoding: 'utf8' });
  expect(run.status, run.stderr).toBe(0);
});

it.runIf(hasPython)('detects a misspelled extractor global and invalid Python syntax statically', { timeout: 30_000 }, () => {
  for (const [input, error] of [
    ['import json\ndef write():\n    jsno.dump({}, None)\n', 'undefined name jsno'],
    ['def write(:\n    pass\n', 'invalid syntax'],
    ['return 1\n', 'outside function'],
  ]) {
    const run = spawnSync(python, ['-B', '-c', CHECK_PYTHON, '-'], { input, encoding: 'utf8' });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(error);
  }
});

/**
 * A one-page PDF whose embedded TrueType program is not a font. Opening it is
 * fine; reading its text makes MuPDF report "FT_New_Memory_Face(...): unknown
 * file format" — the same shape as the "hmtx table missing" a truncated copy
 * of a real drawing in this set produced when this was measured.
 */
const MAKE_DAMAGED_PDF = `
import sys, pymupdf
doc = pymupdf.open()
page = doc.new_page()
page.insert_text((72, 72), "NOZZLE", fontname="helv")
font = [x for x in range(1, doc.xref_length()) if doc.xref_get_key(x, 'Type')[1] == '/Font'][0]
program = doc.get_new_xref()
doc.update_object(program, '<<>>')
doc.update_stream(program, b'not a font program at all', new=True)
desc = doc.get_new_xref()
doc.update_object(desc, f'<</Type/FontDescriptor/FontName/Broken/Flags 32/FontBBox[0 0 1000 1000]'
    f'/ItalicAngle 0/Ascent 800/Descent -200/CapHeight 700/StemV 80/FontFile2 {program} 0 R>>')
doc.update_object(font, f'<</Type/Font/Subtype/TrueType/BaseFont/Broken/FirstChar 32/LastChar 126'
    f'/Widths[{" ".join(["500"] * 95)}]/FontDescriptor {desc} 0 R>>')
doc.save(sys.argv[1])
`;

/**
 * A DMS sheet FILED under one name and TITLED with another, and a reload kit's
 * instruction sheet carrying a LIST OF MATERIAL: the two facts the builder's
 * SHEET_CATALOGUE_JOINS and INSTRUCTION_SHEET_NOZZLES check their entries
 * against (board Tier 1 row 13, 2026-10-01). Synthetic, one line per text run.
 *
 * And a reload kit's assembly drawing in each form its title block takes, with
 * the notes every real one carries, "NOTES: 1. MOTOR ASSEMBLY SHOWN WITH ...":
 * the first title pattern read "1." out of that line on all 324 of them, and
 * "WITH" out of the "BEFORE PROCEEDING WITH MOTOR ASSEMBLY!" two sheets carry, so
 * a join resting on a reload kit's title block could never have held.
 */
const MAKE_SHEETS = `
import sys, os, pymupdf
root = sys.argv[1]
def page_with(path, lines, staggered_header=False):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    doc = pymupdf.open()
    page = doc.new_page()
    for y, text in lines:
        page.insert_text((72, y), text, fontname="helv", fontsize=9)
    if staggered_header:
        # Put the word-box tops on opposite sides of the old 3 pt grid's 100.5 pt boundary.
        ascent = 9 * pymupdf.Font('helv').ascender
        for x, y, label in [(72, 100.4, 'QTY'), (120, 100.4, 'PART NUMBER'),
                            (235, 100.6, 'DESCRIPTION'), (380, 100.6, 'ITEM')]:
            page.insert_text((x, y + ascent), label, fontname='helv', fontsize=9)
    doc.save(path)
NOTES = 'NOTES: 1. MOTOR ASSEMBLY SHOWN WITH SPECIFIED MOTOR HARDWARE & RELOAD KIT.'
def reload_kit(case, file, title):
    page_with(os.path.join(root, 'Motor Assembly Drawings', case, file), [(72, NOTES), (100, title)])
reload_kit('RMS-54-1706 High Power', 'K9999T-L Assembly.pdf', 'HP 54/1706 MOTOR WITH K9999T-L RMS-PLUS RELOAD KIT ASSY DWG')
reload_kit('RMS-29-40-120', 'G999-5FJ Assembly.pdf', 'RMS-29/40-120 MOTOR WITH 2-GRAIN G999-5FJ RELOAD KIT ASSY DWG')
reload_kit('RMS-29-40-120', 'HP-G998T-14A Assembly.pdf', 'RMS-29/40-120 MOTOR WITH HP-G998T-14A RELOAD KIT ASSY DWG')
reload_kit('RMS-18-20', 'C9.9-PT Assembly.pdf', 'RMS-18/20 MOTOR WITH C9.9-PT RELOAD KIT ASSY DWG')
reload_kit('RMS & LMS 54-2800 High Power', 'K998W-P LMS Assembly.pdf', 'HP 54MM S/U K998W-P LOADABLE MOTOR SYSTEM ASSY DWG')
page_with(os.path.join(root, 'DMS Motor Designs', '38mm', 'H998T-14A.pdf'),
          [(72, 'H999T-14A DMS MOTOR ASSEMBLY 099914'),
           (120, '1 01500-5 NOZZLE (F60/G80) DRILLED .228" 2'),
           (140, 'BEFORE PROCEEDING WITH MOTOR ASSEMBLY!')], staggered_header=True)
page_with(os.path.join(root, 'Instructions', '75mm Kits', 'L9999M-PS.pdf'),
          [(72, 'L9999M-PS Assembly Drawing and Instructions'),
           (120, '1 01770 HP 75MM NOZZLE (.685" DT UNDRILLED) 3')], staggered_header=True)
page_with(os.path.join(root, 'Instructions', '75mm Kits', 'L9998M-PS.pdf'), [(72, 'Not named, so never read')])
page_with(os.path.join(root, 'Nozzles', 'rcs_01550_nozzle_dwg.pdf'),
          [(72, '01550-1 NOZZLE DRILLED .313"'),
           (100, '01550-2 NOZZLE DRILLED 1.2.3"'),
           (120, '01550-3 NOZZLE DRILLED -0.5"'),
           (140, '01550-4 NOZZLE DRILLED 1.2e3"'),
           (160, '01550-5 NOZZLE DRILLED 0,25"'),
           (180, '01550-6 NOZZLE DRILLED 1/2"'),
           (200, '01550-7 NOZZLE DRILLED 0.25/0.5"'),
           (220, '01550-8 NOZZLE DRILLED +.25"'),
           (240, '01550-9 NOZZLE DRILLED 1.2 / 3"'),
           (260, '01600-1 NOZZLE DRILLED .228" Dt, 1-1/.5" EXIT'),
           (280, '01600-2 NOZZLE DRILLED .228" Dt, 1-1/.5" EXIT, .625" EXIT'),
           (300, '01600-3 NOZZLE DRILLED 1 FRACTION-SLASH 2"'),
           (320, '01600-4 NOZZLE DRILLED .228" Dt, 1FRACTION-SLASH2" EXIT')])
def certificate(name, throat, exit):
    page_with(os.path.join(root, 'Cert Docs', name + '.pdf'),
              [(72, 'Nozzle Throat Diameter (in): ' + throat),
               (100, 'Nozzle Exit Cone Diameter (in): ' + exit)])
certificate('Valid', '.25', '0.50')
certificate('Malformed throat', '1.2e3', '0.50')
certificate('Malformed exit', '.25', '0,50')
certificate('Fractional throat', '1.2 / 3', '0.50')
certificate('Unicode fractional throat', '1.2 FRACTION-SLASH 3', '0.50')
`;

// Feed the Unicode slash at the text and word boundaries because Helvetica
// cannot reliably embed it in the test PDFs.
const READ_SHEETS = `
import runpy, sys
main = runpy.run_path(sys.argv[1])['main']
env = main.__globals__
page_text, norm_words = env['page_text'], env['norm_words']
def restore_slash(text):
    return text.replace('FRACTION-SLASH', '⁄')
env['page_text'] = lambda doc: restore_slash(page_text(doc))
env['norm_words'] = lambda page: [(*word[:4], restore_slash(word[4])) for word in norm_words(page)]
main(sys.argv[2], sys.argv[3:])
`;

const MAKE_NOZZLE_DRAWING = `
import sys, os, pymupdf
root = os.path.join(sys.argv[1], 'Nozzles')
os.makedirs(root)
for part, title in [('01600', '38MM SINGLE USE NOZZLE'), ('01610', '1-1/2" EXIT'),
                    ('01620', '.844" I.D. /1.75" EXIT'), ('01800-3', '1.750" EXIT / .734" THROAT')]:
    base = part.split('-')[0]
    with pymupdf.open() as doc:
        page = doc.new_page(width=792, height=612)
        # Emit dash parts before their descriptions, with descriptions in reverse row order.
        for x, y, text in [(561, 530, base + '-1'), (561, 539, base + '-2'),
                           (618, 539, 'NOZZLE DRILLED .375" Dt, .562" EXIT DIA.'),
                           (618, 530, 'NOZZLE DRILLED .228" Dt, .375" EXIT DIA.'),
                           (520, 511, 'QTY'), (561, 511, 'PART NUMBER'), (618, 511, 'DESCRIPTION'),
                           (520, 552, '1'), (561, 552, '01999'), (618, 552, '.777" EXIT'), (724, 552, '1'),
                           (618, 547, title), (650, 557, part), (615, 574, 'SCALE 1 / 1'),
                           (724, 574, 'SHEET 1 OF 1')]:
            page.insert_text((x, y), text, fontsize=7)
        doc.save(os.path.join(root, part + '.pdf'))
`;

const MAKE_OFFSET_DASH_DRAWING = `
import sys, os, pymupdf
root = os.path.join(sys.argv[1], 'Nozzles')
os.makedirs(root)
offset = int(sys.argv[2])
wrapped = sys.argv[3] == 'wrapped'
with pymupdf.open() as doc:
    page = doc.new_page(width=792, height=612)
    description = 'NOZZLE DRILLED .228" Dt, .375" EXIT DIA.' if offset else 'NOZZLE .375" EXIT DIA.'
    if wrapped:
        description = 'NOZZLE DRILLED .228" Dt,'
        page.insert_text((618, 543 + offset), '.375" EXIT DIA.', fontsize=7)
    elif offset <= 6:
        page.insert_text((620, 550), '38MM SINGLE USE NOZZLE', fontsize=7)
    for x, y, text in [(561, 537, '01600-1'), (618, 537 + offset, description),
                       (650, 557, '01600'), (615, 574, 'SCALE 1 / 1'), (724, 574, 'SHEET 1 OF 1')]:
        page.insert_text((x, y), text, fontsize=7)
    doc.save(os.path.join(root, '01600.pdf'))
`;

const READ_MEASUREMENT_TITLES = `
import json, runpy, sys
geometry = runpy.run_path(sys.argv[1])['nozzle_geometry']
results = []
for token in json.load(sys.stdin):
    words = [(100, 50, 110, 54, token + '"'), (120, 50, 130, 54, 'EXIT'),
             (100, 70, 110, 74, 'SCALE'), (140, 70, 150, 74, 'SHEET')]
    geometry.__globals__['norm_words'] = lambda page: words
    results.append(geometry([None]).get('titleExitIn'))
json.dump(results, sys.stdout)
`;

const READ_NOZZLE_WORDS = `
import json, runpy, sys
geometry = runpy.run_path(sys.argv[1])['nozzle_geometry']
words = json.load(sys.stdin)
geometry.__globals__['norm_words'] = lambda page: words
json.dump(geometry([None]), sys.stdout)
`;

function readNozzleWords(words) {
  const run = spawnSync(python, ['-X', 'utf8', '-c', READ_NOZZLE_WORDS, join(here, 'extract-nozzle-pdfs.py')], {
    encoding: 'utf8', input: JSON.stringify(words),
  });
  expect(run.status, run.stderr).toBe(0);
  return JSON.parse(run.stdout);
}

const MAKE_STAGGERED_TITLE = `
import os, pymupdf, sys
root = os.path.join(sys.argv[1], 'Nozzles')
os.makedirs(root)
with pymupdf.open() as doc:
    page = doc.new_page(width=792, height=612)
    font = pymupdf.Font('helv')
    centre_offset = 7 * (font.ascender + font.descender) / 2
    for x, centre, text in [(618, 547.4, '1.750"'), (650, 547.6, 'EXIT'), (680, 547.4, 'DIA.'),
                            (615, 574, 'SCALE 1 / 1'), (724, 574, 'SHEET 1 OF 1'),
                            (561, 500, '01880-1'), (618, 500, 'NOZZLE DRILLED .500" Dt, 1" EXIT DIA.'),
                            (561, 520, '01880-2'), (618, 520, 'NOZZLE DRILLED 1"')]:
        page.insert_text((x, centre + centre_offset), text, fontsize=7)
    doc.save(os.path.join(root, '01880.pdf'))
`;

describe.runIf(hasPyMuPDF)('extract-nozzle-pdfs.py, the facts the builder checks its entries against', () => {
  it.each([50, 740])('Dec21:S10a-g7 keeps the dash row together across a taller label at x=%s', x => {
    expect(readNozzleWords([
      [561, 496.0, 595, 503.0, '01880-1'],
      [618, 496.0, 648, 503.0, 'NOZZLE'],
      [x, 496.1, x + 40, 509.1, 'SECTION'],
      [652, 496.2, 685, 503.2, 'DRILLED'],
      [689, 496.2, 710, 503.2, '.500"'],
    ]).dashRows).toEqual([['01880-1', '.500']]);
  });

  it.each([
    { label: 'a continuation below a row with an ITEM number', item: true, continuationX: 618 },
    { label: 'an indented continuation', item: false, continuationX: 620 },
    { label: 'a trailing comma without a continuation', item: false, continuationX: null },
  ])('Dec21:S10a-g7 preserves the title exit with $label', ({ item, continuationX }) => {
    const words = [
      [561, 526, 595, 533, '01600-1'],
      [618, 526, 648, 533, 'NOZZLE'],
      [652, 526, 685, 533, 'DRILLED'],
      [689, 526, 710, 533, '.228"'],
      [712, 526, 720, 533, 'Dt,'],
      [618, 547, 640, 554, '1.750"'],
      [642, 547, 660, 554, 'EXIT'],
      [615, 570, 639, 577, 'SCALE'],
      [724, 570, 750, 577, 'SHEET'],
    ];
    if (item) words.push([740, 526, 744, 533, '2']);
    if (continuationX !== null) words.push(
      [continuationX, 535, continuationX + 22, 542, '.375"'],
      [continuationX + 24, 535, continuationX + 42, 542, 'EXIT'],
    );
    expect(readNozzleWords(words).titleExitIn).toBe(1.75);
  });

  it('Dec21:S10a-g8 keeps title dimensions together across a taller label', () => {
    expect(readNozzleWords([
      [618, 544.0, 645, 551.2, '1.750"'],
      [690, 544.1, 740, 558.1, 'SECTION'],
      [650, 544.2, 670, 551.4, 'EXIT'],
      [615, 570, 639, 577, 'SCALE'],
      [724, 570, 750, 577, 'SHEET'],
    ]).titleExitIn).toBe(1.75);
  });

  it('Dec21:S10a-g2 shares the JS measurement fixture table, including Unicode fraction slashes', () => {
    const run = spawnSync(python, ['-X', 'utf8', '-c', READ_MEASUREMENT_TITLES, join(here, 'extract-nozzle-pdfs.py')], {
      encoding: 'utf8', input: JSON.stringify(measurementCases.map(([token]) => token)),
    });
    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual(measurementCases.map(([, value]) => value));
  });

  it('Dec21:S10a-g8 and Dec21:S10a-g9 read a staggered title and whole-inch dash dimensions', () => {
    const root = mkdtempSync(join(tmpdir(), 'nozzle-extract-'));
    try {
      const made = spawnSync(python, ['-c', MAKE_STAGGERED_TITLE, root], { encoding: 'utf8' });
      expect(made.status, made.stderr).toBe(0);
      const run = spawnSync(python, [join(here, 'extract-nozzle-pdfs.py'), root], { encoding: 'utf8' });
      expect(run.status, run.stderr).toBe(0);
      const [drawing] = JSON.parse(run.stdout).nozzleDrawings;
      expect.soft(drawing.titleExitIn).toBe(1.75);
      expect.soft(drawing.dashRows).toEqual([['01880-1', '.500', '1'], ['01880-2', '1']]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it.each([
    ['Mon, 7 Sep 2026 23:30:00 -0400', '2026-09-08'],
    ['Mon, 7 Sep 2026 23:30:00', '2026-09-07'],
    ['Mon, 30 Feb 2026 23:30:00', null],
  ])('normalizes the saved page Date header %s in UTC', (header, readOn) => {
    const root = mkdtempSync(join(tmpdir(), 'nozzle-extract-'));
    try {
      const nozzles = join(root, 'Nozzles');
      mkdirSync(nozzles);
      writeFileSync(join(nozzles, '01600.mhtml'), [
        'MIME-Version: 1.0', `Date: ${header}`, 'Content-Type: text/html; charset=utf-8',
        '', '<p>Product Code: 01600 Summary nozzle dimensions Related Products</p>',
      ].join('\r\n'));
      const run = spawnSync(python, [join(here, 'extract-nozzle-pdfs.py'), root], {
        encoding: 'utf8', env: { ...process.env, TZ: 'UTC+11' },
      });
      expect(run.status, run.stderr).toBe(0);
      expect(JSON.parse(run.stdout).specPages[0]).toMatchObject({ productCode: '01600', readOn });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('separates a title block from dash dimensions and joins table cells on their own rows', { timeout: 60_000 }, () => {
    const root = mkdtempSync(join(tmpdir(), 'nozzle-extract-'));
    try {
      const made = spawnSync(python, ['-c', MAKE_NOZZLE_DRAWING, root], { encoding: 'utf8' });
      expect(made.status, made.stderr).toBe(0);
      const run = spawnSync(python, [join(here, 'extract-nozzle-pdfs.py'), root], { encoding: 'utf8' });
      expect(run.status, run.stderr).toBe(0);
      const [base, fractional, separated, titled] = JSON.parse(run.stdout).nozzleDrawings;
      expect(base.titleExitIn).toBeUndefined();
      expect(base.titleThroatIn).toBeUndefined();
      expect(base.dashRows).toEqual([['01600-1', '.228', '.375'], ['01600-2', '.375', '.562']]);
      expect(fractional.titleExitIn).toBeUndefined();
      expect(separated.titleExitIn).toBe(1.75);
      expect(titled).toMatchObject({ titleExitIn: 1.75, titleThroatIn: 0.734 });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it.each([
    ['an exit-only dash row', '0', 'single', []],
    ['a drilled dash row offset by 4 points', '4', 'single', [['01600-1', '.228', '.375']]],
    ['a drilled dash row offset by 6 points', '6', 'single', [['01600-1', '.228', '.375']]],
    ['a drilled dash row offset by 7 points', '7', 'single', []],
    ['a drilled dash row offset by 8 points', '8', 'single', []],
    ['a drilled dash row offset by 10 points', '10', 'single', []],
    ['a wrapped dash row offset by 6 points', '6', 'wrapped', [['01600-1', '.228']]],
  ])('Dec21:S10a-g7 keeps %s out of the base title', { timeout: 60_000 }, (_description, offset, shape, dashRows) => {
    const root = mkdtempSync(join(tmpdir(), 'nozzle-extract-'));
    try {
      const made = spawnSync(python, ['-c', MAKE_OFFSET_DASH_DRAWING, root, offset, shape], { encoding: 'utf8' });
      expect(made.status, made.stderr).toBe(0);
      const run = spawnSync(python, [join(here, 'extract-nozzle-pdfs.py'), root], { encoding: 'utf8' });
      expect(run.status, run.stderr).toBe(0);
      const [base] = JSON.parse(run.stdout).nozzleDrawings;
      expect(base.titleExitIn).toBeUndefined();
      expect(base.titlePartNo).toBe('01600');
      expect(base.dashRows).toEqual(dashRows);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('reports each sheet\'s title block, and reads only the instruction sheets it is given', { timeout: 60_000 }, () => {
    const root = mkdtempSync(join(tmpdir(), 'nozzle-extract-'));
    try {
      const made = spawnSync(python, ['-c', MAKE_SHEETS, root], { encoding: 'utf8' });
      expect(made.status, made.stderr).toBe(0);
      const run = spawnSync(python, ['-X', 'utf8', '-c', READ_SHEETS, join(here, 'extract-nozzle-pdfs.py'), root,
        '75mm Kits/L9999M-PS.pdf', '75mm Kits/missing.pdf'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
      expect(run.status, run.stderr).toBe(0);
      const out = JSON.parse(run.stdout);
      expect(out.nozzleDrawings[0].dashRows).toEqual([
        ['01550-1', '.313'], ['01550-3', '-0.5'], ['01550-8', '+.25'],
        ['01600-1', '.228'], ['01600-2', '.228', '.625'], ['01600-4', '.228'],
      ]);
      expect(out.certNozzles).toMatchObject([{ designation: 'Valid', throatIn: 0.25, exitIn: 0.5 }]);
      // The title block, not the file name: "H998T" is only the file's. One title on every
      // sheet, in both families, and never a word out of the notes.
      expect(out.assemblies.map((a) => [a.file, a.designationFromFile, a.titleBlockDesignations])).toEqual([
        ['RMS & LMS 54-2800 High Power/K998W-P LMS Assembly.pdf', 'K998W-P', ['K998W-P']],
        ['RMS-18-20/C9.9-PT Assembly.pdf', 'C9.9-PT', ['C9.9-PT']],
        ['RMS-29-40-120/G999-5FJ Assembly.pdf', 'G999-5FJ', ['G999-5FJ']],
        ['RMS-29-40-120/HP-G998T-14A Assembly.pdf', 'HP-G998T-14A', ['HP-G998T-14A']],
        ['RMS-54-1706 High Power/K9999T-L Assembly.pdf', 'K9999T-L', ['K9999T-L']],
        ['38mm/H998T-14A.pdf', 'H998T-14A', ['H999T-14A']],
      ]);
      expect(out.assemblies.find(a => a.docFamily === 'dms')).toMatchObject({
        foundLomHeader: true, lomRows: [{ qty: '1', part: '01500-5', item: '2' }],
      });
      expect(out.assemblies.flatMap(a => a.lmsTitleDesignations)).toEqual(['K998W-P']);
      const cli = spawnSync(python, [join(here, 'extract-nozzle-pdfs.py'), root, '75mm Kits/L9999M-PS.pdf'], {
        encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
      });
      expect(cli.status, cli.stderr).toBe(0);
      expect(JSON.parse(cli.stdout).instructionSheets).toEqual([out.instructionSheets[0]]);
      // The named sheet is read row by row; a named sheet that is not there is said so; the unnamed one is not read.
      expect(out.instructionSheets).toEqual([
        { file: '75mm Kits/L9999M-PS.pdf', found: true, pages: [{ page: 1, rows: [
          'L9999M-PS Assembly Drawing and Instructions',
          'QTY PART NUMBER DESCRIPTION ITEM',
          '1 01770 HP 75MM NOZZLE (.685" DT UNDRILLED) 3',
        ] }] },
        { file: '75mm Kits/missing.pdf', found: false, pages: [] },
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe.runIf(hasPyMuPDF)('extract-nozzle-pdfs.py on a damaged PDF', () => {
  // Two Python start-ups and a PyMuPDF import take seconds, not milliseconds,
  // so vitest's default 5 s would be a budget this machine's own load could break.
  it('keeps MuPDF\'s error lines off stdout, so the JSON still parses', { timeout: 60_000 }, () => {
    const root = mkdtempSync(join(tmpdir(), 'nozzle-extract-'));
    try {
      mkdirSync(join(root, 'Nozzles'));
      const made = spawnSync(python, ['-c', MAKE_DAMAGED_PDF, join(root, 'Nozzles', 'rcs_09999_nozzle_dwg.pdf')],
        { encoding: 'utf8' });
      expect(made.status, made.stderr).toBe(0);

      const run = spawnSync(python, [join(here, 'extract-nozzle-pdfs.py'), root],
        { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
      expect(run.status, run.stderr).toBe(0);
      // The fixture really is damaged: MuPDF complained, on the channel meant for it.
      expect(run.stderr).toMatch(/MuPDF error/);
      expect(run.stdout).not.toMatch(/MuPDF/);
      const out = JSON.parse(run.stdout);
      expect(out.nozzleDrawings.map((d) => d.file)).toEqual(['Nozzles/rcs_09999_nozzle_dwg.pdf']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
