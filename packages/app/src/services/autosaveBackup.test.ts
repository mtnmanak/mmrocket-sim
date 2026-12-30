// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentNode, MotorSpec, RocketTree } from '@online-openrocket/engine';
import type { MountMotor } from '../model/design.js';
import { addChild, defaultTree, motorMounts } from '../tree/treeModel.js';
import { MAX_DESIGN_PARTS } from '../tree/sanitize.js';
import { DEFAULT_CONDITIONS } from '../components/LaunchPanel.js';
import { autoDelayConfigKey, autoDelayHardwareKey, autosavedDesignFile, autosaveToOrk } from './autosaveBackup.js';
import * as exMotors from './exMotors.js';
import { importOrk } from './orkFile.js';
import * as orkFile from './orkFile.js';
import { discardSession, saveSessionDebounced, type SessionState } from './session.js';

/**
 * The crash-recovery download (audit 2026-09-22): the autosaved design as a
 * file the user can open again — built from the stored session alone, because
 * the App that would normally save it is what failed.
 */

const KEY = 'online-openrocket.session.v1';

const c6 = (): MountMotor => ({
  label: 'C6-5',
  spec: {
    designation: 'C6', diameter: 0.018, length: 0.07, ejectionDelay: 5,
    times: [0, 1.9], thrusts: [0, 0], masses: [0.024, 0.013], cgX: 0.035,
  } as unknown as MotorSpec,
  meta: { label: 'C6-5', manufacturer: 'Estes', type: 'SU' },
  ignition: { event: 'automatic', delay: 0 },
});

function storeDesign(tree: RocketTree, mountMotors: Record<string, MountMotor>) {
  saveSessionDebounced({ tree, mountMotors, launch: DEFAULT_CONDITIONS, measured: { massKg: 0.031, cgM: 0.2 } });
}

function stamped(s: Omit<SessionState, 'savedAt'>) {
  return { ...s, flownAutoDelayHardwareKey: autoDelayHardwareKey(s) };
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
});
afterEach(() => {
  discardSession();
  vi.useRealTimers();
  localStorage.clear();
});

describe('autoDelayConfigKey', () => {
  it('keeps notice state out of both Auto-delay keys', () => {
    const tree = defaultTree();
    const base = { tree, launch: DEFAULT_CONDITIONS };
    const warningAcks = [{ type: 'ground-wind', subject: [['name', 'Launch']], value: 8 }];
    for (const key of [autoDelayConfigKey, autoDelayHardwareKey]) {
      expect(key({ ...base, tree: { ...tree, warningAcks } as RocketTree })).toBe(key(base));
      expect(key({ ...base, tree: { ...tree, legacyPositionCheck: true } })).toBe(key(base));
    }
  });

  it('keys a stored session without launch conditions as the defaults instead of throwing (closure V232A-N1)', () => {
    const base = { tree: defaultTree(), mountMotors: {}, savedConfigs: [], activeConfigId: null };
    const withDefaults = autoDelayConfigKey({ ...base, launch: DEFAULT_CONDITIONS });
    for (const launch of [undefined, null]) {
      expect(autoDelayConfigKey({ ...base, launch: launch as unknown as SessionState['launch'] })).toBe(withDefaults);
    }
  });
});

