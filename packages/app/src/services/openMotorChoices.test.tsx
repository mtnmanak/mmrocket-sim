// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { URL as NodeURL } from 'node:url';
import { act, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RocketTree } from '@online-openrocket/engine';
import { useTreeHistory } from '../hooks/useTreeHistory.js';
import { useNozzleFollow } from '../hooks/useNozzleFollow.js';
import { loadNozzleDb, nozzleForMotorId, publishedExitSync } from './nozzleDb.js';
import { stageMotors, type StageMotors } from './nozzleFollow.js';
import { withFlownNozzles } from './flownNozzles.js';
import { designFingerprint, type DesignSnapshot } from './dirtyState.js';
import { IMPERIAL_UNITS, INITIAL_UNITS } from '../prefs/units.js';
import { getCatalogue, MOTOR_DB, MOTOR_DB_DATE, setCatalogueOverlay } from './motorDb.js';
import { delayConstraint, delayOptions, delayPolicy } from './motorDelayPolicy.js';
import { matchImportedMotor, mountMotorFromDb, withMountCount, type fetchSpecByDigest } from './motorMatch.js';
import { toOrkMotor } from './orkExportMotors.js';
import { exportOrk, importOrk } from './orkFile.js';
import { defaultTree, motorMounts } from '../tree/treeModel.js';
import { exToDbEntry, parseEng, type ExMotor } from './exMotors.js';
import { isMotorOpenCaution, motorOpenCautions, planConfigSwitch, resolveImportMotors, type ImportedDesign } from './importApply.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { applyOpenMotorChoices, collectOpenMotorIdentities, commitOpenMotorChoices, refreshOpenMotorFileIds, type OpenMotorState } from './openMotorChoices.js';
import { importRkt } from './rocksimFile.js';
import { labelMotor, listedCustomDmsMotor } from './motorLabels.testSupport.js';
import * as thrustcurve from './thrustcurve.js';
import * as design from '../model/design.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const fetchSpec = vi.fn<typeof fetchSpecByDigest>(async (row, delay) => ({
  designation: row.designation, diameter: row.diameter / 1000, length: row.length / 1000,
  times: [0, 1], thrusts: [0, 1], masses: [0.1, 0.05], cgX: 0.05, ejectionDelay: delay,
}));
afterEach(() => setCatalogueOverlay(null));
const ref = { manufacturer: 'Enerjet', designation: 'F67', diameter: 0.0286, length: 0.127,
  delay: 6, digest: 'file-digest', motorType: 'single', ignitionEvent: 'burnout', ignitionDelay: 1.5 };
const shortFixture = parseEng('F67 28.6 127 6 0.043 0.112 Enerjet\n0 0\n0.1 80\n1 0')[0]!;
const classic = { ...exToDbEntry(shortFixture), motorId: 'fixture-classic', manufacturerAbbrev: 'AeroTech',
  designation: 'F67C', commonName: 'F67', diameter: 29, delays: '4,6,9', propInfo: 'Classic' };
const white = { ...classic, motorId: 'fixture-white', designation: 'F67W', propInfo: 'White Lightning' };
const catalogue = [classic, white];
const catalogueDelayFixture = () => MOTOR_DB.find(m => m.type === 'SU' && delayPolicy(m).kind === 'unknown')!;

it('Dec21:S1e-b3 a file motor answer preserves its listed custom delay', async () => {
  const row = listedCustomDmsMotor;
  const reference = { ...ref, designation: 'Unknown motor', manufacturer: row.manufacturerAbbrev, delay: 5,
    length: row.length / 1000, diameter: row.diameter / 1000 };
  const tree = defaultTree();
  const mountId = motorMounts(tree)[0]!.id!;
  const state = { tree, mountMotors: {}, savedConfigs: [], unmatchedRefs: { [mountId]: reference } };
  const group = { key: 'motor', ref: reference, candidates: [row], carriedBy: [],
    locations: [{ configId: null, mountId, ref: reference }] };
  const next = await applyOpenMotorChoices(state, null, [group], { motor: { kind: 'catalogue', motor: row } }, fetchSpec);
  expect(next.mountMotors[mountId]?.spec.ejectionDelay).toBe(5);
  expect(next.mountMotors[mountId]?.meta.availableDelays).not.toContain(5);
  expect(next.motorNotes.added).toContainEqual({ kind: 'I12.listed-custom-delay', tier: 'information',
    text: expect.stringMatching(/I175WS.*5 s.*Allowed delay: 6 to 13 s/) });
});

it('Dec21:S1e-g3 retires the file delay line when the user leaves the mount empty', async () => {
  const row = listedCustomDmsMotor;
  const reference = { ...ref, designation: row.designation, manufacturer: row.manufacturerAbbrev, delay: 5,
    length: row.length / 1000, diameter: row.diameter / 1000 };
  const tree = defaultTree();
  const mountId = motorMounts(tree)[0]!.id!;
  const loaded = await matchImportedMotor(reference, { catalogue: [row], fetchSpec });
  const state = { tree, mountMotors: { [mountId]: loaded.motor! }, savedConfigs: [], unmatchedRefs: {} };
  const group = { key: 'motor', ref: reference, candidates: [row], carriedBy: [],
    locations: [{ configId: null, mountId, ref: reference }] };
  const next = await applyOpenMotorChoices(state, null, [group], { motor: { kind: 'empty' } }, fetchSpec);
  expect(next.mountMotors[mountId]).toBeUndefined();
  expect([...next.motorNotes.removed]).toContainEqual(expect.stringMatching(/I175WS.*5 s.*Allowed delay: 6 to 13 s/));
});

it('codes a too-wide nozzle exit once when the same motor is chosen for two mounts', async () => {
  const reference = { ...ref, manufacturer: classic.manufacturerAbbrev, designation: classic.designation,
    diameter: 0.032, statedNozzleExitM: 0.031 };
  const state = { tree: { components: [] }, mountMotors: {}, savedConfigs: [], unmatchedRefs: { m: reference, n: reference } };
  const group = { key: 'motor', ref: reference, candidates: [classic], carriedBy: [],
    locations: ['m', 'n'].map(mountId => ({ configId: null, mountId, ref: reference })) };
  const next = await applyOpenMotorChoices(state, null, [group], { motor: { kind: 'catalogue', motor: classic } }, fetchSpec);
  expect(Object.values(next.mountMotors).map(motor => motor.meta.statedNozzleExitM)).toEqual([undefined, undefined]);
  expect(next.motorNotes.added.filter(line => line.text.includes('31 mm nozzle exit'))).toEqual([{
    kind: 'I11.motor-nozzle-exit-too-wide', tier: 'caution',
    text: expect.stringContaining('Motor “F67C” (2 mounts): the file states a 31 mm nozzle exit'),
  }]);
});

it('App retires every caution that a loaded motor brings when an answer replaces it', () => {
  const lines = motorOpenCautions(['Motor “A”: the file states a 40 mm nozzle exit, but the case is 29 mm wide. The app ignored this exit.', 'Any other caution.']);
  expect(lines.map(line => line.kind)).toEqual(['I11.motor-nozzle-exit-too-wide', 'I12.motor-unconfirmed']);
  expect(lines.every(line => isMotorOpenCaution(line.kind))).toBe(true);
  const app = readFileSync(new NodeURL('../App.tsx', import.meta.url), 'utf8');
  expect(app).toContain('((isMotorOpenCaution(line.kind) || isFileDelayNote(line.kind)) && motorNotes.removed.has(line.text))');
});

