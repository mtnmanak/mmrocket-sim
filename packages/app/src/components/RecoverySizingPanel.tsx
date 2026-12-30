import { formatCustomSafetySpeed, safetyLimitsText } from '../services/safetyLimits.js';
import { UnitChip } from './UnitChip.js';
import { CHUNK_LOAD_GUIDANCE } from '../services/lazyLoadFailure.js';
import type { AtmosphereModel } from '../services/atmosphere.js';
import { effectiveAero } from '../prefs/aeroChoice.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { handoffFocus } from './useFocusHandoff.js';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { usePrefs } from '../prefs/PrefsContext.js';
import { noticeQuantity, fmtSi, fmtSig, siToUi } from '../prefs/units.js';
import { loadPresets, type Preset } from '../services/presets.js';
import type { RecoveryByStage, RecoveryMass } from '../services/recoveryMass.js';
import { branchReach, type BranchReport } from '../services/simReport.js';
import {
  DROGUE_BAND, MAIN_BAND, recoverySizing, type BandAdvice, type Candidate, type RecoverySizing, type RecoverySizingInput,
} from '../services/recoverySizing.js';
import type { LaunchConditions } from './LaunchPanel.js';
import { stages } from '../tree/treeModel.js';

/**
 * "Recovery sizing" — the design page's answer to "so what chute do I buy?".
 *
 * It sits in the RIGHT column under the component properties. It shipped in
 * v0.104 beside the tree, next to the recovery weight it is computed from,
 * which read well but pushed the measured-mass box off the bottom of that
 * column; the owner moved it the same day.
 *
 * It says BOTH halves, in his order: the SIZE first, because that is the
 * answer for someone sewing their own canopy or shopping outside this
 * catalogue, and then real catalogue parts with the rate each would actually
 * give THIS rocket. Neither alone is an answer — a diameter with no Cd beside
 * it is meaningless, and a list of parts with no size line strands anyone who
 * does not buy from the five manufacturers we happen to carry.
 *
 * ONE SECTION PER OBJECT THAT COMES DOWN (v0.115, the owner's ruling
 * 2026-09-07): *"each stage needs to be treated with its own recovery system
 * since each stage can also be dual deploy. So, for example, a 3-stage rocket
 * could have 6 recovery events from launch to landing. However, the extra
 * sections should only appear if there are multiple stages."* So a design
 * with more than one separating stage gets a section per stage — the
 * sustainer's first, then each booster — and each section is the WHOLE
 * answer for that object: its weight, its main, its drogue, sized against its
 * own chutes and its own bay. A single-stage design renders exactly as it did
 * before, and the collapsed header still carries the sustainer's two sizes.
 *
 * The arithmetic, the bands and every judgement call live in
 * services/recoverySizing.ts; this file is presentation only.
 */
