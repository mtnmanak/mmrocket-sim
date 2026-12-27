// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { OrkRocket, type ComponentNode, type RocketTree } from '@online-openrocket/engine';
import { liftMassComponentParts } from './massComponentParts.js';
import { engineTree, normalizeTree } from './treeModel.js';
import { absoluteStations } from './position.js';
import { exportOrk, importOrk } from '../services/orkFile.js';
import { noteFlags } from '../services/importNotes.js';

// OpenRocket 26.11 lets a mass component hold other internal parts (MassComponent.isCompatible). The app's kernel, 24.12,
// refuses such a tree outright, so a design with one opened and then had no mass, no stability and no flight (OR2611-2).
const mass = (id: string, grams: number, position: ComponentNode['position'], children?: ComponentNode[], extra: object = {}): ComponentNode =>
  ({ type: 'masscomponent', id, name: id, mass: grams / 1000, length: 0.02, radius: 0.004, position, ...(children ? { children } : {}), ...extra }) as ComponentNode;
const at = (method: 'top' | 'middle' | 'bottom' | 'absolute', offset: number) => ({ method, offset }) as ComponentNode['position'];
const tree = (inside: ComponentNode[]): RocketTree => ({
  components: [{ type: 'stage', id: 'S', name: 'Sustainer', children: [
    { type: 'nosecone', id: 'N', name: 'Nose', length: 0.1, aftRadius: 0.0125, thickness: 0.002, shape: 'ogive', overrideMass: 0 } as ComponentNode,
    { type: 'bodytube', id: 'B', name: 'Body', length: 0.3, outerRadius: 0.0125, thickness: 0.001, overrideMass: 0, children: inside } as ComponentNode,
  ] } as ComponentNode],
}) as RocketTree;
const info = (t: RocketTree) => { const r = OrkRocket.buildTree(engineTree(t)); try { return r.staticInfo(); } finally { r.release(); } };
const parts = (t: RocketTree) => { const out: string[] = []; const walk = (n: ComponentNode) => { out.push(n.id!); (n.children ?? []).forEach(walk); }; t.components.forEach(walk); return out; };
const find = (t: RocketTree, id: string) => { let hit: ComponentNode | undefined; const walk = (n: ComponentNode) => { if (n.id === id) hit = n; (n.children ?? []).forEach(walk); }; t.components.forEach(walk); return hit!; };

