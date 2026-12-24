import { DEFAULT_SAFETY_LIMITS, effectiveSafetyLimits, formatSafetyLimit, formatSafetySpeedBand, invalidRecordedSafetyLimits, recordedSafetyLimits, type SafetyLimits } from '../services/safetyLimits.js';
import { recordedConfiguration, runConfigurationHeading, runConfigurationLabel, runStatus } from '../services/runConfiguration.js';
import { batchLoadoutText, candidateDelayText, flownLoadoutText, missingLaunchLoadoutDelayText, motorCountScope, multipleRecordedDelayMounts, PER_MOUNT_OPTIMA_UNAVAILABLE, reportedLaunchMotor, runMotorName, separatelyScopedMotorMetadata, unavailableBatchDelayText } from '../services/batchLoadout.js';
import { validDelayResolution } from '../services/autoDelaySolver.js';
import { guideExitValueLabel } from '../services/guideExitValues.js';
import type { DesignMatchKey } from '../services/simReport.js';
import { deploymentRole, openingPolicy, runComparisonKeys } from '../services/simReport.js';
import { normalizeFlightAdvisories } from '../prefs/flightAdvisories.js';
import { Note } from './Note.js';
import { WarningCode } from './WarningCode.js';
import { MountDelayReport } from './MountDelayReport.js';
import { railNeededLine } from '../services/railNeeded.js';
import { FlightLoadStats } from './FlightLoadStats.js';
import { LOAD_WINDOW } from '../services/flightLoads.js';
import { MACH_AUTO_THRESHOLD, MACH_BARROWMAN_MARGIN_THRESHOLD } from '../services/machProbe.js';
import { PAD_GUST_SETTING_LABEL, windProfileSummary } from '../services/windProfile.js';
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { usePrefs } from '../prefs/PrefsContext.js';
import { noticeQuantity, fmtAltitude, fmtSi } from '../prefs/units.js';
import { clickable } from './clickable.js';
import { Modal } from './Modal.js';
import { UnitChip } from './UnitChip.js';
import {
  launchGuideExplanation, aeroModelLabel, branchEndingText, deploymentVerdict, openingVerdict, descentVerdict, formatRunLabel, formatRunStability, formatRunWhen, formatRunWhenProse, describeRunChanges,
  ROLL_RATE_MEANINGFUL_RAD_S, missedDeploymentWithUnavailableSpeed, runLabelText, runHasCaution, runHasDanger, runSafetyLimitsDisclosure, runStoppedEarly,
  isStabilityCaution, runStabilityState, WIND_BLOWS_TOWARD_DEG,
  SHARED_RECOVERY_NAME, STORED_DEPLOYMENT_SPEED_LABEL, type DeploymentReport, type DeploymentVerdict, type SimRun,
} from '../services/simReport.js';
import { clearRuns, deleteRun, restoreRun, runsToCsv, runsToTable, type RunReportPatch } from '../services/simStore.js';
import { flightNotes } from '../services/flightNotes.js';
import { NotesBlock } from './NotesBlock.js';
import { previousNotes } from '../services/noteArrangement.js';
import type { WarningAckControls } from './WarningNotes.js';
import { CSV_BOM, downloadBlob, stampedName } from '../services/fileName.js';
import { tableToXlsx, XLSX_MIME } from '../services/xlsx.js';
import { noteText } from '../services/noteField.js';
import { DEFAULT_RUN_COLUMNS, RUN_SUMMARY_COLUMNS, summaryCell, summaryUnitSuffix } from '../services/runSummaryColumns.js';
import { STABILITY_CLASS, STABILITY_GLYPH, STABILITY_WORD } from './stabilityWording.js';
import { BAROMETRIC_ALTITUDE_HELP, BAROMETRIC_ALTITUDE_LABEL } from '../services/barometricAltitude.js';
import type { ImpulseBand } from '../services/impulseBand.js';
import { finishComparisonText, type FinishComparison } from '../services/finishComparison.js';
import { windReserveLimits, windReserveHelp, windReserveText, windReserveUsesKbf } from '../services/windAngleReserve.js';

/**
 * Detailed launch report (the full attribute list from the owner's flight-day
 * workflow) + the stored-run history with CSV export for motor comparison.
 */

function speedCheckLimit(limit: string, operator: '≤' | '≥'): string {
  return /^[<>]/.test(limit) ? `limit ${limit.replaceAll('<', 'under ').replaceAll('>', 'over ')}` : `${operator} ${limit}`;
}

function Row({ label, value, quantity, unit, bad, warn, good }: {
  label: string;
  value: string;
  quantity?: Parameters<typeof UnitChip>[0]['quantity'];
  unit?: string;
  bad?: boolean;
  /** Caution styling (yellow) — used when `bad` is false. */
  warn?: boolean;
  good?: boolean;
}) {
  return (
    <tr>
      <td className="simdet-label">{label}</td>
      <td className={bad ? 'stability-bad' : warn ? 'stability-warn' : good ? 'stability-good' : undefined}>
        {value}
        {quantity ? <> <UnitChip quantity={quantity} /></> : unit ? ` ${unit}` : ''}
      </td>
    </tr>
  );
}

const s = (v: number | null, digits = 2) =>
  v === null || !Number.isFinite(v) ? '—' : v.toFixed(digits);

/**
 * The drag coefficient a recovery device actually flew.
 *
 * A vented canopy shows both figures — "2.13 (2.2 less a 375 mm vent)" — because
 * the design panel holds the manufacturer's 2.2 and the kernel is handed the
 * scaled value, and a reader comparing the two should see why they differ
 * rather than suspect the app of losing their number.
 *
 * Runs stored before v0.099 carry no coefficient; they show "—" rather than a
 * guess. "No coefficient" there means NO KEY — the row predates the fields, so
 * `cd`, `cdNominal` and `spillHoleDiameter` are undefined, not null, and the
 * finite checks below cover absent and malformed values. An `=== null` guard let an
 * absent `cd` through to `.toFixed` and took the whole app down on a click in
 * Saved simulations (audit 2026-09-22).
 *
 * FOUR CASES, since 2026-09-21:
 *   typed, unvented    `2.20`
 *   typed, vented      `1.44 (1.50 less a 122 mm vent)`
 *   untyped, unvented  `0.80 (auto)`                      — was `—`
 *   untyped, vented    `0.77 (0.80 auto, less a 122 mm vent)`
 * A canopy with nothing typed flies the kernel's automatic 0.80, and this
 * column showed nothing at all for it — while the landing verdict beside it
 * rested on that very number. "auto" is the word the entry field already uses
 * (`schema.ts`), so the column and the field say the same thing. A streamer's
 * automatic coefficient comes from its strip length and material density.
 */
function flownCd(d: DeploymentReport, lengthUnit: string): string {
  if (!Number.isFinite(d.cd)) return d.cdUnavailableReason === 'shared-name' ? `Unavailable (${SHARED_RECOVERY_NAME})` : '—';
  const flown = s(d.cd);
  const vented = Number.isFinite(d.spillHoleDiameter) && d.spillHoleDiameter! > 0
    && Number.isFinite(d.cdNominal) && Math.abs(d.cdNominal! - d.cd!) > 1e-9;
  if (!vented) return d.cdAutomatic ? `${flown} (auto)` : flown;
  const nominal = d.cdAutomatic ? `${d.cdNominal!.toFixed(2)} auto,` : `${d.cdNominal!.toFixed(2)}`;
  const diameter = d.spillHoleDiameter!;
  const vent = lengthUnit === 'mm' ? `${fmtSi('length', lengthUnit, diameter, 3)} mm`
    : noticeQuantity('length', diameter, lengthUnit, { parenthesized: true });
  return `${flown} (${nominal} less a ${vent} vent)`;
}

