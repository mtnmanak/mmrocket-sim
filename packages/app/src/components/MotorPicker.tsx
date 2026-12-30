import { useId, useMemo, useRef, useState } from 'react';
import type { MotorSpec } from '@online-openrocket/engine';
import { MotorBrowser } from './MotorBrowser.js';
import { usePrefs } from '../prefs/PrefsContext.js';
import { useCatalogue } from './useCatalogue.js';
import type { MotorMeta } from '../services/simReport.js';
import { loadCatalogueMotor } from '../services/motorMatch.js';
import { MOTOR_PICK_TIMEOUT, type MotorSelection } from '../services/motorLoad.js';
import { findDbMotor, fitsMount } from '../services/motorDb.js';
import { MOTOR_PICKER_LABEL } from '../services/motorPickerLabel.js';
import { handoffFocus } from './useFocusHandoff.js';
export { MOTOR_PICKER_LABEL } from '../services/motorPickerLabel.js';

/**
 * Motor selection: a short list of common motors for one-click loading, and
 * the full-database browser (filters + sortable table over the bundled
 * thrustcurve.org catalogue, plus .eng/.rse import).
 *
 * The quick picks are ORDINARY CATALOGUE MOTORS, resolved through the same
 * path as everything else — findDbMotor for the entry, fetchMotorSpec for the
 * curve, which the shipped bundle answers with no network. Until 2026-09-05 this
 * dropdown was labelled "Quick picks (built-in, offline)" and served three
 * thrust curves written by hand on the project's first day; those are gone, and
 * there is no second class of motor data left in the app.
 *
 * WHEN THE PICKS ARE OFFERED AT ALL (Eric, 2026-09-21, issues-2026-09-18a item
 * 15). They are the QUICK START's four motors, so they are advice only while
 * the design is still the rocket the Quick Start handed you. The moment it is
 * not — a different airframe, a different name — the list goes and the field
 * becomes a plain readout of the motor on this mount; every motor then comes
 * from the browser, which filters. An A8 offered beside a 50 lb rocket read as
 * a suggestion, and on a safety-adjacent number the app should not be making
 * suggestions it cannot stand behind.
 *
 * AND THEY ARE FILTERED TO THE MOUNT. The D12 is 24 mm; the starter rocket's
 * mount is 18 mm, so one of the four had never fitted the rocket it was offered
 * for. The browser has always refused it there (`classesFittingMount`); this
 * list did not, and `assignMotor` applies no diameter check of its own.
 */

/** Manufacturer + designation + the delay each is normally flown with. */
const QUICK_PICKS: ReadonlyArray<{ mfr: string; des: string; delay: number }> = [
  { mfr: 'Estes', des: 'A8', delay: 3 },
  { mfr: 'Estes', des: 'B6', delay: 4 },
  { mfr: 'Estes', des: 'C6', delay: 5 },
  { mfr: 'Estes', des: 'D12', delay: 5 },
];

const pickLabel = (p: { mfr: string; des: string; delay: number }): string => `${p.mfr} ${p.des}-${p.delay}`;

