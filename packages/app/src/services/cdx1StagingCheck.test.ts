// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RocketTree } from '@online-openrocket/engine';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SavedConfig } from '../model/design.js';
import { autosavedDesignFile, autosaveToOrk } from './autosaveBackup.js';
import { cdx1StagingNotes } from './cdx1StagingCheck.js';
import { headlessNoteText } from './importApply.js';
import { noteFlags } from './importNotes.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { exportOrk, importOrk } from './orkFile.js';
import { importCdx1 } from './rasaeroFile.js';
import { discardSession, flushSession, heldSession, loadSession, saveSessionDebounced, SESSION_VERSIONS, type SessionState } from './session.js';
import { designStateFromSession } from './sessionRestore.js';

const fixture = (name: string) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), '__fixtures__', name), 'utf8');
type Opened = ReturnType<typeof importCdx1>;
const now = (separation: number, ignition: number): Opened => importCdx1(fixture('Complex.Two-Stage.CDX1')
  .replace(/<Booster1SeparationDelay>[^<]*</g, `<Booster1SeparationDelay>${separation}<`).replace(/<SustainerIgnitionDelay>[^<]*</g, `<SustainerIgnitionDelay>${ignition}<`));
/** The same file as v0.271 and earlier read it: the ignition delay alone, counted from burnout. At 0 s it is the mount's own setting and in no configuration. */
const old = (separation: number, ignition: number): Opened => {
  const r = now(0, ignition);
  return { ...r, configs: r.configs.map(c => ({ ...c, separations: Object.fromEntries(Object.entries(c.separations!).map(([id, s]) => [id, { ...s, separationDelay: separation }])) })) };
};
const EARLY = 'This design comes from a RASAero file, and an upper motor lights before the stage below it has separated: ';
const MAYBE = 'An earlier version of the app opened this design from a RASAero file and took the ignition delay of an upper motor as counted from burnout: ';
const said = (notes: string[]) => notes.filter(note => note.startsWith(EARLY) || note.startsWith(MAYBE));
const save = (r: Pick<Opened, 'tree' | 'motors' | 'configs' | 'chosenConfigId'>) => exportOrk({ name: 'Staged', tree: r.tree, motors: r.motors, configs: r.configs, activeConfigId: r.chosenConfigId });
const saved = (r: Opened) => importOrk(save(r));
/** As a version before the mark wrote it. */
const savedByOld = (r: Opened) => { const xml = save(r); expect(xml).toMatch(/<rocket>\s*<name mmrsim-staging="separation">/); return importOrk(xml.replace(' mmrsim-staging="separation"', '')); };
const session = (r: Opened, extra: Partial<SessionState> = {}): SessionState => ({ tree: r.tree, launch: DEFAULT_CONDITIONS, savedAt: 1,
  savedConfigs: r.configs.map(({ motors, ...c }) => ({ ...c, motors: {}, unmatchedRefs: motors })) as unknown as SavedConfig[], activeConfigId: r.chosenConfigId, ...extra } as SessionState);

