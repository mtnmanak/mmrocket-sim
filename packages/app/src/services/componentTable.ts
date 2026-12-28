import type { ComponentInfo, ComponentNode, RocketTree } from '@online-openrocket/engine';
import { numOpt } from '../tree/nodeNum.js';
import { lineInstanceCount } from '../tree/counts.js';
import { flownDeployEvent } from '../tree/deployEvent.js';
import { blankValue, DISPLAY_NAME, FIELDS, METRES_PER_MICROMETRE, surfaceRoughnessOf, type FieldDef } from '../tree/schema.js';
import { shroudEnds } from '../tree/shroud.js';
import { ancestorsOf, asStageNodes, copiesInside, kernelStageIdByNode, nameOr } from '../tree/treeModel.js';
import { fmtFieldValue, siToUi, type Quantity, type UnitSelection } from '../prefs/units.js';
import { csvCell } from './csvUtil.js';
import { materialCaption } from './designMaterials.js';
import { noteText } from './noteField.js';
import { deploymentTuple } from './foreignConfigLayers.js';
import { describeComponentFlightTuple, separationTuple, type ComponentFlightTuple } from './flightOverrideText.js';
import { separationEventOrDefault } from '../tree/sanitize.js';
import type { Cell } from './xlsx.js';

/**
 * Component data export (issue 2026-08-11a): every component and its
 * attributes as a flat table, for sharing measurement data with people who
 * don't run a simulator. Values are in the USER'S units (headers say which),
 * numbers stay numbers (typed xlsx cells), and the engine's computed
 * mass/CG/position ride along where available — those are the numbers a
 * cert package actually wants.
 *
 * WHAT THE KERNEL CARRIES, NOT ONE COPY OF IT (audit 2026-09-22, row 361).
 * `ComponentInfo.mass` and `.sectionMass` are the kernel's per-COMPONENT
 * getters — one pod's worth for a part inside a pod set, one tube's children
 * for a clustered mount — while the flight carries every copy
 * (`MassCalculation.calculateStructure` recurses once per instance). So the
 * table listed a two-pod set at 10.53 g where the kernel flies 21.05 g, and
 * filed a strap-on's parts under the core stage they separate from. Each row
 * now says how many copies fly (`Copies flown`: every enclosing pod set's and
 * strap-on's count, a clustered mount's pattern for what is inside it, and
 * the line count of a centering ring, bulkhead, launch lug or rail button),
 * both mass columns count all of them, and the Stage column is the kernel's
 * own (`kernelStageIdByNode`: a strap-on's parts belong to the strap-on).
 */

export interface ComponentTablePrefs {
  units: UnitSelection;
  radiusMode: 'radius' | 'diameter';
}

/** Field units (schema "legacy" authoring units) → preference quantity. */
const QUANTITY: Partial<Record<FieldDef['unit'], Quantity>> = {
  mm: 'length',
  m: 'altitude',
  deg: 'angle',
  g: 'mass',
  'kg/m3': 'density',
};

const round = (v: number): number => Number(v.toPrecision(6));
// Lug/button material selectors carry bulk density outside their geometry schemas.
const bulkDensity = FIELDS.bodytube.find(f => f.key === 'density')!;
const lineParts = new Set(['centeringring', 'bulkhead', 'launchlug', 'railbutton']);
const lineFields = [
  { ...FIELDS.railbutton.find(f => f.key === 'instanceCount')!, label: 'Instances in line' },
  { ...FIELDS.railbutton.find(f => f.key === 'instanceSeparation')!, label: 'Instance spacing' },
];
const fieldsFor = (type: string): FieldDef[] => {
  const fields = FIELDS[type as ComponentNode['type']] ?? [];
  return [
    ...fields,
    ...(lineParts.has(type) && type !== 'railbutton' ? lineFields : []),
    ...(type === 'launchlug' || type === 'railbutton' ? [bulkDensity] : []),
  ];
};

export interface ComponentTable {
  headers: string[];
  rows: Cell[][];
}

/** Fixed columns before the schema fields. Length is the only fixed dimension printed. */
const LENGTH_COLUMN = 6;
const FIRST_FIELD_COLUMN = 11;
const flightFields = new Set(['deployEvent', 'deployDelay', 'deployAltitude', 'separationEvent', 'separationDelay', 'separationAltitude']);
export const COMPONENT_MASS_SCOPE = 'Mass scope';
export const COMPONENT_OWN_FLIGHT_SETTING = 'Part’s own flight setting';

export interface ComponentFlightSettings {
  tree: RocketTree;
  name: string;
}

