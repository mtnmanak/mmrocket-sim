// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { OrkRocket, resetEngine, type ComponentNode } from '@online-openrocket/engine';
import { engineTree } from '../tree/treeModel.js';
import { DEFAULT_CONDITIONS, type LaunchConditions } from './launchConditions.js';
import { checkFormatLoss, type FormatLossInput, type LossyFormat } from './formatLoss.js';
import { exportRkt, rktComponentInfo } from './rocksimFile.js';
import { cdx1WrittenParts, exportCdx1, importCdx1, loadRasaeroMotorNames } from './rasaeroFile.js';
import { exportOrk, importOrk } from './orkFile.js';
import { MOTOR_DB } from './motorDb.js';
import { labelMotor } from './motorLabels.testSupport.js';
import { fileMotorIdentity } from './motorMatch.js';
import { toOrkMotor } from './orkExportMotors.js';
import { testMotor } from './autoDelay.testSupport.js';

// CDX1-NAMES-1: these preview cases use synthetic loaded motors and case sizes.
vi.mock(import('../data/rasaeroMotorNames.json'), async importOriginal => {
  const { default: data } = await importOriginal();
  const fixtures = [
    ...['G80', 'H101', 'H102', 'H123', 'H128W', 'K100', 'Sustainer', 'Bottom booster', 'Lower booster']
      .map(name => ['AT', name, 29, 100]),
    ['LR', 'Test', 29, 100], ['AT', 'G100', 38, 150], ['AT', 'Upper', 24, 100], ['AT', 'Lower', 24, 100],
    ['AT', 'Test booster', 18, 100], ['AT', 'EX-1', 20, 100],
  ];
  return { default: { ...data, motors: [...data.motors, ...fixtures] } };
});
beforeAll(loadRasaeroMotorNames);

it.each(['rkt', 'cdx1'] as const)('reports the loss of a loaded motor’s as-filed choice in %s', format => {
  const d = input();
  const motor = { designation: 'G80', manufacturer: 'AeroTech', diameter: 0.029, length: 0.1, delay: 5 };
  d.motors = { m1: motor };
  const loss = /Fly the file as it is/;
  expect(checkFormatLoss(format, d).losses.join('\n')).not.toMatch(loss);
  d.motors.m1 = { ...motor, curveAsFiled: true };
  expect(checkFormatLoss(format, d).losses.join('\n')).toMatch(loss);
});

