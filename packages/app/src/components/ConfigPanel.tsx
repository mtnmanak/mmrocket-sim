import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { isComposingKey } from '../services/keyboardComposition.js';
import { savedConfigLabel, type SavedConfig, type FlightTree, type FlightOverrides, type MountMotor } from '../model/design.js';
import { MAX_CONFIG_NAME_LENGTH, MAX_ORK_CONFIGURATIONS } from '../services/configSnapshot.js';
import { usePrefs } from '../prefs/PrefsContext.js';
import { sortConfigurations } from '../prefs/configurationSort.js';
import { activeFlightOverrides, isWorkingSettings, noSavedConfigurationsText, resolveFlightState } from '../services/flightState.js';
import { asymmetricThrustWarnings } from '../services/asymmetricThrust.js';
import { ThrustBalanceNotes } from './ThrustBalanceNotes.js';
import { describeFlightOverrides } from '../services/flightOverrideSummary.js';
import type { OrkMotorRef } from '../services/orkFile.js';
import { Note } from './Note.js';
import { handoffFocusAfterCommit } from './useFocusHandoff.js';

const NO_OVERRIDES: FlightOverrides = {};

/** What an unprotected Delete loses, said above the Delete button (D7 G21). */
export const CONFIG_DELETE_LOSS = 'Its name, its entry in the list and any simulations the file stored for it are lost: '
  + 'Ctrl+Z does not bring a deleted configuration back, and no saved .ork holds this design as it is now.';

