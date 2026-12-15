import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { OrkRocket, resetEngine } from '../packages/engine/dist/index.js';
import { finsOnBudgets } from './digitize/d4013-finson-budget.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const anchors = JSON.parse(readFileSync(new URL('anchors.json', import.meta.url), 'utf8'));
// v0.235: C1 supersonic base, two-edge sweep relief and the Kbf named-section sweep on by default,
// and the HB-2 fixture on the AEDC drawing contour (Classic 8 -> 15 is the fixture alone).
const gateScores = { '': 15, '--kbf': 45, '--supersonic': 79, '--hybrid': 80 };
const cases = [
  [82, 1.78, 0.438, 0.142, 0.007],
  [83, 1.78, 0.700, 0.114, 0.005],
  [101, 5.00, 0.438, 0.059, 0.005],
  [100, 5.00, 0.700, 0.083, 0.005],
  [92, 3.50, 1.000, 0.205, 0.005],
  [98, 5.00, 1.000, 0.190, 0.005],
];

// Direct single-Mach kernel evaluation is independent of the scorer's grid
// interpolation and nose-removal path. No exact kernel float literals.
function atMach(tree, flag, mach = 1.2) {
  resetEngine();
  const rocket = OrkRocket.buildTree(tree);
  if (flag === '--kbf') rocket.setRogersModifiedBarrowman(true);
  if (flag === '--supersonic') rocket.setSupersonicAero(true);
  if (flag === '--hybrid') rocket.setHybridAero(true);
  const info = rocket.staticInfo();
  const sweep = rocket.dragSweep({ machMin: mach, machMax: mach, machStep: 0.025, aoaDeg: 0 });
  return { info, pressure: sweep.powerOff.pressure[0], base: sweep.powerOff.base[0],
    total: sweep.powerOff.total[0] };
}

