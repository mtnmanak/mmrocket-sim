import { strFromU8 } from 'fflate';
import { expect, vi } from 'vitest';
import { defaultTree, motorMounts } from '../tree/treeModel.js';
import { buildDesign, KERNEL_HANDLES } from './buildDesign.js';
import { deriveLaunchInputs, designBuildInputOf, hardwareDeltaKgOf, provenanceKeyOf, type AeroState, type DesignState } from './designDerivation.js';
import { exportConfigs, exportMotorsMap } from './exportAssembly.js';
import { CSV_BOM } from './fileName.js';
import { flightDataCsv } from './flightDataCsv.js';
import { barometricRunAtmosphere } from './barometricAltitude.js';
import { runsToCsv } from './simStore.js';
import { flightDataBundleContents, type FlightDataBundleInput } from './flightDataBundle.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { loadCatalogueMotor } from './motorMatch.js';
import { exportOrk, importOrk } from './orkFile.js';
import { freezeRealFlightSimulation } from './realFlightComparison.js';
import { recordedFlight, recordedLog } from './realFlights.testSupport.js';
import { readRealFlightArchive } from './realFlights.js';
import { prepareSharedFlight } from './sharedFlight.js';
import { APP_DEFAULT_AERO, flyBuiltDesign } from './simulateDesign.js';
import { openHeadlessDesign, planHeadlessImport } from './simulateFile.js';
import type { WeatherSnapshot } from './weatherSnapshot.js';

const extension = '<extension extensionid="org.example.Site"><entry key="latitude" type="double">61.2346</entry></extension>';

export async function design(kind: string, example?: Uint8Array): Promise<DesignState> {
  if (example) {
    const file = kind + '.ork';
    const imported = await openHeadlessDesign(example, file);
    return (await planHeadlessImport(imported)).snapshot;
  }
  const starter = defaultTree();
  const tree = kind === 'imported data' ? importOrk(exportOrk({ tree: starter, name: starter.name!, launch: DEFAULT_CONDITIONS })
    .replace(/<motorconfiguration\b[\s\S]*?<\/motorconfiguration>/, '')
    .replace('</conditions>', '</conditions>' + extension)).tree : starter;
  const motor = (await loadCatalogueMotor('Estes', 'C6', 5))!;
  const mount = motorMounts(tree)[0]!.id!;
  return { tree, mountMotors: { [mount]: { ...motor, meta: { ...motor.meta, autoDelay: kind === 'Auto' } } },
    savedConfigs: [], activeConfigId: null, measured: { massKg: null, cgM: null },
    launch: { ...DEFAULT_CONDITIONS, launchAltitudeM: 137, windAverage: kind === 'gusts' ? 4 : 0,
      windStdDev: kind === 'gusts' ? 0.6 : 0 } };
}

export function build(state: DesignState, aero: AeroState = APP_DEFAULT_AERO) {
  const { tree, launch, activeConfigId, savedConfigs } = state;
  const derived = deriveLaunchInputs(state, aero);
  const { assigned, physicsKey, primaryMountId } = derived;
  if (!primaryMountId) throw new Error('No primary motor');
  const measuredDryMassKg = state.measured.massKg;
  const built = buildDesign(designBuildInputOf({ tree, ...derived, measuredDryMassKg, effectiveKbf: aero.effectiveKbf }), KERNEL_HANDLES);
  if ('error' in built) throw new Error(built.error);
  const provenance = provenanceKeyOf({ tree, assigned, physicsKey, launch, aero, hardwareDeltaKg: hardwareDeltaKgOf(built) });
  return { tree, launch, activeConfigId, savedConfigs, built, measuredDryMassKg, aero, provenance,
    derived: { ...derived, primaryMountId }, onSupersonicUpgrade: () => {} };
}

export const controls = () => ({
  restore: { kbf: true, supersonic: false, hybrid: false }, flightHoldsHandle: { current: false },
  nozzlePending: false, nozzleCautionFor: () => undefined, afterPaint: async () => {}, hold: () => () => {}, stillMatches: () => true,
});