describe('designs an older version opened from a RASAero file (CDX1-STAGE-1)', () => {
  afterEach(() => { flushSession(); localStorage.clear(); });

  it.each([[2, 0], [2, 0.5], [0.25, 0]])('separation %s s, ignition %s s after burnout: named on every opening until it is corrected', (separation, ignition) => {
    const line = `${EARLY}“Sustainer” ${ignition} s after burnout, the stage below it separates ${separation} s after burnout. `
      + 'RASAero counts the ignition delay from the separation; the app took it as counted from burnout until v0.271. '
      + 'If you set it this way on purpose, leave it. Otherwise open the .CDX1 file again, or add the separation delay to the ignition delay of that motor on Motors & Configuration, and check every configuration.';
    const first = savedByOld(old(separation, ignition));
    expect(said(first.notes)).toEqual([line]);
    expect(headlessNoteText(line)).toBe(line.replace(' on Motors & Configuration', '')); // the API names no page of the app
    expect(noteFlags(first.notes).filter(f => f.kind === 'I11.rasaero-staging').map(f => f.tier)).toEqual(['caution']);
    // Saved again without a change, it is as wrong as before.
    expect(said(importOrk(save(first)).notes)).toEqual([line]);
    // Corrected as the line says, or opened from the .CDX1 again: nothing more to say.
    const corrected = { ...first, tree: { ...first.tree, ignitionDefaults: Object.fromEntries(Object.entries(first.tree.ignitionDefaults!).map(([id, i]) => [id, i.event === 'burnout' ? { ...i, delay: separation + ignition } : i])) },
      configs: first.configs.map(c => ({ ...c, ignitions: {} })) };
    expect(said(importOrk(save(corrected)).notes)).toEqual([]);
    expect(said(saved(now(separation, ignition)).notes)).toEqual([]);
  });

  it('an ignition after the separation may be corrected already: named once, with a comparison and no figure to add', () => {
    const first = savedByOld(old(0.9, 20));
    expect(said(first.notes)).toEqual([`${MAYBE}“Sustainer” lights 20 s after burnout, the stage below it separates 0.9 s after burnout. `
      + 'RASAero counts it from the separation, so the motor may light too early here. Compare the delay with the .CDX1 file, or open that file again.']);
    expect(said(importOrk(save(first)).notes)).toEqual([]);
    expect(said(saved(now(0.9, 20)).notes)).toEqual([]);
  });

  it('names every upper motor of a three-stage file', () => {
    const r = importCdx1(fixture('ThreeCarbYen-2018.CDX1'));
    const [line] = said(savedByOld(r).notes);
    expect(line).toMatch(/“Sustainer” lights 21\.5 s after burnout, the stage below it separates 0\.9 s after burnout; “Booster[^”]*” lights 7\.4 s after burnout, the stage below it separates 0\.9 s after burnout/);
  });

  it('looks at every motor of the upper stage, and only where the stage below has one', () => {
    const r = old(2, 0), [top, bottom] = Object.keys(r.configs[0]!.motors) as [string, string];
    const upper = r.tree.components[0]!, tube = upper.children!.find(n => JSON.stringify(n).includes(`"${top}"`))!;
    const tree = { ...r.tree, ignitionDefaults: { ...r.tree.ignitionDefaults, [top]: { event: 'ejectioncharge' as const, delay: 0 }, second: { event: 'burnout' as const, delay: 0 } },
      components: [{ ...upper, children: upper.children!.map(n => n === tube ? { ...n, children: [...(n.children ?? []), { type: 'innertube' as const, id: 'second', length: 0.1, outerRadius: 0.01, motorMount: true }] } : n) }, ...r.tree.components.slice(1)] };
    const motors = (ids: string[]) => r.configs.map(c => ({ ...c, ignitions: {}, motors: Object.fromEntries(ids.map(id => [id, c.motors[top]!])) }));
    expect(cdx1StagingNotes(tree, motors([top, 'second', bottom]), true)).toHaveLength(1);
    expect(cdx1StagingNotes(tree, motors([top, bottom]), true)).toEqual([]);   // waits for the charge
    expect(cdx1StagingNotes(tree, motors(['second']), true)).toEqual([]);      // nothing below burns out
  });

  it('stays quiet without a separation delay, on another trigger, and for designs that never were a .CDX1', () => {
    expect(said(savedByOld(old(0, 8)).notes)).toEqual([]);
    const r = old(2, 0), notes = (change: (c: Opened['configs'][number]) => object, tree = r.tree) => cdx1StagingNotes(tree, r.configs.map(c => ({ ...c, ...change(c) })), false);
    expect(notes(() => ({}))).toHaveLength(1);
    expect(notes(c => ({ id: `my-${c.id}` }))).toEqual([]);
    // Copies beside an original: named while they are wrong for certain, otherwise nothing is known about them.
    const copies = (r2: Opened) => [{ ...r2.configs[0]!, motors: {} }, ...r2.configs.map(c => ({ ...c, id: `copy of ${c.id}` }))];
    expect(cdx1StagingNotes(r.tree, copies(r), false)).toHaveLength(1);
    const later = old(0.9, 20);
    expect(cdx1StagingNotes(later.tree, copies(later), false)).toEqual([]);
    expect(notes(c => ({ ignitions: Object.fromEntries(Object.keys(c.motors).map(id => [id, { event: 'ejectioncharge', delay: 0 }])) }))).toEqual([]);
    expect(notes(c => ({ separations: Object.fromEntries(Object.entries(c.separations!).map(([id, s]) => [id, { ...s, separationEvent: 'ejection' }])) }))).toEqual([]);
    expect(notes(() => ({ motors: {} }))).toEqual([]);
    const own = exportOrk({ name: 'Own', tree: r.tree, motors: r.motors, configs: r.configs.map((c, i) => ({ ...c, id: `own-${i}` })), activeConfigId: null });
    expect(own).not.toContain('mmrsim-staging');
    expect(said(importOrk(own).notes)).toEqual([]);
  });

  it('a motor in a strap-on is not the motor of the stage that carries it', () => {
    const r = old(2, 0), [top, bottom] = Object.keys(r.configs[0]!.motors) as [string, string], lower = r.tree.components[1]!;
    const tree = { ...r.tree, components: [r.tree.components[0]!, { ...lower, children: [...lower.children!, { type: 'bodytube' as const, id: 'core', length: 0.2, outerRadius: 0.03, thickness: 0.001, children: [
      { type: 'parallelstage' as const, id: 'strap', children: [{ type: 'bodytube' as const, id: 'strapTube', length: 0.2, outerRadius: 0.02, thickness: 0.001, motorMount: true }] }] }] }] };
    const motors = (id: string) => r.configs.map(c => ({ ...c, motors: { [top]: c.motors[top]!, [id]: c.motors[bottom]! } }));
    expect(cdx1StagingNotes(tree, motors(bottom), true)).toHaveLength(1);
    expect(cdx1StagingNotes(tree, motors('strapTube'), true)).toEqual([]);
  });

  it('an autosave is named by the same rule: every time while it is wrong for certain, otherwise once', () => {
    const r = old(2, 0), restore = (extra?: Partial<SessionState>) => designStateFromSession(session(r, extra), { legacyMaxMotorLengthM: null }).restoreNotes;
    expect(said(restore())).toHaveLength(1);
    expect(said(restore({ cdx1StagingVersion: 1 }))).toHaveLength(1);
    const maybe = session(old(0.9, 20)), reopen = (extra: Partial<SessionState>) => said(designStateFromSession({ ...maybe, ...extra }, { legacyMaxMotorLengthM: null }).restoreNotes);
    expect(reopen({})).toHaveLength(1);
    expect(reopen({ cdx1StagingVersion: 1 })).toEqual([]);
    // From before the settings layers (configLayers), when each motor carried its own ignition.
    const { ignitionDefaults: _defaults, ...oldTree } = r.tree;
    const unlayered = r.configs.map(({ motors, ignitions: _ignitions, ...c }) => ({ ...c, motors: {}, unmatchedRefs: motors })) as unknown as SavedConfig[];
    expect(said(restore({ tree: oldTree, savedConfigs: unlayered }))).toHaveLength(1);
    // As the app writes it and reads it back.
    const { savedAt: _at, ...design } = maybe;
    saveSessionDebounced(design);
    flushSession();
    const loaded = loadSession()!;
    expect(loaded.savedConfigs).toHaveLength(maybe.savedConfigs!.length);
    expect(said(designStateFromSession(loaded, { legacyMaxMotorLengthM: null }).restoreNotes)).toEqual([]);
  });

  it('the recovery download of an older autosave is still an .ork, says so, and the file says it again when it is opened', () => {
    const { xml, notes } = autosaveToOrk(session(old(2, 0)));
    expect(said(notes)).toHaveLength(1);
    expect(said(importOrk(xml).notes)).toEqual(said(notes));
  });

  it('D30 S4c-1 a held design is one of this build: its recovery file blames no older version', () => {
    const { savedAt: _at, ...design } = session(old(0.9, 20));
    const storage = localStorage;
    vi.stubGlobal('localStorage', { getItem: (key: string) => storage.getItem(key),
      setItem: () => { throw new Error('quota'); }, length: 0 });
    try {
      saveSessionDebounced(design);
      flushSession();
      expect(heldSession()).not.toBeNull();
      const file = autosavedDesignFile()!;
      expect(file.ork).toBe(true);
      expect(said(file.notes)).toEqual([]);
      // Wrong for certain is still said.
      const { savedAt: _then, ...wrong } = session(old(2, 0));
      saveSessionDebounced(wrong);
      flushSession();
      expect(said(autosavedDesignFile()!.notes)).toHaveLength(1);
      // The raw fallback carries the same stamps.
      saveSessionDebounced({ ...design, tree: { name: 'Broken', components: null } as unknown as RocketTree });
      flushSession();
      const raw = autosavedDesignFile()!;
      expect(raw.extension).toBe('.json');
      expect(JSON.parse(raw.data)).toMatchObject(SESSION_VERSIONS);
    } finally { vi.unstubAllGlobals(); discardSession(); }
  });
});
