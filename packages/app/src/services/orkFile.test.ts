// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { INITIAL_UNITS, noticeQuantity } from '../prefs/units.js';
import { configOntoTree, importedLaunch, planConfigSwitch, planImport, retainedLaunchNote } from './importApply.js';
import type { FlightTree } from '../model/design.js';
import { preservedSimulationExtensions } from './orkExtensions.js';
import { currentXmlParser, browserXmlParser, setXmlParser } from './xmlParse.js';
import { withFlownNozzles } from './flownNozzles.js';
import { stageMotors } from './nozzleFollow.js';
import { testMotor } from './autoDelay.testSupport.js';
import { noteFlags } from './importNotes.js';
import { MAX_STATED_GUIDES } from './statedGuides.js';
import { decodeShareFragment, encodeShareFragment } from './shareLink.js';
import { BASE_DRAG_DECLARATION } from './baseDragImportNotes.js';
import { mountBore, previewMounts, scaleRocket } from '../tree/scaleRocket.js';
import { findNode, motorMounts, nozzleStages } from '../tree/treeModel.js';

it('r5 retains negative default and named configuration event heights', () => {
  const imported = importOrk(MULTI.replaceAll(/<deployaltitude>[^<]+/g, '<deployaltitude>-10')
    .replaceAll(/<separationaltitude>[^<]+/g, '<separationaltitude>-10'));
  const heights = imported.configs.flatMap(c => [
    ...Object.values(c.deployments ?? {}).map(d => d.deployAltitude),
    ...Object.values(c.separations ?? {}).map(d => d.separationAltitude),
  ]).filter(h => h !== undefined);
  expect(heights.length).toBeGreaterThan(0);
  expect(heights.every(h => h === -10)).toBe(true);
  expect(imported.notes.join(' ')).not.toContain('outside the displayable altitude range');
});

it('J6 bounds named configuration event heights before they reach the editor', () => {
  const imported = importOrk(MULTI.replace('<deployaltitude>150.0</deployaltitude>', '<deployaltitude>1e308</deployaltitude>')
    .replaceAll('<separationaltitude>200.0</separationaltitude>', '<separationaltitude>1e308</separationaltitude>'));
  const heights = imported.configs.flatMap(c => [
    ...Object.values(c.deployments ?? {}).map(d => d.deployAltitude),
    ...Object.values(c.separations ?? {}).map(d => d.separationAltitude),
  ]).filter(h => h !== undefined);
  expect(heights.length).toBeGreaterThan(0);
  expect(heights.every(h => Number.isFinite(h / 0.3048))).toBe(true);
  expect(imported.notes.join(' ')).toContain('outside the displayable altitude range');
});
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { DEFAULT_CONDITIONS, kernelSimOptions, PANEL_TIME_STEP_FLOOR_S } from '../components/LaunchPanel.js';
import { conditionsKeyOf } from './simReport.js';
import { resolveFlightState } from './flightState.js';
const effective = (r: ReturnType<typeof importOrk>) => resolveFlightState(r.tree,
  r.configs.map(c => ({ ...c, motors: {} })), r.chosenConfigId, {}, {}).tree;
import { designFingerprint, type DesignSnapshot } from './dirtyState.js';
import { autoDelaySaveNote, exportOrk, flightDataAttrs, importOrk, MIN_IMPORTED_TIME_STEP_S, ORK_CREATOR, type OrkExportConfig, type OrkExportMotor, type OrkMotorRef } from './orkFile.js';

it('W3C r3 refuses a 29 mm four-ring in an imported 60 mm scaled transition bore', () => {
  const design: RocketTree = { components: [{ type: 'stage', children: [{
    type: 'transition', length: 0.2, foreRadius: 0.016, aftRadius: 0.016, thickness: 0.001,
    children: [{ type: 'innertube', id: 'mount', motorMount: true, outerRadius: 0.0055,
      thickness: 0.0005, length: 0.1, cluster: '4-ring', clusterScale: 1 }],
  }] }] };
  const { tree } = importOrk(exportOrk({ name: 'Transition host', tree: design }));
  const mountId = motorMounts(tree)[0]!.id!;
  const opts = { mountChoices: { [mountId]: { boreMm: 29 } } };
  const refused = scaleRocket(tree, 2, opts);
  expect(refused).toMatchObject({ factor: 1, needsAttention: true });
  expect(refused.tree).toBe(tree);
  expect(previewMounts(tree, 2, opts)[0]!.maxBoreMm).toBeCloseTo(60 / (1 + Math.SQRT2) - 2, 6);
  const accepted = scaleRocket(tree, 2, { mountChoices: { [mountId]: { boreMm: 22 } } });
  expect(mountBore(findNode(accepted.tree, mountId)!)).toBeCloseTo(0.022, 9);
});

it.each(['save', 'share', 'recovery'] as const)('r2 names provisional plugged Auto and its recovery consequence on %s', action => {
  for (const format of ['.ork', '.rkt'] as const) {
    for (const autoDelayFrom of ['provisional', 'flown'] as const) {
      const text = autoDelaySaveNote({ designation: 'Test', manufacturer: 'Test', diameter: 0.029, length: 0.1,
        delay: Infinity, autoDelay: true, autoDelayFrom }, format, action)!;
      expect(text).not.toContain('Infinity');
      expect(text).toContain('plugged');
      expect(text).toContain('no ejection charge');
      expect(text).toMatch(/recovery/i);
      expect(text).toMatch(/launch/i);
      if (autoDelayFrom === 'flown') expect(text).not.toContain('no flight');
    }
  }
});
import {
  CATALOGUE_LINK_KEYS, catalogueDifferences, detachPatch, linkedPreset, loadPresets, ORK_PRESET_KEYS, presetPatch,
  type Preset,
} from './presets.js';

const here = dirname(fileURLToPath(import.meta.url));

const automaticRecoveryXml = (line = 'auto', cord = 'auto') => `<openrocket version="1.11" creator="OpenRocket 26.11.beta.01">
  <rocket><name>Automatic recovery</name><subcomponents><stage><subcomponents>
    <nosecone><length>0.1</length><aftradius>0.025</aftradius></nosecone>
    <bodytube><length>0.4</length><radius>0.025</radius><thickness>0.001</thickness><subcomponents>
      <parachute><name>Main chute</name><diameter>0.254</diameter><linelength>${line}</linelength></parachute>
      <shockcord><name>Shock cord</name><cordlength>${cord}</cordlength></shockcord>
    </subcomponents></bodytube>
  </subcomponents></stage></subcomponents></rocket></openrocket>`;
const recoveryParts = (tree: RocketTree) => tree.components[0]!.children![1]!.children!;

it.each(['LowerStageSeparation', 'LOWERSTAGESEPARATION'])('B153 r2 warns about unsupported deployment %s', event => {
  const xml = automaticRecoveryXml('0.4', '1.5').replace('<diameter>0.254</diameter>',
    `<diameter>0.254</diameter><deployevent>${event}</deployevent>`);
  const opened = importOrk(xml);
  expect(recoveryParts(opened.tree)[0]!['deployEvent']).toBe(event);
  expect(opened.notes.join(' ')).toContain('instead of lower-stage separation');
  expect(opened.notes.join(' ')).toContain('Check deployment before flying');
});

describe('OR2611-1 automatic recovery lengths', () => {
  it.each(['auto', 'AUTO', ' auto '])('resolves %j and explains the fixed lengths once per file', token => {
    const opened = importOrk(automaticRecoveryXml(token, token));
    const [chute, cord] = recoveryParts(opened.tree);
    expect(chute!.lineLength).toBeCloseTo(0.254 * 1.5, 12);
    expect(cord!.cordLength).toBeCloseTo((0.1 + 0.4) * 3, 12);
    const notes = (opened.noteTiers ?? []).filter(n => n.kind === 'I07.auto-recovery-length');
    expect(notes).toHaveLength(1);
    expect(notes[0]!.tier).toBe('information');
    expect(notes[0]!.text).toContain('Main chute');
    expect(notes[0]!.text).toContain('Shock cord');
    expect(notes[0]!.text).toContain(noticeQuantity('length', 0.381, INITIAL_UNITS));
    expect(notes[0]!.text).toContain(noticeQuantity('length', 1.5, INITIAL_UNITS));
    expect(notes[0]!.text).toContain('will not follow later changes');
    expect(opened.notes.join(' ')).not.toContain('invalid');
  });

  it('non-regression: keeps numeric lengths and rejects auto in ordinary numeric fields', () => {
    const opened = importOrk(automaticRecoveryXml('0.42', '2.3'));
    const [chute, cord] = recoveryParts(opened.tree);
    expect(chute!.lineLength).toBeCloseTo(0.42, 12);
    expect(cord!.cordLength).toBeCloseTo(2.3, 12);
    expect(opened.noteTiers?.some(n => n.kind === 'I07.auto-recovery-length')).toBe(false);
    const invalid = importOrk(automaticRecoveryXml('0.42', '2.3').replace('<diameter>0.254', '<diameter>auto'));
    expect(invalid.notes.join(' ')).toContain('invalid <diameter>');
  });

  it('saves fixed numbers in format 1.10 and reopens without another automatic-length note', () => {
    const opened = importOrk(automaticRecoveryXml());
    expect(recoveryParts(opened.tree)[0]!.lineLength).toBeCloseTo(0.381, 12);
    expect(recoveryParts(opened.tree)[1]!.cordLength).toBeCloseTo(1.5, 12);
    expect(opened.noteTiers?.filter(n => n.kind === 'I07.auto-recovery-length')).toHaveLength(1);
    const saved = exportOrk({ name: opened.name, tree: opened.tree });
    expect(saved).toContain('version="1.10"');
    expect(saved).not.toMatch(/<(linelength|cordlength)>auto</);
    const reopened = importOrk(saved);
    expect(recoveryParts(reopened.tree).map(n => [n.lineLength, n.cordLength]))
      .toEqual(recoveryParts(opened.tree).map(n => [n.lineLength, n.cordLength]));
    expect(reopened.notes.join(' ')).not.toMatch(/automatic.*length|invalid/);
  });

  it('uses the selected active core stages and formats every affected part in one note', () => {
    const xml = automaticRecoveryXml().replace('<name>Automatic recovery</name>',
      '<name>Automatic recovery</name><motorconfiguration configid="a" default="true"><stage number="1" active="false"/></motorconfiguration>')
      .replace('</stage></subcomponents></rocket>', '</stage><stage><subcomponents><bodytube><length>1</length><radius>0.025</radius></bodytube></subcomponents></stage></subcomponents></rocket>')
      .replace('</shockcord>', '</shockcord><shockcord><name>Spare cord</name><cordlength>auto</cordlength></shockcord>');
    const units = { ...INITIAL_UNITS, length: 'in' };
    const opened = importOrk(xml, { units });
    expect(recoveryParts(opened.tree)[1]!.cordLength).toBeCloseTo(1.5, 12);
    expect(recoveryParts(opened.tree)[2]!.cordLength).toBeCloseTo(1.5, 12);
    const notes = (opened.noteTiers ?? []).filter(n => n.kind === 'I07.auto-recovery-length');
    expect(notes).toHaveLength(1);
    expect(notes[0]!.text).toContain('Spare cord');
    expect(notes[0]!.text).toContain(noticeQuantity('length', 1.5, units));
    expect(notes[0]!.text).toContain("three times the rocket's length (measured along the main body");
    expect(notes[0]!.text).not.toContain('core body');
  });

  it('r2 compares resolved automatic lines with the shipped catalogue, including a real disagreement', async () => {
    const presets = await loadPresets();
    const row = presets.find(p => p.kind === 'Parachute' && Number(p['lineLength']) > 0.01
      && Math.abs(Number(p['lineLength']) - 0.3) > 0.02)!;
    expect(row).toBeDefined();
    const length = Number(row['lineLength']);
    const link = `<preset type="PARACHUTE" manufacturer="${row.manufacturer}" partno="${row.partNo}" digest=""/>`;
    const open = (diameter: number) => importOrk(automaticRecoveryXml().replace('<name>Main chute</name>', `<name>Main chute</name>${link}`)
      .replace('<diameter>0.254</diameter>', `<diameter>${diameter}</diameter>`), { presets });
    const matching = open(length / 1.5);
    expect(recoveryParts(matching.tree)[0]!.lineLength).toBeCloseTo(length, 12);
    expect(recoveryParts(matching.tree)[0]!['presetPartNo']).toBe(row.partNo);
    expect(matching.notes.filter(n => n.includes('disagrees with')).join(' ')).not.toContain('line length');
    const different = open(length * 2 / 1.5);
    expect(different.notes.filter(n => n.includes('disagrees with')).join(' ')).toContain('line length');
    // A catalogue length near the old 0.3 m placeholder must not hide a conflict.
    // Shipped rows have no line length within the tolerance of 0.3 m. Model
    // a user catalogue row using the same runtime-picked identity.
    const nearDefault = { ...row, lineLength: 0.3 };
    const mismatched = importOrk(automaticRecoveryXml().replace('<name>Main chute</name>',
      `<name>Main chute</name><preset type="PARACHUTE" manufacturer="${nearDefault.manufacturer}" partno="${nearDefault.partNo}" digest=""/>`), { presets: [nearDefault] });
    expect(mismatched.notes.filter(n => n.includes('disagrees with')).join(' ')).toContain('line length');
  });
});

it('HF2 repairs an oversized native measured CG', () => {
  const loaded = importOrk('<openrocket version="1.10"><rocket><measuredcg>1e297</measuredcg>'
    + '<subcomponents><stage><subcomponents><bodytube><length>1</length><radius>0.03</radius></bodytube>'
    + '</subcomponents></stage></subcomponents></rocket></openrocket>');
  expect(loaded.measured?.cgM).toBe(1000);
  expect(loaded.notes.join(' ')).toMatch(/over the limit/);
});
it('HF2 limits inactive stage snapshots and describes the repaired legacy weighing', () => {
  const loaded = importOrk('<openrocket version="1.10"><rocket><measuredpadmass>1e100</measuredpadmass>'
    + '<motorconfiguration configid="a" default="true"/><motorconfiguration configid="b"/>'
    + '<subcomponents><stage><stagemassconfiguration configid="b"><overridemass>1e308</overridemass>'
    + '<overridesubcomponentsmass>true</overridesubcomponentsmass></stagemassconfiguration>'
    + '<subcomponents><bodytube><length>1</length><radius>0.03</radius></bodytube>'
    + '</subcomponents></stage></subcomponents></rocket></openrocket>');
  expect(Object.values(loaded.configs.find(c => c.id === 'b')!.stageMassOverrides!)[0]!.overrideMass).toBe(1e15);
  expect(loaded.notes.find(n => n.startsWith("This file's weighed pad mass"))).toContain(noticeQuantity('mass', 1e15, INITIAL_UNITS, { parenthesized: true }));
  expect(loaded.notes.filter(n => /over the limit/.test(n))).toHaveLength(2);
});
it('HF2 repairs oversized measured and pad masses on import', async () => {
  const { MAX_STATED_MASS_KG } = await import('../tree/schema.js');
  const loaded = importOrk('<openrocket version="1.10"><rocket><measuredmass>1e100</measuredmass>'
    + '<measuredpadmass configid="c">1e100</measuredpadmass><motorconfiguration configid="c" default="true"/>'
    + '<subcomponents><stage><subcomponents><bodytube><length>1</length><radius>0.03</radius></bodytube>'
    + '</subcomponents></stage></subcomponents></rocket></openrocket>');
  expect(loaded.measured?.massKg).toBe(MAX_STATED_MASS_KG);
  expect(loaded.configs[0]?.padMassKg).toBe(MAX_STATED_MASS_KG);
  expect(loaded.notes.filter(n => /over the limit/.test(n))).toHaveLength(2);
});

it('keeps the kernel default wall of an engine block through an ork save', () => {
  const tree: RocketTree = { components: [{ type: 'stage', children: [
    { type: 'bodytube', outerRadius: 0.03, length: 0.3, children: [
      { type: 'engineblock', id: 'block', length: 0.005 },
    ] },
  ] }] };
  const loaded = importOrk(exportOrk({ name: 'Block', tree }));
  const block = flatten(loaded.tree.components).find(n => n.type === 'engineblock')!;
  expect(block['thickness']).toBeCloseTo(0.00095, 12);
});

it('reads an omitted engine-block wall and its automatic packing cavity consistently', () => {
  const loaded = importOrk(`<openrocket version="1.10"><rocket><subcomponents><stage><subcomponents>
    <bodytube><length>0.3</length><radius>0.03</radius><subcomponents>
      <engineblock><name>Block</name><outerradius>0.01</outerradius><length>0.005</length><subcomponents>
        <masscomponent><name>Packing probe</name><packedradius>auto</packedradius></masscomponent>
      </subcomponents></engineblock>
    </subcomponents></bodytube>
  </subcomponents></stage></subcomponents></rocket></openrocket>`);
  const parts = flatten(loaded.tree.components);
  // Desktop OR's EngineBlock() clamps its 5 mm wall to the 0 outer radius it has before any parent (EngineBlock.java:15;
  // ThicknessRingComponent.setThickness, :89-91), so an omitted <thickness> reads as 0 and the cavity is the full bore.
  expect(parts.find(n => n.type === 'engineblock')!['thickness']).toBe(0);
  expect(parts.find(n => n.name === 'Packing probe')!['radius']).toBeCloseTo(0.01, 12);
});

it.each([5, undefined])('S7a-g1 retains working mass %s and an unnamed motorless configuration', overrideMass => {
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', overrideMass, overrideSubcomponentsMass: true,
    children: [{ type: 'bodytube', id: 'b', length: 1, outerRadius: 0.03, thickness: 0.001 }] }] };
  const xml = exportOrk({ name: 'Mass configurations', tree, activeConfigId: null,
    configs: [{ id: 'c1', name: null, isDefault: true, motors: {},
      stageMassOverrides: { s: { overrideMass: 2.5, overrideSubcomponentsMass: true } } }] });
  const imported = importOrk(xml);
  expect(imported.tree.components[0]!['overrideMass']).toBe(overrideMass);
  expect(imported.configs).toHaveLength(2);
  const stored = imported.configs.find(c => c.id === 'c1')!;
  expect(Object.values(stored.stageMassOverrides!)[0]!.overrideMass).toBeCloseTo(2.5, 9);
  expect(imported.chosenConfigId).not.toBe('c1');
  expect(importOrk(xml, { configId: 'c1' }).tree.components[0]!['overrideMass']).toBeCloseTo(2.5, 9);
});

/** Golden .ork files produced by the REAL OpenRocket 24.12 GeneralRocketSaver. */
function golden(name: string): ArrayBuffer {
  const buf = readFileSync(join(here, '__fixtures__', name));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

function flatten(nodes: ComponentNode[]): ComponentNode[] {
  const out: ComponentNode[] = [];
  const walk = (ns: ComponentNode[]) => {
    for (const n of ns) {
      out.push(n);
      walk(n.children ?? []);
    }
  };
  walk(nodes);
  return out;
}

/** Release C: imports are stage-wrapped — this unwraps the first stage. */
function firstStageChildren(result: { tree: { components: ComponentNode[] } }): ComponentNode[] {
  expect(result.tree.components.every((c) => c.type === 'stage')).toBe(true);
  return result.tree.components[0]!.children ?? [];
}

/**
 * The motor an import loaded on the design's first motor mount (document
 * order), read the way App reads every import: from `motors`, keyed by the
 * mount's node id. These assertions read a TEST-ONLY `motor` field (the first
 * motor found) until it went (audit 2026-09-22, Dead code row 575): production
 * never read it, so they pinned a copy that could drift from what App loads.
 */
function firstMountMotor(
  result: { tree: { components: ComponentNode[] }; motors: Record<string, OrkMotorRef> },
): OrkMotorRef | undefined {
  const mount = flatten(result.tree.components).find((n) => n['motorMount'] === true);
  return mount?.id ? result.motors[mount.id] : undefined;
}

describe('.ork tree import', () => {
  it('imports the reference golden file with structure preserved', () => {
    const result = importOrk(golden('reference.ork'));

    expect(result.name).toBe('Reference Rocket');
    const chain = firstStageChildren(result);
    expect(chain.map((c) => c.type)).toEqual(['nosecone', 'bodytube']);
    const body = chain[1]!;
    expect((body.children ?? []).map((c) => c.type)).toEqual([
      'trapezoidfinset', 'innertube', 'parachute',
    ]);
    const mount = body.children![1]!;
    expect(mount['motorMount']).toBe(true);
    expect(firstMountMotor(result)?.designation).toBe('C6');
    expect(firstMountMotor(result)?.mountId).toBe(mount.id);
    expect(result.motors[mount.id!]?.designation).toBe('C6');
    expect(result.ignored).toEqual([]);
  });

  it('imports the kitchen-sink golden file — all 17 component types', () => {
    const result = importOrk(golden('kitchensink.ork'));

    const types = flatten(result.tree.components).map((c) => c.type);
    for (const t of [
      'nosecone', 'masscomponent', 'bodytube', 'ellipticalfinset', 'freeformfinset', 'launchlug',
      'railbutton', 'innertube', 'engineblock', 'centeringring', 'tubecoupler',
      'bulkhead', 'parachute', 'streamer', 'shockcord', 'transition', 'tubefinset',
    ] as const) {
      expect(types).toContain(t);
    }
    // Nesting preserved: engine block inside the mount, bulkhead inside coupler.
    const all = flatten(result.tree.components);
    const mount = all.find((n) => n.type === 'innertube')!;
    expect((mount.children ?? []).map((c) => c.type)).toContain('engineblock');
    const coupler = all.find((n) => n.type === 'tubecoupler')!;
    expect((coupler.children ?? []).map((c) => c.type)).toContain('bulkhead');
    // Positions read from axialoffset.
    const lug = all.find((n) => n.type === 'launchlug')!;
    expect(lug.position?.method).toBe('middle');
    // Freeform fins: point array and cross-section preserved.
    const ff = all.find((n) => n.type === 'freeformfinset')!;
    const pts = ff['points'] as [number, number][];
    expect(pts.length).toBe(4);
    expect(pts[0]).toEqual([0, 0]);
    expect(pts[1]![1]).toBeCloseTo(0.032, 12);
    expect(ff['crossSection']).toBe('rounded');
    // Elliptical fins carry their airfoil cross-section.
    const ef = all.find((n) => n.type === 'ellipticalfinset')!;
    expect(ef['crossSection']).toBe('airfoil');
    expect(result.ignored).toEqual([]);
  });
});

describe('.ork tree round trip', () => {
  it('preserves a RASAero proxy’s unset clock angle, stated zero and tiny nonzero angle', () => {
    const xml = automaticRecoveryXml().replace('<parachute>', '<protuberance><rasaerohardware>railguide</rasaerohardware>'
      + '<axialoffset method="middle">0</axialoffset><angleoffset method="relative">0</angleoffset></protuberance><parachute>');
    const opened = importOrk(xml);
    const proxy = recoveryParts(opened.tree)[0]!;
    const roundTrip = () => recoveryParts(importOrk(exportOrk({ name: opened.name, tree: opened.tree })).tree)[0]!;
    expect(proxy['rasaeroHardware']).toBe('railguide');
    expect(proxy['angleOffset']).toBeUndefined();
    expect(roundTrip()['angleOffset']).toBeUndefined();
    for (const angle of [0, Math.PI / 2]) {
      proxy['angleOffset'] = angle;
      const reopened = roundTrip();
      expect(reopened['angleOffset']).toBe(angle);
      expect(reopened.position).toEqual({ method: 'middle', offset: 0 });
    }
    proxy['angleOffset'] = 1e-7;
    expect(roundTrip()['angleOffset']).toBe(1e-7);
    proxy.position = { method: 'top', offset: 0.1 };
    delete proxy['angleOffset'];
    expect(roundTrip()).toMatchObject({ rasaeroHardware: 'railguide', position: proxy.position });
    expect(roundTrip()['angleOffset']).toBeUndefined();
  });

  it('kitchen sink: export -> import preserves structure, params and positions', () => {
    const original = importOrk(golden('kitchensink.ork'));
    const xml = exportOrk({
      name: original.name,
      tree: original.tree,
      motors: original.motors,
    });
    // The exported root element must stamp OUR product name as creator, not
    // OpenRocket's own or a stale/renamed product — this is the one line a
    // future rename could silently drop.
    expect(xml).toContain('<openrocket version="1.10" creator="MMRocket Sim">');
    const roundTripped = importOrk(xml);

    const stripIds = (nodes: ComponentNode[]): unknown[] =>
      nodes.map(({ id, children, ...rest }) => ({
        ...rest,
        children: children ? stripIds(children) : undefined,
      }));

    expect(roundTripped.name).toBe(original.name);
    expect(stripIds(roundTripped.tree.components)).toEqual(stripIds(original.tree.components));
    // Kitchen sink has no motor configured — must stay absent, not invented.
    expect(original.motors).toEqual({});
    expect(roundTripped.motors).toEqual({});
  });

  it('reference: motor survives the round trip on its mount', () => {
    const original = importOrk(golden('reference.ork'));
    const xml = exportOrk({
      name: original.name,
      tree: original.tree,
      motors: original.motors,
    });
    const roundTripped = importOrk(xml);
    expect(firstMountMotor(roundTripped)?.designation).toBe('C6');
    expect(firstMountMotor(roundTripped)?.delay).toBe(5);
    expect(firstMountMotor(roundTripped)?.mountId).toBeDefined();
  });
});

describe('.ork permissive handling', () => {
  const BODY_MOUNT = `<openrocket version="1.10" creator="OpenRocket 24.12"><rocket>
    <name>MinDia</name><subcomponents><stage><name>S</name><subcomponents>
      <nosecone><name>N</name><length>0.1</length><thickness>0.001</thickness>
        <shape>haack</shape><aftradius>0.0125</aftradius></nosecone>
      <bodytube><name>B</name><length>0.45</length><thickness>0.0005</thickness><radius>0.0125</radius>
        <subcomponents>
          <freeformfinset><name>F</name></freeformfinset>
          <podset><name>P</name></podset>
        </subcomponents>
        <motormount><ignitionevent>automatic</ignitionevent>
          <motor configid="x"><type>single</type><manufacturer>Estes</manufacturer>
          <designation>D12</designation><diameter>0.024</diameter><length>0.07</length><delay>5.0</delay></motor>
        </motormount>
      </bodytube>
    </subcomponents></stage></subcomponents></rocket></openrocket>`;

  /**
   * An unknown `<clusterconfiguration>` used to be copied onto the node as
   * written. The drawing helpers then read it out of a plain object and got
   * `Object.prototype` members back (`constructor` -> 0.5 motors, NaN
   * offsets), and the kernel refused to build the design at all
   * (ComponentFactory.java:277) — an error with nothing on screen to explain
   * it. Both halves are fixed: the table is null-prototype, and the value is
   * stopped here, at the file boundary, with a note (2026-09-21).
   */
  const CLUSTERED = (pattern: string) => BODY_MOUNT.replace(
    '<podset><name>P</name></podset>',
    `<podset><name>P</name></podset>
          <innertube><name>Mount</name><length>0.07</length><outerradius>0.0095</outerradius>
            <thickness>0.0005</thickness><clusterconfiguration>${pattern}</clusterconfiguration></innertube>`,
  );

  it.each([
    { tag: 'clusterrotation', field: 'clusterRotation', degrees: 45 },
    { tag: 'radialdirection', field: 'radialDirection', degrees: 30 },
  ])('W2-c guards .ork $tag and preserves a valid nonzero angle', ({ tag, field, degrees }) => {
    const read = (angle: number) => importOrk(CLUSTERED('double').replace('</innertube>',
      `<radialposition>0.02</radialposition><${tag}>${angle}</${tag}></innertube>`));
    const opened = read(1e308);
    const mount = flatten(opened.tree.components).find(n => n.type === 'innertube')!;
    expect(mount[field] ?? 0).toBe(0);
    expect(opened.notes.join(' ')).toContain(tag);
    const valid = read(degrees);
    const placed = flatten(valid.tree.components).find(n => n.type === 'innertube')!;
    expect(placed[field]).toBeCloseTo(degrees * Math.PI / 180, 10);
  });

  it.each([1e160, 1e308])('keeps kernel rotational inertia finite after repairing cluster scale %s', async scale => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    const { engineTree } = await import('../tree/treeModel.js');
    const result = importOrk(CLUSTERED('double').replace('<outerradius>0.0095</outerradius>',
      '<outerradius>1</outerradius>').replace('</clusterconfiguration>',
      `</clusterconfiguration><clusterscale>${scale}</clusterscale>`));
    resetEngine();
    const info = OrkRocket.buildTree(engineTree(result.tree)).staticInfo();
    expect(Number.isFinite(info.rotationalInertia)).toBe(true);
    expect(result.notes.join(' ')).toMatch(/cluster spacing.*set to/i);
  });

  it('keeps accumulated nested cluster positions and extents finite', async () => {
    const { aftLayout } = await import('../tree/aftLayout.js');
    const { countExpandedInstances, MAX_EXPANDED_INSTANCES } = await import('../tree/sanitize.js');
    let nested = '';
    for (let i = 0; i < 9; i++) nested = `<innertube><name>Nested ${i}</name><length>0.07</length><outerradius>1000</outerradius><clusterconfiguration>double</clusterconfiguration><clusterscale>${Number.MAX_VALUE / 8000}</clusterscale><subcomponents>${nested}</subcomponents></innertube>`;
    const result = importOrk(BODY_MOUNT.replace('<podset><name>P</name></podset>', nested));
    expect(countExpandedInstances(result.tree.components)).toBeLessThan(MAX_EXPANDED_INSTANCES);
    const layout = aftLayout(result.tree, 0);
    expect(layout.inner.every(p => Number.isFinite(p.y) && Number.isFinite(p.z))).toBe(true);
    expect(Number.isFinite(layout.extent)).toBe(true);
    expect(result.notes.join(' ')).toMatch(/cluster spacing.*set to/i);
  });

  it('repairs finite cluster operands that would overflow drawing geometry', async () => {
    const { clusterOffsets } = await import('../tree/cluster.js');
    const { limitPatch } = await import('../tree/sanitize.js');
    const result = importOrk(CLUSTERED('9-grid').replace('<outerradius>0.0095</outerradius>',
      '<outerradius>1</outerradius>').replace('</clusterconfiguration>',
      '</clusterconfiguration><clusterscale>1e308</clusterscale>'));
    const tube = flatten(result.tree.components).find(c => c.type === 'innertube')!;
    const scale = Number(tube['clusterScale']);
    expect(scale).toBeLessThan(1e308);
    expect(result.notes.join(' ')).toMatch(/cluster spacing.*set to/i);
    expect(clusterOffsets('9-grid', 1, scale).every(p => Number.isFinite(p.y) && Number.isFinite(p.z))).toBe(true);
    expect(limitPatch(tube, { clusterScale: 1e308 })['clusterScale']).toBe(scale);
  });

  it('clamps negative cluster spacing on import', () => {
    const result = importOrk(CLUSTERED('double').replace('</clusterconfiguration>',
      '</clusterconfiguration><clusterscale>-1</clusterscale>'));
    const tube = flatten(result.tree.components).find((c) => c.type === 'innertube')!;
    expect(tube['clusterScale']).toBe(0);
    expect(result.notes.join(' ')).not.toMatch(/-1000 mm|set to 0 mm/);
  });

  it('keeps a cluster pattern it knows', () => {
    const result = importOrk(CLUSTERED('4-ring'));
    const tube = flatten(result.tree.components).find((c) => c.type === 'innertube')!;
    expect(tube['cluster']).toBe('4-ring');
    expect(result.notes.join(' ')).not.toMatch(/not one this app knows/);
  });

  it.each(['constructor', 'toString', '__proto__', 'bogus'])(
    'drops the unknown cluster pattern %j and says so', (pattern) => {
      const result = importOrk(CLUSTERED(pattern));
      const tube = flatten(result.tree.components).find((c) => c.type === 'innertube')!;
      expect(tube['cluster']).toBeUndefined();
      expect(result.notes.join(' ')).toMatch(/is not one this app knows/);
    });

  /**
   * An `<ignitionevent>` that is none of the five (audit 2026-09-22). It used
   * to be carried verbatim; the build then put the motor on the handle, the
   * ignition write threw, and the mount was reported as REFUSED — so recovery
   * weight and the pad-mass arithmetic left it out — while the handle flew it
   * on AUTOMATIC. Desktop OpenRocket's reader warns "Unknown ignition event
   * type" and ignores the value, which leaves the mount on AUTOMATIC; so does
   * this one now, and it says so.
   */
  const IGNITED = (event: string) => BODY_MOUNT.replace(
    '<ignitionevent>automatic</ignitionevent>', `<ignitionevent>${event}</ignitionevent>`);

  it('reads an unknown ignition event as automatic, and names it in a note', () => {
    const result = importOrk(IGNITED('bogus'));
    expect(firstMountMotor(result)?.ignitionEvent).toBe('automatic');
    expect(result.notes.join(' ')).toMatch(/D12.*“bogus”/);
  });

  it('keeps a known ignition event in the spelling the kernel parses it by, with no note', () => {
    // OrkEngine.java lower-cases the name and drops underscores, so these have
    // always FLOWN as the ejection charge and launch; they now also show as
    // such in the Ignition select.
    for (const [raw, want] of [['EJECTION_CHARGE', 'ejectioncharge'], ['Launch', 'launch']] as const) {
      const result = importOrk(IGNITED(raw));
      expect(firstMountMotor(result)?.ignitionEvent, raw).toBe(want);
      expect(result.notes.join(' '), raw).not.toMatch(/ignition event/);
    }
  });

  it('imports a body-tube motor mount as a REAL mount (minimum-diameter)', () => {
    const result = importOrk(BODY_MOUNT);
    const body = flatten(result.tree.components).find((c) => c.type === 'bodytube')!;
    // The body tube IS the mount (kernel BodyTube implements MotorMount) —
    // the motor attaches to it instead of surfacing as an orphan note.
    expect(body['motorMount']).toBe(true);
    expect(firstMountMotor(result)?.designation).toBe('D12');
    expect(firstMountMotor(result)?.mountId).toBe(body.id);
    expect(result.notes.join(' ')).not.toMatch(/Motor mounts directly/);
    // Both are now supported component types — they import rather than being ignored.
    expect(result.ignored).not.toContain('podset');
    expect(result.ignored).not.toContain('freeformfinset');
    expect(flatten(result.tree.components).some((c) => c.type === 'podset')).toBe(true);
  });

  it('round-trips a body-tube mount (flag survives even without a motor)', () => {
    const tree = {
      name: 'MinDia',
      components: [{
        type: 'stage' as const, name: 'S',
        children: [
          { type: 'nosecone' as const, length: 0.1, aftRadius: 0.0125, thickness: 0.001 },
          {
            type: 'bodytube' as const, id: 'body', length: 0.45, outerRadius: 0.0125,
            thickness: 0.0005, motorMount: true, motorOverhang: 0.006,
          },
        ],
      }],
    };
    const xml = exportOrk({ name: 'MinDia', tree });
    expect(xml).toContain('<motormount>');
    expect(xml).toContain('<overhang>0.006</overhang>');
    const back = importOrk(xml);
    const body = flatten(back.tree.components).find((c) => c.type === 'bodytube')!;
    expect(body['motorMount']).toBe(true);
    expect(body['motorOverhang']).toBeCloseTo(0.006, 9);
  });

  it('accepts bare XML delivered as an ArrayBuffer', () => {
    const bytes = new TextEncoder().encode(BODY_MOUNT);
    const buf = bytes.buffer.slice(0, bytes.byteLength) as ArrayBuffer;
    expect(importOrk(buf).name).toBe('MinDia');
  });

  it('reads legacy <position type> files (OpenRocket ≤ 15.03)', () => {
    const LEGACY = `<openrocket version="1.4" creator="OpenRocket 15.03"><rocket>
      <name>Old</name><subcomponents><stage><name>S</name><subcomponents>
        <bodytube><name>B</name><length>0.4</length><thickness>0.0005</thickness><radius>0.0125</radius>
          <subcomponents>
            <launchlug><name>L</name><position type="middle">0.03</position>
              <radius>0.0022</radius><length>0.05</length><thickness>0.0003</thickness></launchlug>
          </subcomponents>
        </bodytube>
      </subcomponents></stage></subcomponents></rocket></openrocket>`;
    const result = importOrk(LEGACY);
    const lug = flatten(result.tree.components).find((c) => c.type === 'launchlug')!;
    expect(lug.position?.method).toBe('middle');
    expect(lug.position?.offset).toBeCloseTo(0.03, 12);
  });
});

describe('.ork export fidelity (v0.013 fixes)', () => {
  it('round-trips parachute line material instead of pinning elastic cord', () => {
    const tree = {
      name: 'LM',
      components: [{
        type: 'stage' as const, id: 's', name: 'Sustainer',
        children: [{
          type: 'bodytube' as const, id: 'b', length: 0.4, outerRadius: 0.0125, thickness: 0.0005,
          children: [{
            type: 'parachute' as const, id: 'p', diameter: 0.45,
            lineDensity: 0.005, lineMaterialName: 'Braided Kevlar',
          }],
        }],
      }],
    };
    const back = importOrk(exportOrk({ name: 'LM', tree }));
    const chute = flatten(back.tree.components).find((c) => c.type === 'parachute')!;
    expect(chute['lineDensity']).toBeCloseTo(0.005, 12);
    expect(chute['lineMaterialName']).toBe('Braided Kevlar');
  });

  it('round-trips elliptical fin cant and transition shoulder thickness', () => {
    const tree = {
      name: 'EC',
      components: [{
        type: 'stage' as const, id: 's', name: 'Sustainer',
        children: [
          {
            type: 'bodytube' as const, id: 'b', length: 0.4, outerRadius: 0.0125, thickness: 0.0005,
            children: [{
              type: 'ellipticalfinset' as const, id: 'f', finCount: 3,
              rootChord: 0.06, height: 0.04, thickness: 0.003, cant: 0.05,
            }],
          },
          {
            type: 'transition' as const, id: 't', length: 0.08,
            foreRadius: 0.0125, aftRadius: 0.009, thickness: 0.002, shape: 'conical',
            aftShoulderRadius: 0.0085, aftShoulderLength: 0.02, aftShoulderThickness: 0.0015,
          },
        ],
      }],
    };
    const back = importOrk(exportOrk({ name: 'EC', tree }));
    const all = flatten(back.tree.components);
    const fins = all.find((c) => c.type === 'ellipticalfinset')!;
    expect(fins['cant']).toBeCloseTo(0.05, 9);
    const trans = all.find((c) => c.type === 'transition')!;
    expect(trans['aftShoulderThickness']).toBeCloseTo(0.0015, 12);
  });

  it('escapes file-sourced free text on re-export (finish/shape)', () => {
    const tree = {
      name: 'ESC',
      components: [{
        type: 'stage' as const, id: 's', name: 'Sustainer',
        children: [{
          type: 'nosecone' as const, id: 'n', length: 0.1, aftRadius: 0.0125,
          thickness: 0.001, shape: 'a<b&c', finish: 'x<y',
        }],
      }],
    };
    const xml = exportOrk({ name: 'ESC', tree });
    expect(xml).toContain('<shape>a&lt;b&amp;c</shape>');
    expect(xml).toContain('<finish>x&lt;y</finish>');
    // Still parseable XML.
    expect(() => importOrk(xml)).not.toThrow();
  });
});

describe('.ork pods / parallel stages round-trip (Phase 5)', () => {
  const podTree = {
    name: 'Pods',
    components: [{
      type: 'stage' as const, id: 's', name: 'Sustainer',
      children: [{
        type: 'bodytube' as const, id: 'b', length: 0.4, outerRadius: 0.024, thickness: 0.0005,
        children: [
          {
            type: 'podset' as const, id: 'pod', instanceCount: 3, radiusOffset: 0.01,
            radiusMethod: 'relative', angleOffset: Math.PI / 6,
            position: { method: 'bottom' as const, offset: 0 },
            children: [{ type: 'bodytube' as const, id: 'pb', length: 0.15, outerRadius: 0.01, thickness: 0.0003 }],
          },
          {
            type: 'parallelstage' as const, id: 'boost', instanceCount: 2, radiusOffset: 0,
            radiusMethod: 'free', angleOffset: 0, angleMethod: 'fixed',
            separationEvent: 'burnout', separationDelay: 1.5,
            position: { method: 'bottom' as const, offset: 0 },
            children: [{ type: 'bodytube' as const, id: 'bb', length: 0.2, outerRadius: 0.012, thickness: 0.0003 }],
          },
        ],
      }],
    }],
  };

  it('writes the assembly elements with correct names, units and no color/linestyle', () => {
    const xml = exportOrk({ name: 'Pods', tree: podTree });
    expect(xml).toContain('<podset>');
    expect(xml).toContain('<parallelstage>');
    expect(xml).toContain('<instancecount>3</instancecount>');
    expect(xml).toContain('<radiusoffset method="relative">0.01</radiusoffset>');
    expect(xml).toContain('<radiusoffset method="free">0</radiusoffset>');
    // angleOffset radians → degrees on disk (π/6 = 30°).
    expect(xml).toMatch(/<angleoffset method="relative">29\.999\d*<\/angleoffset>|<angleoffset method="relative">30<\/angleoffset>/);
    expect(xml).toContain('<angleoffset method="fixed">0</angleoffset>');
    // parallelstage carries separation; assemblies never carry these.
    expect(xml).toContain('<separationevent>burnout</separationevent>');
    // (color/linestyle/radialdirection are only suppressed inside the assembly
    // elements — the presence check is that import round-trips cleanly below.)
  });

  it('round-trips a pod and a booster (import → export → import, values preserved)', () => {
    const back = importOrk(exportOrk({ name: 'Pods', tree: podTree }));
    const all = flatten(back.tree.components);
    const pod = all.find((c) => c.type === 'podset')!;
    expect(pod['instanceCount']).toBe(3);
    expect(pod['radiusOffset']).toBeCloseTo(0.01, 9);
    expect(pod['radiusMethod']).toBe('relative');
    expect(pod['angleOffset']).toBeCloseTo(Math.PI / 6, 6);
    // Nested chain survives.
    expect((pod.children ?? []).some((c) => c.type === 'bodytube')).toBe(true);

    const boost = all.find((c) => c.type === 'parallelstage')!;
    expect(boost['instanceCount']).toBe(2);
    expect(boost['radiusMethod']).toBe('free');
    expect(boost['angleMethod']).toBe('fixed');
    expect(boost['separationEvent']).toBe('burnout');
    expect(boost['separationDelay']).toBeCloseTo(1.5, 9);
  });

  it('imports the legacy <boosterset> alias as a parallelstage', () => {
    const xml = `<openrocket version="1.8" creator="OpenRocket 24.12"><rocket><name>Legacy</name>
      <subcomponents><stage><name>S</name><subcomponents>
        <bodytube><name>B</name><length>0.4</length><thickness>0.0005</thickness><radius>0.024</radius>
          <subcomponents>
            <boosterset><name>Booster</name><instancecount>2</instancecount>
              <radiusoffset method="relative">0.0</radiusoffset>
              <angleoffset method="relative">0.0</angleoffset>
              <subcomponents><bodytube><name>BB</name><length>0.2</length><thickness>0.0003</thickness><radius>0.012</radius></bodytube></subcomponents>
            </boosterset>
          </subcomponents>
        </bodytube>
      </subcomponents></stage></subcomponents></rocket></openrocket>`;
    const back = importOrk(xml);
    expect(flatten(back.tree.components).some((c) => c.type === 'parallelstage')).toBe(true);
  });
});

describe('.ork nozzle exit diameter round-trip (RASAero power-on drag, #2)', () => {
  it('Dec21:BX-7 restores owned positive, off and automatic values on each configuration', () => {
    const tree = { components: [{ type: 'stage' as const, id: 's', nozzleExitDiameter: 0.02,
      children: [{ type: 'bodytube' as const, length: 0.4, outerRadius: 0.03 }] }] };
    const configs = [0.03, 0, null].map((exit, i) => ({ id: String(i), name: String(i), isDefault: i === 0,
      motors: {}, nozzles: { s: exit } }));
    const notes: string[] = [];
    const xml = exportOrk({ name: 'Exits', tree, configs, activeConfigId: '0', notes });
    expect(notes.join(' ')).not.toContain('Nozzle exit diameters differ');
    expect(xml).toContain('<nozzleexitdiameter>0.02</nozzleexitdiameter>');
    for (const [id, exit] of [['0', 0.02], ['1', 0], ['2', null]] as const) {
      const back = importOrk(xml, { configId: id });
      const stage = back.tree.components[0]!;
      expect(back.configs.find(c => c.id === id)?.nozzles?.[stage.id!]).toBe(exit);
      expect(stage['nozzleExitDiameter']).toBe(exit ?? undefined);
    }
  });

  it('ORK111-EXIT restores each motor exit in its configuration after .ork save and sharing', async () => {
    const ref = (id: string, exit: string) => `<motor configid="${id}"><designation>Test</designation>
      <manufacturer>Test</manufacturer><diameter>0.024</diameter><length>0.07</length><delay>none</delay>${exit}</motor>`;
    const known = '<nozzleexitdiameter>0.01</nozzleexitdiameter>';
    const zero = '<nozzleexitdiameter>0</nozzleexitdiameter>';
    const xml = `<openrocket version="1.11" creator="OpenRocket 26.11"><rocket>
      <motorconfiguration configid="a" default="true"><stage number="0" active="false"/></motorconfiguration><motorconfiguration configid="b"/>
      <subcomponents><stage><subcomponents><bodytube><length>0.4</length><radius>0.04</radius>
      <subcomponents>
        <innertube><clusterconfiguration>double</clusterconfiguration><motormount>
          ${ref('a', known)}${ref('b', known)}
        </motormount></innertube>
        <innertube><motormount>${ref('a', known)}${ref('b', zero)}</motormount></innertube>
      </subcomponents></bodytube></subcomponents></stage></subcomponents></rocket></openrocket>`;
    const opened = importOrk(xml);
    const exits = (design: ReturnType<typeof importOrk>) => design.configs.map(c =>
      Object.values(c.motors).map(m => m.statedNozzleExitM));
    expect(exits(opened)).toEqual([[0.01, 0.01], [0.01, undefined]]);
    expect(opened.configs[0]?.stageActiveness?.[opened.tree.components[0]!.id!]).toBe(false);
    expect(opened.configs[0]?.nozzles).toBeUndefined();
    expect(opened.tree.components[0]!['nozzleExitDiameter']).toBeUndefined();
    expect(noteFlags(opened.notes).filter(n => n.kind === 'I11.motor-nozzle-exits'))
      .toEqual([expect.objectContaining({ tier: 'information', text: expect.stringMatching(/3 of 4.*No readable exit for Test.*no automatic exit for that stage until you enter one/) })]);

    const saved = exportOrk({ name: opened.name, tree: opened.tree, configs: opened.configs,
      activeConfigId: opened.chosenConfigId, motors: opened.motors });
    expect(saved).toContain('<mmrmotornozzles>');
    for (const invalid of ['-1', '1000.01', '1e200']) {
      const recovered = importOrk(saved.replace(/(<exit [^>]+>)0\.01/, `$1${invalid}`));
      expect(exits(recovered)[0]?.[0]).toBeUndefined();
      expect(recovered.notes.join(' ')).toContain('the exit is left out and the published one is used');
    }
    expect(saved).not.toContain('<nozzleexitdiameter>');
    const shared = await decodeShareFragment(await encodeShareFragment(saved));
    for (const text of [saved, shared]) {
      const back = importOrk(text, { configId: 'b' });
      expect(exits(back)).toEqual(exits(opened));
      expect(back.tree.components[0]!['nozzleExitDiameter']).toBeUndefined();
    }
    expect(exits(importOrk(xml.replace('version="1.11"', 'version="1.10"'))))
      .toEqual([[undefined, undefined], [undefined, undefined]]);
  });

  it.each([[0, 8], [1, 3], [1, 8]])('ORK111-EXIT names the motors without an exit only beside one that has it (%i stated, %i not)', (stated, without) => {
    const mount = (designation: string, exit = '') => `<innertube><motormount><motor configid="a"><designation>${designation}</designation>
      <manufacturer>Test</manufacturer><diameter>0.018</diameter><length>0.07</length><delay>none</delay>${exit}</motor></motormount></innertube>`;
    const line = importOrk(`<openrocket version="1.11" creator="OpenRocket 26.11"><rocket><motorconfiguration configid="a" default="true"/>
      <subcomponents><stage><subcomponents><bodytube><length>0.4</length><radius>0.1</radius><subcomponents>
      ${Array.from({ length: stated }, (_, i) => mount(`S${i}`, '<nozzleexitdiameter>0.01</nozzleexitdiameter>')).join('')}
      ${Array.from({ length: without }, (_, i) => mount(`N${i + 1}`)).join('')}
      </subcomponents></bodytube></subcomponents></stage></subcomponents></rocket></openrocket>`).notes.find(n => n.includes('can read a nozzle exit for'));
    if (!stated) expect(line).toBeUndefined();
    else expect(line).toContain(without === 3 ? 'No readable exit for N1, N2, N3.' : 'No readable exit for N1, N2, N3, N4, N5 and 3 other motors.');
  });

  it('ignores an exit wider than its motor case and keeps the stage equivalent', () => {
    const xml = `<openrocket version="1.11"><rocket><subcomponents><stage><nozzleexitdiameter>0.04</nozzleexitdiameter><subcomponents>
      <bodytube><length>0.4</length><radius>0.03</radius><motormount><motor><designation>Wide E20</designation>
      <diameter>0.024</diameter><length>0.07</length><delay>none</delay><nozzleexitdiameter>0.0315</nozzleexitdiameter>
      </motor></motormount></bodytube></subcomponents></stage></subcomponents></rocket></openrocket>`;
    const opened = importOrk(xml);
    expect(Object.values(opened.motors)[0]?.statedNozzleExitM).toBeUndefined();
    expect(opened.notes.join(' ')).toMatch(/Wide E20.*31\.5 mm.*24 mm.*ignored/);
    expect(opened.tree.components[0]!['nozzleExitDiameter']).toBe(0.04);
    const rounded = importOrk(xml.replace('0.0315', '0.0240004'));
    expect(Object.values(rounded.motors)[0]?.statedNozzleExitM).toBe(0.0240004);
    const saved = exportOrk({ name: rounded.name, tree: rounded.tree, motors: rounded.motors });
    expect(saved).toContain('<mmrmotornozzles>');
    const reopened = importOrk(saved.replace('0.0240004', '0.0315'));
    expect(Object.values(reopened.motors)[0]?.statedNozzleExitM).toBeUndefined();
    expect(reopened.notes.join(' ')).toMatch(/Wide E20.*31\.5 mm.*24 mm.*ignored/);
  });

  it.each(['', '<nozzleexitdiameter>bad</nozzleexitdiameter>'])('CR-2 and CR-11 summarize unusable exits (%s)', other => {
    const mount = (name: string, value: string) => `<innertube><motormount><motor><designation>${name}</designation>
      <diameter>0.018</diameter><delay>none</delay>${value}</motor></motormount></innertube>`;
    const { notes } = importOrk(`<openrocket version="1.11"><rocket><subcomponents><stage><subcomponents><bodytube><subcomponents>
      ${mount('Wide', '<nozzleexitdiameter>0.03</nozzleexitdiameter>')}${mount('Other', other)}
      </subcomponents></bodytube></subcomponents></stage></subcomponents></rocket></openrocket>`);
    expect(notes.join(' ')).toMatch(/can read a nozzle exit for 1 of 2.*No readable exit for Other/);
  });

  it.each([
    ['unique mount', '0.01<x>2</x>', false, /invalid <mmrmotornozzles>/i],
    ['duplicate mounts', '0.012', true, /shared mount ID/i],
  ] as const)('S1a-b5 and S1a-4 ignore an unusable rocket-level exit (%s)', (_name, value, duplicate, warning) => {
    const mount = (name: string) => `<innertube><id>shared</id><motormount><motor configid="a"><designation>${name}</designation>
      <diameter>0.018</diameter><delay>none</delay></motor></motormount></innertube>`;
    const opened = importOrk(`<openrocket version="1.11"><rocket><motorconfiguration configid="a" default="true"/>
      <mmrmotornozzles><exit mountid="shared" configid="a">${value}</exit></mmrmotornozzles>
      <subcomponents><stage><subcomponents><bodytube><subcomponents>${mount('A')}${duplicate ? mount('B') : ''}
      </subcomponents></bodytube></subcomponents></stage></subcomponents></rocket></openrocket>`);
    expect(Object.values(opened.motors).map(m => m.statedNozzleExitM)).toEqual(duplicate ? [undefined, undefined] : [undefined]);
    expect(opened.notes.filter(note => warning.test(note))).toHaveLength(1);
  });

  it('S1a-g5 keeps the stage exit when the configuration setting contains nested markup', () => {
    const opened = importOrk(`<openrocket version="1.11"><rocket><motorconfiguration configid="a" default="true"/>
      <subcomponents><stage><nozzleexitdiameter>0.03</nozzleexitdiameter>
      <nozzleconfiguration configid="a">0.02<x>5</x></nozzleconfiguration>
      <subcomponents><bodytube/></subcomponents>
      </stage></subcomponents></rocket></openrocket>`);
    expect(opened.tree.components[0]!['nozzleExitDiameter']).toBe(0.03);
    expect(opened.notes.join(' ')).toContain('keeping the stage nozzle setting');
  });

  it('names a too wide exit only once', () => {
    const motor = (id: string, name: string, exit: string) => `<motor configid="${id}"><designation>${name}</designation><manufacturer>Test</manufacturer>
      <diameter>0.024</diameter><length>0.07</length><delay>none</delay><nozzleexitdiameter>${exit}</nozzleexitdiameter></motor>`;
    const { notes } = importOrk(`<openrocket version="1.11"><rocket>${['a', 'b', 'c'].map(id => `<motorconfiguration configid="${id}"/>`).join('')}
      <subcomponents><stage><subcomponents><bodytube><length>0.4</length><radius>0.03</radius><motormount>
      ${motor('a', 'Wide', '0.0315')}${motor('b', 'Wide', '0.0315')}${motor('c', 'Good', '0.01')}</motormount></bodytube></subcomponents></stage></subcomponents></rocket></openrocket>`);
    expect(notes.filter(n => n.includes('Motor “Wide”: the file states a 31.5 mm nozzle exit'))).toHaveLength(1);
    expect(notes.filter(n => n.includes('states a nozzle exit for 3 of 3'))).toHaveLength(1);
    expect(notes.join(' ')).not.toContain('No readable exit for Wide');
  });

  it.each(['0.01', '0', '-0.01', 'unreadable', '1000.01', '1e200'])('ORK111-EXIT reads a working motor without configurations with exit %s', raw => {
    const file = `<openrocket version="1.11"><rocket><subcomponents><stage><subcomponents>
      <bodytube><length>0.4</length><radius>0.03</radius><motormount><motor><designation>Working</designation>
      <delay>none</delay><nozzleexitdiameter>${raw}</nozzleexitdiameter></motor></motormount></bodytube>
      </subcomponents></stage></subcomponents></rocket></openrocket>`;
    const back = importOrk(file);
    expect(Object.values(back.motors)[0]?.statedNozzleExitM).toBe(raw === '0.01' ? 0.01 : undefined);
    expect(back.notes.some(n => n.includes('the exit is left out and the published one is used')))
      .toBe(raw !== '0.01' && raw !== '0');
    expect(back.notes.join(' ')).not.toContain('default (0 mm)');
    expect(back.tree.components[0]!['nozzleExitDiameter']).toBeUndefined();
  });

  it.each([['stage', 'a'], ['stage', 'b'], ['parallelstage', 'a'], ['parallelstage', 'b']] as const)(
    'Dec21:BX-7 clears inherited %s exits for an empty configuration after saving on %s', (type, active) => {
      const booster = { type, id: 'booster', ...(active === 'a' ? { nozzleExitDiameter: 0.03175 } : {}),
        children: [{ type: 'bodytube' as const, id: 'mount', length: 0.4, outerRadius: 0.03, motorMount: true }] };
      const core = { type: 'stage' as const, id: 'core', children: [{ type: 'bodytube' as const, length: 0.4, outerRadius: 0.04,
        ...(type === 'parallelstage' ? { children: [booster] } : {}) }] };
      const tree = { components: type === 'stage' ? [core, booster] : [core] };
      const motors = { mount: { designation: 'Test', diameter: 0.024, length: 0.07, delay: Infinity } };
      const configs = [{ id: 'a', name: 'Loaded', isDefault: true, motors, nozzles: { booster: 0.03175 } },
        { id: 'b', name: 'Empty', isDefault: false, motors: {} }];
      const xml = exportOrk({ name: 'Booster exits', tree, activeConfigId: active, configs, motors: active === 'a' ? motors : {} });
      for (const [id, expected] of [['a', 0.03175], ['b', null]] as const) {
        const back = importOrk(xml, { configId: id });
        const stage = nozzleStages(back.tree)[1]!;
        expect(back.configs.find(c => c.id === id)?.nozzles?.[stage.id!]).toBe(expected);
        expect(stage['nozzleExitDiameter']).toBe(expected ?? undefined);
        if (id === 'b') {
          const mountId = motorMounts(back.tree)[0]!.id!;
          const installed = stageMotors(back.tree, [[mountId, { ...testMotor(false, 5), ignition: { event: 'launch', delay: 0 } }]]);
          const flown = withFlownNozzles(back.tree, installed, () => 0.009).tree;
          expect(nozzleStages(flown)[1]!['nozzleExitDiameter']).toBeCloseTo(0.009, 12);
        }
      }
    });

  it('Dec21:S1a-g5 uses the default names when escaping strips the name', () => {
    const name = '\u0002\r\u0002';
    const xml = exportOrk({ name, tree: { components: [{ type: 'stage', name, children: [{ type: 'bodytube', name }] }] } });
    const back = importOrk(xml);
    expect(back.name).toBe('Rocket');
    expect(back.tree.components[0]).toMatchObject({ name: 'Sustainer', children: [{ name: 'Body tube' }] });
    expect(back.notes.join(' ')).not.toContain('invalid <name>');
  });

  it.each(['stage', 'parallelstage'] as const)('Dec21:BX-7 saves a live %s exit whose active configuration had no entry', type => {
    for (const exit of [0, 0.02]) {
      const booster = { type, id: 'booster', nozzleExitDiameter: exit,
        children: [{ type: 'bodytube' as const, id: 'mount', length: 0.4, outerRadius: 0.03, motorMount: true }] };
      const core = { type: 'stage' as const, id: 'core', children: [{ type: 'bodytube' as const, length: 0.4, outerRadius: 0.04,
        ...(type === 'parallelstage' ? { children: [booster] } : {}) }] };
      const tree = { components: type === 'stage' ? [core, booster] : [core] };
      const motors = { mount: { designation: 'Test', diameter: 0.024, length: 0.07, delay: Infinity } };
      const configs = [{ id: 'a', name: 'A', isDefault: true, motors, nozzles: { booster: 0.03175 } },
        { id: 'b', name: 'B', isDefault: false, motors }];
      const opened = importOrk(exportOrk({ name: 'Exits', tree, configs, activeConfigId: 'b', motors }));
      const flownExit = (design: FlightTree) => {
        const mountId = motorMounts(design)[0]!.id!;
        const assigned = [[mountId, { ...testMotor(false, 5), ignition: { event: 'launch' as const, delay: 0 } }]] as const;
        return nozzleStages(withFlownNozzles(design, stageMotors(design, assigned), () => 0.009).tree)[1]!['nozzleExitDiameter'];
      };
      const [a, b] = opened.configs.map(c => ({ ...c, motors: {} }));
      expect(opened.chosenConfigId).toBe('b');
      expect(flownExit(opened.tree)).toBe(exit);
      const away = configOntoTree(opened.tree, a!);
      expect(flownExit(away)).toBe(0.03175);
      expect(flownExit(configOntoTree(away, b!))).toBe(exit);
    }
  });

  it('Dec21:BX-7 keeps detached working exits when saved configurations would mask them', () => {
    const tree = { components: [{ type: 'stage' as const, id: 's', nozzleExitDiameter: 0.02,
      children: [{ type: 'bodytube' as const, length: 0.4, outerRadius: 0.03 }] }] };
    const configs = [{ id: 'a', name: 'A', isDefault: true, motors: {}, nozzles: { s: 0.03 } }];
    const opened = importOrk(exportOrk({ name: 'Working', tree, configs, activeConfigId: null }));
    expect(opened.configs).toHaveLength(2);
    expect(opened.tree.components[0]!['nozzleExitDiameter']).toBe(0.02);
  });

  it.each([0.02, 0])('Dec21:BX-7 keeps a detached working exit of %s that only a non-default configuration owns', exit => {
    const tree = { components: [{ type: 'stage' as const, id: 's', nozzleExitDiameter: exit,
      children: [{ type: 'bodytube' as const, length: 0.4, outerRadius: 0.03 }] }] };
    const configs = [{ id: 'a', name: 'A', isDefault: true, motors: {} }, { id: 'b', name: 'B', isDefault: false, motors: {}, nozzles: { s: exit } }];
    const opened = importOrk(exportOrk({ name: 'Working', tree, configs, activeConfigId: null }));
    expect(opened.tree.components[0]!['nozzleExitDiameter']).toBe(exit);
    expect(opened.configs.map(c => Object.values(c.nozzles ?? {})[0])).toEqual([exit === 0 ? 0 : null, exit, exit]);
  });

  it('Dec21:BX-7 writes a configuration without an exit of its own as a switch to it would show it', () => {
    const mount = (id: string) => ({ type: 'bodytube' as const, id, length: 0.4, outerRadius: 0.03, motorMount: true });
    const tree = { components: [{ type: 'stage' as const, id: 'core', nozzleExitDiameter: 0.012, children: [mount('m')] }] };
    const motor = (designation: string) => ({ m: { designation, manufacturer: 'Test', diameter: 0.024, length: 0.07, delay: Infinity } });
    const configs = [{ id: 'a', name: 'Owner', isDefault: true, motors: motor('E1'), nozzles: { core: 0.012 } },
      { id: 'b', name: 'Same motor', isDefault: false, motors: motor('E1') }, { id: 'c', name: 'Another', isDefault: false, motors: motor('E2') },
      { id: 'd', name: 'None', isDefault: false, motors: {} }];
    const back = importOrk(exportOrk({ name: 'Exits', tree, configs, activeConfigId: 'a', motors: motor('E1') }));
    expect(back.configs.map(c => Object.values(c.nozzles ?? {})[0])).toEqual([0.012, 0.012, null, null]);
    const off = { components: [{ ...tree.components[0]!, nozzleExitDiameter: 0 }] };
    const offConfigs = configs.map(c => c.id === 'a' ? { ...c, nozzles: { core: 0 } } : c);
    expect(importOrk(exportOrk({ name: 'Off', tree: off, configs: offConfigs, activeConfigId: 'a', motors: motor('E1') })).configs
      .map(c => Object.values(c.nozzles ?? {})[0])).toEqual([0, 0, 0, 0]);
  });

  it.each([undefined, 0])('Dec21:A0922:34 saves None without an extra row for working exit %s', exit => {
    const tree = { components: [{ type: 'stage' as const, id: 'core', nozzleExitDiameter: exit, children: [
      { type: 'bodytube' as const, id: 'mount', length: 0.4, outerRadius: 0.03, motorMount: true },
    ] }] };
    const motors = { mount: { designation: 'Test', diameter: 0.024, length: 0.07, delay: 5 } };
    const stored = exit ?? 0.012;
    const configs = [{ id: 'a', name: 'A', isDefault: true, motors, nozzles: { core: stored } },
      { id: 'b', name: 'B', isDefault: false, motors: {} }];
    const back = importOrk(exportOrk({ name: 'None selected', tree, configs, activeConfigId: null }));
    expect(back.configs.map(c => c.id)).toEqual(['a', 'b']);
    expect(back.tree.components[0]!['nozzleExitDiameter']).toBe(stored);
  });

  it('writes no exit entries while every configuration is on automatic', () => {
    const tree = { components: [{ type: 'stage' as const, id: 'core', children: [{ type: 'bodytube' as const, id: 'm', length: 0.4, outerRadius: 0.03 }] }] };
    const configs = ['a', 'b'].map(id => ({ id, name: id, isDefault: id === 'a', motors: {}, nozzles: { core: null } }));
    const save = (nozzles: Record<string, number | null>) => exportOrk({ name: 'Automatic', tree, activeConfigId: 'a', configs: [configs[0]!, { ...configs[1]!, nozzles }] });
    expect(save({ core: null })).not.toContain('<nozzleconfiguration');
    expect(save({ core: 0 })).toContain('<nozzleconfiguration configid="a">auto</nozzleconfiguration>');
  });

  it('ORK111-EXIT keeps the stated exit of a motor on a tube that is not marked as a mount', () => {
    const tree = { components: [{ type: 'stage' as const, id: 's', children: [
      { type: 'bodytube' as const, id: 'tube', length: 0.4, outerRadius: 0.03 }] }] };
    const motors = { tube: { designation: 'Test', diameter: 0.024, length: 0.07, delay: Infinity, statedNozzleExitM: 0.008 } };
    const xml = exportOrk({ name: 'Unmarked', tree, motors, activeConfigId: 'a', configs: [{ id: 'a', name: 'A', isDefault: true, motors }] });
    expect(Object.values(importOrk(xml).motors).map(m => m.statedNozzleExitM)).toEqual([0.008]);
  });

  it('Dec21:S1a-g5 preserves material densities and uses unnamed config and simulation defaults', () => {
    const name = '\u0002\r\u0002';
    const tree: FlightTree = { documentMaterials: [{ kind: 'bulk', name, density: 741 }], components: [{ type: 'stage', children: [
      { type: 'bodytube', length: 0.4, outerRadius: 0.03, density: 725, materialName: name, children: [
        { type: 'trapezoidfinset' as const, filletDensity: 1150, filletMaterialName: name },
        { type: 'parachute' as const, diameter: 0.5, surfaceDensity: 0.077, surfaceMaterialName: name,
          lineDensity: 0.0017, lineMaterialName: name },
        { type: 'shockcord' as const, length: 0.3, lineDensity: 0.0016, lineMaterialName: name },
      ] },
    ] }] };
    const configs = [{ id: 'a', name, isDefault: true, motors: {} }];
    const xml = exportOrk({ name, tree, configs, activeConfigId: 'a', launch: DEFAULT_CONDITIONS,
      flightData: { a: { aeroModel: 'classic', maxAltitude: 100 } } });
    const opened = importOrk(xml);
    expect(opened.configs[0]?.name).toBeNull();
    expect(opened.storedSimulations?.[0]?.name).toBe('Simulation 1');
    const [tube, fin, chute, cord] = flatten(opened.tree.components).slice(1);
    expect(xml.match(/density="(?:725|1150|0\.077|0\.0017|0\.0016)">custom</g)).toHaveLength(5);
    expect(tube).toMatchObject({ density: 725 });
    expect(fin).toMatchObject({ filletDensity: 1150 });
    expect(chute).toMatchObject({ surfaceDensity: 0.077, lineDensity: 0.0017 });
    expect(cord).toMatchObject({ lineDensity: 0.0016 });
    expect((opened.tree as FlightTree).documentMaterials).toEqual([{ kind: 'bulk', name: 'custom', density: 741 }]);
    expect(opened.notes.join(' ')).not.toMatch(/invalid <(?:name|material|filletmaterial|linematerial)>/i);
  });

  it('Dec21:S1a-g5 omits empty escaped comments on components and stages', () => {
    const tree = { components: [{ type: 'stage' as const, id: 's', comment: '\u0002', children: [
      { type: 'bodytube' as const, comment: '\u0002', children: [
        { type: 'innertube' as const, name: 'Mount', comment: 'Check & measure' },
      ] },
    ] }] };
    const xml = exportOrk({ name: 'Comments', tree });
    expect(xml).not.toContain('<comment></comment>');
    const back = importOrk(xml);
    expect(back.notes.join(' ')).not.toContain('invalid <comment>');
    const mount = back.tree.components[0]?.children?.[0]?.children?.[0];
    expect(mount).toMatchObject({ comment: 'Check & measure' });
  });

  it.each([true, false])('Dec21:S8b-13 keeps a stated inner tube bore marker of %s', boreAssumed => {
    const tree = { components: [{ type: 'stage' as const, children: [{ type: 'bodytube' as const,
      children: [{ type: 'innertube' as const, name: 'Mount', motorMount: true, boreAssumed }],
    }] }] };
    const xml = exportOrk({ name: 'Bore', tree });
    expect(xml).toContain(`<mmrsim-bore-assumed>${String(boreAssumed)}</mmrsim-bore-assumed>`);
    const tube = importOrk(xml).tree.components[0]?.children?.[0]?.children?.[0];
    expect(tube?.['boreAssumed']).toBe(boreAssumed);
  });

  const tree = {
    name: 'Nozzle',
    components: [
      {
        type: 'stage' as const, id: 's0', name: 'Sustainer', nozzleExitDiameter: 0.016,
        children: [
          { type: 'nosecone' as const, length: 0.07, aftRadius: 0.012, thickness: 0.002 },
          { type: 'bodytube' as const, id: 'b', length: 0.3, outerRadius: 0.012, thickness: 0.0005 },
        ],
      },
      {
        type: 'stage' as const, id: 's1', name: 'Booster', nozzleExitDiameter: 0.038,
        separationEvent: 'burnout',
        children: [{ type: 'bodytube' as const, length: 0.2, outerRadius: 0.012, thickness: 0.0005 }],
      },
    ],
  };

  it('writes <nozzleexitdiameter> in metres for every stage that sets it', () => {
    const xml = exportOrk({ name: 'Nozzle', tree });
    expect(xml).toContain('<nozzleexitdiameter>0.016</nozzleexitdiameter>');
    expect(xml).toContain('<nozzleexitdiameter>0.038</nozzleexitdiameter>');
  });

  it('omits the element when the value is absent or zero (plain designs stay clean)', () => {
    const plain = {
      name: 'Plain',
      components: [{
        type: 'stage' as const, name: 'Sustainer',
        children: [{ type: 'bodytube' as const, length: 0.3, outerRadius: 0.012, thickness: 0.0005 }],
      }],
    };
    expect(exportOrk({ name: 'Plain', tree: plain })).not.toContain('nozzleexitdiameter');
  });

  it('round-trips the per-stage value (import → export → import)', () => {
    const back = importOrk(exportOrk({ name: 'Nozzle', tree }));
    const stages = back.tree.components.filter((c) => c.type === 'stage');
    expect(stages[0]!['nozzleExitDiameter']).toBeCloseTo(0.016, 9);
    expect(stages[1]!['nozzleExitDiameter']).toBeCloseTo(0.038, 9);
  });
});

describe('.ork audit regressions (2026-08-04)', () => {
  const PLUGGED = `<openrocket version="1.10" creator="OpenRocket 24.12"><rocket>
    <name>Plugged</name><subcomponents><stage><name>S</name><subcomponents>
    <nosecone><name>Nose</name><length>0.07</length><thickness>0.002</thickness>
      <shape>ogive</shape><shapeparameter>1.0</shapeparameter><aftradius>0.012</aftradius></nosecone>
    <bodytube><name>Body</name><length>0.3</length><thickness>0.0005</thickness><radius>0.012</radius>
      <motormount>
        <ignitionevent>automatic</ignitionevent><ignitiondelay>0.0</ignitiondelay>
        <overhang>0.0</overhang>
        <motor configid="cfg"><type>single</type><manufacturer>Cesaroni</manufacturer>
          <designation>K550</designation><diameter>0.054</diameter><length>0.404</length>
          <delay>none</delay></motor>
      </motormount>
    </bodytube>
    </subcomponents></stage></subcomponents></rocket></openrocket>`;

  it("imports a plugged motor (<delay>none</delay>) as Infinity, never 0", () => {
    const bytes = new TextEncoder().encode(PLUGGED);
    const result = importOrk(bytes.buffer.slice(0, bytes.byteLength) as ArrayBuffer);
    expect(firstMountMotor(result)?.delay).toBe(Infinity);
    expect(result.notes.some((n) => n.includes('plugged'))).toBe(true);
  });

  it('exports a plugged motor back as the literal "none"', () => {
    const bytes = new TextEncoder().encode(PLUGGED);
    const original = importOrk(bytes.buffer.slice(0, bytes.byteLength) as ArrayBuffer);
    const xml = exportOrk({
      name: original.name, tree: original.tree, motors: original.motors,
    });
    expect(xml).toContain('<delay>none</delay>');
    expect(firstMountMotor(importOrk(xml))?.delay).toBe(Infinity);
  });

  /**
   * Audit 2026-09-30: a <motor> with no <delay>, or one that is not a number,
   * imported at 0 s, so the ejection charge fired at burnout — near peak
   * velocity — on a flight desktop OpenRocket flies with no charge at all. Its
   * MotorHandler starts the delay at NaN and getDelay() returns PLUGGED_DELAY
   * with "Motor delay not specified, assuming no ejection charge."
   */
  describe('a missing or unreadable <delay> reads as plugged, as desktop reads it', () => {
    const withDelay = (delayEl: string) => {
      expect(PLUGGED).toContain('<delay>none</delay>'); // the element each case replaces
      const bytes = new TextEncoder().encode(PLUGGED.replace('<delay>none</delay>', delayEl));
      return importOrk(bytes.buffer.slice(0, bytes.byteLength) as ArrayBuffer);
    };

    it('no <delay> at all: plugged, and the note says why', () => {
      const result = withDelay('');
      expect(firstMountMotor(result)?.delay).toBe(Infinity);
      expect(result.notes.filter((n) => n.startsWith('Motor K550: the file gives no ejection delay'))).toHaveLength(1);
      expect(result.notes.some((n) => n.startsWith('Motor K550: plugged (no ejection charge)'))).toBe(true);
    });

    it('a blank delay is no delay', () => {
      const result = withDelay('<delay> </delay>');
      expect(firstMountMotor(result)?.delay).toBe(Infinity);
      expect(result.notes.some((n) => n.startsWith('Motor K550: the file gives no ejection delay'))).toBe(true);
    });

    it('a delay that is not a decimal number is plugged too, and the note quotes it', () => {
      for (const raw of ['5 s', 'P', '0x5']) {
        const result = withDelay(`<delay>${raw}</delay>`);
        expect(firstMountMotor(result)?.delay, raw).toBe(Infinity);
        expect(result.notes.filter((n) => n.startsWith(`Motor K550: the file's ejection delay “${raw}” is not a number`)),
          raw).toHaveLength(1);
      }
    });

    it('S1b-b10 keeps ambiguous-looking ignition and delay receipt fields distinct', () => {
      const mount = (name: string, designation: string, raw: string) => `<bodytube><name>${name}</name>
        <motormount><ignitionevent>${raw}</ignitionevent><motor configid="cfg"><designation>${designation}</designation>
        <delay>${raw}</delay></motor></motormount></bodytube>`;
      const r = importOrk(`<openrocket version="1.10"><rocket><motorconfiguration configid="cfg" default="true"/>
        <subcomponents><stage><subcomponents>${mount('First', 'X|Y', 'Z')}${mount('Second', 'X', 'Y|Z')}
        </subcomponents></stage></subcomponents></rocket></openrocket>`);
      expect(r.notes.filter(n => n.includes("the file's ignition event"))).toHaveLength(2);
      expect(r.notes.filter(n => n.includes("the file's ejection delay"))).toHaveLength(2);
    });

    it('keeps an explicit 0 s: a booster charge at burnout is a real delay', () => {
      const result = withDelay('<delay>0.0</delay>');
      expect(firstMountMotor(result)?.delay).toBe(0);
      expect(result.notes.some((n) => /plugged|ejection delay/.test(n))).toBe(false);
    });

    it('reads every configuration the same way, and says it once', () => {
      // cfg-a (opened) states 5 s; cfg-b's motor states nothing. The same
      // resolveRef feeds every configuration's preset, so cfg-b used to fly a
      // charge at burnout the moment the user switched to it, with no note.
      const two = `<openrocket version="1.10" creator="OpenRocket 24.12"><rocket>
        <name>Two</name>
        <motorconfiguration configid="cfg-a" default="true"><stage number="0" active="true"/></motorconfiguration>
        <motorconfiguration configid="cfg-b"><stage number="0" active="true"/></motorconfiguration>
        <motorconfiguration configid="cfg-c"><stage number="0" active="true"/></motorconfiguration>
        <subcomponents><stage><name>S</name><subcomponents>
        <bodytube><name>Body</name><length>0.3</length><thickness>0.0005</thickness><radius>0.012</radius>
          <motormount>
            <ignitionevent>automatic</ignitionevent><ignitiondelay>0.0</ignitiondelay><overhang>0.0</overhang>
            <motor configid="cfg-a"><type>single</type><manufacturer>Estes</manufacturer>
              <designation>C6</designation><diameter>0.018</diameter><length>0.07</length><delay>5.0</delay></motor>
            <motor configid="cfg-b"><type>single</type><manufacturer>Estes</manufacturer>
              <designation>D12</designation><diameter>0.024</diameter><length>0.07</length></motor>
            <motor configid="cfg-c"><type>single</type><manufacturer>Estes</manufacturer>
              <designation>D12</designation><diameter>0.024</diameter><length>0.07</length></motor>
          </motormount>
        </bodytube>
        </subcomponents></stage></subcomponents></rocket></openrocket>`;
      const result = importOrk(two);
      const mountId = flatten(result.tree.components).find((n) => n['motorMount'] === true)!.id!;
      expect(result.chosenConfigId).toBe('cfg-a');
      expect(firstMountMotor(result)?.delay).toBe(5);
      expect(result.configs.find((c) => c.id === 'cfg-a')!.motors[mountId]!.delay).toBe(5);
      expect(result.configs.find((c) => c.id === 'cfg-b')!.motors[mountId]!.delay).toBe(Infinity);
      expect(result.configs.find((c) => c.id === 'cfg-c')!.motors[mountId]!.delay).toBe(Infinity);
      expect(result.notes.filter((n) => n.startsWith('Motor D12: the file gives no ejection delay'))).toHaveLength(1);
    });

    it('writes the plugged motor back as "none", the way desktop saves it', () => {
      const original = withDelay('');
      const xml = exportOrk({ name: original.name, tree: original.tree, motors: original.motors });
      expect(xml).toContain('<delay>none</delay>');
    });
  });

  it('round-trips tube-fin thickness instead of resetting it to the 0.5 mm fallback', () => {
    const tree = {
      name: 'Tubefins',
      components: [{
        type: 'stage' as const, name: 'Sustainer',
        children: [{
          type: 'bodytube' as const, length: 0.3, outerRadius: 0.012, thickness: 0.0005,
          children: [{
            type: 'tubefinset' as const, finCount: 3, length: 0.1,
            outerRadius: 0.0125, thickness: 0.001,
            position: { method: 'bottom' as const, offset: 0 },
          }],
        }],
      }],
    };
    const back = importOrk(exportOrk({ name: 'Tubefins', tree }));
    const tf = flatten(back.tree.components).find((c) => c.type === 'tubefinset')!;
    expect(tf['thickness']).toBeCloseTo(0.001, 9);
  });

  it('and that thickness is what the kernel flies, not the airframe wall', async () => {
    // The round trip above pinned the FILE. It proved nothing about physics:
    // the bridge never called TubeFinSet.setThickness at all, so the wall stayed
    // NaN and BodyTube.addChild inherited the body tube's 0.5 mm instead — a
    // number the author never typed into this component. Measured on the
    // shipped kernel before the fix: 0.0078508 kg against the 0.0153812 kg the
    // 1 mm wall in the file implies. This is the assertion that fails if a wall
    // survives the file and dies in the bridge.
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    const { engineTree } = await import('../tree/treeModel.js');
    resetEngine();
    const tree = {
      name: 'Tubefins',
      components: [{
        type: 'stage' as const, name: 'Sustainer',
        children: [{
          type: 'bodytube' as const, length: 0.3, outerRadius: 0.012, thickness: 0.0005,
          density: 950,
          children: [{
            type: 'tubefinset' as const, finCount: 3, length: 0.1,
            outerRadius: 0.0125, thickness: 0.001, density: 680,
            position: { method: 'bottom' as const, offset: 0 },
          }],
        }],
      }],
    };
    const back = importOrk(exportOrk({ name: 'Tubefins', tree })).tree;
    const tf = flatten(back.components).find((c) => c.type === 'tubefinset')!;
    const r = OrkRocket.buildTree(engineTree(back));
    // pi*(0.0125^2 - 0.0115^2)*0.1*3*680 — the file's own geometry.
    expect(r.componentInfo(tf.id!).mass).toBeCloseTo(0.015381237631976, 12);
  });

  it('round-trips override-for-all-subcomponents flags (per-quantity and legacy)', () => {
    const tree = {
      name: 'Override',
      components: [{
        type: 'stage' as const, name: 'Sustainer',
        children: [{
          type: 'bodytube' as const, length: 0.3, outerRadius: 0.012, thickness: 0.0005,
          overrideMass: 0.25, overrideSubcomponentsMass: true, overrideCD: 0.4,
        }],
      }],
    };
    const xml = exportOrk({ name: 'Override', tree });
    expect(xml).toContain('<overridesubcomponentsmass>true</overridesubcomponentsmass>');
    expect(xml).toContain('<overridesubcomponentscd>false</overridesubcomponentscd>');
    const back = importOrk(xml);
    const body = flatten(back.tree.components).find((c) => c.type === 'bodytube')!;
    expect(body['overrideSubcomponentsMass']).toBe(true);
    expect(body['overrideSubcomponentsCD']).toBeUndefined();

    // Legacy single-flag files (<overridesubcomponents>) cover every override.
    const LEGACY = `<openrocket version="1.4" creator="OpenRocket 15.03"><rocket>
      <name>Legacy</name><subcomponents><stage><name>S</name><subcomponents>
      <bodytube><name>Body</name><length>0.3</length><thickness>0.0005</thickness><radius>0.012</radius>
        <overridemass>0.5</overridemass><overridesubcomponents>true</overridesubcomponents>
      </bodytube></subcomponents></stage></subcomponents></rocket></openrocket>`;
    const bytes = new TextEncoder().encode(LEGACY);
    const legacy = importOrk(bytes.buffer.slice(0, bytes.byteLength) as ArrayBuffer);
    const lb = flatten(legacy.tree.components).find((c) => c.type === 'bodytube')!;
    expect(lb['overrideSubcomponentsMass']).toBe(true);
  });
});

describe('.ork launch conditions (simulations block)', () => {
  const SIMPLE_TREE = {
    name: 'Cond',
    components: [{
      type: 'stage' as const, name: 'Sustainer',
      children: [
        { type: 'nosecone' as const, length: 0.07, aftRadius: 0.012, thickness: 0.002 },
        { type: 'bodytube' as const, length: 0.3, outerRadius: 0.012, thickness: 0.0005 },
      ],
    }],
  };

  it('writes an empty <simulations> and imports no launch when none given', () => {
    const xml = exportOrk({ name: 'Cond', tree: SIMPLE_TREE });
    expect(xml).not.toContain('<simulation ');
    expect(importOrk(xml).launch).toBeUndefined();
  });

  it('round-trips custom launch conditions through one <simulation>', () => {
    const xml = exportOrk({
      name: 'Cond', tree: SIMPLE_TREE,
      launch: {
        launchRodLengthM: 1.8288, launchRodAngleDeg: 5, windAverage: 4,
        windStdDev: 0.8, launchAltitudeM: 1350, temperatureC: 25,
        pressureHPa: 1015, latitudeDeg: 39.1,
      },
    });
    // Desktop-required attributes (its loader warns on anything else).
    expect(xml).toContain('<simulation status="notsimulated">');
    expect(xml).toContain('<simulator>RK4Simulator</simulator>');
    expect(xml).toContain('<calculator>BarrowmanCalculator</calculator>');
    const back = importOrk(xml).launch!;
    expect(back.launchRodLengthM).toBeCloseTo(1.8288, 12);
    expect(back.launchRodAngleDeg).toBeCloseTo(5, 12); // degrees on disk, degrees in the type
    expect(back.windAverage).toBeCloseTo(4, 12);
    expect(back.windStdDev).toBeCloseTo(0.8, 12);
    expect(back.launchAltitudeM).toBeCloseTo(1350, 12);
    expect(back.temperatureC).toBeCloseTo(25, 9);  // Kelvin on disk
    expect(back.pressureHPa).toBeCloseTo(1015, 9); // Pascal on disk
    expect(back.latitudeDeg).toBeCloseTo(39.1, 12);
  });

  it('round-trips the ISA standard atmosphere as null temperature/pressure', () => {
    const xml = exportOrk({
      name: 'Cond', tree: SIMPLE_TREE,
      launch: {
        launchRodLengthM: 1, launchRodAngleDeg: 0, windAverage: 2, windStdDev: 0.2,
        launchAltitudeM: 0, temperatureC: null, pressureHPa: null, latitudeDeg: 28.61,
      },
    });
    expect(xml).toContain('<atmosphere model="isa"/>');
    const back = importOrk(xml).launch!;
    expect(back.temperatureC).toBeNull();
    expect(back.pressureHPa).toBeNull();
  });

  it('round-trips zero wind without inventing turbulence (0/0 intensity)', () => {
    const xml = exportOrk({
      name: 'Cond', tree: SIMPLE_TREE,
      launch: {
        launchRodLengthM: 1, launchRodAngleDeg: 0, windAverage: 0, windStdDev: 0,
        launchAltitudeM: 0, temperatureC: null, pressureHPa: null, latitudeDeg: 28.61,
      },
    });
    expect(xml).toContain('<windturbulence>0</windturbulence>');
    const back = importOrk(xml).launch!;
    expect(back.windAverage).toBe(0);
    expect(back.windStdDev).toBe(0);
  });

  // Shape copied from the desktop 24.12 OpenRocketSaver.saveSimulation():
  // legacy trio + modern <wind model="average"> block, Kelvin/Pascal
  // atmosphere, degrees rod angle. Second simulation must be ignored.
  const DESKTOP_SIM = `<openrocket version="1.10" creator="OpenRocket 24.12"><rocket>
    <name>CondTest</name>
    <motorconfiguration configid="a1" default="true"><stage number="0" active="true"/></motorconfiguration>
    <subcomponents><stage><name>S</name><subcomponents>
      <nosecone><name>N</name><length>0.07</length><thickness>0.002</thickness>
        <shape>ogive</shape><aftradius>0.012</aftradius></nosecone>
      <bodytube><name>B</name><length>0.3</length><thickness>0.0005</thickness><radius>0.012</radius></bodytube>
    </subcomponents></stage></subcomponents>
  </rocket>
  <simulations>
    <simulation status="uptodate">
      <name>Simulation 1</name>
      <simulator>RK4Simulator</simulator>
      <calculator>BarrowmanCalculator</calculator>
      <conditions>
        <configid>a1</configid>
        <launchrodlength>1.8288</launchrodlength>
        <launchintowind>true</launchintowind>
        <launchrodangle>5.0</launchrodangle>
        <launchroddirection>90.0</launchroddirection>
        <windaverage>4.0</windaverage>
        <windturbulence>0.1</windturbulence>
        <winddirection>1.5707963267948966</winddirection>
        <wind model="average">
          <speed>4.0</speed>
          <direction>1.5707963267948966</direction>
          <standarddeviation>0.5</standarddeviation>
        </wind>
        <windmodeltype>Average</windmodeltype>
        <launchaltitude>1350.0</launchaltitude>
        <launchlatitude>39.1</launchlatitude>
        <launchlongitude>-108.55</launchlongitude>
        <geodeticmethod>wgs84</geodeticmethod>
        <atmosphere model="extendedisa">
          <basetemperature>298.15</basetemperature>
          <basepressure>101500.0</basepressure>
        </atmosphere>
        <timestep>0.05</timestep>
        <maxtime>1200.0</maxtime>
      </conditions>
    </simulation>
    <simulation status="uptodate"><name>Other</name>
      <conditions><launchrodlength>9.9</launchrodlength></conditions>
    </simulation>
  </simulations></openrocket>`;

  it('imports a desktop-written conditions block (first simulation only)', () => {
    const result = importOrk(DESKTOP_SIM);
    const launch = result.launch!;
    expect(launch.launchRodLengthM).toBeCloseTo(1.8288, 12); // not 9.9 — first sim wins
    expect(launch.launchRodAngleDeg).toBeCloseTo(5, 12);
    expect(launch.windAverage).toBeCloseTo(4, 12);
    // Modern <wind> stddev wins over the legacy intensity pair (0.1 x 4 = 0.4).
    expect(launch.windStdDev).toBeCloseTo(0.5, 12);
    expect(launch.launchAltitudeM).toBeCloseTo(1350, 12);
    expect(launch.latitudeDeg).toBeCloseTo(39.1, 12);
    expect(launch.temperatureC).toBeCloseTo(25, 9);
    expect(launch.pressureHPa).toBeCloseTo(1015, 9);
    // The file's own geodetic model, flown as stated (GS1) — so nothing to say.
    expect(launch.geodeticMethod).toBe('wgs84');
    expect(result.notes.filter((n) => n.includes('geodetic'))).toHaveLength(0);
  });

  it('falls back to the legacy windturbulence intensity ratio (pre-24.x files)', () => {
    const LEGACY = DESKTOP_SIM
      .replace(/<wind model="average">[\s\S]*?<\/wind>/, '')
      .replace(/<windmodeltype>Average<\/windmodeltype>/, '')
      .replace(/<geodeticmethod>wgs84<\/geodeticmethod>/, '<geodeticmethod>spherical</geodeticmethod>');
    const result = importOrk(LEGACY);
    // stddev = intensity x average = 0.1 x 4.
    expect(result.launch!.windStdDev).toBeCloseTo(0.4, 12);
    expect(result.launch!.geodeticMethod).toBe('spherical');
    expect(result.notes.filter((n) => n.includes('geodetic'))).toHaveLength(0);
  });

  it('notes when a selected MultiLevel profile has no usable levels', () => {
    const ml = DESKTOP_SIM
      .replace('<windmodeltype>Average</windmodeltype>', '<windmodeltype>MultiLevel</windmodeltype>');
    const result = importOrk(ml);
    const notes = result.notes.filter((n) => n.includes('multilevel wind'));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('no usable levels; its surface wind settings are used');
    // The average settings still import — the note explains them, not a failure.
    expect(result.launch!.windAverage).toBeCloseTo(4, 12);
  });

  it('notes a multilevel <wind> element even without a windmodeltype tag', () => {
    const ml = DESKTOP_SIM
      .replace('<windmodeltype>Average</windmodeltype>', '')
      .replace('<wind model="average">', '<wind model="multilevel">');
    const notes = importOrk(ml).notes.filter((n) => n.includes('multilevel wind'));
    expect(notes).toHaveLength(1);
  });

  it('stays silent on plain average-wind files', () => {
    expect(importOrk(DESKTOP_SIM).notes.some((n) => n.includes('multilevel'))).toBe(false);
  });

  // LONGITUDE (weather build, step 3). It moves no flight number, but it is
  // the flight-data file's Longitude column and the weather lookup's place.
  const launchWith = (longitudeDeg: number | null | undefined) => ({ ...DEFAULT_CONDITIONS, longitudeDeg });
  const SNAPSHOT_BASE: Omit<DesignSnapshot, 'launch'> = {
    tree: SIMPLE_TREE, mountMotors: {}, maxMotorLengthByStage: {}, savedConfigs: [], activeConfigId: null,
    measured: { massKg: null, cgM: null },
  };

  it('imports a desktop file’s longitude', () => {
    expect(importOrk(DESKTOP_SIM).launch!.longitudeDeg).toBe(-108.55);
  });

  it('reads a desktop file to the conditions key its runs were stamped with before the reader read longitude', () => {
    // The reader before the field ignored <launchlongitude>, so every run
    // flown from this file was keyed without it (review of 2026-09-23).
    const launch = { ...DEFAULT_CONDITIONS, ...importOrk(DESKTOP_SIM).launch! };
    const { longitudeDeg: _read, ...asBefore } = launch;
    expect(launch.longitudeDeg).toBe(-108.55);
    expect(conditionsKeyOf(launch)).toBe(conditionsKeyOf(asBefore));
  });

  it('writes the longitude, and a blank one as exactly the line every export carried before', () => {
    const at = (l: number | null | undefined) => exportOrk({ name: 'Cond', tree: SIMPLE_TREE, launch: launchWith(l) });
    expect(at(-119.355)).toContain('<launchlongitude>-119.355</launchlongitude>');
    for (const blank of [null, undefined, NaN]) {
      expect(at(blank), String(blank)).toContain('<launchlongitude>-80.6</launchlongitude>');
    }
    // Only a TYPED −80.6 needs saying; desktop reads the number either way.
    expect(at(-80.6)).toContain('<launchlongitude typed="true">-80.6</launchlongitude>');
  });

  // Review of 2026-09-23: a blank Longitude came back from every save and
  // share link as a TYPED −80.6 — the greyed placeholder turned into a number
  // in the box. A blank now comes back blank, a typed −80.6 typed, and no
  // flight, stored run's key or saved design's fingerprint moves.
  it('round-trips a longitude, a blank as blank, and a typed −80.6 as typed', () => {
    for (const lon of [-119.355, 151.2, -180, 180, 0, -80.6]) {
      const xml = exportOrk({ name: 'Cond', tree: SIMPLE_TREE, launch: launchWith(lon) });
      expect(importOrk(xml).launch!.longitudeDeg).toBe(lon);
    }
    for (const blank of [null, undefined, NaN]) {
      const saved = launchWith(blank);
      const back = { ...DEFAULT_CONDITIONS, ...importOrk(exportOrk({ name: 'Cond', tree: SIMPLE_TREE, launch: saved })).launch! };
      expect(back.longitudeDeg, String(blank)).toBeNull();
      // What the flight is handed, and what a stored run is keyed by, are
      // exactly what they were when the blank came back as −80.6.
      const asBefore = { ...back, longitudeDeg: -80.6 };
      expect(kernelSimOptions(back)).toEqual(kernelSimOptions(asBefore));
      expect(conditionsKeyOf(back)).toBe(conditionsKeyOf(asBefore));
    }
    // A saved blank reopens as the design that was saved: the fingerprint the
    // unsaved-work guard compares differs only by the keys every file states
    // outright (time step, Rod aim, Earth model and row 129's flight limit) —
    // longitude is not one of them.
    const saved = { ...DEFAULT_CONDITIONS, windAverage: 3, longitudeDeg: null };
    const reopened = { ...saved, ...importOrk(exportOrk({ name: 'Cond', tree: SIMPLE_TREE, launch: saved })).launch! };
    const statedByFile = { timeStepS: reopened.timeStepS, launchRodAimDeg: reopened.launchRodAimDeg,
      launchGuideAllowance: reopened.launchGuideAllowance, geodeticMethod: reopened.geodeticMethod,
      maxFlightTimeS: reopened.maxFlightTimeS };
    expect(designFingerprint({ ...SNAPSHOT_BASE, launch: reopened }))
      .toBe(designFingerprint({ ...SNAPSHOT_BASE, launch: { ...saved, ...statedByFile } }));
  });

  // −80.6 is what a file written before the field carries (the old writer's
  // constant) and desktop's own default — nobody typed it, and it reads blank.
  it('reads a desktop file’s or an older export’s default −80.6 as blank', () => {
    const desk = importOrk(DESKTOP_SIM.replace('-108.55</launchlongitude>', '-80.6</launchlongitude>')).launch!;
    expect(desk.longitudeDeg).toBeNull();
    const typed = importOrk(DESKTOP_SIM.replace('<launchlongitude>-108.55', '<launchlongitude typed="true">-80.6')).launch!;
    expect(typed.longitudeDeg).toBe(-80.6);
    // The attribute keeps only the default typed; any other number is a number.
    const other = importOrk(DESKTOP_SIM.replace('<launchlongitude>-108.55', '<launchlongitude typed="true">-81')).launch!;
    expect(other.longitudeDeg).toBe(-81);
  });

  it('ALWAYS states it, so a file without one cannot keep the previous design’s', () => {
    // App merges an open's launch over the panel's; a key left out survives.
    const without = DESKTOP_SIM.replace('<launchlongitude>-108.55</launchlongitude>', '');
    const launch = importOrk(without).launch!;
    expect(Object.hasOwn(launch, 'longitudeDeg')).toBe(true);
    expect(launch.longitudeDeg).toBeNull();
    expect({ ...launchWith(-119), ...launch }.longitudeDeg).toBeNull();
  });

  it('brings a longitude outside ±180 inside, and says so in the file’s own number', () => {
    const r = importOrk(DESKTOP_SIM.replace('-108.55</launchlongitude>', '-200</launchlongitude>'));
    expect(r.launch!.longitudeDeg).toBe(-180);
    expect(r.notes.some((n) => /launch longitude is -200°/.test(n) && /Longitude field/.test(n))).toBe(true);
  });

  // ROD AIM (weather build, step 2). Desktop stores the rod's COMPASS
  // direction (<launchroddirection>, DEGREES) and uses it only when
  // <launchintowind> is false — otherwise it points the rod at the wind's own
  // direction (SimulationOptions.getLaunchRodDirection). The wind direction
  // is RADIANS on disk, the <wind model="average"> block's winning over the
  // legacy <winddirection>. The app's wind always blows from the east, so what
  // travels is the rod's angle TO the wind: aim = rod − wind.
  const conditionsWith = (iw: string | null, rdir: string, extra: { block?: string; legacy?: string } = {}) => {
    let x = DESKTOP_SIM.replace('<launchroddirection>90.0</launchroddirection>', `<launchroddirection>${rdir}</launchroddirection>`);
    x = iw === null
      ? x.replace('<launchintowind>true</launchintowind>', '')
      : x.replace('<launchintowind>true</launchintowind>', `<launchintowind>${iw}</launchintowind>`);
    if (extra.block !== undefined) {
      x = x.replace('<direction>1.5707963267948966</direction>', `<direction>${extra.block}</direction>`);
    }
    if (extra.legacy !== undefined) {
      x = x.replace('<winddirection>1.5707963267948966</winddirection>', `<winddirection>${extra.legacy}</winddirection>`);
    }
    return importOrk(x).launch!.launchRodAimDeg;
  };

  it('opens a desktop file that launches into the wind at aim 0', () => {
    expect(importOrk(DESKTOP_SIM).launch!.launchRodAimDeg).toBe(0);
  });

  it('opens a manual rod direction as its angle to the wind', () => {
    // Wind from π/2 (east) in both places, as desktop writes it.
    expect(conditionsWith('false', '180.0')).toBe(90);
    expect(conditionsWith('false', '0.0')).toBe(-90);
    expect(conditionsWith('false', '270.0')).toBe(180);
    expect(conditionsWith('false', '90.0')).toBe(0);
    expect(conditionsWith('FALSE', '180.0')).toBe(90);
  });

  it('ignores the stored direction while the file launches into the wind — and so does a file too old to say (D7)', () => {
    expect(conditionsWith('true', '0.0')).toBe(0);
    // OpenRocket 15.03/23.09 files carry no <launchintowind>; 24.12 reads its
    // own preference default, true.
    expect(conditionsWith(null, '0.0')).toBe(0);
  });

  it('measures the aim from the wind block’s direction, which beats the legacy <winddirection>', () => {
    // Rod leaning east (90°), wind from the south (π): rod − wind = 90° − 180°
    // = −90°. Facing into a south wind faces south, and east is on your left.
    expect(conditionsWith('false', '90.0', { block: String(Math.PI) })).toBe(-90);
    expect(conditionsWith('false', '90.0', { block: String(Math.PI), legacy: '0' })).toBe(-90);
    // No block: the legacy element is read.
    const noBlock = DESKTOP_SIM
      .replace(/<wind model="average">[\s\S]*?<\/wind>/, '')
      .replace('<launchintowind>true</launchintowind>', '<launchintowind>false</launchintowind>')
      .replace('<winddirection>1.5707963267948966</winddirection>', `<winddirection>${Math.PI}</winddirection>`);
    expect(importOrk(noBlock).launch!.launchRodAimDeg).toBe(-90);
  });

  // A MultiLevel file flies desktop's wind PROFILE, not its average block, so
  // the rail's lean is measured from the profile's wind at the pad — what
  // desktop launched into (SimulationOptions.getLaunchRodDirection reads the
  // same) — and not from an average-wind direction that flew nothing (review
  // of 2026-09-23). LEM-IV.ork's multilevel simulation: AGL levels, 277° at
  // the ground, rod at 90° — leaning 173° from into the wind, nearly downwind.
  const multilevel = (block: string, over: { intoWind?: string; model?: string; alt?: string } = {}) => DESKTOP_SIM
    .replace('<launchintowind>true</launchintowind>', `<launchintowind>${over.intoWind ?? 'false'}</launchintowind>`)
    .replace('<windmodeltype>Average</windmodeltype>', `${block}<windmodeltype>${over.model ?? 'MultiLevel'}</windmodeltype>`)
    .replace('<launchaltitude>1350.0</launchaltitude>', `<launchaltitude>${over.alt ?? '1350.0'}</launchaltitude>`);
  const LEM_LEVELS = '<wind model="multilevel" altituderef="agl">'
    + '<windlevel altitude="0.0" speed="6.45" direction="4.834562028024293" standarddeviation="0.2"/>'
    + '<windlevel altitude="16.0" speed="6.45" direction="4.834562028024293" standarddeviation="0.2"/>'
    + '<windlevel altitude="86.0" speed="7.4" direction="4.869468613064179" standarddeviation="0.2"/>'
    + '</wind>';

  it('measures a MultiLevel file’s rod direction from the profile’s wind at the pad', () => {
    expect(importOrk(multilevel(LEM_LEVELS)).launch!.launchRodAimDeg).toBe(173);
    // Launching into the wind is aim 0 whatever the profile says.
    expect(importOrk(multilevel(LEM_LEVELS, { intoWind: 'true' })).launch!.launchRodAimDeg).toBe(0);
    // An AVERAGE-wind file flies its average block, whatever levels it also carries.
    expect(importOrk(multilevel(LEM_LEVELS, { model: 'Average' })).launch!.launchRodAimDeg).toBe(0);
  });

  it('reads the profile at the pad as desktop does: by its altitude reference, between levels as vectors', () => {
    // From the east at 0 m, from the south at 100 m, both 4 m/s. Halfway the
    // vectors average to a wind from the south-east, 135°: a rod leaning east
    // (90°) is 45° to the left of into it.
    const levels = (ref: string) => `<wind model="multilevel" altituderef="${ref}">`
      + `<windlevel altitude="100.0" speed="4" direction="${Math.PI}" standarddeviation="0"/>`
      + `<windlevel altitude="0.0" speed="4" direction="${Math.PI / 2}" standarddeviation="0"/></wind>`;
    expect(importOrk(multilevel(levels('msl'), { alt: '50.0' })).launch!.launchRodAimDeg).toBe(-45);
    // Above sea level, the pad is at 0 m of an AGL profile.
    expect(importOrk(multilevel(levels('agl'), { alt: '50.0' })).launch!.launchRodAimDeg).toBe(0);
    // Past the top level, the top level's wind.
    expect(importOrk(multilevel(levels('msl'), { alt: '500.0' })).launch!.launchRodAimDeg).toBe(-90);
  });

  it('ALWAYS states the aim, so an opened file cannot keep the previous design’s', () => {
    const launch = importOrk(DESKTOP_SIM).launch!;
    expect(Object.hasOwn(launch, 'launchRodAimDeg')).toBe(true);
    expect({ ...DEFAULT_CONDITIONS, launchRodAngleDeg: 5, launchRodAimDeg: 90, ...launch }.launchRodAimDeg).toBe(0);
  });

  it('writes aim 0 as exactly the two lines every export carried before', () => {
    // The conditions block after its <configid> — the file's ids are fresh on
    // every export, so the whole file is never the same twice.
    const conditions = (xml: string) => xml.slice(xml.indexOf('<launchrodlength>'), xml.indexOf('</conditions>'));
    const at = (launchRodAimDeg: number | undefined) => conditions(
      exportOrk({ name: 'Cond', tree: SIMPLE_TREE, launch: { ...DEFAULT_CONDITIONS, launchRodAngleDeg: 5, launchRodAimDeg } }));
    const before = conditions(
      exportOrk({ name: 'Cond', tree: SIMPLE_TREE, launch: { ...DEFAULT_CONDITIONS, launchRodAngleDeg: 5 } }));
    expect(before).toContain('<launchintowind>true</launchintowind>');
    expect(before).toContain('<launchroddirection>90.0</launchroddirection>');
    for (const aim of [0, -0, 360, NaN, undefined]) expect(at(aim), String(aim)).toBe(before);
  });

  it('writes a non-zero aim as desktop’s manual rod direction, in desktop’s element order', () => {
    const xml = exportOrk({
      name: 'Cond', tree: SIMPLE_TREE, launch: { ...DEFAULT_CONDITIONS, launchRodAngleDeg: 5, launchRodAimDeg: 90 },
    });
    expect(xml).toMatch(/<launchintowind>false<\/launchintowind>\s*<launchrodangle>5<\/launchrodangle>\s*<launchroddirection>180<\/launchroddirection>/);
    // The wind stays where the app's wind is: from the east, in both places.
    expect(xml).toContain(`<winddirection>${Math.PI / 2}</winddirection>`);
    expect(xml).toContain(`<direction>${Math.PI / 2}</direction>`);
    const rdir = (aim: number) => exportOrk({
      name: 'Cond', tree: SIMPLE_TREE, launch: { ...DEFAULT_CONDITIONS, launchRodAngleDeg: 5, launchRodAimDeg: aim },
    }).match(/<launchroddirection>([^<]*)</)![1];
    expect(rdir(-90)).toBe('0');
    expect(rdir(180)).toBe('270');
    expect(rdir(-180)).toBe('270');
    expect(rdir(-135)).toBe('315');
  });

  it('round-trips an aim — on a vertical rod too, so the setting survives until the rod tilts', () => {
    for (const angle of [5, 0]) {
      for (const aim of [0, 45, 90, -90, 135, 180, -135, 0.1, 33.3]) {
        const xml = exportOrk({
          name: 'Cond', tree: SIMPLE_TREE, launch: { ...DEFAULT_CONDITIONS, launchRodAngleDeg: angle, launchRodAimDeg: aim },
        });
        expect(importOrk(xml).launch!.launchRodAimDeg, `angle ${angle} aim ${aim}`).toBe(aim);
      }
    }
    const xml = exportOrk({
      name: 'Cond', tree: SIMPLE_TREE, launch: { ...DEFAULT_CONDITIONS, launchRodAngleDeg: 5, launchRodAimDeg: -180 },
    });
    expect(importOrk(xml).launch!.launchRodAimDeg).toBe(180);
  });

  // The .ork stores the rod's compass direction, 90° + aim, and that
  // arithmetic loses low bits: unrounded (canonicalRodAimDeg), 0.1° reopened
  // as 0.10000000000002274 — the round trip above fails that way. Whatever it
  // reopens as must also fly, and key, as the flight that was saved, or every
  // run flown before the save would read as flown under other conditions. A
  // typed 15° is stored as 14.999999999999998 (degrees → radians → degrees).
  it('reopens a typed aim as the same flight and the same conditions', () => {
    const typed15 = (15 * Math.PI / 180) / (Math.PI / 180);
    expect(typed15).not.toBe(15);
    for (const aim of [typed15, 0.1, 33.3, -0.1, 179.9, 14.123456789]) {
      // (The step as the file states it, so only the aim can differ.)
      const launch = { ...DEFAULT_CONDITIONS, launchRodAngleDeg: 5, launchRodAimDeg: aim, timeStepS: 0.05 };
      const back = { ...launch, ...importOrk(exportOrk({ name: 'Cond', tree: SIMPLE_TREE, launch })).launch! };
      expect(JSON.stringify(kernelSimOptions(back)), String(aim)).toBe(JSON.stringify(kernelSimOptions(launch)));
      expect(conditionsKeyOf(back), String(aim)).toBe(conditionsKeyOf(launch));
    }
  });
});

describe('.ork launch conditions come from the CHOSEN configuration', () => {
  // Two flight configurations, two simulations, deliberately out of order: the
  // FIRST <simulation> belongs to cfg-b, the second to the default cfg-a. A file
  // whose configurations fly different sites (a summer launch and a winter one)
  // must not have the wrong site's air applied to it.
  const TWO_SIMS = `<openrocket version="1.10" creator="OpenRocket 24.12"><rocket>
    <name>TwoSims</name>
    <motorconfiguration configid="cfg-a" default="true"><stage number="0" active="true"/></motorconfiguration>
    <motorconfiguration configid="cfg-b"><stage number="0" active="true"/></motorconfiguration>
    <subcomponents><stage><name>S</name><subcomponents>
      <nosecone><name>N</name><length>0.07</length><thickness>0.002</thickness>
        <shape>ogive</shape><aftradius>0.012</aftradius></nosecone>
      <bodytube><name>B</name><length>0.3</length><thickness>0.0005</thickness><radius>0.012</radius></bodytube>
    </subcomponents></stage></subcomponents>
  </rocket>
  <simulations>
    <simulation status="uptodate"><name>The other one</name>
      <conditions>
        <configid>cfg-b</configid>
        <launchrodlength>3.0</launchrodlength>
        <launchaltitude>2000.0</launchaltitude>
        <atmosphere model="extendedisa"><basetemperature>310.15</basetemperature><basepressure>90000.0</basepressure></atmosphere>
      </conditions>
    </simulation>
    <simulation status="uptodate"><name>The default one</name>
      <conditions>
        <configid>cfg-a</configid>
        <launchrodlength>1.0</launchrodlength>
        <launchaltitude>100.0</launchaltitude>
        <atmosphere model="isa"/>
      </conditions>
    </simulation>
  </simulations></openrocket>`;

  it('takes the simulation matching the default configuration, not the first one', () => {
    const launch = importOrk(TWO_SIMS).launch!;
    expect(launch.launchRodLengthM).toBeCloseTo(1.0, 12);
    expect(launch.launchAltitudeM).toBeCloseTo(100, 12);
    // <atmosphere model="isa"> means "blank = standard", not cfg-b's 37 C day.
    expect(launch.temperatureC).toBeNull();
  });

  it('follows an explicitly chosen configuration', () => {
    const launch = importOrk(TWO_SIMS, { configId: 'cfg-b' }).launch!;
    expect(launch.launchRodLengthM).toBeCloseTo(3.0, 12);
    expect(launch.launchAltitudeM).toBeCloseTo(2000, 12);
    expect(launch.temperatureC).toBeCloseTo(310.15 - 273.15, 9);
  });

  it('BX26-13 warns on switching to a shorter .ork guide and keeps the opened Rod length', () => {
    const long = 'x'.repeat(120);
    const imported = importOrk(TWO_SIMS.replace('The default one', 'Simulation 7 | Short')
      .replace('The other one', long), { configId: 'cfg-b' });
    expect(imported.configs.find(config => config.id === 'cfg-b')?.statedGuides?.[0]?.name).toBe(long.slice(0, 80));
    const display = { mass: String, length: String };
    const { snapshot, note } = planImport(imported, { working: {}, configs: {} }, {
      launch: DEFAULT_CONDITIONS, text: display,
    });
    expect(snapshot.launch.launchRodLengthM).toBe(3);
    expect(note.group.lines.some(line => line.kind.startsWith('I24.configuration-'))).toBe(false);
    const savedConfigs = snapshot.savedConfigs!;
    const switched = planConfigSwitch({ ...snapshot, savedConfigs, activeConfigId: 'cfg-b', unmatchedRefs: {} },
      savedConfigs.find(config => config.id === 'cfg-a')!, display);
    expect(switched.note.group.lines).toContainEqual(expect.objectContaining({
      kind: 'I24.configuration-shorter-guide', tier: 'caution',
      text: expect.stringMatching(/Simulation \u201cSimulation 7 \/ Short\u201d states a guide length of 1 m.*but Rod length is 3 m/),
    }));
  });

  it('BX26-13 attributes carried guide lengths to the original file after changing Rod length and saving', () => {
    const opened = importOrk(TWO_SIMS.replace(/<name>The default one<\/name>/, ''));
    const launch = { ...DEFAULT_CONDITIONS, launchRodLengthM: 3.7432 };
    const xml = exportOrk({ name: opened.name, tree: opened.tree, launch, activeConfigId: 'cfg-a',
      configs: opened.configs.map(config => ({ id: config.id, name: config.name, isDefault: config.isDefault,
        motors: {}, statedGuides: config.statedGuides })) });
    expect([...xml.matchAll(/<launchrodlength>([^<]+)/g)].map(match => Number(match[1]))).toEqual([3.7432, 3.7432]);
    const reopened = importOrk(xml);
    const { snapshot, note } = planImport(reopened, { working: {}, configs: {} }, {
      launch: DEFAULT_CONDITIONS, text: { mass: String, length: String },
    });
    expect(snapshot.launch.launchRodLengthM).toBe(3.7432);
    expect(note.group.lines).toContainEqual(expect.objectContaining({
      kind: 'I24.configuration-shorter-guide', tier: 'caution',
      text: expect.stringMatching(/Simulation 2 states a guide length of 1 m.* in the original file, but Rod length is 3\.7432 m/),
    }));
    expect(reopened.configs.find(config => config.id === 'cfg-b')?.statedGuides?.[0])
      .toMatchObject({ simulation: 1, lengthM: 3, name: 'The other one' });
  });

  it('BX26-13 keeps a late distinct .ork guide and reports omitted records with its configuration', () => {
    const sim = (id: string, length: number) => `<simulation status="uptodate"><conditions>
      <configid>${id}</configid><launchrodlength>${length}</launchrodlength>
    </conditions></simulation>`;
    const xml = TWO_SIMS.replace(/<simulations>[\s\S]*<\/simulations>/, '<simulations>'
      + sim('cfg-a', 4) + sim('cfg-b', 4).repeat(MAX_STATED_GUIDES) + sim('cfg-b', 1) + '</simulations>');
    const display = { mass: String, length: String };
    const apply = (configId: string) => planImport(importOrk(xml, { configId }), { working: {}, configs: {} }, {
      launch: DEFAULT_CONDITIONS, text: display,
    });
    const { snapshot, note } = apply('cfg-a');
    expect(snapshot.launch.launchRodLengthM).toBe(4);
    expect(note.group.lines.some(line => line.kind === 'I24.guide-record-limit')).toBe(false);
    const savedConfigs = snapshot.savedConfigs!;
    expect(savedConfigs[1]!.statedGuides).toHaveLength(MAX_STATED_GUIDES);
    const switched = planConfigSwitch({ ...snapshot, savedConfigs, activeConfigId: 'cfg-a', unmatchedRefs: {} },
      savedConfigs[1]!, display);
    expect.soft(switched.note.group.lines).toContainEqual(expect.objectContaining({
      kind: 'I24.configuration-shorter-guide', tier: 'caution',
      text: expect.stringMatching(/Simulation 258 states a guide length of 1 m.*but Rod length is 4 m/),
    }));
    const limit = {
      kind: 'I24.guide-record-limit', tier: 'caution',
      text: 'The app kept guide length information from 256 of 257 simulations in this configuration. Check the original guide lengths and set Rod length before flying.',
    };
    expect.soft(switched.note.group.lines).toContainEqual({ ...limit, text: `At file import: ${limit.text}` });
    expect(apply('cfg-b').note.group.lines).toContainEqual(expect.objectContaining(limit));
  });

  it('falls back to the first simulation when none names the chosen config', () => {
    const orphaned = TWO_SIMS.replace('<configid>cfg-a</configid>', '<configid>cfg-zz</configid>')
      .replace('<configid>cfg-b</configid>', '<configid>cfg-yy</configid>');
    expect(importOrk(orphaned).launch!.launchRodLengthM).toBeCloseTo(3.0, 12);
  });
});


// Desktop file shape (24.12 savers): rocket-level declarations with
// optional <name>/default="true" and <stage number active> children;
// per mount, bare ignition defaults + one <motor configid> per non-empty
// config + <ignitionconfiguration> only for overriding configs; recovery
// devices bare deploy tags + <deploymentconfiguration> overrides; stages
// bare separation tags + a <separationconfiguration> for EVERY config.
// cfg-b is a "sustainer only" flight: booster stage inactive, no booster
// motor. Shared by the Stage A import and Stage B export describes.
const MULTI = `<openrocket version="1.10" creator="OpenRocket 24.12"><rocket>
    <name>MultiCfg</name>
    <motorconfiguration configid="cfg-a" default="true">
      <name>Club field C6</name>
      <stage number="0" active="true"/>
      <stage number="1" active="true"/>
    </motorconfiguration>
    <motorconfiguration configid="cfg-b">
      <name>Demo day D12</name>
      <stage number="0" active="true"/>
      <stage number="1" active="false"/>
    </motorconfiguration>
    <subcomponents>
      <stage><name>Sustainer</name><subcomponents>
        <nosecone><name>N</name><length>0.07</length><thickness>0.002</thickness>
          <shape>ogive</shape><aftradius>0.012</aftradius></nosecone>
        <bodytube><name>B</name><length>0.3</length><thickness>0.0005</thickness><radius>0.012</radius>
          <motormount>
            <ignitionevent>automatic</ignitionevent><ignitiondelay>0.0</ignitiondelay>
            <overhang>0.0</overhang>
            <motor configid="cfg-a"><type>single</type><manufacturer>Estes</manufacturer>
              <designation>C6</designation><diameter>0.018</diameter><length>0.07</length>
              <delay>5.0</delay></motor>
            <motor configid="cfg-b"><type>single</type><manufacturer>Estes</manufacturer>
              <designation>D12</designation><diameter>0.024</diameter><length>0.07</length>
              <delay>7.0</delay></motor>
            <ignitionconfiguration configid="cfg-b">
              <ignitionevent>launch</ignitionevent><ignitiondelay>1.5</ignitiondelay>
            </ignitionconfiguration>
          </motormount>
          <subcomponents>
            <parachute><name>Chute</name><diameter>0.3</diameter><cd>auto</cd>
              <deployevent>ejection</deployevent><deployaltitude>200.0</deployaltitude><deploydelay>0.0</deploydelay>
              <deploymentconfiguration configid="cfg-b">
                <deployevent>altitude</deployevent><deployaltitude>150.0</deployaltitude><deploydelay>1.0</deploydelay>
              </deploymentconfiguration>
            </parachute>
          </subcomponents>
        </bodytube>
      </subcomponents></stage>
      <stage><name>Booster</name>
        <separationevent>ejection</separationevent><separationaltitude>200.0</separationaltitude><separationdelay>0.0</separationdelay>
        <separationconfiguration configid="cfg-a">
          <separationevent>ejection</separationevent><separationaltitude>200.0</separationaltitude><separationdelay>0.0</separationdelay>
        </separationconfiguration>
        <separationconfiguration configid="cfg-b">
          <separationevent>burnout</separationevent><separationaltitude>200.0</separationaltitude><separationdelay>2.0</separationdelay>
        </separationconfiguration>
        <subcomponents>
          <bodytube><name>BB</name><length>0.2</length><thickness>0.0005</thickness><radius>0.012</radius>
            <motormount>
              <ignitionevent>automatic</ignitionevent><ignitiondelay>0.0</ignitiondelay>
              <overhang>0.0</overhang>
              <motor configid="cfg-a"><type>single</type><manufacturer>Estes</manufacturer>
                <designation>D12</designation><diameter>0.024</diameter><length>0.07</length>
                <delay>0.0</delay></motor>
            </motormount>
          </bodytube>
        </subcomponents>
      </stage>
    </subcomponents></rocket></openrocket>`;

describe('.ork round-trip preservation of data the app does not model yet', () => {
  const withExtras = `<openrocket version="1.10" creator="OpenRocket 24.12"><rocket>
    <name>Extras</name>
    <subcomponents><stage><name>Sustainer</name><subcomponents>
      <nosecone><name>N</name><length>0.1</length><thickness>0.002</thickness>
        <shape>ogive</shape><aftradius>0.05</aftradius></nosecone>
      <bodytube><name>B</name><length>0.5</length><thickness>0.001</thickness><radius>0.05</radius>
        <subcomponents>
          <trapezoidfinset><name>Fins</name><fincount>4</fincount><thickness>0.004</thickness>
            <rootchord>0.2</rootchord><tipchord>0.1</tipchord><sweeplength>0.05</sweeplength>
            <height>0.1</height>
            <filletradius>0.006</filletradius>
            <filletmaterial type="bulk" density="1250.0" group="Plastics">Epoxy</filletmaterial>
          </trapezoidfinset>
          <centeringring><name>CRs</name><length>0.003</length>
            <instancecount>3</instancecount><instanceseparation>0.05</instanceseparation>
          </centeringring>
          <railbutton><name>Buttons</name>
            <material type="bulk" density="997.0129438821765">PLA</material>
            <outerdiameter>0.012446</outerdiameter><innerdiameter>0.007366</innerdiameter>
            <height>0.014224</height><baseheight>0.0047625</baseheight>
            <flangeheight>0.0047625</flangeheight><screwheight>0.002921</screwheight>
            <instancecount>2</instancecount><instanceseparation>0.4</instanceseparation>
          </railbutton>
        </subcomponents>
      </bodytube>
    </subcomponents></stage></subcomponents>
  </rocket></openrocket>`;

  it('keeps fin fillets instead of zeroing them on save', () => {
    // The exporter used to hard-write <filletradius>0.0</filletradius> and a
    // Cardboard material, so opening a desktop design with epoxy fillets and
    // saving DELETED them from the user's own file — tens of grams on an HPR
    // fin can, with the stability margin moving to match.
    const r = importOrk(withExtras);
    const fins = flatten(r.tree.components).find((c) => c.type === 'trapezoidfinset')!;
    expect(fins['filletRadius']).toBeCloseTo(0.006, 9);
    expect(fins['filletMaterialName']).toBe('Epoxy');

    const xml = exportOrk({ name: 'Extras', tree: r.tree });
    expect(xml).toContain('<filletradius>0.006</filletradius>');
    expect(xml).toContain('Epoxy</filletmaterial>');
    expect(xml).not.toContain('<filletradius>0.0</filletradius>');

    const back = importOrk(xml);
    expect(flatten(back.tree.components).find((c) => c.type === 'trapezoidfinset')!['filletRadius'])
      .toBeCloseTo(0.006, 9);
  });

  it('keeps instanced rings and rail buttons instead of collapsing them to one', () => {
    const r = importOrk(withExtras);
    const ring = flatten(r.tree.components).find((c) => c.type === 'centeringring')!;
    expect(ring['instanceCount']).toBe(3);
    expect(ring['instanceSeparation']).toBeCloseTo(0.05, 9);

    const xml = exportOrk({ name: 'Extras', tree: r.tree });
    const back = importOrk(xml);
    const ringBack = flatten(back.tree.components).find((c) => c.type === 'centeringring')!;
    expect(ringBack['instanceCount']).toBe(3);
    expect(ringBack['instanceSeparation']).toBeCloseTo(0.05, 9);
    const buttons = flatten(back.tree.components).find((c) => c.type === 'railbutton')!;
    expect(buttons['instanceCount']).toBe(2);
    // ...and the button's GEOMETRY survives the same trip. Until v0.103 the
    // exporter wrote six literals over it (innerdiameter 0.008, height 0.0097,
    // baseheight 0.002, flangeheight 0.002, screwheight 0.0 and a Delrin 1420
    // material), so this 1515-class button came back out as a generic 9.7 mm
    // one and the user's own file was overwritten with it.
    expect(buttons['outerDiameter']).toBeCloseTo(0.012446, 9);
    expect(buttons['innerDiameter']).toBeCloseTo(0.007366, 9);
    expect(buttons['totalHeight']).toBeCloseTo(0.014224, 9);
    expect(buttons['baseHeight']).toBeCloseTo(0.0047625, 9);
    expect(buttons['flangeHeight']).toBeCloseTo(0.0047625, 9);
    expect(buttons['screwHeight']).toBeCloseTo(0.002921, 9);
    expect(buttons.density).toBeCloseTo(997.0129438821765, 9);
    // The literals themselves, named, so a regression to them is unmissable.
    expect(xml).not.toContain('<height>0.0097</height>');
    expect(xml).not.toContain('<innerdiameter>0.008</innerdiameter>');
    expect(xml).not.toContain('density="1420.0"');
  });

  it.each([0.004, 0.006])('reopens a narrow rail button (%f m OD) with a blank waist without a caution', outerDiameter => {
    const button: ComponentNode = { type: 'railbutton', outerDiameter };
    const tree: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'bodytube', length: 0.2, outerRadius: 0.025, thickness: 0.001, children: [button] },
    ] }] };
    const reopened = importOrk(exportOrk({ name: 'Narrow rail button', tree }));
    expect(reopened.notes).toEqual([]);
    const saved = flatten(reopened.tree.components).find(c => c.type === 'railbutton');
    expect(saved).toMatchObject({ outerDiameter, innerDiameter: outerDiameter });
    expect(button['innerDiameter']).toBeUndefined();
  });

  it('tells the user what is preserved-but-not-simulated rather than staying silent', () => {
    const r = importOrk(withExtras);
    expect(r.notes.join(' ')).toMatch(/multiple instances/i);
    // Fillets USED to be on this list. The kernel counts fillet epoxy in mass
    // and CG now, so claiming otherwise would be the error.
    expect(r.notes.join(' ')).not.toMatch(/fillet/i);
  });
});

describe('.ork multi-configuration import (Stage A)', () => {
  it('applies the default configuration when no pick is given', () => {
    const result = importOrk(MULTI);
    expect(result.configs.map(({ motors: _m, deployments: _d, separations: _s, ignitions: _i, stageActiveness: _a, ...rest }) => rest)).toEqual([
      { id: 'cfg-a', name: 'Club field C6', isDefault: true },
      { id: 'cfg-b', name: 'Demo day D12', isDefault: false },
    ]);
    // Each config carries its own resolved chute deployment, so a save made
    // under one cannot rewrite the other's (see the Stage B export describe).
    const [cfgA, cfgB] = result.configs;
    expect(cfgA!.deployments).toEqual({}); // inherits the component default
    expect(Object.values(cfgB!.deployments)[0]).toMatchObject({ deployEvent: 'altitude', deployAltitude: 150 });
    expect(result.chosenConfigId).toBe('cfg-a');
    // Both mounts carry a cfg-a motor.
    expect(firstMountMotor(result)?.designation).toBe('C6');
    expect(firstMountMotor(result)?.delay).toBe(5);
    expect(Object.values(result.motors).map((m) => m.designation).sort()).toEqual(['C6', 'D12']);
    // Ignition: cfg-b's override block must NOT leak — bare defaults apply.
    expect(firstMountMotor(result)?.ignitionEvent).toBe('automatic');
    expect(firstMountMotor(result)?.ignitionDelay).toBe(0);
    // Deployment: bare tags, not cfg-b's override block.
    const chute = flatten(result.tree.components).find((c) => c.type === 'parachute')!;
    expect(chute['deployEvent']).toBe('ejection');
    expect(chute['deployAltitude']).toBeCloseTo(200, 12);
    expect(chute['deployDelay']).toBeCloseTo(0, 12);
    // Separation: cfg-a's block carries the sparse defaults — nothing stored.
    const booster = result.tree.components[1]!;
    expect(booster['separationEvent']).toBeUndefined();
    expect(booster['separationDelay']).toBeUndefined();
    const notes = result.notes.filter((n) => n.includes('flight configuration'));
    expect(notes).toHaveLength(1);
    // The note replaced the open-time picker modal (2026-08-22b): it must name
    // the configuration that loaded, say it is the file's default, and point at
    // where to change it.
    expect(notes[0]).toBe(
      'Opened “Club field C6”, the file’s default flight configuration (2 in the file). '
      + 'Switch between them under Motors & Configuration → Flight configurations.');
    // cfg-a flies every stage — no activeness caveat.
    expect(result.notes.some((n) => n.includes('deactivates'))).toBe(false);
  });

  it('opts.configId picks the other configuration, overrides included', () => {
    const result = importOrk(MULTI, { configId: 'cfg-b' });
    expect(result.chosenConfigId).toBe('cfg-b');
    expect(firstMountMotor(result)?.designation).toBe('D12');
    expect(firstMountMotor(result)?.delay).toBe(7);
    // The booster mount has no cfg-b motor — it imports empty.
    expect(Object.values(result.motors).map((m) => m.designation)).toEqual(['D12']);
    // Ignition/deployment/separation: cfg-b's override blocks apply.
    expect(firstMountMotor(result)?.ignitionEvent).toBe('launch');
    expect(firstMountMotor(result)?.ignitionDelay).toBeCloseTo(1.5, 12);
    const defaultChute = flatten(result.tree.components).find(c => c.type === 'parachute')!;
    expect(defaultChute['deployEvent']).toBe('ejection');
    const chute = flatten(effective(result).components).find((c) => c.type === 'parachute')!;
    expect(chute['deployEvent']).toBe('altitude');
    expect(chute['deployAltitude']).toBeCloseTo(150, 12);
    expect(chute['deployDelay']).toBeCloseTo(1, 12);
    const booster = effective(result).components[1]!;
    expect(booster['separationEvent']).toBe('burnout');
    expect(booster['separationDelay']).toBeCloseTo(2, 12);
    // cfg-b's chute flies a different deployment from its own setting — the
    // recovery-override note (deployOverrideNote.ts) says so, separately.
    expect(result.notes.filter((n) => n.startsWith('Recovery: '))).toEqual([
      expect.stringContaining('Recovery: Flight configuration “Demo day D12” overrides the deployment setting — Chute flies at '
        + 'Altitude (descending), 150 m (492.1 ft) + 1 s, not at its own setting (Motor ejection charge)'),
    ]);
    const notes = result.notes.filter((n) => n.includes('flight configuration') && !n.startsWith('Recovery: '));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('Opened “Demo day D12”');
    // Picking a NON-default configuration must not claim it is the default.
    expect(notes[0]).not.toContain('the file’s default');
    // cfg-b grounds the booster stage — activeness isn't applied yet, say so.
    expect(result.notes.filter((n) => n.includes('deactivates'))).toHaveLength(1);
    expect(result.notes.find((n) => n.includes('deactivates'))).toContain('all stages fly');
  });

  it('every config rides along with its own resolved motors (Stage B presets)', () => {
    const result = importOrk(MULTI);
    const [cfgA, cfgB] = result.configs;
    // cfg-a (the chosen default): its preset IS the applied motor set.
    expect(cfgA!.motors).toEqual(result.motors);
    expect(Object.values(cfgA!.motors).map((m) => m.designation).sort()).toEqual(['C6', 'D12']);
    // Bare ignition defaults for cfg-a — cfg-b's override block stays out.
    expect(Object.values(cfgA!.motors).every(
      (m) => m.ignitionEvent === 'automatic' && m.ignitionDelay === 0)).toBe(true);
    // cfg-b: sustainer only, with ITS ignition override applied.
    const bRefs = Object.values(cfgB!.motors);
    expect(bRefs).toHaveLength(1);
    expect(bRefs[0]!.designation).toBe('D12');
    expect(bRefs[0]!.delay).toBe(7);
    expect(bRefs[0]!.ignitionEvent).toBe('launch');
    expect(bRefs[0]!.ignitionDelay).toBeCloseTo(1.5, 12);
    // Keyed by THIS parse's node ids: cfg-b's one mount is the same
    // sustainer mount the chosen config's C6 sits on.
    expect(cfgB!.motors[firstMountMotor(result)!.mountId!]).toBeDefined();
  });

  it('presets are pick-independent: choosing cfg-b leaves cfg-a complete', () => {
    const result = importOrk(MULTI, { configId: 'cfg-b' });
    expect(result.configs[1]!.motors).toEqual(result.motors);
    expect(Object.values(result.configs[0]!.motors).map((m) => m.designation).sort())
      .toEqual(['C6', 'D12']);
  });

  it('falls back to the default when opts.configId names no declared config', () => {
    const result = importOrk(MULTI, { configId: 'cfg-nope' });
    expect(result.chosenConfigId).toBe('cfg-a');
    expect(firstMountMotor(result)?.designation).toBe('C6');
  });

  it('separation falls back to the bare tags when the chosen config has no block', () => {
    const stripped = MULTI
      .replace(/<separationconfiguration configid="cfg-a">[\s\S]*?<\/separationconfiguration>/, '')
      .replace('<separationdelay>0.0</separationdelay>', '<separationdelay>3.0</separationdelay>');
    const booster = importOrk(stripped).tree.components[1]!;
    expect(booster['separationDelay']).toBeCloseTo(3, 12);
  });

  it('single-config files behave exactly as before, config-note free', () => {
    const result = importOrk(golden('reference.ork'));
    expect(result.configs).toHaveLength(1);
    expect(result.configs[0]!.isDefault).toBe(true);
    expect(result.chosenConfigId).toBe(result.configs[0]!.id);
    expect(firstMountMotor(result)?.designation).toBe('C6');
    expect(result.notes.some((n) => n.includes('flight configuration'))).toBe(false);
  });

  it('says nothing was kept when the declared configs carry no motors at all', () => {
    // Both mounts' <motor> blocks removed: two rocket-level declarations
    // remain but every mount is empty — the note must not claim a
    // configuration was opened.
    const noMotors = MULTI.replace(/<motor configid[\s\S]*?<\/motor>/g, '');
    const result = importOrk(noMotors);
    expect(Object.keys(result.motors)).toHaveLength(0);
    const notes = result.notes.filter((n) => n.includes('flight configurations'));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('carried no motors to import');
    expect(notes[0]).not.toContain('Opened');
  });

  it('retains every undeclared configuration and opens the first', () => {
    // Hand-rolled shape: motor references create missing configurations.
    const undeclared = MULTI.replace(/<motorconfiguration[\s\S]*?<\/motorconfiguration>/g, '');
    const result = importOrk(undeclared);
    expect(result.configs.map(c => c.id)).toEqual(['cfg-a', 'cfg-b']);
    expect(result.chosenConfigId).toBe('cfg-a');
    expect(firstMountMotor(result)?.designation).toBe('C6'); // first in document order
    expect(result.notes.filter(n => n.includes('undeclared'))).toHaveLength(1);
    expect(Object.values(result.configs[1]!.motors)[0]?.designation).toBe('D12');
  });
});

describe('.ork multi-configuration export (Stage B)', () => {
  const TREE = {
    name: 'MC',
    components: [{
      type: 'stage' as const, id: 's', name: 'Sustainer',
      children: [{
        type: 'bodytube' as const, id: 'b', length: 0.3, outerRadius: 0.012,
        thickness: 0.0005, motorMount: true,
      }],
    }],
  };
  const C6 = {
    designation: 'C6', manufacturer: 'Estes', diameter: 0.018, length: 0.07,
    delay: 5, ignitionEvent: 'automatic', ignitionDelay: 0,
  };
  const D12 = {
    designation: 'D12', manufacturer: 'Estes', diameter: 0.024, length: 0.07,
    delay: 7, ignitionEvent: 'launch', ignitionDelay: 1.5,
  };
  const CONFIGS: OrkExportConfig[] = [
    { id: 'cfg-a', name: 'Club field C6', isDefault: true, motors: { b: C6 } },
    { id: 'cfg-b', name: null, isDefault: false, motors: { b: D12 } },
  ];
  const LAUNCH = {
    launchRodLengthM: 1, launchRodAngleDeg: 0, windAverage: 2, windStdDev: 0.2,
    launchAltitudeM: 0, temperatureC: null, pressureHPa: null, latitudeDeg: 28.61,
  };

  it("saving under one config does not rewrite another config's recovery deployment", () => {
    // The bug this pins was a real recovery hazard: <deploymentconfiguration>
    // was READ (folded onto the node) but never WRITTEN, so opening cfg-b —
    // whose chute deploys at 150 m — and saving made altitude/150 the file's
    // bare default. cfg-a, which deploys at ejection, silently inherited it.
    const openedB = importOrk(MULTI, { configId: 'cfg-b' });
    const chuteB = flatten(effective(openedB).components).find((c) => c.type === 'parachute')!;
    expect(chuteB['deployEvent']).toBe('altitude');
    expect(chuteB['deployAltitude']).toBeCloseTo(150, 9);

    const xml = exportOrk({
      name: 'MC',
      tree: openedB.tree,
      motors: {},
      configs: openedB.configs.map((c) => ({
        id: c.id, name: c.name, isDefault: c.isDefault, motors: {}, deployments: c.deployments,
      })),
      activeConfigId: 'cfg-b',
    });

    // Reopening cfg-a must still give the ejection-at-apogee chute.
    const backA = importOrk(xml, { configId: 'cfg-a' });
    const chuteA = flatten(backA.tree.components).find((c) => c.type === 'parachute')!;
    expect(chuteA['deployEvent']).toBe('ejection');
    expect(chuteA['deployAltitude']).toBeCloseTo(200, 9);

    // ...and cfg-b still deploys at 150 m.
    const backB = importOrk(xml, { configId: 'cfg-b' });
    const chuteB2 = flatten(effective(backB).components).find((c) => c.type === 'parachute')!;
    expect(chuteB2['deployEvent']).toBe('altitude');
    expect(chuteB2['deployAltitude']).toBeCloseTo(150, 9);
  });

  it('writes every config with stable ids/names, default and LIVE motors on the active one', () => {
    const xml = exportOrk({
      name: 'MC', tree: TREE,
      motors: { b: { ...D12, delay: 9 } }, // live working set: edited delay
      configs: CONFIGS, activeConfigId: 'cfg-b', launch: LAUNCH,
    });
    // Stable ids; default="true" rides the ACTIVE config, not the file default.
    expect(xml).toContain('<motorconfiguration configid="cfg-a">');
    expect(xml).toContain('<motorconfiguration configid="cfg-b" default="true">');
    expect(xml).toContain('<name>Club field C6</name>');
    // cfg-b is unnamed — no invented <name> in its block (desktop renders
    // an unnamed config as its motor list).
    const cfgBBlock = xml.match(
      /<motorconfiguration configid="cfg-b"[^>]*>([\s\S]*?)<\/motorconfiguration>/)![1]!;
    expect(cfgBBlock).not.toContain('<name>');
    // The simulation references the default-marked config.
    expect(xml).toContain('<configid>cfg-b</configid>');
    const back = importOrk(xml);
    expect(back.configs.map((c) => ({ id: c.id, name: c.name, isDefault: c.isDefault }))).toEqual([
      { id: 'cfg-a', name: 'Club field C6', isDefault: false },
      { id: 'cfg-b', name: null, isDefault: true },
    ]);
    // Active config carries the LIVE set (delay 9, edits persisted); the
    // inactive preset keeps its own stored motor.
    expect(back.chosenConfigId).toBe('cfg-b');
    expect(firstMountMotor(back)).toMatchObject({ designation: 'D12', delay: 9, ignitionEvent: 'launch' });
    expect(Object.values(back.configs[0]!.motors)[0]).toMatchObject({ designation: 'C6', delay: 5 });
  });

  it('active none with no live motors: the original default keeps default="true", nothing minted', () => {
    const xml = exportOrk({ name: 'MC', tree: TREE, motors: {}, configs: CONFIGS, activeConfigId: null });
    expect((xml.match(/<motorconfiguration /g) ?? []).length).toBe(2);
    expect(xml).toContain('<motorconfiguration configid="cfg-a" default="true">');
    const back = importOrk(xml);
    expect(back.chosenConfigId).toBe('cfg-a');
    expect(firstMountMotor(back)).toMatchObject({ designation: 'C6', delay: 5 }); // the preset survived
  });

  it('active none WITH live motors mints an unnamed default config carrying them', () => {
    const xml = exportOrk({
      name: 'MC', tree: TREE, motors: { b: { ...C6, delay: 3 } },
      configs: CONFIGS, activeConfigId: null,
    });
    const decls = [...xml.matchAll(/<motorconfiguration configid="([^"]+)"( default="true")?>/g)];
    expect(decls).toHaveLength(3);
    // The minted one comes last, freshly-idd, and takes default="true".
    expect(['cfg-a', 'cfg-b']).not.toContain(decls[2]![1]);
    expect(decls[2]![2]).toBe(' default="true"');
    expect(decls[0]![2]).toBeUndefined();
    const back = importOrk(xml);
    expect(back.configs).toHaveLength(3);
    expect(back.chosenConfigId).toBe(decls[2]![1]);
    expect(firstMountMotor(back)).toMatchObject({ designation: 'C6', delay: 3 });
    // The named presets are intact alongside the minted custom set.
    expect(Object.values(back.configs[0]!.motors)[0]!.delay).toBe(5);
    expect(Object.values(back.configs[1]!.motors)[0]!.delay).toBe(7);
  });

  it("reads the caller's motor maps in place and writes none of them", () => {
    // exportOrk stopped copying the live `motors` map when the legacy
    // motor/mountId merge went (audit 2026-09-22, Dead code row 575), so the
    // map it writes from IS the caller's, as each config's `motors` always was.
    // Frozen here, any write to either throws, including an Object.assign or a
    // helper's write that the Readonly types on exportOrk cannot see.
    const freeze = (m: Record<string, OrkExportMotor>) => Object.freeze(
      Object.fromEntries(Object.entries(m).map(([id, motor]) => [id, Object.freeze({ ...motor })])));
    const live = freeze({ b: { ...D12, delay: 9 } });
    const configs = CONFIGS.map((c) => Object.freeze({ ...c, motors: freeze(c.motors) }));
    // cfg-b: the live map is the active config's; null: it is the minted one's.
    for (const activeConfigId of ['cfg-b', null]) {
      expect(exportOrk({ name: 'MC', tree: TREE, motors: live, configs, activeConfigId }))
        .toContain('<delay>9</delay>');
    }
    // No configs: the one minted config carries the live map.
    expect(exportOrk({ name: 'MC', tree: TREE, motors: live })).toContain('<delay>9</delay>');
  });

  it('writes one notsimulated <simulation> per configuration, tied by configid', () => {
    // The desktop restores EVERY <simulation> (SingleSimulationHandler) and
    // writes one per configuration itself — the old single minted sim meant
    // a seven-config file came back to the desktop with six sims gone.
    const xml = exportOrk({
      name: 'MC', tree: TREE, motors: { b: C6 },
      configs: CONFIGS, activeConfigId: 'cfg-a', launch: LAUNCH,
    });
    const sims = xml.split('<simulation ').slice(1);
    expect(sims).toHaveLength(2);
    expect(sims.map((s) => s.match(/<configid>([^<]+)<\/configid>/)![1]))
      .toEqual(['cfg-a', 'cfg-b']);
    // A renamed configuration's sim reads as itself in the desktop's table;
    // unnamed ones fall back to the desktop's own "Simulation N".
    expect(sims[0]).toContain('<name>Club field C6</name>');
    expect(sims[1]).toContain('<name>Simulation 2</name>');
    for (const s of sims) {
      // The only status/simulator/calculator the desktop loads without warning.
      expect(s.startsWith('status="notsimulated">')).toBe(true);
      expect(s).toContain('<simulator>RK4Simulator</simulator>');
      expect(s).toContain('<calculator>BarrowmanCalculator</calculator>');
    }
    // Our own re-import still recovers the launch conditions.
    expect(importOrk(xml).launch?.windAverage).toBeCloseTo(2, 12);
  });

  it('round 7: dry saves keep launch conditions through reopen and resave without a phantom configuration', () => {
    const launch = { ...DEFAULT_CONDITIONS,
      launchRodLengthM: 2.4, launchRodAngleDeg: 7, launchRodAimDeg: 45,
      launchGuideAllowance: false, windAverage: 4, windStdDev: 0.8,
      launchAltitudeM: 1350, latitudeDeg: 39.5, longitudeDeg: -119.355,
      temperatureC: 25, pressureHPa: 850, timeStepS: 0.02,
    };
    // Every dry export mints a fresh ID; only that reference may differ.
    const conditions = (xml: string) => xml.match(/<conditions>[\s\S]*?<\/conditions>/)![0]
      .replace(/<configid>[^<]*<\/configid>/, '<configid/>');
    for (const extra of [{}, { configs: [] as OrkExportConfig[], activeConfigId: null }]) {
      const xml = exportOrk({ name: 'Dry', tree: TREE, motors: {}, launch, ...extra });
      expect(xml.match(/<motorconfiguration /g)).toHaveLength(1);
      expect(xml.match(/<simulation /g)).toHaveLength(1);
      expect(xml).toContain('<simulation status="notsimulated">');
      const reopened = importOrk(xml);
      expect(reopened.configs).toEqual([]);
      expect(reopened.chosenConfigId).toBeNull();
      expect(reopened.motors).toEqual({});
      expect(reopened.tree.components).toHaveLength(TREE.components.length);
      expect(reopened.launch).toMatchObject(launch);
      const resaved = exportOrk({ name: reopened.name, tree: reopened.tree, motors: {},
        configs: reopened.configs, activeConfigId: reopened.chosenConfigId,
        launch: { ...DEFAULT_CONDITIONS, ...reopened.launch } });
      expect(conditions(resaved)).toBe(conditions(xml));
      expect(importOrk(resaved).configs).toEqual([]);
      expect(importOrk(resaved).launch).toMatchObject(launch);
    }
  });

  it.each(['MMRocket Sim', 'OpenRocket 24.12'])(
    'round 7: drops a lone unnamed dry configuration from %s, retaining intentional configurations and results', creator => {
      const dry = `<openrocket version="1.10" creator="${creator}"><rocket>
        <name>Dry</name><motorconfiguration configid="dry" default="true"/>
        <subcomponents><stage><name>Stage</name><subcomponents><bodytube>
          <name>Mount</name><length>0.3</length><radius>0.03</radius>
          <motormount><ismotormount>true</ismotormount></motormount>
        </bodytube></subcomponents></stage></subcomponents></rocket></openrocket>`;
      expect(importOrk(dry).configs).toEqual([]);
      expect(importOrk(dry).chosenConfigId).toBeNull();
      const named = dry.replace('default="true"/>', 'default="true"><name>Dry fit</name></motorconfiguration>');
      expect(importOrk(named).configs).toMatchObject([{ id: 'dry', name: 'Dry fit' }]);
      const inactive = dry.replace('default="true"/>',
        'default="true"><stage number="0" active="false"/></motorconfiguration>');
      const keptInactive = importOrk(inactive);
      expect(keptInactive.configs).toMatchObject([{ id: 'dry', name: null,
        stageActiveness: { [keptInactive.tree.components[0]!.id!]: false } }]);
      expect(keptInactive.chosenConfigId).toBe('dry');
      expect(importOrk(inactive.replace('active="false"', 'active="true"')).configs).toEqual([]);
      const multiple = dry.replace('</rocket>', '<motorconfiguration configid="second"/></rocket>');
      expect(importOrk(multiple).configs).toHaveLength(2);
      // v0.116/v0.117 wrote an attribute-less weighed pad mass onto the dry configuration.
      const weighed = dry.replace('default="true"/>', 'default="true"/><measuredpadmass>0.5</measuredpadmass>');
      expect(importOrk(weighed).configs).toMatchObject([{ id: 'dry', name: null, padMassKg: 0.5 }]);
      // Import retains unresolved references before catalogue matching: they are not empty motors.
      const unmatched = dry.replace('</motormount>', `<motor configid="dry"><designation>Unknown-round6</designation>
        <manufacturer>Unknown</manufacturer><diameter>0.018</diameter><length>0.07</length><delay>5</delay>
        </motor></motormount>`);
      const loaded = importOrk(unmatched);
      expect(loaded.configs).toHaveLength(1);
      expect(Object.values(loaded.configs[0]!.motors)).toMatchObject([{ designation: 'Unknown-round6' }]);
      const simulation = (result: string, id = 'dry') => `<simulation status="outdated">
        <name>Dry check</name><conditions><configid>${id}</configid><launchrodlength>2.4</launchrodlength></conditions>${result}
        </simulation>`;
      const withSimulations = (sims: string) => dry.replace('</openrocket>', `<simulations>${sims}</simulations></openrocket>`);
      for (const result of ['', '<aeromodel runid="no-result">classic</aeromodel>']) {
        const empty = importOrk(withSimulations(simulation(result)));
        expect(empty.configs).toEqual([]);
        expect(empty.chosenConfigId).toBeNull();
        expect(empty.launch?.launchRodLengthM).toBe(2.4);
      }
      for (const result of ['<flightdata/>', '<flightdata maxaltitude="123"/>',
        '<flightdata><databranch name="Sustainer" types="Time,Altitude"><datapoint>0,0</datapoint></databranch></flightdata>',
        '<aeromodel runid="stored-dry">classic</aeromodel><flightdata maxaltitude="123"/>']) {
        // The result may belong to a later simulation for the same configuration.
        const kept = importOrk(withSimulations(simulation('') + simulation(result)));
        expect(kept.configs).toMatchObject([{ id: 'dry', name: null }]);
        expect(kept.chosenConfigId).toBe('dry');
        if (result.includes('aeromodel')) {
          expect(kept.storedSimulations).toMatchObject([{ configId: 'dry', data: { maxAltitude: 123, runId: 'stored-dry' } }]);
        } else {
          expect(kept.storedSimulations).toBeUndefined();
        }
      }
      const otherResult = importOrk(withSimulations(simulation('') + simulation('<flightdata maxaltitude="123"/>', 'other')));
      expect(otherResult.configs).toEqual([]);
      expect(otherResult.chosenConfigId).toBeNull();
    });

  it('no configs still writes exactly one simulation (legacy single-sim shape)', () => {
    const xml = exportOrk({ name: 'MC', tree: TREE, motors: { b: C6 }, launch: LAUNCH });
    expect((xml.match(/<simulation /g) ?? []).length).toBe(1);
    expect(xml).toContain('<name>Simulation 1</name>');
  });

  it('no configs supplied still emits exactly one minted configuration (legacy shape)', () => {
    for (const extra of [{}, { configs: [] as OrkExportConfig[], activeConfigId: null }]) {
      const xml = exportOrk({ name: 'MC', tree: TREE, motors: { b: C6 }, ...extra });
      expect((xml.match(/<motorconfiguration /g) ?? []).length).toBe(1);
      expect(xml).toMatch(/<motorconfiguration configid="[0-9a-f-]+" default="true">/);
      expect((xml.match(/<motor configid=/g) ?? []).length).toBe(1);
    }
  });

  it('full round trip: Stage A import → Stage B state → export → re-import (the share-link contract)', () => {
    const orig = importOrk(MULTI);
    const toExport = (m: OrkMotorRef) => ({
      designation: m.designation, manufacturer: m.manufacturer,
      diameter: m.diameter, length: m.length, delay: m.delay,
      ignitionEvent: m.ignitionEvent, ignitionDelay: m.ignitionDelay,
    });
    const mapMotors = (motors: Record<string, OrkMotorRef>) =>
      Object.fromEntries(Object.entries(motors).map(([id, m]) => [id, toExport(m)]));
    const xml = exportOrk({
      name: orig.name, tree: orig.tree,
      motors: mapMotors(orig.motors), // the live working set = the applied config
      configs: orig.configs.map((c) => ({
        id: c.id, name: c.name, isDefault: c.isDefault, motors: mapMotors(c.motors),
        deployments: c.deployments, separations: c.separations, ignitions: c.ignitions,
      })),
      activeConfigId: orig.chosenConfigId,
    });
    const back = importOrk(xml);
    expect(back.configs.map((c) => ({ id: c.id, name: c.name, isDefault: c.isDefault }))).toEqual([
      { id: 'cfg-a', name: 'Club field C6', isDefault: true },
      { id: 'cfg-b', name: 'Demo day D12', isDefault: false },
    ]);
    // cfg-a (default/active): both mounts, same designations and delays.
    expect(back.chosenConfigId).toBe('cfg-a');
    expect(Object.values(back.motors).map((m) => `${m.designation}-${m.delay}`).sort())
      .toEqual(['C6-5', 'D12-0']);
    // cfg-b preset: the sustainer's D12 with its ignition override intact.
    const b = Object.values(back.configs[1]!.motors);
    expect(b).toHaveLength(1);
    expect(b[0]).toMatchObject({ designation: 'D12', delay: 7, ignitionEvent: 'launch' });
    expect(b[0]!.ignitionDelay).toBeCloseTo(1.5, 12);
    // Mount keys are the NEW parse's node ids — cfg-b's motor sits on the
    // same mount the applied C6 does.
    expect(back.configs[1]!.motors[firstMountMotor(back)!.mountId!]).toBeDefined();
  });
});

describe('.ork motor identity (desktop three-tier matcher fidelity)', () => {
  // Fixture modeled on the LEM-IV beta file's motor blocks (real AeroTech
  // manufacturer + digest strings, one reload + one single-use): the desktop
  // resolves motors full match > digest-only > description
  // (ThrustCurveMotorSetDatabase.findMotors), and a matching <digest> is the
  // silent-success tier — dropping it (or writing manufacturer 'custom' /
  // a hardcoded <type>single</type>) is what raised "No motor with
  // designation … for manufacturer 'custom' found." on every re-opened save.
  const toExport = (m: OrkMotorRef) => ({
    designation: m.designation, manufacturer: m.manufacturer,
    type: m.motorType, digest: m.digest,
    diameter: m.diameter, length: m.length, delay: m.delay,
    ignitionEvent: m.ignitionEvent, ignitionDelay: m.ignitionDelay,
  });
  const mapMotors = (motors: Record<string, OrkMotorRef>) =>
    Object.fromEntries(Object.entries(motors).map(([id, m]) => [id, toExport(m)]));

  it('reader captures digest, type and manufacturer from a desktop motor block', () => {
    const result = importOrk(golden('lemiv-motors.ork'));
    // Chosen config = file default (the single-use K535).
    expect(firstMountMotor(result)).toMatchObject({
      designation: 'HP-K535W', manufacturer: 'AeroTech',
      motorType: 'single', digest: '74451a159ce1001a76d319ed0d9a6f9a',
      delay: 14,
    });
    const reload = Object.values(result.configs[0]!.motors)[0]!;
    expect(reload).toMatchObject({
      designation: 'M1500G', manufacturer: 'AeroTech',
      motorType: 'reload', digest: '233f8744136b12e764b86fe4430e11e7',
    });
  });

  it('round-trips designation+manufacturer+type+digest in the desktop element order', () => {
    const orig = importOrk(golden('lemiv-motors.ork'));
    const xml = exportOrk({
      name: orig.name, tree: orig.tree, motors: mapMotors(orig.motors),
      configs: orig.configs.map((c) => ({
        id: c.id, name: c.name, isDefault: c.isDefault, motors: mapMotors(c.motors),
      })),
      activeConfigId: orig.chosenConfigId,
    });
    // Desktop element order (RocketComponentSaver): type, manufacturer,
    // digest, designation, diameter, length, delay.
    const blocks = [...xml.matchAll(/<motor configid="[^"]+">[\s\S]*?<\/motor>/g)].map((m) => m[0]);
    expect(blocks).toHaveLength(2);
    for (const b of blocks) {
      const order = [...b.matchAll(/<(type|manufacturer|digest|designation|diameter|length|delay)>/g)]
        .map((m) => m[1]);
      expect(order).toEqual(['type', 'manufacturer', 'digest', 'designation', 'diameter', 'length', 'delay']);
    }
    const back = importOrk(xml);
    expect(firstMountMotor(back)).toMatchObject({
      designation: 'HP-K535W', manufacturer: 'AeroTech',
      motorType: 'single', digest: '74451a159ce1001a76d319ed0d9a6f9a', delay: 14,
    });
    const reload = Object.values(back.configs.find((c) => !c.isDefault)!.motors)[0]!;
    expect(reload).toMatchObject({
      designation: 'M1500G', manufacturer: 'AeroTech',
      motorType: 'reload', digest: '233f8744136b12e764b86fe4430e11e7',
    });
  });

  it('omits type/manufacturer/digest when unknown — never "custom", never a minted "single"', () => {
    // A mfr-less file reads back manufacturer 'unknown' (our reader's
    // sentinel) — the writer must OMIT it: null skips the desktop's
    // description filter, while 'custom'/'unknown' fails every match.
    const BARE = `<openrocket version="1.10" creator="OpenRocket 24.12"><rocket>
      <name>Bare</name><subcomponents><stage><name>S</name><subcomponents>
      <bodytube><name>B</name><length>0.3</length><thickness>0.0005</thickness><radius>0.012</radius>
        <motormount><ignitionevent>automatic</ignitionevent>
          <motor configid="x"><designation>X100</designation>
            <diameter>0.024</diameter><length>0.07</length><delay>5.0</delay></motor>
        </motormount>
      </bodytube></subcomponents></stage></subcomponents></rocket></openrocket>`;
    const orig = importOrk(BARE);
    expect(firstMountMotor(orig)?.digest).toBeUndefined();
    expect(firstMountMotor(orig)?.motorType).toBeUndefined();
    const xml = exportOrk({
      name: orig.name, tree: orig.tree, motors: mapMotors(orig.motors),
    });
    const mount = xml.match(/<motormount>[\s\S]*?<\/motormount>/)![0];
    expect(mount).not.toContain('<type>');
    expect(mount).not.toContain('<manufacturer>');
    expect(mount).not.toContain('<digest>');
    expect(mount).not.toContain('custom');
    expect(mount).toContain('<designation>X100</designation>');
  });

  it('plugged (Infinity) still writes <delay>none</delay> alongside the identity fields', () => {
    const orig = importOrk(golden('lemiv-motors.ork'));
    const ref = firstMountMotor(orig)!;
    const xml = exportOrk({
      name: 'P', tree: orig.tree,
      motors: { [ref.mountId!]: { ...toExport(ref), delay: Infinity } },
    });
    expect(xml).toContain('<delay>none</delay>');
    const back = importOrk(xml);
    expect(firstMountMotor(back)?.delay).toBe(Infinity);
    expect(firstMountMotor(back)?.digest).toBe('74451a159ce1001a76d319ed0d9a6f9a');
  });

  it('captures <digest> only from format 1.4+ files — a 1.3 digest is the old algorithm', () => {
    // The desktop only honours digests from files saved at format 1.4 on
    // (the algorithm changed there). Carrying a 1.2/1.3 digest into our
    // version="1.10" wrapper would make the desktop trust a digest it would
    // itself have ignored → spurious "differing thrust curve" warnings.
    // NOTE the trap the parse must dodge: Number("1.10") is 1.1 < 1.4.
    const withVersion = (v: string) => `<openrocket version="${v}" creator="OpenRocket"><rocket>
      <name>V</name><subcomponents><stage><name>S</name><subcomponents>
      <bodytube><name>B</name><length>0.3</length><thickness>0.0005</thickness><radius>0.012</radius>
        <motormount><ignitionevent>automatic</ignitionevent>
          <motor configid="x"><type>single</type><manufacturer>AeroTech</manufacturer>
            <digest>74451a159ce1001a76d319ed0d9a6f9a</digest>
            <designation>HP-K535W</designation>
            <diameter>0.054</diameter><length>0.404</length><delay>14.0</delay></motor>
        </motormount>
      </bodytube></subcomponents></stage></subcomponents></rocket></openrocket>`;
    const old = firstMountMotor(importOrk(withVersion('1.3')))!;
    expect(old.digest).toBeUndefined();
    // <type>/<manufacturer> are version-independent — still captured.
    expect(old.motorType).toBe('single');
    expect(old.manufacturer).toBe('AeroTech');
    const modern = firstMountMotor(importOrk(withVersion('1.10')))!;
    expect(modern.digest).toBe('74451a159ce1001a76d319ed0d9a6f9a');
  });

  it('EX motor with the "EX" sentinel manufacturer exports with <manufacturer> omitted', () => {
    // orkExportMotors.toOrkMotor resolves an EX motor's real manufacturer from
    // the local library; an .rse with no mfg attribute stores the 'EX' display
    // badge, which toOrkMotor maps to undefined at the export boundary — the
    // desktop has no manufacturer literally named EX, and omission lets its
    // designation-only description match still find the motor.
    const orig = importOrk(golden('lemiv-motors.ork'));
    const ref = firstMountMotor(orig)!;
    const xml = exportOrk({
      name: 'EX', tree: orig.tree,
      motors: {
        [ref.mountId!]: {
          designation: 'K550-EX', manufacturer: undefined,
          diameter: 0.054, length: 0.404, delay: 10,
        },
      },
    });
    const mount = xml.match(/<motormount>[\s\S]*?<\/motormount>/)![0];
    expect(mount).not.toContain('<manufacturer>');
    expect(mount).toContain('<designation>K550-EX</designation>');
  });
});

describe('.ork mass-component type round trip', () => {
  const ALTIMETER = `<openrocket version="1.10" creator="OpenRocket 24.12"><rocket>
    <name>Alt</name><subcomponents><stage><name>S</name><subcomponents>
      <bodytube><name>B</name><length>0.3</length><thickness>0.0005</thickness><radius>0.012</radius>
        <subcomponents>
          <masscomponent><name>Alt1</name><packedlength>0.02</packedlength>
            <packedradius>0.005</packedradius><mass>0.02</mass>
            <masscomponenttype>altimeter</masscomponenttype></masscomponent>
        </subcomponents>
      </bodytube>
    </subcomponents></stage></subcomponents></rocket></openrocket>`;

  it('preserves a non-default masscomponenttype through import and export', () => {
    const result = importOrk(ALTIMETER);
    const mc = flatten(result.tree.components).find((c) => c.type === 'masscomponent')!;
    expect(mc['massComponentType']).toBe('altimeter');
    const xml = exportOrk({ name: result.name, tree: result.tree });
    expect(xml).toContain('<masscomponenttype>altimeter</masscomponenttype>');
    const back = importOrk(xml);
    const mc2 = flatten(back.tree.components).find((c) => c.type === 'masscomponent')!;
    expect(mc2['massComponentType']).toBe('altimeter');
  });

  it('defaults to masscomponent when the node carries no type', () => {
    const tree = {
      name: 'M',
      components: [{
        type: 'stage' as const, name: 'S',
        children: [{
          type: 'bodytube' as const, length: 0.3, outerRadius: 0.012, thickness: 0.0005,
          children: [{ type: 'masscomponent' as const, mass: 0.05 }],
        }],
      }],
    };
    const xml = exportOrk({ name: 'M', tree });
    expect(xml).toContain('<masscomponenttype>masscomponent</masscomponenttype>');
    // The default is NOT stored on the node (sparse, like finish/crosssection).
    const mc = flatten(importOrk(xml).tree.components).find((c) => c.type === 'masscomponent')!;
    expect(mc['massComponentType']).toBeUndefined();
  });
});

describe('.ork transition shapeclipped preserve-through', () => {
  const CLIPPED_OFF = `<openrocket version="1.10" creator="OpenRocket 24.12"><rocket>
    <name>Clip</name><subcomponents><stage><name>S</name><subcomponents>
      <bodytube><name>B</name><length>0.3</length><thickness>0.0005</thickness><radius>0.012</radius></bodytube>
      <transition><name>T</name><length>0.05</length><thickness>0.002</thickness>
        <shape>haack</shape><shapeclipped>false</shapeclipped><shapeparameter>0.0</shapeparameter>
        <foreradius>0.012</foreradius><aftradius>0.009</aftradius></transition>
    </subcomponents></stage></subcomponents></rocket></openrocket>`;

  it('preserves an explicit shapeclipped=false on a clippable shape', () => {
    const result = importOrk(CLIPPED_OFF);
    const tr = flatten(result.tree.components).find((c) => c.type === 'transition')!;
    expect(tr['clipped']).toBe(false);
    const xml = exportOrk({ name: result.name, tree: result.tree });
    expect(xml).toContain('<shapeclipped>false</shapeclipped>');
    const back = importOrk(xml);
    expect(flatten(back.tree.components).find((c) => c.type === 'transition')!['clipped']).toBe(false);
  });

  it('omits shapeclipped for non-clippable shapes, like the desktop saver', () => {
    const tree = {
      name: 'NC',
      components: [{
        type: 'stage' as const, name: 'S',
        children: [
          { type: 'bodytube' as const, length: 0.3, outerRadius: 0.012, thickness: 0.0005 },
          { type: 'transition' as const, length: 0.05, thickness: 0.002, shape: 'conical', foreRadius: 0.012, aftRadius: 0.009 },
        ],
      }],
    };
    const xml = exportOrk({ name: 'NC', tree });
    const trXml = xml.match(/<transition>[\s\S]*?<\/transition>/)![0];
    expect(trXml).not.toContain('<shapeclipped>');
    // Round trip: no clipped field is invented on the way back in.
    const tr = flatten(importOrk(xml).tree.components).find((c) => c.type === 'transition')!;
    expect(tr['clipped']).toBeUndefined();
  });

  it('writes the kernel default (clipped) for a clippable shape with no field', () => {
    const tree = {
      name: 'CD',
      components: [{
        type: 'stage' as const, name: 'S',
        children: [
          { type: 'bodytube' as const, length: 0.3, outerRadius: 0.012, thickness: 0.0005 },
          { type: 'transition' as const, length: 0.05, thickness: 0.002, shape: 'haack', foreRadius: 0.012, aftRadius: 0.009 },
        ],
      }],
    };
    const xml = exportOrk({ name: 'CD', tree });
    const trXml = xml.match(/<transition>[\s\S]*?<\/transition>/)![0];
    expect(trXml).toContain('<shapeclipped>true</shapeclipped>');
  });
});

/**
 * Stage-level overrides (beta thread, 2026-08-22). Desktop OpenRocket writes
 * <overridemass> straight under <stage> for the very common "I weighed the
 * whole rocket" case — atestani's posted LEM-M2B.ork does exactly that, and we
 * imported 8.9 % heavy with the CG 31 mm aft because the stage builder never
 * read them. The export side never wrote them either, so once the kernel
 * honoured stage overrides, one typed in the app was applied to the simulation
 * and then thrown away on Save.
 */
describe('.ork stage-level overrides', () => {
  const staged = (inner: string) => `<openrocket version="1.10" creator="OpenRocket 24.12"><rocket>
    <name>S</name><subcomponents><stage><name>Stage</name>
      ${inner}
      <subcomponents>
        <bodytube><name>B</name><length>0.3</length><thickness>0.0005</thickness><radius>0.012</radius></bodytube>
      </subcomponents></stage></subcomponents></rocket></openrocket>`;

  it('reads mass, CG and Cd overrides and their subcomponent flags off <stage>', () => {
    const st = importOrk(staged(`
      <overridemass>0.67471864978</overridemass>
      <overridesubcomponentsmass>true</overridesubcomponentsmass>
      <overridecg>0.5588</overridecg>
      <overridesubcomponentscg>true</overridesubcomponentscg>
      <overridecd>0.45</overridecd>
      <overridesubcomponentscd>false</overridesubcomponentscd>`)).tree.components[0]!;

    expect(st.type).toBe('stage');
    expect(st['overrideMass']).toBeCloseTo(0.67471864978, 12);
    expect(st['overrideSubcomponentsMass']).toBe(true);
    expect(st['overrideCGX']).toBeCloseTo(0.5588, 12);
    expect(st['overrideSubcomponentsCG']).toBe(true);
    expect(st['overrideCD']).toBeCloseTo(0.45, 12);
    expect(st['overrideSubcomponentsCD']).toBeUndefined();
    // The stage keeps its own name — reading overrides must not run base().
    expect(st.name).toBe('Stage');
  });

  it('honours the legacy single <overridesubcomponents> flag on a stage', () => {
    const st = importOrk(staged(`
      <overridemass>1.5</overridemass>
      <overridesubcomponents>true</overridesubcomponents>`)).tree.components[0]!;
    expect(st['overrideSubcomponentsMass']).toBe(true);
    expect(st['overrideSubcomponentsCG']).toBe(true);
    expect(st['overrideSubcomponentsCD']).toBe(true);
  });

  it('writes them back, so a whole-rocket Cd survives Save and reopen', () => {
    const tree = {
      name: 'S',
      components: [{
        type: 'stage' as const,
        name: 'Sustainer',
        overrideCD: 0.45,
        overrideSubcomponentsCD: true,
        overrideMass: 2.5,
        overrideSubcomponentsMass: true,
        children: [{ type: 'bodytube' as const, length: 0.3, outerRadius: 0.012, thickness: 0.0005 }],
      }],
    };
    const xml = exportOrk({ name: 'S', tree });
    expect(xml).toContain('<overridecd>0.45</overridecd>');
    expect(xml).toContain('<overridesubcomponentscd>true</overridesubcomponentscd>');

    const back = importOrk(xml).tree.components[0]!;
    expect(back['overrideCD']).toBeCloseTo(0.45, 12);
    expect(back['overrideSubcomponentsCD']).toBe(true);
    expect(back['overrideMass']).toBeCloseTo(2.5, 12);
    expect(back['overrideSubcomponentsMass']).toBe(true);
  });

  it('emits nothing for a stage with no overrides (plain designs round-trip unchanged)', () => {
    const xml = exportOrk({
      name: 'P',
      tree: {
        name: 'P',
        components: [{
          type: 'stage' as const, name: 'Sustainer',
          children: [{ type: 'bodytube' as const, length: 0.3, outerRadius: 0.012, thickness: 0.0005 }],
        }],
      },
    });
    const stageBlock = /<stage>[\s\S]*?<subcomponents>/.exec(xml)![0];
    expect(stageBlock).not.toContain('<overridemass>');
    expect(stageBlock).not.toContain('<overridecg>');
    expect(stageBlock).not.toContain('<overridecd>');
  });
});

/**
 * Explicit ring / coupler / bulkhead / engine-block radii (beta thread,
 * 2026-08-22). We read neither `<outerradius>` nor `<innerradius>` on these and
 * wrote `auto` back unconditionally, so the author's hand-set dimensions were
 * replaced by our automatic ones at import and destroyed in their own file at
 * Save. On CT-Concep98-External-Fincan.ork that was 77 g of dry mass and 8 mm
 * of CG.
 */
describe('.ork ring and coupler radii', () => {
  const withRings = (rings: string) => `<openrocket version="1.10" creator="OpenRocket 24.12"><rocket>
    <name>R</name><subcomponents><stage><name>S</name><subcomponents>
      <bodytube><name>B</name><length>0.3</length><thickness>0.00127</thickness><radius>0.0508</radius>
        <subcomponents>${rings}</subcomponents>
      </bodytube></subcomponents></stage></subcomponents></rocket></openrocket>`;

  const find = (xml: string, type: string) =>
    flatten(importOrk(xml).tree.components).find((c) => c.type === type)!;

  it('reads an explicit outer radius on all four types', () => {
    const xml = withRings(`
      <tubecoupler><name>TC</name><length>0.2</length><thickness>0.00089</thickness>
        <outerradius>0.04953</outerradius></tubecoupler>
      <bulkhead><name>BH</name><length>0.004775</length>
        <outerradius>0.048641</outerradius></bulkhead>
      <engineblock><name>EB</name><length>0.005</length><thickness>0.001</thickness>
        <outerradius>0.0185</outerradius></engineblock>
      <centeringring><name>CR</name><length>0.0127</length>
        <outerradius>0.050927</outerradius><innerradius>0.0397</innerradius></centeringring>`);
    expect(find(xml, 'tubecoupler')['outerRadius']).toBeCloseTo(0.04953, 9);
    expect(find(xml, 'bulkhead')['outerRadius']).toBeCloseTo(0.048641, 9);
    expect(find(xml, 'engineblock')['outerRadius']).toBeCloseTo(0.0185, 9);
    expect(find(xml, 'centeringring')['outerRadius']).toBeCloseTo(0.050927, 9);
    expect(find(xml, 'centeringring')['innerRadius']).toBeCloseTo(0.0397, 9);
  });

  it('leaves a bare `auto` automatic instead of turning it into a number', () => {
    const xml = withRings(`
      <centeringring><name>CR</name><length>0.0127</length>
        <outerradius>0.050927</outerradius><innerradius>auto</innerradius></centeringring>`);
    const cr = find(xml, 'centeringring');
    expect(cr['outerRadius']).toBeCloseTo(0.050927, 9);
    expect(cr['innerRadius']).toBeUndefined();
  });

  it('writes the numbers back rather than overwriting them with `auto`', () => {
    const xml = withRings(`
      <centeringring><name>CR</name><length>0.0127</length>
        <outerradius>0.050927</outerradius><innerradius>0.0397</innerradius></centeringring>`);
    const out = exportOrk({ name: 'R', tree: importOrk(xml).tree });
    expect(out).toContain('<outerradius>0.050927</outerradius>');
    expect(out).toContain('<innerradius>0.0397</innerradius>');
    const cr = find(out, 'centeringring');
    expect(cr['outerRadius']).toBeCloseTo(0.050927, 9);
    expect(cr['innerRadius']).toBeCloseTo(0.0397, 9);
  });

  it('still writes `auto` when the design has no explicit radius', () => {
    const out = exportOrk({
      name: 'R',
      tree: {
        name: 'R',
        components: [{
          type: 'stage' as const, name: 'S',
          children: [{
            type: 'bodytube' as const, length: 0.3, outerRadius: 0.0508, thickness: 0.00127,
            children: [{ type: 'centeringring' as const, length: 0.0127 }],
          }],
        }],
      },
    });
    expect(out).toContain('<outerradius>auto</outerradius>');
    expect(out).toContain('<innerradius>auto</innerradius>');
  });

  /**
   * The other half of the same story, and the one the audit row records: the
   * `<thickness>` has always survived the file, and it still bought nothing.
   * A ring whose `<outerradius>` is `auto` reached the kernel with no
   * radius, so ComponentFactory's PRE-attach setThickness clamped the wall to
   * clamp(t, 0, 0) = 0 and the part built at exactly 0 g — measured 12 of 44
   * couplers and engine blocks across the local .ork corpus, including
   * LEM-M2B.ork (653.4 g dry against 680.8 g). The walls are now applied AFTER
   * parent.addChild, so the automatic radius resolves first.
   *
   * Every expectation here is the ring formula against the fixture's own bore:
   * a 50.8 mm / 1.27 mm body tube, so 49.53 mm inside.
   */
  it('gives an `auto`-radius coupler and engine block their stated wall', async () => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    const { engineTree } = await import('../tree/treeModel.js');
    resetEngine();
    const xml = withRings(`
      <tubecoupler><name>TC</name><length>0.2</length><thickness>0.00089</thickness>
        <material type="bulk" density="680.0">Test</material>
        <outerradius>auto</outerradius></tubecoupler>
      <engineblock><name>EB</name><length>0.005</length><thickness>0.001</thickness>
        <material type="bulk" density="680.0">Test</material>
        <outerradius>auto</outerradius></engineblock>`);
    const tree = importOrk(xml).tree;
    const id = (type: string) => flatten(tree.components).find((c) => c.type === type)!.id!;
    const r = OrkRocket.buildTree(engineTree(tree));
    // pi*(0.04953^2 - 0.04864^2)*0.2*680 — a 4-inch coupler is 37.3 g, not 0.
    expect(r.componentInfo(id('tubecoupler')).mass).toBeCloseTo(0.037329964653184, 12);
    // pi*(0.04953^2 - 0.04853^2)*0.005*680.
    expect(r.componentInfo(id('engineblock')).mass).toBeCloseTo(0.001047419557077, 12);
  });

  it('gives an `auto`-radius centering ring its area', async () => {
    // The mirror fault, on the other setter: RadiusRingComponent.setInnerRadius
    // froze the automatic OUTER radius at the inner radius while the ring was
    // still parentless, so an explicit `<innerradius>` under an `auto`
    // `<outerradius>` produced a ring of no area at all.
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    const { engineTree } = await import('../tree/treeModel.js');
    resetEngine();
    const xml = withRings(`
      <centeringring><name>CR</name><length>0.0127</length>
        <material type="bulk" density="680.0">Test</material>
        <outerradius>auto</outerradius><innerradius>0.0397</innerradius></centeringring>`);
    const tree = importOrk(xml).tree;
    const cr = flatten(tree.components).find((c) => c.type === 'centeringring')!;
    expect(cr['outerRadius']).toBeUndefined(); // still automatic, as the file says
    const r = OrkRocket.buildTree(engineTree(tree));
    // pi*(0.04953^2 - 0.0397^2)*0.0127*680.
    expect(r.componentInfo(cr.id!).mass).toBeCloseTo(0.023797257896119, 12);
  });
});

describe('fin fillet epoxy counts toward mass, so the old honesty note is gone', () => {
  // Before the fillet bridge this reader pushed a note saying masses read light
  // against desktop OpenRocket. The kernel now counts fillet volume the way
  // desktop does (measured: 24.923 g on a 9.525 mm fillet, 3 fins, 40.6 mm body),
  // so the note would be a false alarm.
  const FILLETED = `<openrocket version="1.10" creator="OpenRocket 24.12"><rocket>
    <name>Filleted</name>
    <motorconfiguration configid="a1" default="true"><stage number="0" active="true"/></motorconfiguration>
    <subcomponents><stage><name>S</name><subcomponents>
      <nosecone><name>N</name><length>0.07</length><thickness>0.002</thickness>
        <shape>ogive</shape><aftradius>0.012</aftradius></nosecone>
      <bodytube><name>B</name><length>0.3</length><thickness>0.0005</thickness><radius>0.012</radius>
        <subcomponents>
          <trapezoidfinset><name>Fins</name><fincount>3</fincount>
            <rootchord>0.05</rootchord><tipchord>0.03</tipchord><sweeplength>0.02</sweeplength>
            <height>0.03</height><thickness>0.003</thickness>
            <filletradius>0.005</filletradius>
            <filletmaterial type="bulk" density="1730.0" group="Custom">Epoxy</filletmaterial>
          </trapezoidfinset>
        </subcomponents>
      </bodytube>
    </subcomponents></stage></subcomponents>
  </rocket></openrocket>`;

  it('says nothing about fillets on import', () => {
    expect(importOrk(FILLETED).notes.some((n) => n.includes('fillet'))).toBe(false);
  });

  it('still carries the fillet through to the tree for the kernel to use', () => {
    const fins = flatten(importOrk(FILLETED).tree.components).find((c) => c.type === 'trapezoidfinset')!;
    expect(fins['filletRadius']).toBeCloseTo(0.005, 12);
    expect(fins['filletDensity']).toBeCloseTo(1730, 9);
  });
});

describe('per-configuration stage separation', () => {
  /**
   * Separation is a per-flight-configuration setting, exactly like motors and
   * recovery deployment. A real posted design (LEM-IV) sets "never" on all
   * seven of its named configurations while the BARE tags under <stage> still
   * say desktop's default "ejection" — and the default configuration declares
   * no block of its own, so it inherits "ejection". Import baked the opened
   * configuration's value into the tree and switching configurations carried
   * motors and chutes but not separation, so every M motor with a 0 s delay
   * blew the stages apart at burnout and lost two thirds of the altitude.
   */
  const TWO_STAGE = `<openrocket version="1.10" creator="OpenRocket 24.12"><rocket>
    <name>SepCfg</name>
    <motorconfiguration configid="cfg-a" default="true"><stage number="0" active="true"/><stage number="1" active="true"/></motorconfiguration>
    <motorconfiguration configid="cfg-b"><stage number="0" active="true"/><stage number="1" active="true"/></motorconfiguration>
    <subcomponents>
      <stage><name>Sustainer</name><subcomponents>
        <nosecone><name>N</name><length>0.07</length><thickness>0.002</thickness>
          <shape>ogive</shape><aftradius>0.012</aftradius></nosecone>
      </subcomponents></stage>
      <stage><name>Booster</name>
        <separationevent>ejection</separationevent>
        <separationaltitude>200.0</separationaltitude>
        <separationdelay>0.0</separationdelay>
        <separationconfiguration configid="cfg-b">
          <separationevent>never</separationevent>
          <separationaltitude>200.0</separationaltitude>
          <separationdelay>0.0</separationdelay>
        </separationconfiguration>
        <subcomponents>
          <bodytube><name>B</name><length>0.3</length><thickness>0.0005</thickness><radius>0.012</radius></bodytube>
        </subcomponents>
      </stage>
    </subcomponents>
  </rocket></openrocket>`;

  it('keeps existing blank imported stage normalization before separation notes (baseline)', () => {
    const result = importOrk(TWO_STAGE.replace('<name>Booster</name>', '<name>   </name>'), { configId: 'cfg-b' });
    expect(result.tree.components[1]!.name).toBe('Booster 1');
    expect(result.notes.join('\n')).toContain('separation for Booster 1:');
    expect(result.notes.join('\n')).not.toContain('“   ”');
  });

  it('records every configuration’s separation, not just the opened one', () => {
    const r = importOrk(TWO_STAGE);
    const boosterId = r.tree.components[1]!.id!;
    const a = r.configs.find((c) => c.id === 'cfg-a')!;
    const b = r.configs.find((c) => c.id === 'cfg-b')!;
    // cfg-a declares no block: it inherits the bare desktop default.
    expect(a.separations[boosterId]).toBeUndefined();
    // cfg-b says never, and that must survive being opened on cfg-a.
    expect(b.separations[boosterId]?.separationEvent).toBe('never');
  });

  it('a save under one configuration keeps the OTHERS’ separation', () => {
    // The mirror of the recovery-deployment guarantee. The writer used to emit
    // the LIVE tree's separation into every <separationconfiguration>, so
    // saving while cfg-a was open rewrote cfg-b from "never" to "ejection" —
    // and a design whose whole point is that it does not come apart came back
    // separating at its motor's ejection charge.
    const openedA = importOrk(TWO_STAGE, { configId: 'cfg-a' });
    const xml = exportOrk({
      name: 'SepCfg', tree: openedA.tree, motors: {},
      configs: openedA.configs.map((c) => ({
        id: c.id, name: c.name, isDefault: c.isDefault, motors: {},
        deployments: c.deployments, separations: c.separations,
      })),
      activeConfigId: 'cfg-a',
    });
    expect(effective(importOrk(xml, { configId: 'cfg-b' })).components[1]!['separationEvent'])
      .toBe('never');
    // ...and cfg-a still flies the way it did.
    expect(importOrk(xml, { configId: 'cfg-a' }).tree.components[1]!['separationEvent'])
      .toBeUndefined();
  });

  it('keeps the default and resolves the OPENED configuration’s separation', () => {
    expect(importOrk(TWO_STAGE, { configId: 'cfg-b' }).tree.components[1]!['separationEvent']).toBeUndefined();
    expect(effective(importOrk(TWO_STAGE, { configId: 'cfg-b' })).components[1]!['separationEvent'])
      .toBe('never');
    // "ejection" is the kernel default, so cfg-a leaves the field unset.
    expect(importOrk(TWO_STAGE, { configId: 'cfg-a' }).tree.components[1]!['separationEvent'])
      .toBeUndefined();
  });
});

describe('the file’s simulation time step', () => {
  // Desktop writes <timestep> per simulation and flies it. We dropped it and
  // used the engine's own default, which is 0.06 m of apogee but 0.24 m/s of
  // the reported rod-exit velocity on a real design — enough to stop a tester
  // reproducing his own desktop numbers digit for digit.
  const withStep = (step: string) => `<openrocket version="1.10" creator="OpenRocket 24.12"><rocket>
    <name>Step</name>
    <motorconfiguration configid="a1" default="true"><stage number="0" active="true"/></motorconfiguration>
    <subcomponents><stage><name>S</name><subcomponents>
      <nosecone><name>N</name><length>0.07</length><thickness>0.002</thickness>
        <shape>ogive</shape><aftradius>0.012</aftradius></nosecone>
      <bodytube><name>B</name><length>0.3</length><thickness>0.0005</thickness><radius>0.012</radius></bodytube>
    </subcomponents></stage></subcomponents>
  </rocket>
  <simulations><simulation><conditions>
    <configid>a1</configid>
    <launchrodlength>2.1336</launchrodlength>
    ${step}
  </conditions></simulation></simulations></openrocket>`;

  it('is imported when the file states one', () => {
    expect(importOrk(withStep('<timestep>0.08</timestep>')).launch!.timeStepS).toBeCloseTo(0.08, 12);
  });

  // A step FINER than OpenRocket's own 0.05 default costs multiples of the run
  // time for a difference nobody can read: on the file this came from, 0.01 vs
  // 0.05 moves apogee by 0.020 % and maxMach by 0.015 %. The file's step is a
  // ceiling on an adaptive step, not the step itself. Clamp it, and say so —
  // silently flying 0.01 is what made one beta tester's flights take 40 s.
  it('is clamped up to the engine default when the file asks for something finer', () => {
    const res = importOrk(withStep('<timestep>0.01</timestep>'));
    expect(res.launch!.timeStepS).toBeCloseTo(MIN_IMPORTED_TIME_STEP_S, 12);
    expect(res.notes.join(' ')).toMatch(/0\.01 s time step/);
    expect(res.notes.join(' ')).toMatch(/Launch panel/);
  });

  it('says nothing when the file’s step needs no clamping', () => {
    expect(importOrk(withStep('<timestep>0.05</timestep>')).notes.join(' ')).not.toMatch(/time step/);
  });

  it.each([false, true])('S7b-b3 caps a 60 s time step and discloses it (own file: %s)', own => {
    const foreign = withStep('<timestep>60</timestep>');
    const result = importOrk(own ? foreign.replace('creator="OpenRocket 24.12"', `creator="${ORK_CREATOR}"`) : foreign);
    expect(result.launch?.timeStepS).toBe(1);
    expect(result.notes.join(' ')).toMatch(/time step of 60 s.*set to 1 s/);
  });

  it.each(['0.9999999999995', '1.0000000000005', '1.000001'])('S7b-b3 describes a step near the ceiling (%s)', step => {
    const result = importOrk(withStep(`<timestep>${step}</timestep>`));
    const notices = result.noteTiers?.filter(n => n.kind === 'I24.timestep').map(n => n.text);
    expect(result.launch?.timeStepS).toBe(1);
    expect(notices).toEqual(step === '1.000001'
      ? [expect.stringMatching(/time step just above the 1 s maximum/)] : []);
  });

  // A design saved from here must reproduce the numbers this app showed —
  // including when it is opened in desktop OpenRocket. Before, the export
  // hard-coded 0.05 regardless of what was flown.
  // A step the user chose HERE must survive save-and-reopen. Clamping our own
  // file's value back up would silently undo their deliberate setting — the
  // whole point of exposing the field is that it is theirs to set.
  it('does NOT clamp a sub-default step in a file this app wrote', () => {
    const tree = { name: 'T', components: [{ type: 'bodytube', length: 0.3, outerRadius: 0.012,
      thickness: 0.001 } as ComponentNode] };
    const xml = exportOrk({ name: 'T', tree, launch: { ...DEFAULT_CONDITIONS, timeStepS: 0.02 } });
    expect(xml).toContain(`creator="${ORK_CREATOR}"`);
    const back = importOrk(xml);
    expect(back.launch!.timeStepS).toBeCloseTo(0.02, 12);
    expect(back.notes.join(' ')).not.toMatch(/time step/);
  });

  // Our creator stamp vouches for the setting's provenance, not the number
  // next to it: a shared file hand-edited to 0.0001 is ~270x the cost of the
  // default — the frozen-tab failure v0.071 shipped to fix — and the panel
  // field can neither display it (it rounds to "0") nor take it back. The
  // panel's own floor holds even for files we wrote.
  it('floors a below-panel-floor step even in a file stamped with our creator', () => {
    const ours = withStep('<timestep>0.0001</timestep>')
      .replace('creator="OpenRocket 24.12"', `creator="${ORK_CREATOR}"`);
    const r = importOrk(ours);
    expect(r.launch!.timeStepS).toBeCloseTo(PANEL_TIME_STEP_FLOOR_S, 12);
    expect(r.notes.join(' ')).toMatch(/0\.0001 s time step/);
    expect(r.notes.join(' ')).toContain('The browser’s Time step is set to 0.01 s');
  });

  // The clamp note used to say "You can set it back to 0.005 s" — but the
  // panel field rejects anything under its 0.01 floor, so the note promised
  // an action the app refuses. Below the floor, tell the truth instead.
  it('does not promise a foreign sub-floor step back — the panel cannot take it', () => {
    const r = importOrk(withStep('<timestep>0.005</timestep>'));
    expect(r.launch!.timeStepS).toBeCloseTo(MIN_IMPORTED_TIME_STEP_S, 12);
    const joined = r.notes.join(' ');
    expect(joined).toMatch(/0\.005 s time step/);
    expect(joined).not.toMatch(/set it back/);
    // Two limits apply to a foreign sub-floor file — the panel's 0.01 minimum
    // and the 0.05 an import starts at — and naming only the first left the
    // flown 0.05 in the same sentence with nothing to explain it.
    expect(joined).toMatch(/minimum of the Time step field/);
    expect(joined).toContain('The browser’s Time step is set to 0.05 s instead, the step an imported design starts at');
  });

  // <timestep> is a raw double: 0.037000000000000005 is a representable value
  // one ULP off 0.037, and interpolating it verbatim printed the bits at the
  // user. The note quotes the number the author meant.
  it('quotes the step as a human number, not the raw double', () => {
    const joined = importOrk(withStep('<timestep>0.037000000000000005</timestep>')).notes.join(' ');
    expect(joined).toContain('0.037 s');
    expect(joined).not.toContain('0.037000000000000005');
  });

  it('still clamps the same value in a file OpenRocket wrote', () => {
    const foreign = withStep('<timestep>0.02</timestep>');
    expect(foreign).toMatch(/creator="OpenRocket/);
    const r = importOrk(foreign);
    expect(r.launch!.timeStepS).toBeCloseTo(MIN_IMPORTED_TIME_STEP_S, 12);
    expect(r.notes.join(' ')).toMatch(/0\.02 s time step/);
  });

  it('exports the step that was actually flown, not a hard-coded default', () => {
    const tree = { name: 'T', components: [{ type: 'bodytube', length: 0.3, outerRadius: 0.012,
      thickness: 0.001 } as ComponentNode] };
    const fine = exportOrk({ name: 'T', tree, launch: { ...DEFAULT_CONDITIONS, timeStepS: 0.02 } });
    expect(fine).toContain('<timestep>0.02</timestep>');
    const blank = exportOrk({ name: 'T', tree, launch: DEFAULT_CONDITIONS });
    expect(blank).toContain(`<timestep>${MIN_IMPORTED_TIME_STEP_S}</timestep>`);
  });

  it('is absent when the file states none, so the engine default applies', () => {
    expect(importOrk(withStep('')).launch!.timeStepS).toBeUndefined();
  });

  it('ignores a nonsensical value rather than flying it', () => {
    expect(importOrk(withStep('<timestep>0</timestep>')).launch!.timeStepS).toBeUndefined();
    expect(importOrk(withStep('<timestep>-1</timestep>')).launch!.timeStepS).toBeUndefined();
  });
});

/**
 * The protuberance component (§7.5e) rides the .ork as an extension element,
 * the same contract `<fairing>` has had since v0.034: our reader round-trips
 * it, desktop OpenRocket warns about the unknown element and skips it.
 */
describe('.ork round-trip of the protuberance extension element', () => {
  const design = (kids: ComponentNode[]) => ({
    name: 'Prot',
    components: [{
      type: 'bodytube', id: 'b1', length: 0.4, outerRadius: 0.02, thickness: 0.001,
      children: kids,
    } as ComponentNode],
  });

  it('round-trips every field, angles in radians', () => {
    const tree = design([{
      type: 'protuberance', id: 'p1', name: 'Cable tunnel',
      dragClass: 'plate', width: 0.03, height: 0.012, length: 0.25,
      count: 3, plateAngle: Math.PI / 6, mass: 0.045,
      position: { method: 'top', offset: 0.05 },
    } as unknown as ComponentNode]);
    const xml = exportOrk({ name: 'Prot', tree });
    const back = importOrk(xml);
    const p = flatten(back.tree.components).find((c) => (c.type as string) === 'protuberance')!;
    expect(p.name).toBe('Cable tunnel');
    expect(p['dragClass']).toBe('plate');
    expect(p['width']).toBeCloseTo(0.03, 12);
    expect(p['height']).toBeCloseTo(0.012, 12);
    expect(p['length']).toBeCloseTo(0.25, 12);
    expect(p['count']).toBe(3);
    expect(p['plateAngle']).toBeCloseTo(Math.PI / 6, 12); // RADIANS, not degrees
    expect(p['mass']).toBeCloseTo(0.045, 12);
    expect(p.position?.method).toBe('top');
    expect(p.position?.offset).toBeCloseTo(0.05, 12);
    // Only when set: an unused Cd escape hatch writes no element at all.
    expect(p['cdFrontal']).toBeUndefined();
  });

  it('carries an explicit frontal Cd only when one was typed', () => {
    const tree = design([{
      type: 'protuberance', id: 'p1', dragClass: 'streamlined',
      width: 0.02, height: 0.01, length: 0.06, count: 1, mass: 0, cdFrontal: 0.37,
    } as unknown as ComponentNode]);
    const xml = exportOrk({ name: 'Prot', tree });
    expect(xml).toContain('<cdfrontal>0.37</cdfrontal>');
    const p = flatten(importOrk(xml).tree.components)
      .find((c) => (c.type as string) === 'protuberance')!;
    expect(p['cdFrontal']).toBeCloseTo(0.37, 12);
  });

  it('reads a hand-mangled element defensively instead of poisoning the design CD', () => {
    // Everything here is junk a hand-edited (or truncated) file could carry.
    // A NaN width or a negative count would reach the drag model as a NaN CD
    // and take the WHOLE rocket's drag with it, not just this component's.
    const xml = `<openrocket version="1.10" creator="x"><rocket><name>P</name>
      <subcomponents><stage><name>S</name><subcomponents>
        <bodytube><name>B</name><length>0.3</length><thickness>0.001</thickness><radius>0.02</radius>
          <subcomponents>
            <protuberance><name>Bad</name>
              <dragclass>wharrgarbl</dragclass>
              <width>not-a-number</width>
              <height>-0.5</height>
              <count>-4</count>
              <plateangle>99</plateangle>
              <cdfrontal>-2</cdfrontal>
            </protuberance>
          </subcomponents>
        </bodytube>
      </subcomponents></stage></subcomponents></rocket></openrocket>`;
    const p = flatten(importOrk(xml).tree.components)
      .find((c) => (c.type as string) === 'protuberance')!;
    expect(p['dragClass']).toBe('streamlinedbase'); // unknown class → the default
    expect(p['width']).toBeCloseTo(0.02, 12); // NaN → default
    expect(p['height']).toBeCloseTo(0.01, 12); // negative → default
    expect(p['count']).toBe(1); // negative → 1
    expect(p['plateAngle']).toBeCloseTo(Math.PI / 4, 12); // invalid → default
    expect(p['cdFrontal']).toBeUndefined(); // negative → not an override at all
  });

  it('leaves designs without one byte-identical to before the feature', () => {
    const tree = design([{
      type: 'trapezoidfinset', id: 'f1', finCount: 3, rootChord: 0.05,
      tipChord: 0.03, sweep: 0.02, height: 0.03, thickness: 0.003,
    } as ComponentNode]);
    expect(exportOrk({ name: 'Prot', tree })).not.toContain('protuberance');
  });
});

/**
 * The automatic-radius importer bug, found 2026-08-25 while running the TRF
 * corpus through the engine (`docs/research/trf-sim-disagreements-2026-08-25.md`
 * §6).
 *
 * OpenRocket 15.03 writes an automatic dimension as a BARE `auto`; 23.09 and
 * later append the value it had just resolved. `num()`'s trailing-token parse
 * survives the second shape and silently takes the 12 mm fallback on the first,
 * so a 6.17-inch airframe imported as three pencil-thin tubes:
 *
 *   Comp_Rocket_V4.ork          CD @ M0.3  1.3550 -> 0.4674, apogee 6,699 -> 10,292 ft
 *                               (desktop OpenRocket stored 10,576 ft in that same file)
 *   Wildman Mach 2 this one.ork CD @ M0.3  1.7929 -> 0.4803, CP 42.16 -> 37.05 in
 *
 * Both are 15.03-era files, which is exactly what a long-standing builder has in
 * their archive. Measured against kernel artifact orkengine.mjs md5
 * bc0c742d0343d36a83e0a213f3159da7.
 */
describe('.ork automatic radii (bare `auto`, OpenRocket 15.03)', () => {
  const parse = (name: string) => {
    const r = importOrk(golden(name));
    return { r, parts: flatten(r.tree.components) };
  };
  const by = (parts: ComponentNode[], nm: string) => parts.find((c) => c.name === nm)!;

  it('resolves a body tube forwards, to the nose cone it sits behind', () => {
    // Comp_Rocket_V4's shape: three chained automatic tubes behind an explicit
    // 0.078359 m nose base. Read as 12 mm they carried 2.9x the drag.
    //
    // The WHOLE chain takes the nose radius, tubes 2 and 3 included — that is
    // 24.12, not a liberty taken here. `38mm Min.ork` in the same corpus was
    // written by OpenRocket 23.09 from exactly this shape (nose aftradius
    // 0.02032, then three chained automatic tubes) and 23.09 saved
    // `auto 0.02032` on all three, not `auto 0.025` on the last two.
    // makeAutoRadii's docblock has the mechanism.
    const { parts } = parse('auto-radius-15.03.ork');
    for (const nm of ['Payload Tube', 'SwitchBand / Ebay Assembly', 'Recovery Tube']) {
      expect(by(parts, nm)['outerRadius'], nm).toBeCloseTo(0.078359, 12);
    }
    // ...and the tube that stated its own radius is untouched.
    expect(by(parts, 'Lower Body Tube')['outerRadius']).toBeCloseTo(0.078359, 12);
  });

  it('resolves a nose cone base radius backwards, past an automatic tube', () => {
    // "Wildman Mach 2 this one.ork": <aftradius>auto</aftradius> on the nose,
    // then an automatic tube, then the Switch Band's stated 0.0282448 m. The
    // nose has to chain THROUGH the automatic tube to reach it — the same walk
    // BodyTube.getRearAutoRadius does.
    const { parts } = parse('auto-radius-nose-15.03.ork');
    expect(by(parts, 'Nose cone')['aftRadius']).toBeCloseTo(0.0282448, 12);
    expect(by(parts, 'NC Straight Wall (integral)')['outerRadius']).toBeCloseTo(0.0282448, 12);
    expect(by(parts, 'Switch Band')['outerRadius']).toBeCloseTo(0.0282448, 12);
    expect(by(parts, 'Airframe')['outerRadius']).toBeCloseTo(0.0282448, 12);
  });

  it('resolves a transition fore radius across the stage boundary', () => {
    // The kernel already got this one right (an absent foreRadius becomes
    // setForeRadiusAutomatic(true)), so the value must not MOVE — but it has to
    // exist, because the schematic, the 3D mesh and the property panel all fall
    // back to a hard 12 mm for a missing radius, and a 2.2-inch transition
    // would draw as a stub (findings-2026-08-22-import-fidelity.md item 6).
    const { parts } = parse('auto-radius-nose-15.03.ork');
    const t = by(parts, 'Transition');
    expect(t['foreRadius']).toBeCloseTo(0.0282448, 12); // last tube of stage 1
    expect(t['aftRadius']).toBeCloseTo(0.039878, 12); // stated, untouched
  });

  it('resolves a mass object packed radius to the cavity it sits in', () => {
    // MassObject.getMaxParentRadius(): a body-tube parent gives its INNER
    // radius. 0.078359 outer - 0.002159 wall.
    const { parts } = parse('auto-radius-15.03.ork');
    expect(by(parts, 'Recovery Hardware')['radius']).toBeCloseTo(0.0762, 12);
  });

  it('leaves the automatic shapes the kernel already handles alone', () => {
    // Rings, tube couplers, bulkheads, engine blocks, tube fins and a recovery
    // device's Cd all have a set...Automatic path in ComponentFactory. Turning
    // those into numbers here would FREEZE a dimension the desktop keeps live.
    const { parts } = parse('auto-radius-15.03.ork');
    const ring = by(parts, 'Motor Ring');
    expect(ring['outerRadius']).toBeUndefined();
    expect(ring['innerRadius']).toBeUndefined();
    expect(by(parts, 'Airframe Main')['cd']).toBeUndefined();
  });

  it('says so in a note, naming the components and the diameter it inferred', () => {
    const { r } = parse('auto-radius-15.03.ork');
    const note = r.notes.find((n) => n.includes('automatic diameter'));
    expect(note).toBeDefined();
    expect(note).toContain('Payload Tube');
    expect(note).toContain('Recovery Hardware');
    expect(note).toContain('156.718 mm (6.17 in)'); // 2 x 0.078359 m
    expect(note).toContain('OpenRocket 15.03');
  });

  it('keeps `auto <lastvalue>` on the value the desktop resolved', () => {
    // 23.09+ shape. The trailing token IS the number desktop had just computed,
    // so trusting it reproduces the desktop exactly — and keeps every modern
    // file importing bit-identically to before any of this existed.
    const xml = `<openrocket version="1.10" creator="OpenRocket 24.12"><rocket>
      <name>Modern</name><subcomponents><stage><name>S</name><subcomponents>
        <nosecone><name>N</name><length>0.3</length><thickness>0.001</thickness>
          <shape>ogive</shape><aftradius>auto 0.0508</aftradius></nosecone>
        <bodytube><name>B</name><length>0.9</length><thickness>0.00127</thickness>
          <radius>auto 0.0508</radius></bodytube>
      </subcomponents></stage></subcomponents></rocket></openrocket>`;
    const r = importOrk(xml);
    const parts = flatten(r.tree.components);
    expect(by(parts, 'N')['aftRadius']).toBeCloseTo(0.0508, 12);
    expect(by(parts, 'B')['outerRadius']).toBeCloseTo(0.0508, 12);
    // Nothing was inferred, so nothing is claimed.
    expect(r.notes.some((n) => n.includes('automatic diameter'))).toBe(false);
  });

  const legacyRadiusDesign = (creator: string | null, parts: string) =>
    `<openrocket version="1.8"${creator === null ? '' : ` creator="${creator}"`}><rocket>
      <name>Automatic Size</name><subcomponents><stage><name>S</name><subcomponents>
        ${parts}
      </subcomponents></stage></subcomponents></rocket></openrocket>`;
  const radiusReplacement = (notes: readonly string[]) => notes.find(note => note.includes('stored manual diameters'));

  it.each(['OpenRocket 23.09', 'OpenRocket 24.12'])('uses the stored automatic radius to size a packed object (%s)', creator => {
    const r = importOrk(legacyRadiusDesign(creator, `
      <bodytube><radius>auto 0.0508</radius><thickness>0.002</thickness><subcomponents>
        <masscomponent><name>Payload</name><packedradius>auto</packedradius></masscomponent>
      </subcomponents></bodytube>`));
    expect(by(flatten(r.tree.components), 'Payload')['radius']).toBeCloseTo(0.0488, 12);
  });

  it.each([
    ['OpenRocket 22.02', true], ['OpenRocket 22.02.1', true], ['OpenRocket 22.02.beta.01', true],
    ['OpenRocket 23.09', false], ['OpenRocket 15.03', false],
    ['OpenRocket 22.020', false], ['MMRocket Sim', false], [null, false],
  ] as const)('sizes a chain of numbered automatic tubes according to its creator (%s)', (creator, legacy) => {
    const r = importOrk(legacyRadiusDesign(creator, `
      <nosecone><name>Nose</name><aftradius>0.013868</aftradius><aftradius>auto unreadable</aftradius></nosecone>
      <bodytube><name>Front Tube</name><radius>auto 0.025</radius></bodytube>
      <bodytube><name>Rear Tube</name><radius>auto 0.025</radius><radius>auto unreadable</radius></bodytube>
      <bodytube><name>Explicit</name><radius>0.019</radius></bodytube>`));
    const parts = flatten(r.tree.components);
    expect(by(parts, 'Front Tube')['outerRadius']).toBe(legacy ? 0.013868 : 0.025);
    expect(by(parts, 'Rear Tube')['outerRadius']).toBe(legacy ? 0.013868 : 0.025);
    expect(by(parts, 'Explicit')['outerRadius']).toBe(0.019);
    const note = radiusReplacement(r.notes);
    if (legacy) expect(note).toContain('27.736 mm (1.092 in) for Front Tube, Rear Tube');
    else expect(note).toBeUndefined();
  });

  it('resolves a 22.02 transition at both ends and the base of a nose and tail cone', () => {
    const r = importOrk(legacyRadiusDesign('OpenRocket 22.02', `
      <nosecone><name>Nose</name><aftradius>auto 0.025</aftradius></nosecone>
      <bodytube><name>Forward</name><radius>0.02</radius></bodytube>
      <transition><name>Reducer</name><foreradius>auto 0.025</foreradius><aftradius>auto 0.025</aftradius></transition>
      <bodytube><name>Rear</name><radius>0.015</radius></bodytube>
      <bodytube><name>Matching</name><radius>auto 0.015</radius></bodytube>
      <nosecone><name>Tail</name><isflipped>true</isflipped><aftradius>auto 0.025</aftradius></nosecone>`));
    const parts = flatten(r.tree.components);
    expect(by(parts, 'Nose')['aftRadius']).toBe(0.02);
    expect(by(parts, 'Reducer')).toMatchObject({ foreRadius: 0.02, aftRadius: 0.015 });
    expect(by(parts, 'Matching')['outerRadius']).toBe(0.015);
    expect(by(parts, 'Tail')['aftRadius']).toBe(0.015);
    const note = radiusReplacement(r.notes);
    expect(note).toContain('40 mm (1.575 in) for Nose, Reducer (front)');
    expect(note).toContain('30 mm (1.181 in) for Reducer (rear), Tail');
    expect(note).not.toContain('Matching');
  });

  it('uses the corrected 22.02 host bore for all packed automatic radii', () => {
    const r = importOrk(legacyRadiusDesign('OpenRocket 22.02', `
      <nosecone><aftradius>0.015</aftradius></nosecone>
      <bodytube><name>Bay</name><radius>auto 0.025</radius><thickness>0.002</thickness><subcomponents>
        <masscomponent><name>Payload</name><packedradius>auto 0.01</packedradius></masscomponent>
        <parachute><name>Chute</name><packedradius>auto 0.01</packedradius></parachute>
        <streamer><name>Streamer</name><packedradius>auto 0.01</packedradius></streamer>
        <shockcord><name>Cord</name><packedradius>auto 0.01</packedradius></shockcord>
      </subcomponents></bodytube>`));
    const parts = flatten(r.tree.components);
    expect(by(parts, 'Payload')['radius']).toBeCloseTo(0.013, 12);
    for (const name of ['Chute', 'Streamer', 'Cord']) {
      expect(by(parts, name)['packedRadius']).toBeCloseTo(0.013, 12);
    }
    expect(radiusReplacement(r.notes)).toContain('26 mm (1.024 in) for Payload, Chute, Streamer, Cord');
  });

  it('omits a 22.02 replacement note when the stored packed radius equals the bore', () => {
    const r = importOrk(legacyRadiusDesign('OpenRocket 22.02', `
      <bodytube><name>Bay</name><radius>0.03</radius><thickness>0.002</thickness><subcomponents>
        <parachute><name>Chute</name><packedradius>auto 0.028</packedradius></parachute>
      </subcomponents></bodytube>`));
    expect(by(flatten(r.tree.components), 'Chute')['packedRadius']).toBeCloseTo(0.028, 12);
    expect(radiusReplacement(r.notes)).toBeUndefined();
  });

  it('groups 22.02 replacements that display the same diameter', () => {
    const r = importOrk(legacyRadiusDesign('OpenRocket 22.02', `
      <bodytube><name>Bay</name><radius>0.03</radius><thickness>0.002</thickness><subcomponents>
        <parachute><name>Chute</name><packedradius>auto 0.01</packedradius></parachute>
      </subcomponents></bodytube>
      <bodytube><radius>0.028</radius></bodytube>
      <bodytube><name>Tube</name><radius>auto 0.025</radius></bodytube>`));
    expect(radiusReplacement(r.notes)).toContain('56 mm (2.205 in) for Chute, Tube.');
  });

  it.each([
    ['nosecone', '<aftradius>auto 0.04</aftradius>'],
    ['transition', '<foreradius>auto 0.04</foreradius><aftradius>auto 0.02</aftradius>'],
  ])('uses the stored 22.02 fallback of an unresolvable %s to size a packed object', (host, radii) => {
    const r = importOrk(legacyRadiusDesign('OpenRocket 22.02', `
      <${host}>${radii}<subcomponents>
        <masscomponent><name>Payload</name><packedradius>auto</packedradius></masscomponent>
      </subcomponents></${host}>`));
    expect(by(flatten(r.tree.components), 'Payload')['radius']).toBeCloseTo(0.04, 12);
  });

  it('keeps each stored 22.02 radius when the neighbour or cavity cannot supply one', () => {
    const r = importOrk(legacyRadiusDesign('OpenRocket 22.02', `
      <masscomponent><name>Unhosted</name><packedradius>auto 0.008</packedradius></masscomponent>
      <bodytube><name>Bay</name><radius>auto 0.03</radius><thickness>0.002</thickness><subcomponents>
        <masscomponent><name>Payload</name><packedradius>auto</packedradius></masscomponent>
      </subcomponents></bodytube>
      <bodytube><name>Solid</name><radius>auto 0.02</radius><thickness>filled</thickness><subcomponents>
        <parachute><name>Chute</name><packedradius>auto 0.009</packedradius></parachute>
      </subcomponents></bodytube>`));
    const parts = flatten(r.tree.components);
    expect(by(parts, 'Bay')['outerRadius']).toBe(0.03);
    expect(by(parts, 'Solid')['outerRadius']).toBe(0.02);
    expect(by(parts, 'Payload')['radius']).toBeCloseTo(0.028, 12);
    expect(by(parts, 'Unhosted')['radius']).toBe(0.008);
    expect(by(parts, 'Chute')['packedRadius']).toBe(0.009);
    expect(radiusReplacement(r.notes)).toBeUndefined();
  });

  it('falls back to OpenRocket own 25 mm when there is nothing to infer from', () => {
    // Every centreline component automatic and no stated radius anywhere:
    // SymmetricComponent.DEFAULT_RADIUS is what the desktop shows. Say so
    // rather than inventing a 12 mm tube and staying quiet about it.
    const xml = `<openrocket version="1.4" creator="OpenRocket 15.03"><rocket>
      <name>Nothing</name><subcomponents><stage><name>S</name><subcomponents>
        <nosecone><name>N</name><length>0.3</length><thickness>0.001</thickness>
          <shape>ogive</shape><aftradius>auto</aftradius></nosecone>
        <bodytube><name>B</name><length>0.9</length><thickness>0.00127</thickness>
          <radius>auto</radius></bodytube>
      </subcomponents></stage></subcomponents></rocket></openrocket>`;
    const r = importOrk(xml);
    const parts = flatten(r.tree.components);
    expect(by(parts, 'N')['aftRadius']).toBeCloseTo(0.025, 12);
    expect(by(parts, 'B')['outerRadius']).toBeCloseTo(0.025, 12);
    const note = r.notes.find((n) => n.includes('no neighbour'));
    expect(note).toBeDefined();
    expect(note).toContain('50 mm');
  });

  it('sizes a mass inside an unresolved tube to that tube’s 25 mm, as desktop does', () => {
    // The centreline takes the desktop's 25 mm SymmetricComponent
    // .DEFAULT_RADIUS (BodyTube.getAutoOuterRadius), and the mass object inside
    // that same tube then takes the tube's bore from it, as desktop's
    // MassObject.getMaxParentRadius does: 25 mm less the 1.27 mm wall. It took
    // this reader's own 5 mm until board Tier 2 (v0.148's claim check) — only
    // the inertia and the drawing moved, a mass component's mass is stated.
    // The note used to print 50 mm for every name on its list, including the
    // mass the importer had built at 10 mm; each name is still in the note
    // that tells its own number.
    const xml = `<openrocket version="1.4" creator="OpenRocket 15.03"><rocket>
      <name>Nothing</name><subcomponents><stage><name>S</name><subcomponents>
        <nosecone><name>N</name><length>0.3</length><thickness>0.001</thickness>
          <shape>ogive</shape><aftradius>auto</aftradius></nosecone>
        <bodytube><name>B</name><length>0.9</length><thickness>0.00127</thickness>
          <radius>auto</radius><subcomponents>
            <masscomponent><name>W</name><mass>0.05</mass><packedlength>0.02</packedlength>
              <packedradius>auto</packedradius></masscomponent>
          </subcomponents></bodytube>
      </subcomponents></stage></subcomponents></rocket></openrocket>`;
    const r = importOrk(xml);
    const parts = flatten(r.tree.components);
    expect(by(parts, 'B')['outerRadius']).toBeCloseTo(0.025, 12);
    expect(by(parts, 'W')['radius']).toBeCloseTo(0.025 - 0.00127, 12);
    const note = r.notes.find((n) => n.includes('no neighbour'))!;
    expect(note).toContain('2 components');
    expect(note).toContain('N, B use');
    expect(note).toContain('50 mm (1.969 in) default');
    expect(note).not.toContain('W');
    const sized = r.notes.find((n) => n.includes('sized from the neighbouring component'))!;
    expect(sized).toContain('(W)');
    expect(sized).toContain('47.46 mm (1.869 in)');
  });

  it('sizes a mass inside an automatic tube coupler to the coupler’s bore, as desktop does (batch 6)', () => {
    // Every tube coupler desktop writes has a BARE automatic outer radius,
    // 24.12 included: ThicknessRingComponent.getOuterRadius (:40-51) takes the
    // bore of the part the coupler sits in, and a mass object inside packs to
    // the coupler's own bore (MassObject.getMaxParentRadius →
    // RingComponent.getInnerRadius). This reader stopped at the bare `auto`
    // and gave the mass its own 5 mm (a chute 12.5 mm), with a "no neighbour"
    // note it did not deserve.
    const xml = `<openrocket version="1.4" creator="OpenRocket 15.03"><rocket>
      <name>Bay</name><subcomponents><stage><name>S</name><subcomponents>
        <bodytube><name>B</name><length>0.9</length><thickness>0.002</thickness>
          <radius>0.05</radius><subcomponents>
            <tubecoupler><name>C</name><length>0.2</length><outerradius>auto</outerradius>
              <thickness>0.003</thickness><subcomponents>
                <masscomponent><name>W</name><mass>0.05</mass><packedlength>0.02</packedlength>
                  <packedradius>auto</packedradius></masscomponent>
                <tubecoupler><name>C2</name><length>0.1</length><outerradius>auto</outerradius>
                  <thickness>0.004</thickness><subcomponents>
                    <parachute><name>P</name><packedlength>0.05</packedlength><packedradius>auto</packedradius>
                      <diameter>0.6</diameter></parachute></subcomponents></tubecoupler>
              </subcomponents></tubecoupler>
          </subcomponents></bodytube>
        <bodytube><name>Solid</name><length>0.1</length><thickness>filled</thickness>
          <radius>0.05</radius><subcomponents>
            <tubecoupler><name>C3</name><length>0.05</length><outerradius>auto</outerradius>
              <thickness>0.003</thickness><subcomponents>
                <masscomponent><name>W3</name><mass>0.05</mass><packedlength>0.02</packedlength>
                  <packedradius>auto</packedradius></masscomponent></subcomponents></tubecoupler>
          </subcomponents></bodytube>
      </subcomponents></stage></subcomponents></rocket></openrocket>`;
    const r = importOrk(xml);
    const parts = flatten(r.tree.components);
    // Body bore 48 mm; the coupler's bore 48 − 3 = 45 mm; the inner coupler's 45 − 4 = 41 mm.
    expect(by(parts, 'W')['radius']).toBeCloseTo(0.045, 12);
    expect(by(parts, 'P')['packedRadius']).toBeCloseTo(0.041, 12);
    // In a solid tube the coupler has no room, so neither has the mass: it keeps MassObject()'s 12.5 mm.
    expect(by(parts, 'W3')['radius']).toBeCloseTo(0.0125, 12);
    // The couplers themselves stay automatic: the kernel sizes them, as before.
    expect(by(parts, 'C')['outerRadius']).toBeUndefined();
    expect(r.notes.some((n) => n.includes('no neighbour'))).toBe(false);
    expect(r.notes.find((n) => n.includes('sized from the neighbouring component'))).toContain('W, P');
  });

  it('sizes a packed chute inside a nose cone with no base to take, at the 25 mm the reader draws it', () => {
    // Desktop hands the -1 of an unresolvable base radius straight to the
    // chute (NoseCone.getBaseRadius into MassObject.getAutoRadius), a negative
    // size. The reader draws that cone at the 25 mm default and names it, so
    // the chute packs to the cone it is drawn in, not the reader's 12.5 mm.
    const xml = `<openrocket version="1.4" creator="OpenRocket 15.03"><rocket>
      <name>Nothing</name><subcomponents><stage><name>S</name><subcomponents>
        <nosecone><name>N</name><length>0.3</length><thickness>0.001</thickness>
          <shape>ogive</shape><aftradius>auto</aftradius><subcomponents>
            <parachute><name>P</name><packedlength>0.05</packedlength><packedradius>auto</packedradius>
              <diameter>0.6</diameter></parachute></subcomponents></nosecone>
      </subcomponents></stage></subcomponents></rocket></openrocket>`;
    const r = importOrk(xml);
    expect(by(flatten(r.tree.components), 'P')['packedRadius']).toBeCloseTo(0.025, 12);
    expect(r.notes.find((n) => n.includes('no neighbour'))).not.toContain('P');
  });

  it('does not hang on an automatic chain that points at itself', () => {
    // Two automatic tubes and nothing else: desktop's refComp guard stops the
    // walk; ours is a visited set. Without it this recurses forever.
    const xml = `<openrocket version="1.4" creator="OpenRocket 15.03"><rocket>
      <name>Cycle</name><subcomponents><stage><name>S</name><subcomponents>
        <bodytube><name>A</name><length>0.5</length><thickness>0.001</thickness>
          <radius>auto</radius></bodytube>
        <bodytube><name>B</name><length>0.5</length><thickness>0.001</thickness>
          <radius>auto</radius></bodytube>
      </subcomponents></stage></subcomponents></rocket></openrocket>`;
    const parts = flatten(importOrk(xml).tree.components);
    expect(by(parts, 'A')['outerRadius']).toBeCloseTo(0.025, 12);
    expect(by(parts, 'B')['outerRadius']).toBeCloseTo(0.025, 12);
  });

  it('warns instead of copying the desktop 0 for a tube ahead of a nose cone', () => {
    // The deliberate deviation from 24.12 (see the comment on `rear` in
    // makeAutoRadii). An un-flipped nose cone's fore radius is 0 and not
    // automatic, so Transition.getRearAutoRadius returns 0, and 0 is not < 0 —
    // the desktop gives this tube a ZERO radius. 25 mm and a note is the honest
    // answer for a design this degenerate; pin it so nobody "restores parity".
    const xml = `<openrocket version="1.4" creator="OpenRocket 15.03"><rocket>
      <name>Backwards</name><subcomponents><stage><name>S</name><subcomponents>
        <bodytube><name>B</name><length>0.5</length><thickness>0.001</thickness>
          <radius>auto</radius></bodytube>
        <nosecone><name>N</name><length>0.3</length><thickness>0.001</thickness>
          <shape>ogive</shape><aftradius>0.05</aftradius></nosecone>
      </subcomponents></stage></subcomponents></rocket></openrocket>`;
    const r = importOrk(xml);
    const parts = flatten(r.tree.components);
    expect(by(parts, 'B')['outerRadius']).toBeCloseTo(0.025, 12);
    expect(r.notes.some((n) => n.includes('no neighbour'))).toBe(true);
  });

  it('drops an unparseable <cd> instead of storing NaN', () => {
    // Same family: `Number("auto 0.8")` is NaN, and a NaN drag coefficient
    // reaches the descent solver.
    const xml = `<openrocket version="1.10" creator="OpenRocket 24.12"><rocket>
      <name>Cd</name><subcomponents><stage><name>S</name><subcomponents>
        <bodytube><name>B</name><length>0.5</length><thickness>0.001</thickness><radius>0.03</radius>
          <subcomponents>
            <parachute><name>Auto</name><diameter>0.6</diameter><cd>auto</cd></parachute>
            <parachute><name>Junk</name><diameter>0.6</diameter><cd>auto 0.8</cd></parachute>
            <parachute><name>Real</name><diameter>0.6</diameter><cd>0.97</cd></parachute>
            <streamer><name>Strip</name><striplength>0.5</striplength><stripwidth>0.05</stripwidth>
              <cd>auto</cd></streamer>
          </subcomponents>
        </bodytube></subcomponents></stage></subcomponents></rocket></openrocket>`;
    const parts = flatten(importOrk(xml).tree.components);
    expect(by(parts, 'Auto')['cd']).toBeUndefined();
    expect(by(parts, 'Junk')['cd']).toBeUndefined();
    expect(by(parts, 'Real')['cd']).toBeCloseTo(0.97, 12);
    expect(by(parts, 'Strip')['cd']).toBeUndefined();
  });

  it('flies the resolved design instead of a 12 mm pencil', async () => {
    // End to end through the kernel on the fixture's own geometry: the
    // reference diameter, and the drag it implies, are what moved.
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    const { engineTree } = await import('../tree/treeModel.js');
    resetEngine();
    const r = OrkRocket.buildTree(engineTree(importOrk(golden('auto-radius-15.03.ork')).tree));
    const info = r.staticInfo();
    // 2 x 0.078359 m = 6.17 in, the airframe the author drew — not 24 mm.
    expect(info.refDiameter).toBeCloseTo(0.156718, 6);
    const sweep = r.dragSweep({ machMin: 0.3, machMax: 0.3, machStep: 0.1, aoaDeg: 0 });
    expect(sweep.powerOff.total[0]!).toBeLessThan(0.6); // 1.3550 before the fix
  });
});

/**
 * `<flightdata>` — option (c) from the 2026-08-26 batch: write the flight WE
 * computed into the saved `.ork`, guarded.
 *
 * The two rejected alternatives are worth remembering, because they are what
 * every assertion here is defending against. Copying the ORIGINAL file's
 * blocks looks seamless and lies the moment anything changes — desktop would
 * show a result computed from a design that no longer exists with nothing on
 * screen saying so. Writing nothing leaves a user who saves here and opens in
 * desktop looking at their configurations with every result blank.
 *
 * The exporter therefore writes results only where the CALLER vouches for
 * them, and writes `notsimulated` everywhere else.
 */
describe('exportOrk — <flightdata>', () => {
  const TREE = {
    name: 'MC',
    components: [{
      type: 'stage' as const, id: 's', name: 'Sustainer',
      children: [{
        type: 'bodytube' as const, id: 'b', length: 0.3, outerRadius: 0.012,
        thickness: 0.0005, motorMount: true,
      }],
    }],
  };
  const LAUNCH = {
    launchRodLengthM: 1, launchRodAngleDeg: 0, windAverage: 2, windStdDev: 0.2,
    launchAltitudeM: 0, temperatureC: null, pressureHPa: null, latitudeDeg: 28.61,
  };
  const cfg = (id: string, name: string): OrkExportConfig =>
    ({ id, name, isDefault: id === 'cfgA', motors: {} });
  const base = () => ({
    name: 'R', tree: TREE, launch: LAUNCH,
    configs: [cfg('cfgA', 'Club field'), cfg('cfgB', 'Demo day')],
    activeConfigId: 'cfgA',
  });
  const sims = (xml: string) => xml.split('<simulation ').slice(1);

  it('with no flightData the file is exactly what it always was', () => {
    const xml = exportOrk(base());
    expect(xml).not.toContain('<flightdata');
    for (const s of sims(xml)) expect(s.startsWith('status="notsimulated">')).toBe(true);
  });

  it('writes results for the vouched-for configuration and nothing for the other', () => {
    const xml = exportOrk({
      ...base(),
      flightData: { cfgA: { maxAltitude: 331.7, maxVelocity: 116.2 } },
    });
    const [a, b] = sims(xml);
    expect(a!.startsWith('status="uptodate">')).toBe(true);
    expect(a).toContain('<flightdata maxaltitude="331.7" maxvelocity="116.2"/>');
    // The unvouched one says the true thing: we have not run it.
    expect(b!.startsWith('status="notsimulated">')).toBe(true);
    expect(b).not.toContain('<flightdata');
  });

  it('uses the desktop’s own attribute spellings, in its own order', () => {
    // maxmach (not maxmachnumber), optimumdelay, all lowercase, no separators
    // — DocumentConfig's attribute lookup is exact.
    const xml = exportOrk({
      ...base(),
      flightData: {
        cfgA: {
          maxAltitude: 1, maxVelocity: 2, maxAcceleration: 3, maxMach: 4,
          timeToApogee: 5, flightTime: 6, groundHitVelocity: 7,
          launchRodVelocity: 8, deploymentVelocity: 9, optimumDelay: 10,
        },
      },
    });
    expect(xml).toContain('<flightdata maxaltitude="1" maxvelocity="2" maxacceleration="3"'
      + ' maxmach="4" timetoapogee="5" flighttime="6" groundhitvelocity="7"'
      + ' launchrodvelocity="8" deploymentvelocity="9" optimumdelay="10"/>');
  });

  it('reads a configuration id that is also a prototype key as an id', () => {
    // Audit 2026-09-22: `flightData?.['constructor']` found Object itself, so
    // the default-configuration fallback never ran and that configuration
    // saved as notsimulated. Configuration ids are file text, kept verbatim.
    const xml = exportOrk({
      ...base(),
      configs: [{ id: 'constructor', name: 'Club field', isDefault: true, motors: {} }],
      activeConfigId: 'constructor',
      flightData: {},
      flightDataDefault: { maxAltitude: 331.7 },
    });
    const [only] = sims(xml);
    expect(only!.startsWith('status="uptodate">')).toBe(true);
    expect(only).toContain('<flightdata maxaltitude="331.7"/>');
  });

  it('skips a non-finite value rather than serializing it', () => {
    // The desktop's saver appends each attribute only when it is not NaN, and
    // our own emit interpolates raw — "NaN" or "null" in the file would be a
    // number desktop's reader silently turns into NaN anyway.
    const xml = exportOrk({
      ...base(),
      flightData: { cfgA: { maxAltitude: 100, maxVelocity: NaN, maxMach: Infinity, timeToApogee: null } },
    });
    expect(xml).toContain('<flightdata maxaltitude="100"/>');
    expect(xml).not.toMatch(/NaN|Infinity|null/);
  });

  it('an entry with nothing finite in it writes NO element and stays notsimulated', () => {
    // A zero-attribute <flightdata> would still build an all-NaN FlightData in
    // desktop and mark the simulation "loaded" — nine blank columns claiming
    // to be a result.
    const xml = exportOrk({ ...base(), flightData: { cfgA: { maxAltitude: NaN } } });
    expect(xml).not.toContain('<flightdata');
    expect(sims(xml)[0]!.startsWith('status="notsimulated">')).toBe(true);
  });

  it('sits after </conditions> and inside </simulation>, where desktop puts it', () => {
    const xml = exportOrk({ ...base(), flightData: { cfgA: { maxAltitude: 1 } } });
    const s = sims(xml)[0]!;
    const cond = s.indexOf('</conditions>');
    const fd = s.indexOf('<flightdata');
    const end = s.indexOf('</simulation>');
    expect(cond).toBeGreaterThan(-1);
    expect(fd).toBeGreaterThan(cond);
    expect(end).toBeGreaterThan(fd);
  });

  it('does not disturb the round trip — our own reader ignores it', () => {
    const xml = exportOrk({
      ...base(),
      launch: { ...LAUNCH, windAverage: 4.5, launchRodAngleDeg: 7 },
      flightData: { cfgA: { maxAltitude: 331.7 } },
    });
    const back = importOrk(xml);
    expect(back.launch?.windAverage).toBeCloseTo(4.5, 6);
    expect(back.launch?.launchRodAngleDeg).toBeCloseTo(7, 6);
    expect(back.configs?.map((c) => c.id)).toEqual(['cfgA', 'cfgB']);
  });
});

describe('exportOrk — results for a design with no flight configurations', () => {
  // A design built in the app carries none, so the writer mints one with a
  // fresh id on every export and the caller has no stable key to use. Without
  // the default channel the whole feature would only ever work for designs
  // opened from a file that already had configurations — which is not what the
  // guide says and not what most people have.
  const TREE = {
    name: 'MC',
    components: [{
      type: 'stage' as const, id: 's', name: 'Sustainer',
      children: [{
        type: 'bodytube' as const, id: 'b', length: 0.3, outerRadius: 0.012,
        thickness: 0.0005, motorMount: true,
      }],
    }],
  };
  const LAUNCH = {
    launchRodLengthM: 1, launchRodAngleDeg: 0, windAverage: 2, windStdDev: 0.2,
    launchAltitudeM: 0, temperatureC: null, pressureHPa: null, latitudeDeg: 28.61,
  };

  it('writes them onto the single minted simulation', () => {
    const xml = exportOrk({
      name: 'R', tree: TREE, launch: LAUNCH,
      flightDataDefault: { maxAltitude: 331.7 },
    });
    expect(xml).toContain('<simulation status="uptodate">');
    expect(xml).toContain('<flightdata maxaltitude="331.7"/>');
  });

  it('still writes nothing when there is nothing to write', () => {
    const xml = exportOrk({ name: 'R', tree: TREE, launch: LAUNCH });
    expect(xml).toContain('<simulation status="notsimulated">');
    expect(xml).not.toContain('<flightdata');
  });

  it('the keyed map wins over the default for a config that has its own', () => {
    const cfgs: OrkExportConfig[] = [
      { id: 'cfgA', name: 'A', isDefault: true, motors: {} },
      { id: 'cfgB', name: 'B', isDefault: false, motors: {} },
    ];
    const xml = exportOrk({
      name: 'R', tree: TREE, launch: LAUNCH, configs: cfgs, activeConfigId: 'cfgA',
      flightData: { cfgA: { maxAltitude: 1 } },
      flightDataDefault: { maxAltitude: 999 },
    });
    expect(xml).toContain('<flightdata maxaltitude="1"/>');
    // Assert the ATTRIBUTE, not the bare digits: every component <id> is a
    // random UUID, and one containing "999" failed this at random - the
    // intermittent orkFile.test.ts failure logged in open-items.md section 8.
    expect(xml).not.toContain('maxaltitude="999"');
  });
});

describe('flightDataAttrs — the guard against an empty block', () => {
  it('is null for absent input and for an all-non-finite one', () => {
    expect(flightDataAttrs(undefined)).toBeNull();
    expect(flightDataAttrs({})).toBeNull();
    expect(flightDataAttrs({ maxAltitude: NaN, maxVelocity: null })).toBeNull();
  });

  it('emits only the finite values', () => {
    expect(flightDataAttrs({ maxAltitude: 0, maxVelocity: NaN }))
      .toBe('maxaltitude="0"');
  });
});

describe(".ork <preset> — desktop's catalogue link is read (ruled 2026-09-03)", () => {
  // Build a minimal design with a chute, export it, and inject the <preset> element
  // desktop's RocketComponentSaver writes (after <id>, before the explicit values)
  // for the Fruity Chutes 84" Iris Ultra Compact — leaving <cd>auto</cd> as the unset
  // field the catalogue must fill.
  const tree = { name: 'P', components: [{ type: 'stage', id: 's', name: 'Sustainer', children: [
    { type: 'bodytube', id: 'b', name: 'Body', length: 0.5, outerRadius: 0.05, thickness: 0.001, density: 1800, children: [
      { type: 'parachute', id: 'p', name: 'Main', diameter: 2.1336, lineCount: 12, lineLength: 2.45 },
    ] },
  ] }] } as unknown as Parameters<typeof exportOrk>[0]['tree'];
  const withPreset = () => {
    const xml = exportOrk({ name: 'P', tree, launch: DEFAULT_CONDITIONS });
    expect(xml).toContain('<cd>auto</cd>');
    const injected = xml.replace(
      /(<parachute>\s*<name>Main<\/name>\s*<id>[^<]*<\/id>)/,
      '$1<preset type="PARACHUTE" manufacturer="Fruity Chutes" partno="IFC-084-S" digest="0"/>')
      // Desktop's own file, stamped as desktop stamps it: in a file this app
      // wrote, a blank is the user's and the catalogue fills nothing (the
      // round-trip block below).
      .replace(`creator="${ORK_CREATOR}"`, 'creator="OpenRocket 24.12"');
    expect(injected).toContain('partno="IFC-084-S"');
    expect(injected).toContain('creator="OpenRocket 24.12"');
    return injected;
  };
  const chuteOf = (xml: string, presets?: Awaited<ReturnType<typeof loadPresets>>) => {
    const r = importOrk(xml, presets ? { presets } : undefined);
    return { r, chute: flatten(r.tree.components).find((c) => c.type === 'parachute')! };
  };

  it('links the part and takes the catalogue Cd for <cd>auto</cd>', async () => {
    const presets = await loadPresets();
    const { r, chute } = chuteOf(withPreset(), presets);
    expect(chute['cd']).toBe(2.2);
    expect(chute['presetManufacturer']).toBe('Fruity Chutes');
    expect(chute['presetPartNo']).toBe('IFC-084-S');
    expect(chute['lineCount']).toBe(12);            // explicit in the file — stands
    expect(chute['overrideMass']).toBe(presets.find(p => p.manufacturer === 'Fruity Chutes' && p.partNo === 'IFC-084-S')!.mass);
    expect(chute.name).toBe('Main');
    expect(r.notes.some((n) => /matched the parts catalogue/.test(n))).toBe(true);
  });

  it('without a catalogue the file reads exactly as before', () => {
    const { chute } = chuteOf(withPreset());
    expect(chute['cd']).toBeUndefined();
    expect(chute['presetPartNo']).toBeUndefined();
  });
});

/**
 * The catalogue link ROUND-TRIPS through a .ork (board Tier 1 row 5; format
 * audit: `RocketComponent:preset` "exp=omitted, rt=no"). Until this, the .ork
 * writer wrote no <preset> at all, so a part picked from the catalogue — or
 * linked by the file it came from — came back from its own saved .ork, or a
 * share link (which IS a .ork), as an unlinked part: no Catalogue line, no
 * markers, and desktop OpenRocket showed it as a custom part.
 *
 * Desktop matches a <preset> by DIGEST, an MD5 over its own preset fields
 * (24.12 ComponentPreset.computeDigest; ComponentPresetSetter only ever takes a
 * row whose digest equals the file's). This app's catalogue is not desktop's
 * row for row, so it cannot compute one: a link that CAME from a desktop file
 * is written back exactly as desktop wrote it, and a link made here carries
 * desktop's own "no digest" (`""`, ComponentPreset's initial value).
 */
describe('.ork <preset> — the catalogue link round-trips', () => {
  const linked = (over: Record<string, unknown> = {}) => ({
    name: 'P', components: [{ type: 'stage', id: 's', name: 'Sustainer', children: [
      { type: 'bodytube', id: 'b', name: 'Body', length: 0.5, outerRadius: 0.05, thickness: 0.001, density: 1800, children: [
        { type: 'parachute', id: 'p', name: 'Main', diameter: 2.1336, lineCount: 12, lineLength: 2.45,
          presetManufacturer: 'Fruity Chutes', presetPartNo: 'IFC-084-S', ...over },
      ] },
    ] }],
  }) as unknown as RocketTree;
  const save = (tree: RocketTree) => exportOrk({ name: 'P', tree, launch: DEFAULT_CONDITIONS });
  const chuteIn = (tree: RocketTree) => flatten(tree.components).find((c) => c.type === 'parachute')!;

  it('a link made here comes back from the saved file', async () => {
    const xml = save(linked());
    const back = chuteIn(importOrk(xml, { presets: await loadPresets() }).tree);
    expect(back['presetManufacturer']).toBe('Fruity Chutes');
    expect(back['presetPartNo']).toBe('IFC-084-S');
    // The file's explicit values still stand over the catalogue's.
    expect(back['lineCount']).toBe(12);
  });

  it('is written where desktop writes it, in desktop’s words, with desktop’s “no digest”', () => {
    const xml = save(linked());
    // Right after <id>, before every explicit value — desktop applies the
    // preset first and the file's own values after it, so they win.
    expect(xml).toMatch(/<parachute>\s*<name>Main<\/name>\s*<id>[^<]*<\/id>\s*<preset type="PARACHUTE" manufacturer="Fruity Chutes" partno="IFC-084-S" digest=""\/>\s*<axialoffset/);
    // An inner tube takes desktop's BODY_TUBE presets (InnerTube.getPresetType).
    const mmt = exportOrk({ name: 'P', launch: DEFAULT_CONDITIONS, tree: {
      name: 'P', components: [{ type: 'stage', id: 's', children: [{ type: 'bodytube', id: 'b', length: 0.5, outerRadius: 0.05,
        thickness: 0.001, children: [{ type: 'innertube', id: 'm', length: 0.2, outerRadius: 0.0145, thickness: 0.0005,
          presetManufacturer: 'LOC Precision', presetPartNo: 'LOC MMT-1.14' }] }] }],
    } as unknown as RocketTree });
    expect(mmt).toContain('<preset type="BODY_TUBE" manufacturer="LOC Precision" partno="LOC MMT-1.14" digest=""/>');
  });

  it('a part with no link writes no <preset>', () => {
    expect(save(linked({ presetManufacturer: undefined, presetPartNo: undefined }))).not.toContain('<preset');
  });

  it('desktop’s own link comes back out exactly as it went in — digest and all', async () => {
    // ninja_4in_54mm-MMT.ork, a desktop 24.12 file: the digest is what desktop
    // finds its row by, and the manufacturer and part number are desktop's
    // spellings ("LOC/Precision", where this catalogue says "LOC Precision").
    const desktop = '<preset type="CENTERING_RING" manufacturer="LOC/Precision" partno="CR-3.90-54mm" digest="b45d1bb209e36174a0e82a2e4f2b339a"/>';
    const ring = save({
      name: 'P', components: [{ type: 'stage', id: 's', name: 'Sustainer', children: [
        { type: 'bodytube', id: 'b', name: 'Body', length: 0.5, outerRadius: 0.05, thickness: 0.001, children: [
          { type: 'centeringring', id: 'c', name: 'Ring', length: 0.003 },
        ] },
      ] }],
    } as unknown as RocketTree).replace(/(<centeringring>\s*<name>Ring<\/name>\s*<id>[^<]*<\/id>)/, `$1${desktop}`);
    expect(ring).toContain(desktop);
    // Opened with the catalogue (the ring links to this app's row) and without
    // it (nothing links): either way the save hands desktop its own link back.
    const presets = await loadPresets();
    const linkedHere = importOrk(ring, { presets });
    expect(flatten(linkedHere.tree.components).find((c) => c.type === 'centeringring')!['presetPartNo'])
      .toBe('CR-3.90-54mm');
    const marked = desktop.replace('/>', ' mmrsim-kept="1"/>');
    expect(save(linkedHere.tree), 'the desktop link did not survive a save').toContain(marked);
    expect(save(importOrk(ring).tree), 'the desktop link did not survive a save').toContain(marked);
  });

  it('an unmarked app link to a missing catalogue part keeps identity only with explicit mass', async () => {
    // SS Wild Bash 20260623v0.ork carries a Rail-Buttons.com RB1515S; the
    // app has no rail-button catalogue, so it cannot link it — but desktop can.
    const desktop = '<preset type="RAIL_BUTTON" manufacturer="Rail-Buttons.com" partno="RB1515S" digest="30ddc4df54063b9aacb3b58b916581c4"/>';
    const xml = save({
      name: 'P', components: [{ type: 'stage', id: 's', name: 'Sustainer', children: [
        { type: 'bodytube', id: 'b', name: 'Body', length: 0.5, outerRadius: 0.05, thickness: 0.001, children: [
          { type: 'railbutton', id: 'r', name: 'Button' },
        ] },
      ] }],
    } as unknown as RocketTree).replace(/(<railbutton>\s*<name>Button<\/name>\s*<id>[^<]*<\/id>)/, `$1${desktop}`);
    const opened = importOrk(xml, { presets: await loadPresets() });
    const button = flatten(opened.tree.components).find((c) => c.type === 'railbutton')!;
    expect(button['presetPartNo']).toBeUndefined(); // not linked here
    // This fixture is app-written and unmarked, so its blank mass has no proof.
    expect(save(opened.tree)).toContain(desktop.replace(/digest="[^"]*"/, 'digest=""'));
    button['overrideMass'] = 0.02;
    expect(save(opened.tree)).toContain(desktop.replace('/>', ' mmrsim-kept="1"/>'));
  });

  describe('a new pick or Detach retires desktop’s link with the old one', () => {
    const desktop = '<preset type="PARACHUTE" manufacturer="Fruity Chutes" partno="IFC-084-S" digest="0123456789abcdef0123456789abcdef"/>';
    /** A desktop-linked canopy, opened with the catalogue. */
    const open = async () => {
      const xml = save(linked({ presetManufacturer: undefined, presetPartNo: undefined, cd: 1.5, overrideMass: 0.3 }))
        .replace(/(<parachute>\s*<name>Main<\/name>\s*<id>[^<]*<\/id>)/, `$1${desktop}`);
      const presets = await loadPresets();
      const opened = importOrk(xml, { presets });
      expect(save(opened.tree)).toContain(desktop.replace('/>', ' mmrsim-kept="1"/>'));
      return { opened, presets, chute: chuteIn(opened.tree) };
    };

    it('picked again: the new link is this catalogue’s, with no digest of desktop’s', async () => {
      const { opened, presets, chute } = await open();
      const other = presets.find((p) => p.kind === 'Parachute' && p.partNo === 'CFC-015-N')!;
      Object.assign(chute, presetPatch('parachute', other));
      const repicked = save(opened.tree);
      expect(repicked).not.toContain('0123456789abcdef');
      expect(repicked).toContain('partno="CFC-015-N" digest=""');
    });

    it('detached: no link of either kind is written', async () => {
      const { opened, chute } = await open();
      Object.assign(chute, detachPatch());
      for (const key of CATALOGUE_LINK_KEYS) expect(chute[key], key).toBeUndefined();
      expect(save(opened.tree)).not.toContain('<preset');
    });
  });

  /**
   * SAVING AND REOPENING NEVER CHANGES A DESIGN (wave 3 verifier). The
   * catalogue fills what a FOREIGN file left unset — RockSim's "auto" Cd, or
   * desktop's <cd>auto</cd> on a part its own database rates with no Cd (the
   * block above) — but in a file this app wrote, a blank is the user's own: an
   * automatic Cd they went back to while the ≠ marker sat beside it, a vent
   * they took out. Once the link was written, reopening our own save, a share
   * link or the autosave recovery file filled the catalogue's pair over those
   * blanks: the marker went, and the canopy flew another Cd.
   */
  describe('a file this app wrote reopens exactly as it was saved', () => {
    /** A canopy picked from the shipped row `partNo`, then edited by `over`. */
    const picked = async (partNo: string, over: Record<string, unknown>) => {
      const presets = await loadPresets();
      const row = presets.find((p) => p.kind === 'Parachute' && p.partNo === partNo);
      expect(row, `${partNo} is not in the shipped catalogue`).toBeTruthy();
      return { presets, tree: linked({ ...presetPatch('parachute', row!), name: 'Main', ...over }) };
    };
    const reopen = (tree: RocketTree, presets: readonly Preset[]) => importOrk(save(tree), { presets });
    /** The ≠ markers the property panel would draw on the part. */
    const markers = (node: ComponentNode, presets: readonly Preset[]) =>
      catalogueDifferences(node, linkedPreset(node, presets)!).map((d) => d.key);

    it('an automatic Cd kept against a rated canopy stays automatic, and so does its marker', async () => {
      // b2 Rocketry CL-24-N: rated Cd 1.16, no vent. The user cleared the Cd box.
      const { presets, tree } = await picked('CL-24-N', { cd: undefined });
      expect(markers(chuteIn(tree), presets)).toEqual(['cd']);
      const back = chuteIn(reopen(tree, presets).tree);
      expect(back['presetPartNo']).toBe('CL-24-N');
      expect(back['cd']).toBeUndefined();
      expect(markers(back, presets)).toEqual(['cd']);
    });

    it('a vent taken out of a vented canopy stays out', async () => {
      // Fruity Chutes IFC-084-S: Cd 2.2 against its 375.5 mm vent. Automatic Cd, vent 0.
      const { presets, tree } = await picked('IFC-084-S', { cd: undefined, spillHoleDiameter: 0 });
      const back = chuteIn(reopen(tree, presets).tree);
      expect(back['cd']).toBeUndefined();
      expect(back['spillHoleDiameter'] ?? 0).toBe(0);
    });

    it('desktop’s own link with a value changed here keeps the change', async () => {
      // Opened from a desktop file (its link kept verbatim), Cd cleared here, saved.
      const { presets, tree } = await picked('IFC-084-S', {
        cd: undefined, spillHoleDiameter: undefined,
        [ORK_PRESET_KEYS.manufacturer]: 'Fruity Chutes', [ORK_PRESET_KEYS.partNo]: 'IFC-084-S',
        [ORK_PRESET_KEYS.digest]: '0123456789abcdef0123456789abcdef',
        [ORK_PRESET_KEYS.importState]: { cd: true, overrideMass: false },
      });
      expect(save(tree)).toContain('partno="IFC-084-S" digest=""');
      const back = chuteIn(reopen(tree, presets).tree);
      expect(back['cd']).toBeUndefined();
      expect(back['spillHoleDiameter']).toBeUndefined();
    });

    it('says nothing at open: a difference the user kept is not news every time they open it', async () => {
      // Eric's constraint on the conflict marker (issues-2026-09-03b): "we don't
      // want to nag them every time they open the file if they decide to
      // override the default catalogue values." The panel's marker carries it.
      const { presets, tree } = await picked('IFC-084-S', { lineCount: 8 });
      const opened = reopen(tree, presets);
      expect(opened.notes.filter((n) => /catalogue/.test(n))).toEqual([]);
      const back = chuteIn(opened.tree);
      expect(back['lineCount']).toBe(8);
      expect(markers(back, presets)).toEqual(['lineCount']);
    });
  });
});

/**
 * The weighed pad mass, PER CONFIGURATION (v0.118). v0.116 wrote it as a third
 * rocket-level tag beside <measuredmass> and <measuredcg>, where it could not
 * belong: those two are the airframe with the motor out and are meant to
 * survive a motor change; a pad weight is one rocket with one motor set in.
 * It now travels on each configuration's primary motor (OrkExportMotor.
 * padMassKg) and is written as one rocket-level
 * `<measuredpadmass configid="…">` per configuration that carries a value,
 * read back onto OrkFlightConfig.padMassKg. Same gate as the airframe pair —
 * SI, emitted only when set, refused when nonsense — the default
 * configuration's element first (a v0.116 reader takes the first in document
 * order), and a design without one writes exactly the file it wrote before.
 * The two-component tree of the airframe block (orkNewFields.test.ts) gains a
 * motor mount so a configuration has a motor to carry the value.
 */
describe('.ork round-trip of the weighed pad mass, per configuration', () => {
  const tree = { name: 'Weighed', components: [{
    type: 'stage', id: 's1', name: 'Sustainer',
    children: [
      { type: 'nosecone', id: 'n1', length: 0.15, aftRadius: 0.025, thickness: 0.002 },
      { type: 'bodytube', id: 'b1', length: 0.4, outerRadius: 0.025, thickness: 0.001,
        children: [{ type: 'innertube', id: 'mmt', motorMount: true, length: 0.1, outerRadius: 0.02, thickness: 0.001 }] },
    ],
  }] } as unknown as Parameters<typeof exportOrk>[0]['tree'];
  /** Every export re-mints component and configuration ids. */
  const stripIds = (x: string) =>
    x.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'UUID');
  const J540R = { designation: 'J540R', manufacturer: 'AeroTech', diameter: 0.054, length: 0.32, delay: 10 };
  const J460T = { designation: 'J460T', manufacturer: 'AeroTech', diameter: 0.054, length: 0.3, delay: 8 };
  /** cfg-a is the file's default and carries no value of its own; cfg-b carries 7.48 kg on its motor. */
  const cfgA: OrkExportConfig = { id: 'cfg-a', name: 'Club field', isDefault: true, motors: { mmt: J540R } };
  const cfgB: OrkExportConfig = { id: 'cfg-b', name: 'Demo day', isDefault: false, motors: { mmt: { ...J460T, padMassKg: 7.48 } } };
  const AIRFRAME = { massKg: 9.308, cgM: 0.9 };
  const byId = (back: ReturnType<typeof importOrk>, id: string) => back.configs.find((c) => c.id === id);
  /** What v0.116/v0.117 wrote: one attribute-less tag beside the airframe figures. */
  const withBareTag = (xml: string, kg = 10.574) =>
    xml.replace('<measuredcg>0.9</measuredcg>', `<measuredcg>0.9</measuredcg>\n    <measuredpadmass>${kg}</measuredpadmass>`);

  it('writes one element per configuration, keyed by its configid, and reads each back onto that configuration', () => {
    // cfg-a is active, so its value comes from the LIVE working set (`motors`); cfg-b's from its own map.
    const xml = exportOrk({
      name: 'Weighed', tree, motors: { mmt: { ...J540R, padMassKg: 10.574 } },
      configs: [cfgA, cfgB], activeConfigId: 'cfg-a', measured: AIRFRAME,
    });
    expect(xml).toMatch(/<measuredpadmass configid="cfg-a">10\.574<\/measuredpadmass>/);
    expect(xml).toMatch(/<measuredpadmass configid="cfg-b">7\.48<\/measuredpadmass>/);
    expect(xml.match(/<measuredpadmass/g)).toHaveLength(2);
    const back = importOrk(xml);
    expect(byId(back, 'cfg-a')?.padMassKg).toBeCloseTo(10.574, 12);
    expect(byId(back, 'cfg-b')?.padMassKg).toBeCloseTo(7.48, 12);
    // The airframe pair is two fields again; nothing is flagged legacy; no note.
    expect(Object.keys(back.measured!)).toEqual(['massKg', 'cgM']);
    expect(back.configs.every((c) => c.padMassLegacy === undefined)).toBe(true);
    expect(back.notes.some((n) => /pad mass/.test(n))).toBe(false);
  });

  it("the elements sit after <measuredcg> and before the first <motorconfiguration>, the default configuration's first", () => {
    // default="true" has always ridden the ACTIVE configuration, so with cfg-a first in file
    // order and cfg-b active, cfg-b's element must lead: a v0.116/v0.117 reader takes the first
    // element in document order and applies it to the configuration it opens by default.
    const xml = exportOrk({
      name: 'Weighed', tree, motors: { mmt: { ...J460T, padMassKg: 7.48 } },
      configs: [{ ...cfgA, motors: { mmt: { ...J540R, padMassKg: 10.574 } } }, cfgB],
      activeConfigId: 'cfg-b', measured: AIRFRAME,
    });
    expect(xml).toContain('<motorconfiguration configid="cfg-b" default="true">');
    const cg = xml.indexOf('<measuredcg>');
    const b = xml.indexOf('<measuredpadmass configid="cfg-b">');
    const a = xml.indexOf('<measuredpadmass configid="cfg-a">');
    expect(cg).toBeGreaterThan(-1);
    expect(b).toBeGreaterThan(cg);
    expect(a).toBeGreaterThan(b);
    expect(xml.indexOf('<motorconfiguration')).toBeGreaterThan(a);
    // No active configuration and no live set: the file's own default leads.
    const xml2 = exportOrk({
      name: 'Weighed', tree, motors: {},
      configs: [{ ...cfgA, isDefault: false, motors: { mmt: { ...J540R, padMassKg: 10.574 } } }, { ...cfgB, isDefault: true }],
      activeConfigId: null,
    });
    expect(xml2).toContain('<motorconfiguration configid="cfg-b" default="true">');
    expect(xml2.indexOf('<measuredpadmass configid="cfg-b">')).toBeLessThan(xml2.indexOf('<measuredpadmass configid="cfg-a">'));
  });

  it('writes nothing when no motor carries a pad mass, and a zero, negative or NaN value writes nothing either', () => {
    // A design without a pad mass must export EXACTLY what v0.117 exported.
    const input = {
      name: 'Weighed', tree, motors: { mmt: J540R },
      configs: [cfgA, { ...cfgB, motors: { mmt: J460T } }], activeConfigId: 'cfg-a', measured: AIRFRAME,
    };
    const without = exportOrk(input);
    expect(without).not.toMatch(/measuredpadmass/);
    for (const bad of [0, -3, Number.NaN]) {
      const withBad = exportOrk({ ...input, motors: { mmt: { ...J540R, padMassKg: bad } } });
      expect(stripIds(withBad)).toBe(stripIds(without));
    }
    // The classic no-configs path — what a design built in the app writes.
    const classic = exportOrk({ name: 'Weighed', tree, motors: { mmt: J540R } });
    expect(classic).not.toMatch(/measuredpadmass/);
    expect(stripIds(exportOrk({ name: 'Weighed', tree, motors: { mmt: { ...J540R, padMassKg: 0 } } }))).toBe(stripIds(classic));
  });

  it('the classic no-configs export keys it to the minted configuration and re-imports onto it', () => {
    const xml = exportOrk({ name: 'Weighed', tree, motors: { mmt: { ...J540R, padMassKg: 10.574 } } });
    const m = xml.match(/<measuredpadmass configid="([^"]+)">10\.574<\/measuredpadmass>/);
    expect(m).not.toBeNull();
    const minted = m![1]!;
    expect(xml).toContain(`<motorconfiguration configid="${minted}" default="true">`);
    const back = importOrk(xml);
    expect(back.configs).toHaveLength(1);
    expect(back.chosenConfigId).toBe(minted);
    expect(back.configs[0]?.padMassKg).toBeCloseTo(10.574, 12);
    expect(back.configs[0]?.padMassLegacy).toBeUndefined();
  });

  it("active = none with motors loaded: the minted configuration carries it and the file's own does not", () => {
    const xml = exportOrk({
      name: 'Weighed', tree, motors: { mmt: { ...J460T, padMassKg: 7.48 } }, configs: [cfgA], activeConfigId: null,
    });
    expect(xml.match(/<measuredpadmass/g)).toHaveLength(1);
    expect(xml).not.toMatch(/<measuredpadmass configid="cfg-a">/);
    const back = importOrk(xml);
    expect(back.configs).toHaveLength(2);
    const minted = back.configs.find((c) => c.id !== 'cfg-a')!;
    expect(minted.isDefault).toBe(true);
    expect(back.chosenConfigId).toBe(minted.id);
    expect(minted.padMassKg).toBeCloseTo(7.48, 12);
    expect(byId(back, 'cfg-a')?.padMassKg).toBeUndefined();
  });

  it("the v0.116 attribute-less form lands on the file's default configuration, flagged legacy, with a note", () => {
    const clean = exportOrk({
      name: 'Weighed', tree, motors: { mmt: J460T },
      configs: [cfgA, { ...cfgB, motors: { mmt: J460T } }], activeConfigId: 'cfg-b', measured: AIRFRAME,
    });
    expect(clean).not.toMatch(/measuredpadmass/);
    const back = importOrk(withBareTag(clean));
    // default="true" rode the active configuration, cfg-b — that is the one a v0.116 build opened.
    expect(byId(back, 'cfg-b')?.padMassKg).toBeCloseTo(10.574, 12);
    expect(byId(back, 'cfg-b')?.padMassLegacy).toBe(true);
    expect(byId(back, 'cfg-a')?.padMassKg).toBeUndefined();
    expect(back.notes).toContainEqual(expect.stringContaining('saved by an earlier version'));
    expect(back.notes).toContainEqual(expect.stringContaining('“Demo day”'));
    // The airframe pair is untouched, and the reader no longer reports a third figure.
    expect(back.measured).toEqual(AIRFRAME);
    expect(Object.keys(back.measured!)).toEqual(['massKg', 'cgM']);
  });

  it('an attribute-less form in a file that declares no configuration is dropped with a note', () => {
    // No shipped build writes this: every v0.116/v0.117 file declares at least one
    // <motorconfiguration> because the writer always minted one. A hand-rolled file might.
    const clean = exportOrk({ name: 'Weighed', tree, motors: {}, measured: AIRFRAME });
    const noConfigs = clean.replace(/<motorconfiguration[\s\S]*?<\/motorconfiguration>\n/, '');
    expect(noConfigs).not.toContain('<motorconfiguration');
    const back = importOrk(withBareTag(noConfigs));
    expect(back.configs).toEqual([]);
    expect(back.notes).toContainEqual(expect.stringContaining('belongs to no flight configuration'));
    expect(back.measured).toEqual(AIRFRAME);
  });

  it('a configid the file does not declare is dropped with a note', () => {
    const clean = exportOrk({ name: 'Weighed', tree, motors: { mmt: J540R }, configs: [cfgA], activeConfigId: 'cfg-a' });
    const ghost = clean.replace('<motorconfiguration',
      '<measuredpadmass configid="ghost">10.574</measuredpadmass>\n    <motorconfiguration');
    const back = importOrk(ghost);
    expect(byId(back, 'cfg-a')?.padMassKg).toBeUndefined();
    expect(back.notes).toContainEqual(expect.stringContaining('names a flight configuration this file does not declare'));
  });

  it("nonsense is ignored: '-3', '0', 'nope' — and the airframe figures survive a bad pad mass", () => {
    const good = exportOrk({
      name: 'Weighed', tree, motors: { mmt: { ...J540R, padMassKg: 10.574 } },
      configs: [cfgA], activeConfigId: 'cfg-a', measured: AIRFRAME,
    });
    const swap = (to: string) => good.replace(
      '<measuredpadmass configid="cfg-a">10.574</measuredpadmass>',
      `<measuredpadmass configid="cfg-a">${to}</measuredpadmass>`);
    for (const bad of ['-3', '0', 'nope']) {
      const back = importOrk(swap(bad));
      expect(byId(back, 'cfg-a')?.padMassKg).toBeUndefined();
      expect(byId(back, 'cfg-a')?.padMassLegacy).toBeUndefined();
      expect(back.measured).toEqual(AIRFRAME);
    }
  });

  it('the two airframe figures still round-trip on their own', () => {
    const xml = exportOrk({ name: 'Weighed', tree, measured: AIRFRAME });
    expect(xml).toMatch(/<measuredmass>9\.308<\/measuredmass>/);
    expect(xml).toMatch(/<measuredcg>0\.9<\/measuredcg>/);
    expect(xml).not.toMatch(/measuredpadmass/);
    const back = importOrk(xml);
    expect(back.measured).toEqual(AIRFRAME);
    expect(back.configs[0]?.padMassKg).toBeUndefined();
  });

  it('<motor> elements never carry a pad mass', () => {
    const xml = exportOrk({
      name: 'Weighed', tree, motors: { mmt: { ...J540R, padMassKg: 10.574 } },
      configs: [cfgA, cfgB], activeConfigId: 'cfg-a',
    });
    const mounts = xml.match(/<motormount>[\s\S]*?<\/motormount>/g) ?? [];
    expect(mounts.length).toBeGreaterThan(0);
    for (const mount of mounts) {
      expect(mount).toMatch(/<motor configid="cfg-a">/);
      expect(mount).not.toMatch(/padmass/i);
      expect(mount).not.toContain('10.574');
      expect(mount).not.toContain('7.48');
    }
    // ...and the reader never puts one on a motor reference: it belongs to the configuration.
    const back = importOrk(xml);
    for (const c of back.configs) {
      for (const ref of Object.values(c.motors)) expect(ref.padMassKg).toBeUndefined();
    }
  });
});

/**
 * The weather design review (package B3, 2026-09-22). A blank temperature or
 * pressure flies the STANDARD value for the site altitude (atmosphere.ts
 * padAir, since v0.122), but the .ork writer filled a blank with SEA-LEVEL
 * values — `(temperatureC ?? 15) + 273.15`, `(pressureHPa ?? 1013.25) * 100` —
 * so a 2,682 m site with only the temperature typed re-opened (here and in
 * desktop) at sea-level pressure: 1.1644 kg/m³ against the 0.83878 it flew.
 */
describe('.ork <atmosphere> carries the pad air the flight flies', () => {
  const SIMPLE_TREE = {
    name: 'Hi',
    components: [{
      type: 'stage' as const, name: 'Sustainer',
      children: [
        { type: 'nosecone' as const, length: 0.07, aftRadius: 0.012, thickness: 0.002 },
        { type: 'bodytube' as const, length: 0.3, outerRadius: 0.012, thickness: 0.0005 },
      ],
    }],
  };
  const site = (temperatureC: number | null, pressureHPa: number | null) => ({
    launchRodLengthM: 1, launchRodAngleDeg: 0, windAverage: 2, windStdDev: 0.2,
    launchAltitudeM: 2682, temperatureC, pressureHPa, latitudeDeg: 39,
  });
  const roundTrip = (temperatureC: number | null, pressureHPa: number | null) =>
    importOrk(exportOrk({ name: 'Hi', tree: SIMPLE_TREE, launch: site(temperatureC, pressureHPa) })).launch!;

  it('writes the site-standard pressure for a blank one, and re-opens it blank', async () => {
    const { siteAirDensity } = await import('./recoverySizing.js');
    const { isaPressurePa } = await import('./atmosphere.js');
    const xml = exportOrk({ name: 'Hi', tree: SIMPLE_TREE, launch: site(30, null) });
    expect(xml).toContain('<basetemperature>303.15</basetemperature>');
    expect(xml).toContain(`<basepressure>${isaPressurePa(2682)}</basepressure>`);
    expect(siteAirDensity(site(30, null))).toBeCloseTo(0.83878, 5);
    const back = roundTrip(30, null);
    expect(back.pressureHPa).toBeNull();
    expect(back.temperatureC).toBeCloseTo(30, 9);
    expect(siteAirDensity({ launchAltitudeM: back.launchAltitudeM!, temperatureC: back.temperatureC ?? null,
      pressureHPa: back.pressureHPa ?? null })).toBeCloseTo(0.83878, 5);
  });

  it('does the same for a blank temperature', async () => {
    const { isaTemperatureK } = await import('./atmosphere.js');
    const xml = exportOrk({ name: 'Hi', tree: SIMPLE_TREE, launch: site(null, 700) });
    expect(xml).toContain(`<basetemperature>${isaTemperatureK(2682)}</basetemperature>`);
    const back = roundTrip(null, 700);
    expect(back.temperatureC).toBeNull();
    expect(back.pressureHPa).toBeCloseTo(700, 9);
  });

  it('keeps BOTH values when both are typed, even at the standard ones', async () => {
    const { isaPressurePa, isaTemperatureK } = await import('./atmosphere.js');
    const back = roundTrip(isaTemperatureK(2682) - 273.15, isaPressurePa(2682) / 100);
    expect(back.temperatureC).not.toBeNull();
    expect(back.pressureHPa).not.toBeNull();
  });

  it('writes ISA when neither is typed, as before', () => {
    const xml = exportOrk({ name: 'Hi', tree: SIMPLE_TREE, launch: site(null, null) });
    expect(xml).toContain('<atmosphere model="isa"/>');
  });

  it('keeps a desktop file’s sea-level fill at a high site, which desktop flies', () => {
    // Desktop's own "both or ISA": 101325 Pa beside a typed temperature at
    // 1,500 m is what desktop flies, and not the site's standard, so it stays.
    const xml = exportOrk({ name: 'Hi', tree: SIMPLE_TREE, launch: { ...site(20, 1013.25), launchAltitudeM: 1500 } });
    const back = importOrk(xml).launch!;
    expect(back.pressureHPa).toBeCloseTo(1013.25, 9);
    expect(back.temperatureC).toBeCloseTo(20, 9);
  });

  /*
   * Audit 2026-09-22 review: the reader first INFERRED a blank from a value
   * equal to the site's standard, which also blanked typed values — at sea
   * level, a typed 1013.25 hPa (desktop's own default pressure) beside 20 °C,
   * or a typed 15 °C beside 1000 hPa. The writer now names the field it filled.
   */
  const atSeaLevel = (temperatureC: number | null, pressureHPa: number | null) =>
    ({ ...site(temperatureC, pressureHPa), launchAltitudeM: 0 });

  it('names the field it filled in a blank="…" attribute, and only then', () => {
    expect(exportOrk({ name: 'Hi', tree: SIMPLE_TREE, launch: site(30, null) }))
      .toContain('<atmosphere model="extendedisa" blank="pressure">');
    expect(exportOrk({ name: 'Hi', tree: SIMPLE_TREE, launch: site(null, 700) }))
      .toContain('<atmosphere model="extendedisa" blank="temperature">');
    expect(exportOrk({ name: 'Hi', tree: SIMPLE_TREE, launch: site(20, 800) }))
      .toContain('<atmosphere model="extendedisa">');
  });

  it('keeps a TYPED value that happens to be the site standard', () => {
    for (const [t, p] of [[20, 1013.25], [15, 1000]] as const) {
      const back = importOrk(exportOrk({ name: 'Hi', tree: SIMPLE_TREE, launch: atSeaLevel(t, p) })).launch!;
      expect(back.temperatureC).toBeCloseTo(t, 9);
      expect(back.pressureHPa).toBeCloseTo(p, 9);
    }
  });

  it('keeps desktop’s default pressure beside a typed temperature at sea level', () => {
    // Desktop writes no marker: 101325 Pa there is a value, not a blank.
    const xml = exportOrk({ name: 'Hi', tree: SIMPLE_TREE, launch: atSeaLevel(20, 1013.25) })
      .replace(/ blank="[a-z]+"/, '');
    expect(importOrk(xml).launch!.pressureHPa).toBeCloseTo(1013.25, 9);
  });

  it('keeps the blank at sea level, where the standard is a round number', () => {
    const back = importOrk(exportOrk({ name: 'Hi', tree: SIMPLE_TREE, launch: atSeaLevel(20, null) })).launch!;
    expect(back.pressureHPa).toBeNull();
    expect(back.temperatureC).toBeCloseTo(20, 9);
  });

  it('never throws away a number the marker sits beside but the writer did not fill', () => {
    // A hand-edited value under a stale marker is a value.
    const xml = exportOrk({ name: 'Hi', tree: SIMPLE_TREE, launch: site(30, null) })
      .replace(/<basepressure>[^<]*<\/basepressure>/, '<basepressure>75000</basepressure>');
    expect(importOrk(xml).launch!.pressureHPa).toBeCloseTo(750, 9);
  });
});

describe('guide allowance OpenRocket extension', () => {
  const SIMPLE_TREE: RocketTree = { components: [{ type: 'bodytube', length: 0.5, outerRadius: 0.02 }] };
  const launch = { launchRodLengthM: 1, launchRodAngleDeg: 0, windAverage: 0, windStdDev: 0,
    launchAltitudeM: 0, temperatureC: null, pressureHPa: null, latitudeDeg: 45 };
  it.each([undefined, true, false])('round-trips allowance %s', (launchGuideAllowance) => {
    const xml = exportOrk({ name: 'Guides', tree: SIMPLE_TREE, launch: { ...launch, launchGuideAllowance } });
    expect(xml).toContain('<launchguideallowance>' + (launchGuideAllowance !== false) + '</launchguideallowance>');
    expect(importOrk(xml).launch!.launchGuideAllowance).toBe(launchGuideAllowance !== false);
  });
  it('opens a file missing the extension with allowance on', () => {
    const xml = exportOrk({ name: 'Old guides', tree: SIMPLE_TREE, launch: { ...launch, launchGuideAllowance: false } });
    expect(importOrk(xml.replace(/<launchguideallowance>.*?<\/launchguideallowance>/g, '')).launch!.launchGuideAllowance).toBe(true);
  });
});

/**
 * A part with NO position is written where it flies (2026-10-01). The writer
 * used one default per element, and for the app's own two extension elements
 * it was 'middle': a shroud with no position flies as a fin set from the
 * BOTTOM of its tube, a protuberance from its TOP (treeModel engineTree), so
 * saving and reopening moved either one, and its mass, in the simulation.
 */
describe('.ork export — a part with no position', () => {
  it('writes a shroud from the bottom and a protuberance from the top, as they fly', () => {
    const tree = {
      name: 'NP',
      components: [{
        type: 'stage', id: 's', name: 'Sustainer',
        children: [{
          type: 'bodytube', id: 'b', length: 0.4, outerRadius: 0.0125, thickness: 0.0005,
          children: [
            { type: 'fairing', id: 'f', length: 0.08, width: 0.025, height: 0.02 },
            { type: 'protuberance', id: 'p', length: 0.06, width: 0.02, height: 0.01 },
            { type: 'tubecoupler', id: 'c', length: 0.05, thickness: 0.0005 },
          ],
        }],
      }],
    } as unknown as RocketTree;
    const all = flatten(importOrk(exportOrk({ name: 'NP', tree })).tree.components);
    const at = (type: string) => all.find((c) => c.type === type)!.position;
    expect(at('fairing')).toEqual({ method: 'bottom', offset: 0 });
    expect(at('protuberance')).toEqual({ method: 'top', offset: 0 });
    // A desktop element: its default already agreed with the kernel.
    expect(at('tubecoupler')).toEqual({ method: 'bottom', offset: 0 });
  });
});


it('S1a-8 warns about an inactive stage in a single configuration', () => {
  const single = MULTI.replace(/<motorconfiguration configid="cfg-a"[\s\S]*?<\/motorconfiguration>/, '');
  const result = importOrk(single);
  expect(result.configs).toHaveLength(2); // cfg-a's motor references retain its undeclared configuration.
  expect(result.notes.filter((n) => n.includes('deactivates'))).toHaveLength(1);
  expect(result.notes.join(' ')).toContain('all stages fly');
  expect(importOrk(single.replace('active="false"', 'active="true"')).notes.join(' ')).not.toContain('deactivates');
});

describe('K2 stage activeness preservation', () => {
  it.each([true, false])('marks only surviving inactive-stage results outdated (data: %s)', (withData) => {
    const opened = importOrk(MULTI);
    const input = {
      name: opened.name, tree: opened.tree, launch: DEFAULT_CONDITIONS,
      activeConfigId: 'cfg-a', configs: opened.configs.map((c) => ({ ...c, motors: {} })),
      flightData: withData ? { 'cfg-a': { maxAltitude: 100 }, 'cfg-b': { maxAltitude: 200 } } : undefined,
    };
    const simulations = exportOrk(input).split('<simulation ').slice(1);
    expect(simulations).toHaveLength(2);
    expect(simulations[0]).toContain('<configid>cfg-a</configid>');
    expect(simulations[1]).toContain('<configid>cfg-b</configid>');
    expect(simulations[0]!.startsWith(`status="${withData ? 'uptodate' : 'notsimulated'}">`)).toBe(true);
    expect(simulations[1]!.startsWith(`status="${withData ? 'outdated' : 'notsimulated'}">`)).toBe(true);
    if (withData) {
      expect(simulations[1]).toContain('<flightdata maxaltitude="200"/>');
      const removed = exportOrk({ ...input, tree: { ...opened.tree, components: [opened.tree.components[0]!] } });
      expect(removed.split('<simulation ').slice(1).every((s) => s.startsWith('status="uptodate">'))).toBe(true);
    }
  });

  it.each(['cfg-a', 'cfg-b'])('round-trips every configuration while %s is selected', (activeConfigId) => {
    const opened = importOrk(MULTI, { configId: activeConfigId });
    const notes: string[] = [];
    const xml = exportOrk({
      name: opened.name, tree: opened.tree, activeConfigId, notes,
      configs: opened.configs.map((c) => ({ ...c, motors: {} })),
    });
    const reopened = importOrk(xml, { configId: activeConfigId });
    const boosterId = reopened.tree.components[1]!.id!;
    expect(reopened.configs.find((c) => c.id === 'cfg-a')?.stageActiveness?.[boosterId]).toBe(true);
    expect(reopened.configs.find((c) => c.id === 'cfg-b')?.stageActiveness?.[boosterId]).toBe(false);
    expect(notes).toEqual(['Inactive stages are preserved in this .ork file. The app does not apply stage activeness, so all stages fly in its simulation. Results for configurations with inactive stages are written as outdated because the app flew all stages; run them again in OpenRocket.']);
  });

  it('keeps parallel booster flags on their node after serial stages are reordered or removed', () => {
    const xml = `<openrocket><rocket>
      <motorconfiguration configid="A"><stage number="0" active="true"/><stage number="1" active="false"/><stage number="2" active="true"/></motorconfiguration>
      <subcomponents><stage><name>Core</name><subcomponents><bodytube><subcomponents>
        <parallelstage><name>Strap-on</name><subcomponents><bodytube/></subcomponents></parallelstage>
      </subcomponents></bodytube></subcomponents></stage><stage><name>Lower</name><subcomponents><bodytube/></subcomponents></stage></subcomponents>
    </rocket></openrocket>`;
    const opened = importOrk(xml);
    const configs = opened.configs.map((c) => ({ ...c, motors: {} }));
    const strap = flatten(opened.tree.components).find((n) => n.type === 'parallelstage')!;
    expect(configs[0]!.stageActiveness?.[strap.id!]).toBe(false);
    for (const components of [[...opened.tree.components].reverse(), [opened.tree.components[0]!]]) {
      const saved = exportOrk({ name: opened.name, tree: { ...opened.tree, components }, configs, activeConfigId: 'A' });
      const reopened = importOrk(saved);
      const stages = flatten(reopened.tree.components).filter((n) => n.type === 'stage' || n.type === 'parallelstage');
      expect(stages.map((n) => [n.name, reopened.configs[0]!.stageActiveness?.[n.id!]]))
        .toEqual(components.length === 2
          ? [['Lower', true], ['Core', true], ['Strap-on', false]]
          : [['Core', true], ['Strap-on', false]]);
    }
  });

  it('imports active="TRUE" as active', () => {
    const xml = MULTI.replace('<stage number="1" active="false"/>', '<stage number="1" active="TRUE"/>');
    const opened = importOrk(xml);
    const boosterId = opened.tree.components[1]!.id!;
    expect(opened.configs.find((c) => c.id === 'cfg-b')?.stageActiveness?.[boosterId]).toBe(true);
  });
});

describe('.ork radial placement fidelity', () => {
  const offsetTypes = ['innertube', 'masscomponent', 'parachute', 'streamer', 'shockcord'] as const;
  const ringTypes = ['tubecoupler', 'centeringring', 'bulkhead', 'engineblock'] as const;
  // Relative comparisons allow kernel rounding without pinning Node-specific floats.
  const relative = (actual: number, expected: number) => {
    expect(Number.isFinite(actual)).toBe(true);
    expect(Math.abs(actual - expected)).toBeLessThanOrEqual(Math.abs(expected) * 1e-9);
  };

  async function offsetRocket(type: ComponentNode['type'], radius: number, angle = 0, ballast = false) {
    const { OrkRocket } = await import('@online-openrocket/engine');
    const { engineTree } = await import('../tree/treeModel.js');
    const design: RocketTree = { components: [
      { type: 'nosecone', length: 0.25, aftRadius: 0.049, thickness: 0.002 },
      { type: 'bodytube', length: 0.9, outerRadius: 0.049, thickness: 0.0012, density: 950,
        children: [
          { type: 'freeformfinset', finCount: 4, thickness: 0.003, crossSection: 'rounded',
            points: [[0, 0], [0.07, 0.09], [0.14, 0.09], [0.14, 0]] },
          { type: 'innertube', id: 'mount', length: 0.2, outerRadius: 0.0155,
            thickness: 0.0005, motorMount: true, position: { method: 'bottom', offset: 0 } },
          { type, name: 'Offset part', overrideMass: 0.1, length: 0.02,
            outerRadius: 0.01, innerRadius: 0.005, thickness: 0.001,
            radialPosition: radius, radialDirection: angle },
          ...(ballast ? [{ type: 'masscomponent' as const, mass: 0.1, radialPosition: 0.03 }] : []),
        ] },
    ] };
    const imported = importOrk(exportOrk({ name: 'Radial placement', tree: design }));
    const rocket = OrkRocket.buildTree(engineTree(imported.tree));
    return { rocket, imported };
  }

  it.each(offsetTypes)(
    'uses imported %s offsets in the kernel roll inertia about the radial CG', async (type) => {
      const centre = (await offsetRocket(type, 0)).rocket.staticInfo();
      const displaced = (await offsetRocket(type, 0.03)).rocket.staticInfo();
      // Moving 0.1 kg by 30 mm shifts the whole-rocket radial CG by m*d/M.
      // 5e-13 kg m^2 allows arithmetic rounding, well below this displacement.
      const expected = 0.1 * 0.03 ** 2 * (1 - 0.1 / centre.massEmpty);
      expect(displaced.rotationalInertiaEmpty - centre.rotationalInertiaEmpty).toBeCloseTo(expected, 12);
      expect(displaced.massEmpty).toBeCloseTo(centre.massEmpty, 12);
      expect(displaced.cg).toBeCloseTo(centre.cg, 12);

      const aligned = (await offsetRocket(type, 0.03, 0, true)).rocket.staticInfo();
      const opposed = (await offsetRocket(type, 0.03, Math.PI, true)).rocket.staticInfo();
      // Opposing equal masses cancel the radial centroid; this also checks radians.
      expect(opposed.rotationalInertiaEmpty - aligned.rotationalInertiaEmpty)
        .toBeCloseTo(4 * 0.1 ** 2 * 0.03 ** 2 / aligned.massEmpty, 12);
    },
  );

  it.each(ringTypes)('keeps imported %s mass on the centerline like desktop OpenRocket', async (type) => {
    const centre = (await offsetRocket(type, 0, 0, true)).rocket.staticInfo();
    for (const direction of [0, Math.PI / 2, Math.PI]) {
      const displaced = (await offsetRocket(type, 0.03, direction, true)).rocket.staticInfo();
      relative(displaced.massEmpty, centre.massEmpty);
      relative(displaced.cg, centre.cg);
      relative(displaced.rotationalInertiaEmpty, centre.rotationalInertiaEmpty);
      relative(displaced.longitudinalInertiaEmpty, centre.longitudinalInertiaEmpty);
    }
  });

  it.each([...offsetTypes, ...ringTypes])('flies imported %s with desktop radial-placement parity', async (type) => {
    const fly = async (radius: number) => {
      const { rocket, imported } = await offsetRocket(type, radius);
      const mount = flatten(imported.tree.components).find(n => n.type === 'innertube')!;
      rocket.setMotorById(mount.id!, {
        designation: 'Radial29', diameter: 0.029, length: 0.2, cgX: 0.1, ejectionDelay: 8,
        times: [0, 0.05, 1.9, 2], thrusts: [0, 160, 160, 0], masses: [0.35, 0.345, 0.155, 0.15],
      });
      const info = rocket.staticInfo();
      const flight = rocket.simulate({ maxTime: 0.2, launchRodLength: 100,
        windAverage: 0, windStdDeviation: 0, randomSeed: 42, series: 'full' });
      expect(flight.series.time.length).toBeGreaterThan(2);
      expect(flight.series.time[0]).toBeCloseTo(0, 12);
      expect(flight.series['Ir']![0]).toBeCloseTo(info.rotationalInertia, 12);
      return flight.series;
    };
    const centre = await fly(0), displaced = await fly(0.03);
    expect(displaced.time).toEqual(centre.time);
    for (let i = 0; i < centre.time.length; i++) {
      relative(displaced.mass[i]!, centre.mass[i]!);
      relative(displaced.cgLocation[i]!, centre.cgLocation[i]!);
      if (ringTypes.some(ring => ring === type)) {
        relative(displaced['Ir']![i]!, centre['Ir']![i]!);
        relative(displaced['Il']![i]!, centre['Il']![i]!);
      } else {
        relative(displaced['Ir']![i]! - centre['Ir']![i]!,
          0.1 * 0.03 ** 2 * (1 - 0.1 / centre.mass[i]!));
      }
    }
  }, 30000);

  it.each([...offsetTypes, ...ringTypes])(
    'keeps %s offsets through saving and notes only centerline ring simulation', (type) => {
      const xml = '<openrocket><rocket><subcomponents><stage><subcomponents><bodytube><subcomponents>'
        + '<' + type + '><name>Offset part</name><radialposition>0.02</radialposition><radialdirection>90</radialdirection></' + type + '>'
        + '</subcomponents></bodytube></subcomponents></stage></subcomponents></rocket></openrocket>';
      const result = importOrk(xml);
      const node = flatten(result.tree.components).find(n => n.type === type)!;
      expect(node['radialPosition']).toBeCloseTo(0.02, 12);
      expect(node['radialDirection']).toBeCloseTo(Math.PI / 2, 12);
      const expectedNotes = ringTypes.some(ring => ring === type)
        ? ['“Offset part”: its radial offset is kept when saving .ork, but the app and desktop OpenRocket both fly this part on the centerline, so the offset does not affect the simulated inertia.']
        : [];
      expect(result.notes.filter(note => /centerline/.test(note))).toEqual(expectedNotes);
      const back = importOrk(exportOrk({ name: result.name, tree: result.tree }));
      const saved = flatten(back.tree.components).find(n => n.type === type)!;
      expect(saved['radialPosition']).toBeCloseTo(0.02, 12);
      expect(saved['radialDirection']).toBeCloseTo(Math.PI / 2, 12);
      expect(back.notes.filter(note => /centerline/.test(note))).toEqual(expectedNotes);
      expect(importOrk(xml.replace('<radialposition>0.02', '<radialposition>0')).notes.join(' '))
        .not.toMatch(/centerline/);
    },
  );
});

describe('.ork numeric field syntax', () => {
  const tube = (length: string, radius = '0.025') => '<openrocket><rocket><subcomponents><stage><subcomponents>'
    + '<bodytube><name>Tube</name><length>' + length + '</length><radius>' + radius + '</radius></bodytube>'
    + '</subcomponents></stage></subcomponents></rocket></openrocket>';

  it.each(['garbage 0.5', '1 2', 'auto 0.5', 'garbage', '0x10', ''])('defaults and reports invalid length %j', value => {
    const result = importOrk(tube(value));
    expect(firstStageChildren(result)[0]!['length']).toBeCloseTo(0.2, 12);
    expect(result.notes.join(' ')).toMatch(/Tube.*invalid <length> value.*default \(200 mm \[7\.874 in\]\)/);
  });

  it.each(['0.5', ' 5e-1 '])('keeps a decimal length %j and automatic radius suffix', value => {
    const result = importOrk(tube(value, 'auto 0.025'));
    expect(firstStageChildren(result)[0]!['length']).toBeCloseTo(0.5, 12);
    expect(firstStageChildren(result)[0]!['outerRadius']).toBeCloseTo(0.025, 12);
    expect(result.notes.join(' ')).not.toMatch(/invalid <(length|radius)>/);
  });

  it('reports malformed fields read by component helpers', () => {
    const result = importOrk(tube('0.5').replace('</bodytube>', '<subcomponents><freeformfinset>'
      + '<rotation>junk 90</rotation><finpoints><point x="0" y="0"/><point x="0.02" y="0.03"/>'
      + '<point x="0.05" y="0"/></finpoints></freeformfinset></subcomponents></bodytube>'));
    const fin = flatten(result.tree.components).find(n => n.type === 'freeformfinset')!;
    expect(fin['rotation'] ?? 0).toBe(0);
    expect(result.notes.join(' ')).toMatch(/invalid <rotation>/);
  });
});


describe('Round 1 catalogue-linked automatic rings', () => {
  it.each(['centeringring', 'bulkhead', 'tubecoupler', 'engineblock'] as const)('S7c-1 imports desktop automatic %s without catalogue radii', async type => {
    const rows = await loadPresets();
    const kind = { centeringring: 'CenteringRing', bulkhead: 'BulkHead', tubecoupler: 'TubeCoupler', engineblock: 'EngineBlock' }[type];
    const row = rows.find(p => p.kind === kind && p.partNo === 'CR5060-W') ?? rows.find(p => p.kind === kind)!;
    const xml = '<openrocket version="1.10" creator="OpenRocket 24.12"><rocket><name>Auto</name>'
      + '<subcomponents><stage><name>S</name><subcomponents><bodytube><name>B</name>'
      + '<length>0.3</length><radius>0.03245</radius><thickness>0.0005</thickness><subcomponents>'
      + '<' + type + '><name>Automatic ring</name><length>0.003175</length>'
      + '<material type="bulk" density="680">Test</material>'
      + '<preset manufacturer="' + row.manufacturer + '" partno="' + row.partNo + '" digest="test"/>'
      + '<outerradius>auto</outerradius><innerradius>auto</innerradius></' + type + '>'
      + '</subcomponents></bodytube></subcomponents></stage></subcomponents></rocket></openrocket>';
    const imported = importOrk(xml, { presets: rows });
    const ring = flatten(imported.tree.components).find(n => n.type === type)!;
    expect(ring['presetPartNo']).toBe(row.partNo);
    expect(ring['outerRadius']).toBeUndefined();
    expect(ring['innerRadius']).toBeUndefined();
    expect(imported.notes.join(' ')).not.toMatch(/took [^.]*radius/);
    const explicit = importOrk(xml.replace('<outerradius>auto</outerradius>', '<outerradius>0.02</outerradius>'), { presets: rows });
    expect(flatten(explicit.tree.components).find(n => n.type === type)!['outerRadius']).toBeCloseTo(0.02);
    expect(exportOrk({ ...imported, launch: undefined })).toContain('<outerradius>auto</outerradius>');
  });
});

describe('ORK lane shared-reader regressions', () => {
  const flat = (nodes: ComponentNode[]): ComponentNode[] => nodes.flatMap(n => [n, ...flat(n.children ?? [])]);
  const wrap = (parts: string, conditions = '', stage = '') => `<openrocket version="1.10"><rocket><name>Audit</name>
    <motorconfiguration configid="one" default="true"/><subcomponents><stage>${stage}<subcomponents>
    <bodytube><length>0.3</length><radius>0.03</radius><subcomponents>${parts}</subcomponents></bodytube>
    </subcomponents></stage></subcomponents></rocket>${conditions ? `<simulations><simulation><conditions>
    <configid>one</configid>${conditions}</conditions></simulation></simulations>` : ''}</openrocket>`;
  const first = (parts: string, type: string) => flat(importOrk(wrap(parts)).tree.components).find(n => n.type === type)!;

  describe('ORK audit import regressions', () => {
    it('r3 replays blank numeric fields in bare and named deployment, separation and ignition', () => {
      const repeated = (tag: string, value: number) => `<${tag}>${value}</${tag}><${tag}/>`;
      const r = importOrk(wrap(`<parachute>${repeated('deployaltitude', 500)}${repeated('deploydelay', 3)}
        <deploymentconfiguration configid="one">${repeated('deployaltitude', 600)}${repeated('deploydelay', 4)}</deploymentconfiguration>
        </parachute><parallelstage>${repeated('separationaltitude', 400)}${repeated('separationdelay', 2)}
        <separationconfiguration configid="one">${repeated('separationaltitude', 450)}${repeated('separationdelay', 5)}</separationconfiguration>
        <subcomponents><bodytube/></subcomponents></parallelstage><innertube><motormount>
        ${repeated('ignitiondelay', 6)}<motor configid="one"><designation>X</designation><delay>4</delay></motor>
        <ignitionconfiguration configid="one">${repeated('ignitiondelay', 7)}</ignitionconfiguration></motormount></innertube>
        <shockcord><packedlength>0.04</packedlength><packedlength/></shockcord>`));
      const nodes = flat(r.tree.components);
      expect(nodes.find(n => n.type === 'parachute')).toMatchObject({ deployAltitude: 500, deployDelay: 3 });
      expect(Object.values(r.configs[0]!.deployments)).toEqual([{ deployEvent: 'ejection', deployAltitude: 600, deployDelay: 4 }]);
      expect(nodes.find(n => n.type === 'parallelstage')).toMatchObject({ separationAltitude: 400, separationDelay: 2 });
      expect(Object.values(r.configs[0]!.separations)).toEqual([{ separationEvent: 'ejection', separationAltitude: 450, separationDelay: 5 }]);
      expect(Object.values(r.motors)[0]).toMatchObject({ ignitionDelay: 7 });
      expect(Object.values(r.tree.ignitionDefaults!)[0]).toMatchObject({ delay: 6 });
      expect(nodes.find(n => n.type === 'shockcord')!['packedLength']).toBeCloseTo(0.04);
      for (const tag of ['deployaltitude', 'deploydelay', 'separationaltitude', 'separationdelay', 'ignitiondelay', 'packedlength']) {
        expect(r.notes.join(' ')).toContain(`invalid <${tag}>`);
      }
    });

    it.each(['podset', 'parallelstage', 'boosterset'].flatMap(tag => ['radius', 'angle'].map(kind => [tag, kind])))('r3 keeps %s %s method/value pairs from the same valid setter', (tag, kind) => {
      for (const invalid of ['bad', '', '0<x>.1</x>']) {
        const r = importOrk(wrap(`<${tag}><radiusoffset method="relative">0.02</radiusoffset>
          ${kind === 'radius' ? `<radiusoffset method="free">${invalid}</radiusoffset>` : ''}<angleoffset method="fixed">30</angleoffset>
          ${kind === 'angle' ? `<angleoffset method="relative">${invalid}</angleoffset>` : ''}<subcomponents><bodytube/></subcomponents></${tag}>`));
        const node = flat(r.tree.components).find(n => n.type === (tag === 'podset' ? tag : 'parallelstage'))!;
        expect(node).toMatchObject({ radiusMethod: 'relative', radiusOffset: 0.02 });
        expect(node['angleOffset']).toBeCloseTo(Math.PI / 6);
        if (tag !== 'podset') expect(node['angleMethod']).toBe('fixed');
        expect(r.notes.join(' ')).toContain(`invalid <${kind}offset>`);
      }
    });

    it.each(['nosecone', 'transition', 'bodytube'])('r3 replays filled and numeric %s thickness, refusing descendants', tag => {
      for (const [fields, filled, thickness] of [
        ['<thickness>filled</thickness><thickness>bad</thickness>', true, undefined],
        ['<thickness>0.003</thickness><thickness>filled</thickness><thickness/>', true, undefined],
        ['<thickness>filled</thickness><thickness>0.004</thickness><thickness>bad</thickness>', false, 0.004],
        ['<thickness>0.003</thickness><thickness>fill<x>ed</x></thickness>', false, 0.003],
      ] as const) {
        const r = importOrk(wrap(`<${tag}><name>Thickness test</name>${fields}</${tag}>`));
        const node = flat(r.tree.components).find(n => n.name === 'Thickness test')!;
        expect(node['filled'] === true).toBe(filled);
        if (thickness !== undefined) expect(node['thickness']).toBeCloseTo(thickness);
        expect(r.notes.join(' ')).toContain('invalid <thickness>');
      }
    });

    it.each([['parachute', 'linelength', 'lineLength'], ['shockcord', 'cordlength', 'cordLength']] as const)(
      'r3 replays %s automatic lengths and refuses descendant keywords', (tag, field, key) => {
        for (const fields of [`<${field}>auto</${field}><${field}>bad</${field}>`,
          `<${field}>0.8</${field}><${field}>auto</${field}><${field}/>`]) {
          const r = importOrk(wrap(`<${tag}>${fields}</${tag}>`));
          expect(r.notes.join(' ')).toContain('automatic recovery lengths');
          expect(r.notes.join(' ')).toContain(`invalid <${field}>`);
        }
        const r = importOrk(wrap(`<${tag}><${field}>auto</${field}><${field}>0.8</${field}>
          <${field}>a<x>ut</x>o</${field}></${tag}>`));
        expect(flat(r.tree.components).find(n => n.type === tag)![key]).toBeCloseTo(0.8);
        expect(r.notes.join(' ')).not.toContain('automatic recovery lengths');
        expect(r.notes.join(' ')).toContain(`invalid <${field}>`);
      });

    it('r3 uses replayed solid thickness when resolving packed automatic radii', () => {
      const r = importOrk(wrap('<masscomponent><packedradius>auto</packedradius></masscomponent>').replace(
        '<radius>0.03</radius>', '<radius>0.03</radius><thickness>filled</thickness><thickness>bad</thickness>'));
      expect(flat(r.tree.components).find(n => n.type === 'masscomponent')!['radius']).toBeCloseTo(0.0125);
    });

    it.each(['measuredmass', 'measuredcg', 'measuredpadmass'])('r3 replays %s without concatenating descendants', tag => {
      const field = (value: string) => `<${tag}${tag === 'measuredpadmass' ? ' configid="one"' : ''}>${value}</${tag}>`;
      for (const previous of ['', field('0.4')]) {
        for (const invalid of ['0.5<x>1</x>', '']) {
          const r = importOrk(wrap('<innertube><motormount><motor configid="one"><designation>X</designation><delay>4</delay></motor></motormount></innertube>')
            .replace('<name>Audit</name>', `<name>Audit</name>${previous}${field(invalid)}`));
          const value = tag === 'measuredpadmass' ? r.configs[0]!.padMassKg
            : r.measured?.[tag === 'measuredmass' ? 'massKg' : 'cgM'];
          expect(value ?? null).toBe(previous ? 0.4 : null);
          expect(r.notes.join(' ')).toContain(`invalid <${tag}>`);
        }
      }
    });

    it('r3 rejects fractional tube-hole counts with a note and keeps a preceding integer', () => {
      for (const fields of ['<count>3.6</count>', '<count>3</count><count>3.6</count>']) {
        const r = importOrk(wrap('').replace('<radius>0.03</radius>', `<radius>0.03</radius>
          <mmrsim-tube-holes><hole>${fields}</hole></mmrsim-tube-holes>`));
        expect(flat(r.tree.components).find(n => String(n.type) === 'tubehole')!['holeCount']).toBe(fields.includes('<count>3</count>') ? 3 : 1);
        expect(r.notes.join(' ')).toContain('invalid <count>');
      }
    });

    it('r3 keeps the longitude blank marker with its successfully parsed value', () => {
      const r = importOrk(wrap('', '<launchlongitude typed="true">-80.6</launchlongitude><launchlongitude/>'));
      expect(r.launch?.longitudeDeg).toBeCloseTo(-80.6);
      expect(r.notes.join(' ')).toContain('invalid <launchlongitude>');
    });

    it.each(['podset', 'parallelstage', 'boosterset'])('F1-2 defaults missing/unknown %s radius methods to surface', tag => {
      for (const method of ['', ' method="bogus"', ' method="relative"']) {
        const node = first(`<${tag}><radiusoffset${method}>0.01</radiusoffset><subcomponents><bodytube/></subcomponents></${tag}>`,
          tag === 'boosterset' ? 'parallelstage' : tag);
        expect(node['radiusMethod']).toBe(method.includes('relative') ? 'relative' : 'surface');
        expect(node['radiusOffset']).toBeCloseTo(0.01);
      }
    });

    it.each(['mass', 'cg', 'cd'])('F1-3 replays legacy and modern %s flags in document order', quantity => {
      const key = { mass: 'overrideSubcomponentsMass', cg: 'overrideSubcomponentsCG', cd: 'overrideSubcomponentsCD' }[quantity]!;
      const legacy = '<overridesubcomponents>TRUE</overridesubcomponents>';
      const modern = `<overridesubcomponents${quantity}>false</overridesubcomponents${quantity}>`;
      for (const [flags, expected] of [[legacy + modern, false], [modern + legacy, true],
        [legacy + `<overridesubcomponents${quantity}>invalid</overridesubcomponents${quantity}>`, true]] as const) {
        expect(first(`<innertube>${flags}</innertube>`, 'innertube')[key] ?? false).toBe(expected);
      }
    });

    it('F2-2 replaces duplicate motors and deployment, layers separation and ignition, and reopens unchanged', () => {
      const motor = (name: string) => `<motor configid="one"><designation>${name}</designation><delay>5</delay></motor>`;
      const ignition = (fields: string) => `<ignitionconfiguration configid="one">${fields}</ignitionconfiguration>`;
      const parts = `<innertube><motormount><ignitionevent>launch</ignitionevent><ignitiondelay>4</ignitiondelay>
        ${motor('Old')}${ignition('<ignitionevent>never</ignitionevent>')}${motor('New')}
        ${ignition('<ignitionevent>burnout</ignitionevent>')}${ignition('<ignitiondelay>2</ignitiondelay>')}
        </motormount></innertube><parachute><deployaltitude>250</deployaltitude>
        <deploymentconfiguration configid="one"><deployevent>altitude</deployevent><deploydelay>3</deploydelay></deploymentconfiguration>
        <deploymentconfiguration configid="one"><deployevent>apogee</deployevent></deploymentconfiguration></parachute>
        <parallelstage><separationevent>never</separationevent>
        <separationconfiguration configid="one"><separationevent>burnout</separationevent></separationconfiguration>
        <separationconfiguration configid="one"><separationdelay>2</separationdelay></separationconfiguration>
        <subcomponents><bodytube/></subcomponents></parallelstage>`;
      let result = importOrk(wrap(parts));
      expect(result.notes.join(' ')).toMatch(/Duplicate.*motor.*one/);
      expect(result.notes.join(' ')).toMatch(/Duplicate.*deploymentconfiguration/);
      expect(result.notes.join(' ')).toMatch(/Duplicate.*separationconfiguration/);
      expect(result.notes.join(' ')).toMatch(/Duplicate.*ignitionconfiguration/);
      for (let pass = 0; pass < 2; pass++) {
        expect(Object.values(result.motors)[0]).toMatchObject({ designation: 'New', ignitionEvent: 'burnout', ignitionDelay: 2 });
        expect(Object.values(result.configs[0]!.deployments)).toEqual([{ deployEvent: 'apogee', deployAltitude: 250, deployDelay: 0 }]);
        expect(Object.values(result.configs[0]!.separations)).toEqual([{ separationEvent: 'burnout', separationDelay: 2, separationAltitude: 200 }]);
        result = importOrk(exportOrk({ ...result, launch: undefined, activeConfigId: result.chosenConfigId }));
      }
    });

    it('F2-2 a later motor resets an earlier ignition override', () => {
      const r = importOrk(wrap(`<innertube><motormount><ignitionevent>launch</ignitionevent><ignitiondelay>4</ignitiondelay>
        <motor configid="one"><designation>Old</designation><delay>5</delay></motor>
        <ignitionconfiguration configid="one"><ignitionevent>never</ignitionevent><ignitiondelay>2</ignitiondelay></ignitionconfiguration>
        <motor configid="one"><designation>New</designation><delay>5</delay></motor></motormount></innertube>`));
      expect(Object.values(r.motors)[0]).toMatchObject({ designation: 'New', ignitionEvent: 'launch', ignitionDelay: 4 });
    });

    it('F2-2 replaces repeated stage-mass snapshots', () => {
      const result = importOrk(wrap('', '', `<stagemassconfiguration configid="one"><overridemass>1</overridemass></stagemassconfiguration>
        <stagemassconfiguration configid="one"><overridemass>2</overridemass></stagemassconfiguration>`));
      expect(result.tree.components[0]!['overrideMass']).toBe(2);
      expect(result.notes.join(' ')).toMatch(/Duplicate.*stagemassconfiguration/);
    });

    it.each(['', ' model="unknown"'])('F2-3 uses ISA for atmosphere%s', model => {
      const r = importOrk(wrap('', `<atmosphere${model}><basetemperature>300</basetemperature><basepressure>90000</basepressure></atmosphere>`));
      expect(r.launch).toMatchObject({ temperatureC: null, pressureHPa: null });
      expect(r.notes.join(' ')).toMatch(/atmospher.*ISA/i);
      expect(kernelSimOptions({ ...DEFAULT_CONDITIONS, ...r.launch }).pressure).toBeUndefined();
    });

    it('F5-1 replays valid numeric scalars and keeps the last valid value after invalid text', () => {
      const r = importOrk(wrap('<innertube><length>0.3</length><length>0.5</length><length>invalid</length></innertube>'));
      expect(flat(r.tree.components).find(n => n.type === 'innertube')!['length']).toBeCloseTo(0.5);
      expect(r.notes.join(' ')).toContain('invalid <length>');
      expect(first('<innertube><length>0.3</length><length>0.5</length></innertube>', 'innertube')['length']).toBeCloseTo(0.5);
      expect(first('<tubecoupler><outerradius>0.01</outerradius><outerradius>auto</outerradius></tubecoupler>', 'tubecoupler')['outerRadius']).toBeUndefined();
    });

    it.each(['length', 'outerradius'])('F5-2 rejects element descendants inside numeric %s', tag => {
      const r = importOrk(wrap(`<tubecoupler><${tag}>0.5<x>1</x></${tag}></tubecoupler>`));
      const node = flat(r.tree.components).find(n => n.type === 'tubecoupler')!;
      expect(node[tag === 'length' ? 'length' : 'outerRadius']).not.toBe(0.51);
      expect(r.notes.join(' ')).toContain(`invalid <${tag}>`);
    });

    it('F5-1/F5-2 replays motor delay scalars and refuses descendant delay text', () => {
      const mount = (delays: string) => `<innertube><motormount><motor configid="one"><designation>X</designation>${delays}</motor></motormount></innertube>`;
      const good = importOrk(wrap(mount('<delay>4</delay><delay>6</delay><delay>bad</delay>')));
      expect(Object.values(good.motors)[0]!.delay).toBe(6);
      expect(good.notes.join(' ')).toContain('invalid <delay>');
      const bad = importOrk(wrap(mount('<delay>0.5<x>1</x></delay>')));
      expect(Object.values(bad.motors)[0]!.delay).toBe(Infinity);
      expect(bad.notes.join(' ')).toContain('is not a number');
    });

    it.each([
      ['trapezoidfinset', 'fincount', 'finCount', 3], ['ellipticalfinset', 'fincount', 'finCount', 3],
      ['freeformfinset', 'fincount', 'finCount', 3], ['tubefinset', 'fincount', 'finCount', 6],
      ['parachute', 'linecount', 'lineCount', 6], ['podset', 'instancecount', 'instanceCount', 2],
      ['parallelstage', 'instancecount', 'instanceCount', 2], ['centeringring', 'instancecount', 'instanceCount', 1],
      ['bulkhead', 'instancecount', 'instanceCount', 1], ['launchlug', 'instancecount', 'instanceCount', 1],
      ['railbutton', 'instancecount', 'instanceCount', 1],
      ['protuberance', 'count', 'count', 1],
    ] as const)('F5-3 rejects non-integer text for %s/%s', (type, tag, key, fallback) => {
      for (const value of ['3.6', '4.0', '4e0', '2147483648', '4']) {
        const r = importOrk(wrap(`<${type}><${tag}>${value}</${tag}></${type}>`));
        const nodes = flat(r.tree.components).filter(n => n.type === type);
        expect(nodes[0]![key] ?? 1).toBe(value === '4' ? 4 : fallback);
        expect(r.notes.join(' ').includes(`invalid <${tag}>`)).toBe(value !== '4');
      }
    });

    it('F6-3 names each retained field when conditions are partial', () => {
      const fromFile = { launchRodLengthM: 2 };
      const next = importedLaunch(DEFAULT_CONDITIONS, fromFile);
      expect(next.windAverage).toBe(DEFAULT_CONDITIONS.windAverage);
      const note = retainedLaunchNote('ork', DEFAULT_CONDITIONS, fromFile);
      expect(note).toContain('keeps the settings you had');
      expect(note).toContain('Wind');
      expect(note).toContain('Rod angle, Wind avg, Wind gusts σ, Site altitude, Temperature, Station pressure, Latitude');
      expect(note).not.toContain('Rod length');
      for (const reset of ['Time step', 'Maximum flight time', 'Geodetic calculations', 'Allow for lug and rail-button positions']) {
        expect(note).not.toContain(reset);
      }
      expect(note).not.toContain('no simulation launch conditions');
      expect(note).toContain('before flying');
    });

    it('S7b-g4 supplies a readable fallback for blank stage names', () => {
      const r = importOrk(wrap('<parallelstage><name> </name><separationevent>bogus</separationevent><subcomponents><bodytube/></subcomponents></parallelstage>'));
      expect(r.notes.join(' ')).toContain('“Stage”: unknown separation');
      const xml = exportOrk({ name: 'Blank', tree: { components: [{ type: 'stage', name: ' ', children: [
        { type: 'bodytube', name: '', length: 0.3, outerRadius: 0.03 },
      ] }] } });
      expect(xml).not.toMatch(/<name>\s*<\/name>/);
    });
  });
});

describe('ORK r4 scalar setter replay', () => {
  const wrap = (parts: string, rocket = '', sims = '') => `<openrocket version="1.10"><rocket><name>Replay</name>${rocket}
    <subcomponents><stage><subcomponents><bodytube><length>0.5</length><radius>0.05</radius><thickness>0.001</thickness>
    <subcomponents>${parts}</subcomponents></bodytube></subcomponents></stage></subcomponents></rocket>${sims}</openrocket>`;
  const part = (xml: string) => importOrk(wrap(xml));
  const node = (r: ReturnType<typeof importOrk>) => r.tree.components[0]!.children![0]!.children![0]!;

  it('omits a saved EX motor note whose raw line exceeds 65,536 characters', () => {
    const text = 'x'.repeat(65537);
    const { notes } = importOrk(wrap('', `<mmrexmotornotes>${text}</mmrexmotornotes>`));
    expect(notes).toContain('…1 more notes not shown');
    expect(notes).not.toContain(text.slice(0, 65536));
  });

  it.each(['airfoil', 'rounded'])('r4 review retains %s after an unknown cross section', value => {
    const r = part(`<freeformfinset><crosssection>${value}</crosssection><crosssection>bad</crosssection></freeformfinset>`);
    expect(node(r)['crossSection']).toBe(value);
    expect(r.notes.join(' ')).toMatch(/cross.section|crosssection/i);
  });

  it('r4 review retains apogee after an unknown deployment event', () => {
    const r = part('<parachute><deployevent>apogee</deployevent><deployevent>bad</deployevent></parachute>');
    expect(node(r)['deployEvent']).toBe('apogee');
    expect(r.notes.join(' ')).toMatch(/deployevent|deployment event/i);
  });

  it.each([
    ['innertube', 'bulk', 1000, 'density', 'materialName'],
    ['parachute', 'surface', 0.1, 'surfaceDensity', 'surfaceMaterialName'],
    ['shockcord', 'line', 0.01, 'lineDensity', 'lineMaterialName'],
  ] as const)('r4 review retains the whole %s material setter', (tag, type, density, densityKey, nameKey) => {
    const r = part(`<${tag}><material type="${type}" density="${density}">Good</material>
      <material type="${type}" density="bad">Bad</material></${tag}>`);
    expect(node(r)[densityKey]).toBe(density);
    expect(node(r)[nameKey]).toBe('Good');
    expect(r.notes.join(' ')).toContain('material density');
  });

  it('r4 review uses the same leaf config id for launch selection and extensions', () => {
    const simulation = (id: string, rod: number) => `<simulation><conditions>${id}<launchrodlength>${rod}</launchrodlength></conditions>
      <extension extensionid="test"/></simulation>`;
    const r = importOrk(wrap('', '<motorconfiguration configid="A" default="true"/>', '<simulations>'
      + simulation('<configid><x>A</x></configid>', 1) + simulation('<configid>A</configid>', 5) + '</simulations>'));
    expect(r.launch!.launchRodLengthM).toBe(5);
    expect(preservedSimulationExtensions(r.tree).map(g => g.configId)).toEqual(['A', 'A']);
    expect(r.notes.join(' ')).toContain('configid');
  });

  type Opened = ReturnType<typeof importOrk>;
  interface ScalarCase {
    tag: string;
    valid: string;
    invalid?: string;
    attrs?: string;
    invalidAttrs?: string;
    open: (fields: string) => Opened;
    read: (r: Opened) => unknown;
    expected?: unknown;
  }
  const cases: ScalarCase[] = [];
  const component = (type: string, fields: string) => part(`<${type}>${fields}</${type}>`);
  const addPart = (type: string, tag: string, key: string, valid: string, extra = '', attrs = '', expected?: unknown) => cases.push({
    tag, valid, attrs, open: fields => component(type, extra + fields), read: r => node(r)[key], ...(expected !== undefined ? { expected } : {}),
  });

  // All ordinary/integer tag readers, including app extensions. Repeated uses of
  // a tag on different component classes have separate rows where parsing differs.
  const numbers = [
    ['innertube', 'length', 'length', '0.17'], ['innertube', 'outerradius', 'outerRadius', '0.02'],
    ['innertube', 'thickness', 'thickness', '0.0012'], ['innertube', 'radialposition', 'radialPosition', '0.003'],
    ['innertube', 'radialdirection', 'radialDirection', '20'], ['innertube', 'maxmotorlength', 'maxMotorLength', '0.1'],
    ['innertube', 'clusterscale', 'clusterScale', '1.3'], ['innertube', 'clusterrotation', 'clusterRotation', '20'],
    ['nosecone', 'shapeparameter', 'shapeParameter', '0.7'],
    ['nosecone', 'aftshoulderradius', 'shoulderRadius', '0.01'],
    ['nosecone', 'aftshoulderlength', 'shoulderLength', '0.02'],
    ['nosecone', 'aftshoulderthickness', 'shoulderThickness', '0.001'],
    ['transition', 'foreshoulderradius', 'foreShoulderRadius', '0.01'],
    ['transition', 'foreshoulderlength', 'foreShoulderLength', '0.02'],
    ['transition', 'foreshoulderthickness', 'foreShoulderThickness', '0.001'],
    ['freeformfinset', 'fincount', 'finCount', '4'], ['freeformfinset', 'cant', 'cant', '2'],
    ['freeformfinset', 'rotation', 'rotation', '20'], ['freeformfinset', 'angleoffset', 'rotation', '20'],
    ['trapezoidfinset', 'rootchord', 'rootChord', '0.06'], ['trapezoidfinset', 'tipchord', 'tipChord', '0.04'],
    ['trapezoidfinset', 'sweeplength', 'sweep', '0.01'], ['trapezoidfinset', 'height', 'height', '0.04'],
    ['trapezoidfinset', 'tabheight', 'tabHeight', '0.01'], ['trapezoidfinset', 'tablength', 'tabLength', '0.02'],
    ['freeformfinset', 'airfoillediamond', 'airfoilLeDiamond', '0.003'],
    ['freeformfinset', 'airfoiltediamond', 'airfoilTeDiamond', '0.004'],
    ['freeformfinset', 'finleradius', 'finLeRadius', '0.0002'], ['freeformfinset', 'filletradius', 'filletRadius', '0.003'],
    ['railbutton', 'outerdiameter', 'outerDiameter', '0.01'], ['railbutton', 'innerdiameter', 'innerDiameter', '0.005'],
    ['railbutton', 'baseheight', 'baseHeight', '0.003'], ['railbutton', 'flangeheight', 'flangeHeight', '0.003'],
    ['railbutton', 'screwheight', 'screwHeight', '0.001'], ['railbutton', 'height', 'totalHeight', '0.012'],
    ['centeringring', 'instancecount', 'instanceCount', '3'], ['centeringring', 'instanceseparation', 'instanceSeparation', '0.01'],
    ['parachute', 'packedlength', 'packedLength', '0.08'], ['parachute', 'diameter', 'diameter', '0.4'],
    ['parachute', 'linecount', 'lineCount', '8'], ['parachute', 'deployaltitude', 'deployAltitude', '500'],
    ['parachute', 'deploydelay', 'deployDelay', '2'], ['parachute', 'spillholediameter', 'spillHoleDiameter', '0.04'],
    ['streamer', 'striplength', 'stripLength', '0.8'], ['streamer', 'stripwidth', 'stripWidth', '0.08'],
    ['masscomponent', 'mass', 'mass', '0.03'], ['parallelstage', 'nozzleexitdiameter', 'nozzleExitDiameter', '0.01'],
    ['parallelstage', 'separationdelay', 'separationDelay', '2'], ['parallelstage', 'separationaltitude', 'separationAltitude', '500'],
    ['protuberance', 'width', 'width', '0.03'], ['protuberance', 'count', 'count', '3'],
    ['protuberance', 'plateangle', 'plateAngle', '0.5'], ['protuberance', 'cdfrontal', 'cdFrontal', '0.7'],
    ['innertube', 'overridemass', 'overrideMass', '0.04'], ['innertube', 'overridecg', 'overrideCGX', '0.03'],
    ['innertube', 'overridecd', 'overrideCD', '0.4'],
  ] as const;
  for (const [type, tag, key, valid] of numbers) addPart(type, tag, key, valid,
    tag.startsWith('cluster') ? '<clusterconfiguration>double</clusterconfiguration>'
      : tag.startsWith('tab') ? '<tabheight>0.005</tabheight><tablength>0.01</tablength>' : '', '',
    ['radialDirection', 'clusterRotation', 'cant', 'rotation'].includes(key) ? Number(valid) * Math.PI / 180 : Number(valid));
  for (const [type, tag, key] of [
    ['nosecone', 'aftradius', 'aftRadius'], ['transition', 'foreradius', 'foreRadius'],
    ['masscomponent', 'packedradius', 'radius'], ['centeringring', 'outerradius', 'outerRadius'],
    ['centeringring', 'innerradius', 'innerRadius'], ['tubefinset', 'radius', 'outerRadius'],
  ] as const) addPart(type, tag, key, '0.02', '', '', 0.02);
  for (const [type, tag, key, valid] of [
    ['nosecone', 'thickness', 'filled', 'filled'], ['parachute', 'linelength', 'lineLength', 'auto'],
    ['shockcord', 'cordlength', 'cordLength', 'auto'], ['parachute', 'cd', 'cd', '0.9'],
  ] as const) addPart(type, tag, key, valid, '', '', valid === 'filled' ? true : valid === 'auto' ? undefined : Number(valid));

  for (const [type, tag, key, valid] of [
    ['freeformfinset', 'crosssection', 'crossSection', 'airfoil'], ['freeformfinset', 'airfoilsection', 'airfoilSection', 'hexagonal'],
    ['nosecone', 'shape', 'shape', 'ellipsoid'], ['nosecone', 'finish', 'finish', 'smooth'],
    ['masscomponent', 'masscomponenttype', 'massComponentType', 'altimeter'],
    ['parachute', 'deployevent', 'deployEvent', 'apogee'], ['parallelstage', 'separationevent', 'separationEvent', 'burnout'],
    ['innertube', 'clusterconfiguration', 'cluster', 'double'], ['fairing', 'fairingshape', 'fairingShape', 'box'],
    ['fairing', 'fairingforeshape', 'fairingForeShape', 'box'], ['fairing', 'fairingaftshape', 'fairingAftShape', 'streamlined'],
    ['protuberance', 'dragclass', 'dragClass', 'plate'], ['protuberance', 'rasaerohardware', 'rasaeroHardware', 'railguide'],
    ['nosecone', 'isflipped', 'flipped', 'true'], ['nosecone', 'aftshouldercapped', 'shoulderCapped', 'true'],
    ['transition', 'foreshouldercapped', 'foreShoulderCapped', 'true'], ['transition', 'shapeclipped', 'clipped', 'false'],
    ['centeringring', 'holedbulkhead', 'holedBulkhead', 'true'], ['fairing', 'conformal', 'conformal', 'false'],
    ['innertube', 'overridesubcomponentsmass', 'overrideSubcomponentsMass', 'true'],
    ['innertube', 'overridesubcomponentscg', 'overrideSubcomponentsCG', 'true'],
    ['innertube', 'overridesubcomponentscd', 'overrideSubcomponentsCD', 'true'],
    ['innertube', 'overridesubcomponents', 'overrideSubcomponentsMass', 'true'],
    ['bodytube', 'caseairframe', 'caseAirframe', 'true'], ['bodytube', 'mmrsim-bore-assumed', 'boreAssumed', 'true'],
  ] as const) addPart(type, tag, key, valid, '', '', valid === 'true' ? true : valid === 'false' ? false : valid);

  for (const [type, tag, kind, density, keys] of [
    ['innertube', 'material', 'bulk', '1000', ['density', 'materialName']],
    ['parachute', 'material', 'surface', '0.1', ['surfaceDensity', 'surfaceMaterialName']],
    ['parachute', 'linematerial', 'line', '0.01', ['lineDensity', 'lineMaterialName']],
    ['freeformfinset', 'filletmaterial', 'bulk', '1200', ['filletDensity', 'filletMaterialName', 'filletMaterialGroup']],
  ] as const) cases.push({ tag, valid: 'Good', attrs: ` type="${kind}" density="${density}" group="Custom"`,
    invalidAttrs: ` type="${kind}" density="bad" group="Plastics"`,
    open: fields => component(type, fields), read: r => keys.map(key => node(r)[key]),
    expected: [Number(density), 'Good', ...(tag === 'filletmaterial' ? ['Custom'] : [])] });
  for (const [tag, attrs, key, extra] of [
    ['radiusoffset', ' method="relative"', 'radiusOffset', ''],
    ['angleoffset', ' method="fixed"', 'angleOffset', ''],
    ['axialoffset', ' method="top"', 'position', ''], ['position', ' type="top"', 'position', ''],
    ['tabposition', ' relativeto="top"', 'tabOffset', '<tabheight>0.005</tabheight><tablength>0.01</tablength>'],
  ] as const) cases.push({ tag, attrs, invalidAttrs: attrs.replace('relative', 'free').replace('fixed', 'relative'), valid: '0.02',
    open: fields => component(tag === 'tabposition' ? 'trapezoidfinset' : 'parallelstage', extra + fields),
    read: r => [node(r)[key], node(r)['radiusMethod'], node(r)['angleMethod'], node(r)['tabOffsetMethod']] });

  for (const [tag, key] of [['axialposition', 'holePosition'], ['angle', 'angleOffset'], ['count', 'holeCount']] as const) cases.push({
    tag, valid: tag === 'count' ? '3' : '0.02', open: fields => component('bodytube', `<mmrsim-tube-holes><hole>${fields}</hole></mmrsim-tube-holes>`),
    read: r => node(r).children?.[0]?.[key],
  });
  addPart('freeformfinset', 'mmrbasedragdeclaration', BASE_DRAG_DECLARATION, 'true', '', '', true);
  cases.push({ tag: 'overrideincludesmotor', valid: 'Good', invalid: '<x>Bad</x>',
    open: fields => importOrk(wrap('')
      .replace('<stage>', '<stage><overridemass>0.5</overridemass>' + fields)),
    read: r => r.tree.components[0]!['overrideIncludesMotor'],
  });
  for (const tag of ['motorloadoutrefusal', 'name']) cases.push({ tag, valid: 'Good', invalid: '<x>Bad</x>',
    open: fields => importOrk(wrap('', `<motorconfiguration configid="A" default="true">${fields}</motorconfiguration>`)),
    read: r => tag === 'name' ? r.configs[0]?.name : r.configs[0]?.motorLoadoutRefusal,
  });
  cases.push({ tag: 'preset', attrs: ' manufacturer="Maker" partno="P1"', invalidAttrs: ' manufacturer="Maker"', valid: '',
    open: fields => component('innertube', fields), read: r => [node(r)['orkPresetManufacturer'], node(r)['orkPresetPartNo']],
  });
  cases[cases.length - 1]!.expected = ['Maker', 'P1'];
  for (const tag of ['aeromodel', 'simwarnings', 'mmrexmotornotes']) cases.push({
    tag, valid: tag === 'aeromodel' ? 'classic' : tag === 'simwarnings' ? '[]' : 'Good',
    attrs: tag === 'simwarnings' ? ' version="1"' : '', invalid: tag === 'mmrexmotornotes' ? '<x>Bad</x>' : 'bad',
    open: fields => tag === 'mmrexmotornotes' ? importOrk(wrap('', fields)) : importOrk(wrap('', '', '<simulations><simulation>'
      + '<conditions/><flightdata maxaltitude="123"/>' + (tag === 'simwarnings' ? '<aeromodel>classic</aeromodel>' : '') + fields + '</simulation></simulations>')),
    read: r => tag === 'mmrexmotornotes' ? r.notes.filter(n => n === 'Good') : r.storedSimulations,
  });
  for (const [key, valid, type] of [['language', 'Groovy', 'string'], ['enabled', 'true', 'boolean']] as const) cases.push({
    tag: 'entry', valid, invalid: key === 'language' ? '<x>Bad</x>' : 'bad', attrs: ` key="${key}" type="${type}"`,
    open: fields => importOrk(wrap('', '', '<simulations><simulation><conditions/><extension extensionid="info.openrocket.core.simulation.extension.impl.ScriptingExtension">'
      + fields + '</extension></simulation></simulations>')),
    read: r => r.notes.filter(n => n.startsWith('This file contains')),
  });

  for (const tag of ['name', 'comment', 'color']) cases.push({ tag, valid: 'Good', invalid: '<x>Bad</x>',
    open: fields => tag === 'color' ? component('bodytube', '<mmrsim-tube-holes><hole>' + fields + '</hole></mmrsim-tube-holes>') : component('innertube', fields),
    read: r => tag === 'color' ? node(r).children?.[0]?.['color'] : node(r)[tag] });
  for (const tag of ['designer', 'kitname', 'comment', 'revision', 'designtype', 'mmrsimprovenance', 'measuredmass', 'measuredcg', 'measuredpadmass', 'referencetype']) {
    const key = ({ kitname: 'kitName', designtype: 'designType' } as Record<string, string>)[tag] ?? tag;
    cases.push({ tag, valid: tag === 'designtype' ? 'kitbash' : tag === 'referencetype' ? 'custom' : tag === 'mmrsimprovenance'
      ? '{"kitManufacturer":"Good"}' : tag.startsWith('measured') ? '0.5' : 'Good',
    attrs: tag === 'mmrsimprovenance' ? ' version="1"' : '', invalid: tag.startsWith('measured') || ['designtype', 'mmrsimprovenance', 'referencetype'].includes(tag) ? 'bad' : '<x>Bad</x>',
    open: fields => importOrk(wrap('', '<motorconfiguration configid="A" default="true"/>' + fields)),
    read: r => tag === 'referencetype' ? r.notes.filter(note => note.includes("file's reference type")) : tag === 'measuredpadmass' ? r.configs[0]?.padMassKg
      : tag === 'measuredmass' ? r.measured?.massKg : tag === 'measuredcg' ? r.measured?.cgM
        : tag === 'mmrsimprovenance' ? (r.tree as FlightTree).provenance?.kitManufacturer : (r.tree as FlightTree).provenance?.[key as keyof FlightTree['provenance']] });
  }

  const launchFields = [
    ['maxtime', 'maxFlightTimeS', '120'], ['launchrodlength', 'launchRodLengthM', '2'],
    ['launchrodangle', 'launchRodAngleDeg', '5'], ['launchroddirection', 'launchRodAimDeg', '80'],
    ['windaverage', 'windAverage', '3'], ['windturbulence', 'windStdDev', '0.1'], ['winddirection', 'launchRodAimDeg', '0.5'],
    ['launchaltitude', 'launchAltitudeM', '150'], ['launchlatitude', 'latitudeDeg', '40'], ['launchlongitude', 'longitudeDeg', '-80.6'],
    ['timestep', 'timeStepS', '0.03'], ['geodeticmethod', 'geodeticMethod', 'wgs84'],
    ['launchguideallowance', 'launchGuideAllowance', 'false'], ['launchintowind', 'launchRodAimDeg', 'false'],
    ['windmodeltype', 'windAverage', 'average'],
  ] as const;
  for (const [tag, key, valid] of launchFields) cases.push({ tag, valid, attrs: tag === 'launchlongitude' ? ' typed="true"' : '',
    open: fields => importOrk(wrap('', '', '<simulations><simulation><conditions><launchintowind>false</launchintowind>'
      + '<windaverage>2</windaverage>' + fields + '</conditions></simulation></simulations>')), read: r => r.launch?.[key] });
  for (const [tag, key, valid, block] of [
    ['speed', 'windAverage', '3', 'wind model="average"'], ['standarddeviation', 'windStdDev', '0.3', 'wind model="average"'],
    ['direction', 'launchRodAimDeg', '0.4', 'wind model="average"'],
    ['basetemperature', 'temperatureC', '295', 'atmosphere model="extendedisa"'], ['basepressure', 'pressureHPa', '100000', 'atmosphere model="extendedisa"'],
  ] as const) cases.push({ tag, valid, open: fields => importOrk(wrap('', '', `<simulations><simulation><conditions><launchintowind>false</launchintowind><${block}>${fields}</${block.split(' ')[0]}></conditions></simulation></simulations>`)),
    read: r => r.launch?.[key] });

  const motorOpen = (fields: string, mountFields = '') => component('innertube', `<motormount>${mountFields}<motor configid="A">${fields}</motor></motormount>`);
  for (const tag of ['designation', 'manufacturer', 'digest', 'type', 'mmrexmotorid', 'diameter', 'length', 'delay']) cases.push({
    tag, valid: tag === 'type' ? 'reload' : ['diameter', 'length'].includes(tag) ? '0.02' : tag === 'delay' ? '5' : 'Good',
    invalid: ['diameter', 'length', 'delay', 'type'].includes(tag) ? 'bad' : '<x>Bad</x>',
    open: fields => motorOpen(fields), read: r => Object.values(r.motors)[0],
  });
  for (const tag of ['ignitionevent', 'ignitiondelay', 'overhang']) cases.push({ tag, valid: tag === 'ignitionevent' ? 'launch' : '0.2',
    open: fields => motorOpen('<designation>Good</designation><delay>5</delay>', fields),
    read: r => tag === 'overhang' ? node(r)['motorOverhang'] : Object.values(r.motors)[0] });

  for (const tag of ['configid', 'name']) cases.push({ tag, valid: tag === 'configid' ? ' A ' : ' Good ', invalid: '<x>Bad</x>',
    open: fields => importOrk(wrap('', '<motorconfiguration configid=" A " default="true"/>', '<simulations><simulation>'
      + (tag === 'name' ? fields + '<conditions><configid> A </configid>' : '<conditions>' + fields)
      + '<launchrodlength>5</launchrodlength></conditions><extension extensionid="test"/></simulation></simulations>')),
    read: r => preservedSimulationExtensions(r.tree).map(g => [g.configId, g.name]) });

  it.each([
    ['parachute', 'deployevent', 'apogee', 'a_po_gee', 'deployEvent'],
    ['innertube', 'clusterconfiguration', 'double', 'DOUBLE', 'cluster'],
    ['fairing', 'fairingforeshape', 'box', 'b_ox', 'fairingForeShape'],
    ['nosecone', 'shape', 'ogive', 'e_llipsoid', 'shape'],
    ['nosecone', 'finish', 'rough', 's_m_o_o_t_h', 'finish'],
    ['innertube', 'finish', 'rough', 's_m_o_o_t_h', 'finish'],
    ['masscomponent', 'masscomponenttype', 'payload', 'alt_i_meter', 'massComponentType'],
  ])('r4 rejects unsupported enum spellings for %s <%s>', (type, tag, valid, invalid, key) => {
    const opened = component(type!, `<${tag}>${valid}</${tag}><${tag}>${invalid}</${tag}>`);
    expect(node(opened)[key!]).toBe(valid);
    expect(opened.notes.join(' ')).toContain(invalid!);
  });
  it('r4 keeps cluster and geodetic spelling policies instead of widening them', () => {
    const mount = component('innertube', '<clusterconfiguration>DOUBLE</clusterconfiguration>');
    expect(node(mount)['cluster']).toBeUndefined();
    expect(mount.notes.join(' ')).toContain('DOUBLE');
    const opened = importOrk(wrap('', '', '<simulations><simulation><conditions><geodeticmethod>spherical</geodeticmethod>'
      + '<geodeticmethod>W_G_S84</geodeticmethod></conditions></simulation></simulations>'));
    expect(opened.launch?.geodeticMethod).toBe('spherical');
    expect(opened.notes.join(' ')).toContain('W_G_S84');
  });

  const parserCases = [[currentXmlParser() === browserXmlParser ? 'DOM' : 'JS', currentXmlParser()]] as const;
  for (const [parserName, parser] of parserCases) it.each(cases)(`r4 ${parserName} setter replay <$tag>`, c => {
    const previousParser = currentXmlParser();
    setXmlParser(parser);
    try {
      const field = (raw: string, attrs = c.attrs ?? '') => `<${c.tag}${attrs}>${raw}</${c.tag}>`;
      const valid = field(c.valid);
      const baseline = c.read(c.open(valid));
      if (Object.hasOwn(c, 'expected')) expect(baseline, c.tag).toEqual(c.expected);
      // A usable valid fixture must actually set something; undefined is valid
      // only for explicitly automatic or sparse/default properties.
      if (!['cd', 'windmodeltype', 'mmrexmotorid'].includes(c.tag) && c.valid !== 'auto') expect(baseline, c.tag).not.toBeUndefined();
      const bad = field(c.invalid ?? 'bad', c.invalidAttrs ?? c.attrs ?? '');
      for (const input of [valid + bad, bad + valid, valid + field('', c.tag === 'preset' ? c.invalidAttrs : c.attrs), valid + field('<x>bad</x>')]) {
        const opened = c.open(input);
        // Random component ids do not participate in a motor setter's value.
        const comparable = (value: unknown): unknown => value && typeof value === 'object'
          ? JSON.parse(JSON.stringify(value, (key, v: unknown) => key === 'mountId' ? undefined : v)) as unknown : value;
        expect(comparable(c.read(opened)), `${c.tag}: ${input}`).toEqual(comparable(baseline));
        expect(opened.notes.length, `${c.tag}: missing invalid-value note`).toBeGreaterThan(c.open(valid).notes.length);
      }
    } finally { setXmlParser(previousParser); }
  });
});