export function RecoverySizingPanel({ recovery, byStage, tree, launch, deviceMass, flownAtmosphere, apogeeM, deployments, boosterApogees }: {
  /** The recovery weight, straight from App — never recomputed here. */
  recovery: RecoveryMass;
  /**
   * The per-stage weights, straight from App. Optional so every existing
   * caller keeps working; without it the panel is the single-stage panel.
   */
  byStage?: RecoveryByStage;
  tree: RocketTree;
  launch: LaunchConditions;
  flownAtmosphere?: AtmosphereModel;
  /** Apogee of the sustainer's group from a matching flight. */
  apogeeM?: number;
  deployments?: RecoverySizingInput['deployments'];
  boosterApogees?: readonly (Pick<BranchReport, 'stageId' | 'apogee' | 'highestAltitude'> & Partial<Pick<BranchReport, 'deployments'>>)[];
  /** Kernel mass of a component (kg), or null. See the substitution note in the service. */
  deviceMass: (node: ComponentNode) => number | null;
}) {
  const { prefs, aeroOverride } = usePrefs();
  const panelToggle = useRef<HTMLButtonElement>(null);
  const atmosphereModel = useMemo(() => flownAtmosphere ?? effectiveAero(prefs, aeroOverride),
    [flownAtmosphere, prefs, aeroOverride]);
  const safety = prefs.safetyLimits;
  const sizingLimits = safetyLimitsText(safety && {
    maxLandingRate: safety.maxLandingRate,
    maxDrogueDescentRate: safety.maxDrogueDescentRate,
    warnDrogueDescentRate: safety.warnDrogueDescentRate,
  }, prefs.units);
  const lenSym = prefs.units.length;
  const velSym = prefs.units.velocity;
  const massSym = prefs.units.mass;
  const altSym = prefs.units.altitude;

  /**
   * The parts catalogue is ~1.3 MB and lazily imported. It is fetched ONLY
   * once a motor is loaded — which is the same gate the recommendation itself
   * has, so a user who never picks a motor never pays for it, and one who does
   * was about to open the preset picker anyway.
   */
  const [presets, setPresets] = useState<Preset[] | null>(null);
  const [catalogueFailed, setCatalogueFailed] = useState(false);
  const wanted = byStage?.state === 'ok'
    ? byStage.groups.some(g => g.mass.state === 'ok') : recovery.state === 'ok';
  useEffect(() => {
    if (!wanted || presets !== null || catalogueFailed) return;
    let live = true;
    void loadPresets().then((p) => { if (live) setPresets(p); }).catch(() => { if (live) setCatalogueFailed(true); });
    return () => { live = false; };
  }, [wanted, presets, catalogueFailed]);

  /**
   * The objects to size, in landing order: the sustainer's group first, then
   * each booster that separates. Resolve stage nodes by the ids in `byStage`,
   * so a flight that kept stages attached sizes their devices together. With one object (single stage, or
   * every booster set to Never) this is one entry and the panel is the panel
   * it always was.
   */
  const objects = useMemo(() => {
    if (byStage?.state === 'ok') {
      return byStage.groups.map((g) => ({
        key: JSON.stringify(g.stageIds),
        label: g.stageNames.join(' + '),
        isSustainer: g.isSustainer,
        recovery: g.mass,
        stageId: g.stageIds[0],
        scope: g.stageIds.length ? stages(tree).filter((s) => g.stageIds.includes(s.id ?? '')) : tree.components,
      }));
    }
    return [{ key: 'rocket', label: '', isSustainer: true, stageId: undefined, recovery, scope: undefined }];
  }, [byStage, recovery, tree]);

  const sizings: RecoverySizing[] = useMemo(
    () => objects.map((o) => {
      const branch = o.isSustainer ? undefined : boosterApogees?.find(b => o.stageId && b.stageId === o.stageId);
      return recoverySizing({
        recovery: o.recovery, tree, deviceMass, presets: presets ?? [], launch, atmosphereModel, scope: o.scope, safetyLimits: safety,
        apogeeM: o.isSustainer ? apogeeM : branch ? branchReach(branch) ?? undefined : undefined,
        deployments: o.isSustainer ? deployments : branch?.deployments,
      });
    }),
    [objects, tree, deviceMass, presets, launch, atmosphereModel, apogeeM, deployments, boosterApogees, safety],
  );

  const sustainer = sizings[0]!;
  if (objects.length === 1 && sustainer.state === 'no-motor') {
    return (
      <Shell summary="needs a motor">
        <p className="recovery-sizing-hint">
          Load a motor. A canopy is sized on the <strong>recovery weight</strong> — the dry
          rocket plus the spent motor casing — so it cannot be chosen until the motor is.
        </p>
      </Shell>
    );
  }
  if (objects.length === 1 && sustainer.state === 'unavailable') {
    return (
      <Shell summary="no recommendation">
        <p className="recovery-sizing-hint">
          No recommendation: {sustainer.reason}.
        </p>
        <MissedOpenings names={sustainer.missedOpenings} />
      </Shell>
    );
  }

  /**
   * The size line is an approximation and is rounded like one — a whole inch,
   * a whole millimetre, a tenth of a metre. `fmtSi`'s default ladder keeps one
   * more digit than that ("64.7 in"), which reads as a measurement rather than
   * as the target it is.
   */
  const roughLength = (si: number): string => {
    const v = siToUi('length', lenSym, si);
    const a = Math.abs(v);
    return v.toFixed(a >= 10 ? 0 : a >= 1 ? 1 : 2);
  };

  // What the header says when the panel is shut. The two size lines are the
  // conclusion; everything the panel expands to is the working behind them.
  // On a multi-stage design it is the SUSTAINER's pair — the object the rest
  // of the app means by "the rocket" — with a count of the others.
  const sizeSummary = (advice: BandAdvice): string => {
    if (advice.companionRate !== undefined) {
      return `${advice.role} · other canopies alone at ${noticeQuantity('velocity', advice.companionRate, velSym, { digits: 1 })}`;
    }
    return advice.diameter === null ? `${advice.role} —` : `${advice.role} ~${roughLength(advice.diameter)} ${lenSym}`;
  };
  const summary = (sustainer.state === 'ok'
    ? sizeSummary(sustainer.main) + ` · ${sizeSummary(sustainer.drogue)}` + (sustainer.provisionalOrder ? ' · opening order uncertain' : '')
    : sustainer.state === 'no-motor' ? 'needs a motor' : 'no recommendation')
    + (objects.length > 1 ? ` · +${objects.length - 1} stage${objects.length > 2 ? 's' : ''}` : '');

  const fmt = { roughLength, lenSym, velSym, massSym, altSym };

  return (
    <Shell summary={summary} toggleRef={panelToggle}>
      {sizingLimits && <p className="recovery-sizing-hint">Sized using your safety limits: {sizingLimits}.</p>}
      <div role="status">{catalogueFailed && (
        <p className="recovery-sizing-hint">
          Parts catalogue could not be loaded. {CHUNK_LOAD_GUIDANCE}{' '}<button type="button" className="file-btn" onClick={e => {
            handoffFocus(e.currentTarget, panelToggle.current);
            setCatalogueFailed(false);
          }}>Retry</button>
        </p>
      )}</div>
      {objects.map((o, i) => (
        <ObjectSection
          key={o.key}
          label={objects.length > 1 ? o.label : null}
          sizing={sizings[i]!}
          note={o.recovery.state === 'ok' ? o.recovery.note : undefined}
          catalogueReady={presets !== null}
          catalogueFailed={catalogueFailed}
          fmt={fmt}
        />
      ))}
    </Shell>
  );
}

