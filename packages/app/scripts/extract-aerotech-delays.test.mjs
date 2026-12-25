import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { referenceDir } from '../../../scripts/reference-docs.mjs';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * extract-aerotech-delays.py reads each test motor's measured ejection delay by
 * WORD COORDINATES: in a NAR report's motor table, the word standing under the
 * table's own Delay heading, never the n-th cell of the row. CLAUDE.md, "NEVER
 * READ A TABLE FROM FLATTENED TEXT": real reports leave the delay cell empty
 * ("FIX CURVE", "NO DATA", a blank), and in flattened text the next column (the
 * motor's initial mass) slides into its place.
 * Checked here on synthetic reports laid out as NAR's are, and against the
 * document's own second print (its averages, and its per-motor summary), which
 * a value read from the wrong column cannot pass.
 *
 * RUNS ONLY WHERE THE EXTRACTOR CAN, Python with PyMuPDF, as
 * extract-aerotech-certified.test.mjs does; CI has neither. The last case also
 * needs the local-only docs/RCS Schematics, and proves the committed
 * src/data/aerotechDelays.json is what those documents give.
 */
const here = dirname(fileURLToPath(import.meta.url));
const extractor = join(here, 'extract-aerotech-delays.py');
const python = process.env.PYTHON ?? 'python';
const hasPyMuPDF = spawnSync(python, ['-c', 'import pymupdf'], { stdio: 'ignore' }).status === 0;
const rcs = process.env.RCS_SCHEMATICS || referenceDir('RCS Schematics');
const realDocs = rcs ? join(rcs, 'Cert Docs') : null;

/** One PDF per spec entry: a list of visual lines, each a list of [x, text]. */
const MAKE_PDFS = `
import json, os, sys, pymupdf
for path, lines in json.load(open(sys.argv[1], encoding='utf-8')).items():
    os.makedirs(os.path.dirname(path), exist_ok=True)
    scan = isinstance(lines, dict)
    if scan: lines = lines['scan']
    doc = pymupdf.open()
    page = doc.new_page()
    y = 72
    for line in lines:
        if line is None:
            page = doc.new_page()
            y = 72
            continue
        for x, text in line:
            page.insert_text((x, y), text, fontname='helv', fontsize=10)
        y += 15
    if scan:
        image = page.get_pixmap().tobytes('png')
        doc.close()
        doc = pymupdf.open()
        page = doc.new_page()
        page.insert_image(page.rect, stream=image)
    with open(path, 'wb') as fh: fh.write(doc.tobytes())
`;

/** A NAR report for an "E99W" sold at 4 and 7 s: its averages, then its motor table. `edit` replaces lines by name. */
function report(edit = {}) {
  const parts = {
    averages: [
      [[72, 'Delay Time(sec.)'], [200, '4'], [250, '7']],
      [[72, 'Delay(sec.)'], [200, '4.50'], [250, '7.00']],
    ],
    header: [[[72, 'Data File'], [140, 'Engine'], [200, 'Total'], [260, 'Burn'], [320, 'Delay'], [380, 'Initial']]],
    motors: [
      [[72, '0001W01'], [140, 'E99-4W'], [200, '35.0'], [260, '1.50'], [320, '4.40'], [380, '48.0']],
      [[72, '0001W02'], [140, 'E99-4W'], [200, '35.1'], [260, '1.52'], [320, '4.60'], [380, '48.2']],
      [[72, '0001W03'], [140, 'E99-7W'], [200, '35.2'], [260, '1.49'], [320, '6.90'], [380, '48.5']],
      // Nothing under the Delay heading: in flattened text 48.6, the motor's
      // initial mass, is the fifth number after the designation.
      [[72, '0001W04'], [140, 'E99-7W'], [200, '35.0'], [260, '1.51'], [380, '48.6']],
      [[72, '0001W05'], [140, 'E99-7W'], [200, '34.9'], [260, '1.50'], [320, '7.10'], [380, '48.4']],
    ],
    end: [[[72, 'Average'], [200, '35.04']]],
    summary: [
      [[72, 'Range'], [140, 'Indicated'], [200, 'Actual'], [240, 'Actual'], [280, 'Average']],
      [[72, '4'], [100, '2.5 to 5.5'], [200, '4.40'], [240, '4.60'], [280, '4.50']],
      [[72, '7'], [100, '5.5 to 8.5'], [200, '6.90'], [240, '7.10'], [280, '7.00']],
    ],
    ...edit,
  };
  return Object.values(parts).flat();
}

let dir;
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });

