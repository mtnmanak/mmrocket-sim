import { Note } from './Note.js';
import { ReloadPageButton } from './ReloadPageButton.js';
import { useEffect, useId, useState, useSyncExternalStore } from 'react';
import { usePrefs } from '../prefs/PrefsContext.js';
import { noticeQuantity, fmtSi, niceStep, siToUi, uiToSi } from '../prefs/units.js';
import { nozzleForMotorId, publishedNozzleCasingMismatch, type NozzleEntry } from '../services/nozzleDb.js';
import { noteField } from '../services/noteField.js';
import { equivalentExitDiameterM, mountedNozzleExit, motorNozzleKey } from '../services/nozzleFollow.js';
import { exMotorRevision, subscribeExMotors } from '../services/exMotors.js';
import { NumField, type NumFieldTransaction } from './NumField.js';
import { UnitChip } from './UnitChip.js';
import { handoffFocusAfterCommit } from './useFocusHandoff.js';
import { MAX_DIMENSION_M } from '../tree/schema.js';
import { useCatalogue } from './useCatalogue.js';

/**
 * A stage's nozzle exit diameter, with the automatic flight value and provenance.
 *
 * WHY IT MOVED HERE (Eric, 2026-09-08b): "where is the field to input the nozzle
 * exit diameter? In v0.120, I can no longer find it. I thought we were going to
 * put it on the Motors and Launch page". It had not been removed — it is a
 * STAGE property and lived in the Property Panel, reachable only by selecting
 * the stage in the component tree. But the number belongs to the MOTOR, which is
 * why he went looking for it beside the motor, so it is now here as well.
 *
 * WHY IT SHOWS PROVENANCE (his §6(a) ruling the same day): "it should be
 * automatic with provenance." The exit area is not decoration — since v0.119 it
 * buys thrust as the air thins — and it was a field the user had to know about
 * and then fill from a drawing they had to go and find.
 *
 * B-9 (2026-11-19) keeps automatic exits out of the stored design:
 *
 *  1. Field EMPTY -> show the published flight value and its source without
 *     writing it. withFlownNozzles resolves the value for each flight.
 *  2. THE MOTORS CHANGED -> clear the previous motor's typed value to blank.
 *     The new motor's published exit is automatic. Eric's earlier ruling,
 *     2026-09-13: "the info is per motor, not per rocket ... if a user inputs a
 *     number into that field and then changes the motor, that field would have
 *     to change as well since the value they input was for the previous motor".
 *     THAT DECISION IS NOT MADE HERE — App owns it, because only App can tell a
 *     motor change from a file being opened. See `services/nozzleFollow.ts`.
 *  3. Field has a value that DISAGREES with the published figure and the motors
 *     have not changed under it -> do NOT overwrite. Show both numbers and
 *     offer a one-click return to automatic. That is the file-import case, where
 *     the database earns its keep: a tester's file gave the N1000W a 2.737 in
 *     exit where AeroTech's drawing says 1.750 — 2.4x the area.
 *  4. If a blank field has a mix of usable and missing exits, name the
 *     missing motor. If a typed value was cleared, say what it belonged to.
 *
 * Provenance is DERIVED, never stored: the entry is looked up fresh and
 * compared with the field. So it survives a `.ork` round-trip without a new
 * key, and it cannot go stale against a rebuilt database — which a stored
 * "filled from AeroTech" flag would, silently, the first time a drawing was
 * re-read.
 */
type NozzleFieldMotor = { motorId: string; count: number; label?: string; statedNozzleExitM?: number };
type NozzleFieldEntry = NozzleEntry & { fromDesignFile?: true };
const TRIPOLI = 'Tripoli Motor Testing';

function nozzleSources(entry: NozzleEntry): string {
  if (entry.exitSource === 'measured') return ` ${entry.drawings[0] || entry.exitFrom || 'Measured from the hardware'}.`;
  const exit = entry.exitFrom ? ` Exit source: ${entry.exitFrom}.` : '';
  const assembly = entry.drawings[0] ? ` Nozzle assembly: ${entry.drawings[0]}.` : '';
  return exit + assembly;
}

