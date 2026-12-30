import { createHash } from 'node:crypto';
import type { SafetyLimits } from '../services/safetyLimits.js';
import { designPrintHtml } from '../services/designPrintReport.js';
import { defaultBoundaryRuns, defaultOracleInfo, defaultOracleTree, defaultOracleUnits, flownAtBaseVersion } from '../services/defaultSafetyOracle.testSupport.js';
import { recoverySizing } from '../services/recoverySizing.js';
import { runsToCsv, runsToTable } from '../services/simStore.js';
// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { historyMotorLabel, SimHistory, SimRunDetails } from './SimResults.js';
import { addRuns, loadRuns, persistFailed } from '../services/simStore.js';
import { importedSummaryRuns } from '../services/orkFlightData.js';
import { compassPoint } from '../services/openMeteo.js';
import { PrefsProvider, usePrefs } from '../prefs/PrefsContext.js';
import { fmtSi } from '../prefs/units.js';
import * as units from '../prefs/units.js';
import { buildSimRun, changedSinceRun, type DesignMatchKey, type DeploymentReport, type SimRun, formatRunWhenProse, runStoppedEarly,
} from '../services/simReport.js';
import { testMotor, testResolution } from '../services/autoDelay.testSupport.js';
import { asymmetricThrustWarnings } from '../services/asymmetricThrust.js';
import { balanceMotor, balanceTree } from '../services/asymmetricThrust.testSupport.js';
import { delayMountsOf } from '../services/autoDelaySolver.js';
import type { MountMotor } from '../model/design.js';
import { DEFAULT_CONDITIONS } from './LaunchPanel.js';
import { gradeBatchRun, type Criteria } from '../services/batchCriteria.js';
import type { FlightResult, RocketTree, StaticInfo } from '@online-openrocket/engine';
import { flightNotes } from '../services/flightNotes.js';
import { flightDangerAlert } from '../services/noteArrangement.js';
import { ackSubject, type AckKey } from '../services/warningAck.js';
import * as fileName from '../services/fileName.js';
import * as xlsx from '../services/xlsx.js';
import { formatWarning, warningAckOf } from '../services/simWarnings.js';
import { physicsKeyOf, provenanceKeyOf } from '../services/designDerivation.js';

it('Dec21:S3a-b10 exposes the current report on its saved-flight table row', () => {
  const selected = { ...run(), id: 'current' };
  const other = { ...run(), id: 'other' };
  render(<SimHistory runs={[other, selected]} selectedId={selected.id} onRunsChange={() => {}} onSelect={() => {}} />);
  act(() => host.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click());
  expect(host.querySelector('tr[aria-current="true"]')).toBe(host.querySelector('tr.motor-row-picked'));
  expect(host.querySelectorAll('tr[aria-current="true"]')).toHaveLength(1);
});

it('S3b-g1 announces a finish comparison in an established status region', () => {
  const flight = run();
  render(<SimRunDetails run={flight} />);
  const regions = [...host.querySelectorAll('[role="status"]')];
  render(<SimRunDetails run={flight} finishComparison={{ smoother: null, rougher: { apogeeM: 90 } }} />);
  const status = regions.find(el => el.textContent?.includes('rougher finish'));
  expect(status?.isConnected).toBe(true);
});

it('shows the flown curve, missing exit and unweighed mass alongside the altimeter comparison', () => {
  render(<SimRunDetails run={{ ...run(), maxAltitude: 100, barometricApogeeM: 93, unweighed: 'pad',
    flownCurves: [{ mount: 'Centre mount', motor: 'C6', impulseNs: 9.6, catalogueImpulseNs: 10, catalogueRatio: 0.96,
      source: 'App’s ThrustCurve bundle · file 42', missingPublishedExit: true }] }} />);
  expect(host.textContent).toContain('Geometric apogee');
  expect(host.textContent).toContain('A barometric altimeter would read');
  expect(host.querySelector('[title*="layered International Standard Atmosphere"]')?.getAttribute('title')).toContain('NAR altitude contests');
  expect(host.textContent).toContain('Flown curve for C6 (Centre mount) 9.60 N·s · 96.0% of catalogue total (10.00 N·s)');
  expect(host.textContent).toContain('App’s ThrustCurve bundle · file 42');
  expect(host.textContent).toContain('No published nozzle exit');
  expect(host.textContent).toContain('Unweighed pad mass');
});

it.each([
  ['classic', false, 0.1, false], ['classic', true, 0.1, true], ['supersonic', false, 0.1, false],
  ['hybrid', false, 0.79, true], ['hybrid', true, 0.8, true], ['hybrid', true, 0.81, true],
  ['hybrid', true, 1.199, true], ['hybrid', true, 1.2, false],
  ['hybrid', true, undefined, false],
] as const)('shows the wind reserve with the flown %s help (Kbf %s, exit Mach %s)', (aeroModel, rogersKbf, exitMach, allowance) => {
  render(<SimRunDetails run={{ ...run(), aeroModel, rogersKbf, windAngleReserve: {
    exitAngleRad: 0, exitMach, marginCal: 1.2, zeroAngleRad: Math.PI / 12, zeroCrosswindMs: 10, zeroStatus: 'crossing',
  } }} finishComparison={{ smoother: null, rougher: { apogeeM: 90 } }} />);
  expect(host.textContent).toContain('0.0° angle of attack · 1.20 cal remaining · zero margin at 15.0°');
  expect(host.textContent).toContain('Trusted to 20°, indicative to about 28°');
  expect(host.textContent).toContain('Dahlquist');
  expect(host.textContent?.includes('Allow 0.3 caliber under Rogers Kbf')).toBe(allowance);
  expect(host.textContent).toContain('apogee with no smoother finish · rougher finish');
});

it('Dec21:S7a-g4 shows the Results reserve help in radians', () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { ...units.INITIAL_UNITS, angle: 'rad' } }));
  render(<SimRunDetails run={{ ...run(), aeroModel: 'classic', windAngleReserve: {
    exitAngleRad: 0, marginCal: 1.2, zeroAngleRad: Math.PI / 12, zeroCrosswindMs: 10, zeroStatus: 'crossing',
  } }} />);
  const summary = [...host.querySelectorAll('summary')].find(item => item.textContent === 'About the wind-angle reserve');
  const help = summary?.parentElement?.querySelector('p')?.textContent;
  expect(help).toContain('above 0.349 rad');
  expect(help).not.toContain('20°');
});

it('keeps unavailable curve facts and an unavailable band explicit', () => {
  render(<SimRunDetails run={{ ...run(), unweighed: 'airframe',
    flownCurves: [{ mount: 'Centre mount', motor: 'C6', impulseNs: 9.6, catalogueImpulseNs: null, catalogueRatio: null,
      source: 'Imported .eng curve' }] }} impulseBand={null} />);
  expect(host.textContent).toContain('catalogue total unavailable');
  expect(host.textContent).toContain('This flight used a weighed pad mass.');
  expect(host.textContent).toContain('Impulse band unavailable');
  expect(host.textContent).not.toContain('No published nozzle exit');
  expect(host.textContent).not.toContain('A barometric altimeter would read');
});

it.each(['csv', 'xlsx'].flatMap(format => [false, true].map(rejected => [format, rejected] as const)))('r3 keeps run-table %s download failures local and permits a retry (promise %s)', async (format, rejected) => {
  const download = vi.spyOn(fileName, 'downloadBlob').mockImplementationOnce(() => {
    if (rejected) return Promise.reject(new Error('blocked object URL'));
    throw new Error('blocked object URL');
  }).mockImplementation(async () => {});
  render(<SimHistory runs={[run()]} onRunsChange={() => {}} />);
  const button = [...host.querySelectorAll('button')].find(b => b.textContent?.includes(`Run table (.${format})`))!;
  await act(async () => button.click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Run-table export failed: blocked object URL');
  await act(async () => button.click());
  expect(host.querySelector('[role="alert"]')?.textContent ?? '').not.toContain('Run-table export failed');
  expect(download).toHaveBeenCalledTimes(2);
  download.mockRestore();
});

it('r3 catches run-table workbook allocation failures', () => {
  const workbook = vi.spyOn(xlsx, 'tableToXlsx').mockImplementationOnce(() => { throw new Error('allocation failed'); });
  render(<SimHistory runs={[run()]} onRunsChange={() => {}} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Run table (.xlsx)'))!.click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Run-table export failed: allocation failed');
  workbook.mockRestore();
});

it('S13a-9-5 surfaces filename failures in the run-table alert', async () => {
  vi.spyOn(fileName, 'runTableName').mockImplementationOnce(() => { throw new Error('filename failed'); });
  render(<SimHistory runs={[run()]} onRunsChange={() => {}} />);
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Run table (.csv)'))!.click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Run-table export failed: filename failed');
});

/** The run table's name carries the minute of the export: hold the clock while it is made. */
const at1641 = async (work: () => void | Promise<void>) => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 27, 16, 41, 59) });
  try { await work(); } finally { vi.useRealTimers(); }
};

it('S13a-9-5 exports both formats with a numeric rocket name at the history boundary', async () => {
  const runs = [
    { ...run(), id: 'named' },
    { ...run(), id: 'numeric', rocket: 12345 } as unknown as SimRun,
  ];
  const download = vi.spyOn(fileName, 'downloadBlob').mockResolvedValue(undefined);
  render(<SimHistory runs={runs} onRunsChange={() => {}} />);
  await at1641(async () => { for (const format of ['csv', 'xlsx']) {
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes(`Run table (.${format})`))!.click());
  } });
  const stem = fileName.rocketFileStem(runs[0]!.rocket);
  expect(download.mock.calls.map(([, filename]) => filename)).toEqual([`${stem}-run-table-2026-12-27_1641.csv`, `${stem}-run-table-2026-12-27_1641.xlsx`]);
  expect(await download.mock.calls[0]![0].text()).toContain('12345');
});

it.each([
  ['an identical design after a reopen', 0.6, false],
  ['a body tube length change after a reopen', 0.7, false],
  ['a legacy run and a reopened run', 0.6, true],
] as const)('Dec21:BX-1 names the run table for its rocket: %s', async (_label, length, legacy) => {
  const keys = (id: string, length: number) => {
    const tree: RocketTree = { components: [{ type: 'stage', children: [{ type: 'bodytube', length, children: [
      { type: 'innertube', id, motorMount: true },
    ] }] }] };
    return provenanceKeyOf({ tree, physicsKey: physicsKeyOf(tree.components), assigned: [[id, testMotor(false, 5)]], hardwareDeltaKg: 0,
      launch: DEFAULT_CONDITIONS, aero: { aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false } });
  };
  const saved = { ...run(), rocket: 'Rocket', ...keys('original', 0.6) };
  const reopened = { ...saved, id: 'reopened', ...keys('fresh', length), ...(legacy ? { positionKeys: undefined } : {}) };
  const download = vi.spyOn(fileName, 'downloadBlob').mockResolvedValue(undefined);
  render(<SimHistory runs={[saved, reopened]} onRunsChange={() => {}} />);
  await at1641(async () => { for (const format of ['csv', 'xlsx']) {
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes(`Run table (.${format})`))!.click());
  } });
  expect(download.mock.calls.map(([, name]) => name)).toEqual(['Rocket-run-table-2026-12-27_1641.csv', 'Rocket-run-table-2026-12-27_1641.xlsx']);
});

it.each(['clear', 'clear pending', 'rename', 'retry', 'replace', 'replace pending'] as const)('S3b-g8 dismisses stale history export results after %s', async action => {
  const saved = run();
  let rejectExport!: (e: Error) => void;
  const download = vi.spyOn(fileName, 'downloadBlob')
    .mockRejectedValueOnce(new Error('old failure'))
    .mockImplementationOnce(() => new Promise<void>((_, reject) => { rejectExport = reject; }))
    .mockResolvedValue(undefined);
  function History() {
    const [runs, setRuns] = useState([saved]);
    const [name, setName] = useState('First design');
    const [generation, setGeneration] = useState(0);
    return <><button onClick={() => setRuns([{ ...saved, id: 'new' }])}>Add another</button>
      <button onClick={() => setName('New design')}>Rename</button>
      <button onClick={() => setGeneration(n => n + 1)}>Replace design</button>
      <SimHistory runs={runs} designName={name} documentGeneration={generation} onRunsChange={setRuns} /></>;
  }
  const click = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.includes(label))!.click();
  render(<History />);
  await act(async () => click('Run table (.csv)'));
  expect(host.textContent).toContain('old failure');
  if (action === 'rename') {
    act(() => click('Rename'));
    expect(host.textContent).not.toContain('old failure');
  }
  if (action !== 'clear' && action !== 'replace') act(() => click('Run table (.csv)'));
  if (action === 'clear' || action === 'clear pending') {
    act(() => click('Clear all'));
    act(() => click('Delete all 1'));
    act(() => click('Add another'));
  } else if (action === 'replace' || action === 'replace pending') {
    act(() => click('Replace design'));
  } else if (action === 'rename') {
    // Change back to the original name to start a new export scope.
    render(<SimHistory runs={[saved]} designName="First design" onRunsChange={() => {}} />);
  } else await act(async () => click('Run table (.xlsx)'));
  if (action !== 'clear' && action !== 'replace') await act(async () => rejectExport(new Error('late failure')));
  expect(host.textContent).not.toContain('old failure');
  expect(host.textContent).not.toContain('late failure');
  download.mockRestore();
});