/** A Cert Docs folder holding `docs`, a one-motor catalogue, and a JOIN naming text-layer docs. */
function run(docs, transcriptions = { documents: [], unread: [] }, averageDisputed = [], hardwareType = 'SU', options = {}) {
  dir = mkdtempSync(join(tmpdir(), 'delay-docs-'));
  const certDocs = join(dir, 'Cert Docs');
  const spec = Object.fromEntries(Object.entries(docs).map(([p, lines]) => [join(certDocs, p), lines]));
  writeFileSync(join(dir, 'spec.json'), JSON.stringify(spec));
  const made = spawnSync(python, ['-c', MAKE_PDFS, join(dir, 'spec.json')], { encoding: 'utf8' });
  expect(made.status, made.stderr).toBe(0);
  for (const entry of [...transcriptions.documents, ...transcriptions.unread]) {
    entry.sha256 ??= createHash('sha256').update(readFileSync(join(certDocs, entry.document))).digest('hex');
  }
  writeFileSync(join(dir, 'transcriptions.json'), JSON.stringify(transcriptions));
  const entries = Object.keys(docs).map((rel, i) => {
    const folder = rel.slice(0, rel.lastIndexOf('/')).replace(/\//g, '\\');
    return `    @{ Case = '${folder}'; Name = '${rel.slice(rel.lastIndexOf('/') + 1, -4)}'; Url = 'https://example.invalid/${i}.pdf' }`;
  });
  writeFileSync(join(certDocs, 'Download-CertDocs.ps1'), `$Docs = @(\n${entries.join('\n')}\n)\n`);
  if (options.missingLetter) rmSync(join(certDocs, options.missingLetter));
  writeFileSync(join(dir, 'motors.json'), JSON.stringify({
    generated: '2026-10-11',
    motors: [{ motorId: 'id-e99w', manufacturerAbbrev: 'AeroTech', designation: 'E99W', type: hardwareType }],
  }));
  writeFileSync(join(dir, 'join.json'), JSON.stringify(Object.fromEntries(Object.entries(docs)
    .filter(([path, lines]) => !lines.scan && !Object.hasOwn(options.averageJoin ?? {}, path)
      && !(options.unmeasured ?? []).includes(path))
    .map(([p]) => [p, ['AeroTech', options.joinDesignation ?? 'E99W']]))));
  const out = join(dir, 'out.json');
  const averageJoin = Object.fromEntries(transcriptions.unread.filter(e => e.printedAverages)
    .map(e => [e.document, ['AeroTech', 'E99W']]));
  Object.assign(averageJoin, options.averageJoin);
  writeFileSync(join(dir, 'average-join.json'), JSON.stringify(averageJoin));
  // Test-only injection keeps the production dispute table hand-reviewed.
  const bootstrap = `import sys, importlib.util, json
sys.path.insert(0, ${JSON.stringify(here)})
spec = importlib.util.spec_from_file_location('delays', ${JSON.stringify(extractor)})
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
m.AVERAGE_DISPUTED = {tuple(e[:2]): set(e[2]) for e in json.loads(sys.argv.pop(1))}
m.DISPUTED = {path: set(nominals) for path, nominals in json.loads(sys.argv.pop(1)).items()}
sys.exit(m.main(sys.argv[1:]))`;
  const res = spawnSync(python, ['-c', bootstrap, JSON.stringify(averageDisputed), JSON.stringify(options.disputed ?? {}),
    '--source', dir, ...(options.inventory ? ['--text-average-inventory', ...(options.inventoryArgs ?? [])] : [
      '--motors', join(dir, 'motors.json'), '--join', join(dir, 'join.json'),
      '--average-join', join(dir, 'average-join.json'), '--transcriptions', join(dir, 'transcriptions.json'),
      '--out', out, '--watch-out', options.aliasOutputs ? out : join(dir, 'watch.json'),
    ])],
    // Synthetic sources replace both hand-join tables.
  { encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
  return { ...res, json: existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null,
    watch: existsSync(join(dir, 'watch.json')) ? JSON.parse(readFileSync(join(dir, 'watch.json'), 'utf8')) : null };
}

const textPath = 'NAR/Test Single-Use/Summary.pdf';
const letterPath = 'TRA/Test Single-Use/Letter.pdf';
const textJoin = { [textPath]: ['AeroTech', 'E99W'], [letterPath]: ['AeroTech', 'E99W'] };
const narSummary = () => report({ header: [], motors: [], end: [], summary: [] });
const narColumnSummary = () => [
  [[72, 'Delay Time'], [220, 'Measured Delay'], [320, 'Prop. Mass']],
  [[90, '4'], [240, '4.50'], [320, '12.4']],
  [[90, '7'], [240, '7.00'], [320, '12.4']],
];
// The real TRA letters (six, 2026-11-16) print ONE line of explicit pairs.
const delayLine = (pairs, label = '(labeled/tested average)') => [[72, 'Delay Performance ' + label + ' ' + pairs]];
const traLetter = (pairs = '4 sec= 4.50 sec, 7 sec=7.00 sec') => [
  [[72, 'Number of Motors tested 8']],
  delayLine(pairs),
  [[72, 'Sincerely,']],
];

describe.skipIf(!hasPyMuPDF)('Dec21 certification table refusals', { timeout: 30_000 }, () => {
  const narPath = 'NAR/Test Single-Use/E99W.pdf';
  const four = [[72, '1'], [140, 'E99-4W'], [260, '1.50'], [320, '4.50']];

  it.each([
    ['Dec21:S10c-9 plugged horizontal heading', [
      [[72, 'Delay Time(sec.)'], [200, '4'], [250, 'Plugged'], [310, '7']],
      [[72, 'Delay(sec.)'], [200, '4.50'], [310, '7.00']],
    ], /summary settings \[7\] s missing/],
    ['Dec21:S10c-g6 unmeasured vertical row', [
      [[72, 'Delay Time'], [200, 'Measured Delay'], [320, 'Initial Mass']],
      [[72, '4'], [200, 'N.A.'], [320, '35.0']],
      [[72, '7'], [200, '7.00'], [320, '35.0']],
    ], /summary settings \[7\] s missing/],
    ['Dec21:S10c-b12 duplicate vertical nominal', [
      [[72, 'Delay Time'], [200, 'Measured Delay'], [320, 'Initial Mass']],
      [[72, '4'], [200, '4.90'], [320, '35.0']],
      [[72, '4'], [200, '4.50'], [320, '35.0']],
    ], /average summary repeats nominal 4 s/],
    ['Dec21:S10c-b12 duplicate horizontal nominal', [
      [[72, 'Delay Time(sec.)'], [200, '4'], [250, '4']],
      [[72, 'Delay(sec.)'], [200, '4.90'], [250, '4.50']],
    ], /average summary repeats nominal 4 s/],
  ])('refuses %s', (_case, averages, message) => {
    const result = run({ [narPath]: report({ averages, motors: [four], summary: [] }) });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(narPath);
    expect(result.stderr).toMatch(message);
    expect(result.json).toBeNull();
  });

  it.each([
    ['Dec21:S10c-10 duplicate Actual nominal', [[[72, '4'], [100, '2.5 to 5.5'], [200, '4.50']]], /Actual delay summary repeats nominal 4 s/],
    ['Dec21:S10c-g6 malformed Actual nominal', [[[72, '?'], [100, '2.5 to 5.5'], [200, '4.50']]], /malformed nominal beside Actual/],
    ['Dec21:S10c-g6 malformed final nominal without a range', [[[72, '?'], [200, '4.50']]], /malformed nominal beside Actual/],
    ['Dec21:S10c-g6 malformed nominal before a decimal range', [
      [[72, '?'], [200, '4.50']],
      [[72, '5.5 to 8.5'], [140, '7'], [200, '7.00']],
    ], /malformed nominal beside Actual/],
  ])('refuses %s', (_case, tail, message) => {
    const result = run({ [narPath]: report({ averages: [], motors: [four], summary: [
      [[72, 'Range'], [140, 'Indicated'], [200, 'Actual'], [240, 'Actual']],
      [[72, '4'], [100, '2.5 to 5.5'], [200, '4.50'], [240, '4.10']],
      ...tail,
    ] }) });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(narPath);
    expect(result.stderr).toMatch(message);
    expect(result.json).toBeNull();
  });

  it('Dec21:S10c-g6 accepts prose below the Actual table', () => {
    const result = run({ [narPath]: [...report(), [[175, 'Refer to section 21 for details.']]] });
    expect(result.status, result.stderr).toBe(0);
  });

  it('Dec21:S10c-g6 leaves a bare number under the next heading out of the delay column', () => {
    const rows = [
      [[72, 'Delay Time'], [200, 'Measured Delay'], [285, 'Initial Propellant Mass in Grams']],
      [[72, '10'], [285, '12.4']],
    ];
    const result = run({ [textPath]: rows }, undefined, [], 'SU', { inventory: true });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).documents[textPath].averages).toEqual({});
  });

  it.each([false, true])('Dec21:S10c-9 checks numbers beside Plugged in average-only inventory (stray: %s)', stray => {
    const rows = [
      [[72, 'Delay Time(sec.)'], [200, '4'], [250, 'Plugged'], [310, '7']],
      [[72, 'Delay(sec.)'], [200, '4.50'], ...(stray ? [[250, '9.99']] : []), [310, '7.00']],
    ];
    const result = run({ [textPath]: rows }, undefined, [], 'SU', { inventory: true });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).documents[textPath].averages).toEqual(stray ? {} : { 4: 4.5, 7: 7 });
  });

  it.each([false, true])('Dec21:S10c-11 refuses a missing inventoried delay PDF (inventory: %s)', inventory => {
    const result = run({ [narPath]: report() }, undefined, [], 'SU', { inventory, missingLetter: narPath });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('certification PDFs missing');
    expect(result.stderr).toContain(narPath);
  });

  it.each(['--motors', '--transcriptions'])('Dec21:S10c-g9 refuses %s in text-average inventory mode', option => {
    const result = run({ [textPath]: narSummary() }, undefined, [], 'SU', {
      inventory: true, inventoryArgs: [option, 'unused.json'],
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/--text-average-inventory cannot be combined/);
  });

  it('Dec21:S10c-b11 refuses a NAR motor table cut off before Average', () => {
    const result = run({ [narPath]: report({ averages: [], motors: [four], end: [], summary: [] }) });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(narPath);
    expect(result.stderr).toMatch(/no Average\/Avg ending/);
  });

  it('Dec21:S10c-8 refuses a TMT delay table cut off before Casing Temp.', () => {
    const result = run({ [letterPath]: [
      [[72, 'Number of Motors Tested'], [350, '6']],
      [[72, 'Delay Time Data'], [230, '4 s'], [350, '4.4, 4.5, 4.6 s']],
    ] });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(letterPath);
    expect(result.stderr).toMatch(/no Casing Temp\. ending/);
  });

  it('Dec21:S10c-b10 refuses an aliased watch output before generating either file', () => {
    const result = run({ [narPath]: report() }, undefined, [], 'SU', { aliasOutputs: true });
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/aliases an input or another output/);
    expect(result.json).toBeNull();
  });
});

