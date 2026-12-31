/**
 * Must the owner look at this catalogue before it is published? (His limits of 29 December 2026.)
 * The data reaches app users without a release, and ThrustCurve can hold a wrong but plausible figure, so a normal
 * week goes out by itself and a large change waits. No packages: the plan job runs without npm ci.
 * The 30 December ruling lists every change to a motor's designation, common name, manufacturer abbreviation or
 * propellant description. More than 10 such motors ask for approval, counted separately from changes that affect flight.
 */
import { flownCurve } from './motor-samples.mjs';
import { isPreferredFlightCurve, isQuarantinedCurveFile } from '../src/services/curveCuration.mjs';

/** More than this change in impulse, propellant or total weight of one motor asks about both the listing and the selected file. */
export const LARGE_CHANGE = 0.05;
/** More motors than this with a changed figure that affects a flight ask, however small each change is. */
export const MANY_MOTORS = 10;
const MANY_RENAMES = 10;
/** Checked against LARGE_CHANGE. */
const WEIGHED = { totImpulseNs: ['impulse', 'Ns'], propWeightG: ['propellant', 'g'], totalWeightG: ['total weight', 'g'] };
/** These only count towards MANY_MOTORS. */
const COUNTED = { avgThrustN: ['average thrust', 'N'], burnTimeS: ['burn time', 's'], diameter: ['diameter', 'mm'], length: ['length', 'mm'] };
const DELAYS = { delays: 'delays', delayAdjustable: 'adjustable delay' };
const NAMES = { designation: 'designation', commonName: 'common name', manufacturerAbbrev: 'manufacturer abbreviation', propInfo: 'propellant description' };
/** Shown, not counted: the app reads nozzles from its own files, where a release has been reviewed. */
const NOZZLE = { exitDiameterM: ['nozzle exit', 'm'], throatDiameterM: ['nozzle throat', 'm'] };
/** Lines of each group in the summary. */
const SHOWN = 30;

const parse = bytes => JSON.parse(Buffer.from(bytes).toString('utf8'));
const known = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
// Refreshes carry noise in the last digit (13.000000000000002).
const equal = (a, b) => a === b || (known(a) && known(b) && Math.abs(a - b) <= 1e-9 * Math.max(a, b));
/** How far apart two figures are, 0.05 for 5%. One that is there on one side only is as far as it gets. */
const distance = (a, b) => (known(a) && known(b) ? Math.abs(b / a - 1) : known(a) || known(b) ? Infinity : 0);
const show = (value, unit) => (known(value) ? `${Number(value.toPrecision(6))} ${unit}` : 'none');
// ThrustCurve text goes into a GitHub summary: no markup, no line break, no endless name.
const plain = text => String(text).replace(/[^\w .,/+()-]/g, '?').slice(0, 60);
const label = row => plain(`${row.manufacturerAbbrev ?? row.manufacturer ?? '?'} ${row.designation ?? row.motorId}`);

// ---- The app's selected source file --------------------------------------------------------------------------------
// The rule of pickSampleFile in src/services/thrustcurve.ts, which this job cannot load (TypeScript with bundler
// imports). catalogue-limits.test.mjs compares the two over the whole shipped catalogue, also with changed rows.
const points = file => (Array.isArray(file?.samples) ? file.samples : []).map(([time, thrust]) => ({ time, thrust }));
const usablePair = pair => known(pair?.totalWeightG) && known(pair?.propWeightG) && pair.propWeightG <= pair.totalWeightG;
const headerPair = file => (usablePair(file.masses) ? file.masses : null);
const within = (ratio, limit) => Math.abs(ratio - 1) <= limit * (1 + 1e-9);
function impulse(list) {
  let sum = 0;
  for (let i = 1; i < list.length; i++) sum += (list[i].time - list[i - 1].time) * (list[i].thrust + list[i - 1].thrust) / 2;
  return sum;
}
/** Impulse of the repaired source curve before scaling, in Ns. */
export const curveImpulse = file => impulse(flownCurve(points(file)).samples);