function componentFlightTuple(node: ComponentNode): ComponentFlightTuple | null {
  if (node.type === 'parachute' || node.type === 'streamer') return deploymentTuple(node);
  return node.type === 'stage' || node.type === 'parallelstage' ? separationTuple(node) : null;
}

const hasMassOverride = (n: ComponentNode) => numOpt(n, 'overrideMass') !== undefined;
const coversSubtree = (n: ComponentNode) =>
  n['overrideSubcomponentsMass'] === true && hasMassOverride(n);

/** Includes every copy below this node and returns null if any mass is unavailable. */
function sectionMassOf(node: ComponentNode, copies: number, infoOf: (node: ComponentNode) => ComponentInfo | null): number | null {
  const info = infoOf(node);
  if (!info) return null;
  let mass = info.mass * copies;
  if (coversSubtree(node)) return mass;
  const childCopies = copies * copiesInside(node);
  for (const child of node.children ?? []) {
    const childMass = sectionMassOf(child, childCopies, infoOf);
    if (childMass === null) return null;
    mass += childMass;
  }
  return mass;
}

/** Design panel total when children contribute mass separately from their parent. */
export function componentMassWithChildren(tree: RocketTree, node: ComponentNode, info: ComponentInfo,
  infoFor: (id: string) => ComponentInfo | null): number | null {
  if (!node.id || !node.children?.length) return null;
  const parents = ancestorsOf(tree, node.id);
  if (parents.some(coversSubtree)) return null;
  const copies = parents.reduce((total, parent) => total * copiesInside(parent), 1);
  const section = sectionMassOf(node, copies, part => part === node ? info : part.id ? infoFor(part.id) : null);
  return section !== null && section > info.mass * copies + 1e-9 ? section : null;
}