const fixture = name => JSON.parse(readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8'));
// One scorecard row, split into its columns: Mach, anchor, model, delta, tol, result.
function scoredRow(stdout, cell, series, mach) {
  const section = stdout.split(`## ${cell} `)[1]?.split('\n## ')[0];
  assert.ok(section, `missing score for ${cell}`);
  const block = section.split(`### ${series} `)[1];
  assert.ok(block, `missing series ${series} in ${cell}`);
  const row = block.split('\n').find(line => line.startsWith(`| ${mach} |`));
  assert.ok(row, `missing M${mach} row in ${cell}/${series}`);
  return row.split('|').map(s => s.trim()).slice(1, 7);
}

// Cells added 2026-10-11 (harness coverage): every one informational, so the
// gate set - and every published percentage - is untouched.
const coverageCells = ['basic-finner-fig23', 'r100-23',
  ...[78, 92, 98].map(c => `r100-${c}-finned`),
  ...[79, 80, 81, 82, 83, 93, 94, 95, 99, 100, 101, 102, 103].map(c => `r100-${c}-increment`)];

test('R-100 fixtures reproduce the six assigned geometries and informational readings', () => {
  for (const [config, lengthRatio, radiusRatio, anchor, tol] of cases) {
    const spec = anchors[`r100-${config}`];
    assert.ok(spec, `missing R-100 config ${config}`);
    assert.equal(spec.refAreaScale, 1);
    assert.deepEqual(spec.series.map(s => [s.quantity, s.gate, s.tol, s.points]),
      [['cdAfterbody', false, tol, [[1.2, anchor]]]]);
    const tree = JSON.parse(readFileSync(new URL(`fixtures/${spec.fixture}`, import.meta.url), 'utf8'));
    assert.equal(tree.components.length, 2, 'nose directly joins afterbody; no midbody or fins');
    const [nose, tail] = tree.components;
    assert.equal(nose.type, 'nosecone');
    assert.equal(nose.shape, 'parabolic');
    assert.equal(nose.shapeParameter, 1);
    assert.ok(Math.abs(nose.length / 0.0381 - 7.13) < 1e-12);
    assert.equal(nose.aftRadius, 0.01905);
    assert.ok(Math.abs(tail.length / 0.0381 - lengthRatio) < 1e-12);
    if (radiusRatio === 1) {
      assert.equal(tail.type, 'bodytube');
      assert.equal(tail.outerRadius, 0.01905);
    } else {
      assert.equal(tail.type, 'transition');
      assert.equal(tail.shape, 'conical');
      assert.equal(tail.foreRadius, 0.01905);
      assert.ok(Math.abs(tail.aftRadius / 0.01905 - radiusRatio) < 1e-12);
    }
    assert.ok(!tree.components.some(c => c.children?.length), 'no attached fins');
    const { info } = atMach(tree);
    assert.ok(Math.abs(info.length - (7.13 + lengthRatio) * 0.0381) < 1e-10);
    assert.ok(Math.abs(info.refDiameter - 0.0381) < 1e-10);
  }
});

test('the 2026-10-11 coverage cells stay informational; the revised gate set has 178 points', () => {
  for (const cell of coverageCells) {
    const spec = anchors[cell];
    assert.ok(spec, `missing ${cell}`);
    for (const series of spec.series) {
      assert.equal(series.gate, false, `${cell}/${series.id} must not gate`);
      for (const point of series.points) {
        assert.ok(point.length === 2 || (point.length === 3 && point[2] > 0), `${cell}: bad point ${point}`);
      }
      if (series.quantity === 'cdDelta') assert.ok(fixture(series.referenceFixture).components.length === 2);
    }
  }
  // Fin-free on both sides of every increment: the measured difference cancels
  // the real models' identical fins, so the kernel difference must not carry any.
  for (const cell of coverageCells.filter(c => c.endsWith('-increment'))) {
    const tree = fixture(anchors[cell].fixture);
    assert.ok(!tree.components.some(c => c.children?.length), `${cell}: increment fixture carries fins`);
  }
  // The 2026-11-15 revision removes 13 untested fins-on fairing gates: every gating series'
  // points inside its gate Mach window, the predicate score.mjs counts by.
  const gates = Object.entries(anchors).filter(([name]) => !name.startsWith('_'))
    .flatMap(([, spec]) => spec.series.filter(series => series.gate))
    .reduce((sum, series) => sum + series.points.filter(([m]) =>
      (series.gateMaxMach == null || m <= series.gateMaxMach)
      && (series.gateMinMach == null || m >= series.gateMinMach)).length, 0);
  assert.equal(gates, 178);
  // The finned cells carry the report's three type-A fins as drawn.
  for (const name of ['r100-78-finned.json', 'r100-92-finned.json', 'r100-98-finned.json', 'r100-23.json']) {
    const fins = fixture(name).components.flatMap(c => c.children ?? []);
    assert.equal(fins.length, 1, name);
    const [fin] = fins;
    assert.equal(fin.finCount, 3);
    assert.ok(Math.abs(fin.rootChord / 0.0254 - 1.8) < 1e-6 && Math.abs(fin.tipChord / 0.0254 - 1.8) < 1e-6);
    assert.ok(Math.abs(fin.thickness / 0.0254 - 0.05) < 1e-6);
    assert.equal(fin.airfoilSection, 'hexagonal');
    assert.ok(Math.abs(fin.sweep - fin.height) < 1e-9, `${name}: 45 deg sweep`);
  }
});

for (const flag of ['', '--kbf', '--supersonic', '--hybrid']) {
  // A real-kernel sweep of every model through the scorer: over a second each.
  test(`cdAfterbody subtracts nose pressure, includes base, excludes friction: ${flag || 'Classic'}`, { timeout: 60_000 }, () => {
    const args = ['validation/score.mjs', ...(flag ? [flag] : []), '--strict'];
    const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
    assert.equal(result.stderr, '');
    assert.equal(result.status, 1, 'existing failed gates retain strict exit 1');
    assert.ok(result.stdout.includes(`Gate points: ${gateScores[flag]}/178 within tolerance`));
    // The 2026-08-29 scale scores were measured on the 191-gate set; never relabel them with today's denominator.
    assert.ok(result.stdout.includes('on the 191-gate anchor set of the time, classic scored **13**'));
    for (const cell of ['arcas-short', 'arcas-short-nosection', 'arcas-long']) {
      for (const series of anchors[cell].series.filter(s => s.id.startsWith('cd-transonic-'))) {
        for (const [mach, anchor, pointTol] of series.points) {
          const [, , , , tol, verdict] = scoredRow(result.stdout, cell, series.id, mach);
          assert.equal(tol, `±${(pointTol ?? series.tol).toFixed(4)}`);
          assert.match(verdict, series.gate ? /^(PASS|\*\*FAIL\*\*)$/ : /^(ok|off) \(info\)$/);
          assert.equal(Number(scoredRow(result.stdout, cell, series.id, mach)[1]), anchor);
        }
      }
    }
    // Explicit nose reference, rather than the scorer's removed-afterbody tree.
    const nose = atMach({ name: 'Independent R-100 nose reference', components: [
      { type: 'nosecone', shape: 'parabolic', shapeParameter: 1,
        length: 0.271653, aftRadius: 0.01905, finish: 'polished', thickness: 0.001 },
    ] }, flag);
    for (const [config, , radiusRatio, anchor] of cases) {
      const spec = anchors[`r100-${config}`];
      assert.ok(spec, `missing R-100 config ${config}`);
      const tree = JSON.parse(readFileSync(new URL(`fixtures/${spec.fixture}`, import.meta.url), 'utf8'));
      const body = atMach(tree, flag);
      const expected = radiusRatio === 1 ? body.base : body.pressure - nose.pressure + body.base;
      const section = result.stdout.split(`## r100-${config} `)[1]?.split('\n## ')[0];
      assert.ok(section, `missing score for R-100 config ${config}`);
      const row = section.split('\n').find(line => line.startsWith('| 1.2 |'));
      const columns = row.split('|').map(s => s.trim());
      assert.equal(Number(columns[2]), anchor);
      // CLI prints four decimals: half of its last displayed digit + roundoff.
      assert.ok(Math.abs(Number(columns[3]) - expected) <= 0.000050001,
        `${config}: scored ${columns[3]}, direct kernel ${expected}`);
      assert.ok(Math.abs(Number(columns[4]) - (expected - anchor)) <= 0.000050001);
      assert.match(columns[6], /^(ok|off) \(info\)$/);
    }
    // cdDelta: this fixture's total CD minus the reference fixture's, both
    // evaluated directly here at the row's Mach.
    for (const cell of ['r100-82-increment', 'r100-95-increment', 'r100-101-increment']) {
      const [series] = anchors[cell].series;
      for (const mach of [0.9, 1.2]) {
        const expected = atMach(fixture(anchors[cell].fixture), flag, mach).total
          - atMach(fixture(series.referenceFixture), flag, mach).total;
        const [, anchor, model, , tol, verdict] = scoredRow(result.stdout, cell, series.id, mach);
        const point = series.points.find(([m]) => m === mach);
        assert.equal(Number(anchor), point[1]);
        assert.ok(Math.abs(Number(model) - expected) <= 0.000050001,
          `${cell} M${mach}: scored ${model}, direct kernel difference ${expected}`);
        // The point's own third-element tolerance is the one printed and applied.
        assert.equal(tol, `±${point[2].toFixed(4)}`);
        assert.equal(verdict, Math.abs(Number(model) - point[1]) <= point[2] ? 'ok (info)' : 'off (info)');
      }
    }
  });
}

// TN D-4013 subsonic CP (2026-10-11, board row 85): informational, one series per
// independent read of the report figure, at the Machs the report tested.
const subsonicCp = {
  'arcas-short': ['cp-subsonic-tunnel-deckread', 'cp-subsonic-tunnel-agentread', 'cp-subsonic-tunnel-scanread'],
  'arcas-long': ['cp-subsonic-tunnel-deckread', 'cp-subsonic-tunnel-scanread'],
};

test('the TN D-4013 subsonic CP reads are informational, at tested Machs, every read kept', () => {
  for (const [cell, ids] of Object.entries(subsonicCp)) {
    const series = anchors[cell].series.filter(s => s.id.startsWith('cp-subsonic-tunnel-'));
    assert.deepEqual(series.map(s => s.id), ids);
    for (const s of series) {
      assert.equal(s.quantity, 'cpPctL');
      assert.equal(s.gate, false, `${cell}/${s.id} must not gate`);
      // The report's stated CN/Cm accuracy carried through x_cp, never a read band.
      assert.equal(s.tol, 0.5);
      // TN D-4013 p.4: both models ran M0.60, 0.80, 0.90 (Short also 0.95); no 0.70/0.85.
      assert.deepEqual(s.points.map(([m]) => m), [0.6, 0.8, 0.9]);
    }
    // The reads disagree; none may be silently replaced by another.
    const atM06 = series.map(s => s.points[0][1]);
    assert.equal(new Set(atM06).size, atM06.length, `${cell}: duplicate read`);
  }
});

for (const flag of ['', '--kbf', '--supersonic', '--hybrid']) {
  test(`subsonic CP rows score the kernel's own CP at tunnel Re: ${flag || 'Classic'}`, { timeout: 30_000 }, () => {
    const args = ['validation/score.mjs', ...(flag ? [flag] : [])];
    const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
    assert.equal(result.stderr, '');
    assert.match(result.stdout, /Gate points: \d+\/178 within tolerance/);
    for (const [cell, ids] of Object.entries(subsonicCp)) {
      for (const mach of [0.6, 0.8, 0.9]) {
        resetEngine();
        const rocket = OrkRocket.buildTree(fixture(anchors[cell].fixture));
        if (flag === '--kbf') rocket.setRogersModifiedBarrowman(true);
        if (flag === '--supersonic') rocket.setSupersonicAero(true);
        if (flag === '--hybrid') rocket.setHybridAero(true);
        const { length } = rocket.staticInfo();
        const sweep = rocket.dragSweep({ machMin: mach, machMax: mach, machStep: 0.025, aoaDeg: 0,
          machAlt: anchors[cell].machAlt });
        const expected = (sweep.cp[0] / length) * 100;
        for (const id of ids) {
          const [, anchor, model, , tol, verdict] = scoredRow(result.stdout, cell, id, mach);
          const point = anchors[cell].series.find(s => s.id === id).points.find(([m]) => m === mach);
          assert.equal(Number(anchor), point[1]);
          assert.ok(Math.abs(Number(model) - expected) <= 0.000050001,
            `${cell}/${id} M${mach}: scored ${model}, direct kernel ${expected}`);
          assert.equal(tol, '±0.5000');
          assert.equal(verdict, Math.abs(Number(model) - point[1]) <= 0.5 ? 'ok (info)' : 'off (info)');
        }
      }
    }
  });
}

// TN D-4013 fins-on C_A,corr, re-read 2026-10-11 off the NTRS scan (validation/digitize/read-d4013-ca.py).
// The 2026-08 deck read sat below the curve all through the drag rise (Short M0.90 0.350 against the
// scan's 0.4201, Long M1.00 0.63 against 0.7253); these pins keep it from coming back by accident.
const finsOnReread = {
  'arcas-short': [[0.6, 0.295], [0.7, 0.3087], [0.8, 0.3295], [0.9, 0.4201], [0.95, 0.5658], [1.0, 0.683],
    [1.05, 0.685], [1.1, 0.666], [1.15, 0.635], [1.2, 0.596]],
  'arcas-long': [[0.6, 0.348], [0.7, 0.355], [0.8, 0.3714], [0.9, 0.4516], [0.95, 0.5928], [1.0, 0.7253],
    [1.05, 0.7279], [1.1, 0.698], [1.15, 0.665], [1.2, 0.6219]],
};

test('the TN D-4013 fins-on gates use tested Machs and report budgets; fairing reads stay informational', () => {
  const series = (cell, id) => anchors[cell].series.find(s => s.id === id);
  const tolerances = {
    'arcas-short': [0.008, 0.008, 0.012, 0.012, 0.010, 0.008],
    'arcas-long': [0.008, 0.008, 0.012, 0.011, 0.008],
  };
  for (const [cell, points] of Object.entries(finsOnReread)) {
    const s = series(cell, 'cd-transonic-tunnel');
    const machs = cell === 'arcas-short' ? [0.6, 0.8, 0.9, 0.95, 1, 1.2] : [0.6, 0.8, 0.9, 1, 1.2];
    assert.deepEqual(s.points, points.filter(([m]) => machs.includes(m))
      .map(([m, value], i) => [m, value, tolerances[cell][i]]));
    assert.equal(s.gate, true);
    assert.equal(s.base, 'excluded');
    assert.equal(s.tol, undefined, 'every tested point has its own budget, no old fallback');
    assert.match(s.source, /read-d4013-ca\.py/);
    assert.match(s.source, /d4013-finson-budget\.mjs/);
    assert.match(s.source, /RSS/);
    const fairing = series(cell, 'cd-transonic-fairing');
    assert.equal(fairing.gate, false);
    assert.equal(fairing.quantity, 'cd');
    assert.equal(fairing.base, 'excluded');
    assert.equal(fairing.tol, 0.03, 'old informational band retained, no fabricated measurement accuracy');
    assert.match(fairing.source, /fairing/);
    assert.deepEqual(fairing.points, points.filter(([m]) => !machs.includes(m)));
    // The calculator is reproducible from the entire unchanged read curve.
    const budgets = finsOnBudgets(points).filter(p => machs.includes(p.mach));
    assert.deepEqual(budgets.map(p => p.tolerance), tolerances[cell]);
    for (const p of budgets) {
      const rss = Math.sqrt(0.004 ** 2 + (0.01 * 0.4225) ** 2 + 0.004 ** 2 + (0.003 * p.slope) ** 2);
      assert.ok(Math.abs(rss - p.rss) < 1e-14);
      assert.ok(p.tolerance >= rss && p.tolerance - rss < 0.001);
      assert.ok(p.tolerance < 0.03, 'never widen the old band');
    }
  }
  // arcas-short-nosection gates the same tunnel run through another kernel path: its CD series must
  // stay verbatim copies of the parent's, or the two cells stop measuring the same thing.
  for (const id of ['cd-transonic-tunnel', 'cd-transonic-fairing', 'cd-supersonic-tunnel']) {
    const parent = series('arcas-short', id);
    const copy = series('arcas-short-nosection', id);
    assert.deepEqual(copy.points, parent.points, `${id} points drifted from arcas-short`);
    assert.equal(copy.tol, parent.tol);
    assert.equal(copy.gate, parent.gate);
  }
});

test('v0.235 switches: --no-* flags score the pre-v0.235 laws; the old --experimental-* flags are refused', { timeout: 60_000 }, () => {
  const off = ['--no-supersonic-base', '--no-sweep-wave', '--no-kbf-section-sweep'];
  // All three off: Kbf 37 and Supersonic 75 of 178 on today's fixtures (register 11 December 2026 (c)).
  for (const [flag, want] of [['--kbf', 37], ['--supersonic', 75]]) {
    const result = spawnSync(process.execPath, ['validation/score.mjs', flag, ...off], { cwd: root, encoding: 'utf8' });
    assert.equal(result.stderr, '');
    assert.ok(result.stdout.includes(`Gate points: ${want}/178 within tolerance`), `${flag} with all three off`);
  }
  for (const old of ['--experimental-supersonic-base', '--experimental-sweep-wave', '--experimental-kbf-section-sweep']) {
    const result = spawnSync(process.execPath, ['validation/score.mjs', old], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 2, old);
    assert.ok(result.stderr.includes(`use --no-${old.slice(15)} to turn it off`), old);
  }
});

// Round 2 row 18 (decision 12): the boat-tail research switch and its component cells. Every new cell is
// informational, so the 178-point gate set and its published percentages are untouched.
const boatTailCells = {
  'd4821-bt-': 6, 'l56k22-bt-': 13, 'tnd7192-bt-': 4, 'l51f29-': 5,
};
test('row 18 boat-tail cells are informational and complete; the Fig. 13(a) set has all 15 symbols', () => {
  const names = Object.keys(anchors).filter(name => !name.startsWith('_'));
  for (const [prefix, count] of Object.entries(boatTailCells)) {
    const cells = names.filter(name => name.startsWith(prefix));
    assert.equal(cells.length, count, prefix);
    for (const cell of cells) {
      const tree = fixture(anchors[cell].fixture);
      assert.equal(tree.components.at(-1).type, 'transition', `${cell}: ends in the boat tail`);
      assert.ok(tree.components.at(-1).aftRadius < tree.components.at(-1).foreRadius, `${cell}: decreasing`);
      for (const series of anchors[cell].series) {
        assert.equal(series.gate, false, `${cell}/${series.id} must not gate`);
        for (const point of series.points) assert.ok(point.length === 3 && point[2] > 0, `${cell}: bad point ${point}`);
      }
    }
  }
  const fig13a = names.filter(name => name.endsWith('-fig13a-2read'));
  assert.equal(fig13a.length, 15);
  for (const cell of fig13a) {
    const [series] = anchors[cell].series;
    assert.equal(series.quantity, 'cdAfterbody');
    assert.equal(series.gate, false);
    // The report's stated +/-0.01 combined with the reading bound, never less than the stated accuracy.
    assert.ok(series.points[0][2] >= 0.01 && series.points[0][2] < 0.011, cell);
  }
});

function candidateAt(tree, flag, candidate, mach) {
  resetEngine();
  const rocket = OrkRocket.buildTree(tree);
  if (flag === '--kbf') rocket.setRogersModifiedBarrowman(true);
  if (flag === '--supersonic') rocket.setSupersonicAero(true);
  if (candidate !== 'off') rocket.setBoatTailCandidate(candidate);
  return rocket.dragSweep({ machMin: mach, machMax: mach, machStep: 0.025, aoaDeg: 0 }).powerOff;
}

test('--candidate: off is the implicit default, Classic ignores it, and the tail quantities sample the exact Mach', { timeout: 60_000 }, () => {
  const cell = 'd4821-bt-l15-b5';
  const base = ['validation/score.mjs', '--fixture', `validation/fixtures/${anchors[cell].fixture}`];
  const run = (...args) => spawnSync(process.execPath, [...base, ...args], { cwd: root, encoding: 'utf8' });
  const invalid = run('--kbf', '--candidate', 'D4821');
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /--candidate requires off, A, B, A8, A10 or A16/);
  const header = s => s.replace(/Row 18 boat-tail candidate: [AB]\.\n\n/, '');
  assert.equal(run('--supersonic', '--candidate', 'off').stdout, run('--supersonic').stdout);
  assert.equal(header(run('--candidate', 'A').stdout), run().stdout, 'Classic ignores A');
  assert.equal(header(run('--candidate', 'B').stdout), run().stdout, 'Classic ignores B');
  assert.equal(header(run('--supersonic', '--candidate', 'B').stdout), run('--supersonic').stdout, 'B is Kbf only');
  assert.equal(header(run('--kbf', '--candidate', 'A').stdout), run('--kbf').stdout, 'A is not a Kbf candidate');
  const tree = fixture(anchors[cell].fixture);
  const forebody = { ...tree, components: tree.components.slice(0, -1) };
  for (const [flag, candidate] of [['--supersonic', 'A'], ['--kbf', 'B']]) {
    const scored = run(flag, '--candidate', candidate);
    assert.equal(scored.status, 0, scored.stderr);
    for (const mach of [0.95, 1.25]) {
      const full = candidateAt(tree, flag, candidate, mach);
      const fore = candidateAt(forebody, flag, candidate, mach);
      const [, , baseModel] = scoredRow(scored.stdout, cell, 'cd-base-fig15b', mach);
      const [, , tailModel] = scoredRow(scored.stdout, cell, 'cd-afterbody-fig17b', mach);
      assert.ok(Math.abs(Number(baseModel) - full.base[0]) <= 0.000050001, `${flag} ${candidate} M${mach} base`);
      assert.ok(Math.abs(Number(tailModel) - (full.pressure[0] - fore.pressure[0] + full.base[0])) <= 0.000050001,
        `${flag} ${candidate} M${mach} tail`);
      if (mach === 1.25) {
        // Above Mach 1.2 both candidates carry the full cube law: base x r_b / r_fore.
        const shipped = candidateAt(tree, flag, 'off', mach);
        const tail = tree.components.at(-1);
        const ratio = tail.aftRadius / tail.foreRadius;
        assert.ok(Math.abs(full.base[0] - shipped.base[0] * ratio) < 1e-12, `${flag} ${candidate} cube law`);
      }
    }
  }
});