it.each([25, 29])('S3b-b3 shows an imported deployment speed of %s m/s without opening-speed grading', deploymentVelocity => {
  const imported = importedSummaryRuns({ name: 'Example', storedSimulations: [{ name: 'Saved', configId: null,
    data: { deploymentVelocity } }] })[0]!;
  render(<SimRunDetails run={imported} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  const row = [...host.querySelectorAll('tr')].find(r => r.firstElementChild?.textContent === 'Stored deployment speed (basis and device unknown)');
  expect(row?.lastElementChild?.textContent).toContain(String(deploymentVelocity));
  expect(row?.lastElementChild?.className).toBe('');
});

it('Dec21:S1a-b1 labels a recorded first opening with its air-relative basis', () => {
  const imported = importedSummaryRuns({ name: 'Example', storedSimulations: [{ name: 'Saved', configId: null,
    data: { firstOpeningAirspeed: 12.1, deploymentVelocity: 35.4 } }] })[0]!;
  render(<SimRunDetails run={imported} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  expect(host.textContent).toContain('Stored first-opening airspeed');
  expect(host.textContent).not.toContain('basis and device unknown');
});

it('S3b-g2 qualifies catalogue labels when mixed legacy Launch evidence cannot identify the reported motor', () => {
  render(<SimRunDetails run={{ ...run(), motor: '', boosterMotors: ['Ring motor'] }} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  const labels = [...host.querySelectorAll('.simdet-label')].map(r => r.textContent);
  expect(labels).not.toContain('Reported motor');
  for (const label of ['Motor diameter', 'Manufacturer', 'Motor type', 'Propellant', 'Motor case']) {
    expect(labels).toContain(`${label} (reported motor)`);
  }
});

it('attributes a Launch with one recorded mount', () => {
  render(<SimRunDetails run={{ ...run(), batchMounts: [
    { mountId: 'a', mountName: 'Core', role: 'candidate', motor: 'Core motor', count: 1 },
  ] }} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  const reported = [...host.querySelectorAll('tr')].find(r => r.cells[0]?.textContent === 'Reported motor');
  expect(reported?.cells[1]?.textContent).toBe('Core motor in Core');
});

/**
 * Two things this file pins, both of them copy the user reads on the busiest
 * tab in the app:
 *
 *  - The launch report no longer carries the raw flight-data buttons (they
 *    live beside the plots now), so what it says in their place has to be true
 *    in BOTH states — series in memory, and a stored run whose series nobody
 *    has computed.
 *  - Every download button names its DATA with the format as a parenthetical.
 *    Three different datasets on this tab used to be labelled "⬇ CSV".
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const info: StaticInfo = {
  length: 0.37, lengthAerodynamic: 0.37, mass: 0.051, massEmpty: 0.027, cgEmpty: 0.19, cg: 0.26,
  rotationalInertia: 1.2e-4, longitudinalInertia: 3.4e-3,
  rotationalInertiaEmpty: 1.0e-4, longitudinalInertiaEmpty: 3.0e-3,
  cp: 0.29, cna: 8, stabilityCalibers: 1.3, refDiameter: 0.024,
  warnings: 0, warningTexts: [],
};

it.each([false, true])('S3a-1 names both saved-history flown delays, archived=%s', archived => {
  const delayResolution = testResolution([['a', testMotor()], ['b', testMotor()]], [9, 10]);
  delayResolution.mounts[0]!.mountName = 'Pair A';
  delayResolution.mounts[1]!.mountName = 'Pair B';
  const saved = { ...run(), motorConfig: archived ? undefined : 'mixed 2+2', batchMounts: archived ? undefined : [
    { mountId: 'a', mountName: 'Pair A', role: 'candidate' as const, motor: 'A', count: 2 },
    { mountId: 'b', mountName: 'Pair B', role: 'candidate' as const, motor: 'B', count: 2 },
  ], delayResolution } as SimRun;
  render(<SimHistory runs={[saved]} onRunsChange={() => {}} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show')!.click());
  expect(host.querySelector('tbody tr')!.querySelectorAll('td')[3]!.textContent).toBe('Pair A: 9s; Pair B: 10s');
});

it.each(['G80T in Inner Tube', 'E30T in Tube 1, Tube 3; E20 in Tube 2, Tube 4', 'Batch loadout not recorded'])(
  'S3a-g7 / r4-1 uses the same batch loadout wording in history and the report: %s', flightConfig => {
    const saved = { ...run(), batch: true, flightConfig };
    const expected = flightConfig === 'Batch loadout not recorded' ? 'loadout not recorded' : flightConfig;
    render(<SimHistory runs={[saved]} onRunsChange={() => {}} />);
    act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show')!.click());
    expect(host.querySelector<HTMLElement>('[role="region"][aria-label="Saved simulations"]')?.tabIndex).toBe(0);
    expect(host.querySelector('tbody tr')!.querySelectorAll('td')[2]!.textContent).toBe(`Batch · ${expected}`);
    render(<SimRunDetails run={saved} />);
    const heading = flightConfig === 'Batch loadout not recorded' ? `Batch · ${expected}` : `Batch · Flew: ${expected}`;
    // The heading goes on with the overrides it flew (closure review r4).
    expect([...host.querySelectorAll('.comp-stats')].some(p => p.textContent?.startsWith(`${heading} · overrides: `))).toBe(true);
    expect(host.textContent).not.toContain(`Batch from “${flightConfig}”`);
  });

it('row 127 renders the stored thrust warning as Danger in the launch report', () => {
  const saved = run();
  saved.simWarnings = asymmetricThrustWarnings(balanceTree(2), [['m0', balanceMotor()]]);
  render(<SimRunDetails run={saved} />);
  const code = host.querySelector('button[aria-label="Explain note ASYMMETRIC_THRUST_DANGER"]');
  expect(code?.closest('.message-danger')?.textContent).toContain('Unbalanced thrust');
  expect(host.textContent).toContain('cartwheel');
  expect(host.textContent).toContain('simulation does not show this turn');
});

it.each(['ASYMMETRIC_THRUST_CAUTION', 'FILE_INVALID_PARAMETER', 'ASYMMETRIC_THRUST_DANGER'])('ADV S3b-b2 never passes a stored warning %s', key => {
  render(<SimHistory runs={[{ ...run(), simWarnings: [{ key, message: key, priority: 'NORMAL' }] }]} onRunsChange={() => {}} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show')!.click());
  const row = host.querySelector('tbody tr')!;
  expect(row.textContent).not.toContain('Passed checks');
  expect(row.textContent).toContain(key.endsWith('DANGER') ? 'Failed checks' : 'Caution');
});

it('ADV S3b-b2 never passes a stored caution comment', () => {
  render(<SimHistory runs={[{ ...run(), comments: 'Review this flight.', commentLevels: ['caution'] }]} onRunsChange={() => {}} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show')!.click());
  expect(host.querySelector('tbody tr')!.textContent).toContain('Caution');
  expect(host.querySelector('tbody tr')!.textContent).not.toContain('Passed checks');
});

it('J10 labels static substitutes separately from guide-exit measurements', () => {
  const saved: SimRun = { ...run(), launchCG: 0.26, launchCP: 0.29, launchStaticMarginCal: 1.3,
    launchGuideDesignValues: ['cg', 'cp', 'stability'] };
  render(<SimRunDetails run={saved} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  for (const label of ['CG', 'CP', 'Static margin']) {
    expect(host.textContent).toContain(`${label} (design estimate; no guide-exit sample)`);
    expect(host.textContent).not.toContain(`${label} at launch guide exit`);
  }
});

it('N046 opens a flight warning explanation from its unchanged code and keeps the tier', () => {
  const saved = run();
  saved.simWarnings = [{ key: 'NO_RECOVERY_DEVICE', message: '[Warning.NO_RECOVERY_DEVICE]' }];
  render(<SimRunDetails run={saved} />);
  const code = host.querySelector<HTMLButtonElement>('button[aria-label="Explain note NO_RECOVERY_DEVICE"]');
  expect(code).not.toBeNull();
  expect(code!.closest('.message-danger')).not.toBeNull();
  act(() => code!.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain('What it means');
  expect(dialog.textContent).toContain('What to do');
  expect(dialog.textContent).toContain('hit the ground at high speed');
});

it.each(['ASYMMETRIC_THRUST_DANGER', 'NO_RECOVERY_DEVICE', 'TUMBLE_UNDER_THRUST', 'RECOVERY_LAUNCH_ROD'])(
  'J23 marks stored %s and fails the history checks', key => {
    const saved = run();
    saved.simWarnings = [{ key, message: `[Warning.${key}]` }];
    render(<SimHistory runs={[saved]} onRunsChange={() => {}} />);
    act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show')!.click());
    expect(host.querySelector('tr.motor-row')?.textContent).toContain('⚠ danger');
    expect(host.querySelector('tr.motor-row')?.textContent).toContain('Failed checks');
    expect(gradeBatchRun(saved, { minRodExit: null, minThrustToWeight: null, minApogee: null, maxApogee: null,
      autoDelay: false, includeOOP: false, manufacturers: [], classes: [], impulse: [] })).toContain('danger');
  });

it.each(['INCOMPLETE_FLIGHT', 'SIM_ABORT'])('J23 report checks cannot pass after %s', key => {
  const saved = run();
  saved.safeLandingRate = true;
  saved.simWarnings = [{ key, message: `[Warning.${key}]` }];
  render(<SimRunDetails run={saved} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  for (const label of ['Lift-off speed OK', 'Thrust : weight OK', 'Safe deployment', 'Static margin', 'Landing rate OK']) {
    const cell = [...host.querySelectorAll('tr')].find(r => r.cells[0]?.textContent === label || r.cells[0]?.textContent?.startsWith(label + ' ('))!.cells[1]!;
    expect(cell.textContent).not.toMatch(/✓|yes|ok/i);
    expect(cell.textContent).toContain('—');
  }
});

it.each(['INCOMPLETE_FLIGHT', 'SIM_ABORT'].flatMap(key => [undefined, 1, 'true'].map(value => [key, value] as const)))(
  'A25:6-2 blanks unrecorded or malformed stored checks after %s (%s)', (key, value) => {
    const saved = { ...run(), safeLiftoffSpeed: value, safeThrustToWeight: value,
      simWarnings: [{ key, message: 'Flight stopped.' }] } as unknown as SimRun;
    render(<SimRunDetails run={saved} />);
    act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
    for (const label of ['Lift-off speed OK', 'Thrust : weight OK']) {
      expect([...host.querySelectorAll('tr')].find(r => r.cells[0]?.textContent === label)!.cells[1]!.textContent).toBe('—');
    }
  });

it.each(['SIM_ABORT', 'INCOMPLETE_FLIGHT'])('A25:6-2 retains measured failures and cautions after %s', key => {
  for (const [margin, verdict, style] of [
    [0.5, 'under-stable', 'stability-bad'],
    [0.85, 'short-rocket caution', 'stability-warn'],
    [4, 'over-stable', 'stability-warn'],
  ] as const) {
    render(<SimRunDetails key={margin} run={{ ...run(), safeLiftoffSpeed: false, safeThrustToWeight: false,
      safeLandingRate: false, launchStaticMarginCal: margin, deployments: [], velocityAtDeployment: 30,
      stabilityFloorCal: 0.67,
      simWarnings: [{ key, message: 'Flight stopped.' }] }} />);
    act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
    const cell = (label: string) => [...host.querySelectorAll('tr')]
      .find(r => r.cells[0]?.textContent === label || r.cells[0]?.textContent?.startsWith(label + ' ('))!.cells[1]!;
    for (const label of ['Lift-off speed OK', 'Thrust : weight OK', 'Safe deployment', 'Landing rate OK']) {
      expect(cell(label).textContent).toContain('NO');
      expect(cell(label).className).toBe('stability-bad');
    }
    expect(cell('Static margin').textContent).toContain(verdict);
    expect(cell('Static margin').className).toBe(style);
  }
});
it('A25:6-2 retains a measured deployment caution on a stopped flight', () => {
  render(<SimRunDetails run={{ ...run(), deployments: [], velocityAtDeployment: 25,
    simWarnings: [{ key: 'SIM_ABORT', message: 'Flight stopped.' }] }} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  const cell = [...host.querySelectorAll('tr')].find(r => r.cells[0]?.textContent === 'Safe deployment')!.cells[1]!;
  expect(cell.textContent).toContain('CAUTION');
  expect(cell.className).toBe('stability-warn');
});

it('J23 marks a recorded report Danger and fails the history checks', () => {
  const saved = { ...run(), simWarnings: [], comments: 'Recorded report danger', commentLevels: ['warning' as const] };
  render(<SimHistory runs={[saved]} onRunsChange={() => {}} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show')!.click());
  expect(host.querySelector('tr.motor-row')?.textContent).toContain('⚠ danger');
  expect(host.querySelector('tr.motor-row')?.textContent).toContain('Failed checks');
});

it('N046 opens a flight warning explanation from its unchanged code and keeps the tier', () => {
  const saved = run();
  saved.simWarnings = [{ key: 'NO_RECOVERY_DEVICE', message: '[Warning.NO_RECOVERY_DEVICE]' }];
  render(<SimRunDetails run={saved} />);
  const code = host.querySelector<HTMLButtonElement>('button[aria-label="Explain note NO_RECOVERY_DEVICE"]');
  expect(code).not.toBeNull();
  expect(code!.closest('.message-danger')).not.toBeNull();
  act(() => code!.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain('What it means');
  expect(dialog.textContent).toContain('What to do');
  expect(dialog.textContent).toContain('hit the ground at high speed');
});
it('does not invent a recommendation for a legacy flight with no recommended delay', () => {
  const saved = { ...run(), delayResolution: undefined, optimumDelayS: 5, recommendedDelayS: undefined } as unknown as SimRun;
  render(<SimRunDetails run={saved} />);
  expect(host.textContent).not.toContain('recommended (drill to fit)');
});
it('keeps legacy history controls reachable with absent motor text', () => {
  render(<SimHistory runs={[{ ...run(), motor: undefined, manufacturer: 'Estes', motorConfig: 'mixed C6' } as unknown as SimRun]}
    onRunsChange={() => {}} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show')!.click());
  expect(host.textContent).not.toContain('undefined');
  expect(host.querySelector('button[aria-label^="Delete run"]')).not.toBeNull();
});
it.each(['windAvg', 'motorCount'])('does not coerce the saved detail sibling %s', field => {
  const saved = { ...run(), landingDistanceM: 100, landingBearingDeg: 270,
    [field]: { toString: 0, valueOf: 0 } } as unknown as SimRun;
  render(<SimRunDetails run={saved} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  if (field === 'windAvg') expect(host.textContent).not.toContain('downwind');
  else {
    const row = [...host.querySelectorAll('tr')].find(r => r.querySelector('th[scope="row"]')?.textContent === 'Motors')!;
    expect(row.textContent).toContain('—');
  }
});
it('keeps an unreadable stored motor count unavailable after loading', () => {
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([{ ...run(), motorCount: { toString: 0, valueOf: 0 } }]));
  render(<SimRunDetails run={loadRuns()[0]!} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  const row = [...host.querySelectorAll('tr')].find(r => r.querySelector('th[scope="row"]')?.textContent === 'Motors')!;
  expect(row.cells[1]!.textContent).toBe('—');
});
it.each([true, '0x10'])('does not coerce stored load peaks in the report: %j', bad => {
  const saved = { ...run(), loads: { maxQAlpha: { value: bad, aoa: bad, time: 1, altitude: 100, mach: 0.5 } } };
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([saved]));
  render(<SimRunDetails run={loadRuns()[0]!} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  const rows = [...host.querySelectorAll('tr')].filter(r => r.textContent?.includes('max q·α') || r.textContent?.includes('Max q·α'));
  expect(rows).toHaveLength(2);
  expect.soft(rows[0]?.cells[1]?.textContent).toMatch(/^— [^()]+·° at/);
  expect.soft(rows[1]?.textContent).toContain('α —°');
  expect(rows.every(r => r.textContent?.includes('—'))).toBe(true);
  expect(rows.map(r => r.textContent).join(' ')).not.toMatch(/57\.30|916\.73/);
});
it.each([true, '0x10'])('does not coerce corrupt saved detail numbers %j', value => {
  const saved = { ...run(), rodExitAoa: value, maxRollRateRadS: value } as unknown as SimRun;
  render(<SimRunDetails run={saved} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  expect(host.textContent).not.toContain('Max roll rate');
  const row = [...host.querySelectorAll('tr')].find(r => r.textContent?.includes('Angle of attack at first CP sample'))!;
  expect(row.cells[1]!.textContent).toContain('—');
});
it('Dec21:BX-19 shows the canted roll estimate by the maximum value', () => {
  const saved = { ...run(), cantedFins: true, maxRollRateRadS: 2 * Math.PI };
  render(<SimRunDetails run={saved} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  const row = [...host.querySelectorAll('tr')].find(r => r.textContent?.includes('Max roll rate'));
  expect(row?.textContent).toContain('rough estimate for canted fins');
  expect(row?.textContent).toContain('factor of two or more');
});

it('Dec21:S7a-2 identifies an unconfirmed booster landing in the branch row', () => {
  const branch = { name: 'Booster', apogee: 100, landingRate: null, tumbles: false, deployments: [],
    safeLandingRate: null, recoveryFitted: true, flightEnd: 'airborne' as const };
  render(<SimRunDetails run={{ ...run(), branches: [branch] }} />);
  expect(host.textContent).toContain('deployment and landing unconfirmed');
  expect(host.textContent).not.toContain('recovery device never opened');
});
it('draws a corrupt Classic Mach as unavailable instead of crashing the saved report', () => {
  const saved = { ...run(), aeroModel: 'classic', maxMach: '2.2' } as unknown as SimRun;
  expect(() => render(<SimRunDetails run={saved} />)).not.toThrow();
  expect(host.textContent).not.toContain('flown to Mach 2.20');
});
it('keeps duplicate-named booster report sections distinct', () => {
  const branch = { name: 'Booster', apogee: 100, landingRate: 5, tumbles: false, deployments: [], safeLandingRate: true };
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    render(<SimRunDetails run={{ ...run(), branches: [{ ...branch, motorLabel: 'H128' }, { ...branch, motorLabel: 'D12' }] }} />);
    expect(host.textContent).toContain('H128');
    expect(host.textContent).toContain('D12');
    expect(errors.mock.calls.flat().join(' ')).not.toContain('same key');
  } finally { errors.mockRestore(); }
});
it.each(['5', true, '', null])('shows an unknown delay rather than plugged for %j', delayS => {
  render(<SimRunDetails run={{ ...run(), delayResolution: undefined, delayS } as unknown as SimRun} />);
  expect(host.textContent).not.toContain('plugged (no ejection charge)');
  expect(host.textContent).toContain('unknown delay');
});

/** The same self-consistent flight simReport.test.ts uses. */
function fakeResult(): FlightResult {
  const time = [0, 0.15, 1, 2, 6.8, 7.0, 104];
  return {
    summary: {
      maxAltitude: 331.7, maxVelocity: 116.2, maxAcceleration: 227.5,
      maxMachNumber: 0.35, timeToApogee: 6.8, flightTime: 104,
      groundHitVelocity: 3.4, launchRodVelocity: 18.4,
      deploymentVelocity: 4.2, optimumDelay: 4.9,
    },
    events: [
      { type: 'LAUNCH', time: 0 },
      { type: 'LAUNCHROD', time: 0.15 },
      { type: 'BURNOUT', time: 2 },
      { type: 'APOGEE', time: 6.8 },
      { type: 'EJECTION_CHARGE', time: 7.0 },
      { type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 7.0 },
      { type: 'GROUND_HIT', time: 104 },
    ],
    series: {
      time,
      altitude: [0, 2, 60, 200, 331.7, 331.0, 0],
      velocity: [0, 18.4, 100, 116.2, 1, 4.2, 3.4],
      acceleration: [0, 120, 30, -9.8, -9.8, -9.8, 0],
      mass: [0.051, 0.050, 0.045, 0.040, 0.040, 0.040, 0.040],
      thrust: [0, 11, 5, 0, 0, 0, 0],
      drag: [0, 0.1, 1, 1.4, 0, 0, 0],
      mach: [0, 0.05, 0.3, 0.35, 0, 0, 0],
      stability: [1.3, 1.3, 1.5, 1.6, 1.6, 1.6, 1.6],
      cpLocation: [0.29, 0.29, 0.29, 0.29, 0.29, 0.29, 0.29],
      cgLocation: [0.26, 0.26, 0.25, 0.25, 0.25, 0.25, 0.25],
      aoa: [0, 0, 0, 0, 0, 0, 0],
    },
  } as unknown as FlightResult;
}

const run = (result = fakeResult(), safetyLimits?: Partial<SafetyLimits>, displayUnits?: units.UnitSelection): SimRun => buildSimRun({
  result, info, safetyLimits, units: displayUnits,
  motor: {
    designation: 'C6', ejectionDelay: 5, diameter: 0.018, length: 0.07,
    totalImpulse: 8.8, burnTime: 1.85, averageThrust: 4.7, maxThrust: 14.1,
  } as never,
  meta: { label: 'C6-5' },
  launch: DEFAULT_CONDITIONS,
  rocketName: 'Big Dog 4in',
  execMs: 100,
});

let host: HTMLDivElement;
let root: Root;

const render = (node: React.ReactNode) => act(() => root.render(
  <PrefsProvider>{node}</PrefsProvider>,
));

function warningRun(landingFps = 22): SimRun {
  const saved = run();
  const landing = { type: 'landing-rate', subject: [ackSubject('main', 'Main')], value: landingFps * 0.3048 };
  return { ...saved, simWarnings: [], safeLandingRate: false, landingRate: landing.value,
    comments: `Landing under Main at ${landingFps} ft/s. | Drogue descent at 94 ft/s. | Booster lands at 24 ft/s.`,
    commentLevels: ['warning', 'warning', 'warning'],
    commentTypes: ['landing-rate', 'drogue-descent', 'landing-rate'],
    commentAcks: [
      landing,
      { type: 'drogue-descent', subject: [ackSubject('drogue', 'Drogue')], value: 94 * 0.3048 },
      { type: 'landing-rate', subject: [ackSubject('booster', 'Booster', 'branch'), ackSubject('booster-main', 'Main')], value: 24 * 0.3048 },
    ],
  };
}

it('folds just the acknowledged landing note and keeps Results, Safe and CSV verdicts', async () => {
  const original = warningRun();
  let saved = original;
  let acks: AckKey[] = [];
  const click = (label: string) => {
    const button = [...host.querySelectorAll('button')].find(b => b.getAttribute('aria-label')?.startsWith(label)
      || b.textContent?.trim() === label);
    expect(button, label).toBeDefined();
    act(() => button!.click());
  };
  const draw = () => render(<>
    <SimRunDetails run={saved} warningAck={{ acks, onChange: (key, add) => { acks = add ? [key] : []; } }} />
    <SimHistory runs={[saved]} onRunsChange={() => {}} />
  </>);
  const landingRow = () => [...host.querySelectorAll('tr')].find(row => row.textContent?.includes('Landing rate OK'))?.textContent;
  const safe = () => host.querySelector('[role="region"][aria-label="Saved simulations"] tbody tr .stability-bad')?.textContent;
  const visibleNotes = () => [...host.querySelectorAll('.flight-notes p')].filter(note => !note.closest('details:not([open])'))
    .map(note => note.textContent).join(' ');
  const download = vi.spyOn(fileName, 'downloadBlob').mockResolvedValue(undefined);
  const csvExport = async () => {
    await act(async () => buttonForCsv().click());
    const [blob, filename] = download.mock.calls.at(-1)!;
    expect(filename).toMatch(/-run-table-\d{4}-\d\d-\d\d_\d{4}\.csv$/);
    return blob.text();
  };
  const buttonForCsv = () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Run table (.csv)'))!;
  draw();
  click('Show all details');
  click('Show');
  const csv = await csvExport();
  expect(csv).toContain('Landing under Main at 22 ft/s.');
  const originalSafe = safe();
  const originalLanding = landingRow();
  expect(originalSafe).toContain('⚠');
  expect(originalLanding).toContain('⚠ NO');
  click('Acknowledge: Landing under Main');
  draw();
  expect(visibleNotes()).not.toContain('22 ft/s');
  expect(visibleNotes()).toContain('Drogue descent');
  expect(visibleNotes()).toContain('Booster lands');
  expect(host.querySelector('.flight-notes summary')?.textContent).toBe('1 acknowledged — Show');
  expect(safe()).toBe(originalSafe);
  expect(landingRow()).toBe(originalLanding);
  expect(await csvExport()).toBe(csv);
  expect(download).toHaveBeenCalledTimes(2);
  const details = host.querySelector<HTMLDetailsElement>('.flight-notes details')!;
  act(() => details.querySelector('summary')!.click());
  expect(details.open).toBe(true);
  expect(visibleNotes()).toContain('22 ft/s');
  click('Un-acknowledge: Landing under Main');
  draw();
  expect(visibleNotes()).toContain('22 ft/s');
  click('Acknowledge: Landing under Main');
  saved = warningRun(27);
  draw();
  expect(visibleNotes()).toContain('27 ft/s');
  expect(host.querySelector('.flight-notes summary')).toBeNull();
});

it.each([false, true])('moves focus after un-acknowledging a deleted source (other folded notes: %s)', otherFolded => {
  const saved = warningRun();
  const [landing, drogue] = saved.commentAcks!;
  let acks = otherFolded ? [landing!, drogue!] : [landing!];
  const draw = () => render(<SimRunDetails run={saved} warningAck={{
    acks, canAcknowledge: key => key !== landing,
    onChange: key => { acks = acks.filter(ack => ack !== key); },
  }} />);
  draw();
  act(() => host.querySelector<HTMLElement>('.flight-notes summary')!.click());
  const undo = host.querySelector<HTMLButtonElement>('[aria-label^="Un-acknowledge: Landing under Main"]')!;
  undo.focus();
  act(() => undo.click());
  draw();
  expect(host.querySelector('[aria-label^="Acknowledge: Landing under Main"]')).toBeNull();
  const target = host.querySelector(otherFolded ? '.flight-notes summary' : '.flight-notes.message-danger');
  expect(target).not.toBeNull();
  expect(document.activeElement).toBe(target);
});

it('names a new HIGH warning below Danger, and counts a motor fit caution, acknowledged or not', () => {
  const warning = { key: 'MOTOR_TOO_LONG', message: 'Long motor', priority: 'NORMAL' as const,
    sources: [{ name: 'Mount' }, { name: 'C6' }], motorFit: { actualM: 0.07, limitM: 0.03 } };
  const fit = warningAckOf(warning)!;
  const high = { key: 'EARLY_SEPARATION', message: 'Early separation', priority: 'HIGH' as const };
  const saved = { ...run(), simWarnings: [warning, high], simWarningAcks: [fit, null] };
  const [caution, information] = flightNotes(saved, units.INITIAL_UNITS).warnings;
  expect(caution?.tier).toBe('caution');
  expect(information?.tier).toBe('information');
  const named = 'Stage separated before clearing the launch guide.';
  expect(flightDangerAlert(saved, units.INITIAL_UNITS, [], [])).toBe(`${named} Also 1 caution.`);
  expect(flightDangerAlert(saved, units.INITIAL_UNITS, [fit], [])).toBe(`${named} 1 acknowledged.`);
  expect(flightDangerAlert(saved, units.INITIAL_UNITS, [], [], saved)).toBe('No new dangers. 1 caution and 1 note.');
  const fin = { ...saved, simWarnings: [{ key: 'ZERO_AREA_FIN', message: '', priority: 'HIGH' as const }], simWarningAcks: undefined };
  expect(flightNotes(fin, units.INITIAL_UNITS).warnings[0]?.tier).toBe('caution');
  expect(flightDangerAlert(fin, units.INITIAL_UNITS, [], [])).toBe('A fin has zero area and is ignored.');
  expect(flightDangerAlert(fin, units.INITIAL_UNITS, [], [], fin)).toBe('No new dangers. 1 caution.');
});

it('keeps legacy comments visible and announces only the unacknowledged Danger notes', () => {
  const saved: SimRun = { ...warningRun(), commentTypes: ['landing-rate', 'drogue-descent', 'landing-rate'] };
  const [landing, ...others] = flightNotes(saved, units.INITIAL_UNITS).comments.map(note => note.text);
  expect(flightDangerAlert(saved, units.INITIAL_UNITS, [], [])).toContain(landing);
  expect(flightDangerAlert(saved, units.INITIAL_UNITS, [saved.commentAcks![0]!], []))
    .toBe(`${others[0]} 1 more danger: Landing rate. 1 acknowledged.`);
  const legacy = { ...saved, commentAcks: undefined, commentTypes: undefined };
  render(<SimRunDetails run={legacy} warningAck={{ acks: [saved.commentAcks![0]!], onChange: () => {} }} />);
  expect(host.querySelector('.flight-notes')?.textContent).toContain(landing);
  expect(host.querySelector('.flight-notes button[data-ack-index]')).toBeNull();
  expect(flightNotes({ ...saved, commentAcks: saved.commentAcks!.slice(1) }, units.INITIAL_UNITS).comments
    .every(note => note.ack === undefined)).toBe(true);
});

it('takes the type of a flight saved by v0.250 to v0.252 from its acknowledgement evidence', () => {
  const saved = { ...warningRun(), commentTypes: undefined };
  render(<SimRunDetails run={saved} warningAck={{ acks: [saved.commentAcks![0]!], onChange: () => {} }} />);
  const danger = host.querySelector('.flight-notes.message-danger')!;
  expect(danger.querySelector('summary')?.textContent).toBe('1 acknowledged — Show');
  expect(danger.querySelector('details')?.textContent).toContain('Landing under Main at 22 ft/s.');
  // A type this version doesn't know is not replaced by the evidence.
  const unknown = { ...saved, commentTypes: ['from-a-newer-version', null, null] } as unknown as SimRun;
  render(<SimRunDetails run={unknown} warningAck={{ acks: [saved.commentAcks![0]!], onChange: () => {} }} />);
  expect(host.querySelector('.flight-notes.message-danger > p')?.textContent).toContain('Landing under Main at 22 ft/s.');
  expect(host.querySelector('.flight-notes summary, .flight-notes [data-ack-index]')).toBeNull();
});

it('never offers acknowledgement for safety warnings or protected report comments', () => {
  const protectedKeys = [
    'SIM_ABORT', 'INCOMPLETE_FLIGHT', 'NO_RECOVERY_DEVICE', 'RECOVERY_LAUNCH_ROD', 'TUMBLE_UNDER_THRUST',
    'PLUGGED_CHARGE_MISSING', 'ASYMMETRIC_THRUST_LONE', 'ASYMMETRIC_THRUST_DANGER', 'ASYMMETRIC_THRUST_CAUTION',
    'ASYMMETRIC_THRUST_UNKNOWN',
  ];
  const result = fakeResult();
  result.events = result.events.filter(event => event.type !== 'RECOVERY_DEVICE_DEPLOYMENT');
  result.summary.launchRodVelocity = 2;
  result.series.velocity[1] = 2;
  result.series.thrust[1] = 0.2;
  result.series.stability.fill(0.2);
  result.warnings = protectedKeys.map(key => ({ key, message: key, priority: 'NORMAL', sources: [{ id: 'part', name: 'Part' }] }));
  const saved = buildSimRun({ result, info, launch: DEFAULT_CONDITIONS, rocketName: 'Protected', execMs: 0,
    motor: { designation: 'C6', ejectionDelay: Infinity, diameter: 0.018, length: 0.07,
      totalImpulse: 8.8, burnTime: 1.85, averageThrust: 4.7, maxThrust: 14.1 } as never });
  render(<SimRunDetails run={saved} warningAck={{ acks: [], onChange: () => {} }} />);
  expect(host.querySelector('.flight-notes [data-ack-index]')).toBeNull();
  for (const key of protectedKeys) expect(host.querySelector(`[aria-label="Explain note ${key}"]`)).not.toBeNull();
  expect(saved.comments).toMatch(/Rod-exit speed/);
  expect(saved.comments).toMatch(/Thrust:weight/);
  expect(saved.comments).toMatch(/Plugged motor/);
  expect(saved.comments).toMatch(/Static margin/);
});

it('replaces all booster reports when a run with duplicate stage names is replaced', () => {
  const branch = (name: string, apogee: number) => ({ name, apogee, landingRate: null, deployments: [], tumbles: false, safeLandingRate: null });
  const first = { ...run(), branches: [branch('Booster', 100), branch('Booster', 200)] } as SimRun;
  render(<SimRunDetails run={first} />);
  expect(host.textContent?.match(/separate flight:/g)).toHaveLength(2);
  const second = { ...run(), id: 'next', branches: [branch('Booster 1', 300)] } as SimRun;
  render(<SimRunDetails run={second} />);
  expect(host.textContent?.match(/separate flight:/g)).toHaveLength(1);
  expect(host.textContent).toContain('Booster 1');
  expect(host.textContent).not.toContain('Booster \u2014');
});

it('N032 reads all report altitudes in feet and landing drift in kilometres without changing the run', () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { altitude: 'ft', distance: 'km' } }));
  const saved = { ...run(), maxAltitude: 304.8, altitudeAtDeployment: 152.4, landingDistanceM: 2000,
    densityAltitudeM: 609.6, deployments: [], advisoryLimits: { armingAltitudeM: 30.48, armingCautionBandM: 3.048 } };
  const before = structuredClone(saved);
  render(<SimRunDetails run={saved} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  const row = (label: string) => [...host.querySelectorAll('tr')].find(r => r.cells[0]?.textContent === label)!;
  expect(row('Max altitude').cells[1]?.textContent).toContain('1000');
  expect(row('Altitude at deployment').cells[1]?.textContent).toContain('500');
  expect(row('Landing distance from pad').cells[1]?.textContent).toContain('2.00');
  expect(row('Landing distance from pad').querySelector('select')?.value).toBe('km');
  expect(row('Density altitude').cells[1]?.textContent).toContain('2000');
  expect(host.textContent).toContain('arming 100 ft (30.48 m) AGL');
  expect(host.querySelector('select[aria-label="Altitude unit"]')?.getAttribute('title')).toBeTruthy();
  expect(saved).toEqual(before);
});

it.each([0, 0.75, undefined])('labels the recorded gust setting %s in details and saved-run row', windSigma => {
  const windLevels = windSigma === 0.75 ? [
    { altitude: -100, speed: 4, direction: -Math.PI / 4, standardDeviation: 0.5 },
    { altitude: 100, speed: 4, direction: Math.PI / 4, standardDeviation: 1 },
  ] : undefined;
  const stored = { ...run(), windSigma, windLevels };
  render(<SimRunDetails run={stored} />);
  act(() => (Array.from(host.querySelectorAll('button')).find(b => b.textContent === 'Show all details')!).click());
  const row = Array.from(host.querySelectorAll('tr')).find(r => r.cells[0]?.textContent === 'Wind gust setting at pad')!;
  expect(row).toBeDefined();
  expect(row.cells[1]?.textContent).toContain(windSigma === undefined ? '—' : fmtSi('windspeed', units.INITIAL_UNITS.windspeed, windSigma));
  render(<SimHistory runs={[stored]} onRunsChange={() => {}} />);
  act(() => (Array.from(host.querySelectorAll('button')).find(b => b.textContent === 'Show')!).click());
  const headers = Array.from(host.querySelectorAll('th')).map(h => h.textContent);
  const at = headers.findIndex(h => h?.startsWith('Wind gust setting at pad'));
  expect(at).toBeGreaterThan(-1);
  expect(host.querySelector('tbody tr')?.querySelectorAll('td')[at]?.textContent)
    .toBe(windSigma === undefined ? '—' : fmtSi('windspeed', units.INITIAL_UNITS.windspeed, windSigma));
});

it('W2-WARN renders personal advice in the Caution tier with frozen limits in current units', () => {
  const r = run();
  r.comments = 'Exceeded your maximum speed.';
  r.commentLevels = ['caution'];
  r.advisoryLimits = { maxAirspeedMs: 30.48, maxMach: 0.8, armingAltitudeM: 100, armingCautionBandM: 10 };
  render(<SimRunDetails run={r} />);
  expect(host.querySelector('.flight-notes.message-caution')?.textContent).toContain('Caution:');
  expect(host.querySelector('.flight-notes.message-caution')?.textContent).toContain('Exceeded your maximum');
  expect(host.textContent).toContain('Limits used for this flight');
  expect(host.textContent).toContain('100');
  expect(host.textContent).toContain('structural rating');
});

it('W4N r3 sanitizes the configuration name in the rendered flight limits', () => {
  render(<SimRunDetails run={{ ...run(), flightConfig: 'Field\u202eName', advisoryLimits: { maxMach: 0.8 } }} />);
  const paragraph = [...host.querySelectorAll('p')].find(p => p.textContent?.startsWith('Limits used for this flight'));
  expect(paragraph?.textContent).toContain('Limits used for this flight (Field[U+202E]Name): maximum Mach 0.8.');
});

it.each([units.INITIAL_UNITS, units.IMPERIAL_UNITS])('pairs the frozen flight-limit information (%j)', selected => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: selected }));
  const r = run();
  r.advisoryLimits = { maxAirspeedMs: 30.48, maxMach: 0.8, armingAltitudeM: 100, armingCautionBandM: 10 };
  render(<SimRunDetails run={r} />);
  const text = [...host.querySelectorAll('p')].find(p => p.textContent?.startsWith('Limits used for this flight'))!.textContent;
  expect(text).toContain(selected.velocity === 'm/s' ? 'maximum airspeed 30.48 m/s (100 ft/s)' : 'maximum airspeed 100 ft/s (30.48 m/s)');
  expect(text).toContain(selected.altitude === 'm' ? 'arming 100 m (328.084 ft) AGL, caution band 10 m (32.808 ft)' : 'arming 328.084 ft (100 m) AGL, caution band 32.808 ft (10 m)');
  r.advisoryLimits = { armingCautionBandM: 10 };
  render(<SimRunDetails run={r} />);
  expect(host.textContent).toContain(selected.altitude === 'm' ? 'arming band 10 m (32.808 ft)' : 'arming band 32.808 ft (10 m)');
});