export function componentTable(
  tree: RocketTree,
  prefs: ComponentTablePrefs,
  infoFor?: (id: string) => ComponentInfo | null,
  flight?: ComponentFlightSettings,
): ComponentTable & { dimensionColumns: number[]; flightColumns: number[]; coveredMassColumn: number; nodes: ComponentNode[] } {
  const asDia = prefs.radiusMode === 'diameter';
  const lenSym = prefs.units.length;
  const massSym = prefs.units.mass;

  const toUi = (f: FieldDef, si: number): number => {
    const q = QUANTITY[f.unit];
    const geom = f.radius === true && asDia ? 2 : 1;
    return round(q ? siToUi(q, prefs.units[q], si * geom) : si * geom);
  };
  const fieldHeader = (f: FieldDef): string => {
    const label = f.radius === true && asDia
      ? f.label.replace(/radius/gi, (m) => (m[0] === 'R' ? 'Diameter' : 'diameter'))
      : f.label === 'Mass' ? 'Mass as entered' : f.label;
    const q = QUANTITY[f.unit];
    const suffix = q ? ` (${prefs.units[q]})` : f.unit === 's' ? ' (s)' : '';
    return `${label}${suffix}`;
  };

  // The top stage never separates. Every stage below it does, so it has a row for its setting.
  const stages = asStageNodes(tree);
  const topStage = stages[0];

  // Column union across the component types present, in schema (FIELDS)
  // order so the layout is stable run to run. The fixed Length column
  // already covers the 'length' param.
  const present = new Set<string>();
  const walkTypes = (nodes: ComponentNode[]) => {
    for (const n of nodes) {
      if (n !== topStage) present.add(n.type);
      walkTypes(n.children ?? []);
    }
  };
  walkTypes(tree.components);
  const fieldCols: FieldDef[] = [];
  const seen = new Set<string>();
  for (const type of Object.keys(FIELDS)) {
    if (!present.has(type)) continue;
    for (const f of fieldsFor(type)) {
      if (type === 'stage' && !flightFields.has(f.key)) continue;
      const column = `${f.key}\u0000${fieldHeader(f)}`;
      if (f.key === 'length' || seen.has(column)) continue;
      seen.add(column);
      fieldCols.push(f);
    }
  }

  const headers = [
    'Component', 'Type', 'Stage', 'Parent', 'Material',
    `Starts at (${lenSym} from nose tip)`, `Length (${lenSym})`,
    'Copies flown', `Mass (${massSym})`, `Mass with children (${massSym})`,
    `CG (${lenSym} from component front)`,
    ...fieldCols.map(fieldHeader),
    'Surface material', 'Surface density (kg/m²)', 'Line material', 'Line density (kg/m)', 'Fillet material',
    COMPONENT_MASS_SCOPE, `Mass already counted (${massSym})`,
    ...(flight ? ['Flight configuration', COMPONENT_OWN_FLIGHT_SETTING] : []),
  ];
  const dimensionColumns = [LENGTH_COLUMN, ...fieldCols.flatMap((f, i) =>
    (f.unit === 'mm' || f.unit === 'm' || f.unit === 'deg') && !(flight && flightFields.has(f.key))
      ? [FIRST_FIELD_COLUMN + i] : [])];
  const flightColumns = flight ? fieldCols.flatMap((f, i) => flightFields.has(f.key) ? [FIRST_FIELD_COLUMN + i] : []) : [];
  const coveredMassColumn = headers.indexOf(COMPONENT_MASS_SCOPE) + 1;

  const rows: Cell[][] = [];
  const rowNodes: ComponentNode[] = [];
  const uiLen = (si: number): number => round(siToUi('length', lenSym, si));
  const uiMass = (si: number): number => round(siToUi('mass', massSym, si));

  // The KERNEL's stage for every node: a strap-on's parts are the strap-on's.
  // A legacy flat tree has no stage ids, so it keeps the grouping below.
  const stageNames = new Map<string, string>();
  const nameStages = (nodes: ComponentNode[]) => {
    for (const n of nodes) {
      if ((n.type === 'stage' || n.type === 'parallelstage') && n.id) {
        stageNames.set(n.id, nameOr(n, n.type === 'parallelstage' ? 'Strap-on' : 'Stage'));
      }
      nameStages(n.children ?? []);
    }
  };
  nameStages(tree.components);
  const kernelStage = kernelStageIdByNode(tree);
  const infoOf = (n: ComponentNode): ComponentInfo | null => (n.id && infoFor ? infoFor(n.id) : null);
  const projectedNodes = new Map<string, ComponentNode>();
  const indexProjected = (nodes: ComponentNode[]) => {
    for (const n of nodes) {
      if (n.id) projectedNodes.set(n.id, n);
      indexProjected(n.children ?? []);
    }
  };
  if (flight && flight.tree !== tree) indexProjected(flight.tree.components);

  const walk = (nodes: ComponentNode[], stageName: string, parentName: string, mult: number, parent: ComponentNode, coveredBy = '') => {
    for (const n of nodes) {
      const name = nameOr(n, DISPLAY_NAME[n.type] ?? n.type);
      const info = infoOf(n);
      const mass = info ? uiMass(info.mass * mult) : '';
      const covers = coversSubtree(n) && (n.children ?? []).length > 0;
      const stageMassScope = (n.type === 'stage' || n.type === 'parallelstage') && hasMassOverride(n)
        ? n['overrideSubcomponentsMass'] === true ? 'Override includes everything inside' : 'Stage override adds to its contents'
        : '';
      const massScope = coveredBy
        ? `Already counted in ${noteText(coveredBy)}${stageMassScope ? `. ${stageMassScope}` : ''}`
        : stageMassScope || (covers ? 'Override includes everything inside' : '');
      const section = !coveredBy && info && (n.children ?? []).length > 0 ? sectionMassOf(n, mult, infoOf) : null;
      const flown = n.id ? projectedNodes.get(n.id) ?? n : n;
      const effective = flight && n !== topStage ? componentFlightTuple(flown) : null;
      const ownTuple = effective && flown !== n ? componentFlightTuple(n) : null;
      const ownSetting = ownTuple && JSON.stringify(ownTuple) !== JSON.stringify(effective)
        ? noteText(describeComponentFlightTuple(ownTuple, prefs.units.altitude)) : '';
      const filletActive = ['trapezoidfinset', 'ellipticalfinset', 'freeformfinset'].includes(n.type)
        && (numOpt(n, 'filletRadius') ?? 0) > 0;
      const storedFilletDensity = numOpt(n, 'filletDensity') ?? 0;
      const filletDensity = storedFilletDensity > 0 ? storedFilletDensity : undefined;
      const fieldCells = fieldCols.map((f): Cell => {
        const own = fieldsFor(n.type).find((d) => d.key === f.key && fieldHeader(d) === fieldHeader(f));
        if (!own || (n === topStage && flightFields.has(f.key))) return '';
        if (f.key === 'filletDensity') return filletActive
          ? toUi(f, filletDensity ?? blankValue(n.type, 'filletDensity')!) : '';
        if (f.key === 'instanceCount' && lineParts.has(n.type)) return lineInstanceCount(n);
        if (f.key === 'instanceSeparation' && n.type !== 'railbutton' && lineInstanceCount(n) === 1) return '';
        if (effective && flightFields.has(f.key)) {
          if ('deployEvent' in effective) {
            const event = flownDeployEvent(effective.deployEvent);
            if (f.key === 'deployEvent') return own.options!.find(([key]) => key === event)![1];
            if (f.key === 'deployDelay') return event === 'never' ? '' : toUi(f, effective.deployDelay);
            return event === 'altitude' ? toUi(f, effective.deployAltitude) : '';
          }
          const event = separationEventOrDefault(effective.separationEvent);
          if (f.key === 'separationEvent') return own.options!.find(([key]) => key === event)![1];
          if (f.key === 'separationDelay') return event === 'never' ? '' : toUi(f, effective.separationDelay);
          return event.startsWith('altitude') ? toUi(f, effective.separationAltitude) : '';
        }
        const raw = f.key === 'deployEvent' ? flownDeployEvent(n[f.key])
          : f.key === 'fairingForeShape' ? shroudEnds(n).fore
          : f.key === 'fairingAftShape' ? shroudEnds(n).aft
            : n[f.key] === undefined ? own.dflt : n[f.key];
        if (own.bool) return raw === true ? 'yes' : raw === false ? 'no' : '';
        if (own.options) {
          const roughness = f.key === 'finish' ? surfaceRoughnessOf(n, parent) : undefined;
          if (roughness !== undefined) return `Custom (${fmtFieldValue(roughness / METRES_PER_MICROMETRE)} µm)`;
          if (typeof raw !== 'string') return '';
          return own.options.find(([v]) => v === raw)?.[1] ?? raw;
        }
        // A non-finite value is a blank cell, not "NaN" (audit row 522).
        const si = numOpt(n, f.key);
        return si !== undefined ? toUi(f, si) : '';
      });
      const ownLength = numOpt(n, 'length');
      const kStage = n.id ? kernelStage.get(n.id) : undefined;
      const surface = n.type === 'parachute' || n.type === 'streamer';
      const line = n.type === 'shockcord' || n.type === 'parachute';
      const material = (key: string): string => typeof n[key] === 'string' ? n[key] as string : '';
      const lineMaterial = line ? materialCaption('line', material('lineMaterialName')) : '';
      const density = (key: string): Cell => {
        const v = numOpt(n, key);
        return v === undefined ? '' : round(v);
      };
      rows.push([
        name,
        DISPLAY_NAME[n.type] ?? n.type,
        (kStage !== undefined ? stageNames.get(kStage) : undefined) ?? stageName,
        parentName,
        n.type === 'shockcord' ? lineMaterial : material(surface ? 'surfaceMaterialName' : 'materialName'),
        info ? uiLen(info.positionX) : '',
        info ? uiLen(info.length) : ownLength !== undefined ? uiLen(ownLength) : '',
        mult * (lineParts.has(n.type) ? lineInstanceCount(n) : 1),
        coveredBy ? '' : mass,
        info && section != null && (covers || section > info.mass * mult + 1e-9) ? uiMass(section) : '',
        info ? uiLen(info.cgX) : '',
        ...fieldCells,
        surface ? material('surfaceMaterialName') : '', surface ? density('surfaceDensity') : '',
        lineMaterial, line ? density('lineDensity') : '',
        filletActive ? (filletDensity === undefined ? 'Cardboard (default)' : material('filletMaterialName') || 'Custom') : '',
        massScope,
        coveredBy ? mass : '',
        ...(flight ? [effective ? noteText(flight.name) : '', ownSetting] : []),
      ]);
      rowNodes.push(n);
      walk(n.children ?? [], stageName, name, mult * copiesInside(n), n, coveredBy || (covers ? name : ''));
    }
  };

  for (const stage of stages) {
    const stageName = nameOr(stage, 'Stage');
    // The top stage has nothing to show unless its override adds mass or replaces its assembly's mass.
    if (stage !== topStage || hasMassOverride(stage)) walk([stage], stageName, '', 1, stage);
    else walk(stage.children ?? [], stageName, stageName, 1, stage);
  }

  return { headers, rows, dimensionColumns, flightColumns, coveredMassColumn, nodes: rowNodes };
}

/** RFC-4180 CSV of the component table. */
export function componentCsv(table: ComponentTable): string {
  const lines = [table.headers.map(csvCell).join(',')];
  for (const row of table.rows) {
    lines.push(row.map(csvCell).join(','));
  }
  return lines.join('\n') + '\n';
}