describe.skipIf(!hasPyMuPDF)('text-layer printed averages', { timeout: 30_000 }, () => {
  it.each([[textPath, narSummary], [letterPath, traLetter]])('reads %s by coordinates, separately from samples', (path, make) => {
    const result = run({ [path]: make() }, undefined, [], 'SU', { averageJoin: { [path]: textJoin[path] } });
    expect(result.status, result.stderr).toBe(0);
    expect(result.json.motors).toEqual({});
    expect(result.json.averages['id-e99w']).toMatchObject({ form: 'text-average', documents: [path],
      documentForms: { [path]: 'text-average' }, delays: [{ nominalS: 4, averageS: 4.5 }, { nominalS: 7, averageS: 7 }] });
    expect(result.json.textAverageReview).toMatchObject({ documentsRead: 1, nominalsRead: 2,
      documents: { [path]: { positions: [
        { nominalS: 4, page: 1, column: expect.any(Number), row: expect.any(Number), xPt: expect.any(Number) },
        { nominalS: 7, page: 1, column: expect.any(Number), row: expect.any(Number), xPt: expect.any(Number) },
      ] } } });
    expect(result.watch.documents.map(d => d.document)).toContain(path);
    expect(JSON.stringify(result.json.averages)).not.toContain('measuredS');
  });

  it('reads a Delay Performance line without "average", spaced pairs and a missing last unit', () => {
    const lines = [delayLine('4 sec = 4.5 sec , 7 sec=7.0', '(labeled/tested)')];
    const result = run({ [letterPath]: lines }, undefined, [], 'SU', { averageJoin: { [letterPath]: textJoin[letterPath] } });
    expect(result.status, result.stderr).toBe(0);
    expect(result.json.averages['id-e99w'].delays).toEqual([{ nominalS: 4, averageS: 4.5 }, { nominalS: 7, averageS: 7 }]);
  });

  it('reads NAR delay columns beside a third column and stops at a number outside the nominal cell', () => {
    const lines = [...narColumnSummary(), [[36, '30']]];
    const result = run({ [textPath]: lines }, undefined, [], 'SU', { averageJoin: { [textPath]: textJoin[textPath] } });
    expect(result.status, result.stderr).toBe(0);
    expect(result.json.averages['id-e99w'].delays).toEqual([{ nominalS: 4, averageS: 4.5 }, { nominalS: 7, averageS: 7 }]);
  });

  // The real D10W/E30T/D24T/E23T sheets: the thrust curve's y-axis labels sit
  // under the Delay Time column just below the table (round r2 withheld all
  // four until this; Claude, 2026-11-16).
  it('ends the NAR delay table at a chart axis label under the Delay Time column', () => {
    const lines = [...narColumnSummary(), [[90, '25']], [[90, '20']], [[90, '0'], [240, '0.25'], [320, '0.5']]];
    const result = run({ [textPath]: lines }, undefined, [], 'SU', { averageJoin: { [textPath]: textJoin[textPath] } });
    expect(result.status, result.stderr).toBe(0);
    expect(result.json.averages['id-e99w'].delays).toEqual([{ nominalS: 4, averageS: 4.5 }, { nominalS: 7, averageS: 7 }]);
  });

  // Closure reviews r2/r3: a broken row between valid ones must not ship the rows above it.
  it.each([
    ['a blank Measured Delay', [[90, '7']], [[90, '10'], [240, '10.50'], [320, '12.4']]],
    ['a blank Delay Time cell', [[240, '7.00'], [320, '12.4']], [[90, '10'], [240, '10.50'], [320, '12.4']]],
    ['a non-numeric Delay Time cell', [[90, '7s'], [240, '7.00'], [320, '12.4']], [[90, '10'], [240, '10.50'], [320, '12.4']]],
    ['a later value more than half off', [[90, '7']], [[90, '10'], [240, '16.00'], [320, '12.4']]],
    ['a later blank Measured Delay', [[90, '7']], [[90, '10'], [320, '12.4']]],
    // D10W's real rows carry mass columns with unit words (closure review r4).
    ['a missing nominal before a row with unit words', [[240, '5.90'], [320, '25.9'], [345, 'g'], [380, '300'], [405, 'g']],
      [[90, '7'], [240, '7.82'], [320, '25.9'], [345, 'g'], [380, '300'], [405, 'g']]],
  ])('withholds a NAR table with %s between two rows', (_label, broken, later) => {
    const [head, four] = narColumnSummary();
    const lines = [head, four, broken, later];
    const result = run({ [textPath]: lines }, undefined, [], 'SU', { averageJoin: { [textPath]: textJoin[textPath] } });
    // A joined sheet that is withheld fails the build rather than shipping nothing quietly.
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('AVERAGE_JOIN names documents with no averages');
    const inventory = run({ [textPath]: lines }, undefined, [], 'SU', { inventory: true });
    expect(inventory.status, inventory.stderr).toBe(0);
    expect(JSON.parse(inventory.stdout).documents[textPath].reason).toContain('NAR summary has an incomplete row');
  });

  it.each([
    ['a blank', [[240, '7.00'], [320, '12.4']]],
    ['a suffixed', [[90, '7s'], [240, '7.00'], [320, '12.4']]],
  ])('withholds a NAR table whose last row has %s Delay Time cell beside a value', (_label, broken) => {
    // Closure review r4: no later table row exists, so only adjacency can tell.
    const [head, four] = narColumnSummary();
    const lines = [head, four, broken, [[90, '25']], [[90, '20']]];
    const inventory = run({ [textPath]: lines }, undefined, [], 'SU', { inventory: true });
    expect(inventory.status, inventory.stderr).toBe(0);
    expect(JSON.parse(inventory.stdout).documents[textPath].reason).toContain('NAR summary has an incomplete row');
  });

  it('reads a NAR table when a row above its heading matches a chart label below it', () => {
    // Closure review r3: the scan used rows.index(r), which found the earlier copy.
    const lines = [[[90, '25']], ...narColumnSummary(), [[90, '25']], [[90, '20']], [[90, '0'], [240, '0.25'], [320, '0.5']]];
    const result = run({ [textPath]: lines }, undefined, [], 'SU', { averageJoin: { [textPath]: textJoin[textPath] } });
    expect(result.status, result.stderr).toBe(0);
    expect(result.json.averages['id-e99w'].delays).toEqual([{ nominalS: 4, averageS: 4.5 }, { nominalS: 7, averageS: 7 }]);
  });

  it('uses the NAR nominal cell when a row starts with a word in another column', () => {
    const lines = [narColumnSummary()[0], [[20, '*'], [90, '4'], [240, '4.50']], narColumnSummary()[2]];
    const result = run({ [textPath]: lines }, undefined, [], 'SU', { averageJoin: { [textPath]: textJoin[textPath] } });
    expect(result.status, result.stderr).toBe(0);
    expect(result.json.averages['id-e99w'].delays).toEqual([{ nominalS: 4, averageS: 4.5 }, { nominalS: 7, averageS: 7 }]);
  });

  it('places punctuated TRA values after the label in increasing word order', () => {
    const result = run({ [letterPath]: traLetter('4 sec= 4.5, 7 sec= 7.0.') }, undefined, [], 'SU',
      { averageJoin: { [letterPath]: textJoin[letterPath] } });
    expect(result.status, result.stderr).toBe(0);
    expect(result.json.averages['id-e99w'].delays).toEqual([{ nominalS: 4, averageS: 4.5 }, { nominalS: 7, averageS: 7 }]);
    const positions = result.json.textAverageReview.documents[letterPath].positions;
    expect(positions.every(p => Number.isFinite(p.xPt) && p.xPt > 72)).toBe(true);
    expect(positions[1].xPt).toBeGreaterThan(positions[0].xPt);
  });

  it('does not place a later TRA value at an earlier matching nominal', () => {
    const result = run({ [letterPath]: traLetter('6 sec= 6.8 sec, 8 sec= 6 sec') }, undefined, [], 'SU',
      { averageJoin: { [letterPath]: textJoin[letterPath] } });
    expect(result.status, result.stderr).toBe(0);
    expect(result.json.averages['id-e99w'].delays).toEqual([{ nominalS: 6, averageS: 6.8 }, { nominalS: 8, averageS: 6 }]);
    const positions = result.json.textAverageReview.documents[letterPath].positions;
    expect(positions.every(p => Number.isFinite(p.xPt))).toBe(true);
    expect(positions[1].xPt).toBeGreaterThan(positions[0].xPt);
  });

  it('places a TRA value equal to its own nominal at the value word', () => {
    const lines = [[[72, 'Delay Performance (labeled/tested)'], [300, '4'], [320, 'sec='], [350, '4'],
      [370, 'sec,'], [410, '7'], [430, 'sec='], [460, '7'], [480, 'sec']]];
    const result = run({ [letterPath]: lines }, undefined, [], 'SU', { averageJoin: { [letterPath]: textJoin[letterPath] } });
    expect(result.status, result.stderr).toBe(0);
    expect(result.json.textAverageReview.documents[letterPath].positions.map(p => p.xPt)).toEqual([350, 460]);
  });

  it.each([
    ['blank TRA average', letterPath, () => traLetter('4 sec= sec, 7 sec=7.00 sec')],
    ['two TRA averages', letterPath, () => traLetter('4 sec= 4.50 4.60 sec, 7 sec=7.00 sec')],
    ['unassigned TRA number', letterPath, () => traLetter('4 sec= 4.50 sec, 7 sec=7.00 sec 9')],
    ['repeated TRA Delay Performance line', letterPath, () => [...traLetter(), delayLine('4 sec= 4.60 sec')]],
    ['TRA Delay Performance line on another page', letterPath, () => [delayLine('4 sec= 4.5 sec'), null, delayLine('7 sec= 7.0 sec')]],
    ['NAR summary after a TRA page', letterPath, () => [delayLine('4 sec= 4.5 sec'), null,
      [[72, 'Delay Time(sec.)'], [200, '7']], [[72, 'Delay(sec.)'], [200, '7.00']]]],
    ['duplicate TRA nominal', letterPath, () => traLetter('4 sec= 4.50 sec, 4 sec=7.00 sec')],
    ['missing TRA nominal', letterPath, () => traLetter('sec= 4.50 sec, 7 sec=7.00 sec')],
    ['shifted NAR average column', textPath, () => [narSummary()[0], [[72, 'Delay(sec.)'], [250, '4.50'], [300, '7.00']]]],
    ['out of range NAR average', textPath, () => [narSummary()[0], [[72, 'Delay(sec.)'], [200, '6.00'], [250, '7.00']]]],
    ['blank NAR delay beside a filled third column', textPath, () => [narColumnSummary()[0], [[90, '10'], [320, '12.4']]]],
  ])('withholds the whole document for %s and records why', (_name, path, make) => {
    const result = run({ [path]: make() }, undefined, [], 'SU', { unmeasured: [path] });
    expect(result.status, result.stderr).toBe(0);
    expect(result.json.averages).toEqual({});
    // The shipped data keeps only documents read; the inventory keeps every reason.
    expect(result.json.textAverageReview.documents[path]).toBeUndefined();
    const inventory = run({ [path]: make() }, undefined, [], 'SU', { unmeasured: [path], inventory: true });
    expect(inventory.status, inventory.stderr).toBe(0);
    const doc = JSON.parse(inventory.stdout).documents[path];
    expect(doc).toMatchObject({ averages: {}, reason: expect.any(String) });
    expect(doc.reason).not.toMatch(/^page 1: no /);
  });

  it('enumerates every none document without joins or output writes', () => {
    const other = 'TRA/Test Single-Use/NoDelay.pdf';
    const result = run({ [textPath]: narSummary(), [letterPath]: traLetter(), [other]: [[[72, 'No delays recorded']]] },
      undefined, [], 'SU', { inventory: true });
    expect(result.status, result.stderr).toBe(0);
    expect(result.json).toBeNull();
    expect(result.watch).toBeNull();
    const inventory = JSON.parse(result.stdout);
    expect(inventory).toMatchObject({ documentsRead: 2, nominalsRead: 4,
      byReader: { NAR: { documents: 1, nominals: 2 }, TRA: { documents: 1, nominals: 2 } } });
    expect(Object.keys(inventory.documents)).toEqual([textPath, letterPath, other]);
    expect(inventory.documents[other].reason).toContain('no TRA labeled / tested average rows');
  });

  it('counts inventory readers from positions when folder names disagree', () => {
    const result = run({ [letterPath]: narSummary(), [textPath]: traLetter('4 sec= 4.5 sec') },
      undefined, [], 'SU', { inventory: true });
    expect(result.status, result.stderr).toBe(0);
    const inventory = JSON.parse(result.stdout);
    expect(inventory.byReader).toEqual({ NAR: { documents: 1, nominals: 2 }, TRA: { documents: 1, nominals: 1 } });
    expect(inventory.documents[letterPath].positions.every(p => p.reader === 'nar')).toBe(true);
    expect(inventory.documents[textPath].positions.every(p => p.reader === 'tra')).toBe(true);
  });

  it('requires a reviewed hand join for a newly enumerated document', () => {
    const result = run({ [textPath]: narSummary() }, undefined, [], 'SU', { unmeasured: [textPath] });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('printed averages and no AVERAGE_JOIN entry');
    expect(result.json).toBeNull();
  });

  it('watches an explicitly unjoined text document too', () => {
    const result = run({ [textPath]: narSummary() }, undefined, [], 'SU', { averageJoin: { [textPath]: null } });
    expect(result.status, result.stderr).toBe(0);
    expect(result.json.averages).toEqual({});
    expect(result.json.textAverageReview.documentsRead).toBe(1);
    expect(result.watch.documents.map(d => d.document)).toContain(textPath);
  });

  it.each([false, true])('withholds disagreeing duplicate-motor nominals (reviewed=%s)', reviewed => {
    const lines = traLetter('4 sec= 4.60 sec, 7 sec=7.00 sec');
    const result = run({ [textPath]: narSummary(), [letterPath]: lines }, undefined,
      reviewed ? [['AeroTech', 'E99W', [4]]] : [], 'SU', { averageJoin: textJoin });
    expect(result.status, result.stderr).toBe(reviewed ? 0 : 1);
    if (reviewed) expect(result.json.averages['id-e99w'].delays).toEqual([{ nominalS: 7, averageS: 7 }]);
    else expect(result.stderr).toContain('AVERAGE_DISPUTED');
  });

  it('refuses a text average joined to a motor with measured samples', () => {
    const result = run({ [textPath]: narSummary(), 'NAR/Test Single-Use/Measured.pdf': report() }, undefined, [], 'SU',
      { averageJoin: { [textPath]: textJoin[textPath] } });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('measured data wins');
    expect(result.json).toBeNull();
  });
});