describe('lossy fix regressions', () => {
  it.each(['', '   '])('BX26-8 uses the displayed name for a blank .CDX1 design (%j)', name => {
    const d = input();
    d.tree.name = name;
    const report = checkFormatLoss('cdx1', d);
    expect(report.refused).toBeNull();
    expect(report.losses).not.toContain('With no rocket name in Comments, this design reopens under the filename.');
  });

  it('Dec21:S1c-b4 refuses empty file saves with the same reason in both foreign previews', () => {
    const d = input();
    d.tree.components[0]!.children = [];
    const reason = 'Add at least one nose cone, body tube or transition before saving.';
    expect(checkFormatLoss('cdx1', d)).toMatchObject({ refused: reason, orkFallback: false });
    expect(checkFormatLoss('rkt', d)).toMatchObject({ refused: reason, orkFallback: false });
    for (const save of [exportCdx1, exportRkt, exportOrk]) {
      expect(() => save({ name: 'Empty', tree: d.tree })).toThrow(reason);
    }
  });

  it('Dec21:S1c-b4 suppresses the ORK fallback for empty designs refused by the stage limit', () => {
    const d = input();
    d.tree.components = Array.from({ length: 4 }, () => ({ type: 'stage', children: [] }));
    for (const format of ['rkt', 'cdx1'] as const) {
      expect(checkFormatLoss(format, d)).toMatchObject({ refused: expect.stringContaining('at most 3 stages'), orkFallback: false });
    }
  });

  it.each<ComponentNode>([
    { type: 'masscomponent', mass: 0.01 },
    { type: 'podset', children: [{ type: 'bodytube', length: 0.15, outerRadius: 0.02 }] },
    { type: 'podset', children: [] },
  ])('Dec21:S1c-b4 refuses a RockSim stage containing only $type', part => {
    const d = input();
    d.tree.components[0]!.children = [part];
    const reason = 'Add at least one nose cone, body tube or transition before saving.';
    expect(checkFormatLoss('rkt', d).refused).toBe(reason);
    expect(checkFormatLoss('rkt', d).orkFallback).toBeUndefined();
    expect(() => exportRkt({ name: 'No exterior', tree: d.tree })).toThrow(reason);
    expect(importOrk(exportOrk({ name: 'No exterior', tree: d.tree })).tree.components[0]!.children)
      .toContainEqual(expect.objectContaining({ type: part.type }));
  });

  it('Dec21:S1c-7 keeps editable transition fins and discloses the difference on body tubes', () => {
    const points = [[0, 0], [0.02, 0.03], [0.04, 0.03], [0.05, 0]];
    const fin: ComponentNode = { type: 'freeformfinset', points };
    const d = input();
    const parts = d.tree.components[0]!.children!;
    parts.push({ type: 'transition', shape: 'conical', length: 0.1, foreRadius: 0.02, aftRadius: 0.01, children: [fin] });
    const reopen = () => importCdx1(exportCdx1({ name: 'Fins', tree: d.tree })).tree.components[0]!.children!;
    const reopened = reopen().find(n => n.type === 'transition')!.children![0]!;
    expect(reopened.type).toBe('freeformfinset');
    expect(reopened.points).toHaveLength(points.length);
    (reopened.points as number[][]).forEach((point, i) => point.forEach((coordinate, j) => expect(coordinate).toBeCloseTo(points[i]![j]!, 5)));
    expect(line('cdx1', d, 'Freeform fins reopen as trapezoids')).toBe(false);
    parts.pop();
    parts[0]!.children = [{ type: 'podset', radiusMethod: 'coaxial', instanceCount: 1,
      children: [{ type: 'transition', shape: 'conical', length: 0.1, foreRadius: 0.03, aftRadius: 0.02, children: [fin] }] }];
    const findFreeform = (nodes: ComponentNode[]): ComponentNode | undefined => {
      for (const node of nodes) {
        if (node.type === 'freeformfinset') return node;
        const nested = findFreeform(node.children ?? []);
        if (nested) return nested;
      }
      return undefined;
    };
    expect(findFreeform(reopen())).toBeDefined();
    expect(cdx1WrittenParts(d.tree).transitionFins.has(fin)).toBe(true);
    expect(line('cdx1', d, 'Freeform fins reopen as trapezoids')).toBe(false);
    parts[0]!.children = [fin];
    expect(reopen()[0]!.children![0]!.type).toBe('trapezoidfinset');
    expect(line('cdx1', d, 'Freeform fins reopen as trapezoids')).toBe(true);
  });

  it('Dec21:S1c-b8 explains why blank Temperature becomes fixed on reopen', () => {
    const d = input();
    d.launch = { ...d.launch, launchAltitudeM: 2682, temperatureC: null };
    const notes: string[] = [];
    const xml = exportCdx1({ name: 'Site', tree: d.tree, launch: d.launch, notes });
    expect(importCdx1(xml).launch?.temperatureC).toBeCloseTo(-2.43, 1);
    expect(notes).toContainEqual(expect.stringMatching(/Temperature.*fixed.*Site altitude/));
    expect(line('cdx1', d, 'Temperature is blank')).toBe(true);
    d.launch.temperatureC = 20;
    expect(line('cdx1', d, 'Temperature is blank')).toBe(false);
  });

  it.each(['Loki', 'LOKI'])('Dec21:BX-28 discloses the imported %s maker changing to LR for old-writer files', maker => {
    const d = input();
    const picked = testMotor(false);
    picked.meta = { ...picked.meta, manufacturer: 'Loki', motorId: 'test-loki' };
    picked.spec.designation = 'Test';
    d.motors.b = toOrkMotor(picked, undefined, () => []);
    const xml = exportCdx1({ name: 'Loki test', tree: d.tree, motors: d.motors });
    expect(xml).toContain('Test  (LR)');
    expect(line('cdx1', d, 'changes the maker in its engine text')).toBe(false);
    const imported = importCdx1(xml.replace('Test  (LR)', `Test  (${maker})`).replace('<CP>0</CP>', '<CD>0</CD>'));
    expect(line('cdx1', { ...d, tree: imported.tree, motors: imported.motors }, `from “(${maker})” to “(LR)”`)).toBe(true);
    const ref = Object.values(imported.motors)[0]!;
    const loaded = { ...picked, meta: { ...picked.meta, ...fileMotorIdentity(ref), orkMotorId: picked.meta.motorId } };
    d.motors.b = toOrkMotor(loaded, undefined, () => []);
    expect(line('cdx1', d, `from “(${maker})” to “(LR)”`)).toBe(true);
    const unchanged = importCdx1(xml);
    expect(line('cdx1', { ...d, tree: unchanged.tree, motors: unchanged.motors }, 'changes the maker in its engine text')).toBe(false);
  });

  it.each([false, true])('Dec21:S1c-g2 reports drag omitted from the fin can (legacy pod: %s)', legacy => {
    const fixture = join(dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'Show-off.CDX1');
    const source = readFileSync(fixture, 'utf8');
    const original = importCdx1(legacy ? source.replace(/(<FinCan>[\s\S]*?<Offset>)([^<]+)/,
      (_, prefix: string, offset: string) => prefix + (Number(offset) + 0.01)) : source);
    const d = { ...input(), tree: original.tree };
    const parts = d.tree.components[0]!.children!;
    const host = parts.find(n => n.type === 'bodytube' && (legacy ? n.children?.some(p => p.name === 'Fin can') : n.rasaeroPart !== 'fincan'))!;
    const can = (legacy ? host.children!.find(p => p.name === 'Fin can')!.children!.find(n => n.type === 'bodytube')
      : parts.find(n => n.rasaeroPart === 'fincan'))!;
    const bump: ComponentNode = { type: 'protuberance' as ComponentNode['type'], name: 'Test drag bump', dragClass: 'streamlined', width: 0.01, height: 0.01 };
    const save = () => exportCdx1({ name: original.name, tree: d.tree });
    (can.children ??= []).push(bump);
    expect(save()).toContain('<FinCan>');
    expect(save()).not.toContain('<Protuberance>');
    expect(line('cdx1', d, 'Protuberance drag on fin-can tubes is omitted')).toBe(true);
    expect(checkFormatLoss('cdx1', d).losses.find(note => note.includes('grouped frontal areas')) ?? '').not.toContain('Test drag bump');
    can.children!.pop();
    (host.children ??= []).push(bump);
    expect(save()).toContain('<Protuberance>');
    expect(line('cdx1', d, 'Protuberance drag on fin-can tubes is omitted')).toBe(false);
    expect(checkFormatLoss('cdx1', d).losses.find(note => note.includes('grouped frontal areas on sustainer body tubes outside fin cans')))
      .toContain('Test drag bump');
  });

  it('Dec21:S1d-b5 discloses a changed separation altitude only', () => {
    const d = input();
    const booster: ComponentNode = { type: 'stage', id: 'lower', name: 'Booster', separationEvent: 'burnout',
      separationDelay: 2, separationAltitude: 200, children: [{ type: 'bodytube', id: 'boost', length: 0.3, outerRadius: 0.03 }] };
    d.tree.components.push(booster);
    d.motors.boost = { designation: 'G80', manufacturer: 'AeroTech', diameter: 0.029, length: 0.1, delay: 0 };
    expect(line('cdx1', d, 'Separation “Booster”')).toBe(false);
    expect(line('cdx1', d, 'Separation altitude “Booster”')).toBe(false);
    booster.separationAltitude = 300;
    expect(line('cdx1', d, 'Separation altitude “Booster”')).toBe(true);
    expect(line('cdx1', d, 'becomes burnout with 2 s')).toBe(false);
  });

  it('keeps stage marks for loaded boosters when saving CDX1', () => {
    const d = input();
    d.tree.components[0]!.id = 'upper';
    d.motors.b = { designation: 'G80', manufacturer: 'AeroTech', diameter: 0.029, length: 0.1, delay: 0 };
    for (const i of [1, 2]) {
      d.tree.components.push({ type: 'stage', id: `stage${i}`, children: [{ type: 'bodytube', id: `motor${i}`, length: 0.3, outerRadius: 0.03 }] });
      d.motors[`motor${i}`] = { designation: 'G80', manufacturer: 'AeroTech', diameter: 0.029, length: 0.1, delay: 0 };
    }
    const stageActiveness = { stage1: false, stage2: false, upper: true };
    d.configs = [{ id: 'a', name: 'Test', isDefault: true, motors: {}, stageActiveness }];
    d.activeConfigId = 'a';
    const save = () => exportCdx1({ name: 'Stages', tree: d.tree, motors: d.motors, stageActiveness });
    expect(save()).toMatch(/<IncludeBooster1>False<\/IncludeBooster1>[\s\S]*<IncludeBooster2>False<\/IncludeBooster2>/);
    expect(line('cdx1', d, 'Which stages each flight configuration switches off')).toBe(false);
    stageActiveness.stage1 = true;
    expect(save()).toContain('<IncludeBooster1>True</IncludeBooster1>');
    stageActiveness.upper = false;
    expect(line('cdx1', d, 'Which stages each flight configuration switches off')).toBe(true);
    const withoutSustainerMark = save();
    expect(withoutSustainerMark).toContain('<SustainerEngine>');
    stageActiveness.upper = true;
    expect(save()).toBe(withoutSustainerMark);
  });
  it.each((['off', 'unknown maker', 'no motor'] as const).flatMap(route => (['burnout', 'automatic', 'ejectioncharge', 'launch', 'never'] as const).map(event => [route, event] as const)))(
    'says once that a motor stays unlit above a stage .CDX1 leaves out while a lower one lights (%s, %s)', (route, event) => {
      const d = input();
      const motor = { designation: 'H101', manufacturer: 'AeroTech', diameter: 0.029, length: 0.1, delay: 5 };
      d.motors.b = { ...motor, designation: 'G80', ignitionEvent: event };
      for (const [id, name] of [['mid', 'Middle \nStage'], ['aft', 'Aft Booster']]) {
        d.tree.components.push({ type: 'stage', id, name, children: [{ type: 'bodytube', id: `${id}-tube`, length: 0.3, outerRadius: 0.03 }] });
      }
      d.motors['aft-tube'] = motor;
      if (route !== 'no motor') d.motors['mid-tube'] = { ...motor, designation: 'H102', manufacturer: route === 'off' ? 'AeroTech' : 'Home' };
      const stageActiveness = { mid: route !== 'off', aft: true };
      d.configs = [{ id: 'a', name: 'Test', isDefault: true, motors: {}, stageActiveness }];
      d.activeConfigId = 'a';
      const preview = checkFormatLoss('cdx1', d);
      expect(preview.refused).toBeNull();
      const unlit = preview.losses.filter(note => note.includes('would stay unlit on reopening'));
      expect(unlit).toHaveLength(event === 'never' ? 0 : 1);
      expect(preview.losses.join(' ')).not.toContain('then lights at launch');
      const xml = exportCdx1({ name: 'Stages', tree: d.tree, motors: d.motors, stageActiveness });
      expect(xml).toMatch(/<IncludeBooster1>False<\/IncludeBooster1>[\s\S]*<IncludeBooster2>True<\/IncludeBooster2>/);
      const reopened = importCdx1(xml, { catalogue: ['G80', 'H101'].map(designation => labelMotor(designation, 'AeroTech')) });
      expect(Object.values(reopened.motors).map(m => [m.designation, m.ignitionEvent])).toEqual([['G80', 'burnout'], ['H101', 'automatic']]);
    });

  it.each([undefined, 'unmatched', 'refused'] as const)('names every motor on an excluded booster (first motor %s)', cdx1Omission => {
    const d = input();
    d.tree.components.push({ type: 'stage', id: 'lower', name: 'Booster', children: [
      { type: 'bodytube', id: 'boost', length: 0.3, outerRadius: 0.03, children: [{ type: 'innertube', id: 'second' }] },
    ] });
    const first = { designation: 'H128W', manufacturer: 'AeroTech', diameter: 0.029, length: 0.1, delay: 0, cdx1Omission };
    d.motors.boost = first;
    const stageActiveness = { lower: false };
    d.configs = [{ id: 'a', name: 'Test', isDefault: true, motors: {}, stageActiveness }];
    d.activeConfigId = 'a';
    const preview = () => checkFormatLoss('cdx1', d).losses;
    expect(preview().find(note => note.includes('is switched off in this configuration'))).toContain('Its motor (H128W)');
    expect(preview().some(note => note.includes("The app's own flights include it."))).toBe(!cdx1Omission);
    d.motors.second = { designation: 'K100', manufacturer: 'AeroTech', diameter: 0.029, length: 0.1, delay: 0 };
    expect(preview().find(note => note.includes('is switched off in this configuration'))).toContain('Its motors (H128W and K100)');
    expect(preview().join(' ')).toContain('because this booster is switched off');
    expect(preview().join(' ')).not.toContain('because it has no exported engine');
  });

  it.each([['launch', 5, 'then lights at launch, without its 5 s delay.'], ['burnout', 0, 'then lights at launch.'], ['launch', 0, null]] as const)(
    'says what a switched-off booster changes for the motor above it (%s + %s s)', (ignitionEvent, ignitionDelay, said) => {
      const d = input();
      const motor = { designation: 'G80', manufacturer: 'AeroTech', diameter: 0.029, length: 0.1, delay: 5 };
      d.motors.b = { ...motor, ignitionEvent, ignitionDelay };
      d.tree.components.push({ type: 'stage', id: 'lower', name: 'Booster', children: [{ type: 'bodytube', id: 'boost', length: 0.3, outerRadius: 0.03 }] });
      d.motors.boost = motor;
      const stageActiveness = { lower: false };
      d.configs = [{ id: 'a', name: 'Test', isDefault: true, motors: {}, stageActiveness }];
      d.activeConfigId = 'a';
      const line = checkFormatLoss('cdx1', d).losses.find(note => note.includes('is switched off in this configuration'))!;
      if (said) expect(line).toContain(`The motor above it ${said}`); else expect(line).not.toContain('The motor above it');
    });

  it.each([
    { off: [1], count: 2, launchIndex: 0 },
    { off: [1, 2], count: 3, launchIndex: 0 },
    { off: [2], count: 3, launchIndex: 1, upperEvent: 'ejectioncharge' },
    { off: [2], count: 3, launchIndex: 1, upperEvent: 'launch' },
  ])('omits disabled CDX1 boosters $off of $count stages and writes their effective timing ($upperEvent)', ({ off, count, launchIndex, upperEvent }) => {
    const d = input();
    d.tree.components[0]!.id = 'upper';
    const stageActiveness: Record<string, boolean> = {};
    const motor = { designation: 'G80', manufacturer: 'AeroTech', diameter: 0.029, length: 0.1,
      delay: 5, ignitionEvent: 'burnout', ignitionDelay: 5 };
    d.motors.b = { ...motor, ignitionEvent: off.length === 2 ? 'automatic' : 'burnout' };
    for (let i = 1; i < count; i++) {
      const id = `stage${i}`;
      d.tree.components.push({ type: 'stage', id, name: `Booster ${i}`, separationEvent: 'ejection', separationDelay: 2,
        separationAltitude: 300, nozzleExitDiameter: 0.01,
        children: [{ type: 'bodytube', id: `motor${i}`, length: 0.3, outerRadius: 0.03 }] });
      stageActiveness[id] = !off.includes(i);
      d.motors[`motor${i}`] = { ...motor, designation: `H${100 + i}`,
        ignitionEvent: i === 1 && launchIndex === 1 ? upperEvent : 'burnout' };
    }
    d.configs = [{ id: 'a', name: 'Test', isDefault: true, motors: {}, stageActiveness }];
    d.activeConfigId = 'a';
    const notes: string[] = [];
    const xml = exportCdx1({ name: 'Stages', tree: d.tree, motors: d.motors, stageActiveness, notes });
    const preview = checkFormatLoss('cdx1', d).losses;
    for (const i of off) {
      expect(xml).toContain(`<IncludeBooster${i}>False</IncludeBooster${i}>`);
      expect(xml).not.toContain(`<Booster${i}Engine>`);
      expect(xml).toContain(`<Booster${i}Nozzle>0</Booster${i}Nozzle>`);
      expect(xml).toContain(`<Booster${i}NozzleDiameter>0</Booster${i}NozzleDiameter>`);
      const sep = i === 1 ? 'Booster1SeparationDelay' : 'Booster2Delay';
      expect(xml).toContain(`<${sep}>0</${sep}>`);
      const notice = notes.find(n => n.startsWith(`“Booster ${i}” is switched off`));
      expect(notice).toContain(`Its motor (H${100 + i}) and its separation setting do not come back`);
      expect(preview).toContain(notice);
      expect(preview.join(' ')).not.toMatch(new RegExp(`“Booster ${i}”: separation on the motor|Separation altitude “Booster ${i}”|Motor “H${100 + i}”`));
      expect(preview).toContain(`Booster nozzle “Booster ${i}” is not kept because this booster is switched off.`);
    }
    const tag = launchIndex === 0 ? 'SustainerIgnitionDelay' : 'Booster1IgnitionDelay';
    expect(xml).toContain(`<${tag}>0</${tag}>`);
    const catalogue = ['G80', 'H101', 'H102'].map(designation => labelMotor(designation, 'AeroTech'));
    const reopened = importCdx1(xml, { catalogue });
    const motors = Object.values(reopened.motors);
    expect(motors.map(m => m.designation)).toEqual(['G80', ...[1, 2].filter(i => i < count && !off.includes(i)).map(i => `H${100 + i}`)]);
    expect(motors.at(-1)).toMatchObject({ ignitionEvent: launchIndex === count - 1 ? 'automatic' : 'launch', ignitionDelay: 0 });
    if (launchIndex < count - 1) expect(preview.join(' ')).toContain('The motor above it then lights at launch, without its 5 s delay.');
    expect(preview.join(' ')).not.toContain(`Motor “${motors.at(-1)!.designation}”: ignition trigger/timing is not kept`);
    expect(preview.join(' ')).not.toContain(`Motor “${motors.at(-1)!.designation}” reopens at launch because there is no exported lower engine`);
    for (const i of off) delete d.motors[`motor${i}`];
    expect(line('cdx1', d, 'is switched off in this configuration')).toBe(false);
    for (const i of off) expect(line('cdx1', d, `Booster ${i}: no booster engine is exported`)).toBe(true);
  });
  it('J23N r6 uses the writer engine selection rather than a motor keyed to the stage itself', () => {
    const d = input();
    d.tree.components.push({ type: 'stage', id: 'lower', name: 'EX Booster', nozzleExitDiameter: 0.008,
      children: [{ type: 'bodytube', id: 'boost', length: 0.3, outerRadius: 0.03 }] });
    d.motors.lower = { designation: 'G80', manufacturer: 'AeroTech', diameter: 0.029, length: 0.1, delay: 5 };
    d.motors.boost = { designation: 'G100', manufacturer: 'Home', diameter: 0.038, length: 0.15, delay: 5 };
    expect(exportCdx1({ name: 'Booster', tree: d.tree, motors: d.motors })).not.toContain('<Booster1Engine>');
    expect(checkFormatLoss('cdx1', d).losses)
      .toContain('Booster nozzle “EX Booster” is not kept because this stage has no exported engine.');
  });

  it.each([false, true])('J23N r6 discloses an unsupported booster nozzle without promising preservation (typed %s)', typed => {
    const d = input();
    const booster: ComponentNode = { type: 'stage', id: 'lower', name: 'EX Booster', children: [
      { type: 'bodytube', id: 'boost', length: 0.3, outerRadius: 0.03, motorMount: true },
    ] };
    d.tree.components.push(booster);
    if (typed) booster.nozzleExitDiameter = 0.008;
    d.storedNozzleTree = structuredClone(d.tree);
    // Save receives the flight copy after the automatic EX exit was resolved.
    booster.nozzleExitDiameter = 0.008;
    d.motors.boost = { designation: 'G100', manufacturer: 'Home', diameter: 0.038, length: 0.15,
      exMotorId: 'ex:Home:G100', delay: 5 };
    const report = checkFormatLoss('cdx1', d);
    expect(report.refused).toBeNull();
    // One line per booster: a typed exit is "not kept"; a blank one is written as 0 and reopens OFF.
    const boosterLines = report.losses.filter(n => n.includes('EX Booster') && /nozzle/i.test(n));
    expect(boosterLines).toEqual([typed
      ? 'Booster nozzle “EX Booster” is not kept because this stage has no exported engine.'
      : 'EX Booster: .CDX1 writes 0 (OFF) for this stage because it has no exported engine, so any automatic exit is lost and the stage reopens with nozzle effects off. Keep an .ork copy.']);
    const xml = exportCdx1({ name: 'EX booster', tree: d.tree, motors: d.motors });
    expect(xml).toContain('<Booster1Nozzle>0</Booster1Nozzle>');
    expect(xml).toContain('<Booster1NozzleDiameter>0</Booster1NozzleDiameter>');
    // The same stage with an exported engine keeps the automatic-exit note.
    d.motors.boost!.manufacturer = 'AeroTech';
    const supported = checkFormatLoss('cdx1', d);
    expect(supported.losses.join('\n')).not.toContain('Booster nozzle');
    expect(supported.losses.some(n => n.startsWith('EX Booster: .CDX1 writes the automatic exit for the loaded motors'))).toBe(!typed);
    expect(exportCdx1({ name: 'Supported booster', tree: d.tree, motors: d.motors }))
      .not.toContain('<Booster1NozzleDiameter>0</Booster1NozzleDiameter>');
  });

  it('J23N r7 tells a blank engine-less booster with no flown exit that it reopens OFF', () => {
    const d = input();
    d.tree.components.push({ type: 'stage', id: 'lower', name: 'EX Booster', children: [
      { type: 'bodytube', id: 'boost', length: 0.3, outerRadius: 0.03, motorMount: true },
    ] });
    d.storedNozzleTree = structuredClone(d.tree);
    const report = checkFormatLoss('cdx1', d);
    expect(report.refused).toBeNull();
    expect(report.losses.filter(n => n.includes('EX Booster') && /nozzle/i.test(n))).toEqual(['EX Booster: .CDX1 writes 0 (OFF) for this stage because it has no exported engine, so any automatic exit is lost and the stage reopens with nozzle effects off. Keep an .ork copy.']);
    const xml = exportCdx1({ name: 'Bare booster', tree: d.tree, motors: d.motors });
    expect(xml).toContain('<Booster1Nozzle>0</Booster1Nozzle>');
    expect(xml).toContain('<Booster1NozzleDiameter>0</Booster1NozzleDiameter>');
  });

  it('r3 does not claim translated charge-relative staging was discarded', () => {
    const d = input();
    d.tree.components.push({ type: 'stage', id: 'lower', children: [{ type: 'bodytube', id: 'boost', length: 0.3, outerRadius: 0.03 }] });
    d.motors.b = { designation: 'Upper', manufacturer: 'AeroTech', diameter: 0.024, length: 0.1, delay: 5, ignitionEvent: 'ejectioncharge', ignitionDelay: 1.5 };
    d.motors.boost = { designation: 'Lower', manufacturer: 'AeroTech', diameter: 0.024, length: 0.1, delay: 3, autoDelay: true };
    const timers = exportCdx1({ name: 'Timers', tree: d.tree, motors: d.motors });
    expect(timers).toContain('<Booster1SeparationDelay>3</Booster1SeparationDelay>');
    expect(timers).toContain('<SustainerIgnitionDelay>1.5</SustainerIgnitionDelay>');
    expect(checkFormatLoss('cdx1', d).losses.join(' ')).not.toContain('ignition trigger/timing is not kept');
    d.motors.boost!.delay = Infinity;
    const losses = checkFormatLoss('cdx1', d).losses.join(' ');
    expect(losses).toContain('Motor “Upper” lights as the stage below separates in the .CDX1.');
    expect(losses).not.toContain('The lower motor is plugged');
  });
  it.each(['rkt', 'cdx1'] as const)('129 discloses a nondefault Maximum flight time lost by %s', format => {
    const d = input();
    expect(checkFormatLoss(format, d).losses.join(' ')).not.toContain('Maximum flight time');
    d.launch = { ...d.launch, maxFlightTimeS: 3600 };
    expect(checkFormatLoss(format, d).losses.join(' ')).toContain('Maximum flight time');
    d.launch.maxFlightTimeS = 1200;
    expect(checkFormatLoss(format, d).losses.join(' ')).not.toContain('Maximum flight time');
  });
  it.each(['podset', 'innertube'] as const)('previews the real computed override counterpart for %s', type => {
    const d = input({ type, id: 'partial', name: 'Partial', overrideCGX: 0.02,
      ...(type === 'podset' ? { children: [{ type: 'bodytube', id: 'podTube', length: 0.1, outerRadius: 0.01 }] }
        : { length: 0.1, outerRadius: 0.01 }) });
    resetEngine();
    const rocket = OrkRocket.buildTree(engineTree(d.tree));
    d.compInfo = rktComponentInfo(d.tree, id => rocket.componentInfo(id));
    const notes: string[] = [];
    exportRkt({ name: 'Preview', tree: d.tree, compInfo: d.compInfo, notes });
    const pins = (lines: string[]) => lines.filter(n => /saving a .*only override/.test(n));
    expect(pins(checkFormatLoss('rkt', d).losses)).toEqual(pins(notes));
    expect(pins(notes).length).toBe(type === 'podset' ? 0 : 1);
  });
  it.each(['toString', 'constructor', '__proto__'])('does not let stage %s hide a real booster motor in the loss review', id => {
    const d = input();
    d.tree.components.push({ type: 'stage', id, nozzleExitDiameter: 0.01, children: [{ type: 'bodytube', id: 'boost' }] });
    d.motors.boost = { designation: 'H123', manufacturer: 'AeroTech', diameter: 0.029, length: 0.1, delay: 5 };
    expect(checkFormatLoss('cdx1', d).losses.join(' ')).not.toContain('has no exported engine');
  });
  it('S1b-3 previews the solid centering ring hole loss before saving', () => {
    const ring: ComponentNode = { type: 'centeringring', name: 'Solid ring', innerRadius: 0 };
    const d = input(ring);
    const report = checkFormatLoss('rkt', d);
    expect(report.refused).toBeNull();
    expect(report.losses.join('\n')).toMatch(/Solid ring.*solid centering ring.*inside diameter 0.*automatic hole/);
    expect(report.losses.join('\n')).toContain('It stays solid until a tube passes through it. Save as .ork to keep it solid.');
    for (const radius of [undefined, 0.015]) {
      ring['innerRadius'] = radius;
      expect(line('rkt', d, 'solid centering ring')).toBe(false);
    }
    ring['innerRadius'] = 0; ring['holedBulkhead'] = true;
    expect(line('rkt', d, 'solid centering ring')).toBe(false);
    ring.type = 'bulkhead';
    expect(line('rkt', d, 'solid centering ring')).toBe(false);
  });
  it.each(['constructor', 'toString', '__proto__'])('S1d-6 does not invent inner parts from type %s', type => {
    const report = checkFormatLoss('cdx1', input({ type } as ComponentNode));
    expect(report.losses.join('\n')).not.toContain('Inner parts (');
  });
  const staged = () => {
    const d = input();
    d.tree.components.push({ type: 'stage', id: 'lower', name: 'Booster', children: [
      { type: 'bodytube', id: 'lowerTube', length: 0.2, outerRadius: 0.03 },
    ] });
    d.motors = { b: { designation: 'G80', manufacturer: 'AeroTech', diameter: 0.029, length: 0.1, delay: 5 },
      lowerTube: { designation: 'G80', manufacturer: 'AeroTech', diameter: 0.029, length: 0.1, delay: 5 } };
    return d;
  };
  it.each(['constructor', 'toString', '__proto__'])('keeps a supported booster nozzle beside id %s', id => {
    const d = staged();
    const booster = d.tree.components[1]!;
    booster.id = id;
    booster['nozzleExitDiameter'] = 0.01;
    const report = checkFormatLoss('cdx1', d);
    expect(report.refused).toBeNull();
    expect(report.losses.join(' ')).not.toMatch(/Booster nozzle.*not kept/);
    expect(report.losses.join(' ')).not.toContain('Motor “undefined”');
  });
  it.each([undefined, 'automatic', 'AUTOMATIC'] as const)('V1 warns about %s upper ignition and plugged lower motors', event => {
    const d = staged(); d.motors.b!.ignitionEvent = event;
    // The charge of the stage below has a stated time (5 s), so the file keeps it: separation then, ignition with it.
    expect(line('cdx1', d, 'not on its ejection charge')).toBe(false);
    expect(exportCdx1({ name: 'Automatic', tree: d.tree, motors: d.motors })).toContain('<Booster1SeparationDelay>5</Booster1SeparationDelay>');
    d.motors.lowerTube!.delay = Infinity;
    expect(checkFormatLoss('cdx1', d).losses.join('\n')).toContain('Motor “G80” lights as the stage below separates in the .CDX1, not on its ejection charge');
    expect(checkFormatLoss('cdx1', d).losses.join('\n')).toContain('The lower motor is plugged, so “G80” would stay unlit in the app.');
    d.motors.b!.ignitionEvent = 'burnout';
    expect(line('cdx1', d, 'not on its ejection charge')).toBe(false);
    d.motors.b!.ignitionEvent = event; delete d.motors.lowerTube;
    expect(line('cdx1', d, 'reopens at launch because there is no exported lower engine')).toBe(true);
    expect(line('cdx1', d, 'not on its ejection charge')).toBe(false);
  });
  it('canonicalizes legacy burnout for the ignition loss preview', () => {
    const d = staged();
    d.motors.b!.ignitionEvent = 'BURNOUT';
    d.motors.b!.ignitionDelay = 1.25;
    expect(line('cdx1', d, 'ignition trigger/timing')).toBe(false);
  });
  it('V2 names omitted shoulder fins and the conical shoulder conversion', () => {
    const d = input();
    const shoulder: ComponentNode = { type: 'transition', name: 'Shoulder', shape: 'ogive', length: 0.03,
      foreRadius: 0.03, aftRadius: 0.035, children: [{ type: 'trapezoidfinset', name: 'Shoulder fins' }] };
    d.tree.components[0]!.children![0]!.children = [{ type: 'podset', instanceCount: 1, radiusMethod: 'free', radiusOffset: 0,
      children: [shoulder, { type: 'bodytube', length: 0.1, outerRadius: 0.035 }] }];
    const report = checkFormatLoss('cdx1', d);
    expect(report.refused).toBeNull();
    expect(report.losses.join('\n')).toContain('fins on “Shoulder”: not in the file');
    expect(report.losses.join('\n')).toContain('“Shoulder”\'s ogive shape is written as conical');
    shoulder.shape = 'conical'; shoulder.children = [];
    expect(line('cdx1', d, 'fins on “Shoulder”')).toBe(false);
    expect(line('cdx1', d, 'shape is written as conical')).toBe(false);
  });
  it('N9 previews derived Doublewedge edges only on the written fin set', () => {
    const d = input();
    const omitted: ComponentNode = { type: 'trapezoidfinset', name: 'Shoulder fins',
      airfoilSection: 'doublewedge', rootChord: 0.09, tipChord: 0.054, airfoilLeDiamond: 0.03, airfoilTeDiamond: 0.05 };
    const written = { ...omitted, name: 'Can fins' };
    d.tree.components[0]!.children![0]!.children = [{ type: 'podset', instanceCount: 1, radiusMethod: 'free', radiusOffset: 0,
      children: [
        { type: 'transition', name: 'Shoulder', length: 0.03, children: [omitted] },
        { type: 'bodytube', length: 0.1, outerRadius: 0.035, children: [written] },
      ] }];
    const report = checkFormatLoss('cdx1', d);
    expect(report.refused).toBeNull();
    expect(report.losses).toContain('fins on “Shoulder”: not in the file.');
    expect(report.losses.filter(note => note.startsWith('Doublewedge trailing edge')))
      .toEqual(['Doublewedge trailing edge is derived by the reader: “Can fins”.']);
    expect(report.losses.find(note => note.startsWith('Fin section detail'))).not.toContain('Shoulder fins');
  });
  it.each([
    ['trailing edge', { type: 'trapezoidfinset', airfoilSection: 'biconvex', airfoilTeDiamond: 0.01 }],
    ['freeform outline', { type: 'freeformfinset' }],
    ['unselected edge', { type: 'trapezoidfinset', finLeRadius: 0.001 }],
    ['independent section', { type: 'trapezoidfinset', airfoilSection: 'doublewedge', crossSection: 'rounded' }],
    ['absolute position', { type: 'trapezoidfinset', position: { method: 'absolute', offset: 0.1 } }],
  ] as const)('N9 omits the %s reopen receipt for fins on a fin-can shoulder', (_detail, fin) => {
    const d = input();
    d.tree.components[0]!.children![0]!.children = [{ type: 'podset', instanceCount: 1, radiusMethod: 'free', radiusOffset: 0,
      children: [
        { type: 'transition', name: 'Shoulder', length: 0.03, children: [{ ...fin, name: 'Shoulder fins' }] },
        { type: 'bodytube', length: 0.1, outerRadius: 0.035, children: [{ type: 'trapezoidfinset' }] },
      ] }];
    const report = checkFormatLoss('cdx1', d);
    expect(report.refused).toBeNull();
    expect(report.losses).toContain('fins on “Shoulder”: not in the file.');
    expect(report.losses.filter(note => /^(Fin section detail|Freeform fins reopen|Absolute fin or pod positions|Fin trailing edge|Doublewedge trailing edge)/.test(note)).join('\n'))
      .not.toContain('Shoulder fins');
  });
  it('V3 reports implicit ejection chute deployment becoming apogee', () => {
    const d = input({ type: 'parachute', name: 'Default chute' });
    expect(line('cdx1', d, '“Default chute”: ejection deployment becomes apogee')).toBe(true);
    d.tree.components[0]!.children![0]!.children![0]!.deployEvent = 'apogee';
    expect(line('cdx1', d, 'ejection deployment becomes apogee')).toBe(false);
  });
  it('a separation at an upper ignition that has no time is saved as 0 s, and its delay is named as lost', () => {
    const d = staged(); Object.assign(d.tree.components[1]!, { separationEvent: 'upperignition', separationDelay: 1 });
    const losses = () => checkFormatLoss('cdx1', d).losses.filter(note => note.startsWith('Separation “Booster”'));
    d.motors.b!.ignitionEvent = 'never';
    expect(losses()).toEqual(['Separation “Booster”: upperignition separation becomes burnout with 0 s delay. The 1 s delay is not kept.']);
    Object.assign(d.motors.b!, { ignitionEvent: 'burnout', ignitionDelay: 3 });
    expect(losses()).toEqual(['Separation “Booster”: upperignition separation becomes burnout with 4 s delay.']);
  });
  it('a refused save states no separation time', () => {
    const d = staged(); d.tree.components[1]!.separationDelay = 2;
    expect(line('cdx1', d, 'becomes burnout with 7 s delay')).toBe(true);
    // Refused late, after the staging was worked out: too many fins for the format.
    const tube = d.tree.components[0]!.children!.find(n => n.type === 'bodytube')!, sustainer: ComponentNode[] = [...tube.children ?? []];
    tube.children = sustainer;
    sustainer.push({ type: 'trapezoidfinset', id: 'nine', finCount: 9, rootChord: 0.05, tipChord: 0.03, height: 0.03, sweep: 0.01, thickness: 0.002 });
    expect(checkFormatLoss('cdx1', d)).toMatchObject({ refused: expect.stringContaining('fin') });
    expect(line('cdx1', d, 'Separation “Booster”')).toBe(false);
    sustainer.pop();
    // Refused early, before it.
    d.tree.components[1]!.children![0]!.children = [{ type: 'innertube', id: 'cluster', length: 0.1, outerRadius: 0.005, motorMount: true, clusterConfiguration: '2-row' }];
    d.motors = { ...d.motors, cluster: { ...d.motors.lowerTube! } };
    const report = checkFormatLoss('cdx1', d);
    expect(report.refused).toBeTruthy();
    expect(report.losses.filter(note => note.startsWith('Separation “Booster”'))).toEqual([]);
  });
  it('V3/V6 reports default booster separation, lost delay and motorless ejection', () => {
    const d = staged(); const stage = d.tree.components[1]!;
    expect(line('cdx1', d, '“Booster”: ejection separation becomes burnout with 5 s delay')).toBe(true); // the motor's 5 s charge
    stage.separationDelay = 2;
    expect(line('cdx1', d, 'becomes burnout with 7 s delay')).toBe(true);
    expect(line('cdx1', d, 'delay is not kept')).toBe(false);
    d.motors.lowerTube!.delay = Infinity; // plugged: no time to write
    expect(line('cdx1', d, 'becomes burnout with 0 s delay. The 2 s delay is not kept.')).toBe(true);
    stage.separationEvent = 'burnout';
    expect(line('cdx1', d, 'Separation')).toBe(false);
    d.motors = {}; stage.separationEvent = 'launch';
    expect(line('cdx1', d, 'reopens on ejection with 0 s delay because this stage has no exported engine')).toBe(true);
  });
  it('V4 compares implicit normal external finishes', () => {
    const d = input();
    const parts = d.tree.components[0]!.children!;
    const nose: ComponentNode = { type: 'nosecone', name: 'Nose', length: 0.08, aftRadius: 0.03, finish: 'mirror' };
    const tube = parts[0]!;
    tube.name = 'Airframe';
    parts.unshift(nose);
    const surfaceLoss = () => checkFormatLoss('cdx1', d).losses.find(text => text.startsWith('Surface finish'));
    const mixed = surfaceLoss();
    expect(mixed).toContain('Rough Camouflage Paint');
    expect(mixed).toContain('Nose');
    expect(mixed).toContain('Airframe');
    tube.finish = 'normal';
    expect(surfaceLoss()).toBe(mixed);

    nose.finish = 'normal';
    // Uniform Regular paint: no wetted-area vote to explain, but both parts still reopen at 30.48 um.
    expect(surfaceLoss()).toBe(mixed!.replace(' (selected by exterior wetted area)', ''));
    nose.surfaceRoughness = 30.48e-6;
    tube.surfaceRoughness = 30.48e-6;
    expect(surfaceLoss()).toBeUndefined();
  });
  // The writers now write what a blank part flies (review of v0.174, B1;
  // rocksimFile.test.ts and rasaeroFile.test.ts round-trip every part type),
  // so the Save names no writer fallback for one any more.
  it.each(['tubecoupler', 'engineblock', 'trapezoidfinset', 'podset', 'parallelstage', 'bodytube', 'tubefinset',
    'transition', 'freeformfinset', 'masscomponent', 'parachute', 'streamer', 'shockcord', 'centeringring'] as const)(
    'V5 has no writer-fallback line for a blank %s', (type) => {
      const d = input({ type, name: 'Blank part' });
      if (type === 'transition') d.tree.components[0]!.children!.push({ type: 'transition', name: 'Blank part' });
      expect(checkFormatLoss('rkt', d).losses.filter(l => / is written as |one instance is written/.test(l))).toEqual([]);
    });
  it('cdx1 has no line for a blank trapezoid sweep', () => {
    const d = input({ type: 'trapezoidfinset', name: 'Blank fins' });
    expect(line('cdx1', d, 'sweep')).toBe(false);
  });
  it('V6 only calls a doublewedge trailing edge derived', () => {
    const n: ComponentNode = { type: 'trapezoidfinset', airfoilSection: 'biconvex', airfoilTeDiamond: 0.01 };
    const d = input(n);
    expect(checkFormatLoss('cdx1', d).losses.join('\n')).not.toContain('trailing edges are derived');
    expect(line('cdx1', d, 'trailing edge is not kept')).toBe(true);
    n.airfoilSection = 'doublewedge';
    expect(line('cdx1', d, 'trailing edge is derived by the reader')).toBe(true);
  });
  it('keeps a unique Q-Jet identity under its former catalogue maker in the RockSim save preview', () => {
    const row = MOTOR_DB.find(m => m.motorId === '60159ce4b94d0e00040a8402')!;
    const d = staged();
    d.motors = { b: { designation: row.designation, manufacturer: 'AeroTech',
      diameter: row.diameter / 1000, length: row.length / 1000, delay: 7 } };
    expect(line('rkt', d, 'Motor identity')).toBe(false);
  });

  it.each(['rkt', 'cdx1'] as const)('%s suppresses recreated stage names and unambiguous motor identity', format => {
    const d = staged(); d.tree.components[0]!.name = 'Sustainer';
    d.motors = { b: { designation: 'C6', manufacturer: 'Estes', diameter: 0.018, length: 0.07, delay: 5, type: 'single' } };
    expect(line(format, d, 'stage names')).toBe(false);
    expect(line(format, d, 'Motor identity')).toBe(false);
    d.tree.components[0]!.name = 'Custom stage';
    expect(line(format, d, 'stage names')).toBe(true);
    d.motors.b!.designation = 'Unknown999';
    expect(line(format, d, 'Motor identity')).toBe(true);
    d.motors.b!.designation = 'H160'; d.motors.b!.manufacturer = 'Cesaroni';
    expect(line(format, d, 'Motor identity')).toBe(true);
    d.motors.b!.exMotorId = 'ex:test';
    expect(line(format, d, 'Motor identity')).toBe(false);
    expect(line(format, d, 'EX motor')).toBe(true);
  });
  it('does not flag the CDX1 reader’s generic component and recovery names', () => {
    const d = input();
    d.tree.components[0]!.name = 'Sustainer';
    const body = d.tree.components[0]!.children![0]!; body.name = 'Body tube';
    body.children = [{ type: 'trapezoidfinset', name: 'Fins' },
      { type: 'parachute', name: 'Main', deployEvent: 'altitude' },
      { type: 'parachute', name: 'Drogue', deployEvent: 'apogee' }];
    expect(line('cdx1', d, 'Component and stage names')).toBe(false);
    body.children[1]!.name = 'Custom main';
    expect(line('cdx1', d, 'Component and stage names')).toBe(true);
  });
});

