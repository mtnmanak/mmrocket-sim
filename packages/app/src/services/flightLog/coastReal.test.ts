import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { referenceDir, referenceRoots } from '../../../../../scripts/reference-docs.mjs';
import { BLUE_RAVEN_CLOCK_NOTE, blueRavenBoostMismatch, compareBlueRavenBoost, pairBlueRaven, readBlueRavenHigh,
  readBlueRavenLow, readBlueRavenSummary, type BlueRavenLow } from './blueRaven.js';
import { reduceRealFlightLog } from '../realFlightLog.js';
import { interp, median } from './coastMath.js';
import { reduceCoast, type CoastTemperatureLevel } from './coastReduction.js';

interface StudyBin {
  lo: number; hi: number; cdaM2: number; sdNoWeight: number; usable: boolean; heightM: number; T: number;
}
interface Phase {
  massKg: number;
  bins: StudyBin[];
}
interface StudyFlight { airframe: string; phases: Phase[] }
interface WeatherRow { T: number | null; p: number | null; rh?: number }
interface Weather {
  inputs?: { groundTempF?: number };
  windTable?: { rows?: WeatherRow[] };
  wxCache?: { winds?: { table?: { rows?: WeatherRow[] } }; atmos?: { p: (number | null)[]; T: (number | null)[]; Tv: (number | null)[] } };
}
interface PrivateCorpus {
  sites: [number, [number, number]][];
  supplementalSites: [number, [number, number]][];
  excluded: number[];
  expectedRefusals: [number, string][];
  pairingRefusals?: [number, string][];
  clockNoteFlights: number[];
  /** The fastest study step of a flight that the settled coast no longer reaches: exactly these may be absent. */
  missingEdgeSteps?: [number, number][];
  padTemperatureF: Record<string, number>;
  weatherArchive: string;
  weatherDates: string[];
  studyPath: string;
  rawArchives: string[];
}
const searchRoots = referenceRoots();
const corpusPath = searchRoots.map(root => join(root, 'research', 'flight-log-2026-12-29', 'corpus.json'))
  .find(path => existsSync(path));
const corpus = corpusPath ? JSON.parse(readFileSync(corpusPath, 'utf8')) as PrivateCorpus : undefined;
const sites = new Map(corpus?.sites);
const excluded = new Set(corpus?.excluded);
const expectedRefusals = new Map(corpus?.expectedRefusals);
const pairingRefusals = new Map(corpus?.pairingRefusals);
const missingEdgeSteps = new Map(corpus?.missingEdgeSteps);
// Flight archives are siblings of the profile’s reference docs folder.
const referenceArchive = (name: string) => referenceDir(name) ?? referenceDir(join('..', name));
const hunt = corpus && referenceArchive(corpus.weatherArchive);
const studyPath = corpus && searchRoots.map(root => join(root, corpus.studyPath)).find(path => existsSync(path));
const rawRoots = (corpus?.rawArchives ?? []).map(referenceArchive).filter((p): p is string => !!p);
// Additional public-beta flights already extracted for the named studies.
// The test never extracts an archive or populates a cache.
const extraRaw = process.env['MMRSIM_BLUE_RAVEN_EXTRA_RAW'];
const extraAvailable = !!extraRaw && existsSync(extraRaw);
if (extraAvailable) {
  rawRoots.push(extraRaw);
  for (const [id, site] of corpus?.supplementalSites ?? []) sites.set(id, site);
}

function recordings(id: number) {
  if (excluded.has(id)) throw new Error('Flight excluded from inspection.');
  const dir = rawRoots.map(root => join(root, String(id))).find(path => existsSync(path));
  if (!dir) return null;
  let high: string | undefined;
  let low: string | undefined;
  let summary: string | undefined;
  for (const name of readdirSync(dir)) {
    if (!name.toLowerCase().endsWith('.csv')) continue;
    const csv = readFileSync(join(dir, name), 'utf8');
    const header = csv.slice(0, 150);
    if (header.includes('Accel_X')) high = csv;
    if (header.includes('Baro_Press_(atm)')) low = csv;
    if (/^\uFEFF?rocket name/i.test(header)) summary = csv;
  }
  return high !== undefined && low !== undefined
    ? { high: readBlueRavenHigh(high), low: readBlueRavenLow(low), summary: summary && readBlueRavenSummary(summary).summary } : null;
}