/**
 * The whole answer for ONE object that comes down: its weight, its main, its
 * drogue. With `label` null (a single-stage design) it renders without a
 * heading — byte-for-byte the pre-v0.115 panel body.
 */
function ObjectSection({ label, sizing, note, catalogueReady, catalogueFailed, fmt }: {
  label: string | null;
  sizing: RecoverySizing;
  note?: string;
  catalogueReady: boolean;
  catalogueFailed: boolean;
  fmt: Fmt;
}) {
  const { roughLength, lenSym, velSym, massSym, altSym } = fmt;
  const heading = label !== null && (
    <h3 className="recovery-object">{label}</h3>
  );
  if (sizing.state === 'no-motor') {
    // A booster group with no motor of its own: possible on a design whose
    // booster mount is empty. Say so under its own heading rather than hiding
    // the section — the stage still comes down, and the user should see why
    // there is no number for it.
    return (
      <>
        {heading}
        <p className="recovery-sizing-hint">No motor loaded in this stage, so its recovery weight is unknown.</p>
      </>
    );
  }
  if (sizing.state === 'unavailable') {
    return (
      <>
        {heading}
        <p className="recovery-sizing-hint">No recommendation: {sizing.reason}.</p>
        <MissedOpenings names={sizing.missedOpenings} />
      </>
    );
  }

  const pctFaster = Math.round((sizing.siteRateFactor - 1) * 100);
  const mainCompanions = sizing.earlierMainCanopies ? 'the other deployed parachutes'
    : (sizing.coDeployedMainCount ?? 0) > sizing.main.instances ? 'the other co-deployed landing canopies'
      : undefined;
  return (
    <>
      {heading}
      {note && <p className="recovery-sizing-hint">{note}</p>}
      <MissedOpenings names={sizing.missedOpenings} />
      <p className="recovery-sizing-lede">
        Sized for <strong>{noticeQuantity('mass', sizing.massKg, massSym)}</strong> coming down
        {sizing.elevationM > 0 && (
          <>
            {' '}at <strong>{noticeQuantity('altitude', sizing.elevationM, altSym)}</strong>
            {/* The ELEVATION is always named — every rate on this panel was
                computed at its density. The "% faster" clause is not: ISA
                density falls ~1.16 % per 100 m, so siteRateFactor only reaches
                1.005 at ~86 m, and every field below that printed "lands it 0%
                faster than sea level" — a sentence that contradicts itself on
                the one panel whose job is to be trusted. The same guard drops
                the clause when a cold, high-pressure site makes the factor less
                than 1, where it would have read "-1% faster". */}
            {pctFaster >= 1 && <>, where the thinner air lands it {pctFaster}% faster than sea level</>}
          </>
        )}.
      </p>

      {sizing.coDeployedMainCount && <p className="recovery-sizing-hint">
        {sizing.coDeployedMainCount} landing parachutes {sizing.recordedOrder ? 'opened in the last group of the matching flight' : 'deploy together'}.
        The main size and catalogue rates include the combined drag of all landing canopies.
        No co-deployed landing canopy is treated as a drogue.
      </p>}
      {sizing.earlierMainCanopies && <p className="recovery-sizing-hint">
        The main estimate includes the drag of parachutes {sizing.recordedOrder
          ? 'that opened earlier in the matching flight' : 'expected to open earlier and stay out'} ({sizing.earlierMainCanopies.join(', ')}).
      </p>}
      {sizing.drogueCompanions && <p className="recovery-sizing-hint">
        The drogue size and catalogue rates include the drag of parachutes {sizing.recordedOrder
          ? 'that opened with it in the matching flight' : 'set to open with it'} ({sizing.drogueCompanions.join(', ')}).
      </p>}
      {sizing.excludedDrogueCanopies && <p className="recovery-sizing-hint">
        The drogue estimate leaves out the drag of {sizing.excludedDrogueCanopies.join(', ')}.
      </p>}
      {sizing.excludedEarlierMainCanopies && <p className="recovery-sizing-hint">
        The main estimate leaves out the drag of {sizing.excludedEarlierMainCanopies.join(', ')},
        which open earlier on the same trigger.
      </p>}
      {sizing.uncertainMainCanopies && <p className="recovery-sizing-hint">
        Deployment order can vary for {sizing.uncertainMainCanopies.join(', ')}. The main estimate leaves their drag out.
      </p>}
      {sizing.provisionalOrder && <p className="recovery-sizing-hint">
        Deployment delays can change which parachute opens last. Check a matching flight report before choosing which parachute to replace.
      </p>}
      {sizing.unconfirmedAltitudeMainCanopies && <p className="recovery-sizing-hint">
        The main estimate leaves out {sizing.unconfirmedAltitudeMainCanopies.names.join(', ')} because{' '}
        {sizing.unconfirmedAltitudeMainCanopies.knownApogee
          ? 'the known apogee does not exceed the required deployment altitude'
          : 'there is no matching apogee for this recovery group'}.
      </p>}
      {[sizing.main, sizing.drogue].map((advice) => (
        <BandSection
          key={advice.role}
          advice={advice}
          provisionalOrder={sizing.provisionalOrder}
          recordedOrder={sizing.recordedOrder}
          otherCanopies={advice.role === 'main' ? mainCompanions : sizing.drogueCompanions?.join(', ')}
          catalogueReady={catalogueReady}
          catalogueFailed={catalogueFailed}
          boreM={advice.boreM}
          roughLength={roughLength}
          lenSym={lenSym}
          velSym={velSym}
          massSym={massSym}
        />
      ))}
    </>
  );
}

