import { noteField } from './noteField.js';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
// One finite-number reader for design fields (audit 2026-10-11, S5-3).
import { numOpt } from '../tree/nodeNum.js';
import { kernelNum } from '../tree/kernelDefaults.js';
import { absoluteStations, type AbsoluteStation } from '../tree/position.js';
import { nameOr, suppressingAncestor } from '../tree/treeModel.js';

const hint = /base[\s-]*(?:drag|cone)|\bBD\b|drag[\s-]*cone|\bvirtual\b/i;
const aftRadius = (n: ComponentNode): number | undefined =>
  n.type === 'bodytube' ? kernelNum(n, 'outerRadius') : numOpt(n, 'aftRadius');

/** Component-local provenance only; never a mass or aerodynamic override. */
export const BASE_DRAG_DECLARATION = 'mmrBaseDragDeclaration';
export const BASE_DRAG_DECLARATION_TAG = 'mmrbasedragdeclaration';

/** Advisory only. The corpus's Gizmo transitions use 25.4 nm walls, NOT mass overrides.
 * "base cone" also covers the zero-wall Pringles form; a name alone is never evidence.
 * CDX1 has no component mass/wall/name data: require an explicit declaration in its
 * design comments, never infer a massless part from the importer's default material.
 */
export function baseDragCandidates(tree: RocketTree, description = '') {
  const declared = /(?:massless|virtual)[^\r\n]{0,80}base[\s-]*drag|base[\s-]*drag[^\r\n]{0,80}(?:massless|virtual)/i.test(description);
  const serialStageOf = new Map<ComponentNode, ComponentNode>();
  for (const stage of tree.components) {
    if (stage.type === 'stage') for (const child of stage.children ?? []) serialStageOf.set(child, stage);
  }
  const frames = new Map<string | null, AbsoluteStation[]>();
  for (const s of absoluteStations(tree).values()) {
    if (!['nosecone', 'transition', 'bodytube'].includes(s.node.type)) continue;
    // Only exterior chains, not an internal ring/coupler or a mass component.
    if (s.parent && !['podset', 'parallelstage'].includes(s.parent.type)) continue;
    const key = s.parent?.id ?? null;
    const chain = frames.get(key) ?? [];
    chain.push(s);
    frames.set(key, chain);
  }
  const candidates: { node: ComponentNode; evidence: string; declared: boolean }[] = [];
  const tails = [...frames.values()].flatMap(chain => chain.slice(1).flatMap((tail, i) => {
    const next = chain[i + 2];
    const stage = serialStageOf.get(tail.node);
    // A serial joint can become the end of the stack when the booster drops.
    // Pod and strap-on chains are already evaluated independently.
    return !next || (stage && serialStageOf.get(next.node) !== stage)
      ? [{ tail, previous: chain[i]! }] : [];
  }));
  for (const { tail, previous } of tails) {
    const n = tail.node;
    if (tail.start < previous.end - 1e-9 || !(tail.end > tail.start)) continue;
    const radius = aftRadius(n), bodyRadius = aftRadius(previous.node);
    if (!(radius !== undefined && radius > 0 && bodyRadius !== undefined && bodyRadius > 0)) continue;
    const fore = n.type === 'nosecone' && n['flipped'] !== true ? 0 : numOpt(n, 'foreRadius');
    const expanding = (n.type === 'nosecone' || n.type === 'transition')
      && fore !== undefined && radius > fore && n['flipped'] !== true;
    const detachedTip = expanding && fore <= bodyRadius * 0.1;
    // Tubes have zero normal-force slope at zero AoA, even when disk-like.
    // Their finite-AoA body lift alone is not evidence of a virtual CP-shifting cone.
    if (!expanding) continue; // Also excludes real shrinking boattails.
    const mass = numOpt(n, 'overrideMass');
    const massless = mass !== undefined && mass >= 0 && mass <= 1e-6; // kg: at most 1 mg
    const named = hint.test(n.name ?? '');
    const wall = numOpt(n, 'thickness');
    // ORK omits filled for hollow shells; the kernel defaults it to false.
    const ghostWall = mass === undefined && named && n['filled'] !== true
      && wall !== undefined && wall >= 0 && wall <= 1e-7; // m: <= 0.1 micrometre
    const declaredPart = (declared || n[BASE_DRAG_DECLARATION] === true)
      && detachedTip && mass === undefined;
    // A covering ancestor replaces this part's mass, including its own override.
    // Weighed real rockets also use this setting: require BOTH the pointed fore
    // geometry and independent name/zero-CD evidence before calling it suspicious.
    const subsumed = n.id !== undefined
      && suppressingAncestor(tree, n.id, 'overrideSubcomponentsMass', 'overrideMass') !== null;
    const subsumedPart = subsumed && detachedTip && (named || numOpt(n, 'overrideCD') === 0);
    const evidence = massless && (named || numOpt(n, 'overrideCD') === 0 || detachedTip)
      ? 'an approximately zero mass override'
      : ghostWall ? 'an extremely thin shell and a base-drag-related name'
        : declaredPart ? 'a virtual base-drag model described in the file comments'
          : subsumedPart ? 'its mass included in an ancestor\u2019s override of all subcomponents' : null;
    if (!evidence) continue;
    candidates.push({ node: n, evidence, declared: declaredPart });
  }
  return candidates;
}

/** Retain CDX1 comment evidence on matching parts, so deleting the part also
 * deletes its declaration. Geometry/override checks still apply on every build. */
export function retainBaseDragDeclaration(tree: RocketTree, description: string): void {
  for (const candidate of baseDragCandidates(tree, description)) {
    if (candidate.declared) candidate.node[BASE_DRAG_DECLARATION] = true;
  }
}

export const BASE_DRAG_MARGIN_NOTE = 'If this is a virtual part rather than part of the real rocket, its aerodynamic contribution can move the center of pressure (CP) aft and so can overstate the stability margin: the app shows more stability margin than the rocket really has.';

/** Live design advisory; importers retain provenance but do not also display it. */
export function baseDragImportNotes(tree: RocketTree, candidates = baseDragCandidates(tree)): string[] {
  return candidates.map(({ node: n, evidence }) =>
    `Possible base-drag model: “${noteField(nameOr(n, n.type))}” is an aft ${n.type}
with ${evidence}. ${BASE_DRAG_MARGIN_NOTE}
The app keeps the part as modeled. To model the real airframe without it, use Delete on this part in the
component tree, then run the simulation again.`.replace(/\n/g, ' '));
}
