import { DEFAULT_SAFETY_LIMITS, effectiveSafetyLimits, formatSafetyLimit, nonDefaultSafetyLimits,
  SAFETY_LIMIT_FIELDS, SAFETY_LIMIT_KEYS, safetyLimitFromField, safetyLimitPairError, validSafetyLimit, type SafetyLimitKey } from '../services/safetyLimits.js';
import { Note } from './Note.js';
import { useId, useRef, useState } from 'react';
import { MyMaterialsDialog } from './MyMaterialsDialog.js';
import { clearTourDone, markTourDone } from './FirstRunTour.js';
import { NumField } from './NumField.js';
import { useBackdropClose, useDialog } from './useDialog.js';
import { handoffFocusAfterCommit } from './useFocusHandoff.js';
import { UnitChip } from './UnitChip.js';
import { NOTE_MODES, NoteModeToggle } from './NotesBlock.js';
import { NOTE_TYPES } from '../services/noteTypes.js';
import { FLIGHT_ADVISORY_MAX, type FlightAdvisories } from '../prefs/flightAdvisories.js';
import { IMPULSE_BAND_HELP } from '../services/impulseBand.js';
import { FINISH_COMPARISON_HELP } from '../services/finishComparison.js';
import { AERO_NAME, aeroChoiceOf, aeroOptionLabel, prefsForAeroChoice, usePrefs, type AeroChoice } from '../prefs/PrefsContext.js';
import {
  CUSTOM_PRESET, DEFAULT_PRINT_CLEARANCE, DEFAULT_PRINT_MARGIN, MAX_PRINTER_DIMENSION_M, PRINTER_PRESETS,
  presetMatching, printerFromPreset, type PrinterPrefs,
} from '../prefs/printers.js';
import {
  IMPERIAL_UNITS, METRIC_UNITS, QUANTITY_LABEL, UNITS, niceStep, noticeQuantity, siToUi, uiToSi,
  type Quantity,
} from '../prefs/units.js';

const QUANTITIES = Object.keys(UNITS) as Quantity[];

/** Placeholder volume for "Custom" started from nothing — meant to be typed over. */
const CUSTOM_SEED: PrinterPrefs = {
  preset: CUSTOM_PRESET,
  x: 0.2, y: 0.2, z: 0.2,
  margin: DEFAULT_PRINT_MARGIN,
  clearance: DEFAULT_PRINT_CLEARANCE,
};