export function MotorPicker({ mountDiameterMm, boreAssumed, maxMotorLengthM, selectedLabel, onSelect, beginSelection, onQuickPickFailure, quickPickFailure, loadedMotors, showQuickPicks, primaryControlId, recoveryAdviceFor, fileMotorIds, replacementExId, exLibraryMissing }: {
  fileMotorIds?: readonly string[];
  replacementExId?: string;
  exLibraryMissing?: boolean;
  recoveryAdviceFor?: (delay: number, auto: boolean) => string | null;
  mountDiameterMm: number;
  boreAssumed?: boolean;
  /** Mount max motor length (SI m); null = no limit. */
  maxMotorLengthM: number | null;
  selectedLabel: string;
  onSelect: (label: string, spec: MotorSpec, meta: MotorMeta) => void;
  /** App owns the choice across tab remounts and retires it on unload/open. */
  beginSelection?: (label?: string) => MotorSelection;
  onQuickPickFailure?: (text: string) => void;
  quickPickFailure?: string;
  /** Every motor loaded in the design, so a catalogue check can name the ones it changed. */
  loadedMotors?: readonly { label: string; manufacturer?: string; motorId?: string }[];
  /** Offer the Quick Picks at all — false once the design is no longer the
   *  untouched starter rocket (App: `isPristineDefault`). */
  showQuickPicks: boolean;
  /** Id for this picker's primary control — the Quick picks select when it is
   *  offered, otherwise the Browse button — so a caller can focus the control
   *  that CHANGES the motor (Fly's "Change", RES-1c) and never a neighbour
   *  such as the card's Remove button. */
  primaryControlId?: string;
}) {
  const [browsing, setBrowsing] = useState<boolean | string>(false);
  const [loading, setLoading] = useState<string | null>(null);
  const { prefs } = usePrefs();
  const [localProblem, setProblem] = useState<string | null>(null);
  const problem = quickPickFailure ?? localProblem;
  const ownPicksId = useId();
  const browseButton = useRef<HTMLButtonElement>(null);

  // The effective catalogue, so a catalogue-check overlay reaches the picks
  // the same way it reaches the browser.
  const catalogue = useCatalogue();
  /**
   * The picks that FIT this mount, resolved through the SAME lookup `pick`
   * will use (`loadCatalogueMotor` -> `findDbMotor`) — so the diameter filtered
   * on is the diameter of the motor that actually loads, not a second
   * hard-coded copy of it that a catalogue refresh could falsify.
   */
  const picks = useMemo(() => QUICK_PICKS.filter((p) => {
    const db = findDbMotor(p.des, undefined, catalogue, p.mfr);
    return db !== null && (boreAssumed || fitsMount(mountDiameterMm, db, catalogue));
  }), [catalogue, mountDiameterMm, boreAssumed]);
  const offerPicks = showQuickPicks && picks.length > 0;
  const picksId = primaryControlId ?? ownPicksId;

  const current = picks.find((p) => pickLabel(p) === selectedLabel || `${p.des}-${p.delay}` === selectedLabel);

  /**
   * Which choice is the latest (audit 2026-09-22). A quick pick waits on its
   * curve; the browser's pick lands at once. A slow quick-pick load used to
   * resolve AFTER a motor chosen in the browser and overwrite it, moving the
   * mass, CG and stability with nothing on screen to say why. Every choice
   * takes a new number, and a load that comes back under an old one is
   * dropped. (Leaving the card does not: a pick made just before switching
   * tabs is still the user's latest choice.)
   */
  const latest = useRef(0);

  const pick = async (p: { mfr: string; des: string; delay: number }): Promise<void> => {
    const mine = ++latest.current;
    const mayLand: MotorSelection = beginSelection?.(pickLabel(p)) ?? (() => true);
    setProblem(null);
    setLoading(pickLabel(p));
    try {
      const curve = loadCatalogueMotor(p.mfr, p.des, p.delay, { units: prefs.units });
      const m = await (mayLand.ended ? Promise.race([curve, mayLand.ended]) : curve);
      if (m === 'timeout' && mine === latest.current) (onQuickPickFailure ?? setProblem)(MOTOR_PICK_TIMEOUT);
      if (m === 'timeout' || m === 'cancelled') return;
      if (mine !== latest.current || !mayLand()) return;
      if (!m) throw new Error(`${pickLabel(p)} is not in the motor database.`);
      onSelect(m.label, m.spec, m.meta);
    } catch (e) {
      if (mine === latest.current && mayLand()) (onQuickPickFailure ?? setProblem)(e instanceof Error ? e.message : String(e));
    } finally {
      mayLand.settled?.();
      if (mine === latest.current) setLoading(null);
    }
  };

  /** The browser's pick: the latest choice, so it retires any quick pick still loading. */
  const selectFromBrowser = (label: string, spec: MotorSpec, meta: MotorMeta) => {
    latest.current++;
    setLoading(null);
    setProblem(null);
    onSelect(label, spec, meta);
  };

  return (
    <div>
      <div className="field">
        {/* The words on screen name the select (audit 2026-09-30): it carried
            its own aria-label, "Quick picks", beside a label tied to nothing.
            Over the readout there is no control to name, so "Motor" is a
            caption there, not a label. */}
        {offerPicks
          ? <label htmlFor={picksId}>Quick picks</label>
          : <span className="field-caption">Motor</span>}
        {offerPicks ? (
          <select
            id={picksId}
            value={current ? pickLabel(current) : ''}
            disabled={loading !== null}
            onChange={(e) => {
              const p = picks.find((q) => pickLabel(q) === e.target.value);
              if (!p) return;
              handoffFocus(e.currentTarget, browseButton.current);
              void pick(p);
            }}
          >
            {!current && (
              <option value="">
                {selectedLabel ? `${selectedLabel} (from database)` : '— no motor —'}
              </option>
            )}
            {picks.map((p) => (
              <option key={pickLabel(p)} value={pickLabel(p)}>
                {loading === pickLabel(p) ? `${pickLabel(p)} — loading…` : pickLabel(p)}
              </option>
            ))}
          </select>
        ) : (
          // NOT simply dropping the field: that dropdown's placeholder option
          // is the only place this mount card names the motor it is flying, so
          // hiding the block would strip the motor's name off every card.
          <p className="motor-db-meta" style={{ margin: 0 }}>{selectedLabel || '— no motor —'}</p>
        )}
      </div>
      {/* Always mounted (audit 2026-09-22): an alert inserted with its text
          already in place is announced unreliably. Outside .field, whose flex
          gap would space even the empty region. */}
      <div className="motor-picker-alert" role="alert">
        {problem && <p className="print-note print-note-warn">{problem}</p>}
      </div>
      <button
        ref={browseButton}
        id={offerPicks ? undefined : primaryControlId}
        className="file-btn"
        style={{ marginTop: 8, width: '100%' }}
        title="Full thrustcurve.org database, plus import of your own EX/research motors from RASP (.eng), RockSim (.rse) or .txt motor files — single files or a whole folder"
        onClick={() => setBrowsing(true)}
      >
        🔎 {MOTOR_PICKER_LABEL}
      </button>
      {replacementExId && <p className="motor-db-meta">
        Using the mounted motor definition. The library has a different definition.{' '}
        <button className="file-btn" onClick={() => setBrowsing(replacementExId)}>Replace with library definition</button>
      </p>}
      {exLibraryMissing && <p className="motor-db-meta">Using the mounted motor definition. Its library entry is unavailable.</p>}
      {browsing && (
        <MotorBrowser
          beginSelection={beginSelection}
          initialExId={typeof browsing === 'string' ? browsing : undefined}
          fileMotorIds={replacementExId ? fileMotorIds?.filter(id => id !== replacementExId) : fileMotorIds}
          mountDiameterMm={mountDiameterMm}
          boreAssumed={boreAssumed}
          maxMotorLengthM={maxMotorLengthM}
          onSelect={selectFromBrowser}
          onClose={() => setBrowsing(false)}
          loadedMotors={loadedMotors}
          recoveryAdviceFor={recoveryAdviceFor}
        />
      )}
    </div>
  );
}
