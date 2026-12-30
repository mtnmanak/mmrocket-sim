import { noteField } from './noteField.js';
import { OrkRocket, type ComponentNode, type RocketTree } from '@online-openrocket/engine';
import { INITIAL_UNITS, noticeEqual, noticeComparison, noticeQuantity, type UnitSelection } from '../prefs/units.js';
import type { NoteTier } from '../components/Note.js';
import { BULK_MATERIALS, LINE_MATERIALS, SURFACE_MATERIALS, type MaterialDef } from '../data/materials.js';
import { LINE_DENSITY_RANGE, SURFACE_DENSITY_RANGE } from '../data/materialDensityRanges.js';
import { flownDeployEvent } from '../tree/deployEvent.js';
import { numOpt } from '../tree/nodeNum.js';
import { DISPLAY_NAME } from '../tree/schema.js';
import { ancestorsOf, engineTree, findParent, nameOr, suppressingAncestor } from '../tree/treeModel.js';
import { elasticCordNote } from './elasticCordNote.js';
import { materialCaption } from './designMaterials.js';
import { BURNOUT_CUTOFF, ignitionCutOffBySeparation, missingSeparationTriggers, stageSeparationCause } from './flightAdvisories.js';
import type { MountMotor } from '../model/design.js';

// N028: tenfold differences catch likely unit/decimal slips without treating a
// normal measured/catalogue mass as an error. The 1 g floor avoids tiny parts.
const MASS_RATIO_LIMIT = 10;
const MASS_DIFFERENCE_FLOOR_KG = 0.001;
// A family's shipped min/max, widened tenfold on each side, is a screening
// range, not a physical limit. Separate tables prevent kg/m² or kg/m becoming kg/m³.
export const DENSITY_RANGE_FACTOR = 10;

export interface AuditPart { id: string; name: string }
export type AuditMasses = Readonly<Record<string, number | null | undefined>>;
export interface AuditFinding {
  id: string;
  kind: 'mass-ratio' | 'whole-mass-without-cg' | 'covered-mass' | 'nested-mass' | 'material-density'
    | 'no-recovery' | 'no-deployment' | 'existing-recovery-note' | 'motor-fit' | 'plugged-separation' | 'missing-separation-trigger'
    | 'burnout-ignition-cut-off';
  tier: NoteTier;
  part: AuditPart;
  reason: string;
  target?: 'mass-note' | 'deployment' | 'design-notes';
  mass?: { overrideKg: number; computedKg: number };
  density?: { field: string; unit: string; value: number; min: number; max: number };
}
export interface PreflightAuditResult {
  findings: AuditFinding[];
  uncheckedMassParts: AuditPart[];
  unknownMaterialCount: number;
}

const CONTAINERS = new Set(['stage', 'podset', 'parallelstage']);
// N028: engineTree replaces stored overrides on these carriers with their own mass fields.
const IGNORED_MASS_OVERRIDES = new Set(['fairing', 'protuberance']);
const recoveryDevice = (node: ComponentNode) => node.type === 'parachute' || node.type === 'streamer';
function namedPart(node: ComponentNode): AuditPart {
  // Dec21:A1118:p12 / Dec21:S3d-g3. All preflight captions share this file-text boundary.
  const fallback = DISPLAY_NAME[node.type] || node.type;
  const name = noteField(nameOr(node, fallback));
  return { id: node.id!, name: name.trim() ? name : noteField(fallback) };
}
function allParts(tree: RocketTree): ComponentNode[] {
  const out: ComponentNode[] = [];
  const visit = (nodes: ComponentNode[]) => {
    for (const node of nodes) { out.push(node); visit(node.children ?? []); }
  };
  visit(tree.components);
  return out;
}
/**
 * Dec21:BX-6. RockSim states one weight for a nose cone and its base extension, so the import gives the tube behind a
 * weighed cone a zero of its own. An .ork keeps that zero and the tube's name, not the import's mark. Once the cone has
 * no weight of its own, the zero is a real gap and is checked again.
 */
