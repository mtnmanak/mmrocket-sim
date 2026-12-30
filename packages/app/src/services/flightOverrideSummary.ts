import { noteField } from './noteField.js';
import type { ComponentNode } from '@online-openrocket/engine';
import type { DeploymentTuple, FlightOverrides, FlightTree, IgnitionTuple, MountMotor, SavedConfig, SeparationTuple } from '../model/design.js';
import { hasIgnitionSourceStage, ignitionChargeContext, kernelStageIdByNode, missingIgnitionCharge, motorMounts, nameOr, stageIndexOf, stages, type MissingCharge } from '../tree/treeModel.js';
import { flownDeployEvent } from '../tree/deployEvent.js';
import { effectiveDeploymentDelay } from './deployOverrideNote.js';
import { deploymentTuple } from './foreignConfigLayers.js';
import { knownIgnitionEvent, knownUnlitIgnition } from './ignitionEvent.js';
import { overrideFor, sparsify } from './flightState.js';
import { describeComponentFlightTuple, describeIgnitionTuple, separationTuple } from './flightOverrideText.js';

export type OverrideFamily = 'recovery' | 'separation' | 'ignition';
/** A historical record: SI tuples and names only, never session-local component ids. */
export type RecordedFlightOverride = { partName: string } & (
  | { family: 'recovery'; kind: 'parachute' | 'streamer'; flies: DeploymentTuple; own: DeploymentTuple }
  | { family: 'separation'; kind: 'stage'; flies: SeparationTuple; own: SeparationTuple }
  | { family: 'ignition'; kind: 'motor mount'; flies: IgnitionTuple; own: IgnitionTuple; unlit?: MissingCharge | 'no-source' }
);
export interface FlightOverrideSummary {
  records: RecordedFlightOverride[];
  text: string;
  shortText: string;
  first: { id: string; family: OverrideFamily };
}
type UnlitReason = 'never' | 'no-source' | MissingCharge;
interface Group {
  family: OverrideFamily; kind: string; names: string[]; flown: string; own: string; unlit?: UnlitReason;
}

/** Normalize only equivalence that holds on every flight path; preserve stored tuples. */
export function flownDeployment(tuple: DeploymentTuple): DeploymentTuple {
  const deployEvent = flownDeployEvent(tuple.deployEvent);
  // DeploymentConfiguration.NEVER cannot activate, so no delay is scheduled.
  return { ...tuple, deployEvent, deployAltitude: deployEvent === 'altitude' ? tuple.deployAltitude : 0,
    deployDelay: deployEvent === 'never' ? 0 : tuple.deployDelay };
}

export function flownSeparation(tuple: SeparationTuple): SeparationTuple {
  // OrkEngine.separationEventOf folds case/underscores; only the two altitude
  // handlers in StageSeparationConfiguration read altitude. NEVER returns false.
  const separationEvent = tuple.separationEvent.toLowerCase().replaceAll('_', '');
  return { ...tuple, separationEvent,
    separationAltitude: separationEvent === 'altitudeascending' || separationEvent === 'altitudedescending' ? tuple.separationAltitude : 0,
    separationDelay: separationEvent === 'never' ? 0 : tuple.separationDelay };
}

export function flownIgnition(tuple: IgnitionTuple): IgnitionTuple {
  // flightRunner.writeMountMotor uses this parser before calling OrkEngine.
  const event = knownIgnitionEvent(tuple.event) ?? tuple.event;
  // IgnitionEvent.NEVER uses the always-false default activation handler.
  return { event, delay: event === 'never' ? 0 : tuple.delay };
}

export function describeFlownDeployment(tuple: DeploymentTuple, unit: string): string {
  const deployEvent = flownDeployEvent(tuple.deployEvent);
  const description = describeComponentFlightTuple(flownDeployment(tuple), unit, 'warning');
  if (deployEvent === tuple.deployEvent.toLowerCase()) return description;
  const stored = tuple.deployEvent.toLowerCase() === 'lowerstageseparation' ? 'lower stage separation' : tuple.deployEvent;
  return `${description} (the file's '${stored}' is not supported here)`;
}