function averageTranscription(document = scanPath, printed = '4.34') {
  return { document, category: 'average-only', reason: 'Average only, no individual measurements or spread.',
    printedAverages: [{ nominalS: 4, printed, label: 'Avg. Measured Delay',
      position: { page: 1, row: 'Avg. Measured Delay', column: 1 } }] };
}

describe.skipIf(!hasPyMuPDF)('printed scan averages', { timeout: 30_000 }, () => {
  it('ships a printed average separately, never as a measured sample', () => {
    const result = run({ [scanPath]: { scan: report() } }, { documents: [], unread: [averageTranscription()] });
    expect(result.status, result.stderr).toBe(0);
    expect(result.json.motors).toEqual({});
    expect(result.json).toMatchObject({ averageMotorCount: 1, averagePairCount: 1, scanReview: { averagesRead: 1 } });
    expect(result.json.averages['id-e99w']).toMatchObject({ form: 'scan-average', documents: [scanPath],
      delays: [{ nominalS: 4, averageS: 4.34 }] });
    expect(JSON.stringify(result.json.averages)).not.toContain('measuredS');
  });

  it.each([
    ['average outside half the nominal', e => { e.printedAverages[0].printed = '6.00'; }, /outside half the nominal/],
    ['average at the lower half-nominal bound', e => { e.printedAverages[0].printed = '2.00'; }, /outside half the nominal/],
    ['missing source position', e => { delete e.printedAverages[0].position; }, /source position/],
    ['out-of-range source page', e => { e.printedAverages[0].position.page = 2; }, /source position/],
    ['invalid source column', e => { e.printedAverages[0].position.column = -1; }, /source position/],
    ['fractional source column', e => { e.printedAverages[0].position.column = 1.5; }, /source position/],
    ['string source column', e => { e.printedAverages[0].position.column = '1'; }, /source position/],
    ['boolean source column', e => { e.printedAverages[0].position.column = true; }, /source position/],
    ['non-integer nominal', e => { e.printedAverages[0].nominalS = 4.1; }, /average nominal/],
    ['boolean nominal', e => { e.printedAverages[0].nominalS = true; }, /average nominal/],
    ['string nominal', e => { e.printedAverages[0].nominalS = '4'; }, /average nominal/],
    ['duplicate nominal', e => { e.printedAverages.push(e.printedAverages[0]); }, /average nominal/],
    ['non-positive average', e => { e.printedAverages[0].printed = '0'; }, /positive printed seconds/],
  ])('refuses %s', (_name, edit, message) => {
    const entry = averageTranscription();
    edit(entry);
    const result = run({ [scanPath]: { scan: report() } }, { documents: [], unread: [entry] });
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toMatch(message);
    expect(result.json).toBeNull();
  });

  it('refuses an average joined to a motor with individual measurements', () => {
    const result = run({ [scanPath]: { scan: report() }, 'NAR/Test Single-Use/Measured.pdf': report() },
      { documents: [], unread: [averageTranscription()] });
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toContain('measured data wins');
    expect(result.json).toBeNull();
  });

  it.each([
    ['NAR/29mm Model Rocket Single-Use/E99W.pdf', 'reload'],
    ['TRA/29mm Model Rocket Single Use/E99W.pdf', 'reload'],
    ['NAR/RMS-29-120/E99W.pdf', 'SU'],
    ['TRA/29mm Reload/E99W.pdf', 'SU'],
  ])('refuses the hardware mismatch %s -> %s', (document, hardwareType) => {
    const result = run({ [document]: { scan: report() } },
      { documents: [], unread: [averageTranscription(document)] }, [], hardwareType);
    expect(result.status).toBe(1);
    expect(result.stdout + result.stderr).toContain('HARDWARE_MISMATCH');
    expect(result.json).toBeNull();
  });

  it('leaves the discontinued single-use G25W unjoined to the catalogue reload', () => {
    const bootstrap = `import importlib.util, json, sys
sys.path.insert(0, ${JSON.stringify(here)})
spec = importlib.util.spec_from_file_location('delays', ${JSON.stringify(extractor)})
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
rel = 'NAR/29mm Model Rocket Single-Use/G25W.pdf'
row = {'motorId': 'catalogue-reload', 'manufacturerAbbrev': 'AeroTech', 'designation': 'G25W', 'type': 'reload'}
print(json.dumps(m.join_averages({rel: {4: 4.34}}, {('AeroTech', 'G25W'): [row]}, {}, {rel: 'https://example.invalid/G25W.pdf'}, {rel: m.AVERAGE_JOIN[rel]}, {})))`;
    const result = spawnSync(python, ['-c', bootstrap], { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({});
  });

  it.each([false, true])('chooses the sorted duplicate source for its URL and value (reversed=%s)', reverse => {
    const other = 'TRA/Test Single-Use/E99W.pdf';
    const unread = [averageTranscription(), averageTranscription(other, '4.344')];
    if (reverse) unread.reverse();
    const result = run({ [scanPath]: { scan: report() }, [other]: { scan: report() } }, { documents: [], unread });
    expect(result.status, result.stderr).toBe(0);
    expect(result.json.averages['id-e99w']).toMatchObject({
      documents: [scanPath, other], url: 'https://example.invalid/0.pdf',
      delays: [{ nominalS: 4, averageS: 4.34 }],
    });
  });

  it.each([
    ['4.34', [], true],
    ['4.35', [], false],
    ['4.35', [['AeroTech', 'E99W', [4]]], true],
    ['4.34', [['AeroTech', 'E99W', [4]]], false],
  ])('checks duplicate averages and stale disputes both ways (%s, %j)', (printed, disputes, ok) => {
    const other = 'TRA/Test Single-Use/E99W.pdf';
    const result = run({ [scanPath]: { scan: report() }, [other]: { scan: report() } },
      { documents: [], unread: [averageTranscription(), averageTranscription(other, printed)] }, disputes);
    expect(result.status, result.stderr).toBe(ok ? 0 : 1);
    if (!ok) {
      expect(result.stdout + result.stderr).toContain('AVERAGE_DISPUTED');
      expect(result.json).toBeNull();
    } else if (!disputes.length) {
      expect(result.json.averages['id-e99w'].documents).toEqual([scanPath, other]);
    } else {
      expect(result.json.averages).toEqual({});
    }
  });
});

// Each case spawns Python twice (build the PDFs, then extract); under a full-suite
// load that has run past Vitest's 5 s default (extract-aerotech-certified.test.mjs).
describe.skipIf(!hasPyMuPDF)('extract-aerotech-delays.py reads each motor\'s delay by position', { timeout: 30_000 }, () => {
  it('refuses TMT continuation rows with a stray label-column word before the delay', () => {
    const result = run({ 'TRA/Test Single-Use/E99W.pdf': [
      [[72, 'Number of Motors Tested'], [288, '9']],
      [[72, 'Delay Time Data'], [216, '5 s'], [324, '4.946, 4.507, 5.158 s']],
      [[72, '*'], [216, '8 s'], [324, '7.239, 6.558, 7.341 s']],
      [[216, '11 s'], [324, '10.912, 11.044, 10.881 s']],
      [[72, 'Casing Temp.'], [324, 'Passed']],
    ] });
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toContain('malformed delay continuation');
    expect(result.json).toBeNull();
  });

  it.each([
    { name: 'unspaced nominal', rows: [[[195, '8s'], [324, '7.239, 6.558, 7.341 s']]] },
    { name: 'suffixed nominal', rows: [[[195, '8 sec'], [324, '7.239, 6.558, 7.341 s']]] },
    { name: 'split nominal', rows: [[[360, '8'], [390, 's'], [440, '7.239, 6.558, 7.341 s']]] },
    { name: 'wrapped measurements', rows: [[[360, '7.239, 6.558,']], [[360, '7.341 s']]] },
    { name: 'wrapped nominal', rows: [[[360, '8']], [[360, 's'], [440, '7.239, 6.558, 7.341 s']]] },
  ].flatMap(test => [false, true].map(later => ({ ...test, later }))))(
    'r4 refuses $name with later row=$later', ({ rows, later }) => {
      const result = run({ 'TRA/Test Single-Use/E99W.pdf': [
        [[72, 'Number of Motors Tested'], [288, '3']],
        [[72, 'Delay Time Data'], [216, '5 s'], [324, '4.946, 4.507, 5.158 s']],
        ...rows,
        ...(later ? [[[216, '11 s'], [324, '10.912, 11.044, 10.881 s']]] : []),
        [[72, 'Casing Temp.'], [360, 'Passed']],
      ] });
      expect(result.status).not.toBe(0);
      expect(result.stdout + result.stderr).toContain('malformed delay continuation');
      expect(result.json).toBeNull();
    });

  it.each([false, true])('r3 refuses split off-column delay readings with later row=%s', later => {
    const result = run({ 'TRA/Test Single-Use/E99W.pdf': [
      [[72, 'Number of Motors Tested'], [288, '3']],
      [[72, 'Delay Time Data'], [216, '5 s'], [324, '4.946, 4.507, 5.158 s']],
      [[360, '7.239,'], [440, '6.558, 7.341 s']],
      ...(later ? [[[216, '11 s'], [324, '10.912, 11.044, 10.881 s']]] : []),
      [[72, 'Casing Temp.'], [360, 'Passed']],
    ] });
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toContain('malformed delay continuation');
    expect(result.json).toBeNull();
  });

  it('r3 accepts an off-column no-delay continuation without dropping later delays', () => {
    const result = run({ 'TRA/Test Single-Use/E99W.pdf': [
      [[72, 'Number of Motors Tested'], [288, '6']],
      [[72, 'Delay Time Data'], [216, '5 s'], [324, '4.946, 4.507, 5.158 s']],
      [[240, 'n.a.']],
      [[216, '11 s'], [324, '10.912, 11.044, 10.881 s']],
      [[72, 'Casing Temp.'], [360, 'Passed']],
    ] });
    expect(result.status, result.stderr).toBe(0);
    expect(result.json.motors['id-e99w'].delays.map(d => d.nominalS)).toEqual([5, 11]);
  });
  it.each([false, true])('refuses an off-column measured-only TMT continuation with later row=%s', later => {
    const result = run({ 'TRA/Test Single-Use/E99W.pdf': [
      [[72, 'Number of Motors Tested'], [288, '9']],
      [[72, 'Delay Time Data'], [216, '5 s'], [324, '4.946, 4.507, 5.158 s']],
      [[360, '7.239, 6.558, 7.341 s']],
      ...(later ? [[[216, '11 s'], [324, '10.912, 11.044, 10.881 s']]] : []),
      [[72, 'Casing Temp.'], [360, 'Passed']],
    ] });
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toContain('malformed delay continuation');
    expect(result.json).toBeNull();
  });

  it.each([false, true])('refuses a measured-only TMT continuation with later valid row=%s', later => {
    const result = run({ 'TRA/Test Single-Use/E99W.pdf': [
      [[72, 'Number of Motors Tested'], [288, '9']],
      [[72, 'Delay Time Data'], [216, '5 s'], [324, '4.946, 4.507, 5.158 s']],
      [[324, '7.239, 6.558, 7.341 s']],
      ...(later ? [[[216, '11 s'], [324, '10.912, 11.044, 10.881 s']]] : []),
      [[72, 'Casing Temp.'], [360, 'Passed']],
    ] });
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toContain('malformed delay continuation');
    expect(result.json).toBeNull();
  });

  it.each([1, 2])('accepts %s no-delay cells on the first TMT line', count => {
    const path = 'TRA/Test Single-Use/E99W.pdf';
    const result = run({ [path]: [
      [[72, 'Delay Time Data'], ...[216, 324].slice(0, count).map(x => [x, 'n.a.'])],
      [[72, 'Casing Temp.'], [360, 'Passed']],
    ] }, undefined, [], 'SU', { unmeasured: [path] });
    expect(result.status, result.stderr).toBe(0);
    expect(result.json.motors).toEqual({});
  });

  it.each([1, 2])('accepts %s no-delay cells on a TMT continuation without losing readings', count => {
    const result = run({ 'TRA/Test Single-Use/E99W.pdf': [
      [[72, 'Number of Motors Tested'], [288, '6']],
      [[72, 'Delay Time Data'], [216, '5 s'], [324, '4.946, 4.507, 5.158 s']],
      [216, 324].slice(0, count).map(x => [x, 'n.a.']),
      [[216, '8 s'], [324, '7.239, 6.558, 7.341 s']],
      [[72, 'Casing Temp.'], [360, 'Passed']],
    ] });
    expect(result.status, result.stderr).toBe(0);
    expect(result.json.motors['id-e99w'].delays.map(d => d.nominalS)).toEqual([5, 8]);
  });

  it('refuses trailing text in a TMT nominal cell', () => {
    const result = run({ 'TRA/Test Single-Use/E99W.pdf': [
      [[72, 'Number of Motors Tested'], [288, '6']],
      [[72, 'Delay Time Data'], [216, '5 s'], [324, '4.946, 4.507, 5.158 s']],
      [[216, '8 s junk'], [324, '7.239, 6.558, 7.341 s']],
    ] });
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toContain('malformed delay continuation');
    expect(result.json).toBeNull();
  });

  it('refuses a split measured cell after a valid TMT delay row', () => {
    const result = run({ 'TRA/Test Single-Use/E99W.pdf': [
      [[72, 'Number of Motors Tested'], [288, '6']],
      [[72, 'Delay Time Data'], [216, '5 s'], [324, '4.946, 4.507, 5.158 s']],
      [[216, '8 s'], [324, '7.239,'], [440, '6.558 7.341 s']],
      [[72, 'Casing Temp.'], [360, 'Passed']],
    ] });
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toContain('malformed delay continuation');
    expect(result.json).toBeNull();
  });

  it.each(['JOIN', 'reviewed'])('refuses wrong hardware on the measured %s path', form => {
    const result = form === 'JOIN'
      ? run({ [scanPath]: report() }, undefined, [], 'reload')
      : run({ [scanPath]: { scan: report() } }, transcription(), [], 'reload');
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toContain('HARDWARE_MISMATCH');
    expect(result.json).toBeNull();
  });

  it('accepts measured reload delays from a KBA A-C folder', () => {
    const result = run({ 'TRA/KBA A-C/E99W.pdf': report() }, undefined, [], 'reload');
    expect(result.status, result.stderr).toBe(0);
  });
  it('reads the delay under the Delay heading, and leaves a motor with none out rather than taking its mass', () => {
    const { status, stderr, json } = run({ 'NAR/Test Single-Use/E99W.pdf': report() });
    expect(status, stderr).toBe(0);
    expect(json.motors['id-e99w']).toMatchObject({
      designation: 'E99W', manufacturer: 'AeroTech', document: 'NAR/Test Single-Use/E99W.pdf', form: 'nar',
      url: 'https://example.invalid/0.pdf',
      delays: [{ nominalS: 4, measuredS: [4.4, 4.6] }, { nominalS: 7, measuredS: [6.9, 7.1] }],
    });
    expect(json).toMatchObject({ motorCount: 1, pairCount: 2, documents: { nar: 1 } });
  });

  it('stops when a value does not average to what the document prints, rather than shipping it', () => {
    const { status, stdout, stderr, json } = run({
      'NAR/Test Single-Use/E99W.pdf': report({ averages: [
        [[72, 'Delay Time(sec.)'], [200, '4'], [250, '7']],
        [[72, 'Delay(sec.)'], [200, '4.50'], [250, '7.40']],
      ] }),
    });
    expect(status).not.toBe(0);
    expect(stdout + stderr).toMatch(/NAR\/Test Single-Use\/E99W\.pdf: AVERAGE_DISAGREES lists \[\], the document gives \[7\]/);
    expect(json).toBeNull();
  });

  it.each(['averages', 'summary', 'averages beside a blank'])('refuses a nominal lost from the motor table but still present in %s', block => {
    const original = report();
    const path = 'NAR/Test Single-Use/E99W.pdf';
    const lines = report({
      motors: original.slice(3, 8).map(row => row.flatMap(([x, text]) =>
        text === 'E99-7W' ? [[x, 'E99-'], [x + 30, '7W']] : [[x, text]])),
      [block === 'summary' ? 'averages' : 'summary']: [],
      ...(block === 'averages beside a blank' ? { averages: [
        [[72, 'Delay Time(sec.)'], [200, '4'], [250, '7']],
        [[72, 'Delay(sec.)'], [250, '7.00']],
      ] } : {}),
    });
    const result = run({ [path]: lines });
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toMatch(/summary.*7.*missing from the motor table/i);
    expect(result.json).toBeNull();
  });

  it('refuses a wholly split delayed setting even when a plugged motor was read', () => {
    const path = 'NAR/Test Single-Use/E99W.pdf';
    const result = run({ [path]: report({
      averages: [[[72, 'Delay Time(sec.)'], [250, '7']], [[72, 'Delay(sec.)'], [250, '7.00']]],
      motors: [[[72, '0001W01'], [140, 'E99-P'], [260, '1.50']],
        [[72, '0001W02'], [140, 'E99-'], [170, '7W'], [260, '1.52'], [320, '7.00']]],
      summary: [],
    }) }, undefined, [], 'SU', { unmeasured: [path] });
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toMatch(/summary.*7.*missing from the motor table/i);
    expect(result.json).toBeNull();
  });

  it('refuses a disagreement under the first nominal in a wide horizontal summary', () => {
    const result = run({ 'NAR/Test Single-Use/E99W.pdf': report({
      averages: [
        [[72, 'Delay Time (sec)'], [200, '4'], [300, '7']],
        [[72, 'Avg. Measured Delay'], [200, '4.50'], [300, '7.00']],
      ],
      motors: [[[72, '0001W01'], [140, 'E99-4W'], [260, '1.50'], [320, '4.00']],
        [[72, '0001W02'], [140, 'E99-7W'], [260, '1.50'], [320, '7.00']]],
      summary: [],
    }) });
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toMatch(/AVERAGE_DISAGREES lists \[\], the document gives \[4\].*averaged 4\.5/);
    expect(result.json).toBeNull();
  });

  it('reads both averages from a wide horizontal summary without per-motor readings', () => {
    const result = run({ [textPath]: [
      [[72, 'Delay Time (sec)'], [200, '4'], [300, '7']],
      [[72, 'Avg. Measured Delay'], [200, '4.50'], [300, '7.00']],
    ] }, undefined, [], 'SU', { averageJoin: { [textPath]: textJoin[textPath] } });
    expect(result.status, result.stderr).toBe(0);
    expect(result.json.averages['id-e99w'].delays).toEqual([
      { nominalS: 4, averageS: 4.5 }, { nominalS: 7, averageS: 7 },
    ]);
  });

  it.each([
    ['N/A', [[90, '4'], [240, 'N/A']]],
    ['a blank with a mass', [[90, '4'], [320, '48.5 g']]],
    ['a plugged row', [[90, 'P'], [240, 'Plugged']]],
    ['a blank with a bare number in the next column', [[90, '4'], [320, '12.4']]],
  ])('refuses a nominal lost from the motor table after %s in a vertical summary', (_label, firstRow) => {
    const [head, , seven] = narColumnSummary();
    const result = run({ 'NAR/Test Single-Use/E99W.pdf': report({
      averages: [head, firstRow, seven],
      motors: [[[72, '0001W01'], [140, 'E99-4W'], [260, '1.50'], [320, '4.50']],
        [[72, '0001W02'], [140, 'E99-'], [170, '7W'], [260, '1.50'], [320, '7.00']]],
      summary: [],
    }) });
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toMatch(/summary settings \[7\] s missing from the motor table/);
    expect(result.json).toBeNull();
  });

  it('does not treat a number beside a blank vertical average as a delay', () => {
    const [head, , seven] = narColumnSummary();
    const result = run({ 'NAR/Test Single-Use/E99W.pdf': report({
      averages: [head, [[90, '4'], [320, '12.4']], seven],
      summary: [],
    }) });
    expect(result.status, result.stderr).toBe(0);
    expect(result.json.motors['id-e99w'].delays.map(d => d.nominalS)).toEqual([4, 7]);
  });

  it.each(['', 'P', 'Plugged', 'pLuGgEd'])('refuses a missing firing with two Actual columns (first nominal: %s)', plugged => {
    const result = run({ 'NAR/Test Single-Use/E99W.pdf': report({
      averages: [],
      motors: [[[72, '0001W01'], [140, 'E99-4W'], [260, '1.50'], [320, '3.90']],
        [[72, '0001W02'], [140, 'E99-4W'], [260, '1.52']]],
      summary: [[[72, 'Range'], [140, 'Indicated'], [200, 'Actual'], [240, 'Actual']],
        ...(plugged ? [[[72, plugged]]] : []),
        [[72, '4'], [100, '2.5 to 5.5'], [200, '3.90'], [240, '4.10']]],
    }) });
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toMatch(/DISPUTED lists \[\], the document gives \[4\]/);
    expect(result.json).toBeNull();
  });

  it.each([false, true])('omits a wholly disputed motor only after validating its JOIN (stale target: %s)', stale => {
    const path = 'NAR/Test Single-Use/E99W.pdf';
    const result = run({ [path]: report({
      summary: [[[72, 'Range'], [140, 'Indicated'], [200, 'Actual'], [240, 'Actual'], [280, 'Average']],
        [[72, '4'], [100, '2.5 to 5.5'], [200, '4.00'], [240, '5.00'], [280, '4.50']],
        [[72, '7'], [100, '5.5 to 8.5'], [200, '6.40'], [240, '7.60'], [280, '7.00']]],
    }), [textPath]: narSummary() }, undefined, [], 'SU', {
      disputed: { [path]: [4, 7] }, averageJoin: { [textPath]: textJoin[textPath] },
      joinDesignation: stale ? 'missing-motor' : 'E99W',
    });
    if (stale) {
      expect(result.status).not.toBe(0);
      expect(result.stdout + result.stderr).toMatch(/JOIN .*missing-motor.* matches 0 catalogue rows/);
      expect(result.json).toBeNull();
      return;
    }
    expect(result.status, result.stderr).toBe(0);
    expect(result.json).toMatchObject({ motors: {}, motorCount: 0, documents: { nar: 1, 'text-average': 1 } });
    expect(result.json.averages['id-e99w'].documents).toEqual([textPath]);
    const pdf = readFileSync(join(dir, 'Cert Docs', path));
    expect(result.watch.documents).toContainEqual({
      document: path,
      url: 'https://example.invalid/0.pdf',
      sha256: createHash('sha256').update(pdf).digest('hex'),
    });
  });

  it('stops when the summary prints different delays from the motor table for the same setting', () => {
    const { status, stdout, stderr } = run({
      'NAR/Test Single-Use/E99W.pdf': report({ summary: [
        [[72, 'Range'], [140, 'Indicated'], [200, 'Actual'], [240, 'Actual'], [280, 'Average']],
        [[72, '4'], [100, '2.5 to 5.5'], [200, '4.40'], [240, '4.60'], [280, '4.50']],
        [[72, '7'], [100, '5.5 to 8.5'], [200, '6.40'], [240, '7.60'], [280, '7.00']],
      ] }),
    });
    expect(status).not.toBe(0);
    expect(stdout + stderr).toMatch(/DISPUTED lists \[\], the document gives \[7\]/);
  });

  it('reads a TMT letter\'s "Delay Time Data" lines, and counts them against the motors tested', () => {
    const letter = [
      [[72, 'Number of Motors Tested'], [288, '6']],
      [[216, 'Nominal'], [360, 'Measured']],
      [[72, 'Delay Time Data'], [216, '5 s'], [324, '4.946, 4.507, 5.158 s']],
      [[216, '8 s'], [324, '7.239, 6.558 7.341 s']],
      [[72, 'Casing Temp.'], [360, 'Passed']],
    ];
    const ok = run({ 'TRA/Test Single-Use/E99W.pdf': letter });
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.json.motors['id-e99w'].delays).toEqual([
      { nominalS: 5, measuredS: [4.946, 4.507, 5.158] },
      { nominalS: 8, measuredS: [7.239, 6.558, 7.341] },
    ]);
    const tooMany = run({ 'TRA/Test Single-Use/E99W.pdf': letter.map((l) => (l[0][1] === 'Number of Motors Tested' ? [l[0], [288, '5']] : l)) });
    expect(tooMany.status).not.toBe(0);
    expect(tooMany.stdout + tooMany.stderr).toMatch(/6 delays read, 5 motors tested/);
  });
});

const scanPath = 'NAR/Test Single-Use/E99W.pdf';
const position = { page: 1, row: '4 s', column: 'Delay (seconds)' };
function transcription() {
  return { documents: [{ document: scanPath, manufacturer: 'AeroTech', designation: 'E99W', delays: [{
    nominalS: 4,
    measurements: ['4.40', '4.60'].map((printed, i) => ({ printed, position: { ...position, row: `Motor ${i + 1}` } })),
    crossChecks: [
      { kind: 'average', printed: ['4.50'], position },
      { kind: 'summary', printed: ['4.40', '4.60'], position: { ...position, column: 'Actual' } },
    ],
  }] }], unread: [] };
}

describe.skipIf(!hasPyMuPDF)('reviewed scan transcriptions', { timeout: 30_000 }, () => {
  it.each([
    ['a new scan without any inventory', []],
    ['a scan omitted from a partial inventory', [{ document: 'TRA/Test Single-Use/Listed.pdf', reason: 'No agreeing delay summary' }]],
  ])('refuses %s without writing output', (_name, unread) => {
    const docs = { [scanPath]: { scan: report() } };
    for (const entry of unread) docs[entry.document] = { scan: report() };
    const result = run(docs, { documents: [], unread });
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toContain(`${scanPath}: scan has no unread review entry`);
    expect(result.json).toBeNull();
  });

  it('accounts separately for accepted and unread scans in a complete inventory', () => {
    const unreadPath = 'TRA/Test Single-Use/Unread.pdf';
    const data = transcription();
    data.unread.push({ document: unreadPath, reason: 'No agreeing delay summary' });
    const result = run({ [scanPath]: { scan: report() }, [unreadPath]: { scan: report() } }, data);
    expect(result.status, result.stderr).toBe(0);
    expect(result.json).toMatchObject({
      motorCount: 1, pairCount: 1,
      documents: { 'scan-reviewed': 1, scan: 1 },
      scanReview: { reviewed: 2, accepted: 1, unreadForMerge: 1 },
    });
    expect(Object.values(result.json.motors).map((m) => m.document)).toEqual([scanPath]);
  });

  it('merges source-positioned measurements from a scan only after its own average and summary agree', () => {
    const result = run({ [scanPath]: { scan: report() } }, transcription());
    expect(result.status, result.stderr).toBe(0);
    expect(result.json.motors['id-e99w']).toMatchObject({
      form: 'scan-reviewed', delays: [{ nominalS: 4, measuredS: [4.4, 4.6] }],
    });
    expect(result.json).toMatchObject({ motorCount: 1, pairCount: 1, documents: { 'scan-reviewed': 1, scan: 0 } });
  });

  it.each([
    ['missing cross-check', (d) => { d.crossChecks = []; }, /missing cross-check/],
    ['conflicting average', (d) => { d.crossChecks[0].printed = ['4.70']; }, /average disagrees/],
    ['conflicting summary with the same mean', (d) => { d.crossChecks[1].printed = ['4.20', '4.80']; }, /summary disagrees/],
    ['missing value position', (d) => { delete d.measurements[0].position; }, /source position/],
    ['missing cross-check position', (d) => { delete d.crossChecks[0].position; }, /source position/],
    ['extra summary value', (d) => { d.crossChecks[1].printed.push('4.50'); }, /summary disagrees/],
  ])('refuses %s without writing output', (_name, edit, message) => {
    const data = transcription();
    edit(data.documents[0].delays[0]);
    const result = run({ [scanPath]: { scan: report() } }, data);
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toMatch(message);
    expect(result.json).toBeNull();
  });

  it('refuses a changed PDF rather than trusting a transcription of its previous bytes', () => {
    const data = transcription();
    data.documents[0].sha256 = '0'.repeat(64);
    const result = run({ [scanPath]: { scan: report() } }, data);
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toMatch(/source hash changed/);
  });

  it('does not override the coordinate reader with a manual entry for a text-layer PDF', () => {
    const result = run({ [scanPath]: report() }, transcription());
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toMatch(/not a scan/);
  });
});

describe.skipIf(!hasPyMuPDF || !realDocs || !existsSync(realDocs))('src/data/aerotechDelays.json', { timeout: 30_000 }, () => {
  it('is what the certification documents give', () => {
    const res = spawnSync(python, [extractor, '--check', '--watch-out', join(here, 'aerotech-delay-sources.json')],
      { encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    expect(res.status, res.stdout + res.stderr).toBe(0);
  });
});