function weighedWithCone(tree: RocketTree, node: ComponentNode): boolean {
  if (node.type !== 'bodytube' || numOpt(node, 'overrideMass') !== 0) return false;
  const parent = findParent(tree, node.id!);
  const chain = parent && parent !== 'stage' ? parent.children ?? [] : tree.components;
  const cone = chain[chain.findIndex(n => n.id === node.id) - 1];
  if (cone?.type !== 'nosecone' || numOpt(cone, 'overrideMass') === undefined) return false;
  if (node['rktBaseExtension'] === true) return true;
  const aftRadius = numOpt(cone, 'aftRadius');
  const radius = numOpt(node, 'outerRadius');
  const expectedWall = cone['filled'] === true ? aftRadius : numOpt(cone, 'thickness') ?? 0;
  const wall = numOpt(node, 'thickness');
  const position = node.position?.method.toLowerCase() ?? 'after';
  return node.name?.endsWith(' base extension') === true
    && aftRadius !== undefined && radius !== undefined && noticeEqual(radius, aftRadius)
    && expectedWall !== undefined && wall !== undefined && noticeEqual(wall, expectedWall)
    && (position === 'top' || position === 'after') && (node.position?.offset ?? 0) === 0;
}
function comparableMass(tree: RocketTree, node: ComponentNode): boolean {
  return !!node.id && numOpt(node, 'overrideMass') !== undefined && !weighedWithCone(tree, node)
    && !CONTAINERS.has(node.type) && !IGNORED_MASS_OVERRIDES.has(node.type)
    && !(node['overrideSubcomponentsMass'] === true && (node.children?.length ?? 0) > 0)
    && !suppressingAncestor(tree, node.id, 'overrideSubcomponentsMass', 'overrideMass');
}

/** Diagnostic handle only: no reset, motors, flag changes or writes to the flown
 * handle. One extra build when comparable overrides exist, released after the
 * diagnostic reads. Do not use componentInfo on the flown handle as a baseline:
 * its mass already includes the override (OrkEngine.getComponentInfo). */
export function readAuditMasses(tree: RocketTree, build: (tree: RocketTree) => {
  componentInfo(id: string): { mass: number };
  release(): void;
} = OrkRocket.buildTree): AuditMasses {
  const candidates = allParts(tree).filter(node => comparableMass(tree, node));
  if (!candidates.length) return {};
  const masses: Record<string, number | null> = Object.fromEntries(candidates.map(n => [n.id!, null]));
  const copy = (nodes: ComponentNode[]): ComponentNode[] => nodes.map(node => ({
    ...node, overrideMass: undefined, overrideSubcomponentsMass: undefined,
    ...(node.children ? { children: copy(node.children) } : {}),
  }));
  try {
    // Clear app overrides BEFORE lowering: shrouds and drag bumps synthesize
    // their actual own weight during engineTree and must keep that weight.
    const diagnostic = build(engineTree({ ...tree, components: copy(tree.components) }));
    try {
      for (const node of candidates) {
        try {
          const mass = diagnostic.componentInfo(node.id!).mass;
          masses[node.id!] = Number.isFinite(mass) && mass > 0 ? mass : null;
        } catch { /* This part's baseline remains unknown. */ }
      }
    } finally {
      diagnostic.release();
    }
  } catch { /* The comparison cannot be built; tree-only checks still run. */ }
  return masses;
}

interface DensityField {
  name: string; field: string; unit: string; list: MaterialDef[];
  typeRange?: { min: number; max: number };
}
const BULK: DensityField = { name: 'materialName', field: 'density', unit: 'kg/m³', list: BULK_MATERIALS };
const SURFACE: DensityField = { name: 'surfaceMaterialName', field: 'surfaceDensity', unit: 'kg/m²', list: SURFACE_MATERIALS,
  typeRange: SURFACE_DENSITY_RANGE };
const LINE: DensityField = { name: 'lineMaterialName', field: 'lineDensity', unit: 'kg/m', list: LINE_MATERIALS,
  typeRange: LINE_DENSITY_RANGE };
