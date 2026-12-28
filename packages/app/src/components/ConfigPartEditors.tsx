import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ComponentNode } from '@online-openrocket/engine';
import type { DeploymentTuple, FlightOverrides, FlightTree, SeparationTuple } from '../model/design.js';
import { usePrefs } from '../prefs/PrefsContext.js';
import { fmtFieldValue, siToUi, uiToSi } from '../prefs/units.js';
import { deploymentTuple } from '../services/foreignConfigLayers.js';
import { describeFlownDeployment, describeFlownSeparation, overrideFliesDifferently } from '../services/flightOverrideSummary.js';
import { Note } from './Note.js';
import { overrideFor } from '../services/flightState.js';
import { separationTuple, type ComponentFlightTuple } from '../services/flightOverrideText.js';
import { noteField } from '../services/noteField.js';
import { hasParallelStage, nameOr, stages, suppressingAncestor } from '../tree/treeModel.js';
import { DEPLOY_EVENTS, DISPLAY_NAME, SEPARATION_EVENTS, MAX_EVENT_ALTITUDE_M, MAX_STATED_MASS_KG } from '../tree/schema.js';
import { CHARGE_ALTIMETER_LIMIT, type ChargeRole } from '../tree/chargeFields.js';
import { CHARGE_ROLES, chargePlan, chargeRoleLabel, deploymentChargeDetails,
  recoveryDeviceName, type DeploymentChargeEdit } from '../tree/deploymentCharges.js';
import { flownDeployEvent } from '../tree/deployEvent.js';
import { configurationParts } from './ConfigOverview.js';
import { NumField, type NumFieldTransaction } from './NumField.js';

/** Which layer a configuration-tab editor writes (CFG-SPEC A2/A3). */
export type FlightEditScope = 'own' | 'override';
export type PartFamily = 'recovery' | 'separation';

/** Desktop OR's wording for the own-setting scope; shared by the part rows and the motor cards. */
const OWN_SCOPE_TEXT = "Change the part's own setting — every configuration that uses it";

/** The override scope's wording, or null when no configuration or working set owns overrides. */
export function overrideScopeText(configLabel: string | null, detached: boolean): string | null {
  return configLabel !== null ? `Override for “${noteField(configLabel)}” only` : detached ? 'Override in the working settings only' : null;
}

/** The scope an editor opens in: the override only when the active owner already overrides it. */
export function defaultFlightScope(scopeAvailable: boolean, overridden: boolean): FlightEditScope {
  return scopeAvailable && overridden ? 'override' : 'own';
}

/** A labelled pair of radios; only rendered while an override owner exists. */
export function FlightScopeChoice({ scope, overrideLabel, onChange, legend = 'Apply changes to' }: {
  scope: FlightEditScope; overrideLabel: string; onChange: (scope: FlightEditScope) => void; legend?: string;
}) {
  const name = useId();
  return <fieldset className="flight-scope">
    <legend>{legend}</legend>
    <label><input type="radio" name={name} checked={scope === 'own'} onChange={() => onChange('own')} /><span>{OWN_SCOPE_TEXT}</span></label>
    <label><input type="radio" name={name} checked={scope === 'override'} onChange={() => onChange('override')} /><span>{overrideLabel}</span></label>
  </fieldset>;
}

interface EditorHandlers {
  /** `patch` names only the field that changed; `tuple` is the whole edited tuple. */
  onEdit: (node: ComponentNode, scope: FlightEditScope, tuple: ComponentFlightTuple,
    patch: Partial<ComponentFlightTuple>, numeric: boolean) => void;
  onEditStart: () => void;
  onEditEnd: (node: ComponentNode, scope: FlightEditScope, tuple: ComponentFlightTuple) => void;
  onEditCancel: () => void;
  onReset: (node: ComponentNode) => void;
  onEverywhere: (node: ComponentNode) => void;
}

interface ChargeEditor {
  onAdd: (deviceId: string, role: ChargeRole) => boolean;
  onRemove: (id: string) => boolean;
  onAssign: (id: string, deviceId: string, role: ChargeRole) => boolean;
  onEdit: (id: string, fields: DeploymentChargeEdit, numeric?: boolean) => unknown;
  numericEdit: NumFieldTransaction;
}

interface ChargePlace {
  deviceId: string;
  role: ChargeRole;
  key: string;
  label: string;
}

