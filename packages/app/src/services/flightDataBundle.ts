import { strToU8, zipSync } from 'fflate';
import type { FlightResult } from '@online-openrocket/engine';
import { APP_VERSION } from '../version.js';
import { exportOrk, type OrkTreeExportInput } from './orkFile.js';
import { reconcileRunStability, withoutUnavailableSafetyComments, type DeploymentReport, type SimRun } from './simReport.js';
import { recordedGroupDelays, runsToCsv, validRunAppVersion } from './simStore.js';
import { flightDataCsv } from './flightDataCsv.js';
import { barometricRunAtmosphere } from './barometricAltitude.js';
import { CSV_BOM, timedName } from './fileName.js';
import { validRunExportContext } from './runExportContext.js';
import { WEATHER_CREDIT, weatherUsesGeoNames, windProfileUsesGeoNames } from './weatherSnapshot.js';
import { flownLongitudeDeg } from './launchConditions.js';
import { invalidRecordedSafetyLimits } from './safetyLimits.js';
import type { SharedFlight } from './sharedFlight.js';
import { freezeRealFlightSimulation } from './realFlightComparison.js';
import { realFlightArchive, type RealFlight } from './realFlights.js';

export interface FlightMeasurements {
  altimeterType: string;
  apogeeM: number | null;
  maxVelocityMs: number | null;
  liftoffMassKg: number | null;
  notes: string;
}
export interface FlightDataBundleInput {
  design: OrkTreeExportInput;
  /** Export notes relevant to the unchecked design, whose stored summaries are omitted. */
  sharedDesignNotes?: readonly string[];
  run: SimRun;
  changedSince: string[] | null;
  /** The selected run's series is used only with coordinate consent. */
  sharedFlight?: SharedFlight;
  result?: FlightResult;
  includeCoordinates: boolean;
  measurements: FlightMeasurements;
  attachment?: { name: string; bytes: Uint8Array };
  realFlights?: readonly RealFlight[];
}

function attachmentPath(name: string): string {
  const base = name.split(/[\\/]/).at(-1)?.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '') || 'data-log';
  return `attachment/${base}`;
}

export function flightDataBundleFiles(hasSeries: boolean, attachmentName?: string, hasRealFlights = false) {
  return [
    { path: 'manifest.json', description: 'App versions, selected run, design comparison, units and file list' },
    { path: 'design.ork', description: 'Current design, motors and saved configurations, as the app writes them' },
    { path: 'run.json', description: 'Selected saved run: recorded inputs, results, model and provenance. When present, motorDisplayName holds the label recorded for that flight, including the sold variant when known. motorDesignation remains the raw designation and delayS the flown delay.'
      + ' In a Launch, motorId identifies the reported motor and mountPath identifies the installed launch mount. On a staged Launch these can belong to different mounts.'
      + ' In Batch, motorId and motorDiameterMm describe the first Batch candidate group and mountPath identifies the first Batch candidate mount.'
      + ' Use delayResolution.mounts for the recorded path, motor ID and count for each mount.' },
    { path: 'run.csv', description: 'Existing run-table export, one selected row; fixed flight-day columns and SI detail columns, with units in headers' },
    { path: 'launch-and-weather.json', description: 'Launch settings and applied weather receipt recorded with this run, or null if unavailable' },
    { path: 'measurements.json', description: 'Your measured values and notes; blank values are null' },
    ...(hasRealFlights ? [{ path: 'real-flights.json', description: 'Saved real flights for this simulation, with measurements and frozen comparisons in SI units' }] : []),
    ...(hasSeries ? [{ path: 'flight-data.csv', description: 'Available per-step simulation data; units in each column header; may be sampled' }] : []),
    ...(attachmentName !== undefined ? [{ path: attachmentPath(attachmentName), description: 'Your chosen data-log file, unchanged' }] : []),
  ];
}

export function flightDataBundleLongitudeComparison(input: Pick<FlightDataBundleInput, 'run' | 'design'>): 'same' | 'different' | 'unknown' {
  const context = input.run.exportContext;
  if (!validRunExportContext(context) || !input.design.launch) return 'unknown';
  // Longitude is intentionally outside the physics key (empirical collection,
  // open-items §4); compare the recorded site separately without exposing it.
  return flownLongitudeDeg(context.launch) === flownLongitudeDeg(input.design.launch) ? 'same' : 'different';
}