it('groups failed flight comments and consequential kernel events once, retaining quiet numeric bands', () => {
  render(<SimRunDetails run={{ ...run(),
    comments: 'Rod exit failed. | Landing failed. | Fast opening, caution band.',
    commentLevels: ['warning', 'warning', 'caution'],
    simWarnings: [{ key: 'SIM_ABORT', message: '[Warning.SIM_ABORT]', priority: 'LOW' }],
  }} />);
  const blocks = host.querySelectorAll('.message-danger');
  expect(blocks).toHaveLength(1);
  expect(blocks[0]!.textContent).toContain('Rod exit failed.');
  expect(blocks[0]!.textContent).toContain('Landing failed.');
  expect(blocks[0]!.textContent).toContain('stopped early');
  expect(blocks[0]!.textContent).not.toContain('caution band');
  expect(host.querySelectorAll('.message-caution')).toHaveLength(1);
  expect(host.querySelector('.message-caution')?.textContent).toContain('Caution:');
  expect(host.textContent).toContain('Fast opening, caution band.');
});

it.each([
  ['classic', false, 'Classic Extended Barrowman model'],
  ['classic', true, 'Rogers Modified Barrowman (Kbf) model'],
  ['classic', undefined, 'Classic (Kbf not recorded) model'],
] as const)('names the Mach limit beside the report title for %s with Kbf=%s', (aeroModel, rogersKbf, label) => {
  render(<SimRunDetails run={{ ...run(), aeroModel, rogersKbf, maxMach: 1.23 }} />);
  expect(host.querySelector('.panel-head h2')?.textContent)
    .toContain(`— ${label}, approximate past Mach 0.9 (flown to Mach 1.23)`);
});

it.each([
  { aeroModel: 'classic', maxMach: 0.5 },
  { aeroModel: 'classic', maxMach: 0.9 },
  { aeroModel: undefined, maxMach: 1.23 },
  { aeroModel: 'supersonic', maxMach: 1.23 },
  { aeroModel: 'auto-supersonic', maxMach: 1.23 },
  { aeroModel: 'hybrid', maxMach: 1.23 },
] as const)('omits the report title’s Mach limit for $aeroModel at Mach $maxMach (D7 §5, R05)', quiet => {
  render(<SimRunDetails run={{ ...run(), ...quiet }} />);
  expect(host.querySelector('.panel-head h2')?.textContent).not.toContain('approximate past Mach');
});

it.each([
  ['classic', false, 2, false],
  ['classic', false, 2.01, true],
  ['classic', true, 2.01, true],
  ['supersonic', false, 2.01, false],
  ['auto-supersonic', false, 2.01, false],
  ['hybrid', true, 2.01, false],
  [undefined, undefined, 2.01, false],
] as const)('193(b) renders the title hint from the saved stamp %s, Kbf=%s and peak Mach %s', (aeroModel, rogersKbf, maxMach, show) => {
  const imported = importedSummaryRuns({ name: 'Saved design', storedSimulations: [{ name: 'Saved flight', configId: null,
    data: { maxAltitude: 123, aeroModel, rogersKbf, maxMach } }] })[0]!;
  render(<SimRunDetails run={imported} />);
  expect(host.querySelector('.panel-head h2')!.textContent!.includes(
    '; may show too little stability margin above about Mach 2',
  )).toBe(show);
});

/** The run table starts collapsed — the rows (and their buttons) need it open.
 *  A no-op once it already is (re-rendering into the same root keeps state). */
const openTable = () => act(() => {
  Array.from(host.querySelectorAll('button'))
    .find((b) => (b.textContent ?? '') === 'Show')
    ?.click();
});

it('A0922:134 moves the saved-run tab stops with arrow focus and selects on Enter', () => {
  const flights = ['First', 'Second', 'Third'].map(id => ({ ...run(), id, rocket: id }));
  const select = vi.fn();
  render(<SimHistory runs={flights} onRunsChange={() => {}} onSelect={select}
    canShowCharts={() => true} onShowCharts={() => {}} />);
  openTable();
  const table = host.querySelector('[role="region"][aria-label="Saved simulations"] table')!;
  const rows = [...table.querySelectorAll<HTMLTableRowElement>('tbody > tr')];
  const stops = () => rows.map(row => [row.tabIndex, ...[...row.querySelectorAll('button')].map(b => b.tabIndex)]);
  expect(stops()).toEqual([[0, 0, 0], [-1, -1, -1], [-1, -1, -1]]);
  expect(rows[1]!.querySelector('button[aria-label^="Show charts for Second"]')).toBeTruthy();
  expect(rows[1]!.querySelector('button[aria-label^="Delete run Second"]')).toBeTruthy();
  act(() => {
    rows[0]!.focus();
    rows[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  });
  expect(document.activeElement).toBe(rows[1]);
  expect(stops()).toEqual([[-1, -1, -1], [0, 0, 0], [-1, -1, -1]]);
  expect(select).not.toHaveBeenCalled();
  act(() => { rows[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  expect(select).toHaveBeenCalledWith(flights[1]);
});

it('S3b-b3 qualifies stored deployment speeds in Saved simulations', () => {
  const saved = { ...run(), velocityAtDeployment: 25 };
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ runColumns: ['velocityAtDeployment'] }));
  render(<SimHistory runs={[{ ...saved, id: 'legacy', importedSummary: true, lastDeploymentGroundSpeed: undefined },
    { ...saved, id: 'import', importedSummary: true, lastDeploymentGroundSpeed: 35, storedDeploymentBasis: undefined }, saved]} onRunsChange={() => {}} />);
  openTable();
  const column = [...host.querySelectorAll('th')].findIndex(h => h.textContent?.startsWith('First deployment speed'));
  expect(column).toBeGreaterThan(0);
  const cells = [...host.querySelectorAll('tbody tr')].map(r => r.children[column]?.textContent);
  expect(cells).toEqual(['25.0 (imported, basis and device unknown)', '25.0 (imported, first-opening airspeed)', '25.0']);
});

it('S7a-1 Saved simulations reports that an all-unlit Launch did not ignite', () => {
  const saved: SimRun = { ...run(), delayS: 7, batchMounts: [
    { mountId: 'a', mountName: 'A', role: 'candidate', motor: 'E20', count: 1, ignition: 'never' },
  ] };
  render(<SimHistory runs={[saved]} onRunsChange={() => {}} />);
  openTable();
  const column = [...host.querySelectorAll('th')].findIndex(h => h.textContent === 'Delay');
  expect(column).toBeGreaterThan(0);
  expect(host.querySelector('tbody tr')?.children[column]?.textContent).toBe('Did not ignite');
});

it.each([
  [{ batch: true, batchLoadoutUnavailable: true }, 'Per-mount delays unavailable'],
  [{ completeMotorCount: true }, 'Delay unavailable'],
  [{ completeMotorCount: true, launchAllUnlit: true }, 'Did not ignite'],
] as const)('S7a-11 a missing loadout cannot establish a displayed flown delay (%j)', (evidence, disclosure) => {
  const delayResolution = testResolution([['a', testMotor(false, 7)]], [7]);
  render(<SimRunDetails run={{ ...run(), ...evidence, delayS: 7, delayResolution }} />);
  expect(host.textContent).toContain(disclosure);
  expect(host.querySelector('[aria-label="Per-mount ejection delays"]')).toBeNull();
});

it('N058 persists the summary chooser, keeps default columns and blanks old unknown values', () => {
  render(<SimHistory runs={[{ ...run(), landingDistanceM: undefined }]} onRunsChange={() => {}} />);
  openTable();
  expect(Array.from(host.querySelectorAll('th')).some(t => t.textContent?.startsWith('Max V (m/s'))).toBe(true);
  const checkbox = host.querySelector<HTMLInputElement>('input[aria-label="Show Landing drift"]');
  expect(checkbox).not.toBeNull();
  act(() => checkbox!.click());
  const headers = Array.from(host.querySelectorAll('th')).map(t => t.textContent);
  const index = headers.findIndex(t => t?.startsWith('Landing drift (m'));
  expect(index).toBeGreaterThan(0);
  expect(host.querySelectorAll('tbody tr')[0]!.children[index]!.textContent).toBe('');
  expect(JSON.parse(localStorage.getItem('online-openrocket.prefs.v1')!).runColumns).toContain('landingDistanceM');
  act(() => root.unmount());
  root = createRoot(host);
  render(<SimHistory runs={[run()]} onRunsChange={() => {}} />);
  openTable();
  expect(host.querySelector<HTMLInputElement>('input[aria-label="Show Landing drift"]')!.checked).toBe(true);
  act(() => Array.from(host.querySelectorAll('button')).find(b => b.textContent === 'Default columns')!.click());
  expect(Array.from(host.querySelectorAll('th')).some(t => t.textContent?.startsWith('Landing drift'))).toBe(false);
});

it.each([
  ['maxQ', 'Max dynamic pressure'], ['maxQAlpha', 'Max q·α'],
  ['maxQTime', 'Time at max Q'], ['maxQAltitude', 'Altitude at max Q'],
  ['maxQMach', 'Mach at max Q'], ['maxQAoa', 'Angle of attack at max Q'],
  ['maxQAlphaTime', 'Time at max q·α'], ['maxQAlphaAltitude', 'Altitude at max q·α'],
  ['maxQAlphaMach', 'Mach at max q·α'], ['maxQAlphaAoa', 'Angle of attack at max q·α'],
])('N058 qualifies selected ascent load column %s before values outside the collapsed chooser', (id, label) => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ runColumns: [id], units: { pressure: 'Pa' } }));
  const peak = { value: 50, time: 1, altitude: 10, mach: 1, aoa: 0.1 };
  render(<SimHistory runs={[{ ...run(), loads: { maxQ: peak, maxQAlpha: { ...peak, value: 5 } } },
    { ...run(), id: 'legacy', loads: undefined }]} onRunsChange={() => {}} />);
  openTable();
  const chooser = host.querySelector('details')!;
  expect(chooser.open).toBe(false);
  const table = host.querySelector('.motor-table')!;
  const notes = [...host.querySelectorAll('p')].filter(p => !p.closest('details'));
  const caveat = notes.find(p => p.textContent?.includes('Inputs to a structural check; no structural verdict.'));
  const window = notes.find(p => p.textContent === 'Launch through apogee, stopping before recovery deployment or tumbling.');
  expect(caveat).toBeDefined();
  expect(window).toBeDefined();
  expect(caveat!.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(window!.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const index = [...table.querySelectorAll('th')].findIndex(th => th.textContent?.startsWith(`${label} (ascent)`));
  expect(index).toBeGreaterThan(0);
  expect(host.querySelector<HTMLInputElement>(`input[aria-label="Show ${label} (ascent)"]`)).not.toBeNull();
  const rows = table.querySelectorAll('tbody tr');
  expect(rows[1]!.children[index]!.textContent).toBe('');
  if (id === 'maxQ') expect(rows[0]!.children[index]!.textContent).toBe('50.0');
  if (id === 'maxQAlpha') expect(rows[0]!.children[index]!.textContent).toBe('286');
  act(() => { chooser.open = true; });
  expect(caveat!.closest('details')).toBeNull();
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Default columns')!.click());
  expect(host.textContent).not.toContain('Inputs to a structural check; no structural verdict.');
  expect(host.textContent).not.toContain('Launch through apogee, stopping before recovery deployment or tumbling');
});

it('Dec21:S3c-b2 qualifies the history load window only when a displayed flight missed apogee', () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ runColumns: ['maxQ'] }));
  const complete = { ...run(), mainFlightEvents: { apogee: true, landing: true }, loads: { maxQ: null, maxQAlpha: null } };
  const partial = { ...complete, id: 'partial', mainFlightEvents: { apogee: false, landing: false },
    loads: { ...complete.loads, maxQ: { value: 50, time: 1, altitude: 10, mach: 1, aoa: 0.1 } } };
  render(<SimHistory runs={[complete, partial]} onRunsChange={() => {}} />);
  openTable();
  expect(host.textContent).toContain('For flights without a recorded apogee, the loads cover only the recorded part of the climb.');
  render(<SimHistory runs={[complete]} onRunsChange={() => {}} />);
  expect(host.textContent).not.toContain('recorded part of the climb');
});

it.each(['°', 'rad'])('uses preferred %s in the on-screen q·alpha header and value', angle => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ runColumns: ['maxQAlpha'], units: { angle } }));
  const peak = { value: 200, time: 1, altitude: 10, mach: 1, aoa: 0.1 };
  render(<SimHistory runs={[{ ...run(), loads: { maxQ: peak, maxQAlpha: peak } }]} onRunsChange={() => {}} />);
  openTable();
  const table = host.querySelector('.motor-table')!;
  const index = [...table.querySelectorAll('th')].findIndex(th => th.textContent?.startsWith('Max q·α (ascent)'));
  expect.soft(table.querySelectorAll('th')[index]!.textContent).toMatch(new RegExp(`·${angle}\\)$`));
  expect(table.querySelector('tbody tr')!.children[index]!.textContent).toBe(angle === '°' ? '115' : '2.00');
});