function ambient(id: number, low: BlueRavenLow) {
  if (excluded.has(id) || !hunt) throw new Error(`Weather for ${id} unavailable.`);
  const path = corpus?.weatherDates.map(date => join(hunt, date, `${id}.json`)).find(p => existsSync(p));
  if (!path) throw new Error(`Weather for ${id} unavailable.`);
  const wx = (JSON.parse(readFileSync(path, 'utf8')) as { result: Weather }).result;
  const pressure = median(low.pressurePa.filter((_, i) => low.timeS[i]! >= -1.95 && low.timeS[i]! < -.6));
  const rows = wx.wxCache?.winds?.table?.rows ?? wx.windTable?.rows;
  const sounding = wx.wxCache?.atmos;
  const table = rows?.flatMap(row => row.p != null && row.T != null
    ? [{ pressurePa: row.p * 100, temperatureK: row.T + 273.15, relativeHumidity: (row.rh ?? 0) / 100 }] : []);
  const profile: CoastTemperatureLevel[] | undefined = table?.length ? table : sounding?.p.flatMap((p, i) => {
    const t = sounding.T[i];
    const tv = sounding.Tv[i];
    if (p == null || t == null || tv == null) return [];
    const saturation = 611.2 * Math.exp(17.67 * (t - 273.15) / (t - 29.65));
    const relativeHumidity = Math.min(1, Math.max(0, Math.min(.1, (1 - t / tv) / .378) * p * 100 / saturation));
    return [{ pressurePa: p * 100, temperatureK: t, relativeHumidity }];
  });
  if (profile?.length) {
    profile.sort((a, b) => b.pressurePa - a.pressurePa);
    return { temperatureProfile: profile,
      padAirTemperatureK: interp(profile.map(row => -Math.log(row.pressurePa)), profile.map(row => row.temperatureK), -Math.log(pressure)) };
  }
  const fahrenheit = corpus?.padTemperatureF[id] ?? wx.inputs?.groundTempF;
  return { padAirTemperatureK: fahrenheit === undefined ? NaN : 273.15 + (fahrenheit - 32) * 5 / 9 };
}

