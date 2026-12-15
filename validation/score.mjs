/**
 * Validation scoring harness — grades the JS engine against the measured
 * anchor datasets in validation/anchors.json (see
 * docs/research/validation-anchors-2026-08-03.md for provenance).
 *
 * Usage:
 *   node validation/score.mjs               # classic model (both flags off)
 *   node validation/score.mjs --kbf         # score with rogersKbf ON — THE SHIPPED DEFAULT
 *   node validation/score.mjs --supersonic  # score with the supersonicAero flag ON
 *   node validation/score.mjs --hybrid      # experimental Mach 0.8-1.2 blend
 *   node validation/score.mjs --hybrid --no-supersonic-base  # pre-v0.235 base law (C1 off)
 *   node validation/score.mjs --kbf --no-sweep-wave --no-kbf-section-sweep  # pre-v0.235 fin sweep relief
 *   node validation/score.mjs --supersonic --fixture <another fixture.json>
 *   node validation/score.mjs --kbf --candidate off  # body-base law: A (the default since C17,
 *                                                   # 2026-12-14), off (pre-C17), B, D4821
 *   node validation/score.mjs --kbf --pitch-damping off  # damping: arm+linear1 (the default since
 *                                                   # C12, 2026-12-15), off (pre-C12), arm, arm+linear3
 *   node validation/score.mjs --supersonic --boat-tail off  # boat-tail base law (row 18): A16 (the default
 *                                                   # since C18, 2026-12-15), off (pre-C18), A, B, A8, A10
 *   node validation/score.mjs --strict      # exit 1 if any gate point fails
 *
 * The three flags are the app's three aero models, and `--kbf` is the one the
 * app actually launches with. It was missing until 2026-08-26: the Kbf score
 * was being carried by HAND from sitting to sitting (working-notes: "Kbf
 * 17/175 carried forward — score.mjs has no Kbf flag"), which meant the only
 * model most users ever fly was the one model no change could be scored
 * against. A kernel edit gated on `rogersKbf` was unverifiable by this harness
 * on the exact model it shipped to.
 *
 * Requires the engine to be built first (`npm run build`, or
 * `npm run build -w @online-openrocket/engine`).
 *
 * Baseline expectation (classic Extended Barrowman, pre-supersonic-build):
 * supersonic CP series FAIL on every fixture — body CP is frozen at its
 * Mach-1 value in the kernel. That failure is the point of this harness;
 * each build phase should turn rows green without breaking the others.
 */
import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const { OrkRocket, resetEngine } = await import(
  pathToFileURL(join(here, '..', 'packages', 'engine', 'dist', 'index.js')).href
);

const anchors = JSON.parse(readFileSync(join(here, 'anchors.json'), 'utf8'));
const fixtureOption = process.argv.indexOf('--fixture');
const fixturePath = fixtureOption < 0 ? undefined : process.argv[fixtureOption + 1];
if (fixtureOption >= 0 && (!fixturePath || fixturePath.startsWith('--'))) {
  throw new Error('--fixture requires a path');
}
const fixtureName = fixturePath && basename(fixturePath);
const anchorFixture = fixtureName === 'rma53d02-fig1b.json' ? 'rma53d02.json' : fixtureName;
const scoredAnchors = Object.entries(anchors).filter(([name, spec]) =>
  !name.startsWith('_') && (!anchorFixture || spec.fixture === anchorFixture));
if (scoredAnchors.length === 0) throw new Error(`No anchor dataset for ${fixturePath}`);
// The gate count, DERIVED with the same predicate the grading loop uses below
// and never typed. The header carried a hand-written 175 from the 2026-08-29
// revision long after that revision became 191, which is what a number typed
// into prose does; this one cannot go stale (corrected 2026-09-21).
const gateTotalExpected = Object.entries(anchors)
  .filter(([n]) => !n.startsWith('_'))
  .reduce((t, [, spec]) => t + spec.series.reduce((sum, ser) => sum + (ser.gate
    ? ser.points.filter(([m]) => (ser.gateMaxMach == null || m <= ser.gateMaxMach)
      && (ser.gateMinMach == null || m >= ser.gateMinMach)).length
    : 0), 0), 0);
