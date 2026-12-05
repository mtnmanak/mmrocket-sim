// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { ComponentNode } from '@online-openrocket/engine';
import { exportOrk, importOrk } from './orkFile.js';
import { ORK_PRESET_IMPORT_STATE, presetImportState } from './orkPresetState.js';
import { designStateFromSession } from './sessionRestore.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import type { Preset } from './presets.js';

const linked = (type: ComponentNode['type'], patch: Partial<ComponentNode> = {}): ComponentNode => ({
  type, orkPresetManufacturer: 'Maker', orkPresetPartNo: 'Part', orkPresetDigest: 'desktop-digest', ...patch,
});
const digest = (node: ComponentNode) => exportOrk({ name: 'Linked',
  tree: { components: [{ type: 'stage', children: [node] }] },
}).match(/<preset[^>]* digest="([^"]*)"/)?.[1];

const save = (nodes: ComponentNode[], notes?: string[]) => exportOrk({ name: 'Linked', notes,
  tree: { components: [{ type: 'stage', children: nodes }] },
});
const tag = (node: ComponentNode) => save([node]).match(/<preset\b[^>]*>/)?.[0];
const reopen = (node: ComponentNode) => importOrk(save([node])).tree.components[0]!.children![0]!;
const restore = (node: ComponentNode) => {
  const session = JSON.parse(JSON.stringify({ tree: { components: [{ type: 'stage', children: [node] }] },
    launch: DEFAULT_CONDITIONS, savedAt: 1 }));
  return designStateFromSession(session, { legacyMaxMotorLengthM: null }).state.tree.components[0]!.children![0]!;
};
const presets: Preset[] = [{ kind: 'Parachute', manufacturer: 'Maker', partNo: 'Part',
  description: 'Catalogue chute', diameter: 1, dragCoefficient: 1.5, mass: 0.02 }];

describe('desktop preset export', () => {
  const open = (type: 'parachute' | 'railbutton', fields: string) => {
    const r = importOrk(`<openrocket version="1.10" creator="OpenRocket 24.12"><rocket><name>Linked</name>
      <subcomponents><stage><subcomponents><${type}>
      <preset type="${type === 'parachute' ? 'PARACHUTE' : 'RAIL_BUTTON'}" manufacturer="Maker" partno="Part" digest="desktop-digest"/>
      ${fields}</${type}></subcomponents></stage></subcomponents></rocket></openrocket>`);
    return r.tree.components[0]!.children![0]!;
  };
  it.each(['parachute', 'railbutton'] as const)('drops %s digest for cleared file-carried preset fields', type => {
    const cdKey = type === 'parachute' ? 'cd' : 'overrideCD';
    const original = open(type, '<cd>1.5</cd><overridecd>0.7</overridecd><overridemass>0.02</overridemass>');
    expect(original[ORK_PRESET_IMPORT_STATE]).toEqual({ [cdKey]: true, overrideMass: true, trustedBlanks: true });
    for (const key of type === 'parachute' ? [cdKey, 'overrideMass'] : ['overrideMass']) {
      for (const value of [undefined, NaN, Infinity]) {
        expect(digest({ ...original, [key]: value })).toBe('');
      }
    }
    expect(digest({ ...original, [cdKey]: 0, overrideMass: 0 })).toBe('desktop-digest');
  });

  it.each(['parachute', 'railbutton'] as const)('keeps untouched automatic desktop %s but retires unknown blank history', type => {
    const original = open(type, '<cd>auto</cd>');
    const cdKey = type === 'parachute' ? 'cd' : 'overrideCD';
    expect(original[ORK_PRESET_IMPORT_STATE]).toEqual({ [cdKey]: false, overrideMass: false, trustedBlanks: true });
    expect(digest(original)).toBe('desktop-digest');
    expect(digest(linked(type))).toBe('');
    // A value added here and then cleared was absent in the imported file.
    expect(digest({ ...original, [cdKey]: undefined })).toBe('desktop-digest');
  });

  it('keeps the import record through session serialization and validates restored records', () => {
    const node = open('parachute', '<cd>1.5</cd>');
    const restore = (part: ComponentNode) => {
      const session = JSON.parse(JSON.stringify({ tree: { components: [{ type: 'stage', children: [part] }] },
        launch: DEFAULT_CONDITIONS, savedAt: 1 }));
      return designStateFromSession(session, { legacyMaxMotorLengthM: null }).state.tree.components[0]!.children![0]!;
    };
    const restored = restore(node);
    expect(restored[ORK_PRESET_IMPORT_STATE]).toEqual({ cd: true, overrideMass: false, trustedBlanks: true });
    expect(digest({ ...restored, cd: undefined })).toBe('');
    for (const bad of [true, [], { cd: 'true', overrideMass: false }, { cd: true },
      { cd: true, overrideMass: false, extra: true }]) {
      const repaired = restore({ ...node, cd: undefined, [ORK_PRESET_IMPORT_STATE]: bad });
      expect(repaired[ORK_PRESET_IMPORT_STATE]).toBeUndefined();
      expect(digest(repaired)).toBe('');
    }
  });

  it.each(['bodytube', 'innertube', 'tubefinset', 'nosecone', 'transition', 'tubecoupler',
    'bulkhead', 'centeringring', 'engineblock', 'launchlug', 'streamer'] as const)(
    'keeps %s links whose preset fields are explicitly written or recomputed', type => {
      expect(digest(linked(type))).toBe('desktop-digest');
    });
});