it('shows frozen batch loadout without an unrecorded-configuration tooltip', () => {
  const saved = { ...run(), batch: true, batchMounts: [
    { mountId: 'a', mountName: 'MMT 1', role: 'candidate' as const, motor: 'M1780NT', count: 1 },
    { mountId: 'b', mountName: 'MMT 2', role: 'kept' as const, motor: 'K1499N', count: 1 },
  ] };
  delete saved.flightConfig;
  render(<SimHistory runs={[saved]} onRunsChange={() => {}} />);
  openTable();
  const cell = host.querySelector('tbody tr')!.querySelectorAll('td')[2]!;
  expect(cell.textContent).toBe('Batch · M1780NT in MMT 1; K1499N in MMT 2');
  expect(cell.title).toBe('');
  render(<SimRunDetails run={saved} />);
  expect(host.textContent).toContain('Batch · Flew: M1780NT in MMT 1; K1499N in MMT 2');
});

it('W1B r4 names the candidate delay beside the kept motor in Saved simulations', () => {
  const delayResolution = testResolution([['a', testMotor()], ['b', testMotor()]], [5, 3]);
  const saved: SimRun = { ...run(), batch: true, delayS: 5, optimumDelayS: 5, delayResolution, batchMounts: [
    { mountId: 'a', mountName: 'Core', role: 'candidate', motor: 'Candidate motor', count: 1 },
    { mountId: 'b', mountName: 'Outboard', role: 'kept', motor: 'Kept motor', count: 1 },
  ] };
  render(<SimHistory runs={[saved]} onRunsChange={() => {}} />);
  openTable();
  const table = host.querySelector('.motor-table')!;
  const headers = [...table.querySelectorAll('thead th')].map(th => th.textContent);
  const cells = table.querySelector('tbody tr')!.children;
  expect(cells[headers.indexOf('Configuration')]?.textContent).toContain('Kept motor in Outboard');
  expect(cells[headers.indexOf('Delay')]?.textContent).toBe('Core: 5s');
  expect(cells[headers.findIndex(header => header?.includes('Opt. delay'))]?.textContent).toBe('Core: 5.0s');
});

it('RES-1 shows configuration and provenance status separately from Safe, lazily', () => {
  const r = { ...run(), flightConfig: 'Club', batch: true, designKey: 'old' };
  render(<SimHistory runs={[r, { ...run(), id: 'old', conditionsKey: undefined, aeroModel: undefined, rogersKbf: undefined }]} onRunsChange={() => {}}
    provenance={{ designKey: 'new' } as DesignMatchKey} />);
  expect(host.querySelector('tbody')).toBeNull();
  openTable();
  const headers = [...host.querySelectorAll('th')].map(h => h.textContent);
  expect(headers.slice(0, 3)).toEqual(['Rocket', 'Motor', 'Configuration']);
  expect(headers[headers.indexOf('Safe') + 1]).toBe('Status');
  const cells = host.querySelector('tbody tr')!.querySelectorAll('td');
  expect(cells[2]!.textContent).toBe('Batch · Club');
  expect(cells[headers.indexOf('Status')]!.textContent).toBe('Changed');
  expect(cells[headers.indexOf('Status')]!.title).toContain('the design');
  const legacy = host.querySelectorAll('tbody tr')[1]!.querySelectorAll('td');
  expect(legacy[2]!.title).toBe('Not recorded');
  expect(legacy[headers.indexOf('Status')]!.textContent).toBe('Unknown');
});

it('RES-1 reports frozen override counts under the selected flight heading', () => {
  const tuple = { deployEvent: 'ejection', deployAltitude: 0, deployDelay: 0 };
  render(<SimRunDetails run={{ ...run(), flightConfig: '[F67C-9]', flightOverrides: ['Main', 'Backup'].map(partName => ({
    family: 'recovery', kind: 'parachute', partName, flies: tuple,
    own: { ...tuple, deployEvent: 'apogee' },
  })) }} />);
  expect(host.textContent).toContain('Flown in “[F67C-9]” · overrides: 2 parachutes at Motor ejection charge');
  render(<SimRunDetails run={run()} />);
  expect(host.textContent).toContain('Configuration not recorded');
});

it.each(['Hybrid', 'none'])('RES-1b treats stored imported simulation name %s as unrecorded configuration', flightConfig => {
  for (const flightConfigId of [undefined, 'unmatched']) {
    const imported = { ...run(), importedSummary: true, flightConfig, flightConfigId };
    render(<SimRunDetails run={imported} />);
    expect(host.textContent).toContain('Configuration not recorded');
    expect(host.textContent).not.toContain('Flown with no configuration');
    render(<SimHistory runs={[imported]} onRunsChange={() => {}} />);
    openTable();
    const cell = host.querySelector('tbody tr')!.querySelectorAll('td')[2]!;
    expect(cell.textContent).toBe('—');
    expect(cell.title).toBe('Not recorded');
  }
});

it('RES-1 compares 500 runs only on expansion or provenance change', () => {
  let reads = 0;
  const runs = Array.from({ length: 500 }, (_, i) => Object.defineProperty({ ...run(), id: String(i) }, 'designKey', {
    get: () => { reads++; return 'old'; },
  }));
  const provenance = { designKey: 'new' } as DesignMatchKey;
  const show = () => render(<SimHistory runs={runs} provenance={provenance} onRunsChange={() => {}} />);
  show();
  expect(reads).toBe(0);
  openTable();
  expect(reads).toBeGreaterThanOrEqual(500);
  const afterExpansion = reads;
  show();
  expect(reads).toBe(afterExpansion);
  render(<SimHistory runs={runs} provenance={{ ...provenance }} onRunsChange={() => {}} />);
  expect(reads).toBeGreaterThan(afterExpansion);
});

beforeEach(() => {
  localStorage.clear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('SimRunDetails — where the raw flight data went', () => {
  it.each(['bad', true, {}])('S3b-3 hides an unreadable stored landing bearing (%j)', landingBearingDeg => {
    localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([{ ...run(), landingDistanceM: 100, landingBearingDeg }]));
    render(<SimRunDetails run={loadRuns()[0]!} />);
    act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
    expect(host.textContent).toContain('Landing distance from pad');
    expect(host.textContent).not.toContain('Landing bearing');
    expect(host.textContent).not.toContain('NaN');
  });
  it.each([null, undefined, '5', {}, NaN, Infinity])('storage hardening: renders unavailable deployment time (%j)', (time) => {
    const deployment = { device: 'Main', time, altitude: 200, velocityAtDeployment: 35,
      descentRate: 5, groundSpeed: 5, isLanding: true, descentOk: true };
    localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
      { ...run(), deployments: [deployment, { ...deployment, device: 'Drogue', time: 6 }] },
    ]));
    render(<SimRunDetails run={loadRuns()[0]!} />);
    const rows = [...host.querySelectorAll('tr')];
    const main = rows.find((tr) => tr.cells[0]?.textContent === 'Main (landing)');
    const drogue = rows.find((tr) => tr.cells[0]?.textContent === 'Drogue (landing)');
    expect(main?.cells[1]?.textContent).toBe('—');
    expect(drogue?.cells[1]?.textContent).toBe('6.0 s');
    expect(main?.textContent).toContain('hard opening');
  });

  it.each([null, undefined, '5', {}, NaN, Infinity])('renders unavailable deployment altitude and ground speed without coercion (%j)', (value) => {
    const format = vi.spyOn(units, 'fmtSi');
    const deployment = { device: 'Main', time: 6, altitude: value, velocityAtDeployment: 35,
      descentRate: 5, groundSpeed: value, isLanding: true, descentOk: true };
    localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
      { ...run(), deployments: [deployment, { ...deployment, device: 'Drogue', altitude: 200, groundSpeed: 5 },
        { ...deployment, device: 'Zero', altitude: 0, groundSpeed: 0 }] },
    ]));
    const stored = loadRuns()[0]!;
    // JSON normalizes NaN/Infinity to null; also exercise the raw values directly.
    for (const current of [stored, { ...stored, deployments: [deployment, ...stored.deployments!.slice(1)] } as SimRun]) {
      format.mockClear();
      render(<SimRunDetails run={current} />);
      // Invalid measurements must be rejected by the reader before formatting.
      expect(format.mock.calls.every(([, , si]) => typeof si === 'number' && Number.isFinite(si))).toBe(true);
      const rows = [...host.querySelectorAll('tr')];
      const main = rows.find((tr) => tr.cells[0]?.textContent === 'Main (landing)')!;
      const drogue = rows.find((tr) => tr.cells[0]?.textContent === 'Drogue (landing)')!;
      const zero = rows.find((tr) => tr.cells[0]?.textContent === 'Zero (landing)')!;
      expect(main.cells[2]?.textContent).toBe('\u2014');
      expect(main.cells[6]?.textContent).toBe('\u2014');
      expect(drogue.cells[2]?.textContent).toBe(fmtSi('distance', 'm', 200));
      expect(drogue.cells[6]?.textContent).toBe(fmtSi('velocity', 'm/s', 5));
      expect(zero.cells[2]?.textContent).toBe(fmtSi('distance', 'm', 0));
      expect(zero.cells[6]?.textContent).toBe(fmtSi('velocity', 'm/s', 0));
    }
  });

  it.each([null, undefined, '5', {}, NaN, Infinity])('renders unavailable deployment speeds without coercion (%j)', (speed) => {
    const deployment = { device: 'Main', time: 6, altitude: 200, velocityAtDeployment: speed,
      descentRate: speed, groundSpeed: 5, isLanding: true, descentOk: true };
    localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
      { ...run(), velocityAtDeployment: speed, deployments: [deployment,
        { ...deployment, device: 'Drogue', velocityAtDeployment: 35, descentRate: 5 }] },
    ]));
    render(<SimRunDetails run={loadRuns()[0]!} />);
    const rows = [...host.querySelectorAll('tr')];
    const main = rows.find((tr) => tr.cells[0]?.textContent === 'Main (landing)')!;
    const drogue = rows.find((tr) => tr.cells[0]?.textContent === 'Drogue (landing)')!;
    expect(main.cells[3]?.textContent).toBe('\u2014');
    expect(main.cells[5]?.textContent).toBe('\u2014');
    expect(drogue.cells[3]?.textContent).not.toBe('\u2014');
    expect(drogue.cells[5]?.textContent).not.toBe('\u2014');
    expect(main.textContent).toContain('not measured');
    render(<SimRunDetails run={{ ...loadRuns()[0]!, deployments: [] }} />);
    act(() => { [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Show all details'))!.click(); });
    const scalar = [...host.querySelectorAll('tr')].find((tr) => tr.cells[0]?.textContent === 'Velocity at deployment')!;
    expect(scalar.cells[1]?.textContent).toContain('\u2014');
  });

  it('reports guide travel and physical rail beside exit speed, without changing the safety check', () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { length: 'ft', velocity: 'm/s' } }));
    const r = run();
    r.railProfile = { segments: [[0, 20, 0, 2]], railM: 4, offsetM: 0.5, allowance: true, guideKind: 'buttons', thrustEnded: false };
    render(<SimRunDetails run={r} />);
    act(() => { [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Show all details'))!.click(); });
    const exit = [...host.querySelectorAll('tr')].find((tr) => tr.textContent?.includes('Velocity at launch guide exit'))!;
    expect(exit.nextElementSibling?.textContent).toBe('Rail neededReaches 15 m/s (49 ft/s) after 4.921 ft (1500 mm) of travel, measured from the bottom edge of the second rail button up from the tail on the line the rail runs through (the upper button on a two-button rocket) (6.562 ft [2000 mm] of rail if the tail sits at the bottom of the rail). At the pad, measure the usable rail from that button edge to the end of the rail.');
    expect(r.safeLiftoffSpeed).toBe(true);
    render(<SimRunDetails run={{ ...r, launchGuideReason: 'lug', railProfile: { ...r.railProfile, guideKind: undefined } }} />);
    expect(host.textContent).toContain('measured from the bottom of the lowest launch lug');
    expect(host.textContent).not.toContain('re-launch to identify');
    render(<SimRunDetails run={{ ...r, railProfile: undefined }} />);
    expect(host.textContent).not.toContain('Rail needed');
  });
  it('shows an imported model and blend band without inventing a delay, execution time or safety pass', () => {
    const imported = importedSummaryRuns({ name: 'Imported', storedSimulations: [{ name: 'Hybrid', configId: null,
      data: { maxAltitude: 123, groundHitVelocity: 13, deploymentVelocity: 1, optimumDelay: 5, aeroModel: 'hybrid', rogersKbf: true, hybridBand: [0.7, 1.4] } }] })[0]!;
    render(<SimRunDetails run={imported} />);
    act(() => { [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show all details')!.click(); });
    expect(host.textContent).toContain('Configuration not recorded');
    expect(host.textContent).toContain('Hybrid (experimental)');
    expect(host.textContent).toContain('Mach 0.7–1.4');
    expect(host.textContent).toContain('unknown delay');
    expect(host.textContent).toContain('Unknown motor');
    const cell = (label: string) => [...host.querySelectorAll('tr')]
      .find((r) => r.querySelector('th[scope="row"]')?.textContent === label)!.cells[1]!.textContent;
    expect(cell('Landing descent rate')).toMatch(/^—/);
    expect(cell('Ground-hit speed')).toMatch(/^13\.0/);
    expect(cell('Wind average')).toMatch(/^—/);
    expect(cell('Safe deployment')).toMatch(/^—/);
    expect(host.textContent).toContain('Flown at an unknown time');
    expect(host.textContent).toContain('This is a summary saved in the file.');
    expect(host.textContent).toContain('The original flight data series is not in it');
    expect(host.textContent).toContain('Pressing Launch re-flies the design on the current settings');
    expect(host.textContent).not.toContain('Re-fly this design to download its raw flight data');
    expect(host.textContent).not.toContain('NaN');
    for (const label of ['Winds aloft', 'Motors', 'Execution time', 'Motor diameter']) {
      const row = [...host.querySelectorAll('tr')].find((r) => r.querySelector('th[scope="row"]')?.textContent === label)!;
      expect(row.cells[1]!.textContent).toBe('—');
    }
    render(<SimHistory runs={[imported]} onRunsChange={() => {}} />);
    openTable();
    const row = host.querySelector('tbody tr')!;
    expect(row.textContent).not.toContain('✓');
    expect(row.querySelectorAll('td')[2]!.textContent).toBe('—');
    expect(row.querySelectorAll('td')[2]!.title).toBe('Not recorded');
    expect(row.querySelectorAll('td')[3]!.textContent).toBe('—'); // Delay
    expect(row.querySelectorAll('td')[8]!.querySelector('[aria-hidden="true"]')?.textContent).toBe('—'); // Safe
    expect(row.querySelectorAll('td')[10]!.textContent).toBe('—'); // Winds aloft
  });
  it('points down to the plots when this flight’s series are in memory', () => {
    render(<SimRunDetails run={run()} hasSeries />);
    expect(host.querySelector('.download-caption')?.textContent)
      .toBe('Raw per-timestep flight data downloads under Flight plots, below.');
  });

  it('says the true thing for a stored run with no series', () => {
    // The old behaviour was worse than silence: the two buttons simply
    // disappeared, leaving only the Saved-simulations XLSX — which produces
    // the run table, not flight data.
    render(<SimRunDetails run={run()} />);
    expect(host.querySelector('.download-caption')?.textContent)
      .toBe('Re-fly this design to download its raw flight data — time series aren’t saved with run history.');
  });

  it('never carries flight-data buttons of its own any more', () => {
    render(<SimRunDetails run={run()} hasSeries />);
    const labels = Array.from(host.querySelectorAll('button')).map((b) => b.textContent ?? '');
    expect(labels.some((l) => l.includes('Flight data'))).toBe(false);
    expect(labels.some((l) => l.includes('xlsx'))).toBe(false);
  });
});

describe('SimRunDetails — the Motors row (audit 2026-09-22, row 351)', () => {
  const motorsCell = () => Array.from(host.querySelectorAll('tr'))
    .find((tr) => tr.querySelector('.simdet-label')?.textContent === 'Motors')
    ?.cells[1]?.textContent;
  const showAll = () => {
    const btn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Show all details')!;
    act(() => { btn.click(); });
  };

  it('counts every motor firing together without calling it a cluster — three pods are not one', () => {
    // The stored count takes in pod sets and strap-on rings now, so a design
    // with one motor in each of three pods used to read "3 (cluster)".
    render(<SimRunDetails run={{ ...run(), motorCount: 3 }} />);
    showAll();
    expect(motorsCell()).toBe('3 (scope unknown)');
    render(<SimRunDetails run={{ ...run(), motorCount: 1 }} />);
    expect(motorsCell()).toBe('1 (scope unknown)');
  });

  it('r2 distinguishes an unavailable Launch breakdown from malformed Batch targets', () => {
    render(<SimRunDetails run={{ ...run(), motorCount: 65, completeMotorCount: true }} />);
    showAll();
    expect(motorsCell()).toBe('65 installed in complete flight');
    const malformed = { ...run(), batch: true, batchTargetMountIds: 'a,b', motorCount: 4 } as unknown as SimRun;
    render(<SimRunDetails run={malformed} />);
    expect(motorsCell()).toBe('4 in candidate group');
  });

  it.each([
    { breakdown: 'valid', mountName: 'Sustainer', attribution: 'Estes C6 in Sustainer', completeMotorCount: true },
    { breakdown: 'legacy valid', mountName: 'Sustainer', attribution: 'Estes C6 in Sustainer', completeMotorCount: undefined },
    { breakdown: 'rejected', mountName: 'x'.repeat(1025), attribution: 'C6 (Estes) · mount unavailable', completeMotorCount: true },
  ] as const)('W1F r3 attributes multi-mount Launch details with a $breakdown breakdown', ({ mountName, attribution, completeMotorCount }) => {
    const launch = { ...run(), motor: 'C6', manufacturer: 'Estes', motorDiameterMm: 18, motorCount: 2, completeMotorCount, batchMounts: [
      { mountId: 'a', mountName, motor: 'Estes C6', role: 'candidate', count: 1 },
      { mountId: 'b', mountName: 'Booster', motor: 'AeroTech G40W', role: 'kept', count: 1 },
    ] } as SimRun;
    render(<SimRunDetails run={launch} />);
    showAll();
    const reported = [...host.querySelectorAll('tr')].find(r => r.cells[0]?.textContent === 'Reported motor');
    expect(reported?.cells[1]?.textContent).toBe(attribution);
    expect(reported?.nextElementSibling?.querySelector('th[scope="row"]')?.textContent).toBe('Motor diameter');
    expect(motorsCell()).toBe('2 installed in complete flight');
  });

  it.each([undefined, true] as const)('uses the same catalogue attribution for a Launch with peers and no mount breakdown (count stamp %s)', completeMotorCount => {
    const launch = { ...run(), motor: 'C6', manufacturer: 'Estes', motorDiameterMm: 18,
      motorCount: 2, boosterMotors: ['G40W'], completeMotorCount };
    render(<SimRunDetails run={launch} />);
    showAll();
    const reported = [...host.querySelectorAll('tr')].find(r => r.cells[0]?.textContent === 'Reported motor');
    expect(reported?.cells[1]?.textContent).toBe('C6 (Estes) · mount unavailable');
    const labels = [...host.querySelectorAll('.simdet-label')].map(r => r.textContent);
    for (const label of ['Motor diameter', 'Manufacturer', 'Motor type', 'Propellant', 'Motor case']) {
      expect(labels).toContain(label);
      expect(labels).not.toContain(`${label} (reported motor)`);
    }
  });

  it('Round 2 reports multi-mount candidate counts as installed motors', () => {
    render(<SimRunDetails run={{ ...run(), batch: true, batchTargetMountIds: ['a', 'b'], motorCount: 4, batchMounts: [
      { mountId: 'a', mountName: 'A', motor: 'E20', role: 'candidate', count: 2 },
      { mountId: 'b', mountName: 'B', motor: 'E20', role: 'candidate', count: 2, ignition: 'never' },
    ] }} />);
    showAll();
    expect(motorsCell()).toBe('4 installed in candidate mounts');
  });

  it('S7f-1 gives the total scope on a saved v0.200 mixed cluster', () => {
    render(<SimRunDetails run={{ ...run(), batch: true, motorCount: 4, motorConfig: 'mixed 2+2', batchMounts: [
      { mountId: 'a', mountName: 'Pair A', motor: 'E20', role: 'candidate', count: 2 },
      { mountId: 'b', mountName: 'Pair B', motor: 'E22', role: 'candidate', count: 2 },
      { mountId: 'core', mountName: 'Core', motor: 'G80', role: 'kept', count: 1 },
    ] }} />);
    showAll();
    expect(motorsCell()).toBe('4 in all candidate groups');
  });

  it('S13b-g7 uses the candidate-group label when target IDs repeat', () => {
    render(<SimRunDetails run={{ ...run(), batch: true, batchTargetMountIds: ['a', 'a'], motorCount: 2 }} />);
    showAll();
    expect(motorsCell()).toBe('2 in candidate group');
  });
});

describe('SimRunDetails — the landing bearing (audit 2026-09-30)', () => {
  it('names 331° NW, where the weather dialog names the same bearing NNW, on purpose', () => {
    // Two compass helpers: a landing bearing is a direction to walk out to,
    // named to the nearest 45° (SimResults' compassPoint8), and a wind
    // direction is named to the nearest 22.5° (openMeteo's compassPoint), as
    // weather sources name it. Folding one into the other changes what a user
    // reads on one of the two screens, so it fails here first.
    render(<SimRunDetails run={{ ...run(), landingDistanceM: 120, landingBearingDeg: 331, windAvg: 0 }} />);
    const btn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Show all details')!;
    act(() => { btn.click(); });
    const bearing = Array.from(host.querySelectorAll('tr'))
      .find((tr) => tr.querySelector('.simdet-label')?.textContent === 'Landing bearing')
      ?.cells[1]?.textContent;
    expect(bearing).toBe('331° (NW)');
    expect(compassPoint(331)).toBe('NNW');
  });
});

describe('SimRunDetails — comment levels stay on their own comments (audit 2026-09-22)', () => {
  const lines = () => [...host.querySelectorAll('p.simdet-comments')]
    .map((p) => ({ text: p.textContent ?? '', red: p.classList.contains('stability-bad') }));

  it('colours each comment by its own level', () => {
    render(<SimRunDetails run={{
      ...run(),
      comments: 'Descent under Drogue / 36in is fast. | Flown delay 6s vs optimal 4.0s. | Static margin 0.40 cal — under-stable.',
      commentLevels: ['warning', 'info', 'warning'],
    }} />);
    expect(lines().filter((l) => l.red).map((l) => l.text)).toEqual([
      '⚠ Descent under Drogue / 36in is fast.', '⚠ Static margin 0.40 cal — under-stable.',
    ]);
  });

  it('a stored run whose device name split its comments renders plain, not shifted', () => {
    // Saved before the fix: the drogue's name carried the separator, so four
    // pieces for three levels. Indexed anyway, the delay line took the
    // under-stable warning's red and the warning itself went plain.
    render(<SimRunDetails run={{
      ...run(),
      comments: 'Descent under Drogue | 36in is fast. | Flown delay 6s vs optimal 4.0s. | Static margin 0.40 cal — under-stable.',
      commentLevels: ['warning', 'info', 'warning'],
    }} />);
    const got = lines().filter((l) => /Drogue|36in|Flown delay|Static margin/.test(l.text));
    expect(got).toHaveLength(4);
    expect(got.filter((l) => l.red)).toEqual([]);
  });
});

describe('SimRunDetails — the report carries its own provenance (v0.101)', () => {
  // This panel is what people screenshot and forward, and it used to show no
  // timestamp at all. Two investigations on 2026-09-03 turned on "is this
  // report stale?" — a question nothing on screen could answer.
  const whenOf = () => host.querySelector('.simdet-when')?.textContent ?? '';

  it.each(['complete', 'missing model', 'missing Kbf', 'missing both'])(
    'only claims a match with complete model provenance: %s', (evidence) => {
      const assigned: [string, MountMotor][] = [['m', {
        spec: { designation: 'C6', ejectionDelay: 5 }, meta: {},
        ignition: { event: 'automatic', delay: 0 },
      } as MountMotor]];
      const key: DesignMatchKey = {
        designKey: 'd', motorSetKey: 'm', motorDataKey: 'data', conditionsKey: 'c',
        delayMounts: delayMountsOf(assigned),
        aeroMode: 'classic', effectiveKbf: true, autoSupersonic: false,
      };
      const r: SimRun = { ...run(), ...key,
        delayResolution: testResolution(assigned, [5]),
        aeroModel: evidence === 'missing model' || evidence === 'missing both' ? undefined : 'classic',
        rogersKbf: evidence === 'missing Kbf' || evidence === 'missing both' ? undefined : true,
      };
      render(<SimRunDetails run={r} changedSince={changedSinceRun(r, key)} />);
      expect(whenOf().includes('matches the design as it stands')).toBe(evidence === 'complete');
      expect(whenOf()).not.toContain('changed since');
      render(<SimHistory runs={[r]} provenance={key} onRunsChange={() => {}} />);
      openTable();
      const headers = [...host.querySelectorAll('th')].map(h => h.textContent);
      const status = host.querySelector('tbody tr')!.querySelectorAll('td')[headers.indexOf('Status')]!.textContent;
      expect(status).toBe(evidence === 'complete' ? 'Current' : 'Unknown');
    },
  );

  it('always says when the flight was flown, in prose', () => {
    const r = run();
    render(<SimRunDetails run={r} hasSeries />);
    // "Flown at 4:58 PM" — the preposition belongs to the sentence, and the
    // seconds do not: nobody tells two flights apart by the eleventh second.
    expect(whenOf()).toContain('Flown today at ');
    expect(whenOf()).toContain(formatRunWhenProse(r.when));
  });

  it('says so plainly when the run still matches the design', () => {
    render(<SimRunDetails run={run()} hasSeries changedSince={[]} />);
    expect(host.querySelector('.simdet-when')?.textContent).toContain('matches the design as it stands');
    expect(host.querySelector('.simdet-when-stale')).toBeNull();
  });

  it('NAMES what changed, and marks itself stale, when the design has moved on', () => {
    render(<SimRunDetails run={run()} changedSince={['the design', 'the motor']} />);
    const el = host.querySelector('.simdet-when');
    expect(el?.textContent).toContain('the design and the motor changed since');
    // Coloured only in the stale case — a current report must not nag.
    expect(el?.className).toContain('simdet-when-stale');
  });

  it('claims nothing when it cannot be told (a run stored before the keys existed)', () => {
    render(<SimRunDetails run={run()} hasSeries />);
    const text = host.querySelector('.simdet-when')?.textContent ?? '';
    expect(text).toContain('Flown');
    expect(text).not.toContain('changed since');
    expect(text).not.toContain('matches the design');
  });
});

/**
 * A deployment row as run history stored it BEFORE v0.099 (2026-09-03): no
 * `cd`, `cdNominal`, `diameter` or `spillHoleDiameter` key at all — they did
 * not exist yet — and, before v0.100, no `groundSpeed` either. `loadRuns`
 * revives rows as it finds them, so every tester run with a recovery device
 * stored from 2026-08-21 to 2026-09-03 reaches the report in this shape.
 */
const preV099Deployment = {
  device: 'Parachute', time: 7.0, altitude: 331.0, velocityAtDeployment: 4.2,
  descentRate: 3.4, isLanding: true, openingOk: true, descentOk: true,
} as unknown as DeploymentReport;

describe('S3b-1 drogue descent tiers', () => {
  for (const booster of [false, true]) {
    it.each([[60, 'stability-good', '✓'], [70, 'stability-good', '✓'], [75, 'stability-warn', '△'],
      [90, 'stability-warn', '△'], [95, 'stability-bad', '⚠']] as const)(
      `${booster ? 'booster' : 'sustainer'} drogue at %s ft/s`, (fps, cls, glyph) => {
        const saved = run();
        const d = { ...preV099Deployment, device: 'Drogue', isLanding: false,
          descentRate: fps * 3048 / 10000, descentOk: fps <= 70 };
        if (booster) saved.branches = [{ name: 'Booster', apogee: 100, tumbles: false,
          deployments: [d], landingRate: 18 * 0.3048, safeLandingRate: true }];
        else saved.deployments = [d];
        render(<SimRunDetails run={saved} />);
        const row = [...host.querySelectorAll('.motor-table tbody tr')].find(tr => tr.firstElementChild?.textContent === 'Drogue')!;
        expect(row.lastElementChild?.className).toBe(cls);
        if (fps === 75 || fps === 90) expect(row.children[5]?.className).toBe('stability-warn');
        render(<SimHistory runs={[saved]} onRunsChange={() => {}} />);
        openTable();
        const cell = host.querySelector('tr.motor-row td.stability-good, tr.motor-row td.stability-warn, tr.motor-row td.stability-bad')!;
        expect(cell.className).toBe(cls);
        expect(cell.querySelector('[aria-hidden="true"]')?.textContent).toBe(glyph);
      });
  }
});

it.each([{ cd: '0.8' }, { cd: 0.7, cdNominal: '0.8', spillHoleDiameter: 0.1 },
  { cd: 0.7, cdNominal: 0.8, spillHoleDiameter: '0.1' }])('S3b-2 renders corrupt coefficient evidence without throwing: %j', fields => {
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([{ ...run(),
    deployments: [{ ...preV099Deployment, ...fields }] }]));
  expect(() => render(<SimRunDetails run={loadRuns()[0]!} />)).not.toThrow();
  expect(host.querySelector('.motor-table tbody tr')?.children[4]?.textContent).toBe(fields.cd === '0.8' ? '—' : '0.70');
});

it('S3b-3 names every Safe verdict for assistive technology', () => {
  const passed = run();
  const failed = { ...passed, id: 'failed', safeLandingRate: false };
  const caution = { ...passed, id: 'caution', launchStaticMarginCal: 6 };
  const short = { ...passed, id: 'short', launchStaticMarginCal: 0.85, stabilityFloorCal: 0.67 };
  const unknown = { ...passed, id: 'unknown', importedSummary: true };
  render(<SimHistory runs={[passed, failed, caution, short, unknown]} onRunsChange={() => {}} />);
  openTable();
  const rows = [...host.querySelectorAll('tr.motor-row')];
  expect(rows.map(row => row.querySelector('.sr-only')?.textContent)).toEqual([
    'Passed checks', 'Failed checks', 'Caution', 'Caution', 'Checks unavailable',
  ]);
  expect(rows[3]!.querySelector('td.stability-warn')?.textContent).toContain('short-rocket caution');
  expect(rows.every(row => row.querySelector('span[aria-hidden="true"]'))).toBe(true);
});

it('S7a-b4 reports unreadable warnings without hiding established failures or cautions', () => {
  const simWarnings = [{ key: 'ASYMMETRIC_THRUST_DANGER', message: 17 }];
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
    { ...run(), simWarnings },
    { ...run(), id: 'failed', simWarnings, safeLandingRate: false },
    { ...run(), id: 'caution', simWarnings, launchStaticMarginCal: 6 },
  ]));
  const runs = loadRuns();
  expect(runs[0]?.simWarnings?.map(w => w.key)).toEqual(['StoredWarningsUnavailable']);
  render(<SimHistory runs={runs} onRunsChange={() => {}} />);
  openTable();
  expect([...host.querySelectorAll('tr.motor-row .sr-only')].map(el => el.textContent)).toEqual([
    'Checks unavailable', 'Failed checks (some checks unavailable)', 'Caution (some checks unavailable)',
  ]);
});