function MissedOpenings({ names }: { names?: readonly string[] }) {
  return names?.length ? <p className="recovery-sizing-hint">
    {names.map(name => `“${name}”`).join(', ')} did not open in the matching flight.
    Check the deployment settings before replacing a parachute.
  </p> : null;
}

interface Fmt {
  roughLength: (si: number) => string;
  lenSym: string;
  velSym: string;
  massSym: string;
  altSym: string;
}

/**
 * The panel is long — the size line, two bands and up to five catalogue rows
 * each — and it sits under the component properties, which are long too. So it
 * collapses, and the COLLAPSED header still carries the answer:
 * "main ~65 in · drogue ~24 in". A disclosure that hides its own conclusion
 * would just be a second click on the way to the same place.
 *
 * Open on a fresh browser, because a tester who never opens it never learns the
 * panel exists; the choice then persists, because someone who shut it meant it.
 * localStorage can throw outright (blocked site data), so every access is
 * guarded and the default survives.
 */
const OPEN_KEY = 'online-openrocket.recovery-sizing-open';

function readOpen(): boolean {
  try {
    return localStorage.getItem(OPEN_KEY) !== '0';
  } catch {
    return true;
  }
}

function Shell({ summary, children, toggleRef }: {
  summary: string; children: React.ReactNode; toggleRef?: React.RefObject<HTMLButtonElement>;
}) {
  const [open, setOpen] = useState(readOpen);
  const toggle = (): void => {
    setOpen((v) => {
      try {
        localStorage.setItem(OPEN_KEY, v ? '0' : '1');
      } catch {
        // Preference lost, panel still works. Not worth a message.
      }
      return !v;
    });
  };
  return (
    <div className={open ? 'panel recovery-sizing' : 'panel panel-dormant recovery-sizing'}>
      <div className="panel-head">
        <h2 style={{ flex: 1 }}>Recovery sizing</h2>
        {!open && <span className="recovery-sizing-summary">{summary}</span>}
        <button ref={toggleRef} className="file-btn" aria-expanded={open} onClick={toggle}
          title={open ? 'Collapse the recovery sizing panel' : 'Show the full recommendation'}>
          {open ? 'Hide' : 'Show'}
        </button>
      </div>
      {open && children}
    </div>
  );
}