test('--candidate A8/A10/A16: A on tails at or below the cap, the shipped law above it', { timeout: 120_000 }, () => {
  const strip = s => s.replace(/Row 18 boat-tail candidate: \w+\.\n\n/, '');
  const runCell = (cell, ...args) => spawnSync(process.execPath,
    ['validation/score.mjs', '--fixture', `validation/fixtures/${anchors[cell].fixture}`, '--supersonic', ...args],
    { cwd: root, encoding: 'utf8' });
  // 4.9 deg (D-4821 l15-b5), 9.8 deg (D-4821 l15-b10), 17.0 deg chord (TN D-7192 config 1).
  for (const [cell, inside] of [['d4821-bt-l15-b5', ['A8', 'A10', 'A16']], ['d4821-bt-l15-b10', ['A10', 'A16']],
    ['tnd7192-bt-config1', []]]) {
    const off = runCell(cell).stdout;
    const a = strip(runCell(cell, '--candidate', 'A').stdout);
    assert.notEqual(a, off, `${cell}: A moves it`);
    for (const cap of ['A8', 'A10', 'A16']) {
      const scored = runCell(cell, '--candidate', cap);
      assert.equal(scored.status, 0, scored.stderr);
      assert.equal(strip(scored.stdout), inside.includes(cap) ? a : off, `${cell} ${cap}`);
    }
  }
});