it('S7f-2 spells out a stopped climb in the Apogee cell', () => {
  const incomplete = { ...run(), id: 'incomplete', mainFlightEvents: { apogee: false, landing: false } };
  render(<SimHistory runs={[incomplete, run()]} onRunsChange={() => {}} />);
  openTable();
  const headers = [...host.querySelectorAll('th')];
  const column = headers.findIndex(th => th.textContent?.startsWith('Apogee ('));
  const rows = [...host.querySelectorAll<HTMLTableRowElement>('tr.motor-row')];
  const value = rows[1]!.cells[column]?.textContent;
  expect(value).toBeTruthy();
  expect(rows[0]!.cells[column]?.textContent).toBe(`${value} (highest recorded, stopped before apogee)`);
});

describe('SimRunDetails — a run stored before v0.099 (audit 2026-09-22)', () => {
  // `flownCd` guarded `d.cd === null`, and an ABSENT key is undefined, so
  // `d.cd.toFixed(2)` threw during render. With no error boundary above the
  // Results column, clicking such a run in Saved simulations unmounted the
  // whole app to "Something went wrong".
  const cdCells = () => Array.from(host.querySelectorAll('.motor-table tbody tr'))
    .map((tr) => tr.querySelectorAll('td')[4]?.textContent);

  it('renders the main flight’s deployment table, with a dash for the coefficient it never recorded', () => {
    const r: SimRun = { ...run(), deployments: [preV099Deployment] };
    render(<SimRunDetails run={r} />);
    expect(cdCells()).toEqual(['—']);
  });

  it('renders a booster branch’s deployment table the same way', () => {
    const r: SimRun = {
      ...run(),
      deployments: [],
      branches: [{
        name: 'Booster', apogee: 120, tumbles: false,
        deployments: [preV099Deployment], landingRate: 5, safeLandingRate: true,
      }],
    };
    render(<SimRunDetails run={r} />);
    expect(cdCells()).toEqual(['—']);
  });

  it('explains a shared recovery device name in both deployment tables', () => {
    const deployment = { ...preV099Deployment, cd: null, cdUnavailableReason: 'shared-name' as const };
    const r: SimRun = {
      ...run(),
      deployments: [deployment],
      branches: [{
        name: 'Booster', apogee: 120, tumbles: false,
        deployments: [deployment], landingRate: 5, safeLandingRate: true,
      }],
    };
    render(<SimRunDetails run={r} />);
    expect(cdCells()).toEqual(['Unavailable (shared device name)', 'Unavailable (shared device name)']);
  });
});

describe('SimRunDetails — booster recovery weight', () => {
  it.each(['g', 'kg', 'oz', 'lb'])('shows each booster in the same %s format as the sustainer', (mass) => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { mass } }));
    const r = run();
    r.branches = [0.025, 0.060].map((recoveryMass, i) => ({
      name: `Booster ${i + 1}`, apogee: 120, tumbles: false,
      deployments: [preV099Deployment], landingRate: 5, safeLandingRate: true, recoveryMass,
    }));
    render(<SimRunDetails run={r} />);
    const rows = Array.from(host.querySelectorAll('p')).filter((p) => p.textContent?.includes('separate flight:'));
    for (const [i, b] of r.branches.entries()) {
      expect(rows[i]?.textContent).toContain(`recovery weight ${fmtSi('mass', mass, b.recoveryMass!)} `);
      expect(rows[i]?.querySelector<HTMLSelectElement>('select[aria-label="Mass unit"]')?.value).toBe(mass);
    }
    act(() => Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Show all details')?.click());
    const sustainer = Array.from(host.querySelectorAll('tr')).find((tr) => tr.textContent?.includes('Recovery weight (after burnout)'));
    expect(sustainer?.textContent).toContain(fmtSi('mass', mass, r.burnoutMass!));
  });

  it.each([null, undefined])('omits unavailable or legacy booster recovery weight (%s)', (recoveryMass) => {
    const r = run();
    r.branches = [{
      name: 'Booster', apogee: 120, tumbles: true,
      deployments: [], landingRate: 30, safeLandingRate: false, recoveryMass,
    }];
    render(<SimRunDetails run={r} />);
    const row = Array.from(host.querySelectorAll('p')).find((p) => p.textContent?.includes('separate flight:'));
    expect(row?.textContent).toContain('no recovery device (tumbles)');
    expect(row?.textContent).not.toContain('recovery weight');
    expect(row?.textContent).not.toMatch(/NaN|undefined/);
  });

  it('keeps a booster recovery weight when the run is saved and loaded', () => {
    const r = run();
    r.branches = [{
      name: 'Booster', apogee: 120, tumbles: false,
      deployments: [preV099Deployment], landingRate: 5, safeLandingRate: true, recoveryMass: 0.025,
    }];
    addRuns([r]);
    expect(loadRuns()[0]?.branches?.[0]?.recoveryMass).toBeCloseTo(0.025, 9);
  });

  it('preserves an inherited chute opening in Results and discards a malformed saved flag', () => {
    const r = run();
    const branch = { name: 'Booster', apogee: 120, tumbles: false, recoveryFitted: true,
      deployments: [], landingRate: 5, safeLandingRate: true };
    r.branches = [{ ...branch, openedBeforeSeparation: true },
      { ...branch, name: 'Old booster' },
      { ...branch, name: 'Malformed booster', openedBeforeSeparation: 'false' as unknown as true }];
    addRuns([r]);
    const saved = loadRuns()[0]!;
    expect(saved.branches?.map(b => b.openedBeforeSeparation)).toEqual([true, undefined, undefined]);
    render(<SimRunDetails run={saved} />);
    const rows = Array.from(host.querySelectorAll('p')).filter(p => p.textContent?.includes('separate flight:'));
    expect(rows[0]?.textContent).toContain('Recovery device opened before separation.');
    expect(rows[0]?.textContent).not.toContain('never opened');
    expect(rows[1]?.textContent).toContain('recovery device never opened');
  });
});

