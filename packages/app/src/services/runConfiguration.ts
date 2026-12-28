import { changedSinceRun, describeRunChanges, displayRunLoadout, LEGACY_RUN_MATCH_UNCHECKED, listAnd, type DesignMatchKey, type SimRun } from './simReport.js';
import { describeRecordedOverride, recordedUnlitText } from './flightOverrideSummary.js';
import { batchLoadoutText, LOADOUT_UNAVAILABLE } from './batchLoadout.js';
import { noteField, noteText } from './noteField.js';

type ConfigurationRecord = Pick<SimRun, 'flightConfig' | 'flightConfigId' | 'flightOverrides' | 'batch' | 'batchMounts' | 'delayResolution' | 'importedSummary' | 'importedConfigVerified' | 'inactiveStagesFlown' | 'batchLoadoutUnavailable'>
  & Partial<Pick<SimRun, 'motor' | 'motorDisplayName' | 'motorDisplayManufacturer' | 'manufacturer' | 'motorConfig' | 'batchTargetMountIds'>>;

export function inactiveStagesDisclosure(names?: readonly string[]): string {
  if (!names?.length) return '';
  const stages = listAnd(names.map(name => `“${noteField(name)}”`));
  return `All stages are included in the simulation, including ${stages}, which this configuration marks inactive.`;
}

/** Old imports may have put the simulation name here, even with an unmatched ID. */
export function recordedConfiguration(run: ConfigurationRecord): string | undefined {
  if (run.importedSummary && (run.importedConfigVerified !== true || !run.flightConfigId)) return undefined;
  return run.flightConfig;
}

/**
 * The special labels a flight with no saved configuration records ('none',
 * 'working settings') are not configuration names. A Batch row quoted them as
 * one — "Batch from “none”" — so Batch words them itself (review of b9-int).
 */
const unsaved = (run: ConfigurationRecord, label: 'none' | 'working settings') =>
  !run.flightConfigId && run.flightConfig === label;

// Old unsaved rows used these two special labels. New sweeps record a loadout
// without a design configuration id, including on a single mount.
// A row stored with no configuration record at all (older than the field) is not one of them.
export const loadoutBatch = (run: ConfigurationRecord) => run.batch === true && !run.flightConfigId
  && !unsaved(run, 'none') && !unsaved(run, 'working settings')
  && (recordedConfiguration(run) !== undefined || batchLoadoutText(run) !== null);

function recordedBatchLoadout(run: ConfigurationRecord): string | undefined {
  const loadout = batchLoadoutText(run) ?? recordedConfiguration(run);
  return loadout === 'Batch loadout not recorded' || loadout === LOADOUT_UNAVAILABLE ? undefined : loadout;
}

export function runConfigurationLabel(run: ConfigurationRecord): string {
  const label = configurationLabel(run);
  const stages = inactiveStagesDisclosure(run.inactiveStagesFlown);
  return stages ? `${label} · ${stages}` : label;
}

function configurationLabel(run: ConfigurationRecord): string {
  if (loadoutBatch(run)) return `Batch · ${recordedBatchLoadout(run) ?? 'loadout not recorded'}`;
  const loadout = batchLoadoutText(run);
  if (loadout) return `Batch · ${loadout}`;
  const configuration = recordedConfiguration(run);
  if (configuration === undefined) return '—';
  if (run.batch !== true) return configuration;
  return `Batch · ${unsaved(run, 'none') ? 'no configuration' : configuration}`;
}

export function runOverrideText(run: ConfigurationRecord, unit: string): string {
  if (run.flightOverrides === undefined) return 'not recorded';
  if (!run.flightOverrides.length) return 'none';
  return run.flightOverrides.map(r => `${r.partName}: ${describeRecordedOverride(r, 'flies', unit)} (own: ${describeRecordedOverride(r, 'own', unit)})`).join('; ');
}

export function runConfigurationHeading(run: ConfigurationRecord, unit: string): string {
  const heading = configurationReportHeading(displayRunLoadout(run), unit);
  const stages = inactiveStagesDisclosure(run.inactiveStagesFlown);
  return stages ? `${heading} · ${stages}` : heading;
}

function configurationReportHeading(run: ConfigurationRecord, unit: string): string {
  if (loadoutBatch(run)) {
    const loadout = recordedBatchLoadout(run);
    // The overrides it flew are said here as on every other heading: no other part of the
    // launch or print report shows them (closure review r4).
    return `${loadout ? `Batch · Flew: ${noteText(loadout)}` : 'Batch · loadout not recorded'} · ${overrideSummary(run, unit)}`;
  }
  const heading = configurationHeading(run, unit);
  const loadout = batchLoadoutText(run);
  return loadout ? `${heading} · Flew: ${loadout}.` : heading;
}

function configurationHeading(run: ConfigurationRecord, unit: string): string {
  const configuration = recordedConfiguration(run);
  if (configuration === undefined) return 'Configuration not recorded';
  if (unsaved(run, 'none')) return run.batch === true ? 'Batch with no configuration' : 'Flown with no configuration';
  const flown = unsaved(run, 'working settings') ? `${run.batch === true ? 'Batch' : 'Flown'} with working settings`
    : `${run.batch === true ? 'Batch from' : 'Flown in'} “${noteField(configuration)}”`;
  return `${flown} · ${overrideSummary(run, unit)}`;
}

function overrideSummary(run: ConfigurationRecord, unit: string): string {
  if (!run.flightOverrides?.length) return `overrides: ${run.flightOverrides ? 'none' : 'not recorded'}`;
  const groups = new Map<string, { count: number; kind: string; value: string; unlit: string | undefined }>();
  for (const record of run.flightOverrides) {
    const value = describeRecordedOverride(record, 'flies', unit);
    const key = JSON.stringify([record.family, record.kind, value]);
    const group = groups.get(key) ?? { count: 0, kind: record.kind, value, unlit: recordedUnlitText(record) };
    group.count++;
    groups.set(key, group);
  }
  return `overrides: ${[...groups.values()].map(g => `${g.count} ${g.kind}${g.count === 1 ? '' : 's'} ${g.unlit
    ? `${g.count === 1 ? 'does' : 'do'} ${g.unlit}` : `at ${g.value}`}`).join('; ')}`;
}

/** Use the same recorded-result comparison as the selected report. */
export function runStatus(run: SimRun, current: DesignMatchKey | null) {
  return runStatusFromChanges(changedSinceRun(run, current));
}

export function runStatusFromChanges(changed: string[] | null) {
  if (changed?.includes(LEGACY_RUN_MATCH_UNCHECKED)) {
    return { label: changed.length === 1 ? 'Unknown' : 'Changed', title: describeRunChanges(changed, 'since this flight') };
  }
  return changed === null ? { label: 'Unknown', title: 'Not recorded or cannot compare' }
    : changed.length ? { label: 'Changed', title: `${listAnd(changed)} changed since this flight` }
    : { label: 'Current', title: 'Matches the design, motors and launch conditions' };
}
