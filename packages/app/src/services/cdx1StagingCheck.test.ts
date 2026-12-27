// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { SavedConfig } from '../model/design.js';
import { autosaveToOrk } from './autosaveBackup.js';
import { cdx1StagingNote } from './cdx1StagingCheck.js';
import { noteFlags } from './importNotes.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { exportOrk, importOrk } from './orkFile.js';
import { importCdx1 } from './rasaeroFile.js';
import { flushSession, loadSession, saveSessionDebounced, type SessionState } from './session.js';
import { designStateFromSession } from './sessionRestore.js';

// A saved design holds the ignition delay as v0.271 and earlier read it from a .CDX1: counted from burnout, not from the separation.
const fixture = (name: string) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), '__fixtures__', name), 'utf8');
const staged = (separation: number, ignition: number, name = 'Complex.Two-Stage.CDX1') => importCdx1(fixture(name)
  .replace(/<Booster1SeparationDelay>[^<]*</g, `<Booster1SeparationDelay>${separation}<`).replace(/<SustainerIgnitionDelay>[^<]*</g, `<SustainerIgnitionDelay>${ignition}<`));
const said = (notes: string[]) => notes.filter(note => note.startsWith('An earlier version of the app opened this design from a RASAero file.'));
const save = (r: ReturnType<typeof importCdx1>) => exportOrk({ name: 'Staged', tree: r.tree, motors: r.motors, configs: r.configs, activeConfigId: r.chosenConfigId });
const unstamped = (xml: string) => { expect(xml).toContain(' mmrsim-staging="separation"'); return xml.replace(' mmrsim-staging="separation"', ''); };
const session = (r: ReturnType<typeof importCdx1>, extra: Partial<SessionState> = {}): SessionState => ({ tree: r.tree, launch: DEFAULT_CONDITIONS, savedAt: 1,
  savedConfigs: r.configs.map(({ motors, ...c }) => ({ ...c, motors: {}, unmatchedRefs: motors })) as unknown as SavedConfig[], activeConfigId: r.chosenConfigId, ...extra } as SessionState);

describe('designs an older version opened from a RASAero file (CDX1-STAGE-1)', () => {
  afterEach(() => { flushSession(); localStorage.clear(); });
  it('an .ork saved by an older version names the late separation once; one saved since does not', () => {
    const xml = save(staged(2, 4)), old = importOrk(unstamped(xml));
    expect(said(old.notes)).toEqual(['An earlier version of the app opened this design from a RASAero file. It counted the ignition delay of an upper motor from the burnout of the stage below; '
      + 'RASAero counts it from the separation of that stage, which comes later: 2 s for “Sustainer”. The motor may light too early here. '
      + 'Open the .CDX1 file again, or add those seconds to the ignition delay under Motors & Configuration.']);
    expect(noteFlags(old.notes).filter(f => f.kind === 'I11.rasaero-staging').map(f => f.tier)).toEqual(['caution']);
    expect(said(importOrk(xml).notes)).toEqual([]);
  });

  it('names every upper motor of a three-stage file', () => {
    const r = importCdx1(fixture('ThreeCarbYen-2018.CDX1'));
    expect(said(importOrk(unstamped(save(r))).notes)[0]).toMatch(/comes later: 0\.9 s for “Sustainer”, 0\.9 s for “[^”]+”(, [\d.]+ s for “[^”]+”)*\. /);
  });

  it('stays quiet without a separation delay, on another trigger, and for designs that never were a .CDX1', () => {
    expect(said(importOrk(unstamped(save(staged(0, 8)))).notes)).toEqual([]);
    const r = staged(2, 4), note = (change: (c: ReturnType<typeof importCdx1>['configs'][number]) => object) => cdx1StagingNote(r.tree, r.configs.map(c => ({ ...c, ...change(c) })));
    expect(note(() => ({}))).toBeDefined();
    expect(note(c => ({ id: `my-${c.id}` }))).toBeUndefined();
    expect(note(c => ({ ignitions: Object.fromEntries(Object.keys(c.motors).map(id => [id, { event: 'ejectioncharge', delay: 0 }])) }))).toBeUndefined();
    expect(note(() => ({ motors: {} }))).toBeUndefined();
    const own = exportOrk({ name: 'Own', tree: r.tree, motors: r.motors, configs: r.configs.map((c, i) => ({ ...c, id: `own-${i}` })), activeConfigId: null });
    expect(own).not.toContain('mmrsim-staging');
    expect(said(importOrk(own).notes)).toEqual([]);
  });

  it('an older autosave is named on restore, a current one is not', () => {
    const r = staged(2, 4), restore = (extra?: Partial<SessionState>) => designStateFromSession(session(r, extra), { legacyMaxMotorLengthM: null }).restoreNotes;
    expect(said(restore())).toHaveLength(1);
    expect(said(restore({ cdx1StagingVersion: 1 }))).toEqual([]);
    // As the app writes it and reads it back.
    const { savedAt: _at, ...design } = session(r);
    saveSessionDebounced(design);
    flushSession();
    const loaded = loadSession()!;
    expect(loaded.savedConfigs).toHaveLength(r.configs.length);
    expect(said(designStateFromSession(loaded, { legacyMaxMotorLengthM: null }).restoreNotes)).toEqual([]);
  });

  it('the recovery download of an older autosave is still an .ork, and carries the note', () => {
    const { xml, notes } = autosaveToOrk(session(staged(2, 4)));
    expect(xml).toContain(' mmrsim-staging="separation"');
    expect(said(notes)).toHaveLength(1);
  });
});