describe('SimHistory — the run table names its data', () => {
  it.each([undefined, '5', null, {}, Infinity])('storage hardening: draws unavailable stored optimum delay (%j)', (optimumDelayS) => {
    localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([{ ...run(), optimumDelayS }, run()]));
    render(<SimHistory runs={loadRuns()} onRunsChange={() => {}} />);
    openTable();
    const table = host.querySelector('table')!;
    const index = [...table.querySelectorAll('thead th')].findIndex((th) => th.textContent?.includes('Opt. delay'));
    expect(index).toBeGreaterThanOrEqual(0);
    const rows = table.querySelectorAll('tbody tr');
    expect(rows[0]!.querySelectorAll('td')[index]?.textContent).toBe('');
    expect(rows[1]!.querySelectorAll('td')[index]?.textContent).toBe('4.9s');
  });
  it('labels both exports as the run table, not as bare formats', () => {
    render(<SimHistory runs={[run()]} onRunsChange={() => {}} designName="Big Dog 4in" />);
    const labels = Array.from(host.querySelectorAll('button')).map((b) => b.textContent ?? '');
    expect(labels).toContain('⬇ Run table (.csv)');
    expect(labels).toContain('⬇ Run table (.xlsx)');
    expect(labels.some((l) => l.trim() === '⬇ CSV' || l.trim() === '⬇ XLSX')).toBe(false);
  });

  it('captions the group with what one row actually is', () => {
    render(<SimHistory runs={[run()]} onRunsChange={() => {}} designName="Big Dog 4in" />);
    expect(host.querySelector('.download-caption')?.textContent)
      .toBe('All saved runs — one row each, summary numbers only:');
  });

  it.each([
    ['one recorded rocket', ['Big Dog 4in', 'Big Dog 4in'], [undefined, 'first'], 'Big_Dog_4in'],
    ['one recorded design key', ['Big Dog 4in', 'Big Dog 4in'], ['first', 'first'], 'Big_Dog_4in'],
    ['multiple recorded rockets, the first row first', ['Big Dog 4in', 'Other rocket'], ['first', 'first'], 'Big_Dog_4in_and_1_more'],
    ['the open rocket among others', ['Big Dog 4in', 'Open rocket', 'Other rocket', 'Big Dog 4in'], ['first', 'second', 'first', 'first'], 'Open_rocket_and_2_more'],
    ['a rocket changed between flights', ['Big Dog 4in', 'Big Dog 4in', 'Big Dog 4in'], [undefined, 'first', 'second'], 'Big_Dog_4in'],
  ] as const)('S13a-9-5 names both exports for %s', async (_case, names, keys, stem) => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const saved: string[] = [];
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) {
      saved.push(this.download);
    };
    try {
      const runs = names.map((rocket, i) => ({ ...run(), rocket, id: String(i), designKey: keys[i] }));
      render(<SimHistory runs={runs} onRunsChange={() => {}} designName="Open rocket" />);
      const byLabel = (t: string) => Array.from(host.querySelectorAll('button'))
        .find((b) => (b.textContent ?? '') === t) as HTMLButtonElement;
      await at1641(() => {
        act(() => { byLabel('⬇ Run table (.csv)').click(); });
        act(() => { byLabel('⬇ Run table (.xlsx)').click(); });
      });
    } finally {
      HTMLAnchorElement.prototype.click = origClick;
    }
    expect(saved).toEqual([`${stem}-run-table-2026-12-27_1641.csv`, `${stem}-run-table-2026-12-27_1641.xlsx`]);
  });

  it('offers Show charts only for a run the current design could reproduce', () => {
    const r = run();
    const shown: string[] = [];
    render(<SimHistory
      runs={[r]} onRunsChange={() => {}} designName="Big Dog 4in"
      canShowCharts={() => true}
      hasChartsFor={() => false}
      onShowCharts={(x) => shown.push(x.id)}
    />);
    openTable();
    const btn = Array.from(host.querySelectorAll('button'))
      .find((b) => (b.textContent ?? '').includes('Charts')) as HTMLButtonElement;
    expect(btn).toBeTruthy();
    act(() => { btn.click(); });
    expect(shown).toEqual([r.id]);
  });

  it('hides it once the series are in memory, and when the design has moved on', () => {
    const has = <SimHistory runs={[run()]} onRunsChange={() => {}}
      canShowCharts={() => true} hasChartsFor={() => true} onShowCharts={() => {}} />;
    render(has);
    openTable();
    expect(Array.from(host.querySelectorAll('button'))
      .some((b) => (b.textContent ?? '').includes('Charts'))).toBe(false);

    render(<SimHistory runs={[run()]} onRunsChange={() => {}}
      canShowCharts={() => false} hasChartsFor={() => false} onShowCharts={() => {}} />);
    openTable();
    expect(Array.from(host.querySelectorAll('button'))
      .some((b) => (b.textContent ?? '').includes('Charts'))).toBe(false);
  });

  /**
   * A Launch flies on the same engine handle a re-fly uses, and yields between
   * its auto-delay probes; a re-fly fired then handed the handle back on the
   * current model mid-Launch (audit 2026-09-30). The button stays — it would
   * come back the moment the flight lands — but does nothing until then.
   */
  it('waits while a flight is running: the Charts button is there, and does nothing', () => {
    const shown: string[] = [];
    render(<SimHistory runs={[run()]} onRunsChange={() => {}}
      canShowCharts={() => true} hasChartsFor={() => false} onShowCharts={(x) => shown.push(x.id)}
      flightRunning />);
    openTable();
    const btn = Array.from(host.querySelectorAll('button'))
      .find((b) => (b.textContent ?? '').includes('Charts')) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    act(() => { btn.click(); });
    expect(shown).toEqual([]);
  });

  it('the Charts button does not also select the row it sits in', () => {
    // The row's own onClick opens the run; a click on the button must not
    // fire both.
    const selected: string[] = [];
    render(<SimHistory
      runs={[run()]} onRunsChange={() => {}}
      onSelect={(r) => selected.push(r.id)}
      canShowCharts={() => true} hasChartsFor={() => false} onShowCharts={() => {}}
    />);
    openTable();
    const btn = Array.from(host.querySelectorAll('button'))
      .find((b) => (b.textContent ?? '').includes('Charts')) as HTMLButtonElement;
    act(() => { btn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(selected).toEqual([]);
  });
  it('Dec21:S3b-9 exposes the report supplying the numbers as the current history row', () => {
    function History() {
      const [selectedId, select] = useState('a');
      return <SimHistory runs={[{ ...run(), id: 'a', rocket: 'Alpha' }, { ...run(), id: 'b', rocket: 'Bravo' }]}
        onRunsChange={() => {}} selectedId={selectedId} onSelect={flight => select(flight.id)} />;
    }
    render(<History />);
    openTable();
    const rows = [...host.querySelectorAll('tbody tr')];
    expect(rows.find(row => row.getAttribute('aria-current') === 'true')?.textContent).toContain('Alpha');
    const bravo = rows.find(row => row.textContent?.includes('Bravo'))!;
    act(() => { bravo.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(host.querySelector('tbody tr[aria-current="true"]')).toBe(bravo);
    expect(host.querySelectorAll('tbody tr[aria-current="true"]')).toHaveLength(1);
  });
});

describe('SimHistory — nothing is destroyed by one stray click (audit 2026-09-22)', () => {
  /** The table the way App wires it: simStore is the truth, the prop follows it. */
  function Wired() {
    const [runs, setRuns] = useState(() => loadRuns());
    return <SimHistory runs={runs} onRunsChange={setRuns} />;
  }
  const named = (id: string, rocket: string): SimRun => ({ ...run(), id, rocket });
  const buttons = () => Array.from(host.querySelectorAll('button'));
  const byText = (t: string) => buttons().find((b) => (b.textContent ?? '').includes(t)) as HTMLButtonElement;

  beforeEach(() => {
    // Newest first, as addRuns stores them.
    addRuns([named('a', 'Alpha'), named('b', 'Bravo'), named('c', 'Charlie')]);
  });

  it('"Clear all" asks first, naming the count, and Cancel keeps every run', () => {
    render(<Wired />);
    act(() => { byText('Clear all').click(); });
    expect(loadRuns()).toHaveLength(3);
    const dialog = host.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('Delete all 3 saved runs?');
    act(() => { byText('Cancel').click(); });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(loadRuns().map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });

  it('and the confirmation is what deletes them', () => {
    render(<Wired />);
    act(() => { byText('Clear all').click(); });
    act(() => { byText('Delete all 3').click(); });
    expect(loadRuns()).toEqual([]);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    const empty = host.querySelector('[aria-label="Saved simulations"]');
    expect(empty).not.toBeNull();
    expect(document.activeElement).toBe(empty);
    expect(empty!.classList.contains('sr-only')).toBe(true);
  });

  it.each([false, true])('S3c-b3 Clear all preserves the history open state (%s) for the next run', expanded => {
    function WithNextRun() {
      const [runs, setRuns] = useState(() => loadRuns());
      return <>
        <button onClick={() => { addRuns([named('next', 'Next')]); setRuns(loadRuns()); }}>Add next run</button>
        <SimHistory runs={runs} onRunsChange={setRuns} />
      </>;
    }
    render(<WithNextRun />);
    if (expanded) openTable();
    act(() => { byText('Clear all').click(); });
    act(() => { byText('Delete all 3').click(); });
    expect(host.querySelector('.panel')).toBeNull();
    // Keep the same mounted SimHistory and its disclosure state.
    act(() => byText('Add next run').click());
    expect(byText(expanded ? 'Hide' : 'Show').getAttribute('aria-expanded')).toBe(String(expanded));
  });

  it('explains which opened-file results survive saving before deleting saved runs', () => {
    render(<Wired />);
    act(() => { byText('Clear all').click(); });
    const copy = host.querySelector('[role="dialog"]')!.textContent!.replace(/\s+/g, ' ');
    expect(copy).toContain('Imported app summaries stay with the opened design and are written back when you save it');
    expect(copy).toContain('Desktop OpenRocket predictions stay in the current session but are omitted from .ork files saved by the app');
    expect(copy).toContain('Keep the original desktop file to preserve those predictions');
    expect(copy).toContain('download the run table first to keep the saved runs\' numbers');
    expect(copy).toContain('The run table does not include desktop predictions');
    expect(copy).not.toContain('Results that came from the .ork file you opened');
    expect(loadRuns()).toHaveLength(3);
  });

  it('S3c-b3 a row\'s ✕ offers Undo, restoring its place and keyboard focus', () => {
    render(<Wired />);
    openTable();
    const del = host.querySelector('button[aria-label^="Delete run Bravo"]') as HTMLButtonElement;
    const regions = [...host.querySelectorAll('[role="status"]')];
    act(() => { del.click(); });
    expect(loadRuns().map((r) => r.id)).toEqual(['a', 'c']);
    const undo = byText('Undo');
    expect(undo).toBeTruthy();
    // Focus lands on it: the ✕ the keyboard was on has gone with its row.
    expect(document.activeElement).toBe(undo);
    expect(host.textContent).toContain('Deleted run Bravo');
    const heading = host.querySelector('h2')!;
    expect(heading.compareDocumentPosition(undo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const line = [...host.querySelectorAll('[role="status"]')].find(n => n.textContent?.includes('Deleted run Bravo'))!;
    expect(regions).toContain(line);
    expect(line.classList.contains('sr-only')).toBe(false);
    act(() => { undo.click(); });
    expect(loadRuns().map((r) => r.id)).toEqual(['a', 'b', 'c']);
    expect(document.activeElement).toBe(byText('Hide'));
    expect(host.textContent).not.toContain('Deleted run');
    // Emptied, and out of the flow again.
    expect(line.isConnected).toBe(true);
    expect(line.classList.contains('sr-only')).toBe(true);
  });

  it('S3c-b3 Undo restores keyboard focus after the LAST run is deleted', () => {
    localStorage.clear();
    addRuns([named('only', 'Solo')]);
    render(<Wired />);
    openTable();
    const regions = [...host.querySelectorAll('[role="status"]')];
    act(() => { (host.querySelector('button[aria-label^="Delete run Solo"]') as HTMLButtonElement).click(); });
    expect(loadRuns()).toEqual([]);
    expect(regions).toContain([...host.querySelectorAll('[role="status"]')].find(n => n.textContent?.includes('Deleted run Solo')));
    act(() => { byText('Undo').click(); });
    expect(loadRuns().map((r) => r.id)).toEqual(['only']);
    expect(document.activeElement).toBe(byText('Hide'));
  });

  it('S3b-b1 keeps Undo focused and available after a failed restore', () => {
    render(<Wired />);
    openTable();
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label^="Delete run Bravo"]')!.click());
    const undo = byText('Undo');
    const refused = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('Storage full', 'QuotaExceededError');
    });
    act(() => undo.click());
    refused.mockRestore();
    expect(persistFailed()).toBe(true);
    expect(loadRuns().map(r => r.id)).toEqual(['a', 'c']);
    expect(undo.isConnected).toBe(true);
    expect(document.activeElement).toBe(undo);
    act(() => undo.click());
    expect(persistFailed()).toBe(false);
    expect(loadRuns().map(r => r.id)).toEqual(['a', 'b', 'c']);
    expect(undo.isConnected).toBe(false);
  });

  it('S3b-b12 only announces a deletion after storage accepts it', () => {
    render(<Wired />);
    openTable();
    const refused = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('Storage refused the write', 'SecurityError');
    });
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label^="Delete run Bravo"]')!.click());
    refused.mockRestore();
    expect(persistFailed()).toBe(true);
    expect(loadRuns().map(r => r.id)).toEqual(['a', 'b', 'c']);
    expect(host.textContent).not.toContain('Deleted run');
    expect(host.querySelector('button[aria-label^="Undo"]')).toBeNull();
  });

  it.each([1, 2])('S3c-b3 Dismiss preserves focus after deleting one of %i runs', count => {
    localStorage.clear();
    addRuns([named('only', 'Solo'), ...(count === 2 ? [named('other', 'Other')] : [])]);
    render(<Wired />); openTable();
    act(() => { (host.querySelector('button[aria-label^="Delete run Solo"]') as HTMLButtonElement).click(); });
    const dismiss = host.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')!;
    act(() => { dismiss.focus(); dismiss.click(); });
    expect(host.textContent).not.toContain('Deleted run');
    expect(document.activeElement).toBe(count === 2 ? byText('Hide') : host.querySelector('[aria-label="Saved simulations"]'));
    expect(document.activeElement).not.toBe(document.body);
    if (count === 1) {
      expect(document.activeElement?.textContent).toContain('No saved simulations.');
      expect(host.querySelector('.panel')).toBeNull();
      expect(document.activeElement?.classList.contains('sr-only')).toBe(true);
    }
  });
});

/**
 * DENSITY ALTITUDE (weather build, step 1): the launch report says what air
 * the run flew in, from the figure stored on the run at launch.
 */
describe('SimRunDetails — the density-altitude row', () => {
  const daRow = () => {
    // The Checks & motor table sits behind "Show all details".
    act(() => {
      Array.from(host.querySelectorAll('button'))
        .find((b) => (b.textContent ?? '') === 'Show all details')?.click();
    });
    return Array.from(host.querySelectorAll('tr'))
      .find((tr) => tr.querySelector('th[scope="row"]')?.textContent === 'Density altitude');
  };

  it('shows the stored figure in the user’s distance unit, with a unit chip', () => {
    render(<SimRunDetails run={{ ...run(), densityAltitudeM: 2170.81 }} />);
    const row = daRow();
    expect(row, 'the Density altitude row').toBeTruthy();
    expect(row!.textContent).toMatch(/^Density altitude2171/);
    expect(row!.querySelector('select.unit-chip')).toBeTruthy();
  });

  it('is absent for a run flown before the field, and for a stored value that is not a number', () => {
    const old = run();
    delete (old as Partial<SimRun>).densityAltitudeM;
    render(<SimRunDetails run={old} />);
    expect(daRow()).toBeUndefined();
    // The details really are open: the neighbouring row is there.
    expect(Array.from(host.querySelectorAll('th[scope="row"]')).some((th) => th.textContent === 'Wind average')).toBe(true);
    render(<SimRunDetails run={{ ...run(), densityAltitudeM: 'x' as unknown as number }} />);
    expect(daRow()).toBeUndefined();
  });
});


describe('K16 rendered opening tiers', () => {
  it.each([[65, ''], [75, 'stability-warn'], [95, 'stability-bad']] as const)(
    'styles the summary-only opening speed at %s ft/s', (fps, cls) => {
      const r = { ...run(), deployments: [], velocityAtDeployment: fps * 3048 / 10000 };
      render(<SimRunDetails run={r} />);
      act(() => Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Show all details')?.click());
      const row = Array.from(host.querySelectorAll('tr')).find((tr) => tr.firstElementChild?.textContent === 'Velocity at deployment')!;
      expect(row.lastElementChild!.className).toBe(cls);
    });
  for (const booster of [false, true]) {
    it.each([
      [65, 'ok', 'stability-good', 'yes'], [70, 'ok', 'stability-good', 'yes'],
      [75, 'fast opening', 'stability-warn', 'CAUTION'], [85, 'fast opening', 'stability-warn', 'CAUTION'],
      [90, 'fast opening', 'stability-warn', 'CAUTION'], [95, 'hard opening', 'stability-bad', 'NO'],
    ])('shows %s ft/s on ' + (booster ? 'booster' : 'sustainer'), (fps, label, cls, safe) => {
      const d = { ...preV099Deployment, velocityAtDeployment: Number(fps) * 3048 / 10000, openingOk: false };
      const r = run();
      // Deliberately old boolean flags: rendering must re-grade the recorded speed.
      r.safeDeployment = false;
      if (booster) r.branches = [{ name: 'Booster', apogee: 120, tumbles: false,
        deployments: [d], landingRate: 5, safeLandingRate: true }];
      else r.deployments = [d];
      render(<SimRunDetails run={r} />);
      act(() => Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Show all details')?.click());
      const rows = Array.from(host.querySelectorAll('.motor-table tbody tr'));
      const cells = rows.at(-1)!.querySelectorAll('td');
      expect(cells[7]!.textContent).toContain(String(label));
      expect(cells[7]!.className).toBe(cls);
      if (cls === 'stability-warn') {
        expect(cells[3]!.className).toBe('stability-warn');
        expect(cells[7]!.textContent).toMatch(/^△ fast opening/);
        expect(cells[7]!.textContent).not.toContain('hard opening');
      }
      const safeRow = Array.from(host.querySelectorAll('tr')).find((row) => row.firstElementChild?.textContent === 'Safe deployment')!;
      expect(safeRow.textContent).toContain(String(safe));
      expect(safeRow.lastElementChild!.className).toBe(cls);
      render(<SimHistory runs={[r]} onRunsChange={() => {}} designName="K16" />);
      openTable();
      const summary = host.querySelector('tr.motor-row');
      expect(summary?.querySelector('td.stability-warn, td.stability-bad, td.stability-good')?.className).toBe(cls);
    });
  }
  it('keeps a landing failure red alongside an amber opening', () => {
    const r = run();
    r.deployments = [{ ...preV099Deployment, velocityAtDeployment: 75 * 0.3048, descentRate: 10, descentOk: false }];
    render(<SimRunDetails run={r} />);
    const cell = host.querySelector('.motor-table tbody tr')!.querySelectorAll('td')[7]!;
    expect(cell.textContent).toContain('fast opening');
    expect(cell.textContent).toContain('landing too fast');
    expect(cell.className).toBe('stability-bad');
  });
});

/**
 * A FLIGHT THE KERNEL STOPPED EARLY IS NEVER "SAFE" (audit 2026-09-30). The
 * Saved simulations Safe column read only the stored verdicts, so an aborted
 * run whose verdicts all passed — or were all blank, as for a rocket that never
 * left the pad — showed a green ✓, while the batch's own grade (gradeBatchRun)
 * refused the same run as "flight stopped early". Both now ask the one
 * predicate, simReport's runStoppedEarly.
 */
describe('SimHistory — a flight the kernel stopped early', () => {
  /** The batch's grade with no criteria set: only an abort can fail it. */
  const NO_CRITERIA: Criteria = {
    minRodExit: null, minThrustToWeight: null, minApogee: null, maxApogee: null,
    autoDelay: true, includeOOP: false, manufacturers: [], classes: [], impulse: [],
  };
  const flown = (result: FlightResult, id: string): SimRun => ({ ...buildSimRun({
    result, info,
    motor: { designation: 'C6', ejectionDelay: 5, diameter: 0.018, length: 0.07 } as never,
    meta: { label: 'C6-5' }, launch: DEFAULT_CONDITIONS, rocketName: 'Big Dog 4in', execMs: 100,
  }), id });
  const clean = flown({ ...fakeResult(), warnings: [] }, 'clean');
  // Stopped at T+1.14 s, with every stored verdict still passing.
  const passing = flown({
    ...fakeResult(), warnings: [],
    events: [...fakeResult().events, { type: 'SIM_ABORT', time: 1.14, cause: 'TUMBLE_UNDER_THRUST' }],
  } as FlightResult, 'aborted-passing');
  // Never left the pad: no verdict could be formed at all.
  const blank: SimRun = {
    ...flown({
      ...fakeResult(), warnings: [],
      events: [{ type: 'LAUNCH', time: 0 }, { type: 'SIM_ABORT', time: 2, cause: 'NO_LIFTOFF' }],
    } as FlightResult, 'aborted-blank'),
    rodExitVelocity: null, safeLiftoffSpeed: null, safeThrustToWeight: null, safeLandingRate: null,
    safeDeployment: null, deployments: [], velocityAtDeployment: null, launchStaticMarginCal: null,
  };
  const safeCells = () => Array.from(host.querySelectorAll('tr.motor-row')).map((tr) =>
    tr.querySelector('td.stability-warn, td.stability-bad, td.stability-good')!.querySelector('[aria-hidden="true"]')?.textContent);

  it('marks an aborted run ⚠, whatever its verdicts say', () => {
    render(<SimHistory runs={[clean, passing, blank]} onRunsChange={() => {}} />);
    openTable();
    expect(safeCells()).toEqual(['✓', '⚠', '⚠']);
  });

  it('agrees with the batch grade on every run, an aborted one included', () => {
    const runs = [clean, passing, blank];
    render(<SimHistory runs={runs} onRunsChange={() => {}} />);
    openTable();
    const cells = safeCells();
    runs.forEach((r, i) => {
      const batchStopped = gradeBatchRun(r, NO_CRITERIA).includes('flight stopped early');
      expect(batchStopped, r.id).toBe(runStoppedEarly(r));
      // Nothing else is wrong with these runs, so the two verdicts coincide.
      expect(cells[i], r.id).toBe(batchStopped ? '⚠' : '✓');
      expect(gradeBatchRun(r, NO_CRITERIA), r.id).toEqual(batchStopped ? ['danger', 'flight stopped early'] : []);
    });
  });
});

it('names winds aloft in the report and the saved-run table', () => {
  const flown = { ...run(), windLevels: [{ altitude: 10, speed: 4, direction: 0 }, { altitude: 500, speed: 10, direction: 0.2 }] };
  render(<SimRunDetails run={flown} />);
  act(() => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show all details')!.click());
  expect(host.textContent).toContain('Winds aloft2 levels to 500 m');
  render(<SimHistory runs={[flown]} onRunsChange={() => {}} />);
  openTable();
  expect([...host.querySelectorAll('th')].some((th) => th.textContent === 'Winds aloft')).toBe(true);
  expect(host.querySelector('tbody')!.textContent).toContain('2 levels');
});

it.each(['none', 'lug', 'buttons', 'single-button', 'mixed-lug', 'mixed-buttons', 'off'] as const)('renders flown guided length and %s reason with unit controls', (reason) => {
  const r = { ...run(), guidedLengthM: 0.5, enteredRodLengthM: 1.5, launchGuideReason: reason };
  act(() => root.render(<PrefsProvider><SimRunDetails run={r} /></PrefsProvider>));
  const expand = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Show all details'))!;
  act(() => expand.click());
  const row = [...host.querySelectorAll('tr')].find(tr => tr.textContent?.includes('Guided length'))!;
  expect(row).toBeDefined();
  expect(row.querySelector('th[scope="row"]')?.textContent).toBe('Guided length');
  expect([...host.querySelectorAll('.simdet-grid th[scope="row"]')].map(th => th.textContent)).toContain('Motors');
  expect(row.textContent).toContain(' of ');
  expect(row.querySelectorAll('select.unit-chip').length).toBe(2);
  const unit = row.querySelector<HTMLSelectElement>('select.unit-chip')!.value;
  expect(row.children[1]!.textContent?.trim().startsWith(fmtSi('length', unit, r.guidedLengthM) + ' ')).toBe(true);
  expect(row.textContent).toContain(' of ' + fmtSi('length', unit, r.enteredRodLengthM));
  const phrase = { none: 'as for a tower', lug: 'last launch lug', buttons: 'second-to-last rail-button station',
    'mixed-lug': 'shorter guidance: the last lug', 'mixed-buttons': 'shorter guidance: the second-to-last',
      'single-button': 'as it lifts off', off: 'switched off' };
  expect(row.textContent).toContain(phrase[reason]);
});

it('Amendment 1 renders the ignored-button note saved with a lug report', () => {
  const r = { ...run(), guidedLengthM: 0.5, enteredRodLengthM: 1.5,
    launchGuideReason: 'lug' as const, launchGuideIgnoredButtons: true };
  act(() => root.render(<PrefsProvider><SimRunDetails run={r} /></PrefsProvider>));
  const expand = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Show all details'))!;
  act(() => expand.click());
  expect(host.textContent).toContain('Rail buttons without two stations on one line were not counted.');
});


describe('S3a-3 booster recovery in history safety', () => {
  it.each(['landing', 'descent', 'safe'] as const)('includes booster %s verdict', (kind) => {
    const r = run();
    r.branches = [{ name: 'Booster', apogee: 120, tumbles: kind === 'landing',
      landingRate: kind === 'landing' ? 30 : 5, safeLandingRate: kind !== 'landing',
      deployments: kind === 'landing' ? [] : [{ ...preV099Deployment, velocityAtDeployment: 5, descentRate: kind === 'descent' ? 10 : 3.4, descentOk: kind !== 'descent' }],
    }];
    render(<SimHistory runs={[r]} onRunsChange={() => {}} designName="Booster" />);
    openTable();
    expect(host.querySelector('tr.motor-row td.stability-bad, tr.motor-row td.stability-good')?.className)
      .toBe(kind === 'safe' ? 'stability-good' : 'stability-bad');
  });
});

it.each(['opening', 'descent'] as const)('S3a-4: marks an unknown %s check as not measured', (missing) => {
  const r = run();
  r.deployments = [{ ...preV099Deployment, groundSpeed: null,
    velocityAtDeployment: missing === 'opening' ? null : 4.2,
    descentRate: missing === 'descent' ? null : 3.4,
    descentOk: missing === 'descent' ? null : true }];
  render(<SimRunDetails run={r} />);
  act(() => { [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show all details')!.click(); });
  const row = [...host.querySelectorAll('tr')].find((tr) => tr.firstElementChild?.textContent === 'Parachute (landing)')!;
  expect(row.lastElementChild?.textContent).toBe('— not measured');
  expect(row.lastElementChild?.className).not.toContain('stability-good');
});

// A saved report must react immediately to a preference change, without re-flying.
it.each([
  ['°', 0.1, '5.7 °'],
  ['°', 0.01, '0.6 °'],
  ['rad', 1.23456, '1.235 rad'],
] as const)('keeps guide exit AoA precision in %s for %s rad', (angle, rodExitAoa, expected) => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { angle } }));
  render(<SimRunDetails run={{ ...run(), rodExitAoa }} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  const row = [...host.querySelectorAll('tr')].find(r => r.firstElementChild?.textContent === 'Angle of attack at first CP sample')!;
  const cell = row.lastElementChild!;
  const chip = cell.querySelector('select')!;
  expect(`${cell.firstChild?.textContent} ${chip.value}`).toBe(expected);
});

it('labels the event-based angle of attack on a run with zero guided distance', () => {
  render(<SimRunDetails run={{ ...run(), guidedLengthM: 0, rodExitAoa: 0.1 }} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  const row = [...host.querySelectorAll('tr')].find(r => r.firstElementChild?.textContent === 'Angle of attack at unguided departure');
  expect(row?.textContent).toContain('5.7');
});

it('formats the angle of attack at the first CP sample using the current angle preference', () => {
  function SwitchUnits() {
    const { editPrefs } = usePrefs();
    return <button onClick={() => editPrefs(latest => ({ ...latest, units: { ...latest.units, angle: 'rad' } }))}>Use radians</button>;
  }
  render(<><SwitchUnits /><SimRunDetails run={{ ...run(), rodExitAoa: 0.1 }} /></>);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Use radians')!.click());
  const row = [...host.querySelectorAll('tr')].find(r => r.textContent?.includes('Angle of attack at first CP sample'))!;
  expect(row?.textContent).toContain('0.1');
  expect(row?.textContent).toContain('rad');
  expect(row?.textContent).not.toContain('5.7');
});
it('reformats saved warning quantities when the current units change', () => {
  const saved = run();
  saved.simWarnings = [{ key: 'HighSpeedDeployment', message: 'old speed',
    quantity: { kind: 'velocity', value: 30.48 }, sources: [{ id: 'chute', name: 'Main' }] }];
  addRuns([saved]);
  const restored = loadRuns()[0]!;
  function SwitchUnits() {
    const { editPrefs } = usePrefs();
    return <button onClick={() => editPrefs(latest => ({ ...latest, units: { ...latest.units, velocity: 'ft/s' } }))}>Switch warning units</button>;
  }
  render(<><SwitchUnits /><SimRunDetails run={restored} /></>);
  expect(host.textContent).toContain('(30.48 m/s [100 ft/s]): “Main”');
  act(() => Array.from(host.querySelectorAll('button')).find(b => b.textContent === 'Switch warning units')!.click());
  expect(host.textContent).toContain('(100 ft/s [30.5 m/s]): “Main”');
  expect(host.textContent).not.toContain('(30.48 m/s [100 ft/s]): "Main"');
});

it('S3a-g7 keeps recovery tables reachable and preserves the quoted vented Cd cell', () => {
  const saved = run();
  saved.deployments = [{ ...preV099Deployment, cd: 1.44, cdNominal: 1.5, spillHoleDiameter: 0.122 }];
  render(<SimRunDetails run={saved} />);
  expect(host.textContent).toContain('1.44 (1.50 less a 122 mm vent)');
  expect(host.querySelector<HTMLElement>('[role="region"][aria-label="Recovery deployments"]')?.tabIndex).toBe(0);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  expect(host.textContent).toContain('Landing rate OK (≤ 6.1 m/s [20 ft/s])');
});

it.each([
  ['airspeed', ''], ['vertical', ' (vertical speed fallback)'], ['ground', ' (ground speed fallback)'],
] as const)('Dec21:S7a-b3 shows the expected Opens at cell for %s', (openingSpeedBasis, suffix) => {
  const saved = run();
  saved.deployments = [{ ...preV099Deployment, openingSpeedBasis }];
  render(<SimRunDetails run={saved} />);
  const recovery = host.querySelector('[aria-label="Recovery deployments"]')!;
  const opensAt = [...recovery.querySelectorAll('th')].find(header => header.textContent?.startsWith('Opens at'))!;
  const cell = recovery.querySelector<HTMLTableRowElement>('tbody tr')?.cells[opensAt.cellIndex];
  expect(cell?.textContent).toBe(`4.20${suffix}`);
});

it.each([
  ['in', '4.81 in [122.174 mm]'],
  ['mm', '122.174 mm'],
] as const)('S3b-15 and S3b-g6 display vent diameter in %s with field precision', (length, vent) => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { length } }));
  const saved = run();
  saved.deployments = [
    { ...preV099Deployment, cd: 1.44, cdNominal: 1.5, spillHoleDiameter: 0.122174 },
    { ...preV099Deployment, device: 'Auto main', cd: 0.77, cdNominal: 0.8, cdAutomatic: true, spillHoleDiameter: 0.122174 },
  ];
  render(<SimRunDetails run={saved} />);
  expect(host.textContent).toContain(`1.44 (1.50 less a ${vent} vent)`);
  expect(host.textContent).toContain(`0.77 (0.80 auto, less a ${vent} vent)`);
});