const candidateOption = process.argv.indexOf('--candidate');
// C17 (Eric, 2026-12-14): the kernel's default body-base law is A in every non-Classic
// model. No --candidate scores that default; --candidate A scores the same and prints the same.
const candidate = candidateOption < 0 ? 'A' : process.argv[candidateOption + 1];
if (!['off', 'A', 'B', 'D4821'].includes(candidate)) {
  throw new Error('--candidate requires off, A, B or D4821');
}
const dampingOption = process.argv.indexOf('--pitch-damping');
// C12 (Eric, 2026-12-15): the kernel's default pitch/yaw damping is arm+linear1 in every
// non-Classic model. Every anchor here is static (no pitch or yaw rate), so the damping cannot
// reach a score; the flag exists to show that, and prints which damping was flown.
const pitchDamping = dampingOption < 0 ? 'arm+linear1' : process.argv[dampingOption + 1];
if (!['off', 'arm', 'arm+linear1', 'arm+linear3'].includes(pitchDamping)) {
  throw new Error('--pitch-damping requires off, arm, arm+linear1 or arm+linear3');
}
// Round 2 row 18 (decision 12). C18 (Eric, 2026-12-15): the kernel's default boat-tail base law is
// A16, which acts in the Supersonic model and Hybrid's supersonic endpoint; Kbf and Classic ignore
// it. No --boat-tail scores that default. off is the pre-C18 law; A, B (Kbf only), A8 and A10 are
// research values. A8, A10, A16: A only where the base-owning tail's chord half-angle is at or
// below 8, 10, 16 deg.
const boatTailOption = process.argv.indexOf('--boat-tail');
const boatTail = boatTailOption < 0 ? 'A16' : process.argv[boatTailOption + 1];
if (!['off', 'A', 'B', 'A8', 'A10', 'A16'].includes(boatTail)) {
  throw new Error('--boat-tail requires off, A, B, A8, A10 or A16');
}
const strict = process.argv.includes('--strict');
const hybrid = process.argv.includes('--hybrid');
const supersonic = process.argv.includes('--supersonic');
const kbf = process.argv.includes('--kbf');
// v0.235 (Eric, 2026-12-11: "ship all three"): C1 supersonic base, two-edge fin
// sweep relief and the Kbf named-section sweep are ON by default in the kernel;
// these flags turn each OFF to score the pre-v0.235 law.
const noSupersonicBase = process.argv.includes('--no-supersonic-base');
const noSweepWave = process.argv.includes('--no-sweep-wave');
const noKbfSectionSweep = process.argv.includes('--no-kbf-section-sweep');
for (const old of ['--experimental-supersonic-base', '--experimental-sweep-wave', '--experimental-kbf-section-sweep']) {
  if (process.argv.includes(old)) { console.error(`${old} is gone: on by default since v0.235; use --no-${old.slice(15)} to turn it off.`); process.exit(2); }
}
// Named once so the header, the filename a caller redirects to, and any future
// summary line cannot drift apart. Both flags together is not one of the app's
// models — it sets both, and says so, rather than silently scoring something
// no user can select.
const modelName = hybrid ? 'HYBRID experimental (Kbf/Supersonic, Mach 0.8-1.2)' : supersonic && kbf ? 'SUPERSONIC + Rogers Kbf (both flags on)'
  : supersonic ? 'SUPERSONIC AERO model (flag on)'
  : kbf ? 'Rogers Kbf model (flag on) — the app default'
  : 'classic Extended Barrowman (flags off)';

/**
 * Build a fixture under the selected model. Every rocket the scorer sweeps -
 * the cell's own, the cdAfterbody nose-only body, a cdDelta reference body -
 * goes through here, so a reference can never be scored under a different
 * model from the body it is subtracted from.
 */