const unavailableVerdict = { text: 'Checks unavailable', bad: false, warn: false };

function verdict(v: DeploymentVerdict): { text: string; bad: boolean; warn?: boolean } {
  if (v === 'caution') return { text: '△ CAUTION', bad: false, warn: true };
  return v === null ? { text: '—', bad: false } : v
    ? { text: '✓ yes', bad: false }
    : { text: '⚠ NO', bad: true };
}

/**
 * 8-point compass name for a bearing (° clockwise from north), for the landing
 * bearing. Not openMeteo.ts's 16-point compassPoint on purpose: a landing
 * bearing is a direction to walk out to, given to the nearest 45°, where the
 * weather dialog names a wind direction to the nearest 22.5°, as weather
 * sources do. So 331° reads "NW" here and "NNW" there (SimResults.test.tsx).
 */
function compassPoint8(deg: number): string {
  const pts = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return pts[Math.round(((deg % 360) + 360) % 360 / 45) % 8]!;
}

/**
 * The stored launch report. Every number here comes from the SimRun, which is
 * what run history persists; `hasSeries` says whether this flight's raw time
 * series also exist in memory, and only changes where the report POINTS for
 * the per-timestep download — the buttons themselves live beside the plots
 * they produce (see FlightCharts).
 */
/**
 * The deployment table — ONE definition, rendered for the main flight and for
 * each booster branch.
 *
 * There were two near-identical copies of this (about 50 lines each, eight
 * `<th>`s, the same `flownCd` cell and the same openingOk/descentOk classes),
 * and they had already drifted: the main table said "drogue descent too fast"
 * where the booster copy said "descent too fast". Nothing else differed, which
 * is exactly how the next fix would have missed one of them too
 * (2026-09-08 audit).
 *
 * The surviving wording is the SPECIFIC one. A deployment that is not the
 * landing device is a drogue on a booster branch just as much as on the main
 * flight, and "drogue descent too fast" says which chute to look at.
 */
function DeploymentRoleNote({ deployments, safety }: { deployments: readonly DeploymentReport[]; safety: Partial<SafetyLimits> }) {
  const { prefs } = usePrefs();
  if (safety.maxDeploymentVelocity === undefined || safety.warnDeploymentVelocity === undefined) return null;
  const [preferred, upper] = formatSafetySpeedBand('maxDeploymentVelocity', 'warnDeploymentVelocity',
    safety.maxDeploymentVelocity, safety.warnDeploymentVelocity, prefs.units);
  const custom = safety.maxDeploymentVelocity !== DEFAULT_SAFETY_LIMITS.maxDeploymentVelocity
    || safety.warnDeploymentVelocity !== DEFAULT_SAFETY_LIMITS.warnDeploymentVelocity;
  const preferredIsBound = preferred.startsWith('<');
  const upperIsBound = upper.startsWith('<');
  const preferredLimit = preferredIsBound ? 'the preferred limit' : preferred;
  const upperLimit = upperIsBound ? 'the caution ceiling' : upper;
  return <p className="simdet-comments">
    {deployments.map(d => `${d.device}: ${openingPolicy(deploymentRole(d), effectiveSafetyLimits(safety)).expectation}`).join(' ')}{' '}
    {custom ? 'Your preferred opening speed' : 'Preferred opening speed'} {preferredIsBound ? `limit is ${preferred.replaceAll('<', 'under ')}` : `≤${preferred}`};{' '}
    Caution above {preferredLimit} through {upperLimit}, Danger above {upperLimit}.{upperIsBound && ` The caution ceiling is ${upper.replaceAll('<', 'under ')}.`}{' '}
    {custom ? 'These are your advice limits, not recovery hardware ratings.' : <>These are the app&rsquo;s advice limits, not recovery hardware ratings.</>}{' '}
    A simulator opening-speed flag, when recorded, remains separate and visible above with its measured speed.
  </p>;
}