const input = (node?: ComponentNode): FormatLossInput => ({
  tree: { name: 'Test', components: [{ type: 'stage', id: 's', children: [
    { type: 'bodytube', id: 'b', length: 0.5, outerRadius: 0.03, children: node ? [node] : [] },
  ] }] }, launch: { ...DEFAULT_CONDITIONS }, motors: {}, configs: [], activeConfigId: null,
  measured: { massKg: null, cgM: null }, flightData: {},
});

it.each([['mirror', 0], ['optimum', 0], ['roughunfinished', 3]])(
  'Dec21:S1b-b4 saves named finish %s as the nearest RockSim code %i', (finish, code) => {
    const d = input();
    const body = d.tree.components[0]!.children![0]!;
    body.finish = finish;
    expect(exportRkt({ name: 'Test', tree: d.tree })).toContain(`<FinishCode>${code}</FinishCode>`);
    expect(checkFormatLoss('rkt', d).losses.join(' ')).toContain('Surface finish is reduced');
  },
);

it.each([0.002, undefined])('Dec21:S13b-g4 uses the current host bore for automatic tube-fin finish loss (wall: %s)', thickness => {
  const d = input({ type: 'tubefinset', name: 'Tube fins', finCount: 6, autoRadius: true,
    thickness, surfaceRoughness: 400e-6, finish: 'rough' });
  const host = d.tree.components[0]!.children![0]!;
  host.thickness = 0.002;
  host.outerRadius = 0.008;
  const losses = () => checkFormatLoss('rkt', d).losses.filter(n => /surface finish/i.test(n));
  expect(losses()).toEqual([expect.stringMatching(/custom roughness/)]);
  host.outerRadius = 0.005;
  expect(losses()).toEqual(['Surface finish is reduced to RockSim’s nearest finish choice: “Tube fins”.']);
  expect(exportRkt({ name: 'Test', tree: d.tree })).toMatch(/<TubeFinSet>[\s\S]*?<FinishCode>3<\/FinishCode>/);
});