// Registered in xml-js-suites.mjs: both parser projects run every proof case.
describe('per-part preset proof', () => {
  const open = (type: 'parachute' | 'railbutton', fields: string,
    catalogue?: readonly Preset[], creator = 'OpenRocket 24.12', marker = '') => {
    const r = importOrk(`<openrocket version="1.10" creator="${creator}"><rocket><name>Linked</name>
      <subcomponents><stage><subcomponents><${type}>
      <preset type="${type === 'parachute' ? 'PARACHUTE' : 'RAIL_BUTTON'}" manufacturer="Maker" partno="Part" digest="desktop-digest"${marker}/>
      ${fields}</${type}></subcomponents></stage></subcomponents></rocket></openrocket>`, { presets: catalogue });
    return r.tree.components[0]!.children![0]!;
  };

  it.each(['parachute', 'railbutton'] as const)('drops %s digest for cleared file-carried preset fields at either hop', type => {
    const cdKey = type === 'parachute' ? 'cd' : 'overrideCD';
    const original = open(type, '<cd>1.5</cd><overridecd>0.7</overridecd><overridemass>0.02</overridemass>');
    for (const node of [original, reopen(original)]) {
      for (const key of type === 'parachute' ? [cdKey, 'overrideMass'] : ['overrideMass']) {
        for (const value of [undefined, NaN, Infinity]) {
          const cleared = { ...node, [key]: value };
          expect(digest(cleared)).toBe('');
          expect(tag(cleared)).not.toContain('mmrsim-kept');
          expect(digest(reopen(cleared))).toBe('');
        }
      }
      // Explicit zero follows the preset and overrides it on desktop.
      expect(digest({ ...node, [cdKey]: 0, overrideMass: 0 })).toBe('desktop-digest');
      expect(tag({ ...node, [cdKey]: 0, overrideMass: 0 })).toContain('mmrsim-kept="1"');
    }
  });

  it.each(['parachute', 'railbutton'] as const)('retires an explicit-value kept %s link after reopening and clearing a field', type => {
    const original = open(type, '<cd>1.5</cd><overridemass>0.02</overridemass>');
    expect(digest(original)).toBe('desktop-digest');
    expect(tag(original)).toContain('mmrsim-kept="1"');
    const reopened = reopen(original);
    expect(digest(reopened)).toBe('desktop-digest');
    expect(tag(reopened)).toContain('mmrsim-kept="1"');
    for (const key of type === 'parachute' ? ['cd', 'overrideMass'] : ['overrideMass']) {
      const cleared = { ...reopened, [key]: undefined };
      expect(digest(cleared)).toBe('');
      expect(tag(cleared)).not.toContain('mmrsim-kept');
      expect(digest(reopen(cleared))).toBe('');
    }
  });

  it.each(['parachute', 'railbutton'] as const)('keeps untouched desktop %s blanks across two app saves and sessions', type => {
    let node = open(type, '<cd>auto</cd>');
    for (let hop = 0; hop < 3; hop++) {
      expect(digest(node)).toBe('desktop-digest');
      expect(tag(node)).toContain('mmrsim-kept="1"');
      const restored = restore(node);
      expect(restored[ORK_PRESET_IMPORT_STATE]).toEqual(node[ORK_PRESET_IMPORT_STATE]);
      expect(digest(restored)).toBe('desktop-digest');
      node = reopen(restored);
    }
  });

  it('trusts only the marker on the individual preset, not the file or a sibling', () => {
    const xml = `<openrocket version="1.10" creator="MMRocket Sim"><rocket><name>Linked</name>
      <subcomponents><stage><subcomponents>
      <parachute><name>Trusted chute</name><preset type="PARACHUTE" manufacturer="Maker" partno="Part" digest="desktop-digest" mmrsim-kept="1"/>
      <cd>auto</cd></parachute>
      <parachute><name>Legacy chute</name><preset type="PARACHUTE" manufacturer="Maker" partno="Part" digest="desktop-digest"/>
      <cd>auto</cd></parachute>
      </subcomponents></stage></subcomponents></rocket></openrocket>`;
    const parts = importOrk(xml).tree.components[0]!.children!;
    const notes: string[] = [];
    const exported = save(parts, notes);
    const tags = exported.match(/<preset\b[^>]*>/g)!;
    expect(tags.map(value => value.match(/ digest="([^"]*)"/)?.[1])).toEqual(['desktop-digest', '']);
    expect(tags[0]).toContain('mmrsim-kept="1"');
    expect(tags[1]).not.toContain('mmrsim-kept');
    expect(notes.filter(note => note.includes('catalogue match'))).toEqual([
      expect.stringMatching(/Legacy chute.*OpenRocket.*catalogue match/),
    ]);
    expect(digest(importOrk(xml.replace('mmrsim-kept="1"', '')).tree.components[0]!.children![0]!)).toBe('');
  });

  it.each(['MMRocket Sim', 'Online OpenRocket'])(
    'requires the exact per-preset marker for %s blanks', creator => {
      for (const marker of ['', ' mmrsim-kept="0"', ' mmrsim-kept="true"']) {
        const node = open('parachute', '<cd>auto</cd>', presets, creator, marker);
        expect(node['cd']).toBeUndefined();
        expect(node['overrideMass']).toBeUndefined();
        expect(digest(node)).toBe('');
      }
      expect(digest(open('parachute', '<cd>auto</cd>', presets, creator, ' mmrsim-kept="1"'))).toBe('desktop-digest');
    });

  it('treats a desktop re-save without the marker as desktop provenance', () => {
    const ownXml = save([open('parachute', '<cd>auto</cd>')]);
    const desktopXml = ownXml.replace(/creator="[^"]*"/, 'creator="OpenRocket 24.12"').replace(' mmrsim-kept="1"', '');
    const node = importOrk(desktopXml).tree.components[0]!.children![0]!;
    expect(digest(node)).toBe('desktop-digest');
    expect(tag(node)).toContain('mmrsim-kept="1"');
  });

  it.each(['parachute', 'railbutton'] as const)('retires unknown/legacy %s blank history but retains explicit values', type => {
    const cdKey = type === 'parachute' ? 'cd' : 'overrideCD';
    for (const record of [undefined, { [cdKey]: false, overrideMass: false }]) {
      for (const key of type === 'parachute' ? [cdKey, 'overrideMass'] : ['overrideMass']) {
        const node = restore(linked(type, { [cdKey]: 1.5, overrideMass: 0.02, [key]: undefined,
          [ORK_PRESET_IMPORT_STATE]: record }));
        expect(digest(node)).toBe('');
        expect(digest(reopen(node))).toBe('');
      }
      expect(digest(linked(type, { [cdKey]: 0, overrideMass: 0, [ORK_PRESET_IMPORT_STATE]: record }))).toBe('desktop-digest');
    }
  });

  it('does not retire rail-button identity when only Cd is cleared', () => {
    const node = open('railbutton', '<overridemass>0.02</overridemass><overridecd>0.7</overridecd>');
    // Desktop 24.12's rail-button preset loaders do not supply CD.
    for (const candidate of [node, reopen(node), linked('railbutton', { overrideMass: 0.02 })]) {
      expect(digest({ ...candidate, overrideCD: undefined })).toBe('desktop-digest');
    }
  });

  it.each(['cd', 'overrideMass'])('retires a catalogue-filled %s cleared at either hop', key => {
    const original = open('parachute', '<cd>auto</cd>', presets);
    expect(original['cd']).toBe(1.5);
    expect(original['overrideMass']).toBe(0.02);
    for (const node of [original, reopen(original)]) {
      expect(digest(node)).toBe('desktop-digest');
      const cleared = { ...node, [key]: undefined };
      expect(digest(cleared)).toBe('');
      expect(digest(reopen(cleared))).toBe('');
    }
    expect(original[ORK_PRESET_IMPORT_STATE]).toEqual({ cd: true, overrideMass: true, trustedBlanks: true });
  });

  it('tracks a catalogue-filled mass beside an untouched Cd blank through both hops', () => {
    const original = open('parachute', '<cd>auto</cd>', [{ ...presets[0]!, dragCoefficient: undefined }]);
    expect(original[ORK_PRESET_IMPORT_STATE]).toEqual({ cd: false, overrideMass: true, trustedBlanks: true });
    for (const node of [original, reopen(original)]) {
      expect(digest(node)).toBe('desktop-digest');
      expect(digest({ ...node, overrideMass: undefined })).toBe('');
    }
  });

  it('validates the new proof flag while preserving the exact legacy record shape', () => {
    const node = open('parachute', '<cd>1.5</cd>');
    expect(restore(node)[ORK_PRESET_IMPORT_STATE]).toEqual({ cd: true, overrideMass: false, trustedBlanks: true });
    for (const bad of [true, [], { cd: 'true', overrideMass: false }, { cd: true },
      { cd: true, overrideMass: false, extra: true },
      { cd: false, overrideMass: false, trustedBlanks: 'true' },
      { cd: false, trustedBlanks: true },
      { cd: false, overrideMass: false, trustedBlanks: true, extra: true }]) {
      const repaired = restore({ ...node, cd: undefined, [ORK_PRESET_IMPORT_STATE]: bad });
      expect(repaired[ORK_PRESET_IMPORT_STATE]).toBeUndefined();
      expect(digest(repaired)).toBe('');
    }
    const legacy = linked('parachute', { [ORK_PRESET_IMPORT_STATE]: { cd: false, overrideMass: false } });
    expect(presetImportState(legacy)).toEqual({ cd: false, overrideMass: false });
    expect(digest(restore(legacy))).toBe('');
    expect(digest({ ...legacy, [ORK_PRESET_IMPORT_STATE]: { cd: false, overrideMass: false, trustedBlanks: false } })).toBe('');
  });

  it.each(['bodytube', 'innertube', 'tubefinset', 'nosecone', 'transition', 'tubecoupler',
    'bulkhead', 'centeringring', 'engineblock', 'launchlug', 'streamer'] as const)(
    'marks kept %s links whose preset fields are explicitly written or recomputed', type => {
      expect(digest(linked(type))).toBe('desktop-digest');
      expect(tag(linked(type))).toContain('mmrsim-kept="1"');
    });
});