function buildModel(tree) {
  const rocket = OrkRocket.buildTree(tree);
  if (supersonic) rocket.setSupersonicAero(true);
  if (hybrid) rocket.setHybridAero(true);
  if (kbf) rocket.setRogersModifiedBarrowman(true);
  if (noSupersonicBase) rocket.setExperimentalSupersonicBase(false);
  if (noSweepWave) rocket.setExperimentalSweepWave(false);
  if (noKbfSectionSweep) rocket.setExperimentalKbfSectionSweep(false);
  if (candidate !== 'A') rocket.setBodyBaseCandidate(candidate);
  if (pitchDamping !== 'arm+linear1') rocket.setPitchDampingCandidate(pitchDamping);
  if (boatTail !== 'A16') rocket.setBoatTailCandidate(boatTail);
  return rocket;
}

/** Linear interpolation of series y over grid xs at x (clamped to range). */
function interp(xs, ys, x) {
  if (x <= xs[0]) return ys[0];
  if (x >= xs[xs.length - 1]) return ys[ys.length - 1];
  let i = 1;
  while (xs[i] < x) i++;
  const t = (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
  return ys[i - 1] + t * (ys[i] - ys[i - 1]);
}

const DEG_PER_RAD = 57.29577951308232;
let gateTotal = 0;
let gatePass = 0;
const out = [];
out.push(`# Anchor scorecard — ${modelName}`);
out.push('');
if (candidate !== 'A') {
  out.push(`Body-base law: ${candidate}${candidate === 'off' ? ' (pre-C17)' : ' (research)'}, not the default A.`);
  out.push('');
}
if (pitchDamping !== 'arm+linear1') {
  out.push(`Pitch/yaw damping: ${pitchDamping}${pitchDamping === 'off' ? ' (pre-C12)' : ' (research)'}, not the default arm+linear1.`);
  out.push('');
}
if (boatTail !== 'A16') {
  out.push(`Boat-tail base law: ${boatTail}${boatTail === 'off' ? ' (pre-C18)' : ' (research)'}, not the default A16.`);
  out.push('');
}
if (noSupersonicBase) {
  out.push('C1 supersonic base switched OFF (pre-v0.235 law).');
  out.push('');
}
if (noSweepWave) {
  out.push('Two-edge fin sweep relief switched OFF (pre-v0.235 law).');
  out.push('');
}
if (noKbfSectionSweep) {
  out.push('Kbf named-section sweep switched OFF (pre-v0.235 law).');
  out.push('');
}
if (fixturePath) {
  out.push(`Fixture override: ${fixturePath}`);
  out.push('');
}
out.push(`Generated by validation/score.mjs. Quantities: cd = drag coefficient (base included/excluded per series), cdBase = exposed body-base drag, cdTailPressure / cdTail = pressure drag of the last body component (boat tail) without / with the base, cpPctL = CP as % of body length from nose, cpOverL = CP/length, cnaPerRad / cnaPerDeg = normal-force slope. gate=false rows are informational.`);
out.push('');
// Read in isolation these tables look like a tool failing its own tests — a
// reading a beta tester posted publicly on 2026-08-22. Every scorecard now
// says what a FAIL is, and against what, on its own first screen.
out.push('> **How to read this.** A row compares the model against a *measured*');
out.push('> wind-tunnel or free-flight datapoint, and FAIL means it lands outside');
out.push("> that dataset's own stated reading accuracy — a deliberately unforgiving");
out.push('> bar, and one no Barrowman-class method clears through the transonic');
out.push('> drag spike (M 0.95–1.2), where most failures cluster. These are NOT');
out.push('> comparisons against desktop OpenRocket, and nothing in this repo has');
out.push('> ever been run against a desktop build. With the classic model this');
out.push("> engine executes OpenRocket 24.12's own carved Extended Barrowman code");
out.push('> with every added term gated off, which is a PARITY-BY-CONSTRUCTION');
out.push('> argument, not a measurement: engine-java/scripts/difftest.mjs');
out.push('> compares THIS kernel on the JVM against the same kernel compiled to');
out.push('> JavaScript, to a stated tolerance, so what it proves is the TeaVM');
out.push('> compile - not desktop equivalence.');
out.push('> For scale, on the 191-gate anchor set of the time, classic scored **13**, the app');
out.push('> default (Rogers Kbf) **21** and the supersonic model **77** when');
out.push('> scorecard-nosection-2026-08-29.md was written; the table below is the');
out.push('> live count. Improving it is the point of the harness.');
out.push('> Tolerances come from the datasets and are NEVER widened to make a');
out.push('> phase pass (see README).');
out.push('');

for (const [name, spec] of scoredAnchors) {
  resetEngine();
  const tree = JSON.parse(readFileSync(fixturePath ?? join(here, 'fixtures', spec.fixture), 'utf8'));
  const rocket = buildModel(tree);
  const info = rocket.staticInfo();
  const sweepConditions = {
    machMin: 0.05, machMax: spec.maxMach ?? 10, machStep: 0.025,
    aoaDeg: spec.aoaDeg ?? 0, machAlt: spec.machAlt,
  };
  const sweep = rocket.dragSweep(sweepConditions);
  const scale = spec.refAreaScale ?? 1;

  // R-100 C_D,A excludes nose pressure and all skin friction. The supported
  // fixture is a nose immediately followed by a conical transition or tube.
  // Build its nose-only reference with identical model and sweep conditions.
  let noseSweep;
  let cylindricalAfterbody = false;
  if (spec.series.some(series => series.quantity === 'cdAfterbody')) {
    const [nose, afterbody] = tree.components;
    if (tree.components.length !== 2 || nose.type !== 'nosecone'
      || !['transition', 'bodytube'].includes(afterbody.type)
      || tree.components.some(component => component.children?.length)) {
      throw new Error(`${name}: cdAfterbody requires only a nose and an afterbody`);
    }
    cylindricalAfterbody = afterbody.type === 'bodytube';
    if (!cylindricalAfterbody) {
      noseSweep = buildModel({ ...tree, components: [nose] }).dragSweep(sweepConditions);
    }
  }

  // cdDelta: this fixture's total CD minus a REFERENCE fixture's total CD at
  // the same Mach, both swept with identical flags and conditions. It scores a
  // measured configuration-minus-configuration increment (R-100 Figure 10: a
  // boattailed body minus the same-length cylinder, whose identical nose and
  // fins cancel in the measurement) without asking the kernel to model parts
  // that cancel. Swept once per reference fixture per cell.
  const referenceSweeps = new Map();
  for (const series of spec.series) {
    if (series.quantity !== 'cdDelta' || referenceSweeps.has(series.referenceFixture)) continue;
    if (!series.referenceFixture) throw new Error(`${name}/${series.id}: cdDelta needs referenceFixture`);
    const refTree = JSON.parse(readFileSync(join(here, 'fixtures', series.referenceFixture), 'utf8'));
    referenceSweeps.set(series.referenceFixture, buildModel(refTree).dragSweep(sweepConditions));
  }

  // cdTailPressure / cdTail: the last top-level component's own pressure drag (a boat tail),
  // as the full fixture's pressure minus the same fixture without that component, plus the
  // base for cdTail. Sampled at the exact Mach (a 0.025 grid would smear the Mach 1.05-1.2
  // ramps). Friction is excluded, as in the tunnel integrations these cells score.
  let tailForebody;
  if (spec.series.some(series => series.quantity === 'cdTailPressure' || series.quantity === 'cdTail')) {
    if (tree.components.length < 2 || tree.components.at(-1).type !== 'transition') {
      throw new Error(`${name}: cdTail requires a fixture ending in a transition`);
    }
    tailForebody = buildModel({ ...tree, components: tree.components.slice(0, -1) });
  }
  const exactAt = (r, mach) => r.dragSweep({ ...sweepConditions, machMin: mach, machMax: mach }).powerOff;

  out.push(`## ${name} — ${tree.name}`);
  out.push('');
  out.push(`Length ${info.length.toFixed(4)} m, kernel ref diameter ${info.refDiameter.toFixed(4)} m, dataset ref-area scale x${scale}.`);
  out.push('');

  const model = (series, mach) => {
    switch (series.quantity) {
      case 'cdBase': {
        const exact = rocket.dragSweep({ ...sweepConditions, machMin: mach, machMax: mach });
        return exact.powerOff.base[0] * (series.baseAreaRatio ?? 1) * scale;
      }
      case 'cdTailPressure':
      case 'cdTail': {
        const full = exactAt(rocket, mach);
        const tail = full.pressure[0] - exactAt(tailForebody, mach).pressure[0];
        return (series.quantity === 'cdTail' ? tail + full.base[0] : tail) * scale;
      }
      case 'cdAfterbody': {
        const base = interp(sweep.machs, sweep.powerOff.base, mach);
        if (cylindricalAfterbody) return base * scale;
        const pressure = interp(sweep.machs, sweep.powerOff.pressure, mach);
        const nosePressure = interp(noseSweep.machs, noseSweep.powerOff.pressure, mach);
        return (pressure - nosePressure + base) * scale;
      }
      case 'cdDelta': {
        const ref = referenceSweeps.get(series.referenceFixture);
        return (interp(sweep.machs, sweep.powerOff.total, mach)
          - interp(ref.machs, ref.powerOff.total, mach)) * scale;
      }
      case 'cd': {
        let cd = interp(sweep.machs, sweep.powerOff.total, mach);
        if (series.base === 'excluded') cd -= interp(sweep.machs, sweep.powerOff.base, mach);
        return cd * scale;
      }
      case 'cpPctL':
        return (interp(sweep.machs, sweep.cp, mach) / info.length) * 100;
      case 'cpOverL':
        return interp(sweep.machs, sweep.cp, mach) / info.length;
      case 'cnaPerRad':
        return interp(sweep.machs, sweep.cna, mach) * scale;
      case 'cnaPerDeg':
        return (interp(sweep.machs, sweep.cna, mach) * scale) / DEG_PER_RAD;
      default:
        throw new Error(`unknown quantity ${series.quantity}`);
    }
  };

  for (const series of spec.series) {
    out.push(`### ${series.id} (${series.quantity}${series.base ? `, base ${series.base}` : ''})`);
    out.push('');
    out.push(`_${series.source}_`);
    out.push('');
    out.push('| Mach | anchor | model | delta | tol | result |');
    out.push('|---|---|---|---|---|---|');
    // A point may carry its own tolerance as a third element, for datasets
    // whose stated accuracy varies point to point (R-100: a Mach error that
    // matters only where the measured curve is steep).
    for (const [mach, anchor, pointTol] of series.points) {
      const m = model(series, mach);
      const tol = pointTol != null ? pointTol
        : series.relTol != null ? Math.abs(anchor) * series.relTol : series.tol;
      const delta = m - anchor;
      const inTol = Math.abs(delta) <= tol;
      const gated = series.gate
        && (series.gateMaxMach == null || mach <= series.gateMaxMach)
        && (series.gateMinMach == null || mach >= series.gateMinMach);
      if (gated) {
        gateTotal++;
        if (inTol) gatePass++;
      }
      const result = gated ? (inTol ? 'PASS' : '**FAIL**') : (inTol ? 'ok (info)' : 'off (info)');
      out.push(`| ${mach} | ${anchor} | ${m.toFixed(4)} | ${delta >= 0 ? '+' : ''}${delta.toFixed(4)} | ±${tol.toFixed(4)} | ${result} |`);
    }
    out.push('');
  }
}

out.push('## Summary');
out.push('');
out.push(gateTotal > 0
  ? `**Gate points: ${gatePass}/${gateTotal} within tolerance** (${((100 * gatePass) / gateTotal).toFixed(1)}%). Informational rows excluded.`
  : '**No gated points** in the selected dataset(s); every row is informational.');
out.push('');
console.log(out.join('\n'));

if (strict && gatePass < gateTotal) process.exit(1);