/** The active flight owns the controls below this bar. Native select is deliberate. */
export function ConfigPanel({ configs, activeConfigId, hasMotors, tree, motors, refusedMountIds, unmatchedRefs, detachedOverrides = NO_OVERRIDES,
  onApply, onClear, onCreate, onDuplicate, onRename, onDelete, onResetOverrides, deletionUnprotected = false, configurationLoading = false }: {
  configurationLoading?: boolean;
  configs: SavedConfig[];
  /**
   * Whether a Delete would lose work no file holds: the design has unsaved
   * changes, or it was last opened or saved in a format that drops some of it.
   * Deleting a configuration is not on the undo stack, so then the prompt is
   * Danger and names what goes (D7 G21).
   */
  deletionUnprotected?: boolean;
  tree?: FlightTree;
  motors?: Record<string, MountMotor>;
  refusedMountIds?: readonly string[];
  unmatchedRefs?: Record<string, OrkMotorRef>;
  detachedOverrides?: FlightOverrides;
  activeConfigId: string | null;
  hasMotors: boolean;
  onApply: (cfg: SavedConfig) => void;
  onClear: () => void;
  onCreate: () => string | null;
  onDuplicate?: () => void;
  onRename: (id: string, name: string) => void;
  onDelete: (config: SavedConfig) => void;
  onResetOverrides?: () => void;
  onEmpty?: () => void;
}) {
  const { prefs, editPrefs } = usePrefs();
  const sortChooser = useRef<HTMLSelectElement>(null);
  const summaryId = useId();
  const [editing, setEditing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const [previousConfigs, setPreviousConfigs] = useState(configs);
  const [previousOwner, setPreviousOwner] = useState(activeConfigId);
  const [previousDetached, setPreviousDetached] = useState(detachedOverrides);
  const chooser = useRef<HTMLSelectElement>(null);
  const renameButton = useRef<HTMLButtonElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const resetButton = useRef<HTMLButtonElement>(null);
  if (configs !== previousConfigs) {
    setPreviousConfigs(configs);
    // Reopening a file can reuse IDs. Pending actions belong to the old objects.
    const replaced = (id: string) => {
      const before = previousConfigs.find(c => c.id === id);
      const current = configs.find(c => c.id === id);
      return !current || (before !== undefined && before !== current);
    };
    if (editing && replaced(editing)) setEditing(null);
    if (deleting && replaced(deleting)) setDeleting(null);
    if (resetting && activeConfigId && replaced(activeConfigId)) setResetting(false);
  }
  if (activeConfigId !== previousOwner || detachedOverrides !== previousDetached) {
    setPreviousOwner(activeConfigId);
    setPreviousDetached(detachedOverrides);
    if (resetting) setResetting(false);
  }
  const active = configs.find(c => c.id === activeConfigId);
  const configLabels = useMemo(() => new Map(configs.map(c => [c, savedConfigLabel(c, tree)])), [configs, tree]);
  const thrustWarnings = useMemo(() => {
    if (!tree) return [];
    const flight = resolveFlightState(tree, configs, activeConfigId, detachedOverrides, motors ?? active?.motors ?? {});
    return asymmetricThrustWarnings(flight.tree,
      Object.entries(flight.mountMotors).filter(([id]) => !refusedMountIds?.includes(id)));
  }, [tree, configs, activeConfigId, detachedOverrides, motors, active, refusedMountIds]);
  const overrides = useMemo(() => activeFlightOverrides(configs, activeConfigId, detachedOverrides),
    [configs, activeConfigId, detachedOverrides]);
  const hasOverrides = Object.values(overrides).some(map => Object.keys(map ?? {}).length > 0);
  const resetScope = active ? 'in this configuration' : 'in the working settings';
  const working = isWorkingSettings({ active: !!active, hasMotors,
    hasUnmatched: Object.keys(unmatchedRefs ?? {}).length > 0, hasOverrides });
  const summary = useMemo(() => tree ? describeFlightOverrides(tree, overrides, motors ?? active?.motors ?? {},
    active ? configLabels.get(active)! : null, prefs.units.altitude, [], refusedMountIds) : null,
  [tree, overrides, motors, active, configLabels, prefs.units.altitude, refusedMountIds]);
  const noSaved = noSavedConfigurationsText({ configs: configs.length, working, hasMotors });
  const labelOf = (c: SavedConfig) => `${configLabels.get(c)!} — configuration ${configs.indexOf(c) + 1}`;
  const editingConfig = configs.find(c => c.id === editing);
  const deletingConfig = configs.find(c => c.id === deleting);
  const atLimit = configs.length >= MAX_ORK_CONFIGURATIONS;
  const sort = prefs.configurationSort ?? 'creation';
  const displayed = sortConfigurations(configs, sort, c => configLabels.get(c)!);
  return <section className="panel config-panel" aria-label="Flight configuration">
    <ThrustBalanceNotes warnings={thrustWarnings} />
    <div className="config-bar" aria-current={active ? 'true' : undefined}>
      <label className="config-chooser">Flight configuration
        <select ref={chooser} aria-label="Flight configuration" value={active ? configOptionValue(active.id) : working ? WORKING_OPTION : ''}
          disabled={configurationLoading} title={configurationLoading ? 'Wait for the motor to finish loading' : undefined}
          aria-describedby={summaryId} onChange={e => {
            const value = e.currentTarget.value;
            setEditing(null); setDeleting(null); setResetting(false);
            const config = configs.find(row => configOptionValue(row.id) === value);
            const commit = config ? () => onApply(config) : value === '' ? onClear : null;
            if (commit) handoffFocusAfterCommit(e.currentTarget, commit, () => sortChooser.current);
          }}>
          {displayed.map(c => <option key={c.id} value={configOptionValue(c.id)}>{configLabels.get(c)!}{c.isDefault ? ' — file default' : ''}</option>)}
          {working && <option value={WORKING_OPTION} disabled>Working settings (not saved)</option>}
          <option value="">None (no motors)</option>
        </select>
      </label>
      <label className="config-chooser config-sort">Sort configurations
        <select ref={sortChooser} aria-label="Sort configurations" value={sort}
          onChange={e => editPrefs(latest => ({ ...latest, configurationSort: e.target.value as NonNullable<typeof prefs.configurationSort> }))}>
          <option value="creation">Creation order (file order)</option>
          <option value="name">Name A–Z</option>
          <option value="name-desc">Name Z–A</option>
          <option value="motor">Motor A–Z</option>
          <option value="motor-desc">Motor Z–A</option>
        </select>
      </label>
      <button className="file-btn" disabled={configurationLoading || !hasMotors || atLimit}
        title={configurationLoading ? 'Wait for the motor to finish loading' : !hasMotors ? 'Load a motor before creating a configuration.' : atLimit
          ? `The ${MAX_ORK_CONFIGURATIONS}-configuration limit has been reached.`
          : 'Keep the loaded motors and flight settings as a new configuration; the previous configuration keeps its stored settings.'}
        onClick={() => { const id = onCreate(); if (id) { setDeleting(null); setEditing(id); } }}>
        + New from loaded motors
      </button>
      <button className="file-btn" disabled={configurationLoading || !active || atLimit} onClick={e => {
        if (onDuplicate) handoffFocusAfterCommit(e.currentTarget, onDuplicate, () => chooser.current);
      }}
        title={configurationLoading ? 'Wait for the motor to finish loading' : atLimit ? `The ${MAX_ORK_CONFIGURATIONS}-configuration limit has been reached.` : 'Copy the active configuration and its settings'}>Duplicate</button>
      <button className="file-btn" ref={renameButton} disabled={!active}
        aria-label={active ? `Rename ${labelOf(active)}` : 'Rename configuration'}
        onClick={() => { setDeleting(null); setEditing(active!.id); }}>Rename</button>
      <button className="file-btn" ref={deleteButton} disabled={configurationLoading || !active}
        title={configurationLoading ? 'Wait for the motor to finish loading' : undefined}
        aria-label={active ? `Delete ${labelOf(active)}` : 'Delete configuration'}
        onClick={() => { setEditing(null); setDeleting(active!.id); }}>Delete</button>
      {editingConfig && <ConfigNameEditor key={editingConfig.id} config={editingConfig} label={labelOf(editingConfig)}
        onCommit={name => onRename(editingConfig.id, name)} onClose={restore => {
          setEditing(null); if (restore) (renameButton.current?.disabled ? chooser.current : renameButton.current)?.focus();
        }} />}
      {deletingConfig && <ConfigDeleteConfirmation label={labelOf(deletingConfig)} unprotected={deletionUnprotected}
        loading={configurationLoading && deletingConfig.id === activeConfigId}
        onCancel={() => { setDeleting(null); deleteButton.current?.focus(); }}
        onDelete={() => {
          if (configurationLoading && deletingConfig.id === activeConfigId) return;
          setDeleting(null); onDelete(deletingConfig); chooser.current?.focus();
        }} />}
    </div>
    {noSaved !== null && <p className="comp-stats">{noSaved}</p>}
    <p id={summaryId} className="comp-stats">{summary?.shortText ?? (hasOverrides
      ? 'Overrides are stored, but none of them changes this flight.'
      : active || working ? "Uses every part's own setting." : "No configuration: the parts' own settings, with no motors")}</p>
    {hasOverrides && <button ref={resetButton} className="file-btn" onClick={() => setResetting(true)}>
      Reset every override {resetScope}
    </button>}
    {resetting && <ConfigResetConfirmation scope={resetScope} onCancel={() => { setResetting(false); resetButton.current?.focus(); }}
      onReset={() => { setResetting(false); onResetOverrides?.(); chooser.current?.focus(); }} />}
  </section>;
}

const WORKING_OPTION = '__working__';
const CONFIG_OPTION_ESCAPE = 'config:';

function configOptionValue(id: string): string {
  // Imported IDs can use a reserved value or the escape prefix itself.
  return !id || id === WORKING_OPTION || id.startsWith(CONFIG_OPTION_ESCAPE) ? CONFIG_OPTION_ESCAPE + id : id;
}

function ConfigResetConfirmation({ scope, onCancel, onReset }: { scope: string; onCancel: () => void; onReset: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  const descriptionId = useId();
  useEffect(() => { cancel.current?.focus(); }, []);
  return <div role="group" aria-label="Reset every override?" aria-describedby={descriptionId} onKeyDown={e => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); }
  }}>
    <p id={descriptionId}>Reset recovery, stage separation and ignition to the parts' own settings {scope}?</p>
    <button className="file-btn file-btn-danger" onClick={onReset}>Confirm reset every override</button>{' '}
    <button className="file-btn" ref={cancel} onClick={onCancel}>Cancel</button>
  </div>;
}