describe('parts inside a mass component (OpenRocket 26.11)', () => {
  it('the kernel refuses the nested tree, which is why they are moved', () => {
    expect(() => OrkRocket.buildTree(engineTree(tree([mass('Payload', 100, at('top', 0.1), [mass('Inner', 50, at('top', 0))])])))).toThrow(/compatible/);
  });

  it.each([
    ['top', 0.1, 0.2], ['middle', 0.03, 0.1 + 0.14 + 0.03], ['bottom', -0.04, 0.1 + 0.28 - 0.04],
  ] as const)('a mass component placed by its %s keeps every inner part at its own station', (method, offset, payloadFront) => {
    const t = normalizeTree(tree([mass('Payload', 100, at(method, offset), [
      mass('Front', 50, at('top', 0.005), undefined, { length: 0.004 }),
      mass('Mid', 20, at('middle', -0.001), undefined, { length: 0.01 }),
      mass('Aft', 30, at('bottom', 0.003), [mass('Deep', 10, at('top', 0.002), undefined, { length: 0.001 })], { length: 0.006 }),
    ])]));
    const station = (id: string) => absoluteStations(t).get(id)!.start;
    // Payload is 20 mm long: middle = (20 - 10) / 2 - 1 = 4 mm, bottom = 20 - 6 + 3 = 17 mm behind its front.
    expect(station('Payload')).toBeCloseTo(payloadFront, 12);
    expect(station('Front')).toBeCloseTo(payloadFront + 0.005, 12);
    expect(station('Mid')).toBeCloseTo(payloadFront + 0.004, 12);
    expect(station('Aft')).toBeCloseTo(payloadFront + 0.017, 12);
    expect(station('Deep')).toBeCloseTo(payloadFront + 0.019, 12);
    const s = info(t); const m = [[100, 0, 0.02], [50, 0.005, 0.004], [20, 0.004, 0.01], [30, 0.017, 0.006], [10, 0.019, 0.001]] as const;
    expect(s.massEmpty).toBeCloseTo(0.21, 9);
    expect(s.cgEmpty).toBeCloseTo(m.reduce((a, [g, front, len]) => a + g * (payloadFront + front + len / 2), 0) / 210, 9);
    expect(parts(t)).toEqual(['S', 'N', 'B', 'Payload', 'Front', 'Mid', 'Aft', 'Deep']);
    expect(find(t, 'Payload').children).toBeUndefined();
  });

  it('a mass override that covers the inner parts keeps the stated total and its balance point', () => {
    const t = normalizeTree(tree([mass('Payload', 100, at('top', 0.1), [mass('Inner', 50, at('top', 0), [mass('Deep', 10, at('top', 0))])],
      { overrideMass: 0.12, overrideSubcomponentsMass: true })]));
    expect(info(t).massEmpty).toBeCloseTo(0.12, 9);
    expect(info(t).cgEmpty).toBeCloseTo(0.2 + 0.01, 9);
  });

  it('a mass override that does not cover them leaves their weight in', () => {
    const t = normalizeTree(tree([mass('Payload', 100, at('top', 0.1), [mass('Inner', 50, at('top', 0))], { overrideMass: 0.12 })]));
    expect(info(t).massEmpty).toBeCloseTo(0.17, 9);
  });

  it('a balance-point override that covers them holds for the moved parts too', () => {
    const t = normalizeTree(tree([mass('Payload', 100, at('top', 0.1), [mass('Inner', 50, at('bottom', 0), [mass('Deep', 10, at('top', 0.001))])],
      { overrideCGX: 0.015, overrideSubcomponentsCG: true })]));
    expect(info(t).massEmpty).toBeCloseTo(0.16, 9);
    expect(info(t).cgEmpty).toBeCloseTo(0.2 + 0.015, 9);
  });

  it('an absolute station stays absolute', () => {
    const lifted = liftMassComponentParts(tree([mass('Payload', 100, at('absolute', 0.25), [mass('Inner', 50, at('top', 0.004)), mass('Fixed', 5, at('absolute', 0.31))])]));
    expect(find(lifted, 'Inner').position).toEqual({ method: 'absolute', offset: 0.254 });
    expect(find(lifted, 'Fixed').position).toEqual({ method: 'absolute', offset: 0.31 });
  });

  it('a motor mount inside keeps its id, so its motor stays with it', () => {
    const mount = { type: 'innertube', id: 'M', name: 'Mount', length: 0.02, outerRadius: 0.005, thickness: 0.0005, overrideMass: 0, motorMount: true, position: at('top', 0) } as unknown as ComponentNode;
    const t = normalizeTree(tree([mass('Payload', 100, at('top', 0.1), [mount])]));
    expect(find(t, 'B').children!.map(c => c.id)).toEqual(['Payload', 'M']);
    expect(info(t).massEmpty).toBeCloseTo(0.1, 9);
  });

  it('says so once, as information, and leaves every other design untouched', () => {
    const notes: string[] = [];
    normalizeTree(tree([mass('Payload', 100, at('top', 0.1), [mass('Inner', 50, at('top', 0)), mass('Second', 5, at('top', 0))])]), notes);
    const said = notes.filter(n => n.includes('Payload'));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('“Inner”');
    expect(said[0]).toContain('“Second”');
    expect(noteFlags(notes)).toEqual([{ kind: 'I05.mass-component-parts', tier: 'information', text: said[0] }]);
    const plain = tree([mass('Payload', 100, at('top', 0.1))]);
    expect(liftMassComponentParts(plain)).toBe(plain);
    const quiet: string[] = [];
    normalizeTree(plain, quiet);
    expect(quiet).toEqual([]);
  });

  it('a ring with an automatic diameter fits the tube around it, and the note asks for a check', () => {
    const ring = (extra: object) => ({ type: 'bulkhead', id: 'BH', name: 'Lid', length: 0.003, density: 1000, position: at('top', 0.004), ...extra }) as unknown as ComponentNode;
    const open = (extra: object, holder: object = {}) => {
      const notes: string[] = [];
      const t = normalizeTree(tree([mass('Payload', 100, at('top', 0.1), [ring(extra)], holder)]), notes);
      return { grams: info(t).massEmpty * 1000 - 100, notes, flags: noteFlags(notes) };
    };
    const automatic = open({});
    expect(automatic.grams).toBeCloseTo(Math.PI * 0.0115 ** 2 * 0.003 * 1e6, 6);
    expect(automatic.flags.map(f => f.tier)).toEqual(['caution']);
    expect(automatic.notes[0]).toContain('Check the diameter and weight of “Lid”');
    const typed = open({ outerRadius: 0.005 });
    expect(typed.grams).toBeCloseTo(Math.PI * 0.005 ** 2 * 0.003 * 1e6, 6);
    expect(typed.flags.map(f => f.tier)).toEqual(['information']);
    expect(typed.notes[0]).not.toContain('Check the diameter');
    // Covered by the mass component's own total: no weight to check.
    const covered = open({}, { overrideMass: 0.1, overrideSubcomponentsMass: true });
    expect(covered.grams).toBeCloseTo(0, 9);
    expect(covered.flags.map(f => f.tier)).toEqual(['information']);
  });

  it('names the rings whose bore follows other inner tubes here than in OpenRocket, moved or not', () => {
    const ring = (id: string, extra: object = {}) => ({ type: 'centeringring', id, name: id, length: 0.003, density: 1000, outerRadius: 0.011, position: at('top', 0.004), ...extra }) as unknown as ComponentNode;
    const tube = (id: string) => ({ type: 'innertube', id, name: id, length: 0.02, outerRadius: 0.006, thickness: 0.001, overrideMass: 0, position: at('top', 0) }) as unknown as ComponentNode;
    const holder = (inner: ComponentNode[], extra: object = {}) => mass('Payload', 100, at('top', 0.1), inner, extra);
    const checked = (inside: ComponentNode[]) => { const notes: string[] = []; const t = normalizeTree(tree(inside), notes);
      return { rings: /Check the diameter and weight of ([^:]*):/.exec(notes.join('\n'))?.[1], tiers: noteFlags(notes).map(f => f.tier), grams: info(t).massEmpty * 1000 - 100 }; };
    const bore = (radius: number) => Math.PI * (0.011 ** 2 - radius ** 2) * 0.003 * 1e6;
    // A tube moves out beside a ring that stood outside: OpenRocket flies that ring without a hole.
    const outside = checked([ring('Outside', { position: at('top', 0.104) }), holder([tube('Motor')])]);
    expect(outside).toMatchObject({ rings: '“Outside”', tiers: ['caution'] });
    expect(outside.grams).toBeCloseTo(bore(0.006), 6);
    // A ring moves out beside a tube that stood outside.
    expect(checked([{ ...tube('Motor'), position: at('top', 0.1) } as ComponentNode, holder([ring('Moved')])])).toMatchObject({ rings: '“Moved”', tiers: ['caution'] });
    // Ring and tube move together, or the bore is typed: as in OpenRocket.
    const together = checked([holder([ring('Moved'), tube('Motor')])]);
    expect(together).toMatchObject({ rings: undefined, tiers: ['information'] });
    expect(together.grams).toBeCloseTo(bore(0.006), 6);
    expect(checked([ring('Outside', { innerRadius: 0.002 }), holder([tube('Motor')])])).toMatchObject({ rings: undefined, tiers: ['information'] });
    // No common length: the kernel leaves the ring's hole as it was.
    expect(checked([ring('Outside', { position: at('top', 0.2) }), holder([tube('Motor')])])).toMatchObject({ rings: undefined, tiers: ['information'] });
    // A wider tube beside it already.
    expect(checked([ring('Outside', { position: at('top', 0.104) }), { ...tube('Wide'), outerRadius: 0.008, position: at('top', 0.1) } as ComponentNode, holder([tube('Motor')])])).toMatchObject({ rings: undefined });
    // Both tubes wider than the ring: its hole ends at its rim, before and after.
    expect(checked([ring('Outside', { position: at('top', 0.104), outerRadius: 0.005 }), { ...tube('Wide'), outerRadius: 0.008, position: at('top', 0.1) } as ComponentNode,
      holder([{ ...tube('Motor'), outerRadius: 0.009 } as ComponentNode])])).toMatchObject({ rings: undefined });
    // Two holders with a tube each, one of them beside the ring: only that one names it.
    const notes: string[] = [];
    normalizeTree(tree([ring('Outside', { position: at('top', 0.104) }), holder([tube('Motor')]), mass('Far', 0, at('top', 0.2), [tube('Other')])]), notes);
    expect(notes.map(note => [/“(\w+)” holds/.exec(note)?.[1], note.includes('Check the diameter and weight of “Outside”')])).toEqual([['Payload', true], ['Far', false]]);
    // Two mass components: the ring of one and the tube of the other stand side by side now.
    expect(checked([holder([ring('Moved')]), mass('Other', 0, at('top', 0.1), [tube('Motor')])])).toMatchObject({ rings: '“Moved”' });
  });

  it('asks for no check where an outer total weight covers the ring', () => {
    const ring = { type: 'bulkhead', id: 'BH', name: 'Lid', length: 0.003, density: 1000, position: at('top', 0.004) } as unknown as ComponentNode;
    const notes: string[] = [];
    const t = normalizeTree(tree([mass('Outer', 100, at('top', 0.1), [mass('Inner', 5, at('top', 0), [ring])], { overrideMass: 0.1, overrideSubcomponentsMass: true })]), notes);
    expect(info(t).massEmpty).toBeCloseTo(0.1, 9);
    expect(noteFlags(notes).map(f => f.tier)).toEqual(['information', 'information']);
    expect(notes.filter(note => note.includes('Its total weight covers them, so they carry none of their own.'))).toHaveLength(1);
  });

  it('Save .ork and opening it again keep the weight, the balance point and the parts', () => {
    const t = normalizeTree(tree([mass('Payload', 100, at('middle', 0.03), [mass('Inner', 50, at('bottom', 0), undefined, { length: 0.006 })])]));
    const again = normalizeTree(importOrk(exportOrk({ name: 'x', tree: t })).tree);
    expect(info(again).massEmpty).toBeCloseTo(0.15, 9);
    expect(info(again).cgEmpty).toBeCloseTo(info(t).cgEmpty, 9);
    expect(parts(again)).toHaveLength(parts(t).length);
  });
});
