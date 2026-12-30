import { DEFAULT_SAFETY_LIMITS, effectiveSafetyLimits, formatSafetyLimit, type SafetyLimits } from '../services/safetyLimits.js';
import { savedConfigLabel, type FlightOverrides, type SavedConfig } from '../model/design.js';
import { recordedConfiguration, runConfigurationLabel } from '../services/runConfiguration.js';
import { batchLoadoutText, candidateDelayText, flownLoadoutText, hasLegacyLaunchPeers, runMotorName } from '../services/batchLoadout.js';
import { noSavedConfigurationsText, overrideFor } from '../services/flightState.js';
import { deploymentTuple } from '../services/foreignConfigLayers.js';
import { describeFlownDeployment } from '../services/flightOverrideSummary.js';
import { CHARGE_ROLES, chargePlan, chargeRoleLabel, deploymentChargeDetails, recoveryDeviceNames } from '../tree/deploymentCharges.js';
import { FLIGHT_SUMMARY_CAUTIONS } from '../services/noteTypes.js';
import { LaunchOverrideWarning, type LaunchOverrideProps } from './LaunchOverrideWarning.js';
import { GroundWindNote } from './GroundWindNote.js';
import { useId, useMemo, useRef } from 'react';
import { handoffFocusAfterCommit } from './useFocusHandoff.js';
import { groundWindAdvice } from '../services/flightAdvisories.js';
import { windProfileSummary } from '../services/windProfile.js';
import type { EngineWarning, RocketTree } from '@online-openrocket/engine';
import { flightNotes } from '../services/flightNotes.js';
import { NotesBlock } from './NotesBlock.js';
import { previousNotes } from '../services/noteArrangement.js';
import type { WarningAckControls } from './WarningNotes.js';
import { noteText } from '../services/noteField.js';
import { Note } from './Note.js';
import { rocketDisplayName } from '../services/fileName.js';
import { ThrustBalanceNotes } from './ThrustBalanceNotes.js';
import { usePrefs } from '../prefs/PrefsContext.js';
import { sortConfigurations } from '../prefs/configurationSort.js';
import { legacyMotorLabel } from '../services/motorDb.js';
import { nameIncludesMotorDelay } from '../services/designationText.js';
import { fmtFieldValue, fmtSi } from '../prefs/units.js';
import { recoveryMassTitle, type RecoveryMass } from '../services/recoveryMass.js';
import {
  formatRunWhenProse, formatStability, hasAerodynamicForce, hasLoadedCg, describeRunChanges, displayRunLoadout, mainFlightStoppedClimbing, runDisplayManufacturer,
  runSafetyLimitsDisclosure, shownStability,
  type DesignStaticInfo, type SimRun,
} from '../services/simReport.js';
import { staleness, weatherReceiptText, type WeatherSnapshot } from '../services/weatherSnapshot.js';
import { Icon } from './Icon.js';
import {
  hasLaunchGuides, rodLengthHelp, LaunchField, ROD_AIM_DEG_RANGE, rodAimHelp, ROD_ANGLE_DEG_RANGE, ROD_LENGTH_M_RANGE, WIND_MS_RANGE,
  type LaunchConditions,
} from './LaunchPanel.js';
import { WeatherButton } from './WeatherButton.js';
import { WeatherCredit } from './WeatherCredit.js';
import { stabilityGlyphClass } from './StatTiles.js';
import { TreeSchematic } from './TreeSchematic.js';

const NO_CONFIGS: SavedConfig[] = [];

/**
 * The phone home screen (S4, batch 08-21c): launch-centered, per the owner's
 * working-backwards steer — the field workflow is "confirm stability, check
 * delay/descent, swap motors, sim", not designing. Desktop is design-heavy;
 * below the phone breakpoint the app opens HERE. Everything on this screen is
 * a view over App's existing state — no state of its own.
 */