function ConfigNameEditor({ config, label, onCommit, onClose }: {
  config: SavedConfig; label: string; onCommit: (name: string) => void; onClose: (restoreFocus: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  const finish = (commit: boolean, restoreFocus: boolean) => {
    if (finished.current) return;
    finished.current = true;
    const value = input.current?.value ?? '';
    if (commit && value !== (config.name ?? '')
      && (value.trim().slice(0, MAX_CONFIG_NAME_LENGTH) || null) !== config.name) onCommit(value);
    onClose(restoreFocus);
  };
  return <input ref={input} defaultValue={config.name ?? ''} maxLength={MAX_CONFIG_NAME_LENGTH}
    style={{ width: '100%', minWidth: 0, boxSizing: 'border-box' }}
    aria-label={`Rename ${label}`} title={`Up to ${MAX_CONFIG_NAME_LENGTH} characters; leave blank to label by motor set.`}
    onBlur={() => finish(true, false)} onKeyDown={(e) => {
      if (isComposingKey(e.nativeEvent)) return;
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation(); finish(e.key === 'Enter', true);
      }
    }} />;
}

function ConfigDeleteConfirmation({ label, onCancel, onDelete, unprotected, loading }: {
  label: string; onCancel: () => void; onDelete: () => void; unprotected: boolean; loading: boolean;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const descriptionId = useId();
  useEffect(() => { cancel.current?.focus(); }, []);
  return <div role="group" aria-label={`Delete ${label}?`} aria-describedby={descriptionId} tabIndex={-1}
    style={{ flexBasis: '100%' }} onKeyDown={(e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); }
    }}>
    {/* The shared Note, so the unprotected state says "Danger:" in words and
        not by its fill alone — forced colours flatten the fill (review of
        NOTES-1, finding 5). Deleting a configuration is not an undo step
        (only design-tree and override edits are), so when no file holds the
        design as it is now, the block names what is lost (D7 G21): colour on
        a generic sentence would teach people to ignore it. */}
    <Note as="p" id={descriptionId} tier={unprotected ? 'danger' : 'information'}>
      Delete this configuration? Its motors stay loaded if it is the one you are flying.
      {unprotected && <>{' '}{CONFIG_DELETE_LOSS}</>}
    </Note>
    <button className="file-btn file-btn-danger" aria-label={`Confirm delete ${label}`} disabled={loading}
      title={loading ? 'Wait for the motor to finish loading' : undefined} onClick={onDelete}>Delete</button>{' '}
    <button className="file-btn" aria-label={`Cancel deleting ${label}`} ref={cancel} onClick={onCancel}>Cancel</button>
  </div>;
}