function DeploymentTable({ deployments, alt, vel, safety }: {
  safety: Partial<SafetyLimits>;
  deployments: readonly DeploymentReport[];
  alt: string;
  vel: string;
}) {
  const { prefs } = usePrefs();
  return (
    <table className="motor-table">
      <thead>
        <tr>
          <th scope="col">Recovery device</th>
          <th scope="col">Deploys at</th>
          <th scope="col">Altitude (<UnitChip quantity="altitude" />)</th>
          <th scope="col">Opens at (<UnitChip quantity="velocity" />)</th>
          {/* The coefficient the descent verdict rests on. Naming the device
              without it made two landing-rate reports (2026-09-03) take a round
              trip each to answer "which Cd did that run use?" — a question the
              page should answer itself. */}
          <th scope="col">Flown at Cd</th>
          {/* VERTICAL from v0.100. It used to be the speed over the ground,
              which carries the wind drift — so a windy day made every correctly
              sized main read as landing too fast. */}
          <th scope="col">Descent after (<UnitChip quantity="velocity" />)</th>
          <th scope="col">Over ground (<UnitChip quantity="velocity" />)</th>
          <th scope="col">Verdict</th>
        </tr>
      </thead>
      <tbody>
        {deployments.map((d, i) => {
          const problems: string[] = [];
          const opening = openingVerdict(d.velocityAtDeployment, deploymentRole(d), safety);
          const descent = descentVerdict(d, safety);
          const unavailable = safety.maxDeploymentVelocity === undefined || safety.warnDeploymentVelocity === undefined
            || (d.isLanding ? safety.maxLandingRate === undefined
              : safety.maxDrogueDescentRate === undefined || safety.warnDrogueDescentRate === undefined);
          if (opening === false) problems.push('hard opening');
          if (opening === 'caution') problems.push('fast opening — watch for a zippered tube');
          if (descent === 'caution') problems.push('drogue descent above preferred speed');
          if (descent === false) {
            problems.push(d.isLanding ? 'landing too fast' : 'drogue descent too fast');
          }
          return (
            <tr key={i}>
              <td data-recovery-role={deploymentRole(d)}>{d.device}{d.isLanding ? ' (landing)' : ''}</td>
              <td>{Number.isFinite(d.time) ? `${d.time.toFixed(1)} s` : '—'}</td>
              <td>{typeof d.altitude !== 'number' || !Number.isFinite(d.altitude) ? '\u2014' : fmtSi('altitude', alt, d.altitude)}</td>
              <td className={opening === false ? 'stability-bad' : opening === 'caution' ? 'stability-warn' : undefined}>
                {typeof d.velocityAtDeployment !== 'number' || !Number.isFinite(d.velocityAtDeployment) ? '\u2014' : fmtSi('velocity', vel, Math.abs(d.velocityAtDeployment))}
              </td>
              <td>{flownCd(d, prefs.units.length)}</td>
              <td className={descent === false ? 'stability-bad' : descent === 'caution' ? 'stability-warn' : undefined}>
                {typeof d.descentRate !== 'number' || !Number.isFinite(d.descentRate) ? '\u2014' : fmtSi('velocity', vel, d.descentRate)}
              </td>
              <td>{typeof d.groundSpeed !== 'number' || !Number.isFinite(d.groundSpeed) ? '\u2014' : fmtSi('velocity', vel, d.groundSpeed)}</td>
              <td className={opening === false || descent === false ? 'stability-bad' : opening === 'caution' || descent === 'caution' ? 'stability-warn' : opening === true && descent === true ? 'stability-good' : undefined}>
                {problems.length ? `${opening === false || descent === false ? '\u26a0' : '\u25b3'} ${problems.join(', ')}` : opening === true && descent === true ? '\u2713 ok' : unavailable ? 'Checks unavailable' : '\u2014 not measured'}
                {unavailable && problems.length > 0 && ' · Checks unavailable'}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function SimRunDetails({ run, hasSeries, changedSince, mountOrder, impulseBand, finishComparison, windReservePending, warningAck, previousFlight }: {
  run: SimRun;
  impulseBand?: ImpulseBand | 'pending' | null;
  finishComparison?: FinishComparison;
  windReservePending?: boolean;
  warningAck?: WarningAckControls;
  previousFlight?: SimRun;
  mountOrder?: readonly string[];
  hasSeries?: boolean;
  /**
   * What has changed since this run was flown: `[]` when it still describes the
   * design as it stands, a list when it does not, `null`/absent when it cannot
   * be told. The report must carry its own provenance — it is the panel people
   * screenshot and forward, and until v0.101 it showed no date at all.
   */
  changedSince?: string[] | null;
}) {
  const { prefs } = usePrefs();
  const flightNoteData = flightNotes(run, prefs.units);
  const [open, setOpen] = useState(false);
  const alt = prefs.units.altitude;
  const altitude = (value: number | null) => value === null ? 'Unavailable' : `${fmtAltitude(alt, value)} ${alt}`;
  const vel = prefs.units.velocity;
  const len = prefs.units.length;
  const mass = prefs.units.mass;
  const acc = prefs.units.acceleration;
  const stoppedEarly = runStoppedEarly(run);
  const launchStability = runStabilityState(run);
  const scopedMetadata = separatelyScopedMotorMetadata(run);
  const unavailableDelay = unavailableBatchDelayText(run) ?? missingLaunchLoadoutDelayText(run);
  const validDelays = validDelayResolution(run.delayResolution);
  const invalidDelays = !validDelays && run.delayResolution !== undefined;
  const missedDeployment = missedDeploymentWithUnavailableSpeed(run);
  const visibleCheck = <T,>(value: T): T | null => stoppedEarly
    && value !== false && value !== 'caution' && value !== 'under' && value !== 'over' && value !== 'short-ok' ? null : value;
  const safeDeployment = visibleCheck(deploymentVerdict(run));
  const motorScope = motorCountScope(run);
  const reportedMotor = open ? reportedLaunchMotor(run) : '';
  const motorMetadataLabel = (label: string) => scopedMetadata && !reportedMotor
    ? `${label} (reported motor)` : label;
  const safety = recordedSafetyLimits(run.safetyLimits);
  const invalid = invalidRecordedSafetyLimits(run.safetyLimits);
  const safetyDisclosure = runSafetyLimitsDisclosure(run, prefs.units);
  const limits = normalizeFlightAdvisories(run.advisoryLimits, { recorded: true });
  const limitQuantity = (kind: 'velocity' | 'altitude', value: number) =>
    noticeQuantity(kind, value, prefs.units, { digits: 3, otherDigits: 3, grouped: true });
  const rodLimit = safety.minRodExitVelocity;
  const railLine = rodLimit === undefined ? null
    : railNeededLine(run.railProfile, rodLimit, len, vel, run.launchGuideReason,
      formatSafetyLimit('minRodExitVelocity', rodLimit, prefs.units));

  return (
    <div className="panel" style={{ marginTop: 10 }}>
      <div className="panel-head">
        <h2 style={{ flex: 1 }}>
          Launch report — {formatRunLabel(run)}
          {run.aeroModel === 'classic' && Number.isFinite(run.maxMach) && run.maxMach > MACH_AUTO_THRESHOLD && (
            <span className="chart-model-limit simdet-model-limit">
              {' '}— {aeroModelLabel(run.aeroModel, run.rogersKbf)} model,
              {' '}approximate past Mach {MACH_AUTO_THRESHOLD} (flown to Mach {run.maxMach.toFixed(2)})
              {run.maxMach > MACH_BARROWMAN_MARGIN_THRESHOLD
                ? '; may show too little stability margin above about Mach 2' : ''}
            </span>
          )}
        </h2>
        {/* The report's own provenance, in its header, because this panel is
            what gets screenshotted and forwarded — and a report with no date on
            it cannot be told from a fresh one. */}
        <span className={changedSince && changedSince.length > 0 ? 'simdet-when simdet-when-stale' : 'simdet-when'}>
          Flown {formatRunWhenProse(run.when)}
          {changedSince == null ? '' : changedSince.length === 0
            ? ' · matches the design as it stands'
            : ` · ${describeRunChanges(changedSince)}`}
        </span>
        {/* aria-expanded (audit 2026-09-22): it opens and closes a section,
            and said so to nobody. */}
        <button className="file-btn file-btn-ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Hide details' : 'Show all details'}
        </button>
      </div>
      <p className="comp-stats">{runConfigurationHeading(run, prefs.units.altitude)}</p>
      {typeof run.barometricApogeeM === 'number' && Number.isFinite(run.barometricApogeeM) && (
        <p className="comp-stats" title={BAROMETRIC_ALTITUDE_HELP}>
          Geometric apogee <strong>{altitude(run.maxAltitude)}</strong>
          {' · '}{BAROMETRIC_ALTITUDE_LABEL} <strong>{altitude(run.barometricApogeeM)}</strong>
        </p>
      )}
      {windReservePending && <p className="comp-stats">Computing the wind-angle reserve…</p>}
      {run.windAngleReserve && <>
        <p className="comp-stats">{windReserveText(run.windAngleReserve, prefs.units)} {windReserveLimits(prefs.units)}</p>
        <details className="comp-stats">
          <summary>About the wind-angle reserve</summary>
          <p>{windReserveHelp(windReserveUsesKbf(run), run)}</p>
        </details>
      </>}
      {finishComparison && <p className="comp-stats">{finishComparisonText(finishComparison, alt)}</p>}
      <div role="status">{impulseBand !== undefined && <p className="comp-stats">
        Impulse band{' '}
        {impulseBand === 'pending' ? 'calculating…' : impulseBand === null ? 'unavailable' : <>
          ({impulseBand.percentages.map(p => `±${p}%`).join(' / ')}) ·
          {' '}Lower thrust <strong>{altitude(impulseBand.lowerThrustApogeeM)}</strong> ·
          {' '}Higher thrust <strong>{altitude(impulseBand.higherThrustApogeeM)}</strong>
        </>}
      </p>}</div>
      {Array.isArray(run.flownCurves) && run.flownCurves.map((curve, i) => (
        <p className="comp-stats" key={i}>
          Flown curve for {noteText(curve.motor)} ({noteText(curve.mount)}){' '}
          <strong>{s(curve.impulseNs, 2)} N·s</strong>
          {curve.catalogueRatio === null ? ' · catalogue total unavailable'
            : ` · ${s(curve.catalogueRatio * 100, 1)}% of catalogue total (${s(curve.catalogueImpulseNs, 2)} N·s)`}
          {' · '}{noteText(curve.source)}
          {curve.missingPublishedExit === true && <> · No published nozzle exit</>}
        </p>
      ))}
      {run.unweighed === 'pad' && <p className="comp-stats">Unweighed pad mass. Apogee changed by 0.4–0.6% per 1% of mass in comparison flights.</p>}
      {run.unweighed === 'airframe' && <p className="comp-stats">Unweighed airframe in Measured mass &amp; CG. This flight used a weighed pad mass.</p>}
      {/* The pair of raw flight-data buttons used to sit in this header. They
          vanished exactly when a user went hunting for them — selecting a
          saved run nulled the result they were gated on — leaving only the
          Saved-simulations XLSX, which produces the run table, not flight
          data. A pointer stays behind, and says the true thing in each case. */}
      <p className="download-caption">
        {run.importedSummary
          ? 'This is a summary saved in the file. The original flight data series is not in it and cannot be recovered from this summary. Pressing Launch re-flies the design on the current settings and produces a new flight.'
          : hasSeries
          ? 'Raw per-timestep flight data downloads under Flight plots, below.'
          : 'Re-fly this design to download its raw flight data — time series aren’t saved with run history.'}
      </p>
      {unavailableDelay ? <p className="simdet-delay">{unavailableDelay}</p>
        : validDelays ? <MountDelayReport resolution={run.delayResolution} run={run} mountOrder={mountOrder} />
        : invalidDelays ? <p className="simdet-delay">Per-mount delays unavailable because the saved record is invalid or incomplete.</p> : null}
      {!unavailableDelay && !validDelays && (Number.isFinite(run.optimumDelayS) || Number.isFinite(run.recommendedDelayS)) && (
        <p className="simdet-delay">
          Legacy summary{Number.isFinite(run.optimumDelayS) && <> optimum <strong>{s(run.optimumDelayS, 1)} s</strong></>}
          {Number.isFinite(run.recommendedDelayS) && (
            <> · recommended (drill to fit) <strong>{run.recommendedDelayS} s</strong></>
          )}
          {' '}· flown with{' '}
          <strong>
            {Number.isFinite(run.delayS) ? `${run.delayS} s`
              : run.delayS === Infinity ? 'plugged (no ejection charge)' : 'unknown delay'}
          </strong>
          {(invalidDelays || multipleRecordedDelayMounts(run)) && <> · {PER_MOUNT_OPTIMA_UNAVAILABLE}</>}
        </p>
      )}
      {limits && <p className="simdet-comments">
        Limits used for this flight ({noteText(run.flightConfig ?? 'Working settings')}):{' '}
        {[
          limits.maxAirspeedMs !== undefined ? `maximum airspeed ${limitQuantity('velocity', limits.maxAirspeedMs)}` : null,
          limits.maxMach !== undefined ? `maximum Mach ${limits.maxMach}` : null,
          limits.armingAltitudeM !== undefined ? `arming ${limitQuantity('altitude', limits.armingAltitudeM)} AGL, caution band ${limitQuantity('altitude', limits.armingCautionBandM ?? 0)}` : null,
          limits.armingAltitudeM === undefined && limits.armingCautionBandM !== undefined ? `arming band ${limitQuantity('altitude', limits.armingCautionBandM)} (off without an arming altitude)` : null,
        ].filter(Boolean).join('; ')}. Your limits are not a structural rating or proof that electronics armed.
      </p>}
      {safetyDisclosure && <p className="simdet-comments">{safetyDisclosure}</p>}
      <NotesBlock flight={run.id} surface="results" controls={run.importedSummary ? undefined : warningAck} readOnly={run.importedSummary}
        previous={!run.importedSummary && previousFlight ? previousNotes(previousFlight, prefs.units, run) : undefined}
        levelsKnown={flightNoteData.levelsKnown} notes={[
          ...flightNoteData.warnings.map(w => ({
            ...w, label: [w.label, w.detail].filter(Boolean).join(' '), className: 'simdet-comments',
            content: <>{w.label}{w.detail && <span> — {w.detail}</span>}<WarningCode code={w.code} safety={safety} /></>,
          })),
          ...flightNoteData.comments.map(c => ({
            ...c, label: c.text,
            className: c.level === 'warning' ? 'simdet-comments stability-bad' : c.level === 'caution' ? 'simdet-comments stability-warn' : 'simdet-comments',
            content: <>{c.level === 'warning' ? '⚠ ' : c.level === 'caution' ? '△ ' : ''}{c.text}</>,
          })),
        ]} />
      {(run.deployments ?? []).length > 0 && (
        <div className="motor-table-wrap" style={{ marginTop: 8 }} tabIndex={0} role="region" aria-label="Recovery deployments">
          <DeploymentTable safety={safety} deployments={run.deployments ?? []} alt={alt} vel={vel} />
          <DeploymentRoleNote safety={safety} deployments={run.deployments ?? []} />
        </div>
      )}
      {(run.branches ?? []).map((b, i) => {
        const landBad = safety.maxLandingRate !== undefined && b.safeLandingRate === false;
        const ending = branchEndingText(b);
        return (
          <div key={`${run.id}-branch-${i}`} style={{ marginTop: 10 }}>
            <p style={{ margin: '4px 0', fontWeight: 600 }}>
              {b.name}{b.motorLabel ? ` (${b.motorLabel})` : ''} — separate flight:
              {' '}apogee {b.apogee === null ? '—' : fmtSi('altitude', alt, b.apogee)} <UnitChip quantity="altitude" />
              {ending ? ` · ${ending}` : <> · lands at{' '}<span className={landBad ? 'stability-bad' : undefined}>
                {b.landingRate === null ? '—' : fmtSi('velocity', vel, b.landingRate)} <UnitChip quantity="velocity" />
              </span></>}
              {b.recoveryMass != null && (
                <>{' '}· recovery weight {fmtSi('mass', mass, b.recoveryMass)} <UnitChip quantity="mass" /></>
              )}
              {b.deployments.length === 0 && !(b.flightEnd === 'airborne' && b.recoveryFitted) && (
                <span className="simdet-comments"> · {b.recoveryFitted
                  ? b.flightEnd === 'ground-separation' ? 'recovery device never opened before touchdown' : 'recovery device never opened'
                  : 'no recovery device'}{b.tumbles ? ' (tumbles)' : ''}</span>
              )}
            </p>
            {b.deployments.length > 0 && (
              <div className="motor-table-wrap" tabIndex={0} role="region" aria-label={`${b.name} recovery deployments`}>
                <DeploymentTable safety={safety} deployments={b.deployments} alt={alt} vel={vel} />
                <DeploymentRoleNote safety={safety} deployments={b.deployments} />
              </div>
            )}
          </div>
        );
      })}
      {open && (
        <div className="simdet-grid">
          <FlightLoadStats run={run} />
          <div>
          <h3>Flight</h3>
          <table className="fin-table">
            <tbody>
              <Row label="Max altitude" value={fmtSi('altitude', alt, run.maxAltitude)} quantity="altitude" />
              <Row label="Max velocity" value={fmtSi('velocity', vel, run.maxVelocity)} quantity="velocity" />
              <Row label="Max Mach" value={s(run.maxMach, 3)} />
              <Row label="Max acceleration" value={fmtSi('acceleration', acc, run.maxAcceleration)} quantity="acceleration" />
              {/* Most rockets don't roll — below the noise floor the row is
                  omitted rather than showing a meaningless 0.000. r/s matches
                  the desktop's UNITS_ROLL default; °/s rides along because
                  flyers think in degrees. */}
              {Number.isFinite(run.maxRollRateRadS) && run.maxRollRateRadS != null && run.maxRollRateRadS > ROLL_RATE_MEANINGFUL_RAD_S && (
                <Row label="Max roll rate"
                  value={`${(run.maxRollRateRadS / (2 * Math.PI)).toFixed(2)} r/s (${Math.round((run.maxRollRateRadS * 180) / Math.PI)}°/s)`
                    + (run.cantedFins === true ? ' — rough estimate for canted fins, which can be off by a factor of two or more' : '')} />
              )}
              {run.guidedLengthM != null && run.enteredRodLengthM != null && <tr>
                <td className="simdet-label">Guided length</td>
                <td>{fmtSi('length', len, run.guidedLengthM)} <UnitChip quantity="length" />
                  {' of '}{fmtSi('length', len, run.enteredRodLengthM)} <UnitChip quantity="length" />
                  {run.launchGuideReason && <> — {launchGuideExplanation(run.launchGuideReason, run.launchGuideIgnoredButtons)}</>}
                </td>
              </tr>}
              <Row label="Time to launch guide exit" value={s(run.timeToRodDeparture, 3)} unit="s" />
              <Row label="Time to burnout" value={s(run.timeToBurnout)} unit="s" />
              <Row label="Time to apogee" value={s(run.timeToApogee)} unit="s" />
              <Row label="Total flight time" value={s(run.totalFlightTime, 1)} unit="s" />
              <Row label="Aero model" value={aeroModelLabel(run.aeroModel, run.rogersKbf)} />
              {run.aeroModel === 'hybrid' && run.hybridBand && (
                <Row label="Hybrid blend band" value={`Mach ${run.hybridBand[0]}–${run.hybridBand[1]}`} />
              )}
              <Row label="Execution time" value={Number.isFinite(run.execMs) ? `${Math.round(run.execMs)} ms` : '—'} />
            </tbody>
          </table>
          </div>
          <div>
          <h3>Launch &amp; recovery</h3>
          <table className="fin-table">
            <tbody>
              <Row label="Velocity at launch guide exit"
                value={run.rodExitVelocity === null ? '—' : fmtSi('velocity', vel, run.rodExitVelocity)}
                quantity="velocity" bad={rodLimit !== undefined && run.safeLiftoffSpeed === false} />
              {railLine && <Row label="Rail needed" value={railLine} />}
              <Row label="Thrust : weight at departure" value={run.thrustToWeightAtRod === null ? '—' : `${s(run.thrustToWeightAtRod, 1)} : 1`}
                bad={safety.minThrustToWeight !== undefined && run.safeThrustToWeight === false} />
              <Row label="Launch mass"
                value={run.launchMass === null ? '—' : fmtSi('mass', mass, run.launchMass)} quantity="mass" />
              {/* "After", not "at": on a staged flight it is read once the last
                  burnout, separation and first deployment are past — the FIRST
                  burnout is the booster's (audit 2026-09-22, simReport). */}
              <Row label="Recovery weight (after burnout)"
                value={run.burnoutMass == null ? '—' : fmtSi('mass', mass, run.burnoutMass)} quantity="mass" />
              {/* The cause, printed beside the effect: this is why the CP below
                  sits forward of the Design tab's. At zero wind they agree. */}
              <Row label={run.guidedLengthM === 0 ? 'Angle of attack at unguided departure' : 'Angle of attack at first CP sample'}
                value={run.rodExitAoa == null || !Number.isFinite(run.rodExitAoa) ? '—' : fmtSi('angle', prefs.units.angle, run.rodExitAoa, prefs.units.angle === '°' ? 1 : 3)} quantity="angle" />
              <Row label={guideExitValueLabel(run, 'cg')}
                value={run.launchCG === null ? '—' : fmtSi('length', len, run.launchCG, 3)} quantity="length" />
              <Row label={guideExitValueLabel(run, 'cp')}
                value={run.launchCP === null ? '—' : fmtSi('length', len, run.launchCP, 3)} quantity="length" />
              {(() => {
                const m = formatRunStability(run, prefs.stabilityUnit, launchStability);
                return (
                  <Row label={guideExitValueLabel(run, 'stability')} value={m.value} unit={m.unit}
                    bad={launchStability === 'under'} warn={isStabilityCaution(launchStability)} />
                );
              })()}
              {(run.deployments ?? []).length === 0 && (
                <>
                  <Row label="Altitude at deployment"
                    value={run.altitudeAtDeployment === null ? '—' : fmtSi('altitude', alt, run.altitudeAtDeployment)}
                    quantity="altitude" />
                  <Row label={run.importedSummary ? STORED_DEPLOYMENT_SPEED_LABEL : 'Velocity at deployment'}
                    value={typeof run.velocityAtDeployment !== 'number' || !Number.isFinite(run.velocityAtDeployment) ? '—' : fmtSi('velocity', vel, Math.abs(run.velocityAtDeployment))}
                    quantity="velocity" bad={!run.importedSummary && openingVerdict(run.velocityAtDeployment, undefined, safety) === false}
                    warn={!run.importedSummary && openingVerdict(run.velocityAtDeployment, undefined, safety) === 'caution'} />
                </>
              )}
              <Row label="Landing descent rate"
                value={run.landingRate != null ? fmtSi('velocity', vel, run.landingRate)
                  // Pre-landingRate stored runs fall back to groundHitVelocity —
                  // guard it: landingRate is null exactly when it was non-finite.
                  : !run.importedSummary && Number.isFinite(run.groundHitVelocity) ? fmtSi('velocity', vel, run.groundHitVelocity)
                  : '—'}
                quantity="velocity" bad={safety.maxLandingRate !== undefined && run.safeLandingRate === false} />
              {run.importedSummary && (
                <Row label="Ground-hit speed" value={fmtSi('velocity', vel, run.groundHitVelocity)} quantity="velocity" />
              )}
              {run.landingDistanceM != null && (
                <Row label="Landing distance from pad"
                  value={fmtSi('distance', prefs.units.distance, run.landingDistanceM)} quantity="distance" />
              )}
              {/* A corrupt stored bearing is unavailable, not NaN degrees (audit 2026-10-11, S3b-3). */}
              {run.landingDistanceM != null && run.landingBearingDeg != null && Number.isFinite(run.landingBearingDeg) && (
                // Compass bearing (0° = north). The kernel's wind is a fixed
                // east wind (the rocket drifts toward 270°), so a windy
                // flight's drift reads "downwind" when it lands on that side.
                <Row label="Landing bearing"
                  value={`${Math.round(run.landingBearingDeg)}° (${compassPoint8(run.landingBearingDeg)}${
                    typeof run.windAvg === 'number' && Number.isFinite(run.windAvg) && run.windAvg > 0
                      && Math.abs(((run.landingBearingDeg - WIND_BLOWS_TOWARD_DEG) % 360 + 540) % 360 - 180) <= 45
                      ? ', downwind' : ''})`} />
              )}
            </tbody>
          </table>
          </div>
          <div>
          <h3>Checks &amp; motor</h3>
          <table className="fin-table">
            <tbody>
              <Row label={rodLimit !== undefined && rodLimit !== DEFAULT_SAFETY_LIMITS.minRodExitVelocity
                ? `Lift-off speed OK (${speedCheckLimit(formatSafetyLimit('minRodExitVelocity', rodLimit, prefs.units, true), '≥')})` : 'Lift-off speed OK'} {...(() => { const v = safety.minRodExitVelocity === undefined ? unavailableVerdict : verdict(visibleCheck(run.safeLiftoffSpeed)); return { value: v.text, bad: v.bad }; })()} />
              <Row label="Thrust : weight OK" {...(() => { const v = safety.minThrustToWeight === undefined ? unavailableVerdict : verdict(visibleCheck(run.safeThrustToWeight)); return { value: v.text, bad: v.bad }; })()} />
              <Row label="Safe deployment" good={safeDeployment === true} {...(() => {
                const v = missedDeployment ? { text: missedDeployment, bad: false, warn: true }
                  : invalid.has('maxDeploymentVelocity') ? unavailableVerdict : verdict(safeDeployment);
                return { value: v.text, bad: v.bad, warn: v.warn };
              })()} />
              <Row label={safety.maxLandingRate === undefined ? 'Landing rate OK' : `Landing rate OK (${speedCheckLimit(formatSafetyLimit('maxLandingRate', safety.maxLandingRate, prefs.units, true), '≤')})`} {...(() => { const v = safety.maxLandingRate === undefined ? unavailableVerdict : verdict(visibleCheck(run.safeLandingRate ?? null)); return { value: v.text, bad: v.bad }; })()} />
              <Row label="Static margin" {...(() => {
                const st = visibleCheck(launchStability);
                return st === null ? { value: invalid.has('minStaticMargin') ? unavailableVerdict.text : '—' } : {
                  value: `${STABILITY_GLYPH[st]} ${STABILITY_WORD[st]}${st === 'over' ? ' (caution)' : ''}`,
                  bad: st === 'under', warn: isStabilityCaution(st),
                };
              })()} />
              <Row label="Weathercocking" value={run.weathercockRisk ?? '—'}
                bad={run.weathercockRisk === 'high'} />
              <Row label="Winds aloft" value={run.windLevels?.length ? windProfileSummary(run.windLevels, alt) : run.importedSummary ? '—' : "Surface wind only"} />
              <Row label="Wind average" value={fmtSi('windspeed', prefs.units.windspeed, run.windAvg)} quantity="windspeed" />
              <Row label={PAD_GUST_SETTING_LABEL} value={fmtSi('windspeed', prefs.units.windspeed, run.windSigma ?? NaN)} quantity="windspeed" />
              {/* The air this run flew, as the Launch panel's readout showed it at
                  launch (SimRun.densityAltitudeM). Stored runs are untrusted
                  JSON and older ones lack the field: no number, no row. */}
              {typeof run.densityAltitudeM === 'number' && Number.isFinite(run.densityAltitudeM) && (
                <Row label="Density altitude" value={fmtAltitude(prefs.units.altitude, run.densityAltitudeM)}
                  quantity="altitude" />
              )}
              {reportedMotor && <Row label="Reported motor" value={reportedMotor} />}
              <Row label={motorMetadataLabel('Motor diameter')} value={Number.isFinite(run.motorDiameterMm) ? noticeQuantity('motorDimensions', run.motorDiameterMm! / 1000, prefs.units) : '—'} />
              <Row label={motorMetadataLabel('Manufacturer')} value={run.manufacturer || '—'} />
              <Row label={motorMetadataLabel('Motor type')} value={run.motorType || '—'} />
              <Row label={motorMetadataLabel('Propellant')} value={run.propellant || '—'} />
              <Row label={motorMetadataLabel('Motor case')} value={run.motorCase || '—'} />
              <Row label="Motors" value={run.importedSummary || !Number.isFinite(run.motorCount === undefined ? 1 : run.motorCount) ? '—'
                : `${run.motorCount ?? 1} ${motorScope === 'scope unknown' ? '(scope unknown)'
                  : motorScope === 'candidate group' ? 'in candidate group' : motorScope}`} />
            </tbody>
          </table>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * The history's Motor cell: `<manufacturer> <motor>`, unless the motor already
 * names its makers. A Batch Simulate combination puts the manufacturer in
 * every leg of its label since audit 2026-09-22 ("3× AeroTech H128W + 3×
 * Cesaroni H255-14A"), and its `manufacturer` is those makers joined with "+",
 * so the prefix printed every maker twice. A combination stored before then
 * ("3× H128W + 3× H255-14A") names none of them and keeps its prefix.
 * @internal Exported for services/batchSweep.test.ts; no other module imports it.
 */
export function historyMotorLabel(r: Pick<SimRun, 'manufacturer' | 'motor' | 'motorDisplayName' | 'motorConfig' | 'batch' | 'batchMounts' | 'delayResolution' | 'completeMotorCount' | 'batchLoadoutUnavailable'>): string {
  const frozen = flownLoadoutText(r);
  if (frozen) return frozen;
  // A run with no motor reads as the run label does (formatRunLabel): "Unknown
  // motor", with its maker when one is recorded (owner ruling 113-10(a)).
  const motor = runLabelText(runMotorName(r));
  if (!motor) {
    const maker = runLabelText(r.manufacturer);
    return maker ? `Unknown motor (${maker})` : 'Unknown motor';
  }
  if (!r.manufacturer) return motor;
  const named = (r.motorConfig ?? '').startsWith('mixed')
    && r.manufacturer.split('+').every((m) => motor.includes(`${m} `));
  return named ? motor : `${r.manufacturer} ${motor}`.trim();
}

export interface SimHistoryHandle {
  patchUndoReport: (id: string, patch: RunReportPatch) => void;
}

export function SimHistory({
  runs, onRunsChange, onSelect, selectedId, historyRef,
  canShowCharts, onShowCharts, reflyingId, flightRunning, hasChartsFor, designName, documentGeneration, provenance = null,
}: {
  provenance?: DesignMatchKey | null;
  runs: SimRun[];
  historyRef?: Ref<SimHistoryHandle>;
  onRunsChange: (runs: SimRun[]) => void;
  /** Click a row to load that run into the launch report. */
  onSelect?: (run: SimRun) => void;
  selectedId?: string | null;
  /**
   * Whether this run's plots can be recovered by re-flying the current
   * design. False when the design, motor or conditions have moved on — a run
   * whose numbers we could no longer reproduce must not offer to try.
   */
  canShowCharts?: (run: SimRun) => boolean;
  /** Re-fly this run for its series. Must not add a row to the history. */
  onShowCharts?: (run: SimRun, keyboardButton?: HTMLButtonElement) => void;
  /** Run currently being re-flown, if any. */
  reflyingId?: string | null;
  /**
   * A Launch is flying the engine handle a re-fly would use. Every 📈 Charts
   * waits for it: a Launch yields between its auto-delay probes, and a re-fly
   * in one of those yields handed the handle back on the current model
   * mid-Launch (audit 2026-09-30).
   */
  flightRunning?: boolean;
  /** Whether this run's series are already in memory (so no button is needed). */
  hasChartsFor?: (run: SimRun) => boolean;
  /** Invalidates pending export feedback when the active design is renamed. */
  designName?: string;
  documentGeneration?: number;
}) {
  const { prefs, editPrefs } = usePrefs();
  const [open, setOpen] = useState(false);
  const columnIds = prefs.runColumns ?? DEFAULT_RUN_COLUMNS;
  const columns = columnIds.flatMap(id => {
    const column = RUN_SUMMARY_COLUMNS.find(c => c.id === id);
    return column ? [column] : [];
  });
  /*
   * NOTHING GOES ON ONE STRAY CLICK (audit 2026-09-22, WCAG 3.3.4). "Clear all"
   * removed up to 500 saved runs — the comparison history, and the flights a
   * later Save .ork writes into the file — with no question and no way back,
   * one tab stop past the XLSX button; each row's ✕ was just as final. Clear
   * all now asks, with the count. A ✕ still acts at once — a question on every
   * row would be the always-firing prompt people learn to click through — and
   * offers Undo instead, one level deep.
   */
  const [confirmClear, setConfirmClear] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const exportSequence = useRef({ value: 0 });
  const hasRuns = runs.length > 0;
  useLayoutEffect(() => {
    const sequence = exportSequence.current;
    setExportError(null);
    return () => { sequence.value++; };
  }, [designName, documentGeneration, hasRuns]);
  // No provenance work while collapsed, and no repeat comparisons for unrelated renders.
  const statuses = useMemo(() => open
    ? new Map(runs.map(run => [run, runStatus(run, provenance)])) : null, [open, runs, provenance]);
  const [undo, setUndo] = useState<{ run: SimRun; beforeId: string | null } | null>(null);
  useImperativeHandle(historyRef, () => ({
    patchUndoReport: (id, patch) => setUndo(entry => entry?.run.id === id
      ? { ...entry, run: { ...entry.run, ...patch } } : entry),
  }), []);
  const undoRef = useRef<HTMLButtonElement>(null);
  const historyToggle = useRef<HTMLButtonElement>(null);
  const emptyHistory = useRef<HTMLDivElement>(null);
  const restoreUndoFocus = useRef(false);
  useLayoutEffect(() => {
    if (restoreUndoFocus.current) (historyToggle.current ?? emptyHistory.current)?.focus();
    restoreUndoFocus.current = false;
  });
  // The ✕ that had the focus went with its row; Undo takes it.
  const undoId = undo?.run.id;
  useEffect(() => { if (undoId !== undefined) undoRef.current?.focus(); }, [undoId]);
  if (runs.length === 0 && undo === null) return <div ref={emptyHistory} tabIndex={-1}
    role="region" aria-label="Saved simulations" className="sr-only">No saved simulations.</div>;

  const runName = (r: SimRun) => [r.rocket, runMotorName(r)].filter(Boolean).join(' ');
  const removeRun = (r: SimRun) => {
    const i = runs.findIndex((x) => x.id === r.id);
    setUndo({ run: r, beforeId: runs[i + 1]?.id ?? null });
    onRunsChange(deleteRun(r.id));
  };
  const undoLine = <div role="status" className={undo ? undefined : 'sr-only'}>{undo && (
    <p className="comp-stats" style={{ margin: '6px 0 0' }}>
      {runName(undo.run) ? `Deleted run ${runName(undo.run)}.` : 'Deleted a run.'}{' '}
      <button ref={undoRef} className="file-btn" aria-label={`Undo: put back run ${runName(undo.run)}`.trim()}
        onClick={() => { restoreUndoFocus.current = true; onRunsChange(restoreRun(undo.run, undo.beforeId)); setUndo(null); }}>
        Undo
      </button>{' '}
      <button className="file-note-dismiss" aria-label="Dismiss" onClick={() => { restoreUndoFocus.current = true; setUndo(null); }}>×</button>
    </p>
  )}</div>;
  // The last run deleted: the table has gone, its Undo has not.
  if (runs.length === 0) return <div className="panel" style={{ marginTop: 10 }}><div hidden />{undoLine}</div>;

  const exportTable = async (format: 'csv' | 'xlsx') => {
    const sequence = ++exportSequence.current.value;
    setExportError(null);
    try {
      const first = runs[0]!;
      const rocket = typeof first.rocket === 'string' ? first.rocket.trim() : '';
      const differentDesigns = runs.some((run, index) => runs.slice(0, index).some(other => {
        const { saved, current } = runComparisonKeys(run, other);
        return typeof saved.designKey === 'string' && !!saved.designKey
          && typeof current.designKey === 'string' && !!current.designKey && saved.designKey !== current.designKey;
      }));
      const sharedName = rocket && !differentDesigns
        && runs.every(run => typeof run.rocket === 'string' && run.rocket.trim() === rocket);
      const filename = stampedName(sharedName ? noteText(rocket) : 'history', 'run-table', format);
      if (format === 'csv') {
        await downloadBlob(new Blob([CSV_BOM, runsToCsv(runs, prefs.units, undefined, provenance)], { type: 'text/csv;charset=utf-8' }),
          filename);
      } else {
        const { headers, rows } = runsToTable(runs, prefs.units, undefined, provenance);
        await downloadBlob(new Blob([tableToXlsx(headers, rows, 'Simulations') as BlobPart], { type: XLSX_MIME }),
          filename);
      }
    } catch (e) {
      if (sequence === exportSequence.current.value) setExportError(`Run-table export failed: ${noteText(e instanceof Error ? e.message : String(e))}`);
    }
  };

  return (
    <div className={open ? 'panel' : 'panel panel-dormant'} style={{ marginTop: 10 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
        <h2 style={{ flex: 1 }}>Saved simulations ({runs.length})</h2>
        {/* Every button names its DATA; the format is the parenthetical. Three
            different datasets on this tab used to be labelled "⬇ CSV". */}
        <span className="download-caption">All saved runs — one row each, summary numbers only:</span>
        <button className="file-btn" onClick={() => { void exportTable('csv'); }}
          title="One row per saved run with its summary numbers — the motor-comparison table, not flight data.">
          ⬇ Run table (.csv)
        </button>
        <button className="file-btn" onClick={() => { void exportTable('xlsx'); }}
          title="The same run table as an Excel workbook: typed cells (no date mangling), bold frozen header, filter.">
          ⬇ Run table (.xlsx)
        </button>
        <button className="file-btn file-btn-danger" onClick={() => setConfirmClear(true)}>Clear all</button>
        <button ref={historyToggle} className="file-btn file-btn-ghost" aria-expanded={open}
          onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'}</button>
      </div>
      {undoLine}
      <div role="alert">{exportError && <Note tier="danger" as="p">{exportError}</Note>}</div>
      <details style={{ marginTop: 8 }}>
        <summary>Summary columns</summary>
        <p className="chart-comparison-note">Recorded summaries for the sustainer stack. Old runs leave unavailable values blank.
          Run-table downloads keep their full set of summaries.</p>
        <div className="series-picker" role="group" aria-label="Saved-run summary columns">
          {RUN_SUMMARY_COLUMNS.map(column => <label key={column.id} className="series-chip">
            <input type="checkbox" aria-label={`Show ${column.label}`} checked={columnIds.includes(column.id)}
              onChange={e => editPrefs(latest => {
                const ids = latest.runColumns ?? DEFAULT_RUN_COLUMNS;
                return { ...latest, runColumns: e.target.checked
                  ? ids.includes(column.id) ? ids : [...ids, column.id]
                  : ids.filter(id => id !== column.id) };
              })} />
            {column.label}
          </label>)}
        </div>
        <button className="file-btn" onClick={() => editPrefs(latest => ({ ...latest, runColumns: undefined }))}>Default columns</button>
      </details>
      {/* N058 / D7 §5: load scope stays beside the values when the chooser is closed. */}
      {columns.some(column => column.loadWindow) && <>
        <Note tier="information" as="p" className="simdet-comments flight-loads-scope">
          <strong>Inputs to a structural check; no structural verdict.</strong>{' '}
          This is an input to a structural loads check, not a loads check.
        </Note>
        <p className="simdet-comments">{LOAD_WINDOW}.</p>
      </>}
      {confirmClear && (
        <Modal label="Delete all saved runs" onClose={() => setConfirmClear(false)}>
          <h2>Delete all {runs.length} saved runs?</h2>
          <p>
            This deletes every run in the table — the comparison history, and the
            flights a later Save .ork would write into the file. Imported app
            summaries stay with the opened design and are written back when you
            save it for configurations still in the design.
          </p>
          <p>
            Desktop OpenRocket predictions stay in the current session but are
            omitted from .ork files saved by the app. Keep the original desktop
            file to preserve those predictions.
          </p>
          <p>
            Deleting all saved runs cannot be undone: download the run table first
            to keep the saved runs' numbers. The run table does not include desktop
            predictions.
          </p>
          <div className="modal-actions">
            <button className="file-btn modal-danger"
              onClick={() => {
                exportSequence.current.value++;
                setExportError(null);
                restoreUndoFocus.current = true;
                setConfirmClear(false);
                setUndo(null);
                onRunsChange(clearRuns());
              }}>
              Delete all {runs.length}
            </button>
            <button className="file-btn" onClick={() => setConfirmClear(false)}>Cancel</button>
          </div>
        </Modal>
      )}
      {open && (
        <div className="motor-table-wrap" style={{ maxHeight: 300 }} tabIndex={0} role="region" aria-label="Saved simulations">
          <table className="motor-table">
            <thead>
              <tr>
                <th scope="col">Rocket</th>
                <th scope="col">Motor</th>
                <th scope="col">Configuration</th>
                <th scope="col">Delay</th>
                {columns.map(column => <th scope="col" key={column.id}>{column.label}
                  {column.quantity ? <> (<UnitChip quantity={column.quantity} />{summaryUnitSuffix(column, prefs.units)})</>
                    : column.unit && column.id !== 'optimumDelayS' ? ` (${column.unit})` : ''}
                </th>)}
                <th scope="col">Safe</th>
                <th scope="col">Status</th>
                <th scope="col">Winds aloft</th>
                <th scope="col">{PAD_GUST_SETTING_LABEL} (<UnitChip quantity="windspeed" />)</th>
                <th scope="col">When</th>
                <th scope="col"></th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => {
                const status = statuses!.get(r)!;
                // The Safe cell marks any caution or failure. A flight the kernel
                // stopped early is one whatever its verdicts say: they describe
                // a truncated flight, and for a rocket that never left the pad
                // they are all blank (audit 2026-09-30). The batch's grade asks
                // the same predicate.
                const safety = recordedSafetyLimits(r.safetyLimits);
                const invalidChecks = invalidRecordedSafetyLimits(r.safetyLimits);
                const danger = runHasDanger(r);
                const stability = runStabilityState(r);
                const deployment = deploymentVerdict(r);
                const landingAvailable = !invalidChecks.has('maxLandingRate');
                const unsafe = !r.importedSummary && (runStoppedEarly(r) || danger
                  || (!invalidChecks.has('minRodExitVelocity') && r.safeLiftoffSpeed === false) || deployment === false
                  || stability === 'under'
                  || (!invalidChecks.has('minThrustToWeight') && r.safeThrustToWeight === false)
                  || (landingAvailable && r.safeLandingRate === false)
                  || (r.deployments ?? []).some((d) => descentVerdict(d, safety) === false)
                  || (r.branches ?? []).some((b) => (landingAvailable && b.safeLandingRate === false)
                    || b.deployments?.some((d) => descentVerdict(d, safety) === false)));
                const caution = !r.importedSummary && !unsafe && (runHasCaution(r) || deployment === 'caution'
                  || (invalidChecks.has('maxDeploymentVelocity') && r.missedRecoveryDeployment === true)
                  || (r.deployments ?? []).some((d) => descentVerdict(d, safety) === 'caution')
                  || (r.branches ?? []).some((b) => b.deployments?.some((d) => descentVerdict(d, safety) === 'caution'))
                  || isStabilityCaution(stability));
                const checksUnavailable = r.importedSummary || (invalidChecks.size > 0 && !unsafe && !caution);
                const partialChecks = invalidChecks.size > 0 && (unsafe || caution);
                // A tab stop and Enter/Space, not a bare onClick. `onSelect` is
                // the ONLY path that loads a stored run into the launch report,
                // so with a mouse-only row a keyboard user could reach the ✕
                // Delete and 📈 Charts buttons INSIDE each row but never open
                // one — the whole run-comparison workflow this table exists for
                // needed a pointer. The `title` is no affordance either: titles
                // never surface to keyboard or touch. clickable() ignores keys
                // aimed at a nested control, so those two buttons keep working,
                // and it leaves the element's role alone so the <tr> stays a
                // table row. No onSelect = nothing to activate, so no tab stop.
                return (
                  <tr
                    key={r.id}
                    className={`motor-row ${selectedId === r.id ? 'motor-row-picked' : ''}`}
                    title="Click to open this run in the launch report"
                    {...(onSelect ? clickable(() => onSelect(r)) : {})}
                  >
                    <td>{r.rocket || '—'}</td>
                    <td>{historyMotorLabel(r)}</td>
                    <td title={recordedConfiguration(r) === undefined && batchLoadoutText(r) === null ? 'Not recorded' : undefined}>{runConfigurationLabel(r)}</td>
                    <td>{candidateDelayText(r, 'flownDelay', v => `${v}s`) ?? (Number.isFinite(r.delayS) ? `${r.delayS}s`
                      : r.delayS === Infinity ? 'P' : '—')}</td>
                    {columns.map(column => <td key={column.id}
                      className={column.guideValue === 'stability' && stability && stability !== 'ok' ? STABILITY_CLASS[stability] : undefined}>
                      {summaryCell(column, r, prefs.units)}
                    </td>)}
                    <td className={checksUnavailable ? undefined : unsafe ? 'stability-bad' : caution ? 'stability-warn' : 'stability-good'}
                      title={partialChecks ? 'Some checks unavailable' : undefined}>
                      <span aria-hidden="true">{checksUnavailable ? '—' : unsafe ? '⚠' : caution ? '△' : '✓'}</span>
                      <span className="sr-only">{checksUnavailable ? 'Checks unavailable' : unsafe ? 'Failed checks' : caution ? 'Caution' : 'Passed checks'}{partialChecks && ' (some checks unavailable)'}</span>
                      {!checksUnavailable && danger
                        && <span className="stability-bad"> ⚠ danger</span>}
                      {!checksUnavailable && stability && stability !== 'ok'
                        && <span className={STABILITY_CLASS[stability]}> {STABILITY_WORD[stability]}</span>}
                    </td>
                    <td title={status.title}>{status.label}</td>
                    <td>{r.windLevels?.length ? `${r.windLevels.length} levels` : r.importedSummary ? '—' : "No"}</td>
                    <td>{fmtSi('windspeed', prefs.units.windspeed, r.windSigma ?? NaN)}</td>
                    {/* Date AND time once it is not today's run: the time alone
                        made a three-day-old row identical to a fresh one. */}
                    <td style={{ whiteSpace: 'nowrap' }}>{formatRunWhen(r.when)}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {/* Re-flying is a BUTTON, never automatic: six clicks
                          through history must not cost six flights. It is
                          offered only when the current design could still
                          reproduce this run, and disappears once its series
                          are in memory. stopPropagation so it does not also
                          fire the row's own select. */}
                      {onShowCharts && !hasChartsFor?.(r) && canShowCharts?.(r) && (
                        <button className="file-btn" style={{ marginRight: 6, fontSize: 11, padding: '2px 6px' }}
                          aria-label={`${reflyingId === r.id ? 'Re-flying charts for' : 'Show charts for'} ${[r.rocket, runMotorName(r)].filter(Boolean).join(' ')}`.trim()}
                          disabled={reflyingId != null || flightRunning}
                          title="Re-fly the design at this run's conditions to draw its plots. Deterministic — the same flight, not a new one — and it does not add a row here."
                          onClick={(e) => {
                            e.stopPropagation();
                            onShowCharts(r, e.detail === 0 ? e.currentTarget : undefined);
                          }}>
                          {reflyingId === r.id ? '⏳' : '📈 Charts'}
                        </button>
                      )}
                      {/* aria-label, not title alone (2026-09-08 audit).
                          Name-from-content OUTRANKS title in the accname
                          algorithm, so the glyph WAS the accessible name and
                          every row in the history announced "✕ button".
                          ComponentTree.tsx:55-60 documents exactly this rule and
                          fixes its six row buttons; MotorBrowser fixes its 🗑.
                          Naming the RUN as well, because a history table has
                          many of these and "Delete run" alone does not say
                          which. */}
                      <button className="fin-row-del" title="Delete run"
                        aria-label={`Delete run ${[r.rocket, runMotorName(r)].filter(Boolean).join(' ')}`.trim()}
                        onClick={(e) => { e.stopPropagation(); removeRun(r); }}>✕</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