it('reports a single RockSim loss for a custom surface with an unsupported fallback preset', () => {
  const data = input();
  const body = data.tree.components[0]!.children![0]!;
  body.name = 'Custom airframe';
  body.finish = 'optimum';
  body.surfaceRoughness = 6.35e-6;
  const { losses } = checkFormatLoss('rkt', data);
  const finishLosses = losses.filter(line => /surface finish/i.test(line) && line.includes('Custom airframe'));
  expect(finishLosses).toEqual([expect.stringMatching(/nearest RockSim surface finish preset in place of custom roughness/)]);
});

it.each(['', '  '])('S7b-g4 r2 names cleared components in loss previews (%j)', name => {
  const d = input();
  d.tree.components.push({ type: 'stage', name, separationEvent: 'never', children: [
    { type: 'bodytube', length: 0.2, outerRadius: 0.03 },
  ] });
  expect(checkFormatLoss('cdx1', d).losses.join(' ')).toContain('Separation “stage”:');
});

it.each([['rkt', exportRkt], ['cdx1', exportCdx1]] as const)('S7b-g4 r2 names cleared components in the %s writer', (_format, writer) => {
  for (const name of ['', '  ']) {
    const d = input({ type: 'tubehole', name } as unknown as ComponentNode);
    const body = d.tree.components[0]!.children![0]!;
    body.name = name;
    body.overrideMass = 1;
    body.overrideSubcomponentsMass = true;
    body.children!.push({ type: 'parachute', id: 'chute', name, deployEvent: 'apogee' });
    d.tree.components.push({ type: 'stage', name, separationEvent: 'never', children: [
      { type: 'bodytube', length: 0.2, outerRadius: 0.03 },
    ] });
    const notes: string[] = [];
    writer({ name: 'Blank names', tree: d.tree, motors: {}, notes, dryRun: true,
      overrides: { deployments: { chute: { deployEvent: 'altitude', deployAltitude: 100, deployDelay: 0 } } } });
    expect.soft(notes.join(' ')).toContain('Tube hole “Hole”');
    expect.soft(notes.join(' ')).not.toContain('“”');
    expect.soft(notes.join(' ')).not.toContain('“  ”');
    expect.soft(notes.join(' ')).toContain(writer === exportRkt ? '“bodytube”: its mass override covers' : '“Parachute”: the parachute');
  }
});
const line = (format: LossyFormat, data: FormatLossInput, text: string) =>
  checkFormatLoss(format, data).losses.some(l => l.includes(text));