export function PreferencesDialog({ onClose }: { onClose: () => void }) {
  const [materialsOpen, setMaterialsOpen] = useState(false);
  const mutedNotesHeading = useRef<HTMLHeadingElement>(null);
  const { prefs, editPrefs, aeroOverride, setAeroOverride } = usePrefs();
  /**
   * Every field's `<label htmlFor>` points at its own control (audit
   * 2026-09-30), and the control carries no aria-label: the words on screen
   * are its one name. A label with no `for` names its first labelable
   * descendant — the unit chip, so clicking "Bed X" focused the chip, not the
   * box — or nothing at all, which was every select here: each named by a
   * second copy of its label's words in an aria-label, the label itself tied
   * to nothing.
   */
  const uid = useId();
  const idFor = (key: string) => `${uid}-${key}`;
  const adviceField = (key: keyof FlightAdvisories, label: string, quantity?: 'velocity' | 'altitude') => {
    const value = prefs.flightAdvisories?.[key];
    const symbol = quantity ? prefs.units[quantity] : '';
    const setAdvisory = (si: number | undefined) => editPrefs(latest => {
      const next = { ...latest.flightAdvisories };
      if (si === undefined) delete next[key];
      else next[key] = si;
      return { ...latest, flightAdvisories: Object.keys(next).length ? next : undefined };
    });
    return <div className="field" key={key}>
      <label htmlFor={idFor(key)}>{label}{quantity && <> <UnitChip quantity={quantity} /></>}</label>
      <NumField id={idFor(key)} nullable placeholder="Off" min={0}
        max={quantity ? siToUi(quantity, symbol, FLIGHT_ADVISORY_MAX[key]) : FLIGHT_ADVISORY_MAX[key]}
        validate={v => Number.isFinite(quantity ? uiToSi(quantity, symbol, v) : v)
          && ((key !== 'maxAirspeedMs' && key !== 'maxMach') || v > 0)}
        value={value === undefined ? undefined : quantity ? siToUi(quantity, symbol, value) : value}
        step={key === 'maxMach' ? 0.1 : 1}
        describedBy={idFor('advice-help')}
        restore={{ value, apply: setAdvisory }}
        onCommit={v => setAdvisory(v === null ? undefined : quantity ? Math.min(FLIGHT_ADVISORY_MAX[key], uiToSi(quantity, symbol, v)) : v)} />
    </div>;
  };

  const [safetyError, setSafetyError] = useState<{ key: SafetyLimitKey; text: string; editing: boolean }>();
  const safety = effectiveSafetyLimits(prefs.safetyLimits);
  const updateSafety = (key: SafetyLimitKey, value: number, editing = false) => {
    const error = editPrefs(latest => {
      const next = { ...effectiveSafetyLimits(latest.safetyLimits), [key]: value };
      return safetyLimitPairError(next) ?? { ...latest, safetyLimits: nonDefaultSafetyLimits(effectiveSafetyLimits(next)) };
    });
    setSafetyError(error ? { key, text: error, editing } : undefined);
    return !error;
  };

  // Build volumes are stored in metres and edited through the same
  // siToUi/uiToSi plumbing as every other length (prefs/printers.ts explains
  // why metres) — so a builder who works in inches types inches here too.
  const lengthSym = prefs.units.length;
  const toUi = (si: number) => siToUi('length', lengthSym, si);
  const printerLengthToSi = (value: number) => Math.min(MAX_PRINTER_DIMENSION_M, uiToSi('length', lengthSym, value));
  const printer = prefs.printer;
  const editPrinter = (edit: (current: PrinterPrefs) => PrinterPrefs) => editPrefs(latest =>
    latest.printer ? { ...latest, printer: edit(latest.printer) } : latest);
  // Typing over any axis means this is no longer the preset's machine.
  const setAxis = (axis: 'x' | 'y' | 'z', si: number) => editPrinter(current => {
    const next = { ...current, [axis]: si };
    return { ...next, preset: presetMatching(next.x, next.y, next.z) };
  });
  const axisField = (axis: 'x' | 'y' | 'z', label: string) => (
    <div className="field">
      <label htmlFor={idFor(`printer-${axis}`)}>{label} <UnitChip quantity="length" /></label>
      <NumField
        id={idFor(`printer-${axis}`)}
        value={printer ? toUi(printer[axis]) : undefined}
        step={niceStep(toUi(0.001))}
        min={toUi(0.001)}
        max={toUi(MAX_PRINTER_DIMENSION_M)}
        restore={{ value: printer?.[axis], apply: before => { if (before !== undefined) setAxis(axis, before); } }}
        onCommit={(v) => { if (v !== null && v > 0) setAxis(axis, printerLengthToSi(v)); }}
      />
    </div>
  );

  const dialogRef = useDialog(onClose);
  const backdrop = useBackdropClose(onClose);

  return (
    <div className="prefs-overlay" role="presentation" {...backdrop}>
      <div
        className="prefs-dialog panel"
        role="dialog"
        aria-modal="true"
        aria-label="Preferences"
        ref={dialogRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
          <h2 style={{ flex: 1 }}>Preferences</h2>
          <button className="file-btn" onClick={onClose} aria-label="Close preferences">✕ Close</button>
        </div>

        <h3 className="prefs-section">Units of measure</h3>
        <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
          <button className="file-btn" onClick={() => editPrefs(latest => ({ ...latest, units: METRIC_UNITS }))}>
            Metric defaults
          </button>
          <button className="file-btn" onClick={() => editPrefs(latest => ({ ...latest, units: IMPERIAL_UNITS }))}>
            Imperial defaults
          </button>
        </div>
        <div className="field-grid">
          {QUANTITIES.map((q) => (
            <div className="field" key={q}>
              {/* Tied to its select, or these read as combo boxes announcing
                  only "m" / "kg" / "m/s" with no clue which quantity they set. */}
              <label htmlFor={idFor(`unit-${q}`)}>{QUANTITY_LABEL[q]}</label>
              <select
                id={idFor(`unit-${q}`)}
                value={prefs.units[q]}
                onChange={(e) => editPrefs(latest => ({ ...latest, units: { ...latest.units, [q]: e.target.value } }))}
              >
                {UNITS[q].map((u) => (
                  <option key={u.symbol} value={u.symbol}>{u.symbol}</option>
                ))}
              </select>
            </div>
          ))}
        </div>

        <h3 className="prefs-section">Display</h3>
        <div className="field-grid">
          <div className="field">
            <label htmlFor={idFor('sticky-workspace-bar')}>Keep the rocket summary and tabs in view while scrolling</label>
            <select id={idFor('sticky-workspace-bar')} value={prefs.stickyWorkspaceBar ? (prefs.compactWorkspaceBar ? 'compact' : 'on') : 'off'}
              aria-describedby={idFor('sticky-workspace-hint')}
              onChange={(e) => editPrefs(latest => ({ ...latest, stickyWorkspaceBar: e.target.value !== 'off',
                compactWorkspaceBar: e.target.value === 'compact' }))}>
              <option value="off">Off</option>
              <option value="on">On</option>
              <option value="compact">On — compact on phones</option>
            </select>
            <p className="prefs-hint" id={idFor('sticky-workspace-hint')}>
              On windows shorter than 700 px, the summary scrolls as normal. Phone tabs always stay at the bottom.
            </p>
          </div>
          <div className="field">
            <label htmlFor={idFor('field-precision')}>Displayed decimals</label>
            <select id={idFor('field-precision')} value={prefs.fieldPrecision ?? 'auto'}
              onChange={(e) => editPrefs(latest => ({ ...latest,
                fieldPrecision: e.target.value === 'auto' ? 'auto' : e.target.value === '4' ? 4 : 3 }))}>
              <option value="auto">Auto (up to 3)</option>
              <option value="3">Up to 3</option>
              <option value="4">Up to 4</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor={idFor('radius-mode')}>Round components entered as</label>
            <select
              id={idFor('radius-mode')}
              value={prefs.radiusMode}
              onChange={(e) => editPrefs(latest => ({ ...latest, radiusMode: e.target.value as 'radius' | 'diameter' }))}
            >
              <option value="diameter">Diameter</option>
              <option value="radius">Radius</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor={idFor('stability-unit')}>Stability shown as</label>
            <select
              id={idFor('stability-unit')}
              value={prefs.stabilityUnit ?? 'cal'}
              onChange={(e) => editPrefs(latest => ({
                ...latest,
                stabilityUnit: e.target.value as 'cal' | 'pct' | 'both',
              }))}
            >
              <option value="cal">Calibers</option>
              <option value="pct">% of length</option>
              <option value="both">Both</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor={idFor('markers-3d')}>CG / CP markers in 3D</label>
            <select
              id={idFor('markers-3d')}
              value={prefs.markers3d ?? 'both'}
              onChange={(e) => editPrefs(latest => ({
                ...latest,
                markers3d: e.target.value as 'both' | 'callout' | 'axis' | 'off',
              }))}
            >
              <option value="both">Markers and callout</option>
              <option value="axis">Markers only</option>
              <option value="callout">Callout only</option>
              <option value="off">Off — clean shell</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor={idFor('theme')}>Theme</label>
            <select
              id={idFor('theme')}
              value={prefs.theme}
              onChange={(e) => editPrefs(latest => ({
                ...latest,
                theme: e.target.value as 'light' | 'dark' | 'system',
                themeExplicit: true,
              }))}
            >
              <option value="light">Light</option>
              <option value="dark">Dark</option>
              <option value="system">Follow system</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor={idFor('daylight')}>Daylight mode</label>
            <select
              id={idFor('daylight')}
              value={prefs.daylight ? 'on' : 'off'}
              onChange={(e) => editPrefs(latest => ({ ...latest, daylight: e.target.value === 'on' }))}
            >
              <option value="off">Off</option>
              <option value="on">On — bright sunlight</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor={idFor('tour')}>First-run tour</label>
            <select
              id={idFor('tour')}
              value={prefs.tourOff ? 'off' : 'on'}
              onChange={(e) => {
                // The preference and the tour's "seen" flag were two separate
                // localStorage keys, and this select only ever wrote one of
                // them. So Off looked like it did nothing (the seen flag was
                // already suppressing the tour anyway) and On could never
                // re-show it. The preference now owns both.
                const off = e.target.value === 'off';
                editPrefs(latest => ({ ...latest, tourOff: off }));
                if (off) markTourDone();
                else clearTourDone();
              }}
            >
              <option value="on">On — show once to new visitors</option>
              <option value="off">Off</option>
            </select>
          </div>
        </div>
        <p className="prefs-hint">
          <strong>Displayed decimals</strong> controls resting numeric fields. Small values keep
          at least three significant figures. Focus a field to read up to 12 significant digits
          (exactly what you typed, if you just typed it); changing this setting does not round stored values.
        </p>
        <p className="prefs-hint">
          <strong>Daylight</strong> is the launch-site mode: black on white at maximum
          contrast, with heavier borders, bolder small type, and darker, thicker chart lines,
          so a phone screen stays readable in direct sun. It <strong>overrides the theme
          above</strong> while it&rsquo;s on — a high-contrast <em>dark</em> screen is the
          right answer indoors and the wrong one on the field. Turning it off puts your theme
          back. The <strong>Dark | Light | Daylight</strong> switch in the header sets
          these modes in one tap. <strong>Follow system</strong> is here in Preferences;
          the header shows the current system theme. To leave Daylight from the header,
          choose Dark or Light; that fixes the theme to your choice.
        </p>
        <p className="prefs-hint">
          <strong>CG / CP markers in 3D</strong> controls the two things the 3D view draws on
          top of the rocket: the spheres on the axis, and the floating callout beside the hull
          that repeats them with the stability margin. They are separable because a clean shell
          for a photo and a shell with the numbers are different requests. The
          <strong> ◉ CG/CP</strong> button on the 3D view itself is the same switch, on and off.
        </p>

        <h3 className="prefs-section">Notes and warnings</h3>
        <NoteModeToggle mode={prefs.noteMode} onChange={noteMode => editPrefs(latest => ({ ...latest, noteMode }))} />
        <dl className="notes-mode-help">
          {NOTE_MODES.map(({ value, label, description }) => <div key={value}>
            <dt>{label}</dt><dd>{description}</dd>
          </div>)}
        </dl>
        <h4 ref={mutedNotesHeading} tabIndex={-1}>Muted note types ({prefs.mutedNotes.length})</h4>
        {prefs.mutedNotes.length ? <ul className="notes-muted-list">
          {prefs.mutedNotes.map(({ type }) => <li key={type}>
            <span>{NOTE_TYPES[type].label}</span>
            <button type="button" className="finish-all-btn" aria-label={`Unmute ${NOTE_TYPES[type].label}`} onClick={event => {
              if (document.activeElement === event.currentTarget) mutedNotesHeading.current?.focus();
              editPrefs(latest => ({ ...latest, mutedNotes: latest.mutedNotes.filter(mute => mute.type !== type) }));
            }}>Unmute</button>
          </li>)}
        </ul> : <p className="prefs-hint">None</p>}

        <h3 className="prefs-section">Flight advice</h3>
        <label>
          <input type="checkbox" checked={prefs.impulseBand === true}
            onChange={e => editPrefs(latest => ({ ...latest, impulseBand: e.target.checked }))} />
          {' '}Compare an impulse band after Launch
        </label>
        <p className="download-caption">{IMPULSE_BAND_HELP}</p>
        <label>
          <input type="checkbox" checked={prefs.compareFinishes === true}
            onChange={e => editPrefs(latest => ({ ...latest, compareFinishes: e.target.checked }))} />
          {' '}Compare surface finishes at Launch
        </label>
        <p className="download-caption">{FINISH_COMPARISON_HELP}</p>
        <div className="field-grid">
          {adviceField('maxAirspeedMs', 'Maximum airspeed', 'velocity')}
          {adviceField('maxMach', 'Maximum Mach')}
          {adviceField('armingAltitudeM', 'Electronics arming altitude (AGL)', 'altitude')}
          {adviceField('armingCautionBandM', 'Arming caution band', 'altitude')}
        </div>
        <p className="prefs-hint" id={idFor('advice-help')}>
          Use positive speed and Mach limits, or leave them blank to turn the advice off.
          These are your limits, not a structural rating. The report names
          the flight configuration and keeps the limits used for that flight. The arming band
          extends above your arming altitude; a blank band means zero. With no arming altitude,
          the band is off. The app checks apogee and independently triggered recovery deployments,
          assuming they need your electronics armed. If the rocket does not reach the arming
          altitude, recovery may fail. Reaching it does not prove the electronics armed.
          Advice never blocks Launch.
        </p>

        <h3 className="prefs-section" id={idFor('safety-heading')} tabIndex={-1}>Safety limits</h3>
        <p className="prefs-hint" id={idFor('safety-help')}>
          These change the app's verdicts, not the physics. Each flight records the limits it was judged against.
        </p>
        <div className="field-grid">
          {SAFETY_LIMIT_KEYS.map(key => {
            const { label, unit } = SAFETY_LIMIT_FIELDS[key];
            const symbol = prefs.units.velocity;
            const toSi = (value: number) => safetyLimitFromField(key, value, prefs.units, prefs.fieldPrecision);
            const error = safetyError?.key === key ? safetyError.text : undefined;
            const invalid = !!error && safetyError?.editing === true;
            const errorId = idFor(`${key}-error`);
            return <div className="field" key={key}>
              <label htmlFor={idFor(key)}>{label}{unit === 'velocity' ? <> <UnitChip quantity="velocity" /></>
                : unit === 'cal' ? ' (cal)' : null}</label>
              <NumField id={idFor(key)} allowNegative={unit === 'cal'} step={unit === 'velocity' ? 1 : 0.1}
                value={unit === 'velocity' ? siToUi('velocity', symbol, safety[key]) : safety[key]}
                validate={value => validSafetyLimit(key, toSi(value))}
                invalid={invalid}
                describedBy={[idFor('safety-help'), idFor(`${key}-default`), error && errorId].filter(Boolean).join(' ')}
                onEditEnd={() => setSafetyError(current => current?.key === key ? undefined : current)}
                restore={{ value: safety[key], apply: before => { updateSafety(key, before); } }}
                onCommit={(value, editing) => value !== null && updateSafety(key, toSi(value), editing)} />
              <span className="prefs-hint" id={idFor(`${key}-default`)}>Default {formatSafetyLimit(key, DEFAULT_SAFETY_LIMITS[key], prefs.units)}</span>
              <button type="button" className="file-btn" aria-label={`Reset ${label.toLowerCase()}`}
                disabled={prefs.safetyLimits?.[key] === undefined && !invalid}
                onClick={event => handoffFocusAfterCommit(event.currentTarget,
                  () => updateSafety(key, DEFAULT_SAFETY_LIMITS[key]),
                  () => document.getElementById(idFor(key)))}>Reset</button>
              <p className={error ? 'prefs-hint stability-bad' : 'sr-only'} role="alert" id={errorId}>{error}</p>
            </div>;
          })}
        </div>
        <button type="button" className="file-btn" disabled={!prefs.safetyLimits && !safetyError?.editing}
          onClick={event => handoffFocusAfterCommit(event.currentTarget, () => {
            setSafetyError(undefined);
            editPrefs(latest => ({ ...latest, safetyLimits: undefined }));
          }, () => document.getElementById(idFor('safety-heading')))}>Reset all to defaults</button>

        <h3 className="prefs-section">Aerodynamics</h3>
        {/* ONE pulldown, four explicit choices (2026-08-05c #9 — the separate
            Kbf checkbox next to a "Classic" option read as two things both
            called classic). The select derives from and writes BOTH stored
            prefs (aeroModel + rogersKbf) — no migration needed. */}
        {aeroOverride && aeroOverride !== aeroChoiceOf(prefs) && (
          // Two selects on screen showing different models, with nothing
          // saying why, is the collision the strip switch could most easily
          // have introduced. The strip is session-scoped; this is the durable
          // setting; say so, and offer the one action that resolves it.
          // (Choosing anything below ALSO clears the override — the newer,
          // more deliberate act wins.)
          // ABOVE the durable choice, leading with what flies (D7 §5, X14):
          // otherwise the select reads as naming the model being flown.
          <Note as="p" tier="caution" className="prefs-hint">
            Flying this session: <strong>{AERO_NAME[aeroOverride]}</strong>, chosen on the vitals
            strip for this session only, so it is overriding the setting below. The setting
            below is the durable one and comes back on your next visit.{' '}
            <button className="file-btn" onClick={event => {
              handoffFocusAfterCommit(event.currentTarget, () => setAeroOverride(null), () => document.getElementById(idFor('aero-model')));
            }}>
              Go back to {AERO_NAME[aeroChoiceOf(prefs)]}
            </button>
          </Note>
        )}
        <div className="field">
          <label htmlFor={idFor('aero-model')}>Aerodynamics model</label>
          <select
            id={idFor('aero-model')}
            value={aeroChoiceOf(prefs)}
            onChange={(e) => {
              // Both stored fields from the ONE mapping the strip's override
              // flies through too (PrefsContext.prefsForAeroChoice).
              const choice = e.target.value as AeroChoice;
              editPrefs(latest => ({ ...latest, ...prefsForAeroChoice(choice) }));
              setAeroOverride(null);
            }}
          >
            <option value="eb">{aeroOptionLabel('eb')}</option>
            <option value="kbf">{aeroOptionLabel('kbf', 'the default')}</option>
            <option value="auto">{aeroOptionLabel('auto', `${AERO_NAME.kbf}, switching to the app's supersonic model past Mach 0.9`)}</option>
            <option value="supersonic">{aeroOptionLabel('supersonic', "the app's extended model at all speeds (validated to Mach 4.6)")}</option>
            <option value="hybrid">{aeroOptionLabel('hybrid')}</option>
          </select>
        </div>
        <p className="prefs-hint">
          <strong>Classic Extended Barrowman</strong> is OpenRocket 24.12's Barrowman
          model with three later upstream OpenRocket corrections: bounded fin CP at
          low aspect ratio, including tube fins (#3196/#3262); the transonic fin
          normal-force slope (#3236); and body skin friction using the body diameter
          (#3237). These corrections stay on in every model. Classic switches off the
          optional additions below and stays the closest match for comparison with
          desktop OpenRocket, not an exact one. Results can differ slightly from
          desktop 24.12, most near Mach 1 and on low-aspect-ratio or tube fins. The
          low-aspect-ratio fallback keeps CP bounded and continuous; it does not
          establish measured accuracy. Other differences remain too: the app seeds
          wind turbulence from a fixed number, 42, so the same design always flies the
          same flight, while desktop OpenRocket draws a random seed for each simulation
          and does not save it, so the same design opened there again does not repeat
          its gusts. <strong>{AERO_NAME.kbf}</strong> adds the
          body-in-presence-of-fins lift carryover (NACA&nbsp;1307) that classic Barrowman
          drops — a slightly more aft CP that tracks real flight data
          better, so it's the default. An aft CP RAISES the stability margin shown,
          so it is not the safer answer by itself; it is the closer one. <strong>The app's supersonic model</strong> extends the
          same kernel with corrected supersonic fin lift (2D Busemann level), the exact
          NACA&nbsp;1307 interference, Mach-dependent nose lift, per-shape wave drag with
          physical hypersonic decay, and Van&nbsp;Driest&nbsp;II friction — CP and drag
          then move with Mach the way wind tunnels measure (built from the open
          literature and validated against NASA ARCAS and Basic Finner data to
          Mach&nbsp;4.6). A model applies to the <strong>entire flight</strong>, subsonic
          portions included, so expect stability and apogee to shift when the model
          changes. <strong>Auto</strong> flies {AERO_NAME.kbf} and re-flies the whole flight
          on the supersonic model only when it's projected past Mach&nbsp;0.9. Each
          saved run records which model flew it.
        </p>

        <h3 className="prefs-section">3D printing</h3>
        {/* Setting a printer is what lets the 🖨 STL button check a part
            against it and offer to split an oversized one. Leaving it unset is
            a first-class state: the export then behaves exactly as it did
            before splitting existed. */}
        <div className="field-grid">
          <div className="field">
            <label htmlFor={idFor('printer')}>Printer</label>
            <select
              id={idFor('printer')}
              value={printer
                ? (PRINTER_PRESETS.some((p) => p.id === printer.preset) ? printer.preset : CUSTOM_PRESET)
                : ''}
              onChange={(e) => {
                const id = e.target.value;
                editPrefs(latest => {
                  let next: PrinterPrefs | undefined;
                  if (id === CUSTOM_PRESET) next = { ...(latest.printer ?? CUSTOM_SEED), preset: CUSTOM_PRESET };
                  else if (id !== '') next = printerFromPreset(id, latest.printer) ?? undefined;
                  return { ...latest, printer: next };
                });
              }}
            >
              <option value="">Not set — export parts whole</option>
              {PRINTER_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label} — {p.mm[0]} × {p.mm[1]} × {p.mm[2]} mm
                </option>
              ))}
              <option value={CUSTOM_PRESET}>Custom…</option>
            </select>
          </div>
          {printer && (
            <>
              {axisField('x', 'Bed X')}
              {axisField('y', 'Bed Y')}
              {axisField('z', 'Maximum Z')}
              <div className="field">
                {/* Its aria-label read "Joint clearance" under these words:
                    two copies of one name, already drifted apart. */}
                <label htmlFor={idFor('printer-clearance')}>Joint clearance (per side) <UnitChip quantity="length" /></label>
                <NumField
                  id={idFor('printer-clearance')}
                  value={toUi(printer.clearance)}
                  step={niceStep(toUi(0.00005))}
                  // 0 is not "no clearance", it is two parts that cannot be
                  // assembled; prefs substitutes the 0.15 mm default for it,
                  // which is safe but silent. Refuse it at the keyboard.
                  min={toUi(0.00002)}
                  max={toUi(MAX_PRINTER_DIMENSION_M)}
                  restore={{ value: printer.clearance, apply: clearance => editPrinter(current => ({ ...current, clearance })) }}
                  onCommit={(v) => {
                    if (v !== null) editPrinter(current => ({ ...current, clearance: printerLengthToSi(v) }));
                  }}
                />
              </div>
            </>
          )}
        </div>
        <p className="prefs-hint">
          With a printer set, the <strong>🖨 STL</strong> button on a component measures the
          part against it and says so — and when a part is too tall, it offers to export it
          as numbered segments with a glued spigot instead of one unprintable file. It never
          splits silently: the piece count is in the button and in the file names.
          {' '}<strong>{noticeQuantity('length', printer?.margin ?? DEFAULT_PRINT_MARGIN, lengthSym)}</strong> is kept clear at
          both edges of the bed in X and Y (room for a brim) and at the top of Z (gantry
          clearance) — the part stands on the bed, so nothing comes off the bottom of Z.
          {' '}<strong>Joint clearance</strong> is the gap per side between a spigot and its
          socket. {noticeQuantity('length', DEFAULT_PRINT_CLEARANCE, lengthSym)} suits FDM and 30-minute epoxy.
          Drop it toward {noticeQuantity('length', 0.00005, lengthSym)} only
          if you glue with thin CA, which seizes in a wider gap. Print every segment of a part
          in the <strong>same material on the same printer</strong>: PLA shrinks about 0.3% and
          ASA/ABS 0.6–0.8%, which only cancels out when both halves shrink alike.
        </p>

        <p className="prefs-hint">
          Values are stored in SI internally — switching units never changes your design,
          only how numbers are shown and typed.
        </p>
        <h3 className="prefs-section">Materials</h3>
        <p className="prefs-hint">Named materials saved in this browser for the material selectors.</p>
        <button className="file-btn" type="button" onClick={() => setMaterialsOpen(true)}>My materials…</button>
        {materialsOpen && <MyMaterialsDialog onClose={() => setMaterialsOpen(false)} />}
      </div>
    </div>
  );
}