/**
 * Whether an override flies differently from the part's own setting — the same
 * test `describeFlightOverrides` counts by, so a row, the Design read-only block
 * and the Launch warning agree. A stored override that flies the same is
 * explained quietly; only an effective difference is Caution (D7 I10, carried
 * from the retired FlightOverrideBanner).
 */
export function overrideFliesDifferently(own: DeploymentTuple | SeparationTuple, override: DeploymentTuple | SeparationTuple): boolean {
  if ('deployEvent' in own && 'deployEvent' in override) {
    const schedule = (tuple: DeploymentTuple) => {
      const flown = flownDeployment(tuple);
      return { ...flown, deployDelay: effectiveDeploymentDelay(flown.deployDelay) };
    };
    return !!sparsify(schedule(own), schedule(override));
  }
  if ('separationEvent' in own && 'separationEvent' in override) return !!sparsify(flownSeparation(own), flownSeparation(override));
  return true;
}

/** The Launch warning's wording for a separation tuple, as the kernel flies it. */
export function describeFlownSeparation(tuple: SeparationTuple, unit: string): string {
  return describeComponentFlightTuple(flownSeparation(tuple), unit, 'warning');
}

/** The Launch warning's wording for an ignition tuple, as the kernel flies it. */
export function describeFlownIgnition(tuple: IgnitionTuple): string {
  return describeIgnitionTuple(flownIgnition(tuple), 'warning');
}

const NO_IGNITION_SOURCE = 'because no lower stage supplies this event';
const CHARGE_REASON: Record<MissingCharge, string> = {
  empty: 'because no lower-stage motor that ignites can supply the charge',
  plugged: 'because the lower-stage motors are plugged',
  separated: 'because the lower stage separates before the event that would light it',
  'no-burnout': 'because no lower-stage motor ignites, so there is no burnout to wait for',
};

export function unlitIgnitionText(reason: UnlitReason): string {
  if (reason === 'never') return 'not ignite';
  return `not ignite ${reason === 'no-source' ? NO_IGNITION_SOURCE : CHARGE_REASON[reason]}`;
}

export function unlitIgnitionReason(event: IgnitionTuple['event'], withoutSourceStage: boolean): UnlitReason | undefined {
  if (!knownUnlitIgnition(event, withoutSourceStage)) return undefined;
  return knownIgnitionEvent(event) === 'never' ? 'never' : 'no-source';
}

export function unlitOverrideReason(tree: FlightTree, id: string, tuple: IgnitionTuple,
  motors: readonly (readonly [string, MountMotor])[], overrides?: Pick<SavedConfig, 'ignitions' | 'separations'>): UnlitReason | undefined {
  return unlitIgnitionReason(tuple.event, !hasIgnitionSourceStage(tree, id))
    ?? missingIgnitionCharge(tree, id, tuple.event, motors, overrides);
}

// A strap-on lights on the launch clock if active. For core stages the kernel
// ignores empty stages and strap-ons when finding the bottom active core stage.
export function automaticIgnitionAtLaunch(tree: FlightTree, id: string): boolean {
  const containing = stageIndexOf(tree, id);
  const core = tree.components[containing];
  const owner = core?.id && kernelStageIdByNode(tree).get(id);
  if (owner && owner !== core?.id) return true;
  return !tree.components.some((stage, index) => index > containing && stage.type === 'stage' && stage.children?.length);
}

export function ignitionOverrideFliesDifferently(own: IgnitionTuple, override: IgnitionTuple, withoutSourceStage: boolean,
  automaticAtLaunch: boolean): boolean {
  if (knownUnlitIgnition(own.event, withoutSourceStage) && knownUnlitIgnition(override.event, withoutSourceStage)) return false;
  // With a stage below, Automatic can respond differently as stages separate.
  const comparable = (tuple: IgnitionTuple): IgnitionTuple => {
    const flown = flownIgnition(tuple);
    return automaticAtLaunch && flown.event === 'automatic' ? { ...flown, event: 'launch' } : flown;
  };
  return sparsify(comparable(own), comparable(override)) !== undefined;
}