it('S3b-2 prints motor diameter in the selected motor dimension unit', () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { motorDimensions: 'in' } }));
  render(<SimRunDetails run={{ ...run(), motorDiameterMm: 54 }} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  const row = [...host.querySelectorAll('tr')].find(r => r.textContent?.startsWith('Motor diameter'))!;
  expect(row.textContent).toContain('2.126 in (54 mm)');
});

it.each([true, undefined])('Dec21:S1d-4 identifies the first group in mixed Results details with batch=%s', batch => {
  render(<SimRunDetails run={{ ...run(), batch, motorConfig: 'mixed 2+2', motorDiameterMm: 18 }} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  const row = [...host.querySelectorAll('tr')].find(r => r.cells[0]?.textContent === 'Motor diameter (first Batch candidate group)');
  expect(row?.cells[1]?.textContent).toContain('18 mm');
});

it('Dec21:S1d-4 labels the diameter of the Batch candidate when another diameter is kept', () => {
  const candidate = { mountId: 'main', mountName: 'Main', motor: 'C6', role: 'candidate', count: 1 } as const;
  const motor = testMotor();
  const selected = { ...run(), batch: true, motorDiameterMm: 18,
    batchMounts: [candidate, { mountId: 'side', mountName: 'Side', motor: 'B7', role: 'kept' as const, count: 1 }],
    delayResolution: testResolution([
      ['main', { ...motor, spec: { ...motor.spec, designation: 'C6', diameter: 0.018 } }],
      ['side', { ...motor, spec: { ...motor.spec, designation: 'B7', diameter: 0.013 } }],
    ], [5, 5]),
  };
  render(<SimRunDetails run={selected} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  const labels = () => [...host.querySelectorAll('tr')].map(r => r.cells[0]?.textContent);
  const row = [...host.querySelectorAll('tr')].find(r => r.cells[0]?.textContent === 'Motor diameter (Batch candidate)');
  expect(row?.cells[1]?.textContent).toContain('18 mm');
  const scoped = ['Manufacturer', 'Motor type', 'Propellant', 'Motor case'].map(name => `${name} (Batch candidate)`);
  expect(labels()).toEqual(expect.arrayContaining(scoped));
  // The candidate's own fields need no scope when it flew alone.
  render(<SimRunDetails run={{ ...selected, batchMounts: [candidate], delayResolution: undefined }} />);
  for (const name of scoped) expect(labels()).not.toContain(name);
});

it('BL-4 uses the imported motor maker in the Results delay table and curve label', () => {
  const motor = testMotor(false, 5);
  const ex = { ...motor, meta: { ...motor.meta, motorId: 'ex:hypertek' } };
  const saved: SimRun = { ...run(), manufacturer: 'EX', motorDisplayManufacturer: 'HyperTEK (EX)',
    batchMounts: [
      { mountId: 'a', mountName: 'Core', motor: 'G100', role: 'candidate', count: 1 },
      { mountId: 'b', mountName: 'Side', motor: 'G100', role: 'kept', count: 1 },
    ],
    delayResolution: testResolution([['a', ex], ['b', ex]], [5, 5]),
    flownCurves: [{ mount: 'Side', motor: 'G100', impulseNs: 40, catalogueImpulseNs: null,
      catalogueRatio: null, source: 'Imported .eng curve' }],
  };
  render(<SimRunDetails run={saved} />);
  expect(host.textContent).toContain('Flown curve for HyperTEK (EX) G100 (Side)');
  const delayRows = host.querySelectorAll<HTMLTableRowElement>('[aria-label="Per-mount ejection delays"] tbody tr');
  expect([...delayRows].map(row => row.cells[1]?.textContent)).toEqual(['HyperTEK (EX) G100', 'HyperTEK (EX) G100']);
});

it('uses the report opening threshold in mph role guidance', () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { velocity: 'mph' } }));
  render(<SimRunDetails run={run()} />);
  expect(host.textContent).toContain('Preferred opening speed ≤47.74 mph (21.3 m/s) (defined as 70 ft/s)');
  // Dec21:BX-27: the default limits are the app's, on every line about them.
  expect(host.textContent).toContain('These are the app’s advice limits, not recovery hardware ratings.');
  expect(host.textContent).not.toContain('owner');
});

describe('SimHistory — stored runs with no motor or no landing (cloud session 20)', () => {
  it.each([
    [{ motor: undefined, manufacturer: undefined }, 'Unknown motor'],
    [{ motor: '', manufacturer: '' }, 'Unknown motor'],
    [{ motor: '  ', manufacturer: 'Estes' }, 'Unknown motor (Estes)'],
    [{ motor: undefined, manufacturer: 'Estes', motorConfig: 'mixed C6' }, 'Unknown motor (Estes)'],
    [{ motor: 'C6-5', manufacturer: 'Estes' }, 'Estes C6-5'],
    [{ motor: 'C6-5', manufacturer: undefined }, 'C6-5'],
    [{ motor: '3× AeroTech H128W + 3× Cesaroni H255-14A', manufacturer: 'AeroTech+Cesaroni', motorConfig: 'mixed 6' },
      '3× AeroTech H128W + 3× Cesaroni H255-14A'],
    [{ motor: '3× H128W + 3× H255-14A', manufacturer: 'AeroTech+Cesaroni', motorConfig: 'mixed 6' },
      'AeroTech+Cesaroni 3× H128W + 3× H255-14A'],
  ] as [Partial<SimRun>, string][])('labels %j as %j', (fields, label) => {
    expect(historyMotorLabel(fields as SimRun)).toBe(label);
  });

  it('shows Unknown motor and a stopped flight in the table, read back from the store', () => {
    localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
      { ...run(), id: 'no-motor', motor: '', manufacturer: 'Estes' },
      { ...run(), id: 'limit', motor: 'LIMIT-1', manufacturer: '', totalFlightTime: 1200,
        groundHitVelocity: null, landingRate: null, safeLandingRate: null, landingDistanceM: null, landingBearingDeg: null,
        deployments: (run().deployments ?? []).map(d => ({ ...d, descentRate: null, groundSpeed: null, descentOk: null })), simWarnings: [] },
      { ...run(), id: 'reference', motor: 'REF-1', manufacturer: '' },
    ]));
    render(<SimHistory runs={loadRuns()} onRunsChange={() => {}} />);
    openTable();
    const row = (motor: string) => Array.from(host.querySelectorAll('tr.motor-row'))
      .find(tr => tr.querySelectorAll('td')[1]?.textContent === motor)!;
    const safe = (tr: Element) => tr.querySelector('td.stability-warn, td.stability-bad, td.stability-good')!
      .querySelector('[aria-hidden="true"]')?.textContent;
    expect(row('Unknown motor (Estes)')).toBeDefined();
    // The missing motor changes the label only; the cut-off flight reads stopped.
    expect(safe(row('Unknown motor (Estes)'))).toBe(safe(row('REF-1')));
    expect(safe(row('REF-1'))).not.toBe('⚠');
    expect(safe(row('LIMIT-1'))).toBe('⚠');
  });
});

it('never offers Acknowledge on a Danger comment whose stored key is not an advice-limit type', () => {
  // Defence in depth behind the producers' allow-list: a stored run (an older
  // build, an edited bundle) could carry a key on a protected Danger. Only the
  // landing, drogue-descent and opening-speed Dangers may be acknowledged;
  // a Caution or Information comment keeps its key.
  const base = run();
  const forged: SimRun = { ...base, simWarnings: [],
    comments: 'Rod exit at 9 m/s is below the guideline. | Landing under Main at 22 ft/s. | Wind note.',
    commentLevels: ['warning', 'warning', 'caution'],
    commentAcks: [
      { type: 'rod-exit', subject: [ackSubject('rail', 'Rail')], value: 9 },
      { type: 'landing-rate', subject: [ackSubject('main', 'Main')], value: 6.7 },
      { type: 'ground-wind', subject: [ackSubject(undefined, 'Launch')], value: 5 },
    ],
  };
  const notes = flightNotes(forged, units.INITIAL_UNITS).comments;
  expect(notes.map(note => note.ack?.type)).toEqual([undefined, 'landing-rate', 'ground-wind']);
});

it('uses the recorded target for a 22 ft/s landing in Results, Safe and both exports', () => {
  const flight = fakeResult();
  const landing = units.uiToSi('velocity', 'ft/s', 22);
  flight.series['Vz'] = flight.series.time.map((_, index) => index === flight.series.time.length - 1 ? -landing : 0);
  flight.summary.groundHitVelocity = landing;
  const legacy = { ...run(flight), id: 'default' };
  const limit = units.uiToSi('velocity', 'ft/s', 25);
  const custom = { ...run(flight, { maxLandingRate: limit }), id: 'custom' };
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { velocity: 'ft/s' },
    safetyLimits: { maxLandingRate: units.uiToSi('velocity', 'ft/s', 30) } }));
  addRuns([legacy, custom]);
  const saved = loadRuns();
  const old = saved.find(r => r.id === 'default')!;
  const personal = saved.find(r => r.id === 'custom')!;
  expect(old.safetyLimits).toBeUndefined();
  expect(old.safeLandingRate).toBe(false);
  expect(old.comments).toContain('landing target');
  expect(personal.safetyLimits).toEqual({ maxLandingRate: limit });
  expect(personal.safeLandingRate).toBe(true);
  expect(personal.comments).not.toContain('landing target');
  for (const [savedRun, fps, passed] of [[old, 20, false], [personal, 25, true]] as const) {
    render(<SimRunDetails key={savedRun.id} run={savedRun} />);
    const disclosure = 'Judged against your safety limits:';
    if (passed) expect(host.textContent).toContain(`${disclosure} landing 25 ft/s`);
    else expect(host.textContent).not.toContain(disclosure);
    act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
    const check = [...host.querySelectorAll('tr')].find(row => row.textContent?.includes('Landing rate OK'))!;
    expect(check.textContent).toContain(`Landing rate OK (≤ ${fps} ft/s`);
    expect(check.lastElementChild?.textContent).toMatch(passed ? /\byes$/ : /\bNO$/);
    expect(host.textContent?.includes('landing too fast')).toBe(!passed);
  }
  const forHistory = (savedRun: SimRun): SimRun => ({
    ...savedRun, safeLandingRate: null, comments: '', commentLevels: undefined, commentAcks: undefined, simWarnings: [],
  });
  render(<SimHistory runs={[forHistory(old), forHistory(personal)]} onRunsChange={() => {}} />);
  openTable();
  expect([...host.querySelectorAll('tr.motor-row')].map(row => row.querySelector('.sr-only')?.textContent))
    .toEqual(['Failed checks', 'Passed checks']);
  const csv = runsToCsv([old, personal], units.IMPERIAL_UNITS);
  expect(csv.split('\n')[0]?.endsWith(',Safety limits')).toBe(true);
  expect(csv).toContain('landing 25 ft/s');
  const { headers, rows } = runsToTable([old, personal], units.IMPERIAL_UNITS);
  expect(headers.at(-1)).toBe('Safety limits');
  expect(rows.map(row => row[headers.indexOf('Landing rate OK')])).toEqual(['NO', 'yes']);
  expect(rows[0]?.at(-1)).toBe('');
  expect(runsToCsv([old])).not.toContain('Safety limits');
});

it.each([[25.2, true], [25.4, true], [25.45, false]])('shows the same custom landing cutoff with a %s ft/s landing', (fps, passed) => {
  const fly = (fps: number) => {
    const flight = fakeResult();
    const landing = units.uiToSi('velocity', 'ft/s', fps);
    flight.series['Vz'] = flight.series.time.map((_, index) => index === flight.series.time.length - 1 ? -landing : 0);
    flight.summary.groundHitVelocity = landing;
    return run(flight, { maxLandingRate: units.uiToSi('velocity', 'ft/s', 25.4) }, units.IMPERIAL_UNITS);
  };
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { velocity: 'ft/s' } }));
  const flown = fly(fps);
  render(<SimRunDetails run={flown} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  expect(host.textContent).toContain('Landing rate OK (≤ 25.4 ft/s');
  expect(host.textContent).toContain('Judged against your safety limits: landing 25.4 ft/s');
  const check = [...host.querySelectorAll('tr')].find(row => row.firstElementChild?.textContent?.includes('Landing rate OK'));
  expect(check?.lastElementChild?.textContent).toMatch(passed ? /yes$/ : /NO$/);
  expect(flown.safeLandingRate).toBe(passed);
  if (!passed) expect(flown.comments).toContain('just above your 25.4 ft/s');
  expect(runsToCsv([flown], units.IMPERIAL_UNITS)).toContain('landing 25.4 ft/s');
  const { headers, rows } = runsToTable([flown], units.IMPERIAL_UNITS);
  expect(rows[0]?.at(-1)).toContain('landing 25.4 ft/s');
  expect(rows[0]?.[headers.indexOf('Landing rate OK')]).toBe(passed ? 'yes' : 'NO');
});

it.each([[6.98, true], [7.02, false]])('reports a 7 m/s cutoff with a %s m/s landing', (landing, passed) => {
  const flight = fakeResult();
  flight.series['Vz'] = flight.series.time.map((_, i) => i === flight.series.time.length - 1 ? -landing : 0);
  flight.summary.groundHitVelocity = landing;
  const flown = run(flight, { maxLandingRate: 7 }, units.METRIC_UNITS);
  expect(flown.safeLandingRate).toBe(passed);
  expect(runsToCsv([flown], units.METRIC_UNITS)).toContain('landing 7 m/s (22.966 ft/s)');
  if (!passed) expect(flown.comments).toContain('just above your 7 m/s (22.966 ft/s) landing target');
  expect(runsToCsv([flown], units.METRIC_UNITS)).not.toContain('22.965879');
});

it.each([[6.07, false], [6.09, true]])('grades %s:1 against a 6.08:1 minimum without a misleading failure number', (ratio, passed) => {
  const flight = fakeResult();
  flight.effectiveLaunchRodLength = 100;
  flight.series['g'] = flight.series.time.map(() => 10);
  flight.series.thrust = flight.series.mass.map(mass => mass * 10 * ratio);
  const flown = run(flight, { minThrustToWeight: 6.08 });
  expect(flown.thrustToWeightAtRod).toBeCloseTo(ratio);
  expect(flown.safeThrustToWeight).toBe(passed);
  if (passed) expect(flown.comments).not.toContain('Thrust:weight');
  else {
    expect(flown.comments).toContain('just below your 6.08:1 minimum');
    expect(flown.comments).not.toContain('6.1:1 at rod exit');
  }
});

it('displays a 90 ft/s preferred opening in Results, warnings and exports', () => {
  const maxDeploymentVelocity = units.uiToSi('velocity', 'ft/s', 90);
  const warning = { key: 'HighSpeedDeployment', message: 'Opening speed' };
  const flown = run(fakeResult(), { maxDeploymentVelocity }, units.IMPERIAL_UNITS);
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { velocity: 'ft/s' } }));
  render(<SimRunDetails run={flown} />);
  expect(host.textContent).toContain('preferred opening 90 ft/s (27.432 m/s)');
  expect(formatWarning(warning, units.IMPERIAL_UNITS, { maxDeploymentVelocity, warnDeploymentVelocity: maxDeploymentVelocity }).label).toContain('your 90 ft/s (27.432 m/s) limit');
  expect(runsToCsv([flown], units.IMPERIAL_UNITS)).toContain('preferred opening 90 ft/s (27.432 m/s)');
});