function sameMembers(a: Record<string, Uint8Array>, b: Record<string, Uint8Array>) {
  expect(Object.keys(a)).toEqual(Object.keys(b));
  for (const [name, bytes] of Object.entries(a)) {
    const other = b[name]!;
    const diff = bytes.findIndex((v, i) => v !== other[i]);
    expect(diff, name + ' near ' + strFromU8(bytes.slice(Math.max(0, diff - 40), diff + 40))).toBe(-1);
    expect(other.length, name).toBe(bytes.length);
  }
}

export async function checkBundleAtTwoSites(kind: string, example?: Uint8Array) {
  const state = await design(kind, example);
  // The starter exercises both variants, with and without saved real flights.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 30) });
  const exportAt = async (latitudeDeg: number, longitudeDeg: number) => {
    const input = build({ ...state, launch: { ...state.launch, latitudeDeg, longitudeDeg } });
    try {
      const weatherSnapshot: WeatherSnapshot | undefined = kind === 'imported data' ? {
        v: 1, provider: 'open-meteo', endpoint: 'forecast', model: 'best_match', timezone: 'UTC',
        place: { label: 'Weather lookup', method: 'coordinates', latitudeDeg, longitudeDeg },
        grid: { latitudeDeg, longitudeDeg }, demElevationM: latitudeDeg > 45 ? 184 : 275,
        forAltitudeM: latitudeDeg > 45 ? 184 : 275, validUnix: 1700000000, retrievedAt: '2026-10-13T00:00:00Z',
        fetched: { temperatureC: 12, pressureHPa: 1000, windSpeedMs: 0, windGustMs: 0, windFromDeg: 0 },
        applied: { temperatureC: 12 }, before: { temperatureC: null, launchAltitudeM: latitudeDeg > 45 ? 181 : 273 },
      } : undefined;
      const { run: original, flight } = await flyBuiltDesign({ ...input, weatherSnapshot, windReserve: kind === 'starter' });
      const run = { ...original, id: 'selected', when: 123456 };
      expect(flight.result.events.some(e => e.type === 'GROUND_HIT')).toBe(true);
      const summary = { maxAltitude: run.maxAltitude, simWarnings: run.simWarnings };
      const motors = exportMotorsMap({ tree: input.tree, assigned: input.derived.assigned,
        unmatchedRefs: {}, activeConfigId: input.activeConfigId, exLibrary: () => [] });
      const configs = exportConfigs(input.savedConfigs, input.tree, () => []);
      const source: FlightDataBundleInput = {
        run, result: flight.result, includeCoordinates: true, changedSince: [],
        design: { name: input.tree.name!, tree: input.tree, launch: input.launch, motors, configs,
          activeConfigId: input.activeConfigId, flightDataDefault: summary,
          flightData: Object.fromEntries(configs.map(c => [c.id, summary])) },
        measurements: { altimeterType: '', apogeeM: null, maxVelocityMs: null, liftoffMassKg: null, notes: '' },
        realFlights: kind === 'starter' ? [{ ...recordedFlight('saved', run.id), log: recordedLog(),
          simulated: freezeRealFlightSimulation(run, '', flight.result) }] : [],
      };
      const copy = await prepareSharedFlight(run, () => ({ input, ...controls() }), new AbortController().signal);
      const { files } = flightDataBundleContents({ ...source, sharedFlight: copy, includeCoordinates: false });
      expect(copy.result.events.some(e => e.type === 'GROUND_HIT')).toBe(true);
      expect(copy.run.exportContext?.launch).toMatchObject({ latitudeDeg: 45, longitudeDeg: 0 });
      expect(copy.run.maxAltitude).toBe(copy.result.summary.maxAltitude);
      expect(copy.run.maxAltitude).not.toBe(run.maxAltitude);
      expect(copy.run.railProfile?.segments.length).toBeGreaterThan(0);
      expect(copy.run.loads?.maxQ).toBeTruthy();
      if (kind === 'dual-deploy') expect(copy.run.deployments).toHaveLength(2);
      if (kind === 'two-stage') expect(copy.run.branches?.length).toBeGreaterThan(0);
      if (kind === 'Auto') {
        expect(run.delayResolution?.mounts[0]?.rawOptimum).toEqual(expect.any(Number));
        expect(copy.run.delayResolution?.mounts[0]).toMatchObject({ mode: 'auto', flownDelay: run.delayS,
          rawOptimum: null, burnoutTime: null, apogeeTime: null });
      }
      if (kind === 'starter') {
        const records = await readRealFlightArchive(new File([strFromU8(files['real-flights.json']!)], 'real-flights.json'));
        expect(records[0]!.simulated).toEqual(freezeRealFlightSimulation(copy.run, '', copy.result));
        expect(records[0]!.log).toEqual(recordedLog());
      }
      const xml = strFromU8(files['design.ork']!);
      expect(xml).not.toMatch(/<flightdata|<launch(latitude|longitude)/);
      expect(importOrk(xml).tree.name).toBe(input.tree.name);
      expect(JSON.parse(strFromU8(files['manifest.json']!)).sharedAtLatitudeDeg).toBe(45);
      expect(JSON.parse(strFromU8(files['run.json']!))).toMatchObject({ sharedAtLatitudeDeg: 45, maxAltitude: copy.run.maxAltitude });
      for (const [path, data] of Object.entries(files)) {
        const text = strFromU8(data);
        for (const value of [run.maxAltitude, latitudeDeg, longitudeDeg]) expect(text.includes(String(value)), path).toBe(false);
      }
      // The consented archive must ignore a prepared copy, even after toggling.
      let id = 0;
      source.design.newId = () => String(++id);
      const open = flightDataBundleContents(source).files;
      id = 0;
      sameMembers(open, flightDataBundleContents({ ...source, sharedFlight: copy }).files);
      expect(JSON.parse(strFromU8(open['run.json']!)).maxAltitude).toBe(run.maxAltitude);
      id = 0;
      expect(strFromU8(open['design.ork']!)).toBe(exportOrk(source.design));
      expect(strFromU8(open['design.ork']!)).toContain('<flightdata');
      if (kind === 'imported data') {
        expect(strFromU8(open['design.ork']!)).toContain(extension);
        expect(xml).not.toContain('<extension');
        expect(run.exportContext?.weather?.demElevationM).toBe(weatherSnapshot?.demElevationM);
        expect(strFromU8(files['launch-and-weather.json']!)).not.toContain('demElevationM');
      }
      const decode = new TextDecoder('utf-8', { ignoreBOM: true });
      expect(decode.decode(open['run.csv']!)).toBe(CSV_BOM + runsToCsv([run], undefined, undefined, null,
        { includeWeatherPlace: true, changedSince: () => [] }));
      expect(decode.decode(open['flight-data.csv']!) === CSV_BOM + flightDataCsv(flight.result, undefined, undefined,
        barometricRunAtmosphere(run))).toBe(true);
      expect(JSON.parse(strFromU8(open['launch-and-weather.json']!))).toEqual(run.exportContext);
      expect(strFromU8(open['flight-data.csv']!)).toContain('Longitude');
      const withoutRecords = kind === 'starter' ? flightDataBundleContents({
        ...source, sharedFlight: copy, includeCoordinates: false, realFlights: [],
      }).files : undefined;
      return { files, withoutRecords };
    } finally { input.built.rocket.release(); }
  };
  const a = await exportAt(61.2346, -149.7654);
  const b = await exportAt(12.3456, 101.2345);
  sameMembers(a.files, b.files);
  if (kind === 'starter') sameMembers(a.withoutRecords!, b.withoutRecords!);
}