/** Describe effective overrides on present components / loaded motors. */
export function describeFlightOverrides(
  tree: FlightTree, overrides: FlightOverrides, motors: Record<string, MountMotor>,
  configLabel: string | null, distanceUnit: string,
  ignitionMountIds: readonly string[] = [], refusedMountIds: readonly string[] = [],
): FlightOverrideSummary | null {
  const records: RecordedFlightOverride[] = [];
  const groups = new Map<string, Group>();
  const mountIds = new Set(motorMounts(tree).map(node => node.id));
  const sourceMotors = Object.entries(motors).filter(([id]) => mountIds.has(id) && !refusedMountIds.includes(id));
  const topStage = stages(tree)[0];
  let first: FlightOverrideSummary['first'] | undefined;
  let charges: ReturnType<typeof ignitionChargeContext> | undefined;
  const add = (node: ComponentNode, family: OverrideFamily, kind: string, flown: string, own: string, unlit?: UnlitReason) => {
    first ??= { id: node.id!, family };
    const key = JSON.stringify([family, kind, flown, own, unlit]);
    const group = groups.get(key) ?? { family, kind, names: [], flown, own, unlit };
    group.names.push(nameOr(node, kind));
    groups.set(key, group);
  };
  const visit = (nodes: ComponentNode[]) => {
    for (const node of nodes) {
      const id = node.id;
      if (id && (node.type === 'parachute' || node.type === 'streamer')) {
        const tuple = overrideFor(overrides.deployments, id);
        const own = deploymentTuple(node);
        if (tuple && overrideFliesDifferently(own, tuple)) {
          records.push({ family: 'recovery', kind: node.type, partName: nameOr(node, node.type),
            flies: { ...tuple }, own: { ...own } });
          add(node, 'recovery', node.type, describeFlownDeployment(tuple, distanceUnit), describeFlownDeployment(own, distanceUnit));
        }
      }
      // BasicEventSimulationEngine never separates axial stage 0 (the sustainer).
      if (id && node !== topStage && (node.type === 'stage' || node.type === 'parallelstage')) {
        const tuple = overrideFor(overrides.separations, id);
        const own = separationTuple(node);
        if (tuple && sparsify(flownSeparation(own), flownSeparation(tuple))) {
          records.push({ family: 'separation', kind: 'stage', partName: nameOr(node, 'stage'),
            flies: { ...tuple }, own: { ...own } });
          add(node, 'separation', 'stage',
            describeFlownSeparation(tuple, distanceUnit), describeFlownSeparation(own, distanceUnit));
        }
      }
      const motor = id ? overrideFor(motors, id) : undefined;
      // A candidate can replace a build-refused motor and still use the mount's override.
      if (id && (ignitionMountIds.includes(id) || motor && !refusedMountIds.includes(id)) && mountIds.has(id)) {
        const tuple = overrideFor(overrides.ignitions, id);
        const own = overrideFor(tree.ignitionDefaults, id) ?? motor?.ignition ?? { event: 'automatic' as const, delay: 0 };
        const withoutSourceStage = !!tuple && !hasIgnitionSourceStage(tree, id);
        if (tuple && ignitionOverrideFliesDifferently(own, tuple, withoutSourceStage, automaticIgnitionAtLaunch(tree, id))) {
          // Both events use the same upstream motors, ignitions and separations.
          const unlitReason = (setting: IgnitionTuple) => {
            const certain = unlitIgnitionReason(setting.event, withoutSourceStage);
            if (certain) return certain;
            charges ??= ignitionChargeContext(tree, sourceMotors, overrides);
            return missingIgnitionCharge(tree, id, setting.event, sourceMotors, overrides, charges);
          };
          const unlit = unlitReason(tuple);
          if (!unlit || !unlitReason(own)) {
            records.push({ family: 'ignition', kind: 'motor mount', partName: nameOr(node, 'motor mount'),
              flies: { ...tuple }, own: { ...own }, ...(unlit && unlit !== 'never' ? { unlit } : {}) });
            add(node, 'ignition', 'motor mount', describeFlownIgnition(tuple), describeFlownIgnition(own), unlit);
          }
        }
      }
      if (node.children) visit(node.children);
    }
  };
  visit(tree.components);
  if (!first) return null;
  const subject = configLabel ? `Flight configuration “${noteField(configLabel)}”` : 'The detached working settings';
  const count = (g: Group) => g.names.length === 1 ? g.kind : `${g.names.length} ${g.kind}s`;
  const name = (g: Group) => {
    const meaningful = g.names.some(n => n.trim().toLowerCase() !== g.kind);
    if (g.names.length === 1) return meaningful ? `${g.kind} “${noteField(g.names[0]!)}”` : g.kind;
    return `${count(g)}${g.names.length === 2 && new Set(g.names).size === 2 && meaningful ? ` (${noteField(g.names.join(' and '))})` : ''}`;
  };
  const sentences = (short: boolean) => (['recovery', 'separation', 'ignition'] as const).flatMap(family => {
    const members = [...groups.values()].filter(g => g.family === family);
    if (!members.length) return [];
    const verb = family === 'recovery' ? 'deploy' : family === 'separation' ? 'separate' : 'ignite';
    const descriptions = members.map(g => {
      const singular = g.names.length === 1;
      const part = `${name(g)}${short ? ' —' : ':'}`;
      const own = `${singular ? 'its' : 'their'} own setting`;
      if (g.unlit) return `${part} ${singular ? 'it does' : 'they do'} ${unlitIgnitionText(g.unlit)}${short ? '' : `, overriding ${own} of ${g.own}`}`;
      return `${part} ${singular ? `it ${verb}s` : `they ${verb}`} at ${g.flown}${short ? '' : `, not at ${own}: ${g.own}`}`;
    });
    return [`${subject} ${configLabel ? 'overrides' : 'override'} ${descriptions.join('; ')}.`];
  });
  return { text: sentences(false).join(' '), shortText: sentences(true).join(' '), first, records };
}