it('uses the rod-exit limit in the Results check and Rail needed', () => {
  const threshold = units.uiToSi('velocity', 'ft/s', 55.4);
  const exit = units.uiToSi('velocity', 'ft/s', 55.2);
  const flight = fakeResult();
  flight.summary.launchRodVelocity = exit;
  flight.effectiveLaunchRodLength = 3;
  const flown = run(flight, { minRodExitVelocity: threshold }, units.IMPERIAL_UNITS);
  flown.railProfile = { segments: [[0, exit, 0, 3]], railM: 3, offsetM: 0, allowance: false, thrustEnded: false };
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { velocity: 'ft/s' } }));
  render(<SimRunDetails run={flown} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  expect(host.textContent).toContain('Lift-off speed OK (≥ 55.4 ft/s');
  expect(host.textContent).toContain('Did not reach 55.4 ft/s');
  expect(flown.safeLiftoffSpeed).toBe(false);
});

it('exports identical default headers for a snapshot of default values', () => {
  const legacy = run();
  const equivalent = { ...legacy, safetyLimits: { minRodExitVelocity: 15, maxLandingRate: 6.1 } };
  expect(runsToCsv([equivalent])).toBe(runsToCsv([legacy]));
  expect(runsToTable([equivalent])).toEqual(runsToTable([legacy]));
});

it('uses a single comparison in tiny landing and rod-exit check labels', () => {
  render(<SimRunDetails run={run(fakeResult(), { maxLandingRate: 0.0004, minRodExitVelocity: 0.0001 })} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  expect(host.textContent).toContain('Landing rate OK (limit under 0.001 m/s [0.001 ft/s])');
  expect(host.textContent).toContain('Lift-off speed OK (limit under 0.001 m/s [under 0.001 ft/s])');
});

it.each([
  [units.INITIAL_UNITS, '27.42 m/s (89.961 ft/s)', '27.432 m/s (90 ft/s)'],
  [units.IMPERIAL_UNITS, '89.961 ft/s (27.42 m/s)', '90 ft/s (27.432 m/s)'],
] as const)('prints ascending opening guidance and warning bounds in %j', (display, preferred, ceiling) => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: display }));
  const personal = { maxDeploymentVelocity: 27.42 };
  render(<SimRunDetails run={run(fakeResult(), personal)} />);
  expect(host.textContent).toContain(`Caution above ${preferred} through ${ceiling}, Danger above ${ceiling}.`);
  const warning = { key: 'HighSpeedDeployment', message: '', priority: 'HIGH' } as const;
  const formatted = formatWarning(warning, display, { ...personal, warnDeploymentVelocity: 27.432 });
  expect(formatted.label).toContain(`It prefers your ${preferred} limit`);
  expect(formatted.label).toContain(`cautions up to ${ceiling}.`);
});

it('uses prose for tiny preferred opening and caution ceiling bounds', () => {
  render(<SimRunDetails run={run(fakeResult(), { maxDeploymentVelocity: 0.0001, warnDeploymentVelocity: 0.0002 })} />);
  const policy = [...host.querySelectorAll('.simdet-comments')].find(p => p.textContent?.includes('A simulator opening-speed flag'));
  expect(policy?.textContent).toContain('Your preferred opening speed limit is under 0.001 m/s');
  expect(policy?.textContent).toContain('Caution above the preferred limit through the caution ceiling, Danger above the caution ceiling.');
  expect(policy?.textContent).toContain('The caution ceiling is under 0.001 m/s');
  expect(policy?.textContent).not.toMatch(/≤<|above <|through </);
});

it('keeps an abort or another known failure when the recorded landing check is unavailable', () => {
  const broken: SimRun = { ...run(), id: 'broken-landing', safetyLimits: { maxLandingRate: 0 },
    safeLandingRate: false, comments: 'Stale landing warning.', commentLevels: ['warning'], commentChecks: ['maxLandingRate'], simWarnings: [] };
  const aborted = { ...broken, id: 'aborted', simWarnings: [{ key: 'SIM_ABORT', message: 'Simulation aborted.', priority: 'HIGH' }] } as SimRun;
  const another = { ...broken, id: 'bad-thrust', safeThrustToWeight: false };
  render(<SimHistory runs={[broken, aborted, another]} onRunsChange={() => {}} />);
  openTable();
  const cells = [...host.querySelectorAll('tr.motor-row .sr-only')];
  expect(cells.map(cell => cell.textContent)).toEqual([
    'Checks unavailable', 'Failed checks (some checks unavailable)', 'Failed checks (some checks unavailable)',
  ]);
  expect(cells[1]?.parentElement?.querySelector('[aria-hidden="true"]')?.textContent).toBe('⚠');
  expect(cells[1]?.parentElement?.title).toBe('Some checks unavailable');
  expect(flightNotes(aborted, units.METRIC_UNITS).comments).toEqual([]);

  const print = designPrintHtml({ tree: { name: 'Fixture', components: [] }, info, units: units.METRIC_UNITS,
    radiusMode: 'diameter', withMotors: true, appVersion: 'fixture', changedSince: null, run: aborted });
  expect(print).toContain('The flight stopped early');
  expect(print).toContain('Checks unavailable: landing');
  expect(print).not.toContain('Stale landing warning.');
  const csv = runsToCsv([aborted], units.METRIC_UNITS);
  expect(csv).toContain('SIM_ABORT');
  expect(csv).toContain('Flight incomplete');
  expect(csv).not.toContain('Stale landing warning.');
  const { headers, rows } = runsToTable([another], units.METRIC_UNITS);
  expect(rows[0]?.[headers.indexOf('Landing rate OK')]).toBe('Checks unavailable');
  expect(rows[0]?.[headers.indexOf('Thrust:weight OK')]).toBe('NO');
});

it('ignores unavailable lift-off, thrust and booster landing flags in History', () => {
  const broken: SimRun = { ...run(), safeLiftoffSpeed: false, safeThrustToWeight: false,
    safetyLimits: { minRodExitVelocity: 0, minThrustToWeight: 0, maxLandingRate: 0 },
    branches: [{ name: 'Booster', apogee: 100, tumbles: false, deployments: [], landingRate: 10, safeLandingRate: false }],
    comments: '', commentLevels: [], simWarnings: [] };
  render(<SimHistory runs={[broken]} onRunsChange={() => {}} />);
  openTable();
  expect(host.querySelector('tr.motor-row .sr-only')?.textContent).toBe('Checks unavailable');
});

it('preserves a missed deployment caution when the opening checks are unavailable', () => {
  const saved: SimRun = { ...run(), missedRecoveryDeployment: true, safetyLimits: { warnDeploymentVelocity: 0 }, comments: '', simWarnings: [] };
  render(<SimHistory runs={[saved]} onRunsChange={() => {}} />);
  openTable();
  expect(host.querySelector('tr.motor-row .sr-only')?.textContent).toBe('Caution (some checks unavailable)');
  // Dec21:S3b-b6
  render(<SimRunDetails run={saved} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  const row = [...host.querySelectorAll('tr')].find(r => r.firstElementChild?.textContent === 'Safe deployment');
  expect(row?.textContent).toContain('Missed deployment');
  expect(row?.textContent).toContain('opening-speed checks unavailable');
  const verdict = 'Missed deployment (caution) · opening-speed checks unavailable';
  const [csvHeaders, csvRow] = runsToCsv([saved]).split(/\r?\n/)
    .map(line => line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/));
  expect.soft(csvRow?.[csvHeaders!.indexOf('Safe deployment')]).toBe(verdict);
  const { headers, rows } = runsToTable([saved]);
  expect(rows[0]?.[headers.indexOf('Safe deployment')]).toBe(verdict);
  const print = designPrintHtml({ tree: defaultOracleTree, info: null, units: defaultOracleUnits[0]!,
    radiusMode: 'diameter', withMotors: true, appVersion: 'test', changedSince: [], run: saved });
  expect(print).toContain('Missed deployment (caution) · opening-speed checks unavailable');
});

it('Dec21:S3c-b11 explains an invalid saved delay vector and keeps the scalar summary', () => {
  const saved = { ...run(), optimumDelayS: 4.8, delayResolution: { policy: 'invalid', mounts: [] } } as unknown as SimRun;
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([saved]));
  render(<SimRunDetails run={loadRuns()[0]!} />);
  expect(host.textContent).toContain('Per-mount delays unavailable');
  expect(host.textContent).toContain('Legacy summary optimum 4.8 s');
});

it('Dec21:S3c-7 qualifies legacy optimum and recommendation cells in workbook mode', () => {
  const saved = { ...run(), boosterMotors: ['Booster motor'], optimumDelayS: 4.8, recommendedDelayS: 5 };
  const workbook = runsToTable([saved]);
  expect(workbook.rows[0]?.[workbook.headers.indexOf('Optimal delay (s)')])
    .toBe('Legacy summary optimum: 4.8 · Per-mount optima unavailable');
  expect(workbook.rows[0]?.[workbook.headers.indexOf('Recommended delay (s)')])
    .toBe('Legacy summary recommendation: 5 · Per-mount optima unavailable');
});

it.each([
  [0.9999, undefined], [3.0001, undefined], [2.1, { minStaticMargin: 5, maxStaticMargin: 1 }],
] as const)('exports the measured %s cal when the display uses words or the check is unavailable', (cal, safetyLimits) => {
  const saved = { ...run(), launchStaticMarginCal: cal, safetyLimits };
  const label = 'Static margin at launch guide exit (cal)';
  const [header, record] = runsToCsv([saved]).split('\n').map(line => line.split(','));
  expect(record?.[header!.indexOf(label)]).toBe(String(cal));
  const { headers, rows } = runsToTable([saved]);
  expect(rows[0]?.[headers.indexOf(label)]).toBe(cal);
});

it.each([
  { importedSummary: true, launchStaticMarginCal: 2.1 }, { launchStaticMarginCal: null }, { launchStaticMarginCal: Infinity },
] as const)('leaves the export margin blank for an imported or unavailable measurement (%j)', fields => {
  const saved = { ...run(), ...fields };
  const label = 'Static margin at launch guide exit (cal)';
  const [header, record] = runsToCsv([saved]).split('\n').map(line => line.split(','));
  expect(record?.[header!.indexOf(label)]).toBe('');
  const { headers, rows } = runsToTable([saved]);
  expect(rows[0]?.[headers.indexOf(label)]).toBe('');
});

it('preserves corrupt recorded limits and marks only the affected checks unavailable', () => {
  const legacy = { ...run(), id: 'legacy', safeLandingRate: true, comments: '', simWarnings: [] };
  const broken = { ...legacy, id: 'broken', launchStaticMarginCal: 2.1, launchGuideDesignValues: [], safetyLimits: {
    minRodExitVelocity: 0, maxDeploymentVelocity: 200, warnDeploymentVelocity: 10, maxLandingRate: -1,
    minStaticMargin: 5, maxStaticMargin: 1,
  } };
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([broken, legacy]));
  const saved = loadRuns().find(record => record.id === 'broken')!;
  expect(saved.safetyLimits).toEqual(broken.safetyLimits);
  render(<SimRunDetails run={saved} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  const verdict = (label: string) => [...host.querySelectorAll('tr')]
    .find(row => row.firstElementChild?.textContent === label)?.lastElementChild?.textContent;
  expect(verdict('Landing rate OK')).toBe('Checks unavailable');
  expect(verdict('Safe deployment')).toBe('Checks unavailable');
  expect(verdict('Thrust : weight OK (≥ 5:1)')).toMatch(/yes$/);
  expect(verdict('Static margin')).toBe('Checks unavailable');
  expect(verdict('Static margin at launch guide exit')).toContain('2.10');
  expect(host.textContent).not.toContain('Preferred opening speed ≤');
  render(<SimHistory runs={[saved]} onRunsChange={() => {}} />);
  openTable();
  expect(host.querySelector('tr.motor-row .sr-only')?.textContent).toBe('Checks unavailable');
  const print = designPrintHtml({ tree: { name: 'Fixture', components: [] }, info, units: units.METRIC_UNITS,
    radiusMode: 'diameter', withMotors: true, appVersion: 'fixture', changedSince: null, run: saved });
  expect(print).toContain('Checks unavailable: rod exit, preferred opening, opening caution ceiling, landing, minimum static margin, maximum static margin');
  expect(print).toContain('Launch stability: 2.10 cal');
  const [csvHeader, csvRow] = runsToCsv([saved], units.METRIC_UNITS).split('\n').map(line => line.split(','));
  expect(csvRow?.[csvHeader!.indexOf('Static margin at launch guide exit (cal)')]).toBe('2.1');
  expect(csvRow?.[csvHeader!.indexOf('Static margin OK')]).toBe('Checks unavailable');
  const { headers, rows } = runsToTable([saved, legacy], units.METRIC_UNITS);
  expect(rows.map(row => row[headers.indexOf('Landing rate OK')])).toEqual(['Checks unavailable', 'yes']);
  expect(rows[0]?.[headers.indexOf('Safe deployment')]).toBe('Checks unavailable');
  expect(rows[0]?.[headers.indexOf('Thrust:weight OK')]).toBe('yes');
  expect(rows[0]?.[headers.indexOf('Static margin at launch guide exit (cal)')]).toBe(2.1);
  expect(rows[0]?.[headers.indexOf('Static margin OK')]).toBe('Checks unavailable');
});

it('Dec21:S13a-13-2 names the recorded threshold in the thrust-to-weight check', () => {
  render(<SimRunDetails run={{ ...run(), thrustToWeightAtRod: 5.5, safeThrustToWeight: false,
    safetyLimits: { minThrustToWeight: 6 } }} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  const row = [...host.querySelectorAll('tr')].find(r => r.cells[0]?.textContent === 'Thrust : weight OK (≥ 6:1)');
  expect(row?.cells[1]?.textContent).toContain('NO');
});

it('Dec21:S13a-13-2 describes a thrust-to-weight threshold below display precision', () => {
  render(<SimRunDetails run={{ ...run(), thrustToWeightAtRod: 5.5, safeThrustToWeight: true,
    safetyLimits: { minThrustToWeight: 0.0001 } }} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  const row = [...host.querySelectorAll('tr')].find(r => r.cells[0]?.textContent === 'Thrust : weight OK (limit under 0.001:1)');
  expect(row?.cells[1]?.textContent).toBe('✓ yes');
});

it('preserves default reports, exports and sizing with the Dec21:BX-27 wording', () => {
  const flight = fakeResult();
  const landing = units.uiToSi('velocity', 'ft/s', 22);
  flight.series['Vz'] = flight.series.time.map((_, index) => index === flight.series.time.length - 1 ? -landing : 0);
  const soundSpeed = 256;
  const openingIndex = flight.series.time.indexOf(7);
  flight.series['Vs'] = flight.series.time.map(() => soundSpeed);
  flight.series.mach[openingIndex] = flight.series.velocity[openingIndex]! / soundSpeed;
  flight.summary.groundHitVelocity = landing;
  const legacy = flownAtBaseVersion({ ...run(flight), id: 'default-fixture', when: 0 });
  expect(legacy.deployments?.[0]?.openingSpeedBasis).toBe('airspeed');
  render(<SimRunDetails run={legacy} />);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
  const labels = [...host.querySelectorAll('tr')].flatMap(row => {
    const label = row.firstElementChild?.textContent ?? '';
    return /Landing rate OK|Safe deployment|Lift-off speed OK|Thrust : weight OK|Static margin/.test(label) ? [label] : [];
  });
  expect(labels).toHaveLength(6);
  const deploymentNote = [...host.querySelectorAll('.simdet-comments')]
    .find(p => p.textContent?.includes('A simulator opening-speed flag'))?.textContent;
  expect(deploymentNote).toBeDefined();
  const tree: RocketTree = { name: 'Big Dog 4in', components: [{ type: 'stage', children: [
    { type: 'bodytube', id: 'body', length: 0.37, outerRadius: 0.012, thickness: 0.001, children: [
      { type: 'parachute', id: 'main', name: 'Main', diameter: 0.28, cd: 0.8, deployEvent: 'apogee' },
    ] },
  ] }] };
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-01-01T12:00:00Z'));
  let printHtml: string;
  try {
    printHtml = designPrintHtml({ tree, info, units: units.INITIAL_UNITS, radiusMode: 'diameter',
      withMotors: true, appVersion: 'fixture', changedSince: null, run: { ...legacy, when: NaN } });
  } finally {
    vi.useRealTimers();
  }
  const sizing = recoverySizing({ tree, recovery: { state: 'ok', mass: 0.04, multiStage: false },
    deviceMass: () => null, presets: [], launch: DEFAULT_CONDITIONS });
  expect(sizing.state).toBe('ok');
  const outputs = {
    csvCommentsAndLabels: JSON.stringify([runsToCsv([legacy], units.INITIAL_UNITS), legacy.comments, labels]),
    deploymentNote,
    table: JSON.stringify(runsToTable([legacy], units.INITIAL_UNITS)),
    printHtml,
    sizing: JSON.stringify(sizing),
  };
  const digests = Object.fromEntries(Object.entries(outputs).map(([key, value]) =>
    [key, createHash('sha256').update(value!).digest('hex')]));
  expect(digests).toEqual(BASE_DEFAULT_DIGESTS);
});

const BASE_DEFAULT_DIGESTS = {
  // Dec21:S13a-13-2 includes the recorded thrust-to-weight minimum in the Results label.
  csvCommentsAndLabels: '711a1252d9fa188b59b7cd4415ca285534b9f4b8d53ebd4a3800e558a33bcfdb',
  deploymentNote: 'e2c5a3ebad7f28e54c122ed4c0a1580f17452b85c2d40f6ee694cab0fbede0ca',
  table: '824ece0aebfc52275c9e4c8ec95a381b12b878c7a6a3b8ab84019a5633f95e90',
  // Dec21:S7c-3 and Dec21:S7f-g4 change the mass disclosure and Mach and ratio formatting in print.
  printHtml: '63389d1cfde1432692043f9006b2ea0c0c7ac663c847e6a34e33fa2f9f071681',
  sizing: '90031109c06dddef69cb09316b8cf9f7c21149d8db516a36b3141f161ebb9f86',
};

it('pins default boundary output across surfaces with Dec21:BX-18 and Dec21:BX-27 wording', () => {
  const surfaces = { notes: [], checks: [], deploymentNote: [], csv: [], xlsxTable: [], printHtml: [] } as Record<string, string[]>;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-01-01T12:00:00Z'));
  try {
    for (const display of defaultOracleUnits) {
      localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: display }));
      const fixtures = defaultBoundaryRuns(display);
      expect(fixtures).toHaveLength(81);
      const runs = fixtures.map(({ run }) => run);
      for (const { run, value, measured, field } of fixtures) {
        expect(measured, `${run.id} ${field}`).toBeCloseTo(value, 10);
        act(() => root.render(<PrefsProvider key={display.velocity}><SimRunDetails key={run.id} run={run} /></PrefsProvider>));
        act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all details')!.click());
        const checks = [...host.querySelectorAll('h3')].find(heading => heading.textContent === 'Checks & motor')!
          .parentElement!.querySelectorAll('tr');
        expect(checks.length).toBeGreaterThanOrEqual(5);
        surfaces.checks!.push(JSON.stringify([...checks].map(row => [...row.cells].map(cell => cell.textContent))));
        const deploymentNote = [...host.querySelectorAll('.simdet-comments')]
          .find(p => p.textContent?.includes('A simulator opening-speed flag'))?.textContent;
        expect(deploymentNote).toBeTruthy();
        surfaces.deploymentNote!.push(deploymentNote!);
        surfaces.notes!.push(JSON.stringify([run.comments, run.commentLevels, run.commentAcks]));
        surfaces.printHtml!.push(designPrintHtml({ tree: defaultOracleTree, info: defaultOracleInfo, units: display,
          radiusMode: 'diameter', withMotors: true, appVersion: 'fixture', changedSince: null, run: { ...run, when: NaN } }));
      }
      surfaces.csv!.push(runsToCsv(runs, display));
      surfaces.xlsxTable!.push(JSON.stringify(runsToTable(runs, display)));
    }
  } finally {
    vi.useRealTimers();
  }
  const digests = Object.fromEntries(Object.entries(surfaces).map(([key, output]) =>
    [key, createHash('sha256').update(JSON.stringify(output)).digest('hex')]));
  expect(digests).toEqual(BASE_DEFAULT_BOUNDARY_DIGESTS);
}, 30_000); // renders 162 reports: 3.7 s in CI, over 5 s on a busy machine

const BASE_DEFAULT_BOUNDARY_DIGESTS = {
  notes: 'a304ff33722b6576095f88d7bacc08ba009c2c0c57b1b373126ce85229a7f736',
  // Dec21:S13a-13-2 includes the recorded thrust-to-weight minimum in the Results label.
  checks: '3cdd3019247a4631201bc825f1bb59e911c8cfc166cb82e4fff3c32f00f67665',
  deploymentNote: '318216744a945d1fd167c1e71a13833d67e7d9f2d65d524bb8ff7c87796ed6c7',
  csv: '351428ea33fa2cf0abc91452fceea4517f57b273fa23cb4320f497947d04f010',
  xlsxTable: 'c465a1f5e13c95eadf2fbc3b4175fd3d7aba9ade3d95ec40d7357be49a2489f9',
  // Dec21:S7c-3, Dec21:S7a-b10 and Dec21:S7f-g4 align the printed disclosures and formatting.
  printHtml: 'b3f108fdbccc4ee2c145a260642078a49be18075ee33f7d635c144144efc2bf6',
};