/** Stage names for "(in <stage>)": every part's nearest enclosing stage or strap-on set. */
function enclosingStages(tree: FlightTree): Map<string, string> {
  const names = new Map<string, string>();
  const visit = (nodes: ComponentNode[], stage: string | null) => {
    for (const node of nodes) {
      const own = node.type === 'stage' || node.type === 'parallelstage' ? nameOr(node, node.type === 'stage' ? 'Stage' : 'Strap-on') : stage;
      if (node.id && stage !== null) names.set(node.id, stage);
      visit(node.children ?? [], own);
    }
  };
  visit(tree.components, null);
  return names;
}

function coveredChargeWeight(tree: FlightTree, part: ComponentNode | undefined): string | undefined {
  const covering = part?.id && suppressingAncestor(tree, part.id, 'overrideSubcomponentsMass', 'overrideMass');
  return covering
    ? `Not added to the rocket's weight: the mass override of ${noteField(nameOr(covering, DISPLAY_NAME[covering.type] ?? covering.type))} stands for everything inside it.`
    : undefined;
}

/**
 * CFG-SPEC A2: one row per recovery device and per stage whose separation flies
 * (never the top axial stage), each with its own setting, what the active owner
 * flies, and an inline scoped editor. Rows keep the `cfg-part-<id>` destinations.
 */
export function ConfigPartEditors({ tree, overrides, ownerKey, configLabel, detached, onResetAll, chargeEditor, ...handlers }: EditorHandlers & {
  tree: FlightTree; overrides: FlightOverrides;
  /** Changes whenever the owner of the overrides changes, so open editors and scope choices reset. */
  ownerKey: string;
  configLabel: string | null; detached: boolean;
  onResetAll: (family: PartFamily, ids: string[]) => void;
  chargeEditor?: ChargeEditor;
}) {
  const parts = useMemo(() => configurationParts(tree), [tree]);
  const stageNames = useMemo(() => enclosingStages(tree), [tree]);
  const multiStage = useMemo(() => stages(tree).length > 1 || hasParallelStage(tree), [tree]);
  const overrideLabel = overrideScopeText(configLabel, detached);
  const headings = useRef(new Map<PartFamily, HTMLHeadingElement>());
  const [chargeStatus, setChargeStatus] = useState<[string, string]>(['', '']);
  // RECOVERY-CHARGES-1: alternate the live regions so even identical text is new after Undo.
  const announce = (message: string) => setChargeStatus(([first]) => first ? ['', message] : [message, '']);
  const charges = useMemo(() => chargePlan(tree), [tree]);
  const { deviceNames, places } = useMemo(() => {
    const devices = [...charges.byDevice.values()];
    const qualified = devices.map(({ device }) => {
      const name = recoveryDeviceName(device);
      const stage = stageNames.get(device.id!);
      return multiStage && stage ? `${name} (in ${stage})` : name;
    });
    const counts = new Map<string, number>();
    for (const label of qualified) counts.set(label, (counts.get(label) ?? 0) + 1);
    const deviceNames = new Map<string, string>();
    const places = devices.flatMap(({ device, primary, backup }, index): ChargePlace[] => {
      const label = qualified[index]!;
      const name = counts.get(label) === 1 ? label : `${label} (device ${index + 1})`;
      const deviceId = device.id!;
      deviceNames.set(deviceId, name);
      return CHARGE_ROLES.filter(role => !(role === 'primary' ? primary : backup)).map(role =>
        ({ deviceId, role, label: `${name}, ${role}`, key: JSON.stringify([deviceId, role]) }));
    });
    return { deviceNames, places };
  }, [charges, multiStage, stageNames]);
  const where = configLabel !== null ? 'in this configuration' : 'in the working settings';
  const sections = (['recovery', 'separation'] as const).map(family => {
    const rows = parts.filter(p => p.family === family).map(p => p.node);
    const recovery = family === 'recovery';
    if (rows.length === 0 && !(recovery && chargeEditor && charges.unassigned.length)) return null;
    const map: Readonly<Record<string, DeploymentTuple | SeparationTuple>> | undefined =
      family === 'recovery' ? overrides.deployments : overrides.separations;
    const overridden = rows.filter(node => overrideFor(map, node.id!));
    const title = family === 'recovery' ? 'Recovery' : 'Stages';
    return <section key={family} className="config-part-section" aria-label={title}>
      {/* Focusable by script only: a section reset removes its own button, and
          keyboard focus lands here rather than on the page (review of CFG-2). */}
      <h3 tabIndex={-1} ref={el => { if (el) headings.current.set(family, el); else headings.current.delete(family); }}>{title}</h3>
      {recovery && chargeEditor && rows.length > 0 && <p className="comp-stats">
        Charges are the same in every flight configuration. Their weight counts for the whole flight.
      </p>}
      {rows.map(node => {
        const name = recovery ? deviceNames.get(node.id!) ?? recoveryDeviceName(node)
          : nameOr(node, node.type === 'parallelstage' ? 'Strap-on' : 'Stage');
        return <PartRow key={`${node.id!}:${ownerKey}`} node={node} family={family} name={name}
          override={overrideFor(map, node.id!)} configLabel={configLabel} overrideLabel={overrideLabel} {...handlers}
          chargeRows={recovery && chargeEditor && CHARGE_ROLES.map(role => {
            const part = charges.byDevice.get(node.id!)?.[role];
            return <ChargeRow key={role} deviceId={node.id!} name={name} chargeRole={role} part={part}
              weightHint={coveredChargeWeight(tree, part)} editor={chargeEditor} announce={announce} />;
          })} />;
      })}
      {recovery && chargeEditor && charges.unassigned.length > 0 &&
        <section className="unassigned-charges" aria-label="Charges without a parachute or streamer">
          <h4>Charges without a parachute or streamer</h4>
          <p>These Deployment charge parts are in the design, and nothing says which parachute or streamer they belong to.</p>
          {charges.unassigned.map(part => <UnassignedChargeRow key={part.id} part={part} places={places}
            weightHint={coveredChargeWeight(tree, part)}
            onAssign={place => {
              if (!chargeEditor.onAssign(part.id!, place.deviceId, place.role)) return;
              announce(`Assigned to ${noteField(place.label)}.`);
              headings.current.get(family)?.focus();
            }} />)}
        </section>}
      {overrideLabel !== null && overridden.length > 0 && <button type="button" className="file-btn"
        onClick={() => {
          onResetAll(family, overridden.map(node => node.id!));
          headings.current.get(family)?.focus();
        }}>
        {`Reset all ${family === 'recovery' ? 'recovery' : 'stage'} overrides ${where}`}
      </button>}
    </section>;
  });
  return <>
    <p className="sr-only" role="status">{chargeStatus[0]}</p>
    <p className="sr-only" role="status">{chargeStatus[1]}</p>
    {sections}
  </>;
}

