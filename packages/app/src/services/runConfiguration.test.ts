import { describe, expect, it } from 'vitest';
import type { RocketTree } from '@online-openrocket/engine';
import { runConfigurationLabel, runConfigurationHeading, runOverrideText, runStatus } from './runConfiguration.js';
import { designMatchKeyOf, runMatchesReplayDesign, type SimRun, type DesignMatchKey } from './simReport.js';
import { testMotor, testResolution } from './autoDelay.testSupport.js';
import type { MountMotor } from '../model/design.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';

const records: NonNullable<SimRun['flightOverrides']> = [{ family: 'recovery', kind: 'parachute', partName: 'Main',
  flies: { deployEvent: 'altitude', deployAltitude: 91.44, deployDelay: 0 },
  own: { deployEvent: 'apogee', deployAltitude: 0, deployDelay: 0 } }];

describe('RES-1 frozen run configuration', () => {
  it.each([
    { name: 'single mount', flightConfig: 'G80T in Inner Tube', expected: 'G80T in Inner Tube' },
    { name: 'multiple mounts', flightConfig: 'E30T in Tube 1, Tube 3; E20 in Tube 2, Tube 4',
      expected: 'E30T in Tube 1, Tube 3; E20 in Tube 2, Tube 4' },
    { name: 'fallback', flightConfig: 'Batch loadout not recorded', expected: null },
  ])('r4-1 words the new $name batch loadout once without quoting a configuration', ({ flightConfig, expected }) => {
    const run = { batch: true, flightConfig, flightOverrides: [] };
    expect(runConfigurationLabel(run)).toBe(`Batch · ${expected ?? 'loadout not recorded'}`);
    expect(runConfigurationHeading(run, 'm')).toBe(`${expected ? `Batch · Flew: ${expected}` : 'Batch · loadout not recorded'} · overrides: none`);
  });
  it('r4-1 preserves the configuration heading of a legacy batch with a design id', () => {
    const run = { batch: true, flightConfig: 'Club field', flightConfigId: 'club', flightOverrides: [] };
    expect(runConfigurationLabel(run)).toBe('Batch · Club field');
    expect(runConfigurationHeading(run, 'm')).toBe('Batch from “Club field” · overrides: none');
  });
  it.each([[false, 'Flown in'], [true, 'Batch from']])('neutralises the quoted configuration name (batch=%s)', (batch, prefix) => {
    const run = { batch, flightConfig: 'Field\n\u202e“North”', flightConfigId: 'north', flightOverrides: [] };
    expect(runConfigurationHeading(run, 'm')).toBe(`${prefix} “Field[U+202E][U+201C]North[U+201D]” · overrides: none`);
  });
  it('neutralises the unquoted legacy loadout in the report heading and keeps its quotes', () => {
    const run = { batch: true, flightConfig: 'Motor in 54mm “main”\n\u202eTube' };
    expect(runConfigurationHeading(run, 'm')).toBe('Batch · Flew: Motor in 54mm “main”[U+202E]Tube · overrides: not recorded');
  });
  it('r4-1 uses the multi-mount evidence only once, ahead of the recorded fallback', () => {
    const run = { batch: true, flightConfig: 'Batch loadout not recorded', flightOverrides: [], batchMounts: [
      { mountId: 'a', mountName: 'Tube 1', role: 'candidate' as const, motor: 'E30T', count: 1 },
      { mountId: 'b', mountName: 'Tube 2', role: 'candidate' as const, motor: 'E20', count: 1 },
      { mountId: 'c', mountName: 'Tube 3', role: 'candidate' as const, motor: 'E30T', count: 1 },
      { mountId: 'd', mountName: 'Tube 4', role: 'candidate' as const, motor: 'E20', count: 1 },
    ] };
    const text = 'E30T in Tube 1, Tube 3; E20 in Tube 2, Tube 4';
    expect(runConfigurationLabel(run)).toBe(`Batch · ${text}`);
    expect(runConfigurationHeading(run, 'm')).toBe(`Batch · Flew: ${text} · overrides: none`);
  });
  // Closure review r4 (Codex MED, agy MED): the new heading dropped the overrides the batch flew.
  it('r4 closure keeps the recorded overrides in a loadout batch heading, in the chosen unit', () => {
    const run = { batch: true, flightConfig: 'G80T in Inner Tube', flightOverrides: records };
    expect(runConfigurationHeading(run, 'm')).toBe('Batch · Flew: G80T in Inner Tube · overrides: 1 parachute at Altitude (descending), 91.44 m (300 ft)');
    expect(runConfigurationHeading(run, 'ft')).toContain('Batch · Flew: G80T in Inner Tube · overrides: 1 parachute at Altitude (descending), 300 ft');
    expect(runConfigurationHeading({ batch: true, flightConfig: 'G80T in Inner Tube' }, 'm')).toBe('Batch · Flew: G80T in Inner Tube · overrides: not recorded');
  });
  it('Dec21:UNLIT-SOURCE-1 says in the heading that a motor does not ignite', () => {
    const dark = (id: string) => ({ family: 'ignition' as const, partId: id, partName: id, kind: 'motor mount', unlit: 'plugged' as const,
      flies: { ignitionEvent: 'ejectioncharge', event: 'ejectioncharge', delay: 0 }, own: { ignitionEvent: 'burnout', event: 'burnout', delay: 0 } });
    const run = (...ids: string[]) => ({ batch: true, flightConfig: 'Two stages', flightOverrides: ids.map(dark) as never });
    expect(runConfigurationHeading(run('a'), 'm')).toMatch(/overrides: 1 motor mount does not ignite because the lower-stage motors are plugged$/);
    expect(runConfigurationHeading(run('a', 'b'), 'm')).toMatch(/overrides: 2 motor mounts do not ignite because the lower-stage motors are plugged$/);
  });
  // Closure review r4 (agy LOW): a batch row stored before any configuration record is not a loadout row.
  it('r4 closure leaves a batch row with no configuration record unrecorded', () => {
    expect(runConfigurationLabel({ batch: true })).toBe('—');
    expect(runConfigurationHeading({ batch: true }, 'm')).toBe('Configuration not recorded');
  });
  it('distinguishes unknown, none, working settings and a named batch base', () => {
    expect(runConfigurationLabel({})).toBe('—');
    expect(runConfigurationLabel({ flightConfig: 'none' })).toBe('none');
    expect(runConfigurationLabel({ flightConfig: 'working settings' })).toBe('working settings');
    expect(runConfigurationLabel({ flightConfig: 'Club', batch: true })).toBe('Batch · Club');
    expect(runConfigurationHeading({}, 'm')).toBe('Configuration not recorded');
    expect(runConfigurationHeading({ flightConfig: 'none', flightOverrides: [] }, 'm')).toBe('Flown with no configuration');
    expect(runConfigurationHeading({ flightConfig: 'Club' }, 'm')).toContain('overrides: not recorded');
    expect(runConfigurationHeading({ flightConfig: 'none', flightConfigId: 'named' }, 'm')).toContain('Flown in “none”');
  });
  // Review of b9-int, finding 10: a Batch with no saved configuration does not
  // quote 'none' or 'working settings' as if they were configuration names.
  it('words a Batch with no configuration, or with working settings, without quoting a name', () => {
    expect(runConfigurationLabel({ flightConfig: 'none', batch: true })).toBe('Batch · no configuration');
    expect(runConfigurationHeading({ flightConfig: 'none', batch: true, flightOverrides: [] }, 'm')).toBe('Batch with no configuration');
    expect(runConfigurationLabel({ flightConfig: 'working settings', batch: true })).toBe('Batch · working settings');
    expect(runConfigurationHeading({ flightConfig: 'working settings', batch: true, flightOverrides: [] }, 'm'))
      .toBe('Batch with working settings · overrides: none');
    expect(runConfigurationHeading({ flightConfig: 'working settings', flightOverrides: [] }, 'm'))
      .toBe('Flown with working settings · overrides: none');
    // A configuration a user NAMED "none" is still quoted as a name.
    expect(runConfigurationLabel({ flightConfig: 'none', flightConfigId: 'n', batch: true })).toBe('Batch · none');
    expect(runConfigurationHeading({ flightConfig: 'none', flightConfigId: 'n', batch: true, flightOverrides: [] }, 'm'))
      .toBe('Batch from “none” · overrides: none');
  });
  it.each([undefined, [], records])('RES-1b omits the override suffix for no configuration (%j)', flightOverrides => {
    expect(runConfigurationHeading({ flightConfig: 'none', flightOverrides }, 'm')).toBe('Flown with no configuration');
  });
  it('re-renders recorded SI tuples in the viewer units and includes both settings in exports', () => {
    expect(runOverrideText({ flightOverrides: records }, 'ft')).toContain('300 ft');
    expect(runOverrideText({ flightOverrides: records }, 'm')).toContain('91.44 m');
    expect(runOverrideText({ flightOverrides: records }, 'm')).toContain('own: Apogee');
    expect(runOverrideText({}, 'm')).toBe('not recorded');
    expect(runOverrideText({ flightOverrides: [] }, 'm')).toBe('none');
  });
  it('uses provenance evidence, including partial mismatches, without inventing current status', () => {
    expect(runStatus({} as SimRun, null)).toEqual({ label: 'Unknown', title: 'Not recorded or cannot compare' });
    const key = { designKey: 'current' } as DesignMatchKey;
    const status = runStatus({ designKey: 'previous' } as SimRun, key);
    expect(status.label).toBe('Changed');
    expect(status.title).toContain('the design');
  });

  it('S7a-12 cannot establish a match after reopening an unchanged design for a legacy run', () => {
    const keys = (mountId: string) => {
      const tree: RocketTree = { components: [{ type: 'stage', id: `stage-${mountId}`, children: [
        { type: 'innertube', id: mountId, motorMount: true },
      ] }] };
      const assigned: [string, MountMotor][] = [[mountId, testMotor(false, 3)]];
      const key = designMatchKeyOf({ physicsKey: JSON.stringify(tree.components), positionPhysicsKey: 'same parts',
        tree, assigned, hardwareDeltaKg: 0,
        launch: DEFAULT_CONDITIONS, aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false, hasNozzle: false });
      return { tree, assigned, key };
    };
    const original = keys('old');
    const reopened = keys('new');
    const delayResolution = testResolution(original.assigned, [3]);
    delayResolution.mounts[0]!.mountPath = original.key.mountPaths!.get('old');
    const modern = { ...original.key, aeroModel: 'classic', rogersKbf: false, delayS: 3, delayMountId: 'old', delayResolution } as unknown as SimRun;
    const old = { ...modern, positionKeys: undefined };
    expect(runStatus(old, original.key).label).toBe('Current');
    expect(runStatus(old, { ...original.key, motorSetKey: 'different motor' })).toEqual({ label: 'Changed',
      title: 'the motor changed since this flight' });
    expect.soft(runStatus(old, { ...original.key, designKey: 'edited fin' })).toEqual({ label: 'Changed',
      title: 'the design changed since this flight' });
    expect(runStatus(modern, reopened.key).label).toBe('Current');
    expect(runStatus(old, reopened.key)).toEqual({ label: 'Unknown',
      title: 'the match with the current design and motors cannot be checked for this older run' });
    for (const motorSetKey of [undefined, '']) {
      expect.soft(runStatus({ ...old, motorSetKey }, { ...reopened.key, motorSetKey: '' })).toEqual({ label: 'Unknown',
        title: 'the match with the current design and motors cannot be checked for this older run' });
    }
    const missingNozzles = { ...reopened.key, nozzleDataMissing: true };
    expect.soft(runStatus(old, missingNozzles)).toEqual({ label: 'Unknown',
      title: 'the match with the current design and motors cannot be checked for this older run' });
    expect.soft(runStatus(old, { ...missingNozzles, conditionsKey: 'changed' })).toEqual({ label: 'Changed',
      title: 'the launch conditions changed since this flight; the match with the current design and motors cannot be checked for this older run' });
    expect(runMatchesReplayDesign(old, reopened.key, reopened.assigned, 'new', reopened.tree)).toBe(false);
    expect(runStatus(old, { ...reopened.key, conditionsKey: 'changed' })).toMatchObject({ label: 'Changed',
      title: expect.stringContaining('the launch conditions changed') });
  });

  it.each([
    { clustered: false, event: 'never' }, { clustered: true, event: 'never' }, { clustered: false, event: 'burnout' },
  ] as const)('W4-r42(c) keeps a v0.217 result current with an unlit $event mount (clustered: $clustered)', ({ clustered, event }) => {
    const firingIds = clustered ? ['a'] : ['a', 'b'];
    const assigned: [string, MountMotor][] = firingIds.map(id => [id, testMotor(false, 3)]);
    assigned.push(['c', { ...testMotor(false, 3), ignition: { event, delay: 0 } }]);
    const tree: RocketTree = { components: [{ type: 'stage', id: 'stage', children: assigned.map(([id]) => ({
      type: 'innertube', id, motorMount: true, ...(id === 'a' && clustered ? { cluster: 'double' } : {}),
    })) }] };
    const key = designMatchKeyOf({ physicsKey: 'design', tree, assigned, hardwareDeltaKg: 0, launch: DEFAULT_CONDITIONS,
      aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false, hasNozzle: false,
      physicsRevisions: ['motor-recovery-order-v7a'] });
    const delayResolution = testResolution(assigned, assigned.map(() => 3));
    const firing = firingIds.map((mountId, i) => ({ mountName: 'Mount', motor: 'Test', mountId,
      role: i === 0 ? 'candidate' as const : 'kept' as const, count: clustered ? 2 : 1 }));
    const third = { mountName: 'Mount', motor: 'Test', mountId: 'c', role: 'kept' as const, count: 1 };
    const run = { designKey: key.designKey, motorSetKey: key.motorSetKey, conditionsKey: key.conditionsKey,
      physicsRevision: 'geopotential-isa-v7', motorCount: 3, aeroModel: 'classic', rogersKbf: false,
      delayResolution, batchMounts: [...firing, { ...third, ignition: 'never' }],
    } as SimRun;
    expect.soft(runStatus(run, key).label).toBe('Current');
    expect(runStatus(run, { ...key, conditionsKey: 'changed-launch' }).label).toBe('Changed');
    expect(runStatus({ ...run, batchMounts: firing }, key).label).toBe('Changed');
    expect(runStatus({ ...run, batchMounts: [...firing, third] }, key).label).toBe('Changed');
  });
});