/** `rate`'s text: "4.6 m/s (15 ft/s)", with " (defined as 15 ft/s)" after it where neither unit is ft/s. */
const RATE_PARTS = /^(\S+) \S+ \((\S+) (\S+)\)(?: \(defined as (\S+) (\S+)\))?$/;

function BandSection({
  advice, provisionalOrder, recordedOrder, otherCanopies, catalogueReady, catalogueFailed, boreM, roughLength, lenSym, velSym, massSym,
}: {
  advice: BandAdvice;
  provisionalOrder?: true;
  recordedOrder?: true;
  otherCanopies?: string;
  catalogueReady: boolean;
  catalogueFailed: boolean;
  boreM: number | null;
  roughLength: (si: number) => string;
  lenSym: string;
  velSym: string;
  massSym: string;
}) {
  const title = advice.role === 'main' ? 'Main' : 'Drogue';
  // WHOSE Cd, said so it cannot be misread. A slot holding a chute that states
  // no Cd is quoted at the automatic 0.8 it flies; only a slot with NO
  // parachute borrows the other chute's — and "no parachute" is the honest
  // phrase for it, because a streamer in that role is left out of sizing (its
  // Cd is referenced to strip area) and the slot is not empty.
  const cdSaid = advice.cdSource === 'this device'
    ? `the Cd of the ${advice.role} in this design`
    : advice.cdSource === 'automatic'
      ? `the ${advice.role} in this design states no Cd, so it flies the simulator’s default`
      : advice.cdSource === 'the design’s other chute'
        ? recordedOrder && advice.role === 'drogue'
          ? 'no earlier parachute opened in the matching flight, so this is the landing parachute’s Cd'
          : `there is no ${advice.role} parachute in this design, so this is the other chute’s Cd`
        : 'the simulator’s default for a canopy that states no Cd';
  const anyFlagged = advice.candidates.some((c) => c.flagged);
  const anyUnverified = advice.candidates.some((c) => c.fit === 'unverified');
  // WHICH Cd CONVENTION THE SIZE LINE QUOTED. `advice.cd` is vent-corrected —
  // the rated figure scaled by 1 − (d/D)² — so the diameter beside it is
  // reproducible from it by hand. Without saying so, a reader who checks the
  // sum against the Cd printed on their chute's own field gets a different
  // number and has no way to tell which one the panel meant.
  const vented = advice.ventFactor < 1;
  const cdNum = (v: number) => v > 0 && v < 0.1 ? String(Number(v.toPrecision(2))) : v.toFixed(2).replace(/\.?0+$/, '');
  // The band's ends in the heading: the preferred-unit numbers bare, since the
  // unit chip after them names the unit, then the counterpart (and the defined
  // ft/s figures) once for the pair. Each end through `rate` printed the unit
  // twice beside the chip (audit S7-2).
  const defaultBand = advice.band === MAIN_BAND || advice.band === DROGUE_BAND;
  const rate = (si: number) => defaultBand
    ? noticeQuantity('velocity', si, velSym, { defined: { value: Math.round(si / 0.3048), symbol: 'ft/s' } })
    : formatCustomSafetySpeed(si, velSym);
  const low = rate(advice.band.min);
  const high = rate(advice.band.max);
  const preferredDrogue = advice.band.warnAbove == null ? '' : rate(advice.band.warnAbove);
  const cautionDrogue = advice.band.cautionTo == null ? '' : rate(advice.band.cautionTo);
  const drogueBound = (label: string, name: string) => label.startsWith('<') ? `${name} (${label.replaceAll('<', 'under ')})` : label;
  const lo = RATE_PARTS.exec(low);
  const hi = RATE_PARTS.exec(high);

  return (
    <section className="recovery-band">
      <h3>
        {title}
        <span className="recovery-band-range">
          {lo && hi
            ? <>{lo[1]}–{hi[1]} <UnitChip quantity="velocity" /> ({lo[2]}–{hi[2]} {lo[3]}){lo[4] && hi[4] && <> (defined as {lo[4]}–{hi[4]} {lo[5]})</>}</>
            : <>{low}–{high} <UnitChip quantity="velocity" /></>}
        </span>
      </h3>
      {advice.deviceName && <p className="recovery-sizing-hint">
        {provisionalOrder ? <>
          If <strong>{advice.deviceName}</strong> {advice.role === 'main' ? 'opens last' : 'opens before the landing group'},
          {' '}these suggestions replace {advice.instances > 1 ? `all ${advice.instances} instances of it` : 'it'}.
        </> : <>
          Suggestions replace {advice.instances > 1 ? `all ${advice.instances} instances of ` : ''}<strong>{advice.deviceName}</strong>.
        </>}
      </p>}

      {/* THE SIZE, first and in the largest type on the panel. It is the half
          of the answer that survives leaving this catalogue behind, and the Cd
          travels with it because a diameter alone is not an answer. */}
      {advice.diameter === null ? (
        <p className="recovery-sizing-hint">{advice.companionRate !== undefined
          ? <>The other canopies alone keep descent at {noticeQuantity('velocity', advice.companionRate, velSym, { digits: 1 })}, meeting the target.</>
          : <>No size recommendation: {advice.reason}.</>}</p>
      ) : (
        <>
          <p className="recovery-size-line">
            about <strong>{roughLength(advice.diameter)} {lenSym}</strong>
            {' '}at <strong>Cd {cdNum(advice.cd)}</strong>
          </p>
          <p className="recovery-size-note" title={`Cd ${advice.cd}: ${cdSaid}.`}>
            for {rate(advice.band.target)} — {cdSaid}
            {vented && (advice.cdSource === 'automatic'
              ? <>, {cdNum(advice.cdNominal)} scaled for its spill hole</>
              : <>, its rated Cd {cdNum(advice.cdNominal)} scaled for its spill hole</>)}.
            {advice.instances > 1 && (
              <> Per canopy: the design opens {advice.instances} of this {advice.role}. Every rate below is for all {advice.instances}{otherCanopies
                  ? ` together with ${otherCanopies}` : ''}.</>
            )}
          </p>
        </>
      )}
      {advice.candidates.length > 0 ? (
        // A LIST, not a table. This panel lives in the design page's 320 px
        // right column; five columns of numbers with their own unit chips do
        // not fit in it, and the name — the thing a reader carries to a shop —
        // is the one field that must never be truncated. So each canopy gets
        // two lines: what it is and what it does, then the details.
        <ul className="recovery-parts">
          {advice.candidates.map((c) => (
            <PartRow key={`${c.manufacturer}|${c.partNo}`} c={c}
              lenSym={lenSym} velSym={velSym} massSym={massSym} />
          ))}
        </ul>
      ) : (
        <p className="recovery-sizing-hint">
          {catalogueFailed ? (advice.diameter === null ? 'Catalogue suggestions are unavailable.' : 'Catalogue suggestions are unavailable; the size above still applies.') : !catalogueReady
            ? 'Looking through the parts catalogue…'
            : advice.inBand === 0
              ? `No canopy in the catalogue lands this rocket inside the ${title.toLowerCase()} band.`
              // The count itself is in the footer below — one place, so the two
              // sentences cannot end up disagreeing about the same number.
              : 'Nothing in the catalogue that hits this band will pack into the airframe.'}
        </p>
      )}

      <p className="recovery-band-foot">
        {advice.checkedFits > 0 && <>Fit assumes a cylindrical bundle; hollow couplers and open shoulders narrow the opening, while solid internals reserve their full axial span. Allow extra room for wadding and deployment.{' '}</>}
        {boreM !== null && <>Bay opening: {noticeQuantity('length', boreM, lenSym)} {advice.estimatedBore ? 'estimated bore' : 'bore'}.{' '}</>}
        {advice.excludedForFit > 0 && (
          <>
            {advice.excludedForFit} of {advice.inBand} canopies that hit this band exceed the bay’s
            opening, taper or usable length, or overlap modelled internals, and are
            not listed. {advice.excludedFitReasons.join(' ')}{' '}
          </>
        )}
        {advice.mergedVariants > 0 && (
          <>
            {advice.mergedVariants} more {advice.mergedVariants === 1 ? 'is' : 'are'} the same
            canopy in another fabric weight, folded into the line above.{' '}
          </>
        )}
        {anyUnverified && (
          <>
            <span className="recovery-mark">‡</span> has unverified fit — check the packed dimensions
            and bay before you buy.{' '}
          </>
        )}
        {anyFlagged && (
          <>
            {/* The app contradicting itself is the defect this wording exists to
                avoid: the owner's drogue band reaches 75 ft/s, the launch report
                cautions above 70, and both facts belong on the same line. It
                speaks the report's three tiers — preferred to 70, caution to 90,
                warning above — because it used to call 70 "the accepted" band
                while the report called 70-90 still accepted (audit 2026-09-22). */}
            <span className="recovery-mark recovery-mark-warn">†</span> is above the preferred
            {' '}{drogueBound(preferredDrogue, 'rate')} for a drogue, in the caution band up
            to {drogueBound(cautionDrogue, 'the caution ceiling')} — the launch report will flag it as a
            caution.
          </>
        )}
      </p>
    </section>
  );
}