/** The source file the app selects for a freshly picked motor, or null. */
export function flownFile(files, row) {
  const pair = usablePair(row) ? row : null;
  const rank = (file) => {
    const list = points(file), header = headerPair(file) ?? pair;
    return [
      isPreferredFlightCurve(row.motorId, file.simfileId) ? 1 : 0,
      list.every((point, i) => i === 0 || point.time > list[i - 1].time) ? 1 : 0,
      !known(row.burnTimeS) || within(list.at(-1).time / row.burnTimeS, 0.15) ? 1 : 0,
      !known(row.totImpulseNs) || within(curveImpulse(file) / row.totImpulseNs, 0.03) ? 1 : 0,
      file.source === 'cert' ? 1 : 0,
      list.length,
      file.format === 'RASP' ? 1 : 0,
      pair ? -Math.round((Math.abs(header.totalWeightG / pair.totalWeightG - 1) + Math.abs(header.propWeightG / pair.propWeightG - 1)) * 1e9) : 0,
    ];
  };
  const ranked = files.filter(file => !isQuarantinedCurveFile(file.simfileId) && points(file).length >= 2
    && points(file).every(point => Number.isFinite(point.time) && Number.isFinite(point.thrust))).map(file => ({ file, rank: rank(file) }));
  ranked.sort((a, b) => {
    const at = a.rank.findIndex((value, i) => value !== b.rank[i]);
    return at >= 0 ? b.rank[at] - a.rank[at] : a.file.simfileId < b.file.simfileId ? -1 : 1;
  });
  return ranked[0]?.file ?? null;
}

/** What a flight takes from a file: its curve, and its header weights or else those of the row. */
function flight(file, row) {
  if (!file) return null;
  const pair = headerPair(file) ?? (usablePair(row) ? row : {});
  return { impulse: curveImpulse(file), propellant: pair.propWeightG, weight: pair.totalWeightG };
}
const UNITS = { impulse: 'Ns', propellant: 'g', weight: 'g' };
const inWords = state => (state ? Object.entries(UNITS).map(([key, unit]) => show(state[key], unit)).join(' / ') : 'no curve');
const apart = (a, b) => (a && b ? Math.max(...Object.keys(UNITS).map(key => distance(a[key], b[key]))) : a || b ? Infinity : 0);

const sameShape = (a, b) => {
  const [x, y] = [a, b].map(file => flownCurve(points(file)).samples);
  return x.length === y.length && x.every((point, i) => point.time === y[i].time && point.thrust === y[i].thrust);
};

/** The changes of one motor in flight: freshly picked, and in a saved design that names a file which is gone. */
function flightChanges(oldFiles, oldRow, newFiles, newRow) {
  const was = flight(flownFile(oldFiles, oldRow), oldRow), picked = flownFile(newFiles, newRow), now = flight(picked, newRow), out = [];
  if (!was && now) return [{ text: `first thrust curve: ${inWords(now)}`, size: 0 }];
  if (apart(was, now) > 1e-9) out.push({ text: `the selected file has (impulse / propellant / weight) ${inWords(was)} -> ${inWords(now)}`, size: apart(was, now) });
  // The same impulse and weights in another shape: counted, never large.
  else if (was && !sameShape(flownFile(oldFiles, oldRow), picked)) {
    const peak = file => show(Math.max(...points(file).map(point => point.thrust)), 'N');
    out.push({ text: `another shape of the thrust curve, peak ${peak(flownFile(oldFiles, oldRow))} -> ${peak(picked)}`, size: 0 });
  }
  const left = new Set(newFiles.flatMap(file => file.digests ?? []));
  for (const file of oldFiles) {
    if (!(file.digests ?? []).length || file.digests.some(digest => left.has(digest))) continue;
    const named = flight(file, oldRow);
    if (apart(named, was) > 1e-9 && apart(named, now) > 1e-9) out.push({ text: `a saved design that names a removed curve flies ${inWords(named)} -> ${inWords(now)}`, size: apart(named, now) });
  }
  return out;
}

// ---- The decision ------------------------------------------------------------------------------------------------
/**
 * { review, reasons, groups }: reasons say why the owner is asked; groups name the motors with old and new values.
 * Missing earlier data asks for approval. Compare the listings if they are available.
 */