const FILLET: DensityField = { name: 'filletMaterialName', field: 'filletDensity', unit: 'kg/m³', list: BULK_MATERIALS };
// N028: ComponentFactory applies bulk materials to External/StructuralComponent,
// including guides without a density editor. App-only synthesized carriers are excluded.
const BULK_PARTS = new Set([
  'nosecone', 'transition', 'bodytube', 'trapezoidfinset', 'ellipticalfinset', 'freeformfinset',
  'tubefinset', 'innertube', 'tubecoupler', 'centeringring', 'bulkhead', 'engineblock', 'launchlug', 'railbutton',
]);
function densityFields(node: ComponentNode): DensityField[] {
  const fields: DensityField[] = [];
  if (BULK_PARTS.has(node.type)) fields.push(BULK);
  if (recoveryDevice(node)) fields.push(SURFACE);
  if (node.type === 'parachute' || node.type === 'shockcord') fields.push(LINE);
  if (['trapezoidfinset', 'ellipticalfinset', 'freeformfinset'].includes(node.type)
    && (numOpt(node, 'filletRadius') ?? 0) > 0) fields.push(FILLET);
  return fields;
}

/** Read the EFFECTIVE flight tree (resolveFlightState), never the own-setting
 * editor tree. Findings are advice; nothing here repairs, persists or flies. */