/**
 * Board Tier 2, "A RASAero save still drops a strap-on, or a pod it cannot
 * write, without a word" (filed at v0.148). Since v0.156 (41cbdbd4) the writer
 * refuses both, and the Save .CDX1 dialog shows the refusal ("Can't save in
 * RASAero II format (.CDX1)", FormatLossDialog) from this report: nothing of either is dropped
 * silently. Pinned here, on the path the dialog reads.
 */
describe('a .CDX1 save cannot drop a strap-on or an unwritable pod without a word', () => {
  it.each([
    ['a strap-on', { type: 'parallelstage', name: 'Strap-ons', children: [{ type: 'bodytube', length: 0.3, outerRadius: 0.02 }] },
      /RASAero has no parallel staging/],
    ['an off-axis pod', { type: 'podset', instanceCount: 2, radiusMethod: 'free', radiusOffset: 0.05,
      children: [{ type: 'bodytube', length: 0.2, outerRadius: 0.035 }] }, /off-axis or repeated pods/],
    ['a pod that is neither a fin can nor a boat tail', { type: 'podset', name: 'Odd pod', instanceCount: 1,
      radiusMethod: 'free', radiusOffset: 0, children: [{ type: 'bodytube', length: 0.2, outerRadius: 0.01 }] },
    /cannot represent pod set “Odd pod” as a fin can or boat tail/],
  ] as [string, ComponentNode, RegExp][])('%s refuses the save, by name', (_what, node, why) => {
    expect(checkFormatLoss('cdx1', input(node)).refused).toMatch(why);
  });

  it('a pod set somewhere the writer cannot put one refuses too', () => {
    const d = input();
    d.tree.components[0]!.children!.unshift({ type: 'nosecone', id: 'n', length: 0.2, aftRadius: 0.03,
      children: [{ type: 'podset', name: 'Nose pod', instanceCount: 1, radiusMethod: 'free', radiusOffset: 0,
        children: [{ type: 'bodytube', length: 0.1, outerRadius: 0.035 }] }] });
    expect(checkFormatLoss('cdx1', d).refused).toMatch(/cannot represent pod set “Nose pod” in this location/);
  });
});