export function NozzleField({
  stageName, exitDiameterM, motors: firingMotors, unlitMotors = [], motorLabel, clearedFor, onCommit,
  parallel = false, inputId: givenId, nozzleFor = nozzleForMotorId, numericEdit,
}: {
  stageName: string;
  /** A stable id for the input (`cfg-nozzle-<stageId>`), so Design's read-only line can focus it. */
  inputId?: string;
  parallel?: boolean;
  /** The stage's current value (m), or null when the field is empty. */
  exitDiameterM: number | null;
  /**
   * Motors that can ignite in this stage, with their cluster counts. The field is
   * the stage's SINGLE EQUIVALENT nozzle (exit areas summed, `schema.ts`), so
   * the count is load-bearing and not decoration: four 29 mm motors are twice
   * the equivalent diameter of one.
   */
  motors: readonly NozzleFieldMotor[];
  /** Installed motors that receive a share of a typed exit but cannot ignite. */
  unlitMotors?: readonly NozzleFieldMotor[];
  /** What to call the motor in the provenance line. */
  motorLabel: string | null;
  /**
   * Set by App when it has just cleared this stage's value because the motors
   * changed and the new ones publish nothing. Names what the value belonged to,
   * so the user is told rather than left to notice.
   */
  clearedFor?: { previousLabel: string; previousM: number } | null;
  /** `oneShot`: a button chose the value, so it is an edit of its own and not part of the typing before it. */
  onCommit: (m: number | null, oneShot?: boolean, editing?: boolean) => void;
  numericEdit?: NumFieldTransaction;
  nozzleFor?: typeof nozzleForMotorId;
}) {
  const { prefs } = usePrefs();
  const sym = prefs.units.motorDimensions;
  const generatedId = useId();
  const inputId = givenId ?? generatedId;
  const hasUnlitMotors = unlitMotors.length > 0;
  const useAutomatic = exitDiameterM === null;
  const motors = !useAutomatic && hasUnlitMotors ? [...firingMotors, ...unlitMotors] : firingMotors;
  const catalogue = useCatalogue();
  /** Null entries are settled misses. Undefined entries are failed lookups. */
  const [lookup, setLookup] = useState<{ key: string; catalogue: typeof catalogue;
    entries: (NozzleFieldEntry | null | undefined)[]; unavailable: boolean } | null>(null);

  // A library write need not render the parent (audit 2026-10-11, S3c-2).
  useSyncExternalStore(subscribeExMotors, exMotorRevision);
  const key = `${useAutomatic ? 'auto' : 'typed'}:${motors.map(m => `${motorNozzleKey(m.motorId)}@${m.statedNozzleExitM ?? ''}x${m.count}`).join(',')}`;
  useEffect(() => {
    let live = true;
    void (async () => {
      // THE DATA CAN FAIL TO ARRIVE (audit 2026-09-30). nozzles.json is a lazy
      // chunk of its own: offline before the service worker had cached it, or
      // in a tab older than the deploy that replaced it, the import rejects.
      // With no catch here that rejection went nowhere — main.tsx's handler
      // paints only into an EMPTY root — and the field waited for an answer
      // that never came: no fill, no disagreement, no provenance, no word why.
      const results = await Promise.allSettled(motors.map(async (m): Promise<NozzleFieldEntry | null> => {
        const stated = mountedNozzleExit(m, () => undefined);
        if (stated !== undefined) return {
          motorId: m.motorId, designation: m.label ?? '', manufacturer: '',
          exitDiameterM: stated, confidence: 'high', drawings: [], fromDesignFile: true,
        };
        return m.motorId ? nozzleFor(m.motorId) : null;
      }));
      // A settled miss already rules out the sum, even if another lookup fails.
      const knownMissing = results.some(result => result.status === 'fulfilled' && result.value === null);
      const failure = results.find(result => result.status === 'rejected');
      if (failure) console.error('The nozzle data could not be loaded:', failure.reason);
      const entries = results.map(result => result.status === 'fulfilled' ? result.value : undefined);
      if (live) setLookup({ key, catalogue, entries, unavailable: !!failure && !knownMissing });
    })();
    return () => { live = false; };
    // `motors` is a fresh array each render; `key` is its stable content.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key IS motors
  }, [key, nozzleFor, catalogue]);

  const settled = lookup?.key === key && lookup.catalogue === catalogue ? lookup : null;
  const entries = settled?.entries ?? null;
  const unavailable = settled?.unavailable ?? false;
  const mismatchedCasing = entries !== null && motors.some((m, i) => entries[i] === null
    && !!m.motorId && publishedNozzleCasingMismatch(m.motorId, catalogue));
  // A mismatched casing has a notice of its own.
  const missingExits = useAutomatic && entries?.some(entry => entry != null) ? [...new Set(motors.flatMap((motor, i) =>
    entries[i] === null && !(motor.motorId && publishedNozzleCasingMismatch(motor.motorId, catalogue)) ? [noteField(motor.label ?? (motors.length === 1 ? motorLabel ?? 'this motor' : `Motor ${i + 1}`))] : []))] : [];

  // The stage's equivalent nozzle: null when it has no motors, or when any
  // motor in it has no published figure (a partial sum is short by whatever it
  // could not see, and a number quietly too small is worse than a blank).
  const published = entries === null ? null : equivalentExitDiameterM(
    motors.map((m, i) => ({ count: m.count, exitDiameterM: entries[i]?.exitDiameterM ?? null })),
  );
  const automatic = entries === null ? null : equivalentExitDiameterM(
    firingMotors.map((m, i) => ({ count: m.count, exitDiameterM: entries[i]?.exitDiameterM ?? null })),
  );
  // Single-source attribution; mixed loadouts list every contributing source.
  const entry = entries?.find((e): e is NozzleFieldEntry => e != null) ?? null;
  const clustered = motors.length > 1 || motors.some((m) => m.count > 1);
  const mixed = new Set(motors.map(m => JSON.stringify([m.motorId, m.statedNozzleExitM]))).size > 1;

  const ui = (m: number) => noticeQuantity('motorDimensions', m, prefs.units);
  // 0.05 mm: finer than any drawing states, coarse enough that a unit
  // round-trip through the display never reads as a disagreement.
  const differs = published !== null && exitDiameterM !== null && exitDiameterM > 0
    && Math.abs(published - exitDiameterM) > 0.00005;
  const matches = published !== null && (exitDiameterM === null || exitDiameterM > 0 && !differs);
  const maker = entry?.manufacturer ?? 'The manufacturer';
  // An EX motor's exit comes out of the .rse the USER imported, not out of a
  // manufacturer's drawing, and the panel must not dress one as the other:
  // "Klima's published figure" for a number somebody typed into their own
  // motor file is exactly the unfollowable provenance this line exists to
  // prevent (2026-09-21).
  const fromFile = entry?.fromImportedFile === true;
  const measured = entry?.exitSource === 'measured';
  const tripoli = entry?.exitSource === 'tripoli-sheet';
  const tripoliCredit = mixed
    ? entries?.some(source => source?.exitSource === 'tripoli-sheet') ? `including ${TRIPOLI} data` : null
    : tripoli ? `from ${TRIPOLI}` : null;
  const automaticTripoli = automatic !== null
    && entries?.slice(0, firingMotors.length).some(source => source?.exitSource === 'tripoli-sheet');
  const fromDesignFile = entry?.fromDesignFile === true;
  const usesMotorSources = mixed || measured;
  const statedFor = entry?.designation || motorLabel;
  const measuredMotor = measured && entry ? noteField(motorLabel || entry.designation) : '';

  return (
    <div style={{ marginTop: 8 }}>
      <div className="field">
        {/* htmlFor, or the label's control is the unit chip's <select> — its
            first labelable descendant — and clicking the words focused that
            instead of the box (audit 2026-09-22). */}
        <label htmlFor={inputId}>
          Nozzle exit diameter <UnitChip quantity="motorDimensions" />
        </label>
        <NumField
          {...numericEdit}
          id={inputId}
          describedBy={`${inputId}-help`}
          ariaLabel={`Nozzle exit diameter for ${stageName} (${sym})`}
          value={exitDiameterM === null ? undefined : siToUi('motorDimensions', sym, exitDiameterM)}
          // Half a millimetre's worth in the display unit. A fixed 0.5 was half
          // an INCH in inches — 12.7 mm a click on a 4.8 mm exit (audit 2026-09-22).
          step={niceStep(siToUi('motorDimensions', sym, 0.0005))}
          min={0}
          max={siToUi('motorDimensions', sym, MAX_DIMENSION_M)}
          clampToMax
          nullable
          autoValue={automatic === null ? undefined : siToUi('motorDimensions', sym, automatic)}
          placeholder={published !== null ? fmtSi('motorDimensions', sym, published) : 'automatic'}
          restore={{ value: exitDiameterM, apply: before => onCommit(before) }}
          onCommit={(v, editing) => {
            const metres = v === null ? null : uiToSi('motorDimensions', sym, v);
            return editing && numericEdit ? onCommit(metres, false, true) : onCommit(metres);
          }}
        />
      </div>
      <p className="comp-stats" id={`${inputId}-help`} style={{ margin: '3px 0 0' }}>
        {parallel && 'For ONE strap-on. If it carries several motors, enter the diameter of one nozzle with their combined exit area. The app accounts for the number of strap-ons. '}
        Blank means automatic. Enter 0 to switch off; 0 stays off when motors change.
        {' '}This value controls pressure thrust and power-on base drag under Rogers Kbf, Auto, Supersonic and Hybrid.
        {hasUnlitMotors && ' A typed exit applies to all installed motors, including motors that cannot ignite. Automatic uses only motors that can ignite.'}
        {hasUnlitMotors && firingMotors.length === 0 && ' No installed motor is set to ignite in this stage.'}
      </p>
      {exitDiameterM === 0 && <p className="comp-stats" data-nozzle="off">Nozzle effects are off.</p>}
      {exitDiameterM == null && mismatchedCasing && <Note as="p" tier="caution">The catalogue casing size changed. The nozzle exit on file for the earlier casing is unavailable for automatic thrust correction. Check your hardware and enter its exit diameter here.</Note>}
      {mixed && published !== null && entries && (
        <ul className="comp-stats" data-nozzle="sources">
          {entries.map((source, i) => source && <li key={i}>
            {noteField(motors[i]?.label ?? `Motor ${i + 1}`)}: {motors[i]?.count} × {ui(source.exitDiameterM)}
            {source.exitSource === 'tripoli-sheet' ? ` from ${TRIPOLI}`
              : ` — ${source.fromDesignFile ? 'stated in the design file' : source.fromImportedFile
                ? 'imported motor file' : source.exitSource === 'measured' ? 'nozzle measurement' : source.manufacturer}`}
            {source.nozzlePartNo ? `, nozzle ${source.nozzlePartNo}` : ''}
            {'.'}{nozzleSources(source)}
            {source.confidence !== 'high' && ' Read at lower confidence.'}
            {source.note && ` ${source.note}`}
            {source.customExitNote && ` ${source.customExitNote}`}
          </li>)}
        </ul>
      )}
      {matches && entry && (
        <p className="comp-stats" style={{ margin: '3px 0 0' }} data-nozzle="published">
          {exitDiameterM === null && 'Automatic: '}{ui(published)}{tripoliCredit ? '. ' : ' — '}
          {clustered ? tripoliCredit ? `Equivalent exit ${tripoliCredit}`
            : `equivalent exit from ${usesMotorSources ? 'the motor sources' : fromDesignFile ? 'the design file' : fromFile ? 'the imported motor file' : `${maker} data`}` : fromDesignFile
            ? `stated in the design file${statedFor ? ` for “${noteField(statedFor)}”` : ''}` : fromFile
            ? `from the motor file you imported${motorLabel ? ` for ${noteField(motorLabel)}` : ''}`
            : measured ? `a measurement of the nozzle itself for ${measuredMotor}, not a published figure`
              : `${tripoli ? `From ${TRIPOLI}` : entry.exitSource === 'assembly-drawing' ? `read from ${maker}\u2019s drawing` : `${maker}\u2019s published figure`}${motorLabel ? ` for ${noteField(motorLabel)}` : ''}`}
          {!mixed && entry.nozzlePartNo ? `, nozzle ${entry.nozzlePartNo}` : ''}.
          {clustered && !mixed && ` One motor's exit: ${ui(entry.exitDiameterM)}.`}
          {clustered && ` Exit areas summed over the ${motors.reduce((n, m) => n + m.count, 0)} ${hasUnlitMotors ? exitDiameterM === null ? 'motors that can ignite' : 'installed motors' : 'motors'} ${parallel ? 'in one strap-on' : 'in this stage'}.`}
          {!mixed && entry.confidence !== 'high' && ' Read at lower confidence.'}
          {!mixed && nozzleSources(entry)}
        </p>
      )}
      {differs && entry && (
        <p className="field-caution" style={{ margin: '3px 0 0' }} data-nozzle="disagrees">
          <strong>This design says {ui(exitDiameterM)}{tripoliCredit ? '. ' : '; '}
            {clustered ? `${tripoliCredit ? 'The' : 'the'} equivalent ${tripoliCredit ?? 'from the motor sources'} is ${ui(published)}` : fromDesignFile ? `the design file states ${ui(published)}` : fromFile
            ? `the motor file you imported says ${ui(published)}`
            : measured ? `a measurement of the nozzle says ${ui(published)}` : tripoli ? `${TRIPOLI} lists ${ui(published)}` : `${maker} publish ${ui(published)}`}</strong>
          {!mixed && motorLabel ? ` for ${noteField(motorLabel)}` : ''}
          {!mixed && entry.nozzlePartNo ? ` (nozzle ${entry.nozzlePartNo})` : ''}.
          {firingMotors.length > 0 && ' Under Rogers Kbf, Auto, Supersonic and Hybrid, the exit area affects base drag and the pressure correction. That correction can raise thrust below standard sea-level pressure or lower it above, so the difference can change apogee.'}
          {' '}Yours is kept until you change the motor.
          {' '}
          {/* Credited the way the sentence above credits it: the button used to
              say "Use Klima's" for a figure from the user's own .rse while the
              sentence said the file (audit 2026-09-22). */}
          <button className="file-btn" style={{ marginLeft: 4 }}
            onClick={event => {
              handoffFocusAfterCommit(event.currentTarget, () => onCommit(null, true), () => document.getElementById(inputId));
            }}>
            {tripoliCredit && !hasUnlitMotors ? `Use ${clustered ? 'equivalent ' : ''}${ui(published)} ${tripoliCredit}`
              : hasUnlitMotors ? `Use automatic${automatic === null ? '' : ` (${ui(automatic)})`}${automaticTripoli ? ` with ${TRIPOLI} data` : ''}`
              : `Use ${clustered ? 'equivalent' : measured ? 'measured' : fromDesignFile ? "the design file's" : `${fromFile ? 'the file' : maker}’s`} ${ui(published)}`}
          </button>
        </p>
      )}
      <Note tier={exitDiameterM === null && published === null && (clearedFor != null || unavailable || missingExits.length) ? 'caution' : 'information'}>
      {clearedFor && exitDiameterM === null && published === null && (
        <p className="field-caution" style={{ margin: '3px 0 0' }} data-nozzle="cleared">
          <strong>Cleared — the {ui(clearedFor.previousM)} here was for {clearedFor.previousLabel}.</strong>
          {' '}
          {motors.length === 0
            ? (hasUnlitMotors ? 'No motor is set to fire in this stage, so the nozzle has no effect.'
              : 'No motor is loaded in this stage, so there is no nozzle.')
            // Said below when the look-up failed, or with the name of the motor.
            : !unavailable && !missingExits.length
              ? `${motors.length > 1 ? 'A usable exit diameter is missing for at least one loaded motor' : `No usable exit diameter for ${noteField(motorLabel ?? 'this motor')}`}. Type one if you have measured it — blank means the pressure-thrust term and the power-on base-drag reduction are both off for this stage.`
              : null}
        </p>
      )}
      {missingExits.length > 0 && <p className="field-caution" data-nozzle="missing-exit">
        No usable exit diameter for {missingExits[0]}{missingExits.length > 1 && ` and ${missingExits.length - 1} more`}.
        {' '}With the field blank, the stage gets no pressure-thrust term or power-on base-drag reduction.
        {' '}Enter the total exit for the stage if you have measured it.
      </p>}
      {/* Not on a stage switched OFF: nothing is filled or checked there anyway.
          The reload is the cure, as for the lazy dialogs (LazyDialog.tsx): it
          fetches the current build's chunk, or the service worker's copy. */}
      {unavailable && exitDiameterM !== 0 && (
        <p className="field-caution" style={{ margin: '3px 0 0' }} data-nozzle="unavailable">
          <strong>The nozzle data could not be loaded</strong>, so the app cannot look up a published exit for this motor.
          This field also cannot check a typed value against it.
          {exitDiameterM === null && ' Blank means the pressure-thrust term and the power-on base-drag reduction are both off for this stage.'}
          {' '}The connection may have dropped, or the app may have been updated since this page loaded.
          {' '}Save this tab&rsquo;s design as an .ork file before reloading: another tab may have replaced the shared autosave, and reloading can lose this tab&rsquo;s design.
          {' '}
          <ReloadPageButton />
        </p>
      )}
      </Note>
      {!mixed && entry?.note && published !== null && (
        <p className="comp-stats" style={{ margin: '3px 0 0' }} data-nozzle="alternatives">
          {entry.note}
        </p>
      )}
      {/* The manufacturer's own caution about this figure — Loki's 76 mm
          custom exits today. Eric's ruling (b), 2026-09-13: show it under the
          field and nowhere else, because "since these are custom built nozzles,
          the user will definitely know they are using a non-standard exit
          diameter and will know to update that field. The average user may not
          even know what the exit diameter is or why it should be changed."
          Shown whenever the stage HAS a published figure, filled or not, since
          the point is that the figure may not describe the part in the case. */}
      {!mixed && entry?.customExitNote && published !== null && (
        <p className="comp-stats" style={{ margin: '3px 0 0' }} data-nozzle="custom-exit">
          {entry.customExitNote} If yours was machined out, type its exit diameter in this field.
        </p>
      )}
    </div>
  );
}