export function flightDataBundleWeatherCredit(input: Pick<FlightDataBundleInput, 'run' | 'design'>) {
  const context = validRunExportContext(input.run.exportContext) ? input.run.exportContext : null;
  const profiles = [input.run.windProfileSource, context?.launch.windProfileSource, context?.weather?.before.windProfileSource,
    context?.weather?.applied.windProfileSource, input.design.launch?.windProfileSource]
    .filter(p => p?.kind === 'open-meteo');
  return {
    openMeteo: !!context?.weather || profiles.length > 0,
    geoNames: (!!context?.weather && weatherUsesGeoNames(context.weather)) || profiles.some(windProfileUsesGeoNames),
  };
}

// Coordinates can also live in weather receipts, profile place labels and keys.
// Remove structured location data throughout; user-authored text/files stay intact.
function withoutCoordinates(value: unknown, flownAltitudeM: number | undefined, inWeather = false): unknown {
  if (Array.isArray(value)) return value.map(item => withoutCoordinates(item, flownAltitudeM, inWeather));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).flatMap(([key, v]) => {
    // A blank profile place keeps ordinary .ork provenance valid while
    // withholding the label (empirical flight-data collection, open-items §4).
    if (key === 'place' && typeof v === 'string') return [[key, '']];
    if (/latitude|longitude/i.test(key) || ['φ', 'λ', 'place', 'grid', 'demElevationM'].includes(key)) return [];
    // The altitude that a reading describes can be the terrain height of the place that was looked up.
    if (inWeather && ['launchAltitudeM', 'forAltitudeM'].includes(key) && v !== flownAltitudeM) return [];
    if (key === 'conditionsKey' && typeof v === 'string') {
      return [[key, v.split('|').filter(p => !/^(latitude|longitude)/i.test(p)).join('|')]];
    }
    return [[key, withoutCoordinates(v, flownAltitudeM, inWeather || key === 'weather')]];
  }));
}

/** Generated XML IDs need only be unique within this copy, including alongside saved configuration IDs. */
function sharedDesign(design: OrkTreeExportInput): OrkTreeExportInput {
  const reserved = new Set(design.configs?.map(c => c.id));
  let next = 0;
  const newId = () => {
    let id: string;
    do { id = '00000000-0000-4000-8000-' + String(++next).padStart(12, '0'); } while (reserved.has(id));
    return id;
  };
  return { ...design, newId, flightData: undefined, flightDataDefault: undefined, omitOpaqueData: true };
}