it.skipIf(!corpus || !hunt || !studyPath || rawRoots.length === 0)(
  'matches the independent per-bin study bands and 2% flight means for the local single-stage corpus', () => {
    const studies = JSON.parse(readFileSync(studyPath!, 'utf8')) as Record<string, StudyFlight>;
    const lines = ['# Blue Raven study comparison', '',
      'Cd × A and signed differences are in m². The signed band multiple divides the difference by the study value times its fractional `sdNoWeight`.',
      'Usable flights must cover every usable study bin from Mach 0.20 to below 0.95 and agree within one study band and 2% over equally weighted bins. Values on refused flights are pressure-fit diagnostics.',
      'The port uses the study weather table or sounding where available, anchored at the measured pad pressure. A second reduction uses pad temperature and a 6.5 K/km lapse.',
      '', '| Flight | Mach bin | Study | Port | Difference | Study bands |',
      '| --- | --- | ---: | ---: | ---: | ---: |'];
    const fails: string[] = [];
    const groups = new Set<string>();
    const comparedGroups = new Set<string>();
    let flights = 0;
    let comparedFlights = 0;
    let overlaps = 0;
    let maxMs = 0;
    const pairs = new Map<number, NonNullable<ReturnType<typeof recordings>>>();
    const summaries = ['| Flight | Fit-only bins | Mean difference | Max absolute bin difference | Max study bands | Max lapse-only standard errors | Status |',
      '| --- | ---: | ---: | ---: | ---: | ---: | --- |'];
    const weatherShifts: number[] = [];
    let coverageBins = 0;
    let maxSigma = 0;
    let maxSigmaBin = '';
    let fitOnlyOver3 = 0;
    let usableFlights = 0;
    const apogees = ['Flight | Summary (m AGL) | With summary − summary (m) | Log only − summary (m)'];
    for (const [id, [latitude, altitude]] of sites) {
      const study = studies[`abs-${id}`];
      const phase = study?.phases[0];
      if (!phase || study.phases.length !== 1) {
        fails.push(`${id} — no single-stage study phase.`);
        continue;
      }
      const start = performance.now();
      const files = recordings(id);
      if (!files) {
        fails.push(`${id} — CSV pair unavailable.`);
        continue;
      }
      pairs.set(id, files);
      const log = pairBlueRaven(files.high, files.low, files.summary || undefined);
      const summaryM = files.summary && files.summary.maxAltitudeM;
      if (typeof summaryM === 'number') {
        const withSummary = log.ok ? reduceRealFlightLog(log.flight,
          { gravityMs2: NaN, padAirTemperatureK: NaN, coastingMassKg: NaN }) : null;
        const difference = (value: number | null | undefined) => value == null ? '—' : (value - summaryM).toFixed(2);
        apogees.push(`${id} | ${summaryM.toFixed(2)} | ${difference(withSummary?.apogeeM)} | ${difference(log.ok ? log.flight.boardApogeeM : null)}`);
        if (log.ok && (withSummary?.apogeeSource !== 'summary' || withSummary.apogeeM !== summaryM))
          fails.push(`${id} — the matching summary did not supply the reading.`);
      }
      flights++;
      groups.add(study.airframe);
      const weather = ambient(id, files.low);
      const conditions = {
        gravityMs2: 9.780327 * (1 + .0053024 * Math.sin(latitude * Math.PI / 180) ** 2) - 3.086e-6 * altitude,
        padAirTemperatureK: weather.padAirTemperatureK, coastingMassKg: phase.massKg,
      };
      const measured = log.ok ? reduceCoast(log.flight, { ...conditions, temperatureProfile: weather.temperatureProfile }) : null;
      maxMs = Math.max(maxMs, performance.now() - start);
      const unprofiled = log.ok && weather.temperatureProfile ? reduceCoast(log.flight, conditions) : measured;
      const comparable = phase.bins.filter(b => b.usable && b.lo >= .20 && b.hi <= .95);
      const why: string[] = [];
      const pairingReason = pairingRefusals.get(id);
      if (!log.ok && log.reason !== pairingReason) why.push(`true pair refused: ${log.reason}`);
      if (log.ok && pairingReason) why.push(`expected pairing refusal: ${pairingReason}`);
      if (log.ok && corpus?.clockNoteFlights.includes(id) && !log.flight.notes.includes(BLUE_RAVEN_CLOCK_NOTE))
        why.push('legacy clock note missing');
      const oldRefusal = expectedRefusals.get(id);
      // The local manifest can still carry the refusal from the former pad-noise rule.
      // A recovered recording must meet the same full study gates as other usable flights.
      const recoveredPad = measured?.usable && oldRefusal === 'There is too little quiet pad data before launch.';
      const expected = pairingReason ?? (recoveredPad ? undefined : oldRefusal);
      if (expected && !pairingReason && (!measured || measured.usable || !measured.reasons.includes(expected)))
        why.push(`expected refusal: ${expected}`);
      if (!expected && measured && !measured.usable) why.push(...measured.reasons);
      if (measured?.usable) usableFlights++;
      let compared = 0;
      let outside = 0;
      let studySum = 0;
      let portSum = 0;
      let maxBand = 0;
      let maxFraction = 0;
      let maxCoverage = 0;
      for (const b of comparable) {
        const bin = measured?.bins.find(candidate => candidate.machLow === b.lo);
        const withoutProfile = unprofiled?.bins.find(candidate => candidate.machLow === b.lo);
        const reference = b.cdaM2;
        const port = bin === undefined ? undefined : bin.cdaPerMassM2Kg * phase.massKg;
        const edge = `${b.lo.toFixed(2)}–${b.hi.toFixed(2)}`;
        if (withoutProfile) {
          coverageBins++;
          const errors = Math.abs(withoutProfile.cdaPerMassM2Kg - reference / phase.massKg) / withoutProfile.uncertaintyM2Kg;
          if (!(errors <= 2)) why.push(`Mach ${edge} outside two reduced standard errors (${errors.toFixed(2)})`);
          maxCoverage = Math.max(maxCoverage, errors);
          if (errors > maxSigma) { maxSigma = errors; maxSigmaBin = `${id}, Mach ${edge}`; }
          if (bin && weather.temperatureProfile && b.heightM >= 1000) {
            const shift = Math.abs(withoutProfile.cdaPerMassM2Kg / bin.cdaPerMassM2Kg - 1);
            weatherShifts.push(shift * b.T / (b.heightM / 1000));
          }
        } else if (!expected && missingEdgeSteps.get(id) !== b.lo) why.push(`Mach ${edge} missing from the lapse-only result`);
        if (port === undefined) {
          lines.push(`| ${id} | ${edge} | ${reference.toPrecision(6)} | — | — | — |`);
          continue;
        }
        const difference = port - reference;
        const band = difference / (reference * b.sdNoWeight);
        if (!(Math.abs(band) <= 1)) outside++;
        maxBand = Math.max(maxBand, Math.abs(band));
        maxFraction = Math.max(maxFraction, Math.abs(difference / reference));
        studySum += reference;
        portSum += port;
        compared++;
        overlaps++;
        lines.push(`| ${id} | ${edge} | ${reference.toPrecision(6)} | ${port.toPrecision(6)} | ${difference.toPrecision(4)} | ${band.toFixed(3)} |`);
      }
      if (compared) {
        comparedFlights++;
        comparedGroups.add(study.airframe);
      }
      const mean = portSum / studySum - 1;
      if (!expected) {
        const absent = missingEdgeSteps.has(id) ? 1 : 0;
        if (absent && missingEdgeSteps.get(id) !== comparable.at(-1)?.lo) why.push('the listed absent step is not the fastest one');
        if (!compared || compared !== comparable.length - absent) why.push(`${comparable.length - compared} study bins missing or no shared bins`);
        if (outside) why.push(`${outside} bins outside the study band`);
        if (!(Math.abs(mean) <= .02)) why.push(`flight mean ${(100 * mean).toFixed(2)}% from the study`);
      }
      if (maxFraction >= .03) fitOnlyOver3++;
      const percent = (v: number) => `${(100 * v).toFixed(3)}%`;
      summaries.push(`| ${id} | ${compared} | ${compared ? percent(mean) : '—'} | ${compared ? percent(maxFraction) : '—'} | ${compared ? maxBand.toFixed(3) : '—'} | ${maxCoverage ? maxCoverage.toFixed(3) : '—'} | ${measured?.usable ? 'Usable' : measured?.reasons.join(' ') ?? 'Pairing failure'} |`);
      if (why.length) fails.push(`${id} — ${why.join(' / ')}`);
    }
    const wrong: string[] = [];
    const sameClockWrong: string[] = [];
    let nearest = Infinity;
    let nearestPair = '';
    let eligible = Infinity;
    let eligiblePair = '';
    for (const [h, { high }] of pairs) for (const [l, { low }] of pairs) {
      if (h === l) continue;
      const match = compareBlueRavenBoost(high, low);
      if (match && blueRavenBoostMismatch(match) < nearest) {
        nearest = blueRavenBoostMismatch(match);
        nearestPair = `${h}/${l} ${JSON.stringify(match)}`;
      }
      if (match && Math.abs(Math.floor(high.startClock.ms / 86400000) - Math.floor(low.startClock.ms / 86400000)) <= 1
        && blueRavenBoostMismatch(match) < eligible) {
        eligible = blueRavenBoostMismatch(match);
        eligiblePair = `${h}/${l} ${JSON.stringify(match)}`;
      }
      if (pairBlueRaven(high, low).ok) wrong.push(`${h}/${l}`);
      if (pairBlueRaven(high, { ...low, startClock: high.startClock }).ok) sameClockWrong.push(`${h}/${l}`);
    }
    lines.push('', '## Flight results', '', ...summaries, '',
      `${usableFlights} flights usable. ${comparedFlights} returned pressure-fit bins, including diagnostics from refused flights. ${fitOnlyOver3} of those exceed or tie 3% in at least one bin.`,
      `${coverageBins} lapse-only bins compared. Maximum ${maxSigma.toFixed(3)} standard errors (${maxSigmaBin}).`,
      `For ${weatherShifts.length} matched bins at or above 1 km AGL, the largest effective lapse difference was ${Math.max(0, ...weatherShifts).toFixed(2)} K/km.`,
      '', '## Pairing', '',
      `${pairs.size * (pairs.size - 1)} directed cross-flight pairs checked, ${wrong.length} accepted. A boost score at or below 1 passes the strong match.`,
      `Nearest by boost alone, before the date gate, HR/LR ${nearestPair} (score ${nearest.toFixed(3)}).`,
      `Nearest among dates within a day, HR/LR ${eligiblePair} (score ${eligible.toFixed(3)}).`);
    lines.push('', `Attempted ${flights} flights across ${groups.size} airframes. Compared ${overlaps} bins from ${comparedFlights} flights across ${comparedGroups.size} airframes. The slowest flight took ${maxMs.toFixed(1)} ms including local reads, CSV parsing, weather lookup and reduction.`,
      '', '## Failures', '', ...(fails.length ? fails.map(line => '- ' + line) : ['None.']), '');
    if (process.env['MMRSIM_WRITE_FLIGHT_LOG_REPORT'] === '1') {
      const lane = [resolve('.lane'), resolve('../../.lane')].find(path => existsSync(join(path, 'brief.md')));
      if (lane) writeFileSync(join(lane, 'REAL.md'), lines.join('\n'), 'utf8');
    }
    expect(flights).toBeGreaterThanOrEqual(12);
    expect(groups.size).toBeGreaterThanOrEqual(5);
    expect(maxMs).toBeLessThan(2000);
    expect.soft(comparedFlights).toBeGreaterThanOrEqual(12);
    expect.soft(comparedGroups.size).toBeGreaterThanOrEqual(5);
    expect(wrong).toEqual([]);
    expect(sameClockWrong).toEqual([]);
    console.log(`${apogees.join('\n')}\n${pairs.size} rate pairs, ${wrong.length}/${pairs.size * (pairs.size - 1)} wrong pairs accepted, ${usableFlights} usable reductions.`);
    expect(fails).toEqual([]);
  }, 60000,
);
