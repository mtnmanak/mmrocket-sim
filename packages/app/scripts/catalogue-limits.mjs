/**
 * Must the owner look at this catalogue before it is published? (His limits of 29 December 2026.)
 * The data reaches app users without a release, and ThrustCurve can hold a wrong but plausible figure, so a normal
 * week goes out by itself and a large change waits. No dependencies: the plan job runs without npm ci.
 */
/** More than this change in impulse, propellant or total weight of one motor, or in the impulse of its curve, asks. */
export const LARGE_CHANGE = 0.05;
/** More motors than this with a changed figure that affects a flight ask, however small each change is. */
export const MANY_MOTORS = 10;
/** Checked against LARGE_CHANGE. */
const WEIGHED = { totImpulseNs: ['impulse', 'Ns'], propWeightG: ['propellant', 'g'], totalWeightG: ['total weight', 'g'] };
/** These only count towards MANY_MOTORS. Delay lists and names change no flight that is already set up. */
const COUNTED = { avgThrustN: ['average thrust', 'N'], maxThrustN: ['maximum thrust', 'N'], burnTimeS: ['burn time', 's'],
  diameter: ['diameter', 'mm'], length: ['length', 'mm'] };
const NOZZLE = { exitDiameterM: ['nozzle exit', 'm'], throatDiameterM: ['nozzle throat', 'm'] };
const SHOWN = 40;

const parse = bytes => JSON.parse(Buffer.from(bytes).toString('utf8'));
const known = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
const large = (before, after) => Math.abs(after / before - 1) > LARGE_CHANGE + 1e-9;
const show = (value, unit) => (known(value) ? `${Number(value.toPrecision(6))} ${unit}` : 'none');
// ThrustCurve text goes into a GitHub summary: no markup, no line break, no endless name.
const label = row => `${row.manufacturerAbbrev ?? row.manufacturer ?? '?'} ${row.designation ?? row.motorId}`.replace(/[^\w .,/+()-]/g, '?').slice(0, 60);

/** Impulse under a published curve, in Ns. */
export function curveImpulse(file) {
  const samples = Array.isArray(file?.samples) ? file.samples : [];
  let sum = 0;
  for (let i = 1; i < samples.length; i++) sum += (samples[i][0] - samples[i - 1][0]) * (samples[i][1] + samples[i - 1][1]) / 2;
  return sum;
}
/** What of a file can reach a flight or the choice between files. Its place in the list cannot. */
const grams = value => (known(value) ? Math.round(value * 1e6) / 1e6 : null);
const flown = file => JSON.stringify([file.samples, grams(file.masses?.totalWeightG), grams(file.masses?.propWeightG), file.source, !!file.preferred]);

/**
 * The app flies one of a motor's files and picks it by quality (pickSampleFile in thrustcurve.ts, which this job cannot
 * load). So a file that comes or goes is compared with every file it could replace or be replaced by.
 */
function curveChange(was, now) {
  const before = new Set(was.map(flown)), after = new Set(now.map(flown));
  const came = now.filter(file => !before.has(flown(file))), went = was.filter(file => !after.has(flown(file)));
  if (!came.length && !went.length) return null;
  const apart = (a, b) => large(curveImpulse(a), curveImpulse(b))
    || ['totalWeightG', 'propWeightG'].some(key => known(a.masses?.[key]) && known(b.masses?.[key]) && large(a.masses[key], b.masses[key]));
  const list = files => files.map(file => show(curveImpulse(file), 'Ns')).join(', ') || 'none';
  const same = list(was) === list(now) ? ' (points, source or stated weights of a file changed)' : '';
  return { text: `thrust curves ${list(was)} -> ${list(now)}${same}`,
    large: was.length > 0 && (!now.length || came.some(file => was.some(old => apart(old, file))) || went.some(old => now.some(file => apart(old, file)))) };
}

/**
 * { review, reasons, changes }: reasons say why the owner is asked, changes name the motors with old and new values.
 * Without the version before, nothing can be compared, and that asks too.
 */
export function publicationReview({ motorsBytes, curvesBytes, previousMotorsBytes, previousCurvesBytes }) {
  if (!previousMotorsBytes || !previousCurvesBytes) {
    return { review: true, reasons: ['The version that is live now could not be read, so nothing could be compared.'], changes: [] };
  }
  const before = new Map(parse(previousMotorsBytes).motors.map(row => [row.motorId, row]));
  const after = new Map(parse(motorsBytes).motors.map(row => [row.motorId, row]));
  const oldCurves = parse(previousCurvesBytes).curves, newCurves = parse(curvesBytes).curves;
  const gone = [], big = [], small = [], added = [];
  for (const [id, row] of before) if (!after.has(id)) gone.push(`${label(row)} is no longer in the catalogue`);
  for (const [id, row] of after) {
    const old = before.get(id);
    if (!old) { added.push(`${label(row)} is new`); continue; }
    const parts = [];
    let isLarge = false;
    const compare = (was, now, [name, unit], limited) => {
      if (was === now || (!known(was) && !known(now))) return;
      parts.push(`${name} ${show(was, unit)} -> ${show(now, unit)}`);
      // A figure that was there and is gone is as large as a change gets.
      if (limited && known(was) && (!known(now) || large(was, now))) isLarge = true;
    };
    for (const [key, words] of Object.entries(WEIGHED)) compare(old[key], row[key], words, true);
    for (const [key, words] of Object.entries(COUNTED)) compare(old[key], row[key], words, false);
    for (const [key, words] of Object.entries(NOZZLE)) compare(old.nozzle?.[key], row.nozzle?.[key], words, false);
    const curve = curveChange(oldCurves[id] ?? [], newCurves[id] ?? []);
    if (curve) { parts.push(curve.text); if (curve.large) isLarge = true; }
    if (parts.length) (isLarge ? big : small).push(`${label(row)}: ${parts.join('; ')}`);
  }
  const moved = big.length + small.length, reasons = [];
  const motors = n => `${n} motor${n === 1 ? '' : 's'}`;
  if (gone.length) reasons.push(`${motors(gone.length)} would disappear from the catalogue.`);
  if (big.length) reasons.push(`${motors(big.length)} would change in impulse, propellant or weight by more than ${LARGE_CHANGE * 100}%, or lose the figure or the curve.`);
  if (moved > MANY_MOTORS) reasons.push(`${motors(moved)} would change in a figure that affects a flight; up to ${MANY_MOTORS} go out by themselves.`);
  return { review: reasons.length > 0, reasons, changes: [...gone, ...big, ...small, ...added] };
}

/** The part of the step summary that the owner reads. */
export function reviewSummary({ review, reasons, changes }) {
  return [`### ${review ? 'Your approval is needed' : 'This goes out by itself'}`, '',
    ...(review ? reasons.map(reason => `- ${reason}`) : ['- No motor disappears, none changes by more than the limits.']), '',
    '#### What changes for a flight (largest first)', '',
    ...(changes.length ? changes.slice(0, SHOWN).map(line => `- ${line}`) : ['- Nothing.']),
    ...(changes.length > SHOWN ? [`- and ${changes.length - SHOWN} more.`] : []), '', ''].join('\n');
}