it.each(['alternate', 'empty', 'empty with an unmatched mount'] as const)('W2-a stages a clustered RockSim booster from the confirmed %s choice', async choice => {
  const body = (serial: number) => `<BodyTube><SerialNo>${serial}</SerialNo>
    <OD>40</OD><ID>38</ID><Len>300</Len><IsMotorMount>1</IsMotorMount></BodyTube>`;
  const engine = (serial: number, delay: number, code: string) => `<EngineSet><EngineCode>${code}</EngineCode>
    <EngineMfg>AeroTech</EngineMfg><MountSerialNo>${serial}</MountSerialNo>
    <EjectionDelay>${delay}</EjectionDelay><IgnitionDelay>${serial === 3 ? 1.1 : 0}</IgnitionDelay></EngineSet>`;
  const rows = [{ ...classic, designation: 'F65C', delays: '3' }, { ...white, delays: '6' }];
  const alternate = { ...rows[0]!, motorId: 'fixture-alternate', delays: '6' };
  const unmatched = choice === 'empty with an unmatched mount';
  const imported = importRkt(`<RockSimDocument><DesignInformation><RocketDesign><StageCount>2</StageCount>
    <Stage3Parts>${body(3)}</Stage3Parts><Stage2Parts>${body(1)}${body(2)}${unmatched ? body(4) : ''}</Stage2Parts><Stage1Parts/>
    <SimulationResultsList><SimulationResults><Stage3Engines>${engine(3, 6, 'F67W')}</Stage3Engines>
      <Stage2Engines>${engine(1, 3, 'F65C')}${engine(2, 6, 'F67W')}${unmatched ? engine(4, 3, 'Z999') : ''}</Stage2Engines>
    </SimulationResults></SimulationResultsList></RocketDesign></DesignInformation></RockSimDocument>`, { catalogue: rows });
  const config = imported.configs![0]!;
  const resolved = await resolveImportMotors(imported, r => matchImportedMotor(r, { catalogue: rows, fetchSpec, exMotors: [] }));
  const mountMotors = Object.fromEntries(Object.entries(resolved.working).flatMap(([id, result]) => result.motor ? [[id, result.motor]] : []));
  const upperId = Object.keys(config.motors).find(id => config.motors[id]?.ignitionDelay === 1.1)!;
  const chosenId = Object.keys(config.motors).find(id => config.motors[id]?.designation === 'F65C')!;
  const ref = config.motors[chosenId]!;
  expect(mountMotors[upperId]?.ignition).toEqual({ event: 'burnout', delay: 1.1 });
  const unmatchedRefs = Object.fromEntries(Object.entries(config.motors).filter(([id]) => !mountMotors[id]));
  const state = { tree: imported.tree, mountMotors, savedConfigs: [{ ...config, motors: mountMotors, unmatchedRefs }], unmatchedRefs };
  const next = await applyOpenMotorChoices(state, config.id, [{
    key: 'booster', ref, candidates: [alternate], locations: [{ configId: config.id, mountId: chosenId, ref }], carriedBy: [],
  }], { booster: choice === 'alternate' ? { kind: 'catalogue', motor: alternate } : { kind: 'empty' } },
  fetchSpec, INITIAL_UNITS, imported);
  expect(next.mountMotors[chosenId]?.spec.ejectionDelay).toBe(choice === 'alternate' ? 6 : undefined);
  expect(next.mountMotors[upperId]?.ignition).toEqual({ event: 'ejectioncharge', delay: 1.1 });
  expect(next.savedConfigs[0]?.ignitions?.[upperId]).toEqual({ event: 'ejectioncharge', delay: 1.1 });
  expect(Object.values(next.unmatchedRefs).map(motor => motor.designation)).toEqual(unmatched ? ['Z999'] : []);
  expect(next.stagingNotes?.previousNotes.join(' ')).toContain('different delays');
});

async function fixture(source = ref, working: Record<string, typeof ref> = { m: source, n: source }, exMotors: ExMotor[] = []) {
  const imported: ImportedDesign = {
    name: 'Two mounts', tree: { components: [] }, notes: ['Keep this unrelated warning.'],
    chosenConfigId: 'a', motors: working,
    configs: [
      { id: 'a', name: 'First', isDefault: true, deployments: {}, separations: {}, motors: working },
      { id: 'b', name: 'Second', isDefault: false, deployments: {}, separations: {}, motors: { m: { ...source, delay: 9 } } },
      { id: 'c', name: 'Other maker', isDefault: false, deployments: {}, separations: {}, motors: { m: { ...ref, manufacturer: 'AeroTech', designation: 'F67C' } } },
    ],
  };
  const resolved = await resolveImportMotors(imported, r => matchImportedMotor(r, { catalogue, fetchSpec, exMotors }));
  const snapshot: DesignSnapshot = {
    tree: imported.tree, launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null }, activeConfigId: 'a',
    mountMotors: Object.fromEntries(Object.entries(resolved.working).map(([id, result]) => [id, result.motor!])),
    savedConfigs: imported.configs!.map(c => ({ ...c, motors: Object.fromEntries(
      Object.entries(c.id === 'a' ? resolved.working : resolved.configResults![c.id]!).map(([id, result]) => [id, result.motor!])) })),
  };
  const state = { tree: snapshot.tree, mountMotors: snapshot.mountMotors, savedConfigs: snapshot.savedConfigs, unmatchedRefs: {} };
  return { imported, resolved, snapshot, state, groups: collectOpenMotorIdentities(imported, resolved, snapshot) };
}

function offerCatalogueRow(group: Awaited<ReturnType<typeof fixture>>['groups'][number], row: typeof MOTOR_DB[number]) {
  return { ...group, candidates: [...group.candidates, row],
    locations: group.locations.map(location => ({ ...location, candidates: [...location.candidates ?? [], row] })) };
}

it('formats each maker question configuration once and preserves carrier order', async () => {
  const motors = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`mount-${i}`, ref]));
  const { imported, resolved, snapshot } = await fixture(ref, motors, [shortFixture,
    { ...shortFixture, motorId: `${shortFixture.motorId}-variant` }]);
  snapshot.tree = { components: [{ type: 'stage', children: Object.keys(motors).map((id, i) => ({
    type: 'innertube', id, name: `Tube ${i}`, motorMount: true,
  })) }] };
  const label = vi.spyOn(design, 'savedConfigLabel');
  try {
    const group = collectOpenMotorIdentities(imported, resolved, snapshot)[0]!;
    expect(group.carriedBy.slice(0, 32)).toEqual(Object.keys(motors).map((_, i) => `Tube ${i} (mount ${i + 1}) — First`));
    expect(label).toHaveBeenCalledTimes(2);
  } finally {
    label.mockRestore();
  }
});

it('indexes answered maker locations before refreshing file motor IDs', async () => {
  const { state } = await fixture();
  const mounts = Array.from({ length: 32 }, (_, i) => ({
    type: 'innertube' as const, id: `mount-${i}`, motorMount: true, outerRadius: 0.01, thickness: 0.001,
  }));
  const tree: RocketTree = { components: [{ type: 'stage', children: mounts }] };
  const chosen = state.mountMotors.m!;
  const mountMotors = Object.fromEntries(mounts.map(m => [m.id, chosen]));
  let reads = 0;
  const locations = mounts.map(m => ({ get configId() { reads++; return null; }, mountId: m.id, ref }));
  const result = refreshOpenMotorFileIds(tree, { ...state, mountMotors, savedConfigs: [] }, null,
    [{ key: 'question', ref, candidates: catalogue, carriedBy: [], locations }]);
  expect(result.components[0]!.children!.map(m => m['fileMotorIds'])).toEqual(mounts.map(() => [chosen.meta.motorId]));
  expect(reads).toBe(32);
});