function PartRow({ c, lenSym, velSym, massSym }: {
  c: Candidate;
  lenSym: string;
  velSym: string;
  massSym: string;
}) {
  const { prefs } = usePrefs();
  // One decimal in mm, three significant figures in m or ft: at a fixed one
  // decimal a 0.914 m canopy read "0.9 m" and a 64 mm packed diameter "0.1 m"
  // (audit 2026-09-22). The bore in the footer uses the same rule.
  const len = (si: number) => fmtSig(siToUi('length', lenSym, si), 3, 1);
  // A FIXED decimal here, unlike the size line: `fmtSig` strips trailing zeros,
  // which puts "58" under "59.3" and breaks the alignment of the one figure a
  // reader scans down the list.
  const fixedRate = siToUi('velocity', prefs.units.velocity, c.rate).toFixed(1);
  // ‡ means exactly what the footnote says of it — "has unverified fit" — so it
  // follows the fit and nothing else (K13): it used to sit on every row with an
  // incomplete packed size, verified or not, while the footnote followed the fit.
  const unverified = c.fit === 'unverified';
  // Half a packed size is still a published figure: a row that states only its
  // diameter shows it, with "?" for the length (K13), rather than "unpublished".
  const half = (si: number | null) => si !== null ? len(si) : (
    <><span aria-hidden="true">?</span><span className="sr-only">unpublished</span></>
  );
  return (
    <li className={`recovery-part${c.flagged ? ' recovery-part-warn' : ''}`}>
      <div className="recovery-part-head">
        <span className="recovery-part-name" title={c.description}>
          <span className="recovery-part-mfr">{c.manufacturer}</span>
          {' '}{c.partNo}
          {c.variants > 1 && (
            <span className="recovery-part-variants"
              title={`${c.variants} catalogue rows are this same canopy in different fabric weights`}>
              {' '}+{c.variants - 1}
            </span>
          )}
          {/* The catalogue doubts this Cd (Rocketman TARC). In words: a title does not exist on a phone. */}
          {c.description.includes('may be too high') && <span className="recovery-part-variants"> Cd may be too high</span>}
        </span>
        {/* The rate is why this canopy is on the list, so it is the one figure
            on the same line as the name and the one set in the panel's ink. */}
        <span className="recovery-part-rate">
          {fixedRate} {velSym}
          {/* The mark is for the eye and the words for a screen reader (audit
              2026-09-22): an aria-label on a bare <span> is ignored, so a
              too-fast drogue was read as "dagger". */}
          {c.flagged && (
            <>
              <span className="recovery-mark recovery-mark-warn" aria-hidden="true">†</span>
              <span className="sr-only"> (above the preferred drogue rate — a caution)</span>
            </>
          )}
        </span>
      </div>
      <div className="recovery-part-meta">
        {len(c.diameter)} {lenSym}
        {c.mass !== null && <> · {fmtSi('mass', massSym, c.mass)} {massSym}</>}
        {' · '}
        {c.packedDiameter !== null || c.packedLength !== null
          ? <>packs {half(c.packedDiameter)} × {half(c.packedLength)} {lenSym}
              {unverified && <span className="recovery-mark" aria-hidden="true"> ‡</span>}</>
          : (
            <>
              packed size unpublished
              {/* The words beside it already say it; the mark only ties the row
                  to the footnote, so it is hidden rather than read as "double
                  dagger" (audit 2026-09-22). */}
              {unverified && <span className="recovery-mark" aria-hidden="true">‡</span>}
            </>
          )}
        {unverified && <> · {c.fitReason}</>}
      </div>
      {c.massExcluded && <div className="recovery-part-meta">Canopy mass unknown. This estimate excludes it, so descent may be faster.</div>}
      {c.keepsInstalledMass && <div className="recovery-part-meta">Canopy mass unknown. This estimate uses the fitted canopy’s mass. If the replacement is heavier, descent may be faster.</div>}
      {c.packingNote && <div className="recovery-part-meta">{c.packingNote}</div>}
    </li>
  );
}