export function flightDataBundleContents(input: FlightDataBundleInput): { files: Record<string, Uint8Array>; filename: string; notices: string[] } {
  const { includeCoordinates, attachment, changedSince } = input;
  const copy = includeCoordinates ? undefined : input.sharedFlight;
  if (!includeCoordinates && (!copy?.result || copy.run.sharedAtLatitudeDeg !== 45 || copy.run.id !== input.run.id)) {
    throw new Error('This bundle needs a new flight at 45 degrees latitude.');
  }
  const selected = copy ? { ...copy.run, designFingerprint: input.run.designFingerprint } : input.run;
  const result = copy ? copy.result : input.result;
  const records = input.realFlights?.filter(flight => flight.runId === selected.id) ?? [];
  const simulated = copy && records.length ? freezeRealFlightSimulation(selected, '', copy.result, copy.singleStage) : null;
  const realFlights = simulated ? records.map(record => ({ ...record, simulated })) : records;
  const context = validRunExportContext(selected.exportContext) ? selected.exportContext : null;
  const credit = flightDataBundleWeatherCredit(input);
  const { source, licence, places } = WEATHER_CREDIT;
  const clean = <T,>(v: T): T => includeCoordinates ? v : withoutCoordinates(v, context?.launch.launchAltitudeM) as T;
  const design = copy ? sharedDesign(clean(input.design)) : input.design;
  const designExportNotes = [...((copy ? input.sharedDesignNotes : design.notes) ?? [])];
  let xml = exportOrk({ ...design, allowEmptyRecovery: true, notes: designExportNotes, onOmittedMotor: () => {
    designExportNotes.push('A motor could not be included in the design file. Review its motor assignments before using the file for another simulation.');
  } });
  if (!includeCoordinates) xml = xml.replace(/<launch(?:latitude|longitude)\b[^>]*>[^<]*<\/launch(?:latitude|longitude)>\s*/g, '');
  const files: Record<string, Uint8Array> = {};
  const json = (path: string, value: unknown) => { files[path] = strToU8(JSON.stringify(value, (_key, v: unknown) => v === Infinity ? 'Infinity' : v, 2) + '\n'); };
  files['design.ork'] = strToU8(xml);
  const appVersion = validRunAppVersion(selected.appVersion) ? selected.appVersion : undefined;
  const run = { ...selected, staticMarginState: null, appVersion,
    exportContext: context ?? undefined, groupDelays: recordedGroupDelays(selected) };
  reconcileRunStability(run);
  const jsonRun = { ...withoutUnavailableSafetyComments(run) };
  delete jsonRun.windAngleReserve;
  delete jsonRun.commentChecks;
  delete jsonRun.commentTypes;
  delete jsonRun.commentAcks;
  delete jsonRun.simWarningAcks;
  delete jsonRun.warningAckDesignId;
  const invalid = invalidRecordedSafetyLimits(run.safetyLimits);
  if (invalid.size) {
    const opening = invalid.has('maxDeploymentVelocity');
    const landing = invalid.has('maxLandingRate');
    const drogue = invalid.has('maxDrogueDescentRate');
    const scrubDeployment = (d: DeploymentReport): DeploymentReport => ({
      ...d,
      openingOk: opening ? null : d.openingOk,
      descentOk: (d.isLanding ? landing : drogue) ? null : d.descentOk,
    });
    if (invalid.has('minRodExitVelocity')) jsonRun.safeLiftoffSpeed = null;
    if (invalid.has('minThrustToWeight')) jsonRun.safeThrustToWeight = null;
    if (invalid.has('minStaticMargin')) jsonRun.staticMarginOk = null;
    if (opening) jsonRun.safeDeployment = null;
    if (landing) jsonRun.safeLandingRate = null;
    jsonRun.deployments = run.deployments?.map(scrubDeployment);
    jsonRun.branches = run.branches?.map(b => ({
      ...b,
      safeLandingRate: landing ? null : b.safeLandingRate,
      deployments: b.deployments?.map(scrubDeployment) ?? b.deployments,
    }));
  }
  const exported = clean(invalid.size ? { ...jsonRun, unavailableSafetyChecks: [...invalid] } : jsonRun);
  json('run.json', copy ? { ...exported, sharedAtLatitudeDeg: copy.run.sharedAtLatitudeDeg } : exported);
  // The CSV formatter validates probe receipts. The replay used fixed settings, even for a delay
  // originally picked by Auto. Keep the original modes in JSON without inventing new probe evidence.
  if (copy && run.delayResolution) run.delayResolution = { ...run.delayResolution, mounts: run.delayResolution.mounts.map(m =>
    m.mode === 'auto' ? { ...m, mode: 'manual', status: 'fixed', exception: undefined } : m) };
  files['run.csv'] = strToU8(CSV_BOM + runsToCsv([run], undefined, undefined, null, {
    includeWeatherPlace: includeCoordinates, changedSince: () => changedSince,
  }));
  json('launch-and-weather.json', clean(context));
  for (const key of ['apogeeM', 'maxVelocityMs', 'liftoffMassKg'] as const) {
    const n = input.measurements[key];
    if (n !== null && (!Number.isFinite(n) || n < 0)) throw new Error('Measured values must be zero or greater, or left blank.');
  }
  json('measurements.json', input.measurements);
  if (realFlights.length) files['real-flights.json'] = strToU8(JSON.stringify(realFlightArchive(realFlights)) + '\n');
  if (result) files['flight-data.csv'] = strToU8(CSV_BOM + flightDataCsv(clean(result), undefined, undefined,
    barometricRunAtmosphere(run)));
  if (attachment) files[attachmentPath(attachment.name)] = attachment.bytes;
  json('manifest.json', {
    format: 'mmrocket-flight-data-bundle', schemaVersion: 1,
    exportedAt: new Date().toISOString(), appVersionAtExport: APP_VERSION,
    appVersionAtRun: appVersion ?? (validRunAppVersion(context?.appVersion) ? context.appVersion : null),
    selectedRunId: input.run.id, runTimeUnixMs: input.run.when,
    design: 'current design at export', changedSince,
    changedSinceScope: 'simulation-relevant inputs; excludes site longitude and design presentation',
    ...(includeCoordinates ? { siteLongitudeComparison: flightDataBundleLongitudeComparison(input) } : {}),
    designExportNotes: [...new Set(designExportNotes)],
    runSource: input.run.importedSummary ? 'imported summary' : 'saved simulation',
    series: result ? 'available in memory; may be sampled' : 'not available',
    launchAndWeather: context ? 'recorded with selected run' : 'not recorded',
    runStability: {
      staticMarginState: 'Guide-exit stability verdict. Values are ok, short-ok (short-rocket caution), under, over, or null (unavailable).',
      staticMarginOk: 'Legacy check. True for ok or short-ok and false for under or over. With no verdict it is null for imported summaries and may retain a recorded flag from older simulations.',
    },
    ...(invalid.size ? { unavailableSafetyChecks: 'The run.json list names the invalid recorded limit keys. Affected verdicts are null.' } : {}),
    coordinatesIncluded: includeCoordinates,
    ...(copy ? { sharedAtLatitudeDeg: copy.run.sharedAtLatitudeDeg } : {}),
    units: 'JSON retains the existing schemas and mixed units documented in jsonUnits; no values are converted. CSV headers govern each column, including coordinate degrees and dimensionless columns. run.csv retains the existing fixed ft/mph/G/g flight-day columns and SI detail columns.',
    jsonUnits: {
      scope: 'Numeric physical quantities in run.json, launch-and-weather.json and measurements.json; field entries override suffix conventions. Nested fields use the same conventions.',
      defaults: 'Lengths and altitudes m; masses kg; durations s; speeds m/s; accelerations m/s^2; forces N; angles rad; pressures Pa. Counts, ratios, coefficients and Mach numbers are dimensionless. IDs, schema/revision numbers and provenance keys are not physical quantities.',
      suffixes: { M: 'm', Mm: 'mm', Kg: 'kg', S: 's', Ms: 'm/s (except execMs and elapsedMs)', Deg: 'degrees',
        RadS: 'rad/s', Pct: '%', Cal: 'calibers (body diameters)' },
      fields: { motorDiameterMm: 'mm', execMs: 'ms', elapsedMs: 'ms', when: 'Unix epoch ms', runTimeUnixMs: 'Unix epoch ms',
        validUnix: 'Unix epoch s', exportedAt: 'ISO 8601 UTC timestamp', retrievedAt: 'ISO 8601 timestamp',
        temperatureC: 'degrees Celsius', pressureHPa: 'hPa',
        'exportContext.launch.launchRodLengthM': 'm', 'exportContext.launch.windAverage': 'm/s', 'exportContext.launch.windStdDev': 'm/s',
        appVersion: 'version string', 'groupDelays[].group': 'one-based group index',
        'groupDelays[].mounts[].delayS': 's from burnout, "plugged" for no charge, or null if the motor did not ignite in flight',
        launchStaticMarginCal: 'calibers (body diameters)', launchStaticMarginPct: '%',
        stabilityFloorCal: 'calibers (body diameters)',
        'flownCurves[].impulseNs': 'N·s per motor', 'flownCurves[].catalogueImpulseNs': 'N·s per motor',
        'flownCurves[].catalogueRatio': 'dimensionless, flown impulse divided by catalogue total',
        'flownCurves[].curveScale.fileNs': 'N·s per motor before scaling',
        'flownCurves[].curveScale.listedNs': 'N·s per motor, the listed impulse used for scaling',
        'flownCurves[].curveScale.factor': 'dimensionless, listed impulse divided by source file impulse',
        'nozzleImpulses.pressureThrustNs': 'N·s', 'nozzleImpulses.baseReliefNs': 'N·s',
        'nozzleImpulses.curveImpulseNs': 'N·s',
        'nozzleImpulses.pressureThrustPercent': '% of ignited nozzle-equipped motors’ curve impulse',
        maxMach: 'dimensionless', thrustToWeightAtRod: 'dimensionless', cd: 'dimensionless', cdNominal: 'dimensionless',
        'windLevels[].altitude': 'm above launch', 'windLevels[].speed': 'm/s',
        'windLevels[].standardDeviation': 'm/s', 'windLevels[].direction': 'rad relative to surface wind',
        'windLevels[].calmSpeedRatio': 'dimensionless', 'windLevels[].calmPadSpeed': 'm/s',
        'railProfile.segments[]': '[initial speed m/s, final speed m/s, initial travel m, final travel m]',
        'loads.maxQ.value': 'Pa', 'loads.maxQAlpha.value': 'Pa·rad',
        'loads.*.time': 's', 'loads.*.altitude': 'm', 'loads.*.mach': 'dimensionless', 'loads.*.aoa': 'rad' },
    },
    measurements: 'User measurements, separate from simulation predictions; null means unknown',
    privacy: 'User text and attachment contents are unchanged and may contain location or other personal details.',
    weatherCredit: credit.openMeteo ? { source, licence, ...(includeCoordinates && credit.geoNames ? { places } : {}) } : null,
    attachment: attachment ? { path: attachmentPath(attachment.name), originalName: attachment.name, bytes: attachment.bytes.byteLength } : null,
    files: flightDataBundleFiles(!!result, attachment?.name, realFlights.length > 0),
  });
  return { files, filename: timedName(input.design.name, 'flight-data-bundle', 'zip'), notices: [...new Set(designExportNotes)] };
}

export function buildFlightDataBundle(input: FlightDataBundleInput): { bytes: Uint8Array; filename: string } {
  const { files, filename } = flightDataBundleContents(input);
  return { bytes: zipSync(files), filename };
}