export function preflightAudit(
  tree: RocketTree, masses: AuditMasses, existingNotes: readonly string[] = [], units: UnitSelection = INITIAL_UNITS,
  motors: readonly (readonly [string, MountMotor])[] = [],
): PreflightAuditResult {
  const result: PreflightAuditResult = { findings: [], uncheckedMassParts: [], unknownMaterialCount: 0 };
  const parts = allParts(tree);
  for (const [index, text] of existingNotes.entries()) {
    if (!/^\[Warning\.MOTOR_TOO_(LONG|WIDE)\]/.test(text)) continue;
    result.findings.push({ id: `motor-fit:${index}`, kind: 'motor-fit', tier: 'caution',
      part: { id: tree.components[0]?.id ?? '', name: 'Motor fit' }, target: 'design-notes',
      reason: text.replace(/^\[Warning\.[^\]]+\]\s*/, '') });
  }
  const add = (node: ComponentNode, finding: Omit<AuditFinding, 'id' | 'part'>) => {
    if (!node.id) return;
    result.findings.push({ ...finding, id: `${finding.kind}:${node.id}:${finding.density?.field ?? ''}`, part: namedPart(node) });
  };
  const missingTriggers = new Map(missingSeparationTriggers(tree, motors).map(stage => [stage.id, stage]));
  const cutOffIgnitions = new Set(ignitionCutOffBySeparation(tree, motors));
  for (const node of parts) {
    const missingTrigger = node.id ? missingTriggers.get(node.id) : undefined;
    if (missingTrigger) add(node, {
      kind: missingTrigger.cause === 'plugged' ? 'plugged-separation' : 'missing-separation-trigger', tier: 'caution',
      reason: `This stage ${stageSeparationCause(missingTrigger.trigger, missingTrigger.cause)} `
        + 'It will not separate by itself, and it adds weight and drag while it stays attached. Check the separation setting before flying.',
    });
    if (node.id && cutOffIgnitions.has(node.id)) add(node, {
      kind: 'burnout-ignition-cut-off', tier: 'caution',
      reason: `${BURNOUT_CUTOFF} This motor will stay unburned. Check the ignition and separation settings before flying.`,
    });
    const mass = numOpt(node, 'overrideMass');
    if (mass !== undefined && node.id && !IGNORED_MASS_OVERRIDES.has(node.type)) {
      const ancestor = suppressingAncestor(tree, node.id, 'overrideSubcomponentsMass', 'overrideMass');
      if (ancestor) {
        add(node, { kind: 'covered-mass', tier: 'information', target: 'mass-note',
          reason: `A mass override is also set on ${namedPart(ancestor).name}. View the existing mass note in Overrides for this part.` });
      } else if (comparableMass(tree, node)) {
        const computed = masses[node.id];
        if (computed == null || !Number.isFinite(computed) || computed <= 0) {
          result.uncheckedMassParts.push(namedPart(node));
        } else if (Math.abs(mass - computed) >= MASS_DIFFERENCE_FLOOR_KG
          && (mass < computed / MASS_RATIO_LIMIT || mass > computed * MASS_RATIO_LIMIT)) {
          add(node, { kind: 'mass-ratio', tier: 'caution', mass: { overrideKg: mass, computedKg: computed },
            reason: 'The mass override is less than one tenth or more than ten times the computed part mass. '
              + 'Check the weight and units. A measured or catalogue weight can differ on purpose; '
              + 'a wrong weight changes the balance point and stability margin.' });
        }
      }
      if (!ancestor && !CONTAINERS.has(node.type)
        && node['overrideSubcomponentsMass'] !== true) {
        const overriddenChildren = allParts({ components: node.children ?? [] })
          .filter(child => !IGNORED_MASS_OVERRIDES.has(child.type) && numOpt(child, 'overrideMass') !== undefined);
        if (overriddenChildren.length) add(node, { kind: 'nested-mass', tier: 'information',
          reason: `This part has a mass override, and so ${overriddenChildren.length === 1 ? 'does 1 part' : `do ${overriddenChildren.length} parts`} inside it. `
            + '“Use instead of everything inside” is off, so this override is the weight of this part alone, and everything inside is added to it. '
            + 'That is right if you weighed the part empty. If you weighed it with its contents, tick that box in Overrides; otherwise the contents are counted twice.' });
      }
    }
    const fields = densityFields(node);
    const above = node.id ? ancestorsOf(tree, node.id) : [];
    const covers = above.filter(a => a['overrideSubcomponentsMass'] === true && numOpt(a, 'overrideMass') !== undefined);
    const ownMass = mass !== undefined && !IGNORED_MASS_OVERRIDES.has(node.type);
    const covered = ownMass || covers.length > 0;
    // Dec21:BX-21 (MassCalculation). Under a set weight the balance point still comes from computed weights: a filleted
    // fin set's from its fin and fillets, a stage's from the parts inside it. A body part that covers its contents keeps
    // its own balance point, and one the user set replaces either. A balance point set for a group whose weight is not
    // set fixes where the group balances, not how much it counts further out. (`above` runs outward.)
    const balanceSet = covers.some(a => !CONTAINERS.has(a.type) || numOpt(a, 'overrideCGX') !== undefined)
      || above.some((a, i) => a['overrideSubcomponentsCG'] === true && numOpt(a, 'overrideCGX') !== undefined
        && (ownMass || above.slice(0, i + 1).some(inner => covers.includes(inner))));
    const movesBalance = !balanceSet && (!ownMass || (fields.includes(FILLET) && numOpt(node, 'overrideCGX') === undefined));
    const coveredNote = 'A mass override covers this part, so this density changes the weight only if the override is cleared.'
      + (movesBalance ? ' It can still move the balance point.' : '');
    for (const field of fields) {
      const elasticNote = field === LINE ? elasticCordNote(node[field.name], numOpt(node, field.field)) : undefined;
      if (elasticNote) add(node, { kind: 'material-density', tier: 'information', reason: covered ? `${elasticNote} ${coveredNote}` : elasticNote });
      const value = numOpt(node, field.field);
      // N028: the bridge only applies positive bulk/fillet densities, but accepts
      // every finite recovery surface/line value, including explicit zero.
      if (value === undefined || ((field === BULK || field === FILLET) && value <= 0)) continue;
      const material = field.list.find(m => m.name === node[field.name]);
      if (!material && !field.typeRange) { result.unknownMaterialCount++; continue; }
      const family = material ? field.list.filter(m => m.group === material.group) : [];
      // Retain the named-family screen and also catch recovery unit slips even
      // when a catalogue/custom name has no exact built-in match.
      const min = Math.max(Math.min(...family.map(m => m.density)) / DENSITY_RANGE_FACTOR,
        field.typeRange?.min ?? -Infinity);
      const max = Math.min(Math.max(...family.map(m => m.density)) * DENSITY_RANGE_FACTOR,
        field.typeRange?.max ?? Infinity);
      const range = family.length ? { min, max } : field.typeRange!;
      // A custom name counts only if something printable survives noteField: a blank or
      // control-only name falls back to the generic label instead of rendering ": density".
      const customName = typeof node[field.name] === 'string' ? noteField(String(node[field.name])).trim() : '';
      const materialName = material?.name ?? (customName
        || (field === SURFACE ? 'Canopy or streamer material' : 'Line material'));
      const caption = field === LINE ? materialCaption('line', materialName) : materialName;
      const quantity = field === SURFACE ? 'surfaceDensity' : field === LINE ? 'lineDensity' : 'density';
      const density = (n: number, against?: number) => against === undefined ? noticeQuantity(quantity, n, units) : noticeComparison(quantity, n, against, units)[0];
      // Eight relative ULPs cover arithmetic/serialization residue at a family
      // bound, not measurement error (e.g. 0.4000000000000001 vs 0.4 kg/m2).
      const bound = value < range.min ? range.min : range.max;
      if ((value < range.min || value > range.max) && !noticeEqual(value, bound)) {
        add(node, {
          kind: 'material-density', tier: 'caution', density: { field: field.field, unit: field.unit, value, ...range },
          reason: `${noteField(field.field === 'filletDensity' ? 'Fillet material' : caption)}: density ${density(value, bound).startsWith('just ') ? 'is just outside' : `${density(value)} is outside`} `
            + `the screening range ${density(range.min)}–${density(range.max)} for ${material ? 'its material family' : 'this material type'}. `
            + 'Check the material and units. '
            + (covered ? coveredNote : 'A wrong density changes computed weight and can change the stability margin.'),
        });
      }
    }
  }

  // A single root stage is the whole airframe. Multi-stage overrides describe
  // separate assemblies; do not label one of them a whole-rocket measurement.
  const whole = tree.components.length === 1 && tree.components[0]?.type === 'stage' ? tree.components[0] : null;
  // MassCalculation gives the replaced children zero weight: a stated CG
  // positions the entire replacement even without its separate subtree flag.
  if (whole && numOpt(whole, 'overrideMass') !== undefined && whole['overrideSubcomponentsMass'] === true
    && numOpt(whole, 'overrideCGX') === undefined) {
    add(whole, { kind: 'whole-mass-without-cg', tier: 'caution',
      reason: 'The whole airframe has a replacement mass without a replacement CG for everything inside. '
        + 'The app still uses a computed balance point; if the real rocket balances elsewhere, '
        + 'the app can show more stability margin than the rocket really has. Check its measured mass and CG.' });
  }
  const recovery = parts.filter(recoveryDevice);
  const existingRecovery = existingNotes.some(text => text.startsWith('[Warning.NO_RECOVERY_DEVICE]'));
  if (recovery.length === 0 && tree.components.length) {
    // Link to the existing design note rather than repeat the same warning.
    add(whole ?? tree.components[0]!, existingRecovery
      ? { kind: 'existing-recovery-note', tier: 'information', target: 'design-notes',
        reason: 'Review the existing recovery warning in Design notes.' }
      : { kind: 'no-recovery', tier: 'danger',
        reason: 'No parachute or streamer is in the design. The simulated rocket comes down without either. '
          + 'If the real rocket needs one, this design does not represent its recovery.' });
  }
  for (const device of recovery) {
    if (flownDeployEvent(device['deployEvent']) !== 'never') continue;
    add(device, { kind: 'no-deployment', tier: 'danger', target: 'deployment',
      reason: 'Deployment is Never in the active flight settings, so this recovery device will not open in the simulation. '
        + 'Check Deployment on this part and its settings on Motors & Configuration.' });
  }
  return result;
}
