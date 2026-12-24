// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { PropertyPanel } from './PropertyPanel.js';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { OVERRIDE_INCLUDES_MOTOR, reconcileIncludedMotor } from '../services/statedLaunchWeight.js';
import { exportOrk, importOrk } from '../services/orkFile.js';
import { discardSession, flushSession, loadSession, saveSessionDebounced } from '../services/session.js';
import { DEFAULT_CONDITIONS } from '../services/launchConditions.js';

/**
 * A stage whose mass and CG overrides are the RASAero file's stated LAUNCH
 * figures, with the weight of a motor the catalogue does not have still inside
 * them (services/statedLaunchWeight.ts).
 *
 * TWO DEFECTS, both 2026-09-08 from review. The Overrides panel said nothing
 * about the mark — the fields looked like any other pair of typed numbers. And
 * nothing cleared it when the user retyped one: `onCommit` patches through
 * `updateNode`, which spreads and cannot delete, so the mark survived the
 * user's own measurement. Type 3.6 kg over the file's figure, load the M787,
 * and the reconcile subtracted a motor from a number the file never stated —
 * then blamed the file for it ("the 3.6 kg the RASAero file stated for that
 * stage … the file's weight cannot be right").
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let patches: Record<string, unknown>[];

const stage = (over: Record<string, unknown> = {}): ComponentNode => ({
  id: 's1',
  type: 'stage',
  name: 'Sustainer',
  overrideMass: 10.573,
  overrideSubcomponentsMass: true,
  overrideCGX: 1.168,
  overrideSubcomponentsCG: true,
  ...over,
  children: [{ id: 'b1', type: 'bodytube', length: 2.4, outerRadius: 0.04, thickness: 0.002 }],
} as unknown as ComponentNode);

const treeOf = (node: ComponentNode): RocketTree =>
  ({ name: 'R', components: [node] } as unknown as RocketTree);

const mount = (node: ComponentNode) => act(() => root.render(
  <PrefsProvider>
    <PropertyPanel tree={treeOf(node)} node={node} onPatch={(p) => patches.push(p)} />
  </PrefsProvider>,
));

const field = (label: string): HTMLInputElement =>
  host.querySelector(`input[aria-label="${label}"]`)!;

/** Native setter + input event — how React sees a real keystroke. */
const type = (label: string, value: string) => {
  act(() => {
    const el = field(label);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

const banner = () => host.querySelector('.override-stated-launch');

beforeEach(() => {
  localStorage.clear();
  patches = [];
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
});

describe('PropertyPanel — a stage still holding the file’s stated launch weight', () => {
  it('says the figures came from the file with the motor still in them', () => {
    mount(stage({ [OVERRIDE_INCLUDES_MOTOR]: 'M787' }));
    const note = banner();
    expect(note).toBeTruthy();
    const text = note!.textContent!;
    expect(text).toContain('RASAero file');
    expect(text).toContain('M787');       // the motor whose weight is inside them
    expect(text).toContain('Browse motors / import EX (.eng, .rse, .txt)…');
    // House voice: it explains, it does not sell.
    expect(text).not.toMatch(/\bwe\b/i);
  });

  it('names only the figure that is actually there', () => {
    // 2026-09-08, from review. The mark follows whichever override the import
    // landed, and either can land alone — a stage stating a CG and no usable
    // weight gets the CG by itself, one whose CG works out to a place outside
    // its own extent gets the mass by itself. The banner said "the launch mass
    // and CG" on the mark alone, pointing at a blank field.
    mount(stage({ [OVERRIDE_INCLUDES_MOTOR]: 'M787', overrideMass: undefined }));
    const cgOnly = banner()!.textContent!;
    expect(cgOnly).toContain('It is the launch CG the file states');
    expect(cgOnly).not.toContain('mass and CG');
    expect(cgOnly).toContain('where the stage balances');
    expect(cgOnly).toContain('it still includes the “M787” it names');
    expect(cgOnly).toContain('Load a motor of that name or any other on this stage, and the app clears this figure');
    expect(cgOnly).not.toContain('takes its weight back out');

    mount(stage({ [OVERRIDE_INCLUDES_MOTOR]: 'M787', overrideCGX: undefined }));
    const massOnly = banner()!.textContent!;
    expect(massOnly).toContain('It is the launch mass the file states');
    expect(massOnly).not.toContain('mass and CG');
    expect(massOnly).toContain('what the stage weighs');
    expect(massOnly).toContain('it still includes the weight of the “M787” it names');
    expect(massOnly).toContain('takes its weight back out first, and any other motor loaded on this stage clears this figure instead');

    mount(stage({ [OVERRIDE_INCLUDES_MOTOR]: 'M787' }));
    const both = banner()!.textContent!;
    expect(both).toContain('They are the launch mass and CG the file states');
    expect(both).toContain('any other motor loaded on this stage clears these figures instead');
    expect(both).toContain('The other figure still includes the motor');
  });

  it('says nothing on an ordinary stage', () => {
    mount(stage());
    expect(banner()).toBeNull();
  });

  it.each([
    ['Mass override', '3600', 'overrideMass', 'overrideCGX', 'CG'],
    ['CG override, from component top', '900', 'overrideCGX', 'overrideMass', 'mass'],
  ] as const)('Dec21:S3a-b1 keeps only the untouched figure marked after editing %s', (label, value, edited, untouched, figure) => {
    const node = stage({ [OVERRIDE_INCLUDES_MOTOR]: 'M787' });
    mount(node);
    type(label, value);
    expect(patches).toHaveLength(1);
    const next = { ...node, ...patches[0] } as ComponentNode;
    mount(next);
    expect(banner()?.textContent).toContain(`It is the launch ${figure} the file states`);
    const reopened = importOrk(exportOrk({ name: 'Edited', tree: treeOf(next) })).tree;
    for (const designation of ['M787', 'Different']) {
      const saved = reopened.components[0]!;
      const result = reconcileIncludedMotor(reopened, saved.children![0]!.id!, {
        designation, launchMassKg: 2, lengthM: 0.3, cgXFromFrontM: 0.15,
      }, { mass: String, length: String })!;
      expect(result.tree.components[0]![edited]).toBe(saved[edited]);
      if (designation === 'M787' && untouched === 'overrideMass') {
        expect(result.tree.components[0]![untouched]).toBeCloseTo(8.573, 9);
      } else {
        expect(result.tree.components[0]![untouched]).toBeUndefined();
      }
      expect(result.note).toBeTruthy();
      if (designation === 'Different') expect(result.note).toContain('the figure you entered is still in use');
      else if (figure === 'mass') expect(result.note).toContain('The CG you entered is still in use.');
      else {
        expect(result.note).toContain('The mass you entered is still in use.');
        expect(result.note).toContain('Without the file’s stage weight, the app cannot work out the CG with the motor removed.');
        expect(result.note).not.toContain('the stage has no file weight to back that motor out of');
      }
    }
  });

  it.each([
    ['CG override, from component top', '900', 'overrideCGX', 'overrideSubcomponentsCG'],
    ['Mass override', '3600', 'overrideMass', 'overrideSubcomponentsMass'],
  ] as const)('Dec21:S3a-b1 re-picks the file motor after typing %s, before and after reopening', (label, value, typed, flag) => {
    const node = stage({ [OVERRIDE_INCLUDES_MOTOR]: 'M787', [flag]: false });
    mount(node);
    type(label, value);
    const edited = treeOf({ ...node, ...patches[0] });
    for (const design of [edited, importOrk(exportOrk({ name: 'Edited', tree: edited })).tree]) {
      const pick = (input: RocketTree, launchMassKg: number) => reconcileIncludedMotor(input,
        input.components[0]!.children![0]!.id!, { designation: 'M787', launchMassKg, lengthM: 0.3, cgXFromFrontM: 0.15 },
        { mass: String, length: String });
      const first = pick(design, 6.972)!;
      const firstStage = first.tree.components[0]!;
      expect(firstStage[typed]).toBe(design.components[0]![typed]);
      expect(firstStage[flag] === true).toBe(false);
      discardSession();
      saveSessionDebounced({ launch: DEFAULT_CONDITIONS, tree: first.tree });
      flushSession();
      for (const saved of [first.tree, loadSession()!.tree]) {
        const second = pick(saved, 7.4);
        if (typed === 'overrideCGX') {
          expect(firstStage['overrideMass']).toBeCloseTo(3.601, 9);
          expect(second?.tree.components[0]!['overrideMass']).toBeCloseTo(3.173, 9);
          expect(second?.tree.components[0]![typed]).toBe(firstStage[typed]);
          expect(second?.tree.components[0]![flag] === true).toBe(false);
          expect(second?.note).toContain('backed out again');
          expect(second?.note).toContain('its mass override comes from the RASAero file’s stated launch weight');
        } else {
          expect(firstStage['overrideCGX']).toBeUndefined();
          expect(saved.components[0]![typed]).toBe(firstStage[typed]);
          expect(saved.components[0]![flag] === true).toBe(false);
          expect(second).toBeNull();
        }
      }
    }
  });

  it('Dec21:S3a-b1 explains the unavailable file weight after it was cleared', () => {
    const node = stage({ [OVERRIDE_INCLUDES_MOTOR]: 'M787' });
    mount(node);
    type('Mass override', '');
    const result = reconcileIncludedMotor(treeOf({ ...node, ...patches[0] }), 'b1', {
      designation: 'M787', launchMassKg: 2, lengthM: 0.3, cgXFromFrontM: 0.15,
    }, { mass: String, length: String })!;
    expect(result.note).toContain('still inside it, and the stage has no file weight to back that motor out of.');
    expect(result.tree.components[0]!['overrideCGX']).toBeUndefined();
  });

  it('Dec21:S3a-b1 says a typed CG is still in use when the second motor weight clears the mass', () => {
    const node = stage({ [OVERRIDE_INCLUDES_MOTOR]: 'M787' });
    mount(node);
    type('CG override, from component top', '900');
    const pick = (design: RocketTree, mass: number) => reconcileIncludedMotor(design, 'b1', {
      designation: 'M787', launchMassKg: mass, lengthM: 0.3, cgXFromFrontM: 0.15,
    }, { mass: String, length: String })!;
    const first = pick(treeOf({ ...node, ...patches[0] }), 6.972);
    const second = pick(first.tree, 11);
    expect(second.tree.components[0]!['overrideMass']).toBeUndefined();
    expect(second.note).toContain('The CG you entered is still in use.');
  });

  it('Dec21:S3a-b1 clears an impossible launch mass and keeps the typed CG', () => {
    mount(stage({ [OVERRIDE_INCLUDES_MOTOR]: 'M787', overrideSubcomponentsCG: false }));
    type('CG override, from component top', '900');
    const edited = stage({ [OVERRIDE_INCLUDES_MOTOR]: 'M787', overrideSubcomponentsCG: false, ...patches[0] });
    const result = reconcileIncludedMotor(treeOf(edited), 'b1', {
      designation: 'M787', launchMassKg: 11, lengthM: 0.3, cgXFromFrontM: 0.15,
    }, { mass: String, length: String })!;
    const dry = result.tree.components[0]!;
    expect('overrideMass' in dry).toBe(false);
    expect(dry['overrideCGX']).toBeCloseTo(0.9, 9);
    expect(dry['overrideSubcomponentsCG']).toBe(false);
    expect(result.note).toContain('the figure you entered is still in use');
  });

  it.each([
    ['Mass override', 'overrideMass', 'overrideSubcomponentsMass', 'overrideCGX'],
    ['CG override, from component top', 'overrideCGX', 'overrideSubcomponentsCG', 'overrideMass'],
  ] as const)('clearing the only marked %s drops the mark', (label, key, flag, other) => {
    // A cleared override leaves nothing for the reconcile to correct, so a mark
    // left behind could only produce a notice about a number that is gone.
    mount(stage({ [OVERRIDE_INCLUDES_MOTOR]: 'M787', [other]: undefined }));
    type(label, '');
    expect(OVERRIDE_INCLUDES_MOTOR in patches[0]!).toBe(true);
    expect('statedStageFigures' in patches[0]!).toBe(true);
    expect(patches[0]).toStrictEqual({
      [key]: undefined,
      [flag]: undefined,
      [OVERRIDE_INCLUDES_MOTOR]: undefined,
      statedStageFigures: undefined,
    });
  });

  it('an unmarked stage’s commits are untouched', () => {
    mount(stage());
    type('Mass override', '3600');
    expect(OVERRIDE_INCLUDES_MOTOR in patches[0]!).toBe(false);
  });
});
