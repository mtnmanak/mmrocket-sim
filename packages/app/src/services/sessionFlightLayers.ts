import type { FlightOverrides, IgnitionTuple, MountMotor } from '../model/design.js';
import type { SessionState } from './session.js';
import type { ComponentNode } from '@online-openrocket/engine';
import { appendNotes, carryFlags, cautionNote, noteFlags } from './importNotes.js';
import { knownIgnitionEvent } from './ignitionEvent.js';
import { applyFieldLimit, canonicalEnum, fieldLimit, SEPARATION_EVENT_VALUES } from '../tree/schema.js';
import type { OrkMotorRef } from './orkFile.js';
import { knownExMotorFields, validExMotor, validStoredExDefinition } from './exMotors.js';
import { noticeNumber } from '../prefs/units.js';
import { noteField } from './noteField.js';
import { nameOr } from '../tree/treeModel.js';
import { numOpt } from '../tree/nodeNum.js';

const delayConsequences = {
  ignition: 'This can change when the motor lights. Check ignition before flying.',
  deployment: 'This can change when recovery opens. Check deployment before flying.',
  separation: 'This can change when the stage separates and when the next motor lights. Check staging before flying.',
};
const reportedDelays = new WeakMap<string[], Set<string>>();

export function importFlightDelay(delay: number, family: keyof typeof delayConsequences, part: string,
  notes: string[], id = part, source = 'the file'): number {
  if (!(delay < 0)) return delay;
  const key = `${family}\0${id}`;
  let reported = reportedDelays.get(notes);
  if (!reported) { reported = new Set(); reportedDelays.set(notes, reported); }
  if (!reported.has(key)) {
    reported.add(key);
    const rounded = noticeNumber(delay);
    const stored = rounded === '0' ? String(Number(delay.toPrecision(6))) : rounded;
    cautionNote(notes, `I25.${family}-delay`,
      `“${noteField(part)}”: ${source}'s ${family} delay of ${stored} s was set to 0 s. ${delayConsequences[family]}`);
  }
  return 0;
}

const table = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const sameFields = (a: Record<string, unknown>, b: Record<string, unknown>, except?: string) =>
  Object.keys(a).length === Object.keys(b).length && Object.keys(b).every(k => k === except || a[k] === b[k]);