export function FlyScreen({ tree, recoveryDeployments, info, run, motorLabel, motorTitle, launch, onLaunchChange,
  onLaunch, simulating, overrideSummary, onShowOverride, recovery, unresolvedLoadout, canLaunch, launchPendingLabel, onChangeMotor, onCompare, canCompare,
  staleModel, changedSince, onGetWeather, weather, configs = NO_CONFIGS, activeConfigId = null,
   hasWorkingSettings = false, onApplyConfig, onClearConfig, thrustWarnings = [], configurationLoading = false,
   completeLoadout = true, warningAck, previousFlight }: LaunchOverrideProps & {
  warningAck?: WarningAckControls;
  previousFlight?: SimRun;
  completeLoadout?: boolean;
  configurationLoading?: boolean;
  thrustWarnings?: readonly EngineWarning[];
  configs?: SavedConfig[];
  activeConfigId?: string | null;
  hasWorkingSettings?: boolean;
  onApplyConfig?: (config: SavedConfig) => void;
  onClearConfig?: () => void;
  tree: RocketTree;
  recoveryDeployments?: FlightOverrides['deployments'];
  info: DesignStaticInfo | null;
  /** The newest flight (current result's summary, else the last stored run). */
  run: SimRun | null;
  motorLabel: string | null;
  motorTitle?: string;
  launch: LaunchConditions;
  onLaunchChange: (v: LaunchConditions) => void;
  onLaunch: () => void;
  simulating: boolean;
  /**
   * What comes down under the chute for the motor now loaded — the number a
   * canopy is sized on, and one this screen exists to put in front of someone
   * standing at the pad. Omitted = not computed (no build).
   */
  recovery?: RecoveryMass;
  unresolvedLoadout?: string | null;
  canLaunch: boolean;
  launchPendingLabel?: { motor?: string; reason: string };
  /** "Change ▸" — jumps to the Motors & Configuration workspace. */
  onChangeMotor: () => void;
  /** Opens batch simulate ("the range box question"). */
  onCompare: () => void;
  canCompare: boolean;
  /**
   * The model the shown run was flown on, when that is no longer the model
   * selected. The Fly screen deliberately does not render the vitals strip —
   * it IS those numbers, phone-sized — so the strip's own stale mark never
   * reaches here, and these four figures would silently read as belonging to
   * the current model.
   */
  staleModel?: string | null;
  /**
   * What has changed since the shown run was flown, the model excepted (it
   * has its own note). An empty list means there are no non-model changes.
   * Null means the recorded design and loadout could not be matched.
   *
   * Without it, a run picked in Saved simulations showed its apogee, optimum
   * delay and descent here unmarked beside a different rocket or motor — on
   * the screen whose optimum delay is the number people set at the pad, and
   * next to a Recovery-weight tile that follows the motor loaded NOW, so the
   * tiles disagreed with each other (audit 2026-09-22).
   */
  changedSince?: readonly string[] | null;
  /**
   * Opens App's ☁ Get weather dialog (weather build, step 3) — the pad is
   * where a phone user wants the day's weather. The same dialog and the same
   * Apply as the Launch panel's; σ is never among what it writes, here or
   * there, and this screen offers no gust estimate.
   */
  onGetWeather?: () => void;
  /** Applied weather, for its credit line — Open-Meteo's licence asks for one wherever its numbers are shown. */
  weather?: WeatherSnapshot | null;
}) {
  const { prefs } = usePrefs();
  const charges = useMemo(() => chargePlan(tree), [tree]);
  const deviceNames = useMemo(() => recoveryDeviceNames(tree, charges), [tree, charges]);
  const chargedDevices = [...charges.byDevice.values()].filter(({ primary, backup }) => primary || backup);
  const safetyDisclosure = run ? runSafetyLimitsDisclosure(run, prefs.units) : '';
  const flightNoteData = run ? flightNotes(run, prefs.units) : undefined;
  const warningTexts = new Set(flightNoteData?.warnings.filter(w => w.tier === 'danger').map(w => w.text));
  const configLabels = useMemo(() => new Map(configs.map(c => [c, savedConfigLabel(c, tree)])), [configs, tree]);
  const sortedConfigs = useMemo(() => sortConfigurations(configs, prefs.configurationSort, c => configLabels.get(c)!),
    [configs, prefs.configurationSort, configLabels]);
  const motorButton = useRef<HTMLButtonElement>(null);
  const staleWeather = weather ? staleness(launch, weather) : null;
  const weatherReceipt = weatherReceiptText(launch, weather, { activeOnly: true });
  const windNoteId = useId();
  const windAdvice = groundWindAdvice(launch.windAverage, prefs.units);
  const safety = effectiveSafetyLimits(info?.safetyLimits);
  const stab = completeLoadout && info && hasAerodynamicForce(info) && hasLoadedCg(info)
    ? stabilityGlyphClass(shownStability(info), info.stabilityFloorCal, safety) : null;
  const personalBand = safety.minStaticMargin !== DEFAULT_SAFETY_LIMITS.minStaticMargin
    || safety.maxStaticMargin !== DEFAULT_SAFETY_LIMITS.maxStaticMargin;
  const band = (limits: Pick<SafetyLimits, 'minStaticMargin' | 'maxStaticMargin'>) =>
    `${formatSafetyLimit('minStaticMargin', limits.minStaticMargin, prefs.units).replace(/ cal$/, '')}–${formatSafetyLimit('maxStaticMargin', limits.maxStaticMargin, prefs.units)}`;
  const descent = run ? (run.landingRate ?? run.groundHitVelocity) : null;
  const mountOptimum = run ? candidateDelayText(run, 'rawOptimum', v => `${v.toFixed(1)} s`) : null;

  const stat = (label: string, value: string, unit?: string, opts?: { muted?: boolean; title?: string }) => (
    <div className="fly-stat" title={opts?.title}>
      <div className="stat-label">{label}</div>
      <div className={`stat-value${opts?.muted ? ' stat-value-muted' : ''}`}>
        {value}
        {unit && <><wbr /><span className="stat-unit">{unit}</span></>}
      </div>
    </div>
  );

  return (
    // Focusable like the Results <main>: where the focus lands when a flight's last note goes with it.
    <main className="fly-screen" tabIndex={-1}>
      <div className="fly-head">
        <span className="fly-name">{rocketDisplayName(tree.name)}</span>
        {info && stab && (
          <span className={`fly-stability ${stab.cls}`}>
            <span aria-hidden="true">{stab.glyph}</span><span className={stab.short ? undefined : 'sr-only'}>{stab.label} </span> {formatStability(info, prefs.stabilityUnit)}
          </span>
        )}
      </div>
      {info && stab && personalBand
        && <p className="download-caption">Your stability band {band(safety)} (default {band(DEFAULT_SAFETY_LIMITS)})</p>}

      <div className="fly-main">
        <div className="fly-rocket rocket-stage">
          <div className="fly-view">
            {/* No onSelect: this drawing is a picture. A no-op one still made
                every drawn part a focusable "Select …" button, hidden inside
                the role="img" svg — a dead tab stop per part before the
                flight numbers (audit 2026-09-22).
                No motors and no onPatchNode either, rather than `{}` and a
                no-op (audit 2026-09-30): the drawing's layout is memoised on
                `motors`, so a fresh `{}` per render walked the whole design
                again on every FlyScreen render — every keystroke in the launch
                fields below, on the phone. Absent draws the same: no motor
                cases, and a vertical drawing never drags a part. */}
            <TreeSchematic
              tree={tree}
              info={info}
              completeLoadout={completeLoadout}
              selectedId={null}
              maxHeight={430}
              vertical
            />
          </div>
        </div>

        <div className="fly-col">
          {!completeLoadout && <Note tier="caution" as="p">
            Complete-loadout CG, CP and stability unavailable: a motor was omitted from the build.
            With all assigned motors, the rocket can have more mass and less stability margin.
          </Note>}
          <div role="status" className={staleModel ? undefined : 'sr-only'}>{staleModel && (
            // Same rule as the Results tab: a flight kept across a model
            // switch is MARKED, never silently re-read under the new model.
            <p className="fly-stale message-tier message-caution">
              ⚠ Flown on <strong>{staleModel}</strong>, not the model now
              selected — press Launch to re-fly.
            </p>
          )}</div>
          <div role="status" className={run && (changedSince === null || changedSince?.length) ? undefined : 'sr-only'}>{run && (changedSince === null ? (
            <p className="fly-stale message-tier message-caution">
              Saved flight {formatRunWhenProse(run.when)}. Design match unknown. Press Launch to fly the current design.
            </p>
          ) : !!changedSince?.length && (
            // The Results tab's provenance note, phone-sized: what flew, and
            // what is different now. The motor is named because the Motor row
            // below shows the one loaded now, which may not be it.
            <p className="fly-stale message-tier message-caution">
              ⚠ Flown with{' '}
              <strong>{flightMotorSummary(run)}</strong>{' '}
              {formatRunWhenProse(run.when)} — <strong>{describeRunChanges(changedSince)}</strong>.
              {' '}Press Launch to fly the current design.
            </p>
          ))}</div>
          <NotesBlock flight={run?.id} surface="fly" controls={warningAck}
            previous={run && previousFlight ? previousNotes(previousFlight, prefs.units, run) : undefined}
            notes={[
              ...(flightNoteData?.warnings ?? []).filter(w => w.tier !== 'information' || w.high).map(w => ({
                ...w, label: [w.label, w.detail].filter(Boolean).join(' '),
                content: <><strong>{w.label}.</strong> {w.detail}</>,
              })),
              ...(flightNoteData?.comments ?? []).filter(c => FLIGHT_SUMMARY_CAUTIONS.includes(c.type ?? '')
                || (c.tier === 'danger' && !warningTexts.has(c.text)))
                .map(c => ({ ...c, label: c.text, content: c.text })),
            ]} />
          <div className="fly-stats">
            {stat(run && mainFlightStoppedClimbing(run) ? 'Apogee (highest recorded)' : 'Apogee', run ? fmtSi('altitude', prefs.units.altitude, run.maxAltitude) : '—',
              run ? prefs.units.altitude : undefined)}
            {stat('Optimum delay', mountOptimum ?? (typeof run?.optimumDelayS === 'number' && Number.isFinite(run.optimumDelayS) ? run.optimumDelayS.toFixed(1) : '—'),
              !mountOptimum && Number.isFinite(run?.optimumDelayS) ? 's' : undefined)}
            {stat('Descent', descent != null ? fmtSi('velocity', prefs.units.velocity, descent) : '—',
              descent != null ? prefs.units.velocity : undefined)}
            {stat('Max velocity', run ? fmtSi('velocity', prefs.units.velocity, run.maxVelocity) : '—',
              run ? prefs.units.velocity : undefined)}
            {/*
              Recovery weight — the dry rocket plus the SPENT casing, not the
              pad weight. It needs no flight, only a motor, so unlike the four
              above it reads the moment a motor is chosen: this screen is where
              motors get swapped at the pad, and swapping one changes the mass
              the chute has to hold. See services/recoveryMass.ts for the
              8.786 kg vs 11.7 kg case behind it.
            */}
            {recovery && stat(
              recovery.state === 'ok' && recovery.estimate ? 'Recovery weight (estimate)' : 'Recovery weight',
              recovery.state === 'ok' ? fmtSi('mass', prefs.units.mass, recovery.mass)
                : recovery.state === 'no-motor' ? 'load a motor' : unresolvedLoadout ?? '—',
              recovery.state === 'ok' ? prefs.units.mass : undefined,
              { muted: recovery.state !== 'ok', title: recoveryMassTitle(recovery) },
            )}
          </div>

          {recovery?.state === 'ok' && recovery.estimate && recovery.note &&
            <p className="download-caption">{recovery.note}</p>}
          {/* No flight yet, no line: "Not recorded" is about a run that exists
              and did not record its configuration (review of b9-int). */}
          {safetyDisclosure && <p className="download-caption">{safetyDisclosure}</p>}
          {run && <p className="download-caption">
            {recordedConfiguration(run) !== undefined || batchLoadoutText(run) !== null
              ? `Flight: ${runConfigurationLabel(run)} · ${formatRunWhenProse(run.when)}` : 'Not recorded'}
          </p>}
          <label className="field" style={{ minWidth: 0 }}>
            Configuration:
            <select aria-label="Flight configuration" style={{ width: '100%', minWidth: 0 }}
              disabled={configurationLoading} title={configurationLoading ? 'Wait for the motor to finish loading' : undefined}
              value={activeConfigId !== null && configs.some(c => c.id === activeConfigId) ? `config:${activeConfigId}` : hasWorkingSettings ? 'working' : 'none'}
              onChange={e => {
                const value = e.currentTarget.value;
                const config = configs.find(c => `config:${c.id}` === value);
                const commit = config ? () => onApplyConfig?.(config) : value === 'none' ? onClearConfig : undefined;
                if (commit) handoffFocusAfterCommit(e.currentTarget, commit, () => motorButton.current);
              }}>
              {sortedConfigs.map(c => <option key={c.id} value={`config:${c.id}`}>
                {configLabels.get(c)}{c.isDefault ? ' — file default' : ''}
              </option>)}
              {hasWorkingSettings && !configs.some(c => c.id === activeConfigId)
                && <option value="working" disabled>Working settings (not saved)</option>}
              <option value="none">None (no motors)</option>
            </select>
          </label>
          {configs.length === 0 && hasWorkingSettings && <p className="download-caption">
            {noSavedConfigurationsText({ configs: 0, working: true, hasMotors: motorLabel !== null })}
          </p>}
          <button ref={motorButton} className="fly-motor" onClick={onChangeMotor}
            title={motorTitle ?? 'Pick or swap motors in the Motors & Configuration workspace'}>
            <span>
              <span className="stat-label">Motor</span>
              <span className="fly-motor-name">{motorLabel ?? 'none loaded'}</span>
            </span>
            <span className="fly-go">Change ▸</span>
          </button>

          {chargedDevices.length > 0 && <section className="fly-deployment-charges" aria-label="Deployment charges">
            <h3 className="stat-label">Deployment charges</h3>
            {chargedDevices.map(entry => {
              const { device } = entry;
              const deployment = overrideFor(recoveryDeployments, device.id!) ?? deploymentTuple(device);
              return <div key={device.id} className="fly-charge-device">
                <strong className="fly-motor-name">{deviceNames.get(device.id!)}</strong>
                <p>Opens: {describeFlownDeployment(deployment, prefs.units.altitude)}</p>
                {CHARGE_ROLES.map(role => {
                  const part = entry[role];
                  if (!part) return null;
                  const { grams, altimeter, note } = deploymentChargeDetails(part);
                  return <div key={role}>
                    <p>{chargeRoleLabel(role)} {grams === 0 ? 'weight not entered' : `${fmtFieldValue(grams, prefs.fieldPrecision)} g`}
                      {altimeter && `, ${altimeter}`}</p>
                    {note && <p className="fly-charge-note">{note}</p>}
                  </div>;
                })}
              </div>;
            })}
          </section>}
          {charges.unassigned.length > 0 && <p className="comp-stats">
            {charges.unassigned.length} {charges.unassigned.length === 1 ? 'charge' : 'charges'} without a parachute or streamer.
            {' '}Assign them in Recovery on Motors &amp; Configuration.
          </p>}

          {/* The pad-side conditions, in the panel's own bounds (the *_RANGE
              arrays, not literals). Rod aim (weather build, step 2; decision
              D2) pairs with the Rod angle it only matters with — someone at the
              rail knows which way it leans — so the two-column grid reads
              (Rod angle, Rod aim), (Rod length, Wind avg). No σ here, and no
              gust estimate: the Fly screen never writes σ. */}
          <div className="fly-conditions field-grid">
            <LaunchField label="Rod angle" field="launchRodAngleDeg" value={launch}
              onChange={onLaunchChange} stepStored={1} min={ROD_ANGLE_DEG_RANGE[0]} max={ROD_ANGLE_DEG_RANGE[1]} />
            <LaunchField label="Rod aim" field="launchRodAimDeg" value={launch}
              onChange={onLaunchChange} stepStored={15} min={ROD_AIM_DEG_RANGE[0]} max={ROD_AIM_DEG_RANGE[1]}
              absentStored={0} help={rodAimHelp(prefs.units)} />
            <LaunchField label="Rod length" field="launchRodLengthM" value={launch}
              onChange={onLaunchChange} stepStored={0.1} min={ROD_LENGTH_M_RANGE[0]}
              help={rodLengthHelp(hasLaunchGuides(tree), launch.launchGuideAllowance)} />
            <LaunchField label="Wind avg" field="windAverage" value={launch}
              onChange={onLaunchChange} stepStored={0.5} min={WIND_MS_RANGE[0]} describedBy={windAdvice ? windNoteId : undefined} />
            <GroundWindNote id={windNoteId} advice={windAdvice} />
          </div>
          <p className="weather-small">{hasLaunchGuides(tree)
            ? `Lug and rail-button allowance ${launch.launchGuideAllowance === false ? 'off: the full entered length is used' : 'on: enter the real rod or rail length'}. Change it under Launch conditions.`
            : rodLengthHelp(false)}</p>
          {!!launch.windLevels?.length && <p className="weather-small">Winds aloft: {windProfileSummary(launch.windLevels, prefs.units.altitude)}. Wind avg is the surface wind.</p>}
          <div className={onGetWeather || weatherReceipt ? 'fly-weather' : 'sr-only'}>
            {onGetWeather && <WeatherButton onClick={onGetWeather} />}
            {weatherReceipt && (
              <span>
                {weatherReceipt.text} —{' '}
                <WeatherCredit geoNames={weatherReceipt.geoNames} />
              </span>
            )}
            {/* The status region stays mounted so the caution is announced when it appears. */}
            <div role="status">{staleWeather && <Note tier="caution">The launch still uses weather values for a previous altitude.
              Check Temperature and Station pressure under Launch conditions.</Note>}</div>
          </div>

          {canCompare && (
            <button className="fly-compare" onClick={onCompare}
              title="Batch-simulate every motor that fits — which of your range box flies this best today?">
              ⚖ Compare the motors in your range box <span className="fly-go">▸</span>
            </button>
          )}
        </div>
      </div>

      <ThrustBalanceNotes warnings={thrustWarnings} />
      <button className="launch-btn fly-launch" onClick={onLaunch} aria-describedby={overrideSummary ? 'launch-override-fly' : undefined} disabled={!canLaunch || simulating}
        title={launchPendingLabel?.reason ?? (!canLaunch ? 'Assign a motor first (Motors & Configuration)' : 'Simulate the flight')}>
        {simulating ? 'Simulating…' : launchPendingLabel?.motor ?? <><Icon name="rocket" size={17} /> Launch</>}
      </button>
      <LaunchOverrideWarning id="launch-override-fly" summary={overrideSummary} onShow={onShowOverride} />
      <p className={launchPendingLabel ? 'comp-stats' : 'sr-only'} role="status">{launchPendingLabel?.reason}</p>
    </main>
  );
}