export function publicationReview({ motorsBytes, curvesBytes, previousMotorsBytes, previousCurvesBytes }) {
  const groups = { gone: [], large: [], small: [], renamed: [], shown: [], added: [] };
  if (!previousMotorsBytes) {
    return { review: true, reasons: ['There is no earlier version, or it could not be read, so nothing could be compared.'], groups };
  }
  const before = new Map(parse(previousMotorsBytes).motors.map(row => [row.motorId, row]));
  const after = new Map(parse(motorsBytes).motors.map(row => [row.motorId, row]));
  const oldCurves = previousCurvesBytes && parse(previousCurvesBytes).curves;
  const newCurves = oldCurves && parse(curvesBytes).curves;
  const large = [];
  for (const [id, row] of before) if (!after.has(id)) groups.gone.push(label(row));
  for (const [id, row] of after) {
    const old = before.get(id);
    if (!old) { groups.added.push(label(row)); continue; }
    const names = Object.entries(NAMES).filter(([key]) => (old[key] || null) !== (row[key] || null))
      .map(([key, name]) => `${name} "${plain(old[key] || 'none')}" -> "${plain(row[key] || 'none')}"`);
    if (names.length) groups.renamed.push(`${label(row)}: ${names.join('; ')}`);
    const parts = [], extra = [];
    let size = 0;
    for (const [key, [name, unit]] of Object.entries({ ...WEIGHED, ...COUNTED })) {
      if (equal(old[key], row[key]) || (!known(old[key]) && !known(row[key]))) continue;
      parts.push(`${name} ${show(old[key], unit)} -> ${show(row[key], unit)}`);
      // A listed figure that is new is a small change, one that is gone is a large one.
      if (WEIGHED[key] && known(old[key])) size = Math.max(size, distance(old[key], row[key]));
    }
    for (const [key, name] of Object.entries(DELAYS)) {
      if ((old[key] ?? null) !== (row[key] ?? null)) parts.push(`${name} ${plain(old[key] ?? 'none')} -> ${plain(row[key] ?? 'none')}`);
    }
    for (const change of oldCurves ? flightChanges(oldCurves[id] ?? [], old, newCurves[id] ?? [], row) : []) {
      parts.push(change.text);
      size = Math.max(size, change.size);
    }
    for (const [key, [name, unit]] of Object.entries(NOZZLE)) {
      if (!equal(old.nozzle?.[key], row.nozzle?.[key]) && (known(old.nozzle?.[key]) || known(row.nozzle?.[key]))) {
        extra.push(`${name} ${show(old.nozzle?.[key], unit)} -> ${show(row.nozzle?.[key], unit)}`);
      }
    }
    const line = `${label(row)}: ${[...parts, ...extra].join('; ')}`;
    if (size > LARGE_CHANGE + 1e-9) large.push({ line, size });
    else if (parts.length) groups.small.push(line);
    else if (extra.length) groups.shown.push(line);
  }
  groups.large = large.sort((a, b) => (a.size === b.size ? 0 : b.size - a.size)).map(entry => entry.line);
  const moved = groups.large.length + groups.small.length, reasons = [];
  if (!previousCurvesBytes) reasons.push('The earlier curves could not be read, so they could not be compared.');
  const motors = n => `${n} motor${n === 1 ? '' : 's'}`;
  if (groups.gone.length) reasons.push(`${motors(groups.gone.length)} would disappear from the catalogue.`);
  if (groups.large.length) reasons.push(`${motors(groups.large.length)} would change in impulse, propellant or weight by more than ${LARGE_CHANGE * 100}%, or lose the figure or the curve.`);
  if (moved > MANY_MOTORS) reasons.push(`${motors(moved)} would change in a figure that affects a flight; up to ${MANY_MOTORS} go out by themselves.`);
  if (groups.renamed.length > MANY_RENAMES) reasons.push(`${motors(groups.renamed.length)} would change in designation, common name, manufacturer abbreviation or propellant description. Up to ${MANY_RENAMES} go out by themselves.`);
  return { review: reasons.length > 0, reasons, groups };
}

const HEADINGS = { gone: 'Motors that disappear', large: 'Large changes, the largest first', small: 'Small changes',
  renamed: 'Changes to motor names or propellant descriptions',
  shown: 'Nozzles only (the app uses its own nozzle data)', added: 'New motors' };
/** The part of the step summary that the owner reads. */
export function reviewSummary({ review, reasons, groups }) {
  const lines = [`### ${review ? 'Your approval is needed' : 'This goes out by itself'}`, '',
    ...(review ? reasons : ['No motor disappears, and no change is above the limits.']).map(line => `- ${line}`), ''];
  for (const [key, heading] of Object.entries(HEADINGS)) {
    const list = groups[key];
    if (!list.length) continue;
    const limit = key === 'renamed' ? list.length : SHOWN;
    lines.push(`#### ${heading}: ${list.length}`, '', ...list.slice(0, limit).map(line => `- ${line}`),
      ...(list.length > limit ? [`- and ${list.length - limit} more`] : []), '');
  }
  return `${lines.join('\n')}\n`;
}