/** "not ignite because …" for a recorded ignition override that has no charge to wait for. */
export function recordedUnlitText(record: RecordedFlightOverride): string | undefined {
  return record.family === 'ignition' && record.unlit
    && (record.unlit === 'no-source' || Object.hasOwn(CHARGE_REASON, record.unlit))
    ? unlitIgnitionText(record.unlit) : undefined;
}

export function describeRecordedOverride(record: RecordedFlightOverride, side: 'flies' | 'own', unit: string): string {
  if (record.family === 'recovery') return describeFlownDeployment(record[side], unit);
  if (record.family === 'separation') return describeComponentFlightTuple(flownSeparation(record[side]), unit, 'warning');
  const unlit = side === 'flies' ? recordedUnlitText(record) : undefined;
  if (unlit) return `Does ${unlit}`;
  return describeIgnitionTuple(flownIgnition(record[side]), 'warning');
}

/** Batch preserves the swept mount's ignition along with every other override. */
export function recordFlightOverrides(tree: FlightTree, overrides: FlightOverrides,
  motors: Record<string, MountMotor>, sweptMountId?: string, ignitionMountIds: readonly string[] = [],
  refusedMountIds: readonly string[] = []): RecordedFlightOverride[] {
  const targets = sweptMountId === undefined ? ignitionMountIds : [...ignitionMountIds, sweptMountId];
  return describeFlightOverrides(tree, overrides, motors, null, 'm', targets, refusedMountIds)?.records ?? [];
}