describe('autosavedDesignFile', () => {
  it('Dec21:S1a-b8 shares one EX library lookup across saved configurations in a recovery export', () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const ex = exMotors.parseEng('X99 18 70 5 0.020 0.040 ACME\n 0 0\n 0.1 99\n 1 0')[0]!;
    const { exDefinition: _embedded, ...legacy } = exMotors.exToMotorSpec(ex, 5);
    const motor: MountMotor = { ...c6(), label: 'X99-5', spec: legacy,
      meta: { label: 'X99-5', manufacturer: 'EX', exMotorId: ex.motorId } };
    const savedConfigs = ['A', 'B', 'C'].map(id => ({ id, name: id, isDefault: id === 'A', motors: { [mount]: motor } }));
    const session: SessionState = { tree, mountMotors: { [mount]: motor }, launch: DEFAULT_CONDITIONS,
      activeConfigId: 'A', savedConfigs, configLayers: 1, savedAt: 1 };
    const load = vi.spyOn(exMotors, 'loadExMotorExportLibrary').mockReturnValue([ex]);
    try {
      autosaveToOrk(session);
      expect(load).toHaveBeenCalledOnce();
    } finally { load.mockRestore(); }
  });

  it('keeps browser-only warning acknowledgements and their design ID out of raw downloads', () => {
    const writer = vi.spyOn(orkFile, 'exportOrk').mockImplementationOnce(() => { throw new Error('test fallback'); });
    const tree = defaultTree();
    const session = { tree: { ...tree, warningAcks: [{ type: 'ground-wind', subject: [['name', 'Launch']] }] },
      launch: DEFAULT_CONDITIONS, savedAt: 1,
      warningAckDesignId: 'local-design', warningAckReservedNodeId: 'c7' };
    localStorage.setItem(KEY, JSON.stringify(session));
    try {
      const file = autosavedDesignFile()!;
      expect(file.ork).toBe(false);
      expect(JSON.parse(file.data)).toEqual({ tree, launch: session.launch, savedAt: 1 });
    } finally { writer.mockRestore(); }
  });

  it.each([null, { warningAcks: [] }])('strips local acknowledgement state even when the recovery tree is %j', tree => {
    const session = { tree, launch: DEFAULT_CONDITIONS, savedAt: 1 };
    localStorage.setItem(KEY, JSON.stringify({ ...session, warningAckDesignId: 'local-design', warningAckReservedNodeId: 'c7' }));
    const file = autosavedDesignFile()!;
    expect(file.ork).toBe(false);
    expect(JSON.parse(file.data)).toEqual({ ...session, tree: tree === null ? null : {} });
  });

  it('Dec21:S1a-5 and Dec21:S1a-b3 keep the historical summary and count what recovery omits', () => {
    const session = { tree: defaultTree(), launch: DEFAULT_CONDITIONS, savedAt: 1,
      mountMotors: {}, configLayers: 1, activeConfigId: 'kept',
      savedConfigs: [{ id: 'kept', name: 'Kept', isDefault: true, motors: {} }],
      importedDocument: { name: 'Source', storedSimulations: [
        { name: 'Kept flight', configId: 'kept', data: { aeroModel: 'classic', maxAltitude: 321 } },
        { name: 'Another flight', configId: 'kept', data: { aeroModel: 'classic', maxAltitude: 432 } },
        { name: 'Deleted flight', configId: 'removed', data: { aeroModel: 'classic', maxAltitude: 456 } },
      ], desktopPredictions: [{ name: 'Desktop flight', configId: 'kept', data: { maxAltitude: 543 } }] },
    } satisfies SessionState;
    localStorage.setItem(KEY, JSON.stringify(session));
    const file = autosavedDesignFile()!;
    expect(importOrk(file.data).storedSimulations).toEqual([
      expect.objectContaining({ configId: 'kept', status: 'outdated', data: { aeroModel: 'classic', maxAltitude: 321 } }),
    ]);
    expect(file.notes).toEqual(['The file you opened held 1 stored prediction of desktop OpenRocket. This copy does not; run the simulations again in desktop OR if you need them, or keep the original file if you still have it. This copy leaves out 1 additional app flight summary. Keep the original .ork, if you still have it, to retain it.']);
  });

  it('S1d-5 names the Mach-Alt table omitted from a recovery .ork', () => {
    localStorage.setItem(KEY, JSON.stringify({ tree: defaultTree(), mountMotors: {}, launch: DEFAULT_CONDITIONS,
      savedAt: 1, fileMachAlt: [[0.5, 1000], [1, 1500]] } satisfies SessionState));
    expect(autosavedDesignFile()).toMatchObject({ ork: true, notes: [expect.stringContaining('Mach-Alt table')] });
  });

  it('only reuses weighed Auto evidence while its hardware inputs still match', () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const motor = { ...c6(), padMassKg: 0.1, meta: { ...c6().meta, autoDelay: true } };
    const s: SessionState = { tree, mountMotors: { [mount]: motor }, launch: DEFAULT_CONDITIONS,
      configLayers: 1, savedAt: 1, flownAutoDelays: { '': { [mount]: 7 } } };
    expect(autosaveToOrk(s).xml).toContain('<delay>5</delay>');
    s.flownAutoDelayHardwareKey = autoDelayHardwareKey(s);
    expect(autosaveToOrk(s).xml).toContain('<delay>7</delay>');
    s.mountMotors![mount] = { ...motor, padMassKg: 0.2 };
    expect(autosaveToOrk(s).xml).toContain('<delay>5</delay>');
    // Legacy unweighed tables predate the stamp and remain usable.
    delete s.flownAutoDelayHardwareKey;
    s.mountMotors![mount] = { ...motor, padMassKg: undefined };
    expect(autosaveToOrk(s).xml).toContain('<delay>7</delay>');
    s.savedConfigs = [{ id: 'B', name: 'Weighed', isDefault: false, motors: { [mount]: motor } }];
    expect(autosaveToOrk(s).xml).toContain('<delay>5</delay>');
  });
  it('Dec21:BX-7 carries configuration exits through the recovery .ork', () => {
    const tree = defaultTree();
    const stage = tree.components[0]!;
    stage.nozzleExitDiameter = 0.01;
    const savedConfigs = [
      { id: 'A', name: 'Active', isDefault: true, motors: {}, nozzles: { [stage.id!]: 0.01 } },
      { id: 'B', name: 'Other', isDefault: false, motors: {}, nozzles: { [stage.id!]: null } },
    ];
    const session: SessionState = { tree, mountMotors: {}, savedConfigs, activeConfigId: 'A',
      launch: DEFAULT_CONDITIONS, configLayers: 1, savedAt: 1 };
    const before = structuredClone(session);
    const recovery = autosaveToOrk(session);
    expect(recovery.notes.join('\n')).not.toContain('Nozzle exit diameters differ');
    expect(recovery.xml).toContain('<nozzleconfiguration configid="B">auto</nozzleconfiguration>');
    expect(session).toEqual(before);
    // The active row is an old snapshot; the tree is the current working value.
    session.savedConfigs![0]!.nozzles = { [stage.id!]: null };
    expect(autosaveToOrk(session).xml).toContain('<nozzleconfiguration configid="A">0.01</nozzleconfiguration>');
    session.savedConfigs![1]!.nozzles = { [stage.id!]: 0.01 };
    expect(autosaveToOrk(session).xml).toContain('<nozzleconfiguration configid="B">0.01</nozzleconfiguration>');
  });
  it.each([false, true])('M2 notes describe live active motors instead of stale Auto motors (live Auto: %s)', liveAuto => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const stale = { ...c6(), meta: { ...c6().meta, autoDelay: true } };
    const live = { ...c6(), spec: { ...c6().spec, ejectionDelay: 3 },
      meta: { ...c6().meta, ...(liveAuto ? { autoDelay: true } : {}) } };
    const out = autosaveToOrk({ tree, mountMotors: { [mount]: live }, launch: DEFAULT_CONDITIONS,
      activeConfigId: 'A', configLayers: 1, savedAt: 1,
      savedConfigs: [{ id: 'A', name: 'Active', isDefault: true, motors: { [mount]: stale } }],
    });
    expect(out.xml).toContain('<delay>3</delay>');
    expect(out.notes.join('\n')).not.toContain('provisional 5 s');
    expect(out.notes).toHaveLength(liveAuto ? 1 : 0);
    if (liveAuto) {
      expect(out.notes[0]).toContain('provisional 3 s');
      expect(out.notes[0]).toContain('After reopening this backup in the app, select Auto, launch, then save');
    }
  });
  // Integration review, 1 Nov 2026: M4's restore-time delay clamp registered as a
  // repair, so this recovery fell back to raw JSON. The clamped 0 s is what the
  // .ork carries; only other repairs keep the raw autosave.
  it('an older autosave holding a negative delay still recovers as .ork, with the clamp caution', () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const motor = c6(); motor.spec.ejectionDelay = -2;
    localStorage.setItem(KEY, JSON.stringify({ tree, mountMotors: { [mount]: motor }, launch: DEFAULT_CONDITIONS,
      configLayers: 1, savedAt: 1 }));
    const file = autosavedDesignFile()!;
    expect(file.ork).toBe(true);
    expect(file.extension).toBe('.ork');
    const opened = importOrk(file.data);
    expect(Object.values(opened.motors).map(m => m.delay)).toEqual([0]);
    expect(file.notes.join('\n')).toContain('the saved ejection delay -2 s is negative');
  });
  it('any other restore repair still keeps the raw autosave', () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const s: SessionState = { tree, mountMotors: { [mount]: c6() }, launch: DEFAULT_CONDITIONS, configLayers: 1, savedAt: 1,
      treeRestoreNotes: ['Unreadable imported simulation records were removed.'] };
    expect(() => autosaveToOrk(s)).toThrow(/omit repaired autosave data/);
  });
  it('M2 returns deduplicated Auto-delay and writer notes with the recovery file', () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const motor = { ...c6(), meta: { ...c6().meta, autoDelay: true } };
    const session: SessionState = { tree, mountMotors: { [mount]: motor }, launch: DEFAULT_CONDITIONS,
      activeConfigId: 'A', configLayers: 1, savedAt: 1,
      savedConfigs: [
        { id: 'A', name: 'Active', isDefault: true, motors: { [mount]: motor } },
        { id: 'B', name: 'Stored', isDefault: false, motors: { [mount]: motor } },
      ], flownAutoDelays: { A: { [mount]: 7 } },
    };
    session.flownAutoDelayHardwareKey = autoDelayHardwareKey(session);
    const real = orkFile.exportOrk;
    const writer = vi.spyOn(orkFile, 'exportOrk');
    writer.mockImplementation(input => { input.notes?.push('Writer caution'); return real(input); });
    try {
      const out = autosaveToOrk(session);
      expect(out.notes).toHaveLength(3);
      expect(out.notes.join('\n')).toContain('saved at 7 s, the delay it flies on Auto');
      expect(out.notes.join('\n')).toContain('provisional 5 s');
      expect(out.notes).toContain('Writer caution');
      localStorage.setItem(KEY, JSON.stringify(session));
      expect(autosavedDesignFile()!.notes).toEqual(out.notes);
    } finally { writer.mockRestore(); }
  });
  it('S1d-b2 keeps the complete raw autosave when the EX archive would omit a motor', () => {
    const mounts = Array.from({ length: 5 }, (_, i) => ({ type: 'innertube' as const, id: `m${i}`, motorMount: true }));
    const configs = Array.from({ length: 205 }, (_, c) => ({ id: `c${c}`, name: `Config ${c}`, isDefault: c === 0,
      motors: Object.fromEntries(mounts.map((mount, m) => {
        const designation = `EX${c * 5 + m}`;
        return [mount.id, { ...c6(), label: designation, meta: { manufacturer: 'EX', label: designation },
          spec: { designation, diameter: 0.018, length: 0.07, ejectionDelay: 5,
            times: [0, 0.2, 1.9], thrusts: [0, 14, 0], masses: [0.024, 0.02, 0.013], cgX: 0.035 } }];
      })) }));
    const session = { tree: { components: [{ type: 'stage', id: 's', children: mounts }] },
      launch: DEFAULT_CONDITIONS, savedAt: 0, savedConfigs: configs, configLayers: 1,
      detachedOverrides: {}, mountMotors: {}, activeConfigId: null } satisfies SessionState;
    const raw = JSON.stringify(session);
    localStorage.setItem(KEY, raw);
    const file = autosavedDesignFile()!;
    expect(file.ork).toBe(false);
    expect(file.extension).toBe('.json');
    expect(file.data).toBe(raw);
    expect(JSON.parse(file.data).savedConfigs.flatMap((c: { motors: Record<string, unknown> }) => Object.keys(c.motors)))
      .toHaveLength(1025);
  });
  it('recovers the original over-limit tree as ork instead of the starter', () => {
    let body: ComponentNode = { type: 'bodytube', name: 'Deep original', length: 0.1, outerRadius: 0.01 };
    for (let i = 0; i < 4; i++) body = { type: 'bodytube', length: 0.1, outerRadius: 0.02, children: [
      { type: 'podset', instanceCount: 32, children: [body] },
    ] };
    const session = { tree: { name: 'Original over-limit', components: [{ type: 'stage', children: [body] }] },
      launch: DEFAULT_CONDITIONS, savedAt: 0 } satisfies SessionState;
    localStorage.setItem(KEY, JSON.stringify(session));
    const { xml } = autosaveToOrk(session);
    expect(xml).toContain('Original over-limit');
    expect(xml).toContain('Deep original');
    expect(xml.match(/<instancecount>32<\/instancecount>/g)).toHaveLength(4);
    const file = autosavedDesignFile()!;
    expect(file).toMatchObject({ ork: true, reopenable: false, name: 'Original_over-limit-autosave.ork' });
    expect(file.notes.join(' ')).toContain('expanded component limit');
    expect(() => importOrk(file.data)).toThrow(/instances/i);
    expect(file.data).toContain('Deep original');
    expect(file.data.match(/<instancecount>32<\/instancecount>/g)).toHaveLength(4);
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual(session);
    const writer = vi.spyOn(orkFile, 'exportOrk').mockImplementation(() => { throw new Error('writer unavailable'); });
    try {
      expect(autosavedDesignFile()).toMatchObject({ ork: false, extension: '.json', data: localStorage.getItem(KEY) });
    } finally { writer.mockRestore(); }
  });
  it('does not offer to reopen a recovery .ork beyond the logical part limit', () => {
    const body = { type: 'bodytube', length: 0.1, outerRadius: 0.02 } as const;
    const tree: RocketTree = { components: [{ type: 'stage',
      children: Array.from({ length: MAX_DESIGN_PARTS }, (_, i) => ({ ...body, id: `b-${i}` })),
    }] };
    localStorage.setItem(KEY, JSON.stringify({ tree, launch: DEFAULT_CONDITIONS, configLayers: 1, savedAt: 1 } satisfies SessionState));
    const file = autosavedDesignFile()!;
    expect(file).toMatchObject({ ork: true, reopenable: false });
    expect(file.notes.join(' ')).toContain('the app cannot reopen this .ork');
    expect(() => importOrk(file.data)).toThrow(/parts/i);
  });
  it('labels a crash backup of an empty design as settings only', () => {
    const { xml, reopenable, notes } = autosaveToOrk({
      tree: { name: 'Empty session', components: [{ type: 'stage', children: [] }] },
      launch: DEFAULT_CONDITIONS, savedAt: 0,
    });
    expect(xml).toContain('Empty session');
    expect(reopenable).toBe(false);
    expect(notes.join(' ')).toContain('holds settings only');
    expect(() => importOrk(xml)).toThrow(/No supported components/);
  });
  it('S1d-7 preserves plugged delays in a held raw JSON recovery', () => {
    const storage = localStorage;
    vi.stubGlobal('localStorage', { getItem: (key: string) => storage.getItem(key),
      setItem: () => { throw new Error('quota'); }, length: 0 });
    try {
      const motor = c6(); motor.spec.ejectionDelay = Infinity;
      storeDesign({ name: 'Broken', components: null } as unknown as RocketTree, { mount: motor });
      vi.runAllTimers();
      const file = autosavedDesignFile()!;
      expect(file.extension).toBe('.json');
      expect(JSON.parse(file.data).mountMotors.mount.spec.ejectionDelay).toBe('Infinity');
    } finally { vi.unstubAllGlobals(); }
  });
  it.each([false, true])('recovers the newest design after refused writes (blocked reads: %s)', (blocked) => {
    storeDesign({ ...defaultTree(), name: 'Stored A' }, {});
    vi.runAllTimers();
    const storage = localStorage;
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => { if (blocked) throw new Error('blocked'); return storage.getItem(key); },
      setItem: () => { throw new Error('quota'); },
      get length() { return 0; },
    });
    try {
      storeDesign({ ...defaultTree(), name: 'Unsaved B' }, {});
      vi.runAllTimers();
      expect(importOrk(autosavedDesignFile()!.data).name).toBe('Unsaved B');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('falls back to stored bytes when a held edit cannot be serialized or exported', () => {
    storeDesign(defaultTree(), {});
    vi.runAllTimers();
    const raw = localStorage.getItem(KEY)!;
    const tree = { ...defaultTree(), components: null } as unknown as RocketTree;
    Object.assign(tree, { toJSON: () => { throw new Error('unserializable'); } });
    storeDesign(tree, {});
    vi.runAllTimers();
    const file = autosavedDesignFile()!;
    expect(file.ork).toBe(false);
    expect(file.data).toBe(raw);
    expect(file.extension).toBe('.json');
  });

  it('exports a held first save as ork when JSON serialization fails and the slot is empty', () => {
    const tree = { ...defaultTree(), name: 'Unsaved first design' };
    Object.assign(tree, { toJSON: () => { throw new Error('unserializable'); } });
    storeDesign(tree, {});
    vi.runAllTimers();
    expect(localStorage.getItem(KEY)).toBeNull();
    const file = autosavedDesignFile();
    expect(file).toMatchObject({ ork: true, extension: '.ork' });
    expect(importOrk(file!.data).name).toBe('Unsaved first design');
  });

  it('returns null when a held first save cannot be serialized or exported and the slot is empty', () => {
    const tree = { ...defaultTree(), components: null } as unknown as RocketTree;
    Object.assign(tree, { toJSON: () => { throw new Error('unserializable'); } });
    storeDesign(tree, {});
    vi.runAllTimers();
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(autosavedDesignFile()).toBeNull();
  });

  it('writes the autosave as an .ork that opens with its parts, motor, launch and measured figures', () => {
    const tree = { ...defaultTree(), name: 'Crashy Rocket' };
    const mount = motorMounts(tree)[0]!.id!;
    storeDesign(tree, { [mount]: c6() });
    vi.runAllTimers();

    const file = autosavedDesignFile()!;
    expect(file.ork).toBe(true);
    expect(file.name).toBe('Crashy_Rocket-autosave.ork');
    const back = importOrk(file.data);
    expect(back.name).toBe('Crashy Rocket');
    expect(JSON.stringify(back.tree.components.map((s) => s.children?.map((c) => c.type))))
      .toBe(JSON.stringify(tree.components.map((s) => s.children?.map((c) => c.type))));
    // The reader mints its own node ids; the motor is on the imported tree's mount.
    const backMount = motorMounts(back.tree)[0]!.id!;
    expect(back.motors[backMount]?.designation).toBe('C6');
    expect(back.motors[backMount]?.delay).toBe(5);
    expect(back.measured).toEqual({ massKg: 0.031, cgM: 0.2 });
    expect(back.launch?.latitudeDeg).toBe(DEFAULT_CONDITIONS.latitudeDeg);
  });

  it('includes the last edit still waiting in the debounce', () => {
    const tree = { ...defaultTree(), name: 'Before' };
    storeDesign(tree, {});
    vi.runAllTimers();
    storeDesign({ ...tree, name: 'After the last keystroke' }, {}); // not yet written
    expect(importOrk(autosavedDesignFile()!.data).name).toBe('After the last keystroke');
  });

  it('while another tab holds the slot, hands over THIS tab\'s held design, not the slot\'s', () => {
    storeDesign({ ...defaultTree(), name: 'Mine' }, {});
    vi.runAllTimers();
    // Another tab writes its own design into the slot…
    const other = JSON.parse(localStorage.getItem(KEY)!) as Record<string, unknown>;
    localStorage.setItem(KEY, JSON.stringify({ ...other, stamp: 'othertab', tree: { ...defaultTree(), name: 'Theirs' } }));
    // …so this tab's next write is held back (services/session.ts).
    storeDesign({ ...defaultTree(), name: 'Mine, edited' }, {});
    vi.runAllTimers();
    expect(importOrk(autosavedDesignFile()!.data).name).toBe('Mine, edited');
  });

  it('hands over the stored bytes as JSON when they cannot be read as a design', () => {
    localStorage.setItem(KEY, '{"tree": not json at all');
    const file = autosavedDesignFile()!;
    expect(file.ork).toBe(false);
    expect(file.name).toBe('rocket-autosave.json');
    expect(file.data).toBe('{"tree": not json at all');
  });

  it('is null when there is no autosave', () => {
    expect(autosavedDesignFile()).toBeNull();
  });

  /**
   * The references a file could not match are the SESSION's own working set
   * (SessionState.unmatchedRefs), which a design with no configurations —
   * a hand-rolled .ork keying <motor configid> with none declared — keeps
   * nowhere else. This read them off the active configuration alone, so such a
   * design's recovery file lost its motor (seam review of audit 2026-09-22).
   */
  it('carries the session’s own unmatched references on a design with no configurations', () => {
    const tree = { ...defaultTree(), name: 'Configless' };
    const mount = motorMounts(tree)[0]!.id!;
    saveSessionDebounced({
      tree, mountMotors: {}, launch: DEFAULT_CONDITIONS,
      unmatchedRefs: { [mount]: { designation: 'K1100T', manufacturer: 'AeroTech', diameter: 0.054, length: 0.4, delay: Infinity, mountId: mount } },
    });
    vi.runAllTimers();
    const back = importOrk(autosavedDesignFile()!.data);
    const backMount = motorMounts(back.tree)[0]!.id!;
    expect(back.motors[backMount]?.designation).toBe('K1100T');
    expect(back.motors[backMount]?.delay).toBe(Infinity);
  });

  /**
   * TWO MOUNTS IN THE SAME STAGE AND RANK (verifier's review of audit
   * 2026-09-30, item 23), one with a motor no catalogue has: which of them keeps
   * the weighed pad mass goes by the order a set comes in, and this file writes
   * each set in the order a Save does. The working set's loaded motor first, so
   * the value under its card is the one kept; a stored configuration's
   * references first, so the value the file put on the motor it could not load
   * is kept.
   */
  it('keeps each configuration’s pad mass where a Save keeps it, on two mounts of one stage', () => {
    const base = defaultTree();
    const body = base.components[0]!.children!.find((n) => n.type === 'bodytube')!;
    const tree = addChild(base, body.id!, {
      type: 'innertube', id: 'mmt-b', name: 'Second MMT', motorMount: true,
      length: 0.07, outerRadius: 0.0095, thickness: 0.0003,
    } as ComponentNode);
    const starter = motorMounts(tree).find((m) => m.id !== 'mmt-b')!.id!;
    const zq = { designation: 'ZQ9999X', manufacturer: 'AeroTech', diameter: 0.018, length: 0.07, delay: 6 };
    const working = { 'mmt-b': { ...c6(), padMassKg: 0.42 } };
    saveSessionDebounced({
      tree, mountMotors: working, launch: DEFAULT_CONDITIONS, activeConfigId: 'W', unmatchedRefs: { [starter]: zq },
      savedConfigs: [
        { id: 'W', name: null, isDefault: true, motors: working, unmatchedRefs: { [starter]: zq } },
        {
          id: 'X', name: 'Other', isDefault: false, motors: { 'mmt-b': c6() },
          unmatchedRefs: { [starter]: { ...zq, padMassKg: 0.5 } },
        },
      ],
    });
    vi.runAllTimers();
    const back = importOrk(autosavedDesignFile()!.data);
    expect(Object.fromEntries(back.configs.map((c) => [c.id, c.padMassKg]))).toEqual({ W: 0.42, X: 0.5 });
  });

  /**
   * AN AUTO MOUNT AT THE DELAY IT FLEW (audit 2026-09-30, item 23). A Save
   * writes an Auto mount at the delay its newest qualifying flight
   * flew; this file wrote the provisional delay, so the design reopened flying
   * a delay Auto never flew. The runs that say are judged against the build
   * and the model, which a crash leaves nothing of, so App keeps what a Save
   * would write beside the design (SessionState.flownAutoDelays).
   */
  describe('an Auto mount', () => {
    const auto = (): MountMotor => ({ ...c6(), label: 'C6 (auto delay)', meta: { ...c6().meta, autoDelay: true } });

    it('is written at the delay it flew, as a Save would write it', () => {
      const tree = { ...defaultTree(), name: 'Auto' };
      const mount = motorMounts(tree)[0]!.id!;
      saveSessionDebounced(stamped({
        configLayers: 1, detachedOverrides: {}, tree, mountMotors: { [mount]: auto() }, launch: DEFAULT_CONDITIONS, flownAutoDelays: { '': { [mount]: 7 } },
      }));
      vi.runAllTimers();
      const back = importOrk(autosavedDesignFile()!.data);
      expect(back.motors[motorMounts(back.tree)[0]!.id!]?.delay).toBe(7);
    });

    it('in each stored configuration, at the delay that configuration flew', () => {
      const tree = { ...defaultTree(), name: 'Two configurations' };
      const mount = motorMounts(tree)[0]!.id!;
      saveSessionDebounced(stamped({
        configLayers: 1, detachedOverrides: {}, tree, mountMotors: { [mount]: auto() }, launch: DEFAULT_CONDITIONS, activeConfigId: 'A',
        savedConfigs: [
          { id: 'A', name: null, isDefault: true, motors: { [mount]: auto() } },
          { id: 'B', name: 'Windy', isDefault: false, motors: { [mount]: auto() } },
        ],
        flownAutoDelays: { A: { [mount]: 7 }, B: { [mount]: 8 } },
      }));
      vi.runAllTimers();
      const back = importOrk(autosavedDesignFile()!.data);
      const backMount = motorMounts(back.tree)[0]!.id!;
      const delayIn = (id: string) => back.configs.find((c) => c.id === id)?.motors[backMount]?.delay;
      expect([delayIn('A'), delayIn('B')]).toEqual([7, 8]);
    });

    it.each([false, true])('drops migrated Auto delays per configuration with a hardware stamp: %s', withStamp => {
      const tree = defaultTree();
      const mount = motorMounts(tree)[0]!.id!;
      const motor = auto();
      const old = { ...motor, meta: { ...motor.meta, motorId: 'removed-row' }, spec: {
        ...motor.spec, times: [0, 1, 2], thrusts: [0, 93, 0], masses: [0.024, 0.02, 0.013], catalogueImpulseNs: 100,
      } };
      const steady = { ...old, spec: { ...old.spec, catalogueImpulseNs: 93 } };
      const session = {
        configLayers: 1 as const, detachedOverrides: {}, tree, launch: DEFAULT_CONDITIONS, activeConfigId: 'A',
        mountMotors: { [mount]: old }, savedAt: 1,
        savedConfigs: [
          { id: 'A', name: 'Main', isDefault: true, motors: { [mount]: steady } },
          { id: 'B', name: 'Also changed', isDefault: false, motors: { [mount]: old } },
          { id: 'C', name: 'Same thrust', isDefault: false, motors: { [mount]: steady } },
        ],
        flownAutoDelays: { A: { [mount]: 7 }, B: { [mount]: 8 }, C: { [mount]: 9 } },
      };
      localStorage.setItem(KEY, JSON.stringify(withStamp ? stamped(session) : session));
      const back = importOrk(autosavedDesignFile()!.data);
      const backMount = motorMounts(back.tree)[0]!.id!;
      const delayIn = (id: string) => back.configs.find(c => c.id === id)?.motors[backMount]?.delay;
      expect([delayIn('A'), delayIn('B'), delayIn('C')]).toEqual([5, 5, 9]);
    });

    it('keeps its provisional delay, and the file is still an .ork, when what is stored is not a table of delays', () => {
      const tree = { ...defaultTree(), name: 'Garbled' };
      const mount = motorMounts(tree)[0]!.id!;
      storeDesign(tree, { [mount]: auto() });
      vi.runAllTimers();
      const stored = JSON.parse(localStorage.getItem(KEY)!) as Record<string, unknown>;
      for (const garbled of [
        null, 7, { '': null }, { '': [7] }, { '': { [mount]: '7' } }, { '': { [mount]: -1 } },
        // One run flew all of a configuration's mounts: a table with a bad
        // entry is not that run's, so none of it is taken.
        { '': { [mount]: 7, another: 'x' } },
      ]) {
        localStorage.setItem(KEY, JSON.stringify({ ...stored, flownAutoDelays: garbled }));
        const file = autosavedDesignFile()!;
        expect(file.ork, JSON.stringify(garbled)).toBe(true);
        const back = importOrk(file.data);
        expect(back.motors[motorMounts(back.tree)[0]!.id!]?.delay, JSON.stringify(garbled)).toBe(5);
      }
    });
  });
});