describe('ask at open choices', () => {
  it('ORK111-EXIT keeps an exit when the file’s own EX motor is found and drops it on a catalogue substitute', async () => {
    const source = { ...ref, statedNozzleExitM: 0.009 };
    const secondEx = { ...shortFixture, motorId: `${shortFixture.motorId}-variant` };
    const { state, groups } = await fixture(source, { m: source, n: source }, [shortFixture, secondEx]);
    const group = groups[0]!;
    expect(group).toBeDefined();
    const exact = await applyOpenMotorChoices(state, 'a', groups, {
      [group.key]: { kind: 'ex', motor: shortFixture },
    }, fetchSpec);
    expect(exact.mountMotors.m!.meta.statedNozzleExitM).toBe(0.009);
    const alternate = await applyOpenMotorChoices(state, 'a', groups, {
      [group.key]: { kind: 'catalogue', motor: group.candidates[1]! },
    }, fetchSpec);
    expect(alternate.mountMotors.m!.meta.statedNozzleExitM).toBeUndefined();
  });

  it.each(['confirm', 'replace', 'EX alongside confirmed mounts'] as const)(
    'PREF-1 updates three-line curve disclosures on %s', async action => {
      const source = { ...ref, digest: 'c'.repeat(32), matchContext: { source: 'rocksim' as const }, rktBurnTimeS: 2 };
      const files = vi.spyOn(thrustcurve, 'bundledSimFiles').mockImplementation(async motorId => [{
        simfileId: `curve-${motorId}`, source: 'cert', format: 'RASP', digests: ['a'.repeat(32)],
        samples: [{ time: 0, thrust: 0 }, { time: 0.1, thrust: 60 }, { time: 2, thrust: 0 }],
      }]);
      try {
        const working = { m: source, n: source, p: source };
        const secondEx = { ...shortFixture, motorId: `${shortFixture.motorId}-variant` };
        const { imported, resolved, snapshot, state, groups } = await fixture(source, working, [shortFixture, secondEx]);
        const group = groups[0]!;
        expect(groups).toHaveLength(1);
        expect(group.locations).toHaveLength(4);
        const loaded = state.mountMotors.m!;
        const [maker, rocksim, digest] = loaded.openNote!.split('\n');
        expect(maker).toContain('the file names Enerjet');
        expect(maker).toContain('Your imported EX motors include 2');
        expect(rocksim).toContain('this RockSim record stores');
        expect(digest).toContain('saved with in desktop OR');
        const [original, alternate] = group.candidates;
        const replacing = action === 'replace';
        const mixing = action === 'EX alongside confirmed mounts';
        // Different offers make independently answerable identities whose curve notes are identical.
        resolved.working.p!.otherMaker = { ref: source, candidates: [original!] };
        const answered = mixing ? collectOpenMotorIdentities(imported, resolved, snapshot) : groups;
        const exGroup = answered.find(g => g.locations.some(l => l.mountId === 'p'))!;
        if (mixing) expect(exGroup.locations).toHaveLength(1);
        fetchSpec.mockClear();
        const next = await applyOpenMotorChoices(state, 'a', answered, {
          [group.key]: { kind: 'catalogue', motor: replacing ? alternate! : original! },
          ...(mixing ? { [exGroup.key]: { kind: 'ex' as const, motor: shortFixture } } : {}),
        }, fetchSpec);
        if (mixing) {
          expect(next.mountMotors.p!.meta.exMotorId).toBe(shortFixture.motorId);
          expect(next.mountMotors.p!.openNote).toBeUndefined();
          expect(next.savedConfigs[0]!.motors.p!.openNote).toBeUndefined();
        }
        if (replacing) {
          const lines = next.mountMotors.m!.openNote?.split('\n');
          expect(lines).toHaveLength(2);
          expect(lines![0]).toContain('this RockSim record stores');
          expect(lines![1]).toContain('saved with in desktop OR');
          expect(lines!.every(line => line.includes(`/simfiles/curve-${alternate!.motorId}/`))).toBe(true);
        } else {
          expect(next.mountMotors.m!.openNote).toBe([rocksim, digest].join('\n'));
          expect(next.mountMotors.m!.spec).toBe(loaded.spec);
          expect(fetchSpec).not.toHaveBeenCalled();
        }
        const inactive = next.savedConfigs[1]!.motors.m!.openNote;
        if (replacing) expect(inactive).toContain(`/simfiles/curve-${alternate!.motorId}/`);
        else expect(inactive).toBe(state.savedConfigs[1]!.motors.m!.openNote!.split('\n').slice(1).join('\n'));
        const previousNotes = [maker!, rocksim!, digest!].map(line => withMountCount(line, 3));
        const kept = next.mountMotors.m!.openNote!.split('\n');
        expect([...next.motorNotes.removed]).toEqual(replacing || mixing ? previousNotes : [previousNotes[0]]);
        expect(next.motorNotes.added.map(line => line.text)).toEqual(replacing || mixing
          ? kept.map(line => withMountCount(line, mixing ? 2 : 3)) : []);
      } finally { files.mockRestore(); }
    });

  it.each(['E6-RCT', 'F13-RCT', 'N3120X-PS'])('does not transfer a finite charge to a replacement %s', async designation => {
    const row = { ...labelMotor(designation, 'AeroTech', `chosen-${designation}`), delays: '4,6,8,P' };
    const charged = labelMotor('F67', 'Enerjet');
    const source = { ...ref, diameter: row.diameter / 1000, length: row.length / 1000 };
    const choice = { kind: 'catalogue' as const, motor: row };
    const group = { key: 'replacement', ref: source, candidates: [row], carriedBy: [],
      locations: [{ configId: null, mountId: 'm', ref: source }] };
    const ignition = { event: 'launch' as const, delay: 0 };
    const old = mountMotorFromDb(charged, await fetchSpec(charged, source.delay), source.delay, ignition);
    const state = { tree: { components: [] }, mountMotors: { m: old }, savedConfigs: [], unmatchedRefs: {} };
    const next = await applyOpenMotorChoices(state, null, [group], { replacement: choice }, fetchSpec);
    expect(next.mountMotors.m?.spec.ejectionDelay).toBe(Infinity);
    expect(fetchSpec).toHaveBeenLastCalledWith(row, Infinity, source.digest);

    const saved = mountMotorFromDb(row, await fetchSpec(row, 8), 8, ignition);
    const kept = await applyOpenMotorChoices({ ...state, mountMotors: { m: saved } }, null, [group],
      { replacement: choice }, fetchSpec);
    expect(kept.mountMotors.m?.spec.ejectionDelay).toBe(8);
  });

  it('S7a-4 separates identical references with different offers', async () => {
    const { imported, resolved, snapshot } = await fixture();
    const result = resolved.working.n!;
    const alternate = { ...result.otherMaker!.candidates[0]!, motorId: 'different-offer' };
    resolved.working.n = { ...result, otherMaker: { ref, candidates: [alternate] } };
    expect(collectOpenMotorIdentities(imported, resolved, snapshot).map(group => group.locations.map(l => l.mountId)))
      .toEqual([['m', 'm'], ['n']]);
  });

  it('S7a-4 checks the length of an imported EX motor against the answered question', async () => {
    const { state, groups } = await fixture();
    const short = shortFixture;
    const next = await applyOpenMotorChoices(state, 'a', groups, { [groups[0]!.key]: { kind: 'ex', motor: short } }, fetchSpec);
    expect(next.mountMotors.m?.meta.exMotorId).toBe(short.motorId);
    const group = groups[0]!;
    const longer = { ...ref, length: 0.2 };
    const distinct = { ...group, ref: longer, locations: group.locations.map(l => ({ ...l, ref: longer })) };
    await expect(applyOpenMotorChoices(state, 'a', [distinct], { [group.key]: { kind: 'ex', motor: short } }, fetchSpec))
      .rejects.toThrow(/motors offered/);
    const reopen = { catalogue: [], exMotors: [short], fetchSpec };
    expect((await matchImportedMotor(ref, reopen)).motor?.meta.exMotorId).toBe(short.motorId);
    expect((await matchImportedMotor(longer, reopen)).motor).toBeUndefined();
  });

  it.each(['before', 'during'] as const)('S7a-4 validates offered dimensions against the catalogue captured at Apply (%s change)', async when => {
    const original = MOTOR_DB[0]!;
    const changed = { ...original, length: original.length + 50 };
    const reference = { ...ref, diameter: original.diameter / 1000, length: original.length / 1000 };
    const group = { key: 'g', ref: reference, candidates: [original], carriedBy: [],
      locations: [{ configId: null, mountId: 'm', ref: reference, candidates: [original] }] };
    const install = () => setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: new Date().toISOString(),
      liveCount: MOTOR_DB.length, added: [], changed: [{ motorId: original.motorId, before: original, after: changed,
        fields: ['length'] }], removed: [], rejected: [] });
    const load = vi.fn<typeof fetchSpecByDigest>(async (row, delay) => {
      if (when === 'during') install();
      return fetchSpec(row, delay);
    });
    if (when === 'before') install();
    const applied = applyOpenMotorChoices({ tree: { components: [] }, mountMotors: {}, savedConfigs: [], unmatchedRefs: {} },
      null, [group], { g: { kind: 'catalogue', motor: original } }, load);
    if (when === 'before') await expect(applied).rejects.toMatchObject({ questionKey: 'g' });
    else expect((await applied).mountMotors.m?.spec.length).toBeCloseTo(original.length / 1000, 10);
    expect(load).toHaveBeenCalledTimes(when === 'before' ? 0 : 1);
  });

  it.each(['diameter', 'length', 'digest'] as const)('S7a-4 separates confirmation questions with different %s evidence', async field => {
    const { imported, resolved, snapshot, state } = await fixture();
    const other = { ...ref, [field]: field === 'digest' ? 'other-digest' : ref[field] * 2 };
    const result = resolved.working.n!;
    imported.motors.n = other;
    imported.configs![0]!.motors.n = other;
    resolved.working.n = { ...result, otherMaker: { ...result.otherMaker!, ref: other } };
    const groups = collectOpenMotorIdentities(imported, resolved, snapshot);
    expect(groups.map(group => group.locations.map(location => location.mountId))).toEqual([['m', 'm'], ['n']]);
    const alternative = { ...result.otherMaker!.candidates[0]!, motorId: 'alternative' };
    resolved.working.n = { ...result, otherMaker: { ref: other, candidates: [alternative] } };
    const distinctOffers = collectOpenMotorIdentities(imported, resolved, snapshot);
    const [first, second] = distinctOffers;
    await expect(applyOpenMotorChoices(state, 'a', distinctOffers, {
      [first!.key]: { kind: 'catalogue', motor: first!.candidates[0]! },
      [second!.key]: { kind: 'catalogue', motor: first!.candidates[0]! },
    }, fetchSpec)).rejects.toThrow(/motors offered/);
    const accepted = await applyOpenMotorChoices(state, 'a', distinctOffers, {
      [first!.key]: { kind: 'catalogue', motor: first!.candidates[0]! },
      [second!.key]: { kind: 'catalogue', motor: alternative },
    }, fetchSpec);
    expect(accepted.mountMotors.n?.meta.motorId).toBe(alternative.motorId);
  });

  it('keeps dimension-matched defaults in separate groups for the same file name', async () => {
    const byDesignation = Map.groupBy(MOTOR_DB, row => row.designation);
    const rivals = [...byDesignation.values()].map(rows => rows.filter(r => r.diameter > 0 && r.length > 0))
      .find(rows => rows.length === 2 && rows[0]!.manufacturerAbbrev !== rows[1]!.manufacturerAbbrev
        && Math.abs(rows[0]!.diameter - rows[1]!.diameter) > 8)!;
    const sizes = rivals.map(row => ({ ...ref, manufacturer: 'Unlisted maker', digest: undefined,
      designation: row.designation, diameter: row.diameter / 1000, length: row.length / 1000 }));
    const working = Object.fromEntries(await Promise.all(sizes.map(async (size, i) => [
      String(i), await matchImportedMotor(size, { fetchSpec, exMotors: [] }),
    ] as const)));
    const { imported: template, snapshot } = await fixture();
    const imported = { ...template, chosenConfigId: undefined, configs: undefined,
      motors: Object.fromEntries(sizes.map((size, i) => [String(i), size])) };
    const mountMotors = Object.fromEntries(Object.entries(working).map(([id, match]) => [id, match.motor!]));
    const groups = collectOpenMotorIdentities(imported, { working, configs: {} }, snapshot);
    expect(groups.map(g => g.locations.length)).toEqual([1, 1]);
    const state = { tree: imported.tree, mountMotors, savedConfigs: [], unmatchedRefs: {} };
    const choices = Object.fromEntries(groups.map(g => [g.key, { kind: 'catalogue' as const, motor: g.candidates[0]! }]));
    const applied = await applyOpenMotorChoices(state, null, groups, choices, fetchSpec);
    expect(Object.values(applied.mountMotors).map(m => m.meta.motorId)).toEqual(rivals.map(row => row.motorId));
  });

  it.each(['diameter', 'length', 'candidate order'] as const)('splits the file identity when only %s differs', async fact => {
    const { imported, resolved, snapshot } = await fixture();
    const first = resolved.working.m!;
    const evidence = first.otherMaker!;
    expect(evidence.candidates.length).toBeGreaterThan(1);
    const secondRef = fact === 'candidate order' ? ref : { ...ref, [fact]: ref[fact] + 0.001 };
    const candidates = fact === 'candidate order' ? [...evidence.candidates].reverse() : evidence.candidates;
    const groups = collectOpenMotorIdentities(
      { ...imported, configs: undefined, chosenConfigId: undefined, motors: { m: ref, n: secondRef } },
      { ...resolved, working: { m: first, n: { ...first, otherMaker: { ...evidence, ref: secondRef, candidates } } } },
      snapshot,
    );
    expect(groups.map(group => group.locations.map(location => location.mountId))).toEqual([['m'], ['n']]);
  });

  it.each(['accept', 'replace', 'empty'] as const)('J23-L2 r4 only the answered file locations grant provenance (%s)', async choice => {
    const { state, groups } = await fixture();
    const tree = defaultTree();
    const mountId = motorMounts(tree)[0]!.id!;
    const old = state.mountMotors.m!;
    motorMounts(tree)[0]!['fileMotorIds'] = [old.meta.motorId!, 'other-file'];
    const link = { ...old, meta: { ...old.meta, motorId: 'link-wide' }, spec: { ...old.spec, diameter: 0.1 } };
    const otherFile = { ...old, meta: { ...old.meta, motorId: 'other-file' } };
    const group = { ...groups[0]!, locations: [{ configId: 'b', mountId, ref }] };
    const row = group.candidates.find(m => m.motorId !== old.meta.motorId)!;
    const next = await applyOpenMotorChoices({ tree, mountMotors: { [mountId]: link }, unmatchedRefs: {},
      savedConfigs: [
        { id: 'a', name: null, isDefault: true, motors: { [mountId]: link } },
        { id: 'b', name: null, isDefault: false, motors: { [mountId]: old } },
        { id: 'c', name: null, isDefault: false, motors: { [mountId]: otherFile } },
      ] }, 'a', [group], { [group.key]: choice === 'empty' ? { kind: 'empty' }
      : { kind: 'catalogue', motor: choice === 'accept' ? group.candidates.find(m => m.motorId === old.meta.motorId)! : row } }, fetchSpec);
    const ids = motorMounts(next.tree)[0]!['fileMotorIds'];
    expect(ids).not.toContain('link-wide');
    expect(ids).toContain('other-file');
    if (choice === 'accept') {
      expect(ids).toContain(old.meta.motorId);
      expect(next.tree).toBe(tree);
    } else {
      expect(ids).not.toContain(old.meta.motorId);
      if (choice === 'replace') expect(ids).toContain(row.motorId);
    }
  });
  it.each([false, true])('J4 S7a-g6 preserves explicit Auto or applies the chosen every-delay default (%s)', async every => {
    const { state, groups } = await fixture();
    const old = { ...state.mountMotors.m!, meta: { ...state.mountMotors.m!.meta, autoDelay: true },
      spec: { ...state.mountMotors.m!.spec, ejectionDelay: 0 } };
    const row = { ...catalogueDelayFixture(), motorId: 'choice-test', delays: '0,3,5' };
    const source = { ...ref, autoDelay: true as const, ...(every ? { rktEveryDelay: true as const } : {}) };
    const group = { ...offerCatalogueRow(groups[0]!, row), locations: [{ configId: null, mountId: 'm', ref: source }] };
    const next = await applyOpenMotorChoices({ ...state, mountMotors: { m: old } }, null,
      [group], { [group.key]: { kind: 'catalogue', motor: row } }, fetchSpec);
    expect(next.mountMotors.m!.spec.ejectionDelay).toBe(5);
    expect(next.mountMotors.m!.meta.autoDelay === true).toBe(!every);
  });
  it.each([
    ['F25W', false, true, 9], ['F25W', true, false, 9], ['HP-I65W', false, false, Infinity],
  ] as const)('chooses %s with every-delay %s and preserves only the intended delay/Auto setting', async (designation, every, expectAuto, expectDelay) => {
    const { state, groups } = await fixture();
    const oldMotor = state.mountMotors.m!;
    const old = { ...oldMotor, meta: { ...oldMotor.meta, autoDelay: designation === 'F25W' },
      spec: { ...oldMotor.spec, ejectionDelay: 7 } };
    const row = { ...classic, motorId: 'choice-policy', designation, delays: designation === 'F25W' ? '4,6,7,9' : 'P' };
    const source = { ...ref, delay: 7, ...(every ? { rktEveryDelay: true as const } : {}) };
    const group = { ...offerCatalogueRow(groups[0]!, row), locations: [{ configId: null, mountId: 'm', ref: source }] };
    const next = await applyOpenMotorChoices({ ...state, mountMotors: { m: old } }, null,
      [group], { [group.key]: { kind: 'catalogue', motor: row } }, fetchSpec);
    const mounted = next.mountMotors.m!;
    expect(mounted.spec.ejectionDelay).toBe(expectDelay);
    expect(mounted.meta.autoDelay === true).toBe(expectAuto);
    if (designation === 'HP-I65W') expect(mounted.label).toBe('I65W-PS');
  });
  it.each(['kept', 'above the shipped delay', 'zero'] as const)(
    'Dec21:S1e-g1 answers with an adjustable motor: the file delay is %s', async which => {
      const { state, groups } = await fixture();
      const shipped = MOTOR_DB.find(m => { const c = delayConstraint(m);
        return c?.kind === 'adjustable' && !c.settings && c.minimumDelay === undefined && c.shippedDelay >= 9
          && !delayOptions(m).includes(0) && [3, 5, 7].some(d => !delayOptions(m).includes(d)); })!;
      const inRange = [3, 5, 7].find(d => !delayOptions(shipped).includes(d))!;
      const constraint = delayConstraint(shipped);
      const limit = constraint?.kind === 'adjustable' ? constraint.shippedDelay : NaN;
      const delay = which === 'kept' ? inRange : which === 'zero' ? 0 : limit + 1;
      const old = { ...state.mountMotors.m!, spec: { ...state.mountMotors.m!.spec, ejectionDelay: delay } };
      const source = { ...ref, delay };
      const group = { ...offerCatalogueRow(groups[0]!, shipped), locations: [{ configId: null, mountId: 'm', ref: source }] };
      const next = await applyOpenMotorChoices({ ...state, mountMotors: { m: old } }, null,
        [group], { [group.key]: { kind: 'catalogue', motor: shipped } }, fetchSpec);
      expect(next.mountMotors.m!.spec.ejectionDelay).toBe(which === 'kept' ? inRange : thrustcurve.defaultDelay(shipped));
      expect(next.mountMotors.m!.meta.autoDelay).toBeUndefined();
    });
  it('Dec21:S7f-2 uses one catalogue across an Auto mount and its saved copy', async () => {
    const shipped = MOTOR_DB.find(m => { const c = delayConstraint(m); return c?.kind === 'adjustable' && !c.settings
      && c.shippedDelay >= 9 && thrustcurve.defaultDelay(m) === c.shippedDelay && /-\d+A$/.test(m.designation); })!;
    const first = thrustcurve.defaultDelay(shipped)!;
    const refreshed = { ...shipped, designation: shipped.designation.replace(/-\d+A$/, `-${first + 1}A`), delays: `${first + 1}` };
    const { state, groups } = await fixture();
    const old = { ...state.mountMotors.m!, meta: { ...state.mountMotors.m!.meta, autoDelay: true },
      spec: { ...state.mountMotors.m!.spec, ejectionDelay: first } };
    const source = { ...ref, delay: 5 };
    const group = { ...offerCatalogueRow(groups[0]!, shipped), locations: [{ configId: 'a', mountId: 'm', ref: source }] };
    const refreshing: typeof fetchSpecByDigest = async (row, delay) => {
      setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: new Date().toISOString(), liveCount: MOTOR_DB.length, added: [],
        changed: [{ motorId: shipped.motorId, before: shipped, after: refreshed, fields: ['designation', 'delays'] }], removed: [], rejected: [] });
      return fetchSpec(row, delay);
    };
    const next = await applyOpenMotorChoices({ ...state, mountMotors: { m: old },
      savedConfigs: state.savedConfigs.map(config => ({ ...config, motors: { m: old } })) }, 'a',
      [group], { [group.key]: { kind: 'catalogue', motor: shipped } }, refreshing);
    expect(next.mountMotors.m!.spec.ejectionDelay).toBe(first);
    expect(next.savedConfigs.find(config => config.id === 'a')?.motors.m?.spec.ejectionDelay).toBe(first);
  });
  it.each([['', '0,3,5'], ['0,3,5', '']] as const)(
    'Dec21:S7f-2 uses the captured every-delay policy while refreshing %s to %s', async (before, after) => {
      const shipped = catalogueDelayFixture();
      const original = { ...shipped, delays: before };
      const changed = { ...original, delays: after };
      const install = (row: typeof original) => setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE,
        fetchedAt: new Date().toISOString(), liveCount: MOTOR_DB.length, added: [],
        changed: [{ motorId: original.motorId, before: shipped, after: row, fields: ['delays'] }], removed: [], rejected: [] });
      install(original);
      const source = { ...ref, rktEveryDelay: true as const };
      const group = { key: 'refresh', ref: source, candidates: [original], carriedBy: [],
        locations: [{ configId: null, mountId: 'm', ref: source }] };
      const load = vi.fn<typeof fetchSpecByDigest>(async (row, picked) => {
        await Promise.resolve();
        if (load.mock.calls.length === 1) install(changed);
        return fetchSpec(row, picked);
      });
      const next = await applyOpenMotorChoices({ tree: { components: [] }, mountMotors: {}, savedConfigs: [], unmatchedRefs: {} },
        null, [group], { refresh: { kind: 'catalogue', motor: original } }, load);
      expect(load).toHaveBeenCalledTimes(1);
      expect(next.mountMotors.m!.spec.ejectionDelay).toBe(thrustcurve.defaultDelay(original) ?? 0);
      expect(next.mountMotors.m!.meta.autoDelay === true).toBe(thrustcurve.defaultDelay(original) === null);
    });

  it.each(['offered', 'same-maker'] as const)('saves the chosen %s motor without the original digest or type', async kind => {
    const { state, groups } = await fixture();
    const row = groups[0]!.candidates.find(m => m.motorId !== state.mountMotors.m!.meta.motorId)!;
    const tree = defaultTree();
    const mountId = motorMounts(tree)[0]!.id!;
    const source = { ...ref, motorType: 'hybrid', ...(kind === 'same-maker' ? { manufacturer: row.manufacturerAbbrev } : {}) };
    const group = { ...groups[0]!, locations: [{ configId: null, mountId, ref: source }] };
    const next = await applyOpenMotorChoices({ tree, mountMotors: { [mountId]: state.mountMotors.m! }, savedConfigs: [], unmatchedRefs: {} },
      null, [group], { [group.key]: { kind: 'catalogue', motor: row } }, fetchSpec);
    expect(next.mountMotors[mountId]!.meta.motorId).toBe(row.motorId);
    const xml = exportOrk({ name: 'Chosen motor', tree,
      motors: { [mountId]: toOrkMotor(next.mountMotors[mountId]!, undefined, () => []) } });
    const saved = Object.values(importOrk(xml).motors)[0]!;
    expect(saved).toMatchObject({ designation: row.designation, manufacturer: row.manufacturerAbbrev,
      motorType: new Map([['SU', 'single'], ['reload', 'reload'], ['hybrid', 'hybrid']]).get(row.type) });
    expect(saved.digest).toBeUndefined();
  });

  it.each(['catalogue', 'EX'] as const)('an EX chooser pick keeps the file type when replacing %s with its matching import', async kind => {
    const ex = parseEng('I300T 38 200 6 0.1 0.2 Cesaroni\n0 0\n0.5 300\n1 0\n')[0]!;
    const tree = defaultTree();
    const mountId = motorMounts(tree)[0]!.id!;
    const source = { ...ref, manufacturer: 'Cesaroni', designation: 'I300T', motorType: 'reload', diameter: 0.038, length: 0.2 };
    const old = (await matchImportedMotor(source, kind === 'EX' ? { catalogue: [], exMotors: [ex] }
      : { findDb: () => MOTOR_DB[0]!, exMotors: [], fetchSpec })).motor!;
    const group = { key: 'g', ref: source, candidates: [], carriedBy: [], locations: [{ configId: null, mountId, ref: source }] };
    const next = await applyOpenMotorChoices({ tree, mountMotors: { [mountId]: old }, savedConfigs: [], unmatchedRefs: {} },
      null, [group], { g: { kind: 'ex', motor: ex } }, fetchSpec);
    const xml = exportOrk({ name: 'Matching EX choice', tree,
      motors: { [mountId]: toOrkMotor(next.mountMotors[mountId]!, undefined, () => [ex]) } });
    expect(Object.values(importOrk(xml).motors)[0]).toMatchObject({
      designation: 'I300T', manufacturer: 'Cesaroni', motorType: 'reload',
    });
    expect(xml).not.toContain('<digest>');
  });

  it.each(['maker', 'designation', 'diameter'] as const)('an EX chooser replacement with a different %s omits an unverified type', async changed => {
    const ex = parseEng('I300T 38 200 6 0.1 0.2 Cesaroni\n0 0\n0.5 300\n1 0\n')[0]!;
    const source = { ...ref, manufacturer: changed === 'maker' ? 'Loki' : 'Cesaroni',
      designation: changed === 'designation' ? 'I400T' : 'I300T',
      diameter: changed === 'diameter' ? 0.054 : 0.038, motorType: 'reload' };
    const group = { key: 'g', ref: source, candidates: [], carriedBy: [], locations: [{ configId: null, mountId: 'm', ref: source }] };
    const next = await applyOpenMotorChoices({ tree: defaultTree(), mountMotors: {}, savedConfigs: [], unmatchedRefs: {} },
      null, [group], { g: { kind: 'ex', motor: ex } }, fetchSpec);
    expect(toOrkMotor(next.mountMotors.m!, undefined, () => [ex])).not.toHaveProperty('type');
    expect(toOrkMotor(next.mountMotors.m!, undefined, () => [ex])).not.toHaveProperty('digest');
  });

  it.each(['before', 'during'] as const)('uses the catalogue captured at Apply when an overlay changes %s the load', async when => {
    setCatalogueOverlay(null);
    const original = catalogueDelayFixture();
    const changed = { ...original, propInfo: 'updated propellant', length: original.length + 10, delays: '11' };
    const reference = { ...ref, delay: 6 };
    const group = { key: 'g', ref: reference, candidates: [original], carriedBy: [],
      locations: [{ configId: null, mountId: 'm', ref: reference }] };
    const install = () => setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: new Date().toISOString(), liveCount: MOTOR_DB.length,
      added: [], changed: [{ motorId: original.motorId, before: original, after: changed, fields: ['length', 'propInfo', 'delays'] }], removed: [], rejected: [] });
    const load = vi.fn<typeof fetchSpecByDigest>(async (row, delay) => {
      await Promise.resolve();
      if (when === 'during' && load.mock.calls.length === 1) install();
      return fetchSpec(row, delay);
    });
    try {
      if (when === 'before') install();
      const next = await applyOpenMotorChoices({ tree: { components: [] }, mountMotors: {}, savedConfigs: [], unmatchedRefs: {} },
        null, [group], { g: { kind: 'catalogue', motor: original } }, load);
      const captured = when === 'before' ? changed : original;
      const delay = when === 'before' ? 11 : reference.delay;
      expect(next.mountMotors.m!.meta.propellant).toBe(captured.propInfo || undefined);
      expect(next.mountMotors.m!.meta.availableDelays).toEqual(delayOptions(captured));
      expect(next.mountMotors.m!.spec.length).toBeCloseTo(captured.length / 1000, 12);
      expect(next.mountMotors.m!.spec.ejectionDelay).toBe(delay);
      expect(load).toHaveBeenCalledTimes(1);
      expect(load.mock.calls[0]).toEqual([captured, delay, reference.digest]);
    } finally { setCatalogueOverlay(null); }
  });

  it.each(['toString', 'constructor', '__proto__'])('does not invent an inactive nozzle ownership for %s', async stageId => {
    const { state, groups } = await fixture();
    const tree: RocketTree = { components: [{ type: 'stage', id: stageId, children: [
      { type: 'innertube', id: 'm', motorMount: true },
    ] }] };
    const current = { ...state, tree, savedConfigs: state.savedConfigs.map(c => ({ ...c, nozzles: { other: 0.02 } })) };
    const ex = parseEng('F67 28.6 127 6 0.043 0.112 Enerjet\n0 0\n0.1 80\n1 0')[0]!;
    const next = await applyOpenMotorChoices(current, 'c', groups, { [groups[0]!.key]: { kind: 'ex', motor: ex } }, fetchSpec);
    expect(Object.hasOwn(next.savedConfigs[1]!.nozzles!, stageId)).toBe(false);
    expect(next.savedConfigs[1]!.nozzles?.other).toBe(0.02);
  });
  it.each(['constructor', 'toString', '__proto__'])('loads an empty own mount id %s without inheriting a motor', async mountId => {
    const ex = parseEng('G100 38 150 P 0.1 0.2 Home\n0 0\n0.5 200\n1 0')[0]!;
    const group = { key: 'g', ref, candidates: [], carriedBy: [], locations: [{ configId: null, mountId, ref }] };
    const next = await applyOpenMotorChoices({ tree: { components: [] }, mountMotors: {}, savedConfigs: [], unmatchedRefs: {} },
      null, [group], { g: { kind: 'ex', motor: ex } }, fetchSpec);
    expect(Object.hasOwn(next.mountMotors, mountId)).toBe(true);
    expect(next.mountMotors[mountId]?.spec.designation).toBe('G100');
  });

  it.each(['constructor', 'toString', '__proto__'])('owns initial motors for restored mount %s', async id => {
    const { state, groups } = await fixture();
    const group = { ...groups[0]!, locations: [{ configId: 'a', mountId: id, ref }] };
    const current = { ...state, mountMotors: {}, savedConfigs: [{ ...state.savedConfigs[0]!, motors: {}, nozzles: {}, unmatchedRefs: {}, unmatched: ['keep'] }] };
    const choice = { [group.key]: { kind: 'catalogue' as const, motor: group.candidates[0]! } };
    const next = await applyOpenMotorChoices(current, 'a', [group], choice, fetchSpec);
    expect(Object.hasOwn(next.mountMotors, id)).toBe(true);
    expect(Object.hasOwn(next.savedConfigs[0]!.motors, id)).toBe(true);
    expect(Object.hasOwn(JSON.parse(JSON.stringify(next.mountMotors)), id)).toBe(true);
    expect(next.savedConfigs[0]!.unmatched).toEqual(['keep']);
  });

  it.each(['constructor', 'toString', '__proto__'])('does not clear an inherited stage nozzle %s on a motor swap', async id => {
    const { state, groups } = await fixture();
    const tree: RocketTree = { components: [{ type: 'stage', id, children: [{ type: 'bodytube', id: 'm', motorMount: true }] }] };
    const current = { ...state, tree, savedConfigs: state.savedConfigs.map(c => ({ ...c, nozzles: {} })) };
    const row = white;
    const group = offerCatalogueRow(groups[0]!, row);
    const next = await applyOpenMotorChoices(current, 'a', [group], { [group.key]: { kind: 'catalogue', motor: row } }, fetchSpec);
    expect(next.savedConfigs.map(c => c.nozzles)).toEqual([{}, {}, {}]);
  });
  it.each([
    { nozzles: undefined, initialExit: undefined, label: 'absent map keeps automatic exit blank' },
    { nozzles: undefined, initialExit: 0, label: 'absent map preserves whole-rocket OFF' },
    { nozzles: { other: 0.02 }, initialExit: undefined, label: 'absent stage key keeps automatic exit blank' },
    { nozzles: { other: 0.02 }, initialExit: 0, label: 'absent stage key preserves whole-rocket OFF' },
  ])('C1 round 2: $label after choosing and switching', async ({ nozzles, initialExit }) => {
    // The file's motor lights at launch here. With the fixture's burnout trigger it would wait for a burnout that
    // the empty stage below never gives, and a motor that stays dark gets no automatic exit (ignitionTopology.test.ts).
    const { state, groups } = await fixture({ ...ref, ignitionEvent: 'launch', ignitionDelay: 0 });
    const tree: RocketTree = { components: [
      { type: 'stage', id: 's', nozzleExitDiameter: initialExit, children: [
        { type: 'innertube', id: 'm', motorMount: true, length: 0.2, outerRadius: 0.015, thickness: 0.001 },
      ] },
      { type: 'stage', id: 'other', nozzleExitDiameter: 0.02, children: [] },
    ] };
    // Keep the unrelated configuration active so the new motor first becomes
    // live on the switch, exercising the real nozzle-follow decision.
    const current = { ...state, tree, mountMotors: state.savedConfigs[2]!.motors,
      savedConfigs: state.savedConfigs.map(c => ({ ...c, ...(nozzles ? { nozzles } : {}) })) };
    await loadNozzleDb();
    const row = MOTOR_DB.find(m => (publishedExitSync(m.motorId) ?? 0) > 0)!;
    const published = await nozzleForMotorId(row.motorId);
    expect(published?.exitDiameterM).toBeGreaterThan(0);
    const next = await applyOpenMotorChoices(current, 'c', [offerCatalogueRow(groups[0]!, row)],
      { [groups[0]!.key]: { kind: 'catalogue', motor: row } }, fetchSpec);
    const switched = planConfigSwitch({ ...next, tree, activeConfigId: 'c' }, next.savedConfigs[1]!,
      { mass: String, length: String });
    const treeRef = { current: tree };
    const writeTree = (value: RocketTree) => { treeRef.current = value; };
    let seed!: (stages: readonly StageMotors[]) => void;
    function Probe({ loadout }: { loadout: StageMotors[] }) {
      seed = useNozzleFollow({ loadout, treeRef, writeTree }).seed;
      return null;
    }
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
      await act(async () => { root.render(<Probe loadout={stageMotors(tree, Object.entries(current.mountMotors))} />); });
      await act(async () => {
        seed(switched.nozzleStated);
        treeRef.current = switched.tree;
        root.render(<Probe loadout={stageMotors(switched.tree, Object.entries(switched.mountMotors))} />);
      });
      expect(treeRef.current.components[0]!.nozzleExitDiameter).toBe(initialExit);
      const flown = withFlownNozzles(treeRef.current, stageMotors(treeRef.current, Object.entries(switched.mountMotors)),
        id => id === row.motorId ? published!.exitDiameterM : null).tree;
      expect(flown.components[0]!.nozzleExitDiameter).toBe(initialExit === 0 ? 0 : published!.exitDiameterM);
      expect(next.savedConfigs[1]!.nozzles).toEqual(nozzles);
      expect(switched.nozzleStated.some(s => s.stageId === 's')).toBe(false);
      expect(treeRef.current.components[1]!.nozzleExitDiameter).toBe(0.02);
    } finally { await act(async () => root.unmount()); }
  });

  it.each(['empty', 'catalogue', 'ex'] as const)('C1 clears the inactive configuration nozzle on %s and keeps other stages', async kind => {
    const { state, groups } = await fixture();
    const tree: RocketTree = { components: [
      { type: 'stage', id: 's', nozzleExitDiameter: 0.012, children: [
        { type: 'innertube', id: 'm', motorMount: true, length: 0.2, outerRadius: 0.015, thickness: 0.001 },
      ] },
      { type: 'stage', id: 'other', nozzleExitDiameter: 0.02, children: [] },
    ] };
    const withNozzles = { ...state, tree, savedConfigs: state.savedConfigs.map(c => ({ ...c, nozzles: { s: 0.012, other: 0.02 } })) };
    const group = groups[0]!;
    const choice = kind === 'empty' ? { kind } : kind === 'catalogue'
      ? { kind, motor: group.candidates.find(m => m.designation === 'F67W')! }
      : { kind, motor: parseEng('F67 28.6 127 6 0.043 0.112 Enerjet\n0 0\n0.1 80\n1 0')[0]! };
    const next = await applyOpenMotorChoices(withNozzles, 'a', groups, { [group.key]: choice }, fetchSpec);
    const switched = planConfigSwitch({ ...next, tree, activeConfigId: 'a' }, next.savedConfigs[1]!, { mass: String, length: String });
    expect(switched.tree.components[0]!.nozzleExitDiameter).toBeUndefined();
    expect(switched.tree.components[1]!.nozzleExitDiameter).toBe(0.02);
    expect(next.savedConfigs[2]!.nozzles).toEqual({ s: 0.012, other: 0.02 });
    expect(withNozzles.savedConfigs[1]!.nozzles.s).toBe(0.012);
  });

  it.each(['catalogue', 'ex'] as const)('C3 fills an unresolved occurrence with its validated file ignition for %s', async kind => {
    const { state, groups } = await fixture();
    state.savedConfigs[1]!.motors = {};
    const group = groups[0]!;
    const choice = kind === 'catalogue' ? { kind, motor: group.candidates[0]! }
      : { kind, motor: parseEng('F67 28.6 127 6 0.043 0.112 Enerjet\n0 0\n0.1 80\n1 0')[0]! };
    for (const [event, expected] of [['burnout', 'burnout'], ['EJECTION_CHARGE', 'ejectioncharge'], ['bogus', 'automatic']]) {
      const locations = group.locations.map(l => ({ ...l, ref: { ...l.ref, ignitionEvent: event, ignitionDelay: 1.5 } }));
      const next = await applyOpenMotorChoices(state, 'a', [{ ...group, locations }], { [group.key]: choice }, fetchSpec);
      expect(next.savedConfigs[1]!.motors.m!.ignition).toEqual({ event: expected, delay: 1.5 });
    }
  });

  it.each([false, true])('O1 keeps the existing default motor and off-list delay without fetching (offline %s)', async offline => {
    const { state, groups } = await fixture();
    const group = groups[0]!;
    const row = { ...group.candidates[0]!, delays: '4,6' };
    const changed = { ...row, length: row.length + 100 };
    setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: new Date().toISOString(), liveCount: MOTOR_DB.length + 1,
      added: [changed], changed: [],
      removed: [], rejected: [] });
    expect(getCatalogue().find(entry => entry.motorId === changed.motorId)).toEqual(changed);
    const fetch = vi.fn<typeof fetchSpecByDigest>((...args) => fetchSpec(...args));
    if (offline) fetch.mockRejectedValue(new Error('offline'));
    const next = await applyOpenMotorChoices(state, 'a', groups, { [group.key]: { kind: 'catalogue', motor: row } }, fetch);
    expect(fetch).not.toHaveBeenCalled();
    const { openNote: _note, ...kept } = state.savedConfigs[1]!.motors.m!;
    expect(next.savedConfigs[1]!.motors.m).toEqual(kept);
    expect(next.savedConfigs[1]!.motors.m!.spec).toBe(kept.spec);
    expect(next.savedConfigs[1]!.motors.m!.spec.ejectionDelay).toBe(9);
  });

  it('O2 changes only config/mount pairs with other-maker match evidence', async () => {
    const { imported, snapshot } = await fixture();
    const ex = parseEng('F67 28.6 127 6 0.043 0.112 Enerjet\n0 0\n0.1 80\n1 0')[0]!;
    imported.configs!.push(
      { id: 'embedded', name: '', isDefault: false, deployments: {}, separations: {}, motors: { m: { ...ref, exMotorId: ex.motorId, exDefinition: ex } } },
      { id: 'different', name: '', isDefault: false, deployments: {}, separations: {}, motors: { m: { ...ref, diameter: 0.038 } } },
    );
    const resolved = await resolveImportMotors(imported, r => matchImportedMotor(r, { catalogue, fetchSpec, exMotors: [{ ...ex, diameter: 38 }] }));
    const groups = collectOpenMotorIdentities(imported, resolved, snapshot);
    expect(groups[0]!.locations.map(l => l.configId)).toEqual(['a', 'a', 'b']);
  });

  it('groups only another-maker evidence, with all mounts/configurations and the actual rivals', async () => {
    const { groups, imported, resolved, snapshot } = await fixture();
    expect(groups).toHaveLength(1);
    expect(groups[0]!.locations).toHaveLength(3);
    expect(groups[0]!.carriedBy.join(' ')).toContain('First');
    expect(groups[0]!.carriedBy.join(' ')).toContain('Second');
    expect(groups[0]!.candidates.map(m => m.designation)).toEqual(expect.arrayContaining(['F67C', 'F67W']));
    const unchanged = { ...resolved.working.m!, otherMaker: undefined };
    expect(collectOpenMotorIdentities({ ...imported, configs: [] }, { working: { m: unchanged }, configs: {} }, snapshot)).toEqual([]);
    expect(groups[0]!.locations[0]!.makerNote).toBe(resolved.working.m!.openNote);
  });

  it('neutralises the configuration name shown with an imported motor choice', async () => {
    const { imported, resolved, snapshot } = await fixture();
    const config = snapshot.savedConfigs.find(c => c.id === 'b')!;
    config.name = 'Field\n\u202eName';
    const groups = collectOpenMotorIdentities(imported, resolved, snapshot);
    expect(groups[0]!.carriedBy.join(' ')).toContain('Field[U+202E]Name');
    expect(config.name).toBe('Field\n\u202eName');
  });

  it.each([
    ['AeroTech', 'G80NBT'], ['Cesaroni Technology Inc.', 'H123-SK'], ['unknown', 'H55'],
  ])('does not ask for the other unconfirmed kind: %s %s', async (manufacturer, designation) => {
    const result = await matchImportedMotor({ ...ref, manufacturer, designation, diameter: 0 }, { fetchSpec, exMotors: [] });
    expect(result.motor).toBeDefined();
    expect(result.openNote).toBeDefined();
    expect(result.otherMaker).toBeUndefined();
  });

  it('replaces every occurrence, keeps delay and ignition, and omits the old file identity on export', async () => {
    const { state, groups, snapshot } = await fixture();
    const original = groups[0]!.candidates.find(m => m.designation === 'F67W')!;
    const row = { ...original, delays: '4,6' };
    setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: new Date().toISOString(), liveCount: MOTOR_DB.length,
      added: [row], changed: [], removed: [], rejected: [] });
    fetchSpec.mockClear();
    const next = await applyOpenMotorChoices(state, 'a', groups, { [groups[0]!.key]: { kind: 'catalogue', motor: row } }, fetchSpec);
    // The file's <digest> goes along to the curve load (its third argument),
    // so the motor the file named loads the curve desktop flew.
    expect(new Set(fetchSpec.mock.calls.map(([, delay]) => delay))).toEqual(new Set([6, 9]));
    for (const [loadedRow, , digest] of fetchSpec.mock.calls) {
      expect(loadedRow).toEqual(row);
      expect(digest).toBe('file-digest');
    }
    for (const [motor, delay] of [[next.mountMotors.m!, 6], [next.mountMotors.n!, 6],
      [next.savedConfigs[0]!.motors.m!, 6], [next.savedConfigs[1]!.motors.m!, 9]] as const) {
      expect(motor.meta.motorId).toBe(row.motorId);
      expect(motor.openNote).toBeUndefined();
      expect(motor.spec.ejectionDelay).toBe(delay);
      expect(motor.ignition).toEqual({ event: 'burnout', delay: 1.5 });
      expect(motor.meta.orkManufacturer).toBeUndefined();
      expect(motor.meta.orkDigest).toBe('file-digest');
      expect(motor.meta.orkType).toBe('single');
      const exported = toOrkMotor(motor, undefined, () => []);
      expect(exported.designation).toBe(row.designation);
      expect(exported.manufacturer).toBe(row.manufacturerAbbrev);
      expect(exported.digest).toBeUndefined();
    }
    expect(next.savedConfigs[2]!.motors).toEqual(state.savedConfigs[2]!.motors);
    expect(state.mountMotors.m!.openNote).toBeDefined();
    expect(designFingerprint({ ...snapshot, ...next })).not.toBe(designFingerprint(snapshot));
  });

  it('accepting the default clears the note; empty removes every occurrence without touching another identity', async () => {
    const { state, groups } = await fixture();
    const group = groups[0]!;
    const kept = await applyOpenMotorChoices(state, 'a', groups, { [group.key]: { kind: 'catalogue', motor: group.candidates[0]! } }, fetchSpec);
    expect(kept.mountMotors.m!.meta.motorId).toBe(state.mountMotors.m!.meta.motorId);
    expect(kept.mountMotors.m!.openNote).toBeUndefined();
    const empty = await applyOpenMotorChoices(state, 'a', groups, { [group.key]: { kind: 'empty' } }, fetchSpec);
    expect(empty.mountMotors).toEqual({});
    expect(empty.savedConfigs.slice(0, 2).map(c => c.motors)).toEqual([{}, {}]);
    expect(empty.savedConfigs[2]!.motors).toEqual(state.savedConfigs[2]!.motors);
  });

  it('loads the imported EX curve and captured definition at each mount delay without fetching', async () => {
    const { state, groups } = await fixture();
    const ex = parseEng('F67 28.6 127 6 0.043 0.112 Enerjet\n0 0\n0.1 80\n1 0')[0]!;
    fetchSpec.mockClear();
    const next = await applyOpenMotorChoices(state, 'a', groups, { [groups[0]!.key]: { kind: 'ex', motor: ex } }, fetchSpec);
    expect(fetchSpec).not.toHaveBeenCalled();
    expect(next.mountMotors.m!.meta.exMotorId).toBe(ex.motorId);
    expect(next.mountMotors.m!.meta.orkManufacturer).toBe('Enerjet');
    expect(next.savedConfigs[1]!.motors.m!.spec.ejectionDelay).toBe(9);
    expect(next.savedConfigs[1]!.motors.m!.openNote).toBeUndefined();
  });

  it('handles a configuration-less open and rejects a failed curve without modifying the original', async () => {
    const { state, groups } = await fixture();
    const group = { ...groups[0]!, locations: [{ configId: null, mountId: 'm', ref }] };
    const empty = await applyOpenMotorChoices(state, null, [group], { [group.key]: { kind: 'empty' } });
    expect(empty.mountMotors.m).toBeUndefined();
    const fail = vi.fn<typeof fetchSpecByDigest>((...args) => fetchSpec(...args)).mockImplementationOnce(fetchSpec).mockRejectedValueOnce(new Error('offline'));
    await expect(applyOpenMotorChoices(state, 'a', groups, { [group.key]: { kind: 'catalogue', motor: white } }, fail)).rejects.toThrow('offline');
    expect(state.mountMotors.m!.openNote).toBeDefined();
  });

  it('clears unresolved references of the same identity so empty mounts stay empty on save', async () => {
    const { state, groups } = await fixture();
    const unresolved = { ...state, unmatchedRefs: { m: ref }, savedConfigs: state.savedConfigs.map(c => ({
      ...c, unmatchedRefs: { m: ref }, unmatched: ['F67'],
    })) };
    const next = await applyOpenMotorChoices(unresolved, 'a', groups, { [groups[0]!.key]: { kind: 'empty' } });
    expect(next.unmatchedRefs).toEqual({});
    expect(next.savedConfigs[0]!.unmatchedRefs).toEqual({});
    expect(next.savedConfigs[1]!.unmatched).toEqual([]);
    expect(next.savedConfigs[2]!.unmatchedRefs).toEqual({ m: ref });
    expect(unresolved.unmatchedRefs).toEqual({ m: ref });
  });

  it('commits one history step; undo restores all motors and notes, redo restores the answer', async () => {
    const { state, groups, snapshot } = await fixture();
    const next = await applyOpenMotorChoices(state, 'a', groups, { [groups[0]!.key]: { kind: 'empty' } });
    const historyState: OpenMotorState = { mountMotors: state.mountMotors, savedConfigs: state.savedConfigs, unmatchedRefs: state.unmatchedRefs };
    let current: OpenMotorState = historyState;
    let apply: () => void = () => {};
    let undo: () => void = () => {};
    let redo: () => void = () => {};
    let canUndo = false;
    function Harness() {
      const [value, setValue] = useState<OpenMotorState>(historyState);
      const revision = useRef<object>({});
      const history = useTreeHistory(snapshot.tree, {
        captureCompanion: () => ({ revision: revision.current, value }),
        restoreCompanion: old => {
          if (revision.current !== old.revision) { revision.current = old.revision; setValue(old.value); }
        },
      });
      current = value; undo = history.undo; redo = history.redo; canUndo = history.canUndo;
      apply = () => commitOpenMotorChoices(next, {
        commitStep: () => { history.commitStep(history.treeRef.current); revision.current = {}; },
        setMountMotors: mountMotors => setValue(prev => ({ ...prev, mountMotors })),
        setSavedConfigs: savedConfigs => setValue(prev => ({ ...prev, savedConfigs })),
        setUnmatchedRefs: unmatchedRefs => setValue(prev => ({ ...prev, unmatchedRefs })),
      });
      return null;
    }
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
      act(() => root.render(<Harness />));
      act(() => apply());
      const expected = { mountMotors: next.mountMotors, savedConfigs: next.savedConfigs, unmatchedRefs: next.unmatchedRefs };
      expect(current).toEqual(expected);
      expect(canUndo).toBe(true);
      act(() => undo());
      expect(current).toEqual(historyState);
      expect(canUndo).toBe(false);
      act(() => redo());
      expect(current).toEqual(expected);
    } finally { act(() => root.unmount()); }
  });
});

it('keeps selected units when an open-motor choice refuses invalid curve masses', async () => {
  const { state, groups } = await fixture();
  const row = { ...MOTOR_DB[0]!, motorId: 'unit-choice-refusal', totalWeightG: 100, propWeightG: 200 };
  const key = 'tc:samples:v8:unit-choice-refusal';
  localStorage.setItem(key, JSON.stringify({ samples: [{ time: 0, thrust: 0 }, { time: 1, thrust: 10 }, { time: 2, thrust: 0 }], masses: null, curveEvidence: 2, t: Date.now() }));
  try {
    await expect(applyOpenMotorChoices(state, 'a', [offerCatalogueRow(groups[0]!, row)], { [groups[0]!.key]: { kind: 'catalogue', motor: row } }, undefined, IMPERIAL_UNITS))
      .rejects.toThrow('more propellant (7.05 oz [200 g]) than loaded mass (3.53 oz [100 g])');
  } finally { localStorage.removeItem(key); }
});