/** Validate persisted tuples before migration or projection can spread them onto nodes. */
export function sanitizeSessionFlightLayers(input: SessionState): SessionState {
  let repaired = false;
  const delayNotes: string[] = [];
  const nodes = new Map<string, ComponentNode>();
  const own = (node: ComponentNode): ComponentNode => {
    if (!table(node)) return node;
    const id = typeof node.id === 'string' ? node.id : undefined;
    if (id) nodes.set(id, node);
    const children = Array.isArray(node.children) ? node.children.map(own) : undefined;
    let next = children?.some((child, index) => child !== node.children![index]) ? { ...node, children } : node;
    const family = node.type === 'parachute' || node.type === 'streamer' ? 'deployment'
      : node.type === 'stage' || node.type === 'parallelstage' ? 'separation' : undefined;
    if (family) {
      const key = family === 'deployment' ? 'deployDelay' : 'separationDelay';
      const delay = numOpt(node, key);
      if (delay !== undefined && delay < 0) {
        next = { ...next, [key]: importFlightDelay(delay, family, nameOr(node, node.type), delayNotes, id, 'the saved design') };
      }
    }
    return next;
  };
  const components = input.tree.components.map(own);
  const restoreDelay = (delay: number, family: keyof typeof delayConsequences, id: string) =>
    importFlightDelay(delay, family, nameOr(nodes.get(id), family === 'ignition' ? 'Motor mount'
      : family === 'separation' ? 'Stage' : 'Recovery device'), delayNotes, id, 'the saved design');
  const tuple = (v: unknown, family: keyof FlightOverrides, complete: boolean, id: string): Record<string, unknown> | undefined => {
    if (!table(v)) { repaired = true; return undefined; }
    const keys = family === 'ignitions' ? ['event', 'delay']
      : family === 'deployments' ? ['deployEvent', 'deployAltitude', 'deployDelay']
        : ['separationEvent', 'separationDelay', 'separationAltitude'];
    const out: Record<string, unknown> = {};
    let delayKey: string | undefined;
    for (const key of keys) {
      let value = v[key];
      if (value === undefined && !complete) continue;
      if (key === 'event') {
        if (typeof value !== 'string' || !knownIgnitionEvent(value)) { repaired = true; return undefined; }
        value = knownIgnitionEvent(value)!;
      } else if (key.endsWith('Event')) {
        // Preserve desktop's recovery event strings, including unsupported future events.
        if (typeof value !== 'string' || (key === 'separationEvent' && !canonicalEnum(SEPARATION_EVENT_VALUES, value))) {
          repaired = true; return undefined;
        }
        if (key === 'separationEvent') value = canonicalEnum(SEPARATION_EVENT_VALUES, value)!;
      } else if (!finite(value)) { repaired = true; return undefined; }
      const limit = key === 'deployAltitude' ? fieldLimit('parachute', key)
        : key === 'separationAltitude' ? fieldLimit('stage', key) : undefined;
      if (!limit && finite(value) && value < 0) delayKey = key;
      out[key] = typeof value === 'number' && limit ? applyFieldLimit(limit, value) : value;
    }
    // Only once every field has been read: settings that are dropped have no delay to report.
    if (delayKey) {
      out[delayKey] = restoreDelay(out[delayKey] as number,
        family === 'ignitions' ? 'ignition' : family === 'deployments' ? 'deployment' : 'separation', id);
    }
    if (sameFields(v, out)) return v;
    if (!delayKey || !sameFields(v, out, delayKey)) repaired = true;
    return out;
  };
  const map = <T>(v: Record<string, T> | undefined, clean: (entry: unknown, id: string) => T | undefined): Record<string, T> | undefined => {
    if (v === undefined) return v;
    if (!table(v)) { repaired = true; return {}; }
    const entries = Object.entries(v).flatMap(([id, value]) => {
      const next = clean(value, id);
      return next === undefined ? [] : [[id, next] as const];
    });
    return entries.length === Object.keys(v).length && entries.every(([id, value]) => v[id] === value)
      ? v : Object.fromEntries(entries);
  };
  const layers = <T extends FlightOverrides>(v: T, complete: boolean): T => {
    let next = v;
    for (const family of ['deployments', 'separations', 'ignitions'] as const) {
      const cleaned = map<unknown>(v[family], (entry, id) => tuple(entry, family, complete || family === 'ignitions', id));
      if (cleaned !== v[family]) next = { ...next, [family]: cleaned };
    }
    return next;
  };
  const motors = (v: Record<string, MountMotor> | undefined) => map(v, (entry, id) => {
    const motor = entry as MountMotor;
    const ignition = tuple(motor.ignition, 'ignitions', true, id) as unknown as IgnitionTuple | undefined;
    return ignition === motor.ignition && ignition ? motor
      : { ...motor, ignition: ignition ?? { event: 'automatic', delay: 0 } };
  });
  let refsRemoved = false;
  let definitionsRemoved = false;
  const refs = (v: Record<string, OrkMotorRef> | undefined) => map(v, (entry, id) => {
    if (table(entry) && typeof entry['designation'] === 'string'
      && ['manufacturer', 'digest', 'motorType', 'mountId', 'exMotorId'].every(k => entry[k] === undefined || typeof entry[k] === 'string')
      && ['diameter', 'length', 'ignitionDelay'].every(k => entry[k] === undefined || finite(entry[k]))
      && ['padMassKg', 'rktBurnTimeS'].every(k => entry[k] === undefined || (finite(entry[k]) && entry[k] > 0))
      && (entry['delay'] === undefined || finite(entry['delay']) || entry['delay'] === Infinity || entry['delay'] === 'Infinity' || entry['delay'] === null)
      && (entry['ignitionEvent'] === undefined || (typeof entry['ignitionEvent'] === 'string' && !!knownIgnitionEvent(entry['ignitionEvent'])))
      && ['autoDelay', 'rktEveryDelay', 'exMotorMissing'].every(k => entry[k] === undefined || entry[k] === true)) {
      // A captured EX definition Save cannot write is dropped and the reference
      // kept: the save previews read any value as an embedded definition.
      const ref = entry as unknown as OrkMotorRef;
      const delay = ref.ignitionDelay;
      const clean = delay === undefined || delay >= 0 ? ref : { ...ref, ignitionDelay: restoreDelay(delay, 'ignition', id) };
      if (validExMotor(clean.exDefinition)) return { ...clean, exDefinition: knownExMotorFields(clean.exDefinition) };
      if (clean.exDefinition === undefined || validStoredExDefinition(clean.exDefinition)) return clean;
      const { exDefinition: _unreadable, ...retained } = clean;
      definitionsRemoved = true;
      return retained;
    }
    refsRemoved = true;
    return undefined;
  });
  let state = components.some((node, index) => node !== input.tree.components[index])
    ? { ...input, tree: { ...input.tree, components } } : input;
  const unmatchedRefs = refs(input.unmatchedRefs);
  if (unmatchedRefs !== input.unmatchedRefs) state = { ...state, unmatchedRefs };
  const ignitionDefaults = map(input.tree.ignitionDefaults, (entry, id) => tuple(entry, 'ignitions', true, id) as unknown as IgnitionTuple | undefined);
  if (ignitionDefaults !== input.tree.ignitionDefaults) state = { ...state, tree: { ...state.tree, ignitionDefaults } };
  if (input.detachedOverrides !== undefined) {
    const readable = table(input.detachedOverrides);
    if (!readable) repaired = true; // layers() reports the rest, and a delay alone is not an unreadable setting
    const detachedOverrides = readable ? layers(input.detachedOverrides, true) : {};
    if (detachedOverrides !== input.detachedOverrides) state = { ...state, detachedOverrides };
  }
  const mountMotors = motors(input.mountMotors);
  if (mountMotors !== input.mountMotors) state = { ...state, mountMotors };
  const savedConfigs = input.savedConfigs?.map(config => {
    const cleaned = layers(config as FlightOverrides, input.configLayers === 1);
    const records = motors(config.motors)!;
    const unmatchedRefs = refs(config.unmatchedRefs);
    return cleaned === config && records === config.motors && unmatchedRefs === config.unmatchedRefs
      ? config : { ...config, ...cleaned, motors: records, unmatchedRefs };
  });
  if (savedConfigs?.some((c, i) => c !== input.savedConfigs![i])) state = { ...state, savedConfigs };
  if (repaired || refsRemoved || definitionsRemoved || delayNotes.length) {
    const notes = [...(state.treeRestoreNotes ?? [])];
    // Keep the loader's earlier consequence tiers when adding this repair.
    carryFlags(notes, noteFlags(state.treeRestoreNotes ?? []));
    appendNotes(notes, delayNotes);
    if (repaired) cautionNote(notes, 'G04.flight-settings-repaired', 'Unreadable flight settings were removed or reset. Check ignition, deployment and separation before launching.');
    if (refsRemoved) cautionNote(notes, 'G04.motor-refs-removed', 'Unreadable motor references were removed. Check the motor assignments before launching.');
    if (definitionsRemoved) cautionNote(notes, 'G04.ref-definition-removed', 'Unreadable EX motor definitions were removed from motors the app could not load; the motor references were kept.');
    state = { ...state, treeRestoreNotes: notes };
  }
  return state;
}