// Every row removes just the data named by its detector for the negative case.
const cases: [LossyFormat, string, ComponentNode, ComponentNode][] = [
  ['rkt', 'Rail buttons', { type: 'railbutton' }, { type: 'bodytube' }],
  ['rkt', 'Protuberances', { type: 'protuberance' } as unknown as ComponentNode, { type: 'bodytube' }],
  ['rkt', 'Camera shrouds', { type: 'fairing' }, { type: 'bodytube' }],
  ['rkt', 'Ogive shape', { type: 'nosecone', shape: 'ogive', shapeParameter: 0.5 }, { type: 'nosecone' }],
  ['rkt', 'clipping', { type: 'transition', clipped: true }, { type: 'transition' }],
  ['rkt', 'Supersonic fin', { type: 'trapezoidfinset', airfoilSection: 'hexagonal' }, { type: 'trapezoidfinset', crossSection: 'rounded' }],
  ['rkt', 'Fillet material group', { type: 'trapezoidfinset', filletMaterialGroup: 'Custom' }, { type: 'trapezoidfinset' }],
  ['rkt', 'case-as-airframe', { type: 'bodytube', caseAirframe: true }, { type: 'bodytube' }],
  ['rkt', 'Multiple ring', { type: 'centeringring', instanceCount: 2 }, { type: 'centeringring', instanceCount: 1 }],
  ['rkt', 'Ring radial', { type: 'bulkhead', radialPosition: 0.01 }, { type: 'bulkhead', radialPosition: 0 }],
  ['rkt', 'Multiple launch', { type: 'launchlug', instanceCount: 2 }, { type: 'launchlug', instanceCount: 1 }],
  // A .rkt re-read packs a parachute itself (rktPackedChuteSize: 0.9 x the
  // 30 mm tube it sits in), so only a size that differs is lost.
  ['rkt', 'Packed recovery', { type: 'parachute', packedLength: 0.1 }, { type: 'parachute', packedLength: 0.027, packedRadius: 0.027 }],
  ['rkt', 'Packed recovery', { type: 'streamer', packedLength: 0.1 }, { type: 'streamer' }],
  ['rkt', 'Mass-object size', { type: 'masscomponent', radius: 0.01 }, { type: 'masscomponent' }],
  ['rkt', 'CG overrides at or ahead', { type: 'bodytube', overrideCGX: 0 }, { type: 'bodytube' }],
  ['rkt', 'CG overrides at or ahead', { type: 'nosecone', overrideCGX: -0.02 }, { type: 'nosecone', overrideCGX: 0.02 }],
  ['rkt', 'CG overrides at or ahead', { type: 'bodytube', overrideCGX: -0.02 }, { type: 'masscomponent', overrideCGX: -0.02 }],
  ['rkt', 'CG overrides at or ahead', { type: 'bodytube', overrideCGX: 0 }, { type: 'shockcord', overrideCGX: 0 }],
  ['rkt', 'CG overrides at or ahead', { type: 'bodytube', overrideCGX: 0 }, { type: 'stage', overrideCGX: 0 }],
  ['rkt', 'CG overrides at or ahead', { type: 'parallelstage', overrideMass: 0.1, overrideCGX: 0 }, { type: 'parallelstage', overrideMass: 0.1 }],
  ['rkt', 'CG overrides at or ahead', { type: 'podset', overrideCGX: 0 }, { type: 'railbutton', overrideCGX: 0 }],
  ['rkt', 'CG overrides at or ahead', { type: 'bodytube', overrideCGX: 0 }, { type: 'protuberance', overrideCGX: 0 } as unknown as ComponentNode],
  ['rkt', 'CG overrides at or ahead', { type: 'bodytube', overrideCGX: 0 }, { type: 'tubehole', overrideCGX: 0 } as unknown as ComponentNode],
  ['rkt', 'CG overrides at or ahead', { type: 'bodytube', overrideCGX: 0 }, { type: 'fairing', overrideCGX: 0 }],
  ['rkt', 'reopens on Auto', { type: 'streamer', cd: 0.75 }, { type: 'streamer', cd: 0.8 }],
  ['rkt', 'Automatic recovery Cd', { type: 'streamer' }, { type: 'streamer', cd: 0.3 }],
  ['rkt', 'Automatic recovery Cd', { type: 'parachute' }, { type: 'parachute', cd: 1.2 }],
  ['rkt', 'Shock-cord CG', { type: 'shockcord', overrideCGX: 0.1 }, { type: 'shockcord' }],
  ['rkt', 'Surface finish', { type: 'bodytube', finish: 'mirror' }, { type: 'bodytube', finish: 'normal' }],
  ['rkt', 'Dormant maximum', { type: 'innertube', maxMotorLength: 0 }, { type: 'innertube' }],
  ['rkt', 'Drag overrides', { type: 'bodytube', overrideCD: 0 }, { type: 'bodytube' }],
  ['rkt', 'Separation settings', { type: 'parallelstage', separationDelay: 1 }, { type: 'podset' }],
  ['cdx1', 'Inner parts', { type: 'innertube' }, { type: 'bodytube' }],
  ['cdx1', 'Rail buttons', { type: 'railbutton' }, { type: 'bodytube' }],
  ['cdx1', 'Launch lugs', { type: 'launchlug' }, { type: 'bodytube' }],
  ['cdx1', 'Protuberances', { type: 'protuberance' } as unknown as ComponentNode, { type: 'bodytube' }],
  ['cdx1', 'Streamers', { type: 'streamer' }, { type: 'bodytube' }],
  ['cdx1', 'Parachute construction', { type: 'parachute', deployEvent: 'apogee' }, { type: 'bodytube' }],
  ['cdx1', 'Unsupported parachute', { type: 'parachute', deployEvent: 'ejection' }, { type: 'parachute', deployEvent: 'apogee' }],
  ['cdx1', 'Fin cant', { type: 'trapezoidfinset', cant: 0.1 }, { type: 'trapezoidfinset', crossSection: 'airfoil' }],
  ['cdx1', 'Fin tabs', { type: 'trapezoidfinset', tabHeight: 0.01, tabLength: 0.03 }, { type: 'trapezoidfinset' }],
  ['cdx1', 'Absolute fin', { type: 'trapezoidfinset', position: { method: 'absolute', offset: 0.2 } }, { type: 'trapezoidfinset' }],
  ['cdx1', 'Fin section detail', { type: 'trapezoidfinset', finLeRadius: 0.001 }, { type: 'trapezoidfinset', crossSection: 'rounded' }],
  ['cdx1', 'Materials and walls', { type: 'bodytube', thickness: 0.001 }, { type: 'bodytube' }],
  ['cdx1', 'Component and stage names', { type: 'bodytube', name: 'My tube' }, { type: 'bodytube' }],
  ['cdx1', 'Nose and transition shoulders', { type: 'nosecone', shoulderLength: 0.01 }, { type: 'nosecone' }],
  ['cdx1', 'Motor mounts', { type: 'bodytube', motorMount: true }, { type: 'bodytube' }],
  ['cdx1', 'Individual mass', { type: 'bodytube', overrideMass: 0 }, { type: 'bodytube' }],
  ['rkt', 'Stage mass includes-motor', { type: 'parallelstage', overrideIncludesMotor: 'M1297' }, { type: 'parallelstage' }],
  ['cdx1', 'Nose shape parameter', { type: 'nosecone', shape: 'ogive', shapeParameter: 0.5 }, { type: 'nosecone' }],
  ['cdx1', 'Freeform fins', { type: 'freeformfinset', points: [[0, 0], [0.02, 0.03], [0.04, 0.03], [0.05, 0]] }, { type: 'trapezoidfinset' }],
];
describe('design-specific format losses', () => {
  it('cdx1 reports a surface finish loss when the fin differs from the exactly carried global finish', () => {
    const fin: ComponentNode = { type: 'trapezoidfinset', finish: 'polished' };
    const d = input(fin);
    d.tree.components[0]!.children![0]!.finish = 'mirror';
    expect(line('cdx1', d, 'Surface finish')).toBe(true);
    fin.finish = 'mirror';
    expect(line('cdx1', d, 'Surface finish')).toBe(false);
  });
  it.each([
    ['parachute', 'lineDensity'], ['parachute', 'surfaceDensity'],
    ['streamer', 'surfaceDensity'], ['shockcord', 'lineDensity'],
  ] as const)('does not report preserved zero-density %s %s as a loss', (type, key) => {
    expect(line('rkt', input({ type, [key]: 0 }), 'Zero-density')).toBe(false);
    expect(line('rkt', input({ type, [key]: 0.001 }), 'Zero-density')).toBe(false);
  });
  it.each(cases)('%s: %s only when present', (format, text, present, absent) => {
    expect(line(format, input(present), text)).toBe(true);
    expect(line(format, input(absent), text)).toBe(false);
  });
  it.each(['rkt', 'cdx1'] as const)('%s reports real exporter refusal', format => {
    const d = input(); d.tree.components = Array.from({ length: 4 }, () => ({ type: 'stage' as const }));
    expect(checkFormatLoss(format, d).refused).toMatch(/at most 3 stages/);
  });
  it('does not warn on default launch settings or appearance', () => {
    const d = input({ type: 'bodytube', color: '#ff0000', density: 680, thickness: 0.0005 });
    d.tree.components[0]!.children![0]!.density = 680;
    d.tree.components[0]!.children![0]!.thickness = 0.0005;
    expect(checkFormatLoss('rkt', d).losses).toEqual([]);
    expect(line('cdx1', input(), 'Launch settings')).toBe(false);
  });
  it.each(['rkt', 'cdx1'] as const)('%s names nondefault lost launch fields', format => {
    const d = input(); d.launch.latitudeDeg += 1;
    expect(line(format, d, 'Latitude')).toBe(true);
    expect(line(format, input(), 'Latitude')).toBe(false);
  });
  it.each([
    ['launchRodLengthM', 2, 'Rod length', false], ['launchRodAngleDeg', 5, 'Rod angle', false],
    // Rod aim acts only on a tilted rod: formatLoss.safety.test.ts.
    ['launchGuideAllowance', false, 'Allow for lug', true],
    ['windAverage', 5, 'Wind avg', false], ['windStdDev', 1, 'Wind gusts', true],
    ['launchAltitudeM', 100, 'Site altitude', false], ['temperatureC', 25, 'Temperature', false],
    ['pressureHPa', 1000, 'Station pressure', false], ['latitudeDeg', 45, 'Latitude', true],
    ['longitudeDeg', 20, 'Longitude', true], ['geodeticMethod', 'flat', 'Geodetic calculations', true],
    ['timeStepS', 0.01, 'Time step', true],
  ] as const)('checks the actual default for %s', (key, value, label, cdxLoss) => {
    const d = input(); d.launch = { ...d.launch, [key]: value } as LaunchConditions;
    expect(line('rkt', d, label)).toBe(true);
    const launchLoss = checkFormatLoss('cdx1', d).losses.find(note => note.startsWith('Launch settings ('));
    expect(launchLoss?.includes(label) ?? false).toBe(cdxLoss);
    expect(line('rkt', input(), label)).toBe(false);
  });
  it('previews the reopened pressure when a CDX1 sea-level equivalent is outside 28–31 inHg', () => {
    const d = input();
    d.launch.pressureHPa = 900;
    expect(checkFormatLoss('cdx1', d).losses).toContainEqual(expect.stringMatching(
      /outside the normal CDX1 altimeter band.*Reopening in the app sets Station pressure to 900(?:\.\d+)? mbar/,
    ));
  });
  it.each(['rkt', 'cdx1'] as const)('%s detects measurements, motors and summaries', format => {
    const d = input(); d.measured.cgM = 0.2;
    d.motors.b = { designation: 'EX Test', exMotorId: 'ex:1', diameter: 0.02, length: 0.1, delay: 5, padMassKg: 1 };
    d.flightData = { run: {} } as FormatLossInput['flightData'];
    for (const text of ['Measured mass', 'EX motor “EX Test”', 'Weighed pad mass', 'Flight summaries']) {
      expect(line(format, d, text)).toBe(true);
      expect(line(format, input(), text)).toBe(false);
    }
  });
  it.each(['rkt', 'cdx1'] as const)('%s writes only the active flight configuration and names it', format => {
    const d = input();
    d.configs = [{ id: 'a', name: 'Club flight', motors: {}, isDefault: true }]; d.activeConfigId = 'a';
    expect(line(format, d, 'Flight configurations:')).toBe(false);
    d.configs.push({ id: 'b', name: 'Other', motors: {}, isDefault: false, nozzles: { s: 0 } });
    expect(line(format, d, 'only “Club flight” is written')).toBe(true);
    expect(line(format, d, 'Which stages each flight configuration switches off')).toBe(false);
    // audit 2026-10-11, S1d-1: desktop OR writes all-true stage maps too.
    d.configs[0]!.stageActiveness = { s: true };
    expect(line(format, d, 'Which stages each flight configuration switches off')).toBe(false);
    d.configs[0]!.stageActiveness = { s: false };
    expect(line(format, d, 'Which stages each flight configuration switches off')).toBe(true);
  });
  it('Dec21:S7c-1 a .CDX1 keeps a booster without a motor out of its simulation, so that mark is not lost', () => {
    const d = input();
    const top = d.tree.components[0]!;
    const booster = { ...structuredClone(top), id: 'low', name: 'Booster' };
    const relabel = (nodes: ComponentNode[]): ComponentNode[] => nodes.map(n => ({ ...n, id: `low-${n.id}`, ...(n.children ? { children: relabel(n.children) } : {}) }));
    booster.children = relabel(booster.children!);
    d.tree = { ...d.tree, components: [top, booster] };
    d.configs = [{ id: 'a', name: 'Sustainer only', motors: {}, isDefault: true, stageActiveness: { [top.id!]: true, low: false } }];
    d.activeConfigId = 'a';
    const lost = 'Which stages each flight configuration switches off';
    expect([line('cdx1', d, lost), line('rkt', d, lost)]).toEqual([false, true]);
    d.configs[0]!.stageActiveness = { [top.id!]: false, low: true };
    expect([line('cdx1', d, lost), line('rkt', d, lost)]).toEqual([true, true]);
  });
  it('reports stage names and ineffective overrides only when stored', () => {
    const d = input(); const stage = d.tree.components[0]!;
    for (const text of ['Axial stage names', 'Stage mass/CG']) expect(line('rkt', d, text)).toBe(false);
    stage.name = 'Booster'; stage.overrideCGX = 0.1;
    for (const text of ['Axial stage names', 'Stage mass/CG']) expect(line('rkt', d, text)).toBe(true);
  });
  it('reports extra parachutes only beyond the first two, and names the omitted chute', () => {
    const d = input(); const body = d.tree.components[0]!.children![0]!;
    body.children = [{ type: 'parachute', deployEvent: 'apogee' }, { type: 'parachute', deployEvent: 'altitude' }];
    expect(line('cdx1', d, 'Additional parachutes')).toBe(false);
    body.children.push({ type: 'parachute', name: 'Backup', deployEvent: 'apogee', deployDelay: 2 });
    expect(line('cdx1', d, 'Additional parachutes are omitted, including their delays: “Backup”')).toBe(true);
  });
  it('covers booster geometry, nozzle and separation loss without inventing an engine', () => {
    const d = input();
    const stage: ComponentNode = { type: 'stage', id: 'boost', children: [{ type: 'bodytube', id: 'boostTube' }] };
    d.tree.components.push(stage);
    for (const text of ['Booster geometry', 'Booster nozzle', 'Separation ']) expect(line('cdx1', d, text)).toBe(false);
    stage.children!.push({ type: 'nosecone' }); stage.nozzleExitDiameter = 0.02; stage.separationEvent = 'ejection';
    for (const text of ['Booster geometry', 'Booster nozzle']) expect(line('cdx1', d, text)).toBe(true);
    expect(line('cdx1', d, 'Separation ')).toBe(false); // motorless ejection still reopens on ejection
    d.motors.boostTube = { designation: 'G80', manufacturer: 'AeroTech', diameter: 0.029, length: 0.1, delay: 5 };
    expect(line('cdx1', d, 'Booster nozzle')).toBe(false);
    expect(line('cdx1', d, 'Separation ')).toBe(true);
  });
  it.each([
    ['ejection', 0, []],
    ['burnout', 2, ['Separation “Booster”: reopens on ejection with 0 s delay because this stage has no exported engine. The 2 s delay is not kept.']],
  ] as const)('W2I r4 S1c-g1: previews %s separation for an omitted Klima booster', (separationEvent, separationDelay, separationNotes) => {
    const d = input();
    d.tree.components.push({ type: 'stage', id: 'boosterStage', name: 'Booster', separationEvent, separationDelay,
      children: [{ type: 'bodytube', id: 'boostTube', length: 0.3, outerRadius: 0.03 }] });
    d.motors.boostTube = { designation: 'Test booster', manufacturer: 'Klima', diameter: 0.018, length: 0.1, delay: 5 };
    // A stale stage-keyed motor is visible to a tree-wide search but never written.
    d.motors.boosterStage = { ...d.motors.boostTube, manufacturer: 'AeroTech' };
    const xml = exportCdx1({ name: 'Booster', tree: d.tree, motors: d.motors });
    expect(xml).not.toContain('<Booster1Engine>');
    expect(xml).toContain('<IncludeBooster1>False</IncludeBooster1>');
    expect(checkFormatLoss('cdx1', d).losses.filter(note => note.startsWith('Separation “Booster”'))).toEqual(separationNotes);

    d.motors.boostTube.manufacturer = 'AeroTech';
    const includedXml = exportCdx1({ name: 'Booster', tree: d.tree, motors: d.motors });
    expect(includedXml).toContain('<IncludeBooster1>True</IncludeBooster1>');
    expect(checkFormatLoss('cdx1', d).losses.filter(note => note.startsWith('Separation “Booster”')))
      .toEqual(separationEvent === 'burnout' ? [] : ['Separation “Booster”: ejection separation becomes burnout with 5 s delay.']);
  });
  it('covers manufacturer, ejection and ignition losses, including bottom-stage delay', () => {
    const d = input();
    d.motors.b = { designation: 'EX-1', manufacturer: 'Unknown', diameter: 0.02, length: 0.1, delay: 5, ignitionEvent: 'never', ignitionDelay: 1 };
    expect(line('cdx1', d, 'Choose the motor on RASAero’s Flight Simulation screen')).toBe(true);
    expect(line('cdx1', input(), 'Choose the motor on RASAero’s Flight Simulation screen')).toBe(false);
    for (const text of ['selected ejection delay', 'ignition trigger/timing']) expect(line('cdx1', d, text)).toBe(false);
    expect(line('cdx1', d, 'The Never setting')).toBe(false);
    d.motors.b.manufacturer = 'AeroTech';
    for (const text of ['selected ejection delay', 'The Never setting for motor “EX-1” is lost. If the reader finds all the motors named in the file, this motor lights at launch with no delay']) {
      expect(line('cdx1', d, text)).toBe(true); expect(line('cdx1', input(), text)).toBe(false);
    }
    expect(line('cdx1', d, 'ignition trigger/timing')).toBe(false);
    d.motors.b.ignitionEvent = 'burnout';
    expect(line('cdx1', d, 'Choose the motor on RASAero’s Flight Simulation screen')).toBe(false);
    expect(line('cdx1', d, 'ignition trigger/timing')).toBe(false);
    d.tree.components.unshift({ type: 'stage', children: [{ type: 'bodytube' }] }, { type: 'stage', children: [{ type: 'bodytube' }] });
    expect(line('cdx1', d, 'Bottom-stage ignition delay')).toBe(true);
    d.motors.b.manufacturer = 'Unknown';
    expect(line('cdx1', d, 'Bottom-stage ignition delay')).toBe(false);
    d.motors.b.manufacturer = 'AeroTech';
    d.motors.b.ignitionDelay = 0;
    expect(line('cdx1', d, 'Bottom-stage ignition delay')).toBe(false);
  });
  it('reports Never instead of a separate ignition-delay loss for a written Booster2 motor', () => {
    const d = input();
    d.tree.components.push(
      { type: 'stage', children: [{ type: 'bodytube', id: 'middle', length: 0.3, outerRadius: 0.02 }] },
      { type: 'stage', children: [{ type: 'bodytube', id: 'bottom', length: 0.3, outerRadius: 0.02 }] },
    );
    d.motors.bottom = { designation: 'Test bottom', manufacturer: 'AeroTech', diameter: 0.024, length: 0.07,
      cdx1SourceEngine: 'Test bottom  (AT)', delay: 5, ignitionEvent: 'never', ignitionDelay: 2 };
    expect(exportCdx1({ name: 'Three stages', tree: d.tree, motors: d.motors })).toContain('<Booster2Engine>Test bottom  (AT)</Booster2Engine>');
    expect(line('cdx1', d, 'The Never setting for motor “Test bottom” is lost')).toBe(true);
    expect(line('cdx1', d, 'Bottom-stage ignition delay')).toBe(false);
    d.motors.bottom.ignitionEvent = 'launch';
    expect(line('cdx1', d, 'Bottom-stage ignition delay')).toBe(true);
  });
  it('W2I r4 S1c-g1 distinguishes an omitted immediate engine from no lower engine', () => {
    const d = input();
    d.tree.components.push(
      { type: 'stage', children: [{ type: 'bodytube', id: 'middle' }] },
      { type: 'stage', children: [{ type: 'bodytube', id: 'bottom' }] },
    );
    const motor = { designation: 'Sustainer', manufacturer: 'AeroTech', diameter: 0.029, length: 0.1, ignitionEvent: 'automatic', delay: 5 };
    d.motors.b = motor;
    d.motors.middle = { ...motor, designation: 'Middle booster', manufacturer: 'Klima', delay: Infinity };
    d.motors.bottom = { ...motor, designation: 'Bottom booster' };
    const { losses } = checkFormatLoss('cdx1', d);
    expect(losses).toContainEqual(expect.stringMatching(/no motor that fits.*Middle booster.*flies without this booster.*include the booster/));
    expect(losses).toContainEqual(expect.stringMatching(/Motor “Sustainer”.*immediately below\. That stage has no exported engine.*would stay unlit.*The lower motor is plugged, so “Sustainer” would stay unlit in the app\./));
    expect(losses).not.toContainEqual(expect.stringMatching(/Motor “Sustainer”.*(?:lights on the burnout|reopens at launch)/));
    delete d.motors.bottom;
    expect(line('cdx1', d, 'reopens at launch because there is no exported lower engine')).toBe(true);
  });
  it('W2I r3 S1c-g1 keeps the plugged warning off when Auto delay is selected', () => {
    const d = input();
    d.tree.components.push({ type: 'stage', children: [{ type: 'bodytube', id: 'lower' }] });
    const motor = { designation: 'Sustainer', manufacturer: 'AeroTech', diameter: 0.029, length: 0.1, ignitionEvent: 'automatic', delay: 5 };
    d.motors.b = motor;
    d.motors.lower = { ...motor, designation: 'Lower booster', delay: Infinity, autoDelay: true };
    expect(line('cdx1', d, 'lights as the stage below separates')).toBe(true);
    expect(line('cdx1', d, 'The lower motor is plugged')).toBe(false);
  });
  it.each(['rkt', 'cdx1'] as const)('%s retains all existing writer and save-path notes', format => {
    const d = input({ type: 'trapezoidfinset', filletRadius: 0.001 });
    d.tree.components[0]!.nozzleExitDiameter = 0;
    d.tree.components[0]!.children![0]!.motorMount = true;
    d.tree.components[0]!.children![0]!.maxMotorLength = 0.2;
    d.launch.windLevels = [{ altitude: 100, speed: 2, direction: 0 }];
    d.launch.launchRodAimDeg = 20; d.launch.launchRodAngleDeg = 5;
    const existing: string[] = [];
    if (format === 'rkt') exportRkt({ name: 'Test', tree: d.tree, notes: existing, compInfo: {} });
    else exportCdx1({ name: 'Test', tree: d.tree, notes: existing, launch: d.launch });
    const report = checkFormatLoss(format, d);
    for (const text of existing) expect(report.losses).toContain(text);
    for (const text of ['Winds aloft', 'Maximum motor length']) expect(report.losses.join('\n')).toContain(text);
    expect(report.losses.join('\n').includes('explicit nozzle OFF')).toBe(format === 'rkt');
    if (format === 'cdx1') expect(report.losses.join('\n')).toContain('Rod aim (20°)');
  });
  it('J23N r4 discloses automatic CDX1 exits becoming fixed, including no flown exit', () => {
    const d = input();
    expect(line('cdx1', d, 'automatic motor-following')).toBe(true);
    // The writer receives the flown tree, while losses describe stored intent.
    const storedNozzleTree = d.tree;
    const tree = { ...d.tree, components: d.tree.components.map(s => ({ ...s, nozzleExitDiameter: 0.01 })) };
    expect(line('cdx1', { ...d, tree, storedNozzleTree }, 'automatic motor-following')).toBe(true);
    expect(line('cdx1', { ...d, tree }, 'automatic motor-following')).toBe(false);
  });
  it('names a delayed supported chute through the existing note and stays silent for zero delay', () => {
    const d = input({ type: 'parachute', deployEvent: 'apogee', deployDelay: 2 });
    expect(line('cdx1', d, 'cannot store deployment delays')).toBe(true);
    expect(line('cdx1', input({ type: 'parachute', deployEvent: 'apogee' }), 'cannot store deployment delays')).toBe(false);
  });
  it('keeps rounded and airfoil freeform fins writable in RockSim, and plain fin thickness in CDX1', () => {
    for (const crossSection of ['rounded', 'airfoil']) {
      const d = input({ type: 'freeformfinset', id: 'fin', crossSection, thickness: 0.003,
        points: [[0, 0], [0.01, 0.03], [0.04, 0.03], [0.05, 0]] });
      d.compInfo = { fin: { mass: 0.01, cgX: 0.02 } };
      expect(checkFormatLoss('rkt', d).refused).toBeNull();
      expect(checkFormatLoss('cdx1', d).refused).toBeNull();
      expect(line('cdx1', d, 'Materials and walls')).toBe(false);
    }
  });
  it('does not call an exactly carried CDX1 finish or double-wedge trailing edge a loss', () => {
    const polished = input({ type: 'bodytube', finish: 'finishpolished' });
    polished.tree.components[0]!.children![0]!.finish = 'finishpolished';
    expect(line('cdx1', polished, 'Surface finish')).toBe(false);
    const fin: ComponentNode = { type: 'trapezoidfinset', rootChord: 0.1, tipChord: 0.06,
      airfoilSection: 'doublewedge', crossSection: 'airfoil', airfoilLeDiamond: 0.03, airfoilTeDiamond: 0.05 };
    expect(line('cdx1', input(fin), 'Fin section detail')).toBe(false);
    fin.airfoilTeDiamond = 0.01;
    expect(line('cdx1', input(fin), 'Fin section detail')).toBe(true);
  });
  it('detects multiline names and exterior geometry outside the CDX1 written chain', () => {
    const d = input();
    expect(line('cdx1', d, 'Rocket name')).toBe(false);
    expect(line('cdx1', d, 'Exterior parts')).toBe(false);
    d.tree.name = 'First line\nSecond line';
    d.tree.components[0]!.children![0]!.children = [{ type: 'nosecone', name: 'Nested nose',
      children: [{ type: 'trapezoidfinset' }] }];
    expect(line('cdx1', d, 'Rocket name')).toBe(true);
    expect(line('cdx1', d, 'Exterior parts')).toBe(true);
  });
  it('keeps exact tangent-ogive and Haack parameters quiet in CDX1', () => {
    for (const [shape, shapeParameter] of [['ogive', 1], ['haack', 0], ['haack', 1 / 3], ['haack', 0.333], ['haack', 0.33]] as const) { // 0.33: as opened up to v0.271
      expect(line('cdx1', input({ type: 'nosecone', shape, shapeParameter }), 'Nose shape parameter')).toBe(false);
    }
    for (const shapeParameter of [0.2, 0.32, 0.337, 0.35, 0.5]) expect(line('cdx1', input({ type: 'nosecone', shape: 'haack', shapeParameter }), 'Nose shape parameter')).toBe(true);
  });
  it('Dec21:S1b-1 keeps the CG-only stage note consistent between preview and save for available figures', () => {
    const d = input(); const s = d.tree.components[0]!;
    s.overrideCGX = 0.2; s.overrideSubcomponentsCG = true;
    const dry: string[] = [], computed: string[] = [];
    exportRkt({ name: 'Test', tree: d.tree, notes: dry, compInfo: {} });
    const compInfo = {
      s: { mass: 0, cgX: 0.2, positionX: 0 }, b: { mass: 1, cgX: 0.25, positionX: 0 },
    };
    exportRkt({ name: 'Test', tree: d.tree, notes: computed, compInfo });
    expect(dry).toEqual([expect.stringContaining('CG could not be calculated')]);
    expect(computed).toEqual([expect.stringContaining('Stage mass/CG overrides')]);
    expect(checkFormatLoss('rkt', d).losses).toEqual(expect.arrayContaining(dry));
    expect(checkFormatLoss('rkt', { ...d, compInfo }).losses).toEqual(expect.arrayContaining(computed));
  });
  it.each(['rkt', 'cdx1'] as const)('%s leaves every input unchanged', format => {
    const d = input({ type: 'trapezoidfinset', filletRadius: 0.001 });
    const before = structuredClone(d); checkFormatLoss(format, d); expect(d).toEqual(before);
  });
  it.each(['rkt', 'cdx1'] as const)('%s preserves extension notes and the real validation refusal', format => {
    const d = input();
    Object.assign(d.tree, { orkSimulationExtensions: [{ name: null, configId: null, xml: ['<extension extensionid="test"/>'] }] });
    expect(line(format, d, 'Simulation extensions are not carried')).toBe(true);
    expect(line(format, input(), 'Simulation extensions are not carried')).toBe(false);
    Object.assign(d.tree, { orkSimulationExtensions: 'invalid' });
    expect(checkFormatLoss(format, d).refused).toBe('Stored simulation extensions are invalid; the file was not saved.');
  });
  it('uses the real RockSim recovery refusal, and refuses an unsupported CDX1 freeform outline', () => {
    expect(checkFormatLoss('rkt', input({ type: 'parachute', name: 'Main', deployEvent: 'apogee', deployDelay: 1 })).refused)
      .toContain('Recovery device “Main”: .rkt cannot faithfully save apogee deployment with 1 s delay');
    // In the user's distance unit, which the input carries (RKT-ALT-UNIT).
    const main = input({ type: 'parachute', name: 'Main', deployEvent: 'altitude', deployAltitude: 152.4, deployDelay: 1 });
    expect(checkFormatLoss('rkt', { ...main, distanceUnit: 'ft' }).refused)
      .toContain('cannot faithfully save altitude deployment at 500 ft (152.4 m) with 1 s delay');
    expect(checkFormatLoss('cdx1', input({ type: 'freeformfinset', points: [[0, 0], [0, 0.03], [0.04, 0.01], [0.05, 0]] })).refused)
      .toContain("isn't a simple 3/4-point trapezoid");
  });
});