function PartRow({ node, family, name, override, configLabel, overrideLabel, chargeRows,
  onEdit, onEditStart, onEditEnd, onEditCancel, onReset, onEverywhere }: EditorHandlers & {
  node: ComponentNode; family: PartFamily; name: string;
  override: DeploymentTuple | SeparationTuple | undefined;
  configLabel: string | null; overrideLabel: string | null;
  chargeRows?: ReactNode;
}) {
  const { prefs } = usePrefs();
  const uid = useId();
  const [editing, setEditing] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const [chosen, setScope] = useState<FlightEditScope>(() => defaultFlightScope(overrideLabel !== null, !!override));
  // Without an override owner there is nothing but the own setting to edit.
  const scope: FlightEditScope = overrideLabel === null ? 'own' : chosen;
  const unit = prefs.units.altitude;
  const recovery = family === 'recovery';
  const own: ComponentFlightTuple = recovery ? deploymentTuple(node) : separationTuple(node);
  const describe = (t: ComponentFlightTuple) => 'deployEvent' in t ? describeFlownDeployment(t, unit) : describeFlownSeparation(t, unit);
  const shown: ComponentFlightTuple = scope === 'override' && override ? override : own;
  const values = 'deployEvent' in shown
    ? { event: shown.deployEvent, altitude: shown.deployAltitude, delay: shown.deployDelay }
    : { event: shown.separationEvent, altitude: shown.separationAltitude, delay: shown.separationDelay };
  const options = recovery ? DEPLOY_EVENTS : SEPARATION_EVENTS;
  // The event the kernel flies (RECOV-CASE): a hand-edited "Altitude" names no
  // option as written, and the menu would show something it does not fly.
  const eventShown = recovery ? flownDeployEvent(values.event) : values.event;
  const keys = recovery
    ? { event: 'deployEvent', altitude: 'deployAltitude', delay: 'deployDelay' } as const
    : { event: 'separationEvent', altitude: 'separationAltitude', delay: 'separationDelay' } as const;
  const edit = (field: 'event' | 'altitude' | 'delay', value: string | number, numeric = false) => {
    const patch = { [keys[field]]: value } as Partial<ComponentFlightTuple>;
    onEdit(node, scope, { ...shown, ...patch } as ComponentFlightTuple, patch, numeric);
  };
  // "This configuration" only names one that exists (review of CFG-2).
  const owner = configLabel !== null ? 'This configuration' : 'The working settings';
  const ownerIn = configLabel !== null ? 'in this configuration' : 'in the working settings';
  const differs = !!override && overrideFliesDifferently(own, override);
  const verb = recovery ? 'deploy' : 'separation';
  return <div id={`cfg-part-${node.id!}`} tabIndex={-1} className="config-part-row" role="group" aria-labelledby={`${uid}-name`}>
    <strong id={`${uid}-name`}>{name}</strong>
    {/* D7 I10: say beside each setting whether it is the one that flies. An
        override that flies differently is Caution; one that flies the same as
        the own setting is explained quietly (the retired banner's rule). */}
    <p className="comp-stats">Own setting: {describe(own)}{differs && ` — not flown ${ownerIn}`}</p>
    {override
      ? <Note as="p" tier={differs ? 'caution' : 'information'} className="comp-stats">
        {owner}: <strong>overridden</strong> — {describe(override)}{!differs && ' (flies the same as the own setting)'}
      </Note>
      : <p className="comp-stats">{owner}: uses own setting</p>}
    <div className="config-part-actions">
      <button ref={editButton} type="button" className="file-btn" aria-expanded={editing} aria-controls={`${uid}-editor`}
        aria-describedby={`${uid}-name`}
        onClick={() => {
          if (!editing) setScope(defaultFlightScope(overrideLabel !== null, !!override));
          setEditing(!editing);
        }}>Edit…</button>
      {override && <button type="button" className="file-btn" aria-describedby={`${uid}-name`}
        onClick={() => {
          onReset(node);
          // The Reset button goes with the override; keyboard focus stays in the row.
          editButton.current?.focus();
        }}>Reset to own setting</button>}
    </div>
    {editing && <div id={`${uid}-editor`} className="config-part-editor">
      {overrideLabel !== null
        ? <FlightScopeChoice scope={scope} overrideLabel={overrideLabel} onChange={setScope} />
        : <p className="comp-stats">Changes the part's own setting — no configuration is active, so every flight uses it.</p>}
      <div className="field-grid">
        <div className="field">
          <label htmlFor={`${uid}-event`}>{recovery ? 'Deploy at' : 'Separate at'}</label>
          <select id={`${uid}-event`} value={eventShown} onChange={e => edit('event', e.target.value)}>
            {!options.some(([value]) => value === eventShown) && <option value={eventShown}>{eventShown}</option>}
            {options.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${uid}-altitude`}>{recovery ? 'Deploy' : 'Separation'} altitude ({unit})</label>
          <NumField id={`${uid}-altitude`} ariaLabel={`${name} ${verb} altitude (${unit})`}
            onEditStart={onEditStart} onEditEnd={() => onEditEnd(node, scope, shown)} onEditCancel={onEditCancel}
            value={siToUi('altitude', unit, values.altitude)}
            min={siToUi('altitude', unit, -MAX_EVENT_ALTITUDE_M)}
            max={siToUi('altitude', unit, MAX_EVENT_ALTITUDE_M)}
            validate={v => Number.isFinite(uiToSi('altitude', unit, v))}
            onCommit={(v, typing) => { if (v !== null) edit('altitude', uiToSi('altitude', unit, v), typing); }} />
        </div>
        <div className="field">
          <label htmlFor={`${uid}-delay`}>{recovery ? 'Deploy' : 'Separation'} delay (s)</label>
          <NumField id={`${uid}-delay`} ariaLabel={`${name} ${verb} delay (s)`} value={values.delay} step={0.5}
            onEditStart={onEditStart} onEditEnd={() => onEditEnd(node, scope, shown)} onEditCancel={onEditCancel}
            onCommit={(v, typing) => { if (v !== null) edit('delay', v, typing); }} />
        </div>
      </div>
      {override && <button type="button" className="file-btn" onClick={event => {
        if (document.activeElement === event.currentTarget) editButton.current?.focus();
        onEverywhere(node);
      }}>Use the override everywhere</button>}
    </div>}
    {chargeRows}
  </div>;
}

// RECOVERY-CHARGES-1: these edits belong to the design, separate from the scoped deployment settings.
function ChargeRow({ deviceId, name, chargeRole: role, part, weightHint, editor, announce }: {
  deviceId: string; name: string; chargeRole: ChargeRole; part?: ComponentNode; weightHint?: string;
  editor: ChargeEditor; announce: (message: string) => void;
}) {
  const uid = useId();
  const row = useRef<HTMLDivElement>(null);
  const focusAfter = useRef<'add' | 'weight' | null>(null);
  const label = chargeRoleLabel(role);
  useLayoutEffect(() => {
    if (part ? focusAfter.current === 'weight' : focusAfter.current === 'add') {
      row.current?.querySelector<HTMLElement>(part ? 'input' : 'button')?.focus();
      focusAfter.current = null;
    }
  }, [part]);

  const details = part && deploymentChargeDetails(part);
  return <div ref={row} className="deployment-charge-row" role="group" aria-label={`${label} charge for ${name}`}>
    <div className="deployment-charge-header">
      <strong>{label} charge</strong>
      {!part && <>
        <span>none</span>
        <button type="button" className="file-btn" aria-label={`Add ${role} charge for ${name}`} onClick={() => {
          if (!editor.onAdd(deviceId, role)) return;
          focusAfter.current = 'weight';
          announce(`Added ${role} charge for ${noteField(name)}.`);
        }}>Add</button>
      </>}
    </div>
    {part && details && <>
      <div className="field-grid">
        <div className="field">
          <label htmlFor={`${uid}-weight`}>Weight (g)</label>
          <NumField id={`${uid}-weight`} ariaLabel={`${label} charge weight (g) for ${name}`}
            value={details.grams} min={0} max={MAX_STATED_MASS_KG * 1000} step={0.1}
            onEditStart={editor.numericEdit.onEditStart} onEditEnd={editor.numericEdit.onEditEnd}
            onEditCancel={editor.numericEdit.onEditRollback} onEditRollback={editor.numericEdit.onEditRollback} editContext={part.id}
            describedBy={[details.grams === 0 && `${uid}-unweighed`, weightHint && `${uid}-covered`].filter(Boolean).join(' ') || undefined}
            onCommit={(grams, editing) => grams !== null && editor.onEdit(part.id!, { grams }, editing)} />
          {details.grams === 0 && <p className="hint" id={`${uid}-unweighed`}>Weight not entered</p>}
          {weightHint && <p className="hint" id={`${uid}-covered`}>{weightHint}</p>}
        </div>
        <div className="field">
          <label htmlFor={`${uid}-altimeter`}>Altimeter</label>
          <input id={`${uid}-altimeter`} aria-label={`Altimeter for ${role} charge for ${name}`}
            value={details.altimeter} maxLength={CHARGE_ALTIMETER_LIMIT}
            onChange={event => editor.onEdit(part.id!, { altimeter: event.target.value })} />
        </div>
        <div className="field">
          <label htmlFor={`${uid}-note`}>Note</label>
          <textarea id={`${uid}-note`} aria-label={`Note for ${role} charge for ${name}`} rows={2} value={details.note}
            onChange={event => editor.onEdit(part.id!, { note: event.target.value })} />
        </div>
      </div>
      <button type="button" className="file-btn" aria-label={`Remove ${role} charge for ${name}`} onClick={() => {
        if (!editor.onRemove(part.id!)) return;
        focusAfter.current = 'add';
        announce(`Removed ${role} charge for ${noteField(name)}.`);
      }}>Remove</button>
    </>}
  </div>;
}

function UnassignedChargeRow({ part, places, weightHint, onAssign }: {
  part: ComponentNode; places: ChargePlace[]; weightHint?: string; onAssign: (place: ChargePlace) => void;
}) {
  const uid = useId();
  const { prefs } = usePrefs();
  const [selection, setSelection] = useState('');
  const place = places.find(option => option.key === selection);
  const name = nameOr(part, 'Deployment charge');
  const { grams } = deploymentChargeDetails(part);
  return <div className="deployment-charge-row">
    <strong>{name}</strong> · {fmtFieldValue(grams, prefs.fieldPrecision)} g
    {weightHint && <p className="hint">{weightHint}</p>}
    {places.length ? <div className="config-part-actions">
      <div className="field">
        <label htmlFor={uid}>Assign to</label>
        <select id={uid} aria-label={`Assign ${name} to`} value={place?.key ?? ''}
          onChange={event => setSelection(event.target.value)}>
          <option value="">Choose a place</option>
          {places.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
        </select>
      </div>
      <button type="button" className="file-btn" disabled={!place} onClick={() => { if (place) onAssign(place); }}>Assign</button>
    </div> : <p>No free charge positions.</p>}
  </div>;
}