/**
 * What flew, for the provenance note. A Batch COMBINATION run (`motorConfig`
 * 'mixed …', the test the batch table groups its sheets by) already carries
 * the whole multi-motor label in `motor` ("4× G80 + 2× F39") and a '+'-joined
 * manufacturer set, so the single-motor form read "AT+CTI 4× G80 + 2× F39-7",
 * with the delay hung on the last leg alone. It is named as the launch
 * report's header names it instead, with no delay.
 */
export function flightMotorSummary(run: SimRun): string {
  const frozen = flownLoadoutText(displayRunLoadout(run));
  if (frozen) return frozen;
  const others = run.boosterMotors?.length ? ` + ${run.boosterMotors.join(' + ')}` : '';
  if (run.motorConfig?.startsWith('mixed')) {
    // A stored run can lack its motor (closure audit of v0.194, row E); '—' as below.
    return `${runMotorName(run) || '—'}${run.manufacturer ? ` (${run.manufacturer})` : ''}${others}`;
  }
  // A stored run's missing motor is read back as '' (loadRuns): no delay is hung on a bare '—'.
  const designation = run.motorDesignation || run.motor;
  const missingBreakdown = hasLegacyLaunchPeers(run);
  const flownSetting = Number.isFinite(run.delayS) ? ` (${run.delayS} s)` : run.delayS === Infinity ? ' (plugged)' : '';
  const bought = run.motorDisplayName === undefined ? undefined : run.motorDisplayName
    + (nameIncludesMotorDelay(run.motorDisplayName, run.delayS) ? '' : flownSetting);
  const maker = runDisplayManufacturer(run);
  const lead = `${maker ? `${maker} ` : ''}${bought ?? (designation ? legacyMotorLabel(
    { designation, manufacturerAbbrev: run.manufacturer }, run.delayS) : '—')}`;
  if (missingBreakdown) return `${noteText(`${lead}${others}`)} · mount breakdown unavailable`;
  if (!designation) return lead;
  return `${run.motorCount && run.motorCount > 1 ? `${run.motorCount}× ` : ''}${lead}${others}`;
}
