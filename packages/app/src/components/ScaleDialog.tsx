import { Note } from './Note.js';
import { CHUNK_LOAD_GUIDANCE } from '../services/lazyLoadFailure.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { RocketTree } from '@online-openrocket/engine';
import { NumField } from './NumField.js';
import { useBackdropClose, useDialog } from './useDialog.js';
import { usePrefs } from '../prefs/PrefsContext.js';
import { noticeComparison, noticeQuantity, fmtFieldValue, fmtSig, niceStep, siToUi, uiToSi } from '../prefs/units.js';
import { loadPresets, type Preset } from '../services/presets.js';
import { COMMON_CLASSES, classLabel } from '../services/motorDb.js';
import {
  maxBodyDiameter, mountBoreLimitMm, prepareScaledFinProblems, previewMounts, rocketLength, scaleRocket,
  type MountChoice, type MountPreview, type ScaleResult,
} from '../tree/scaleRocket.js';
import { lookupTable } from '../services/xmlUtil.js';
import { numOpt } from '../tree/nodeNum.js';
import { handoffFocus } from './useFocusHandoff.js';

/** The factor box's range, which every other way of setting the factor now honours too. */
const FACTOR_MIN = 0.01;
const FACTOR_MAX = 100;

/**
 * Scale the whole rocket — the upscale/downscale workflow Eric queued in
 * issues-2026-08-31a and released in c ("I read the research doc - overall, I
 * say 'go' - build it").
 *
 * Two ways in, because those are the two ways builders actually think about it
 * (his ruling, and the Apogee article's own workflow):
 *
 *  - a FACTOR, for "make it half size";
 *  - a TARGET BODY DIAMETER, for the real workflow — "I have 4 inch tube, what
 *    does this 2.6 inch plan become?" The catalogue dropdown fills that in
 *    from a tube you can actually buy, which is where a scale project starts:
 *    "find the nose cone first… factor = new tube OD ÷ original tube OD".
 *
 * The two fields are linked, exactly like desktop OpenRocket's "Scale from X
 * to Y" pair. Desktop then applies the change silently; this dialog says what
 * it is about to do to the motor mounts first, because a scaled mount usually
 * is not a motor you can buy.
 */
export function ScaleDialog({
  tree, assignedMotorDiameters, onApply, onSaveBackup, onClose, losesMeasurements = false, lossDetail,
}: {
  tree: RocketTree;
  losesMeasurements?: boolean;
  /**
   * WHAT this Scale would clear, so the Danger block above the buttons can name
   * the exact items (D7 §5, X01) rather than a generic list. The measured
   * figures as they stand, and whether any weighed pad mass exists anywhere
   * App strips one (working set, saved configurations, unmatched references).
   */
  lossDetail?: { massKg: number | null; cgM: number | null; padMass: boolean };
  /** Motor diameter (m) per mount id, for the "does it still fit" check. */
  assignedMotorDiameters: Record<string, number>;
  onApply: (result: ScaleResult) => void;
  onSaveBackup: () => void;
  onClose: () => void;
}) {
  const dialogRef = useDialog(onClose);
  const backdrop = useBackdropClose(onClose);
  const { prefs } = usePrefs();
  const closeButton = useRef<HTMLButtonElement>(null);
  const lenSym = prefs.units.length;

  const baseD = maxBodyDiameter(tree);
  const baseL = rocketLength(tree);

  const [factor, setFactor] = useState(2);
  const [snapMounts, setSnapMounts] = useState(false);
  const [tubes, setTubes] = useState<Preset[] | null>(null);
  const [catalogueFailed, setCatalogueFailed] = useState(false);
  const [catalogueAttempt, setCatalogueAttempt] = useState(0);
  /**
   * The chosen catalogue ROW, as an index into `tubeRows`, held so the <select>
   * is genuinely controlled. Pinning it to value="" instead reset the widget to
   * the placeholder after every change, which a mouse user never notices and a
   * keyboard user cannot get past: ArrowDown moves from the placeholder to the
   * first option, the value resets, and the next ArrowDown does the same again.
   *
   * A ROW, not a diameter, since v0.091: the list used to collapse every tube
   * within 0.1 mm to one entry, so picking a size applied the FIRST row's
   * diameter rather than the one you chose.
   */
  const [tubeRow, setTubeRow] = useState('');
  const [busy, setBusy] = useState(false);

  /**
   * Set the factor from anywhere that is NOT the catalogue, clearing the
   * catalogue selection with it — otherwise the select goes on naming a tube
   * whose OD contradicts the factor now in the box.
   *
   * One function because the pair was copied into two handlers and the third
   * entry point (the 0.5× / 2× buttons) was written without it, which is the
   * bug this replaces. A fourth entry point gets it for free.
   */
  const setFactorOffCatalogue = (f: number) => { setFactor(f); setTubeRow(''); };
  const factorRestore = { value: { factor, tubeRow }, apply: (before: { factor: number; tubeRow: typeof tubeRow }) => {
    setFactor(before.factor);
    setTubeRow(before.tubeRow);
  } };

  useEffect(() => {
    // `live` flag, copied from RecoverySizingPanel — the presets file is ~1.3 MB
    // and this dialog is closeable while it loads, so without it the resolve
    // sets state on an unmounted component (2026-09-08 audit).
    let live = true;
    loadPresets()
      // A finite OD (audit row 522): every later read here casts it to a number.
      .then((all) => { if (live) setTubes(all.filter((p) => p.kind === 'BodyTube'
        && numOpt(p, 'outsideDiameter') !== undefined)); })
      .catch(() => { if (live) setCatalogueFailed(true); });
    return () => { live = false; };
  }, [catalogueAttempt]);

  /**
   * Every catalogue tube, grouped by outside diameter — one <optgroup> per
   * 0.1 mm bucket, one <option> per real part inside it.
   *
   * It used to show ONE row per bucket with "(+N more)" after it, and the
   * owner reported the consequence: a specific tube could be unreachable. That
   * was not a corner case. Measured on the shipped data: 1,309 body tubes fall
   * into 215 buckets, so 1,094 rows were unselectable, one bucket holds 87 of
   * them, and his own example — Composite Warehouse "4 Inch Airframe" — sat
   * 13th of 13 behind a label reading "Always Ready Rocketry BT_3.90_48".
   * (The old comment here said the raw set held "246 values for 215 real
   * sizes", which is off by a factor of five and is what made the collapse
   * look harmless.)
   *
   * The bucketing itself is KEPT, as the grouping: it is what stops 53.98 mm
   * and 54.00 mm reading as two unrelated sizes, and it preserves the ordered
   * ladder of buyable diameters that made the list usable in the first place.
   * What changes is that the group is now openable instead of being a count.
   */
  const tubeRows = useMemo(
    () => [...(tubes ?? [])].sort((a, b) => (a['outsideDiameter'] as number) - (b['outsideDiameter'] as number)
      || String(a.manufacturer).localeCompare(String(b.manufacturer))
      || String(a.partNo).localeCompare(String(b.partNo))),
    [tubes],
  );

  const tubeGroups = useMemo(() => {
    const out: Array<{ key: number; od: number; rows: Array<{ i: number; p: Preset }> }> = [];
    tubeRows.forEach((p, i) => {
      const od = p['outsideDiameter'] as number;
      const key = Math.round(od * 10000);
      const last = out[out.length - 1];
      if (last && last.key === key) last.rows.push({ i, p });
      else out.push({ key, od, rows: [{ i, p }] });
    });
    return out;
  }, [tubeRows]);

  /**
   * Per-mount size decisions. Empty = every mount follows the global tick box,
   * which is the shape the owner asked for: "keep the snap to nearest motor
   * size toggle for people who do not know what they want."
   */
  const [choices, setChoices] = useState<Record<string, MountChoice>>(() => lookupTable({}));
  /** The typed Custom bore per mount (mm), while its Custom… row is showing. */
  const [custom, setCustom] = useState<Record<string, string>>(() => lookupTable({}));

  /** Which option the pulldown is sitting on for this mount. */
  const choiceValue = (m: MountPreview): string => {
    if (custom[m.id] !== undefined) return 'custom';
    const c = choices[m.id];
    if (c === undefined) return snapMounts && m.snappable ? 'nearest' : 'scaled';
    if (c === 'scaled' || c === 'nearest') return c;
    return COMMON_CLASSES.includes(c.boreMm) ? `c${c.boreMm}` : 'custom';
  };

  const onChooseMount = (m: MountPreview, value: string) => {
    // Custom… starts from today's bore to the millimetre — rounded DOWN when
    // rounding up would no longer fit the tube around it (`fitsRoom`). Where
    // not even 1 mm fits (a SOLID tube around it has no room at all) it starts
    // from today's bore, marked invalid, and resizes nothing: a choice is only
    // ever a bore that fits (`goodBore`). Rounded down there, the seed was a
    // bore of 0 or less, chosen with Apply on, and applied.
    const today = Math.round(m.finalBoreMm);
    const seed = m.maxBoreMm === null || fitsRoom(m, today) || m.maxBoreMm < 1
      ? today : Math.floor(m.maxBoreMm);
    setCustom((prev) => {
      const next = lookupTable(prev);
      if (value === 'custom') next[m.id] = String(seed);
      else delete next[m.id];
      return next;
    });
    setChoices((prev) => {
      const next = lookupTable(prev);
      if (value === 'custom') {
        if (goodBore(m, seed)) next[m.id] = { boreMm: seed };
        else delete next[m.id];
      }
      else if (value.startsWith('c')) next[m.id] = { boreMm: Number(value.slice(1)) };
      else next[m.id] = value as MountChoice;
      return next;
    });
  };

  /**
   * Whether a bore fits inside the part around the mount once scaled (audit
   * 2026-09-22) — see `MountPreview.maxBoreMm`, null where its bore is unknown.
   * Nothing checked it before: a 380 mm custom bore
   * previewed as "resized" in a 98 mm rocket and applied a motor tube four
   * times the airframe's width.
   */
  const fitsRoom = (m: MountPreview, boreMm: number) => boreMm <= mountBoreLimitMm(m);
  /** A size someone CHOSE, or the snap picked, that does not fit. */
  const overflows = (m: MountPreview) => m.targetBoreMm !== null && !fitsRoom(m, m.targetBoreMm);
  /** A bore that can be chosen for this mount: a real, positive one that fits. */
  const customBoreMax = (m: MountPreview) => siToUi('motorDimensions', prefs.units.motorDimensions, mountBoreLimitMm(m) / 1000);
  const customBoreLimit = (m: MountPreview) => {
    const limit = mountBoreLimitMm(m) / 1000;
    const display = fmtFieldValue(customBoreMax(m), prefs.fieldPrecision);
    const dual = noticeQuantity('motorDimensions', limit, prefs.units, {
      preserveSmall: false,
      ...(m.maxBoreMm !== null && m.maxBoreMm < 1 ? { otherDigits: 12 } : {}),
    });
    return `${display} ${prefs.units.motorDimensions}${dual.slice(dual.indexOf(' ('))}`;
  };
  const goodBore = (m: MountPreview, mm: number) => Number.isFinite(mm) && mm > 0 && fitsRoom(m, mm);
  /** The Custom box holds something that cannot be applied (it is not). */
  const customBad = (m: MountPreview) => {
    const raw = custom[m.id];
    if (raw === undefined) return false;
    return !goodBore(m, Number(raw));
  };
  /** Why NO size fits, where none does (`maxBoreMm` 0) — not "at most 0.0 mm". */
  const noRoomWhy = (m: MountPreview) => (m.inSolidTube ? 'is solid (filled)' : 'has no room left inside it');

  const onCustomBore = (m: MountPreview, raw: string) => {
    setCustom((prev) => lookupTable({ ...prev, [m.id]: raw }));
    const mm = Number(raw);
    // An empty, nonsense or oversized box must not resize anything; hold the
    // last good value rather than snapping the preview back to the scaled size
    // mid-type. The box is marked invalid instead (`customBad`).
    if (goodBore(m, mm)) {
      setChoices((prev) => lookupTable({ ...prev, [m.id]: { boreMm: mm } }));
    }
  };

  const targetD = baseD * factor;
  const mounts = useMemo(
    () => previewMounts(tree, factor, { assignedMotorDiameters, snapMounts, mountChoices: choices }),
    [tree, factor, assignedMotorDiameters, snapMounts, choices],
  );
  const snappable = mounts.filter((m) => m.snappable);
  // Not a SOLID mount's motor: no motor fits it, scaled or not, and its own
  // line says so — the scale lost nothing, and a new motor is no remedy.
  const lostMotors = mounts.filter((m) => !m.motorStillFits && m.verdict !== 'solid');

  // `places` is what each line showed in mm; `sig` keeps a metre or foot figure
  // from collapsing under it — at a fixed one decimal a 98 mm airframe read
  // "0.1 m", and the summary "1 × 0.1 m becomes 2 × 0.2 m" (audit 2026-09-22).
  const fmt = (si: number, places = 1, sig = 3) => fmtSig(siToUi('length', lenSym, si), sig, places);

  const apply = () => {
    if (busy || !usable) return;
    setBusy(true);
    onApply(scaleRocket(tree, factor, { snapMounts, assignedMotorDiameters, mountChoices: choices, units: prefs.units }));
    onClose();
  };

  /**
   * The factor box's own limits, held on EVERY way in (audit 2026-09-22): the
   * box refused anything outside 0.01-100, but the target diameter and the
   * catalogue could set any factor at all, and Apply took it.
   */
  const factorInRange = Number.isFinite(factor) && factor >= FACTOR_MIN && factor <= FACTOR_MAX;
  const checkScaledFins = useMemo(() => prepareScaledFinProblems(tree, prefs.units), [tree, prefs.units]);
  const finProblems = useMemo(() => factorInRange ? checkScaledFins(factor) : [], [checkScaledFins, factor, factorInRange]);
  const usable = factorInRange && factor !== 1 && baseD > 0 && !mounts.some(overflows) && finProblems.length === 0;

  return (
    <div className="prefs-overlay" role="presentation" {...backdrop}>
      <div
        className="prefs-dialog panel"
        role="dialog"
        aria-modal="true"
        aria-label="Scale rocket"
        ref={dialogRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
          <h2 style={{ flex: 1 }}>Scale rocket</h2>
          <button ref={closeButton} className="file-btn" onClick={onClose} aria-label="Close scale dialog">✕ Close</button>
        </div>

        <div role="alert">{catalogueFailed && <>Could not load the catalogue. You can still scale by diameter or factor. {CHUNK_LOAD_GUIDANCE}{' '}
          <button type="button" onClick={e => {
            handoffFocus(e.currentTarget, closeButton.current);
            setCatalogueFailed(false); setCatalogueAttempt(n => n + 1);
          }}>Retry</button>
        </>}</div>
        {baseD <= 0 ? (
          <p className="comp-stats">
            This design has no body tube, nose cone or transition to measure, so there is
            nothing to scale from. Add an airframe first.
          </p>
        ) : (
          <>
            <p className="comp-stats" style={{ marginTop: 0 }}>
              Every length, diameter, wall, fin and position is multiplied by one factor.
              It lands as a single step, so Ctrl+Z puts the design back.
            </p>

            <div className="field">
              {/* The htmlFor is live again: NumField now takes an `id` and puts it
                  on the real <input>. Before, it pointed at nothing (the wrapper
                  div is not labelable) so clicking this label did nothing, while
                  the <select>'s label below worked — and simply deleting the
                  dangling attribute would have left that behaviour unchanged.

                  NO ariaLabel on these two fields, deliberately. An aria-label
                  BEATS an associated <label> in the accessible-name
                  computation, so "Scale factor" would replace the visible
                  "Scale by" — WCAG 2.5.3 label-in-name, and a voice-control
                  user saying "click Scale by" matches nothing. In LaunchPanel
                  ariaLabel is right, because those labels are NOT associated
                  and the aria-label is the only name there is. PropertyPanel
                  wires its labels (2026-09-22) but keeps its aria-labels,
                  because a label names one control and each field's slider
                  needs the same name. */}
              <label htmlFor="scale-factor">Scale by</label>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <NumField
                  id="scale-factor"
                  value={factor}
                  restore={factorRestore}
                  onCommit={(v) => { if (v !== null && v > 0) setFactorOffCatalogue(v); }}
                  min={FACTOR_MIN}
                  max={FACTOR_MAX}
                  step={0.05}
                />
                <span className="comp-stats" style={{ whiteSpace: 'nowrap' }}>
                  × &nbsp;({(factor * 100).toFixed(1)} %)
                </span>
                {[0.5, 2].map((f) => (
                  <button
                    key={f}
                    type="button"
                    className="file-btn"
                    onClick={() => setFactorOffCatalogue(f)}
                  >
                    {f}×
                  </button>
                ))}
              </div>
            </div>

            <div className="field">
              <label htmlFor="scale-target">New body diameter ({lenSym})</label>
              <NumField
                id="scale-target"
                value={siToUi('length', lenSym, targetD)}
                restore={factorRestore}
                onCommit={(v) => {
                  if (v === null || !(v > 0)) return;
                  const si = uiToSi('length', lenSym, v);
                  // The box already refuses a diameter outside the factor's
                  // range; the clamp only absorbs the unit round trip's noise.
                  if (si > 0 && baseD > 0) {
                    setFactorOffCatalogue(Math.min(FACTOR_MAX, Math.max(FACTOR_MIN, si / baseD)));
                  }
                }}
                // The factor box's range, as a diameter: typing one this box
                // cannot scale to is refused here, not at Apply (audit 2026-09-22).
                min={siToUi('length', lenSym, baseD * FACTOR_MIN)}
                max={siToUi('length', lenSym, baseD * FACTOR_MAX)}
                // A millimetre's worth in every unit. A fixed 1 was a metre in
                // metres, and one ▴ scaled a 98 mm airframe ×11.2 (audit
                // 2026-09-22) — the rule PropertyPanel's fields already follow.
                step={niceStep(siToUi('length', lenSym, 0.001))}
              />
              <span className="comp-stats">
                The widest body diameter is {fmt(baseD)} {lenSym} today. Type what you are
                building it in and the factor follows — that is how a scale project actually
                starts: find the tube, then let everything else follow it.
              </span>
            </div>

            <div className="field">
              <label htmlFor="scale-tube">…or pick a tube from the catalogue</label>
              <select
                id="scale-tube"
                value={tubeRow}
                disabled={!tubes}
                onChange={(e) => {
                  setTubeRow(e.target.value);
                  // The placeholder is a real option with value="" — and
                  // `Number('')` is 0, so re-selecting it used to index
                  // tubeRows[0]. That list is sorted ascending by outside
                  // diameter, so "clear the tube choice" silently set the
                  // factor from the SMALLEST tube in the catalogue: on a 98 mm
                  // design the Apply button read "Scale to 5.1 %", and
                  // setFactorOffCatalogue never ran to undo it.
                  if (e.target.value === '') return;
                  const row = tubeRows[Number(e.target.value)];
                  // The chosen row's OWN diameter, not its group's. Applying
                  // the group's first row moved the factor by up to 0.3 %
                  // against the part actually named on screen.
                  const od = row ? (row['outsideDiameter'] as number) : 0;
                  if (od > 0 && baseD > 0) setFactor(od / baseD);
                }}
              >
                <option value="">
                  {catalogueFailed ? 'Catalogue unavailable' : tubes === null
                    ? 'Loading the catalogue…'
                    : `${tubeRows.length} tubes in ${tubeGroups.length} sizes — choose one`}
                </option>
                {tubeGroups.map((g) => (
                  // Three decimals in inches: at two, 0.254 mm of resolution
                  // makes distinct sizes print the same number. And four
                  // significant figures in any unit: at a fixed two decimals
                  // the 215 sizes printed as 22 labels in metres ("0.03 m"
                  // named 30 of them) and 51 in feet; at four figures every
                  // unit shows all 215 (measured on the shipped catalogue).
                  <optgroup key={g.key} label={`${fmt(g.od, lenSym === 'in' ? 3 : 2, 4)} ${lenSym}`}>
                    {g.rows.map(({ i, p }) => (
                      <option key={i} value={i}>
                        {p.manufacturer} {p.partNo}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>

            <p className="comp-stats">
              <strong>{fmt(baseL, 0)} × {fmt(baseD)} {lenSym}</strong>
              {' becomes '}
              <strong>{fmt(baseL * factor, 0)} × {fmt(targetD)} {lenSym}</strong>
              {'. Solid parts keep their material, so their mass goes as the cube — about '}
              {(factor ** 3).toFixed(2)}×. A parachute does not: its canopy is fabric of a fixed
              thickness, so it scales with its area, which is right for a real build and means
              the design is no longer exactly similar. If landing mass scaled with the cube of the
              factor, descent speed would be about {Math.sqrt(factor).toFixed(2)}× as high.
              Parts that keep their size can make a downscaled rocket land faster. Size the canopy for the new landing mass.
            </p>

            {mounts.length > 0 && (
              <div className="field">
                {/* A caption, not a <label> (audit 2026-09-30): a <ul> is not
                    labelable, so the label named nothing and the list had no
                    name. The list takes this caption as its name instead. */}
                <span id="scale-mounts" className="field-caption">Motor mounts</span>
                <ul aria-labelledby="scale-mounts" className="comp-stats" style={{ margin: 0, paddingLeft: 18 }}>
                  {mounts.map((m) => (
                    <li key={m.id}>
                      {m.name}{m.noBoreReason === 'wall' ? null : <>: </>}{m.noBoreReason === 'wall' ? null : m.motorFitOutsideMm !== null
                        ? <>scaled outside diameter <strong>{noticeQuantity('motorDimensions', m.motorFitOutsideMm / 1000, prefs.units)}</strong>.
                          The file’s bore was estimated. Measure the actual bore before building.</>
                        : <>{m.boreMm <= 0 ? 'no bore' : noticeQuantity('motorDimensions', m.boreMm / 1000, prefs.units)} →{' '}
                          <strong>{m.finalBoreMm <= 0 ? 'no bore' : noticeQuantity('motorDimensions', m.finalBoreMm / 1000, prefs.units)}</strong></>}
                      {/* One discriminant, computed in previewMounts — see
                          MountPreview.verdict. Re-deriving it here from
                          onStandardClass/snappable/isAirframe is what let this
                          list and the post-apply note disagree about an
                          off-class airframe mount with the snap unticked. */}
                      {m.verdict === 'assumed-bore' ? null : m.verdict === 'solid'
                        ? m.noBoreReason === 'wall'
                          ? <> — its wall reaches or passes its radius, so it has no bore.
                            Reduce its wall thickness to fit a motor.</>
                          : <> — solid (filled), so it has no bore and no motor fits it, scaled or
                          not. Untick Solid (filled) on it to make it a tube.</>
                        : m.verdict === 'resized'
                        ? <> — the {noticeQuantity('motorDimensions', m.targetBoreMm! / 1000, prefs.units)} mount you chose.</>
                        : m.verdict === 'on-class'
                        ? <> — a standard {classLabel(m.nearestMm)} mm.</>
                        : m.verdict === 'snapped'
                          ? <> — snapped {m.nearestMm > m.scaledBoreMm ? 'up' : 'down'} from{' '}
                            {m.scaledBoreMm <= 0 ? 'no bore' : noticeQuantity('motorDimensions', m.scaledBoreMm / 1000, prefs.units)} to the
                            standard {classLabel(m.nearestMm)} mm.</>
                          : m.verdict === 'airframe-left'
                            ? <> — not a motor size you can buy (nearest is{' '}
                              {classLabel(m.nearestMm)} mm), and this mount <em>is</em> the
                              airframe, so it is left for you to resize.</>
                            : <> — not a motor size you can buy; nearest is{' '}
                              {classLabel(m.nearestMm)} mm.</>}
                      {!m.motorStillFits && m.motorMm !== null && m.verdict !== 'solid' && (
                        <> <strong>The {noticeQuantity('motorDimensions', m.motorMm / 1000, prefs.units)} motor loaded in it will no longer
                          fit.</strong>
                          {m.verdict === 'snapped' && m.motorFitsUnsnapped && (
                            <> Snapping is what loses it — the scaled{' '}
                              {noticeQuantity('motorDimensions', m.scaledBoreMm / 1000, prefs.units)} bore still takes it.</>
                          )}</>
                      )}
                      {/* Why Apply is off: the size chosen (or snapped to) no
                          longer fits the part around it — `usable`. */}
                      {overflows(m) && (m.hardMaxBoreMm < (m.maxBoreMm ?? Infinity)
                        ? <> <strong>The chosen mount bore exceeds the property field's hard limit of {noticeQuantity('motorDimensions', m.hardMaxBoreMm / 1000, prefs.units)}. Choose a smaller bore.</strong></>
                        : m.maxBoreMm === 0
                        ? <> <strong>A {noticeQuantity('motorDimensions', m.finalBoreMm / 1000, prefs.units)} mount does not fit inside the
                          part around it once scaled — that part {noRoomWhy(m)}, so no size does.</strong>
                          {' '}Choose the scaled size.</>
                        : <> <strong>{noticeComparison('motorDimensions', m.finalBoreMm / 1000, m.maxBoreMm! / 1000, prefs.units)[0].startsWith('just ')
                          ? <>The mount is just over the {noticeQuantity('motorDimensions', m.maxBoreMm! / 1000, prefs.units)} maximum bore and does not fit inside the part around it once scaled.</>
                          : <>A {noticeQuantity('motorDimensions', m.finalBoreMm / 1000, prefs.units)} mount does not fit inside the part around it once scaled — at most {noticeQuantity('motorDimensions', m.maxBoreMm! / 1000, prefs.units)} does.</>}</strong>
                          {' '}Choose the scaled size or a smaller one.</>
                      )}
                      {m.choosable && (
                        <div style={{ marginTop: 4 }}>
                          <label
                            htmlFor={`mount-size-${m.id}`}
                            style={{ marginRight: 6 }}
                          >
                            Mount size
                          </label>
                          <select
                            id={`mount-size-${m.id}`}
                            value={choiceValue(m)}
                            onChange={(e) => onChooseMount(m, e.target.value)}
                          >
                            <option value="scaled">
                              Scaled size ({m.scaledBoreMm <= 0 ? 'no bore' : noticeQuantity('motorDimensions', m.scaledBoreMm / 1000, prefs.units, { parenthesized: true })})
                            </option>
                            {/* A size that would not fit the tube around the
                                mount is offered but greyed (`fitsRoom`). */}
                            <option value="nearest" disabled={!fitsRoom(m, m.nearestMm)}>
                              Nearest standard ({classLabel(m.nearestMm)} mm)
                            </option>
                            <optgroup label="Standard sizes">
                              {COMMON_CLASSES.map((c) => (
                                <option key={c} value={`c${c}`} disabled={!fitsRoom(m, c)}>
                                  {classLabel(c)} mm
                                </option>
                              ))}
                            </optgroup>
                            <option value="custom">Custom…</option>
                          </select>
                          {m.maxBoreMm === null && (
                            <> Available bore is unknown; check that the mount fits before building.</>
                          )}
                          {custom[m.id] !== undefined && (
                            <>
                              {' '}
                              {/* Use the shared decimal parser, invalid-draft styling and blur reset;
                                  a native number input hides rejected text as empty (audit 2026-10-11, S3b-g2). */}
                              <span className="inline-numfield" style={{ display: 'inline-block', width: 90 }}>
                                <NumField
                                  step={niceStep(siToUi('motorDimensions', prefs.units.motorDimensions, 0.001))}
                                  min={siToUi('motorDimensions', prefs.units.motorDimensions, m.maxBoreMm !== null && m.maxBoreMm > 0 && m.maxBoreMm < 1 ? 0 : 0.001)}
                                  max={customBoreMax(m)}
                                  validate={value => goodBore(m, uiToSi('motorDimensions', prefs.units.motorDimensions, value) * 1000)}
                                  ariaLabel={`Custom mount bore for ${m.name}, ${prefs.units.motorDimensions}`}
                                  invalid={customBad(m)}
                                  value={siToUi('motorDimensions', prefs.units.motorDimensions, Number(custom[m.id]) / 1000)}
                                  restore={{ value: { draft: custom[m.id]!, choice: choices[m.id] }, apply: before => {
                                    setCustom(prev => lookupTable({ ...prev, [m.id]: before.draft }));
                                    setChoices(prev => {
                                      const next = lookupTable(prev);
                                      if (before.choice) next[m.id] = before.choice;
                                      else delete next[m.id];
                                      return next;
                                    });
                                  } }}
                                  onCommit={value => {
                                    if (value === null) return;
                                    const mm = prefs.units.motorDimensions === 'mm' ? value : uiToSi('motorDimensions', prefs.units.motorDimensions, value) * 1000;
                                    if (goodBore(m, mm)) onCustomBore(m, String(mm));
                                  }}
                                />
                              </span>
                              {' '}{prefs.units.motorDimensions}
                              {m.maxBoreMm !== null && (m.maxBoreMm === 0
                                ? <> — no size fits inside the part around it, which {noRoomWhy(m)}</>
                                : <> — at most {customBoreLimit(m)} fits inside the part around it</>
                              )}
                            </>
                          )}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
                {snappable.length > 0 && (
                  <label style={{ display: 'flex', gap: 6, alignItems: 'flex-start', marginTop: 6 }}>
                    <input
                      type="checkbox"
                      checked={snapMounts}
                      onChange={(e) => setSnapMounts(e.target.checked)}
                    />
                    <span className="comp-stats">
                      Snap each mount to the nearest standard motor size, keeping its wall
                      thickness. Leave this off to get the true geometric scale and choose the
                      mount yourself — the nearest size is not always the right one.
                    </span>
                  </label>
                )}
              </div>
            )}

            {!losesMeasurements && (
              <p className="comp-stats">
                The <strong>Measured mass &amp; CG</strong> box is cleared, and so is every{' '}
                <strong>weighed pad mass</strong> on Motors &amp; Configuration, because they describe a
                rocket that will no longer exist. Ctrl+Z cannot put them back — undo covers the
                design tree — so write those numbers down first if you want them.
              </p>
            )}

            <p className="comp-stats">
              <strong>Kept at their own size:</strong> camera shrouds (the camera does not scale)
              and rail buttons (they come in fixed sizes — micro, mini, 1010, 1515, unistrut), and
              a launch lug&rsquo;s bore, which is the launch rod&rsquo;s. They move to their new
              stations. <strong>Never scaled:</strong> angles, fin and instance counts, densities,
              drag coefficients, finish, motor choice, deployment settings, launch conditions.
            </p>

            <p className="comp-stats">
              What no simulator can scale: Reynolds number, the ratio of inertia to aerodynamic
              moment, and surface finish. The flight is recomputed for the new size rather than
              assumed — which is the point of doing it here rather than on a photocopier — but a
              big downscale can fly worse than the arithmetic suggests.
            </p>

            {!factorInRange && (
              <p className="file-note file-note-warn">
                That is a factor of {fmtSig(factor, 3)}× — this dialog scales between{' '}
                {FACTOR_MIN}× and {FACTOR_MAX}×. Choose a tube nearer this rocket&rsquo;s size.
                {/* "Not applied" said in words, not only by the disabled button (D7 §5, X03). */}
                {' '}Nothing is scaled until then.
              </p>
            )}

            {lostMotors.length > 0 && (
              <p className="file-note file-note-warn">
                A loaded motor will not fit the scaled mount. The design still scales; pick a new
                motor on Motors &amp; Configuration afterwards.
              </p>
            )}

            {/* Always mounted (audit 2026-09-22): an alert inserted with its
                text already in place is announced unreliably. */}
            <div className="scale-fin-alert" role="alert">
              {finProblems.length > 0 && (
                <div className="file-note file-note-warn">
                  {finProblems.map((problem, i) => <p key={i}>{problem}</p>)}
                </div>
              )}
            </div>

            {/* The irrecoverable items sit IMMEDIATELY above Scale, beside the
                backup button, and only when there is something to lose (D7 §5,
                X01): a permanently red generic paragraph teaches people to skip it. */}
            {losesMeasurements && (
              <Note tier="danger" className="comp-stats scale-loss">
                <p style={{ margin: 0 }}>
                  Scaling clears these, and Ctrl+Z cannot put them back — undo covers the design
                  tree — because they describe a rocket that will no longer exist:
                </p>
                <ul style={{ margin: '4px 0', paddingLeft: 18 }}>
                  {(!lossDetail || lossDetail.massKg !== null || lossDetail.cgM !== null) && (
                    <li>
                      the <strong>Measured mass &amp; CG</strong> box
                      {lossDetail && (lossDetail.massKg !== null || lossDetail.cgM !== null) && (
                        <>: {[
                          lossDetail.massKg !== null
                            ? `mass ${noticeQuantity('mass', lossDetail.massKg, prefs.units)}` : null,
                          lossDetail.cgM !== null
                            ? `CG ${noticeQuantity('length', lossDetail.cgM, prefs.units)}` : null,
                        ].filter(Boolean).join(', ')}</>
                      )}
                    </li>
                  )}
                  {(!lossDetail || lossDetail.padMass) && (
                    <li>every <strong>weighed pad mass</strong> on Motors &amp; Configuration</li>
                  )}
                </ul>
                <p style={{ margin: 0 }}>
                  Write those numbers down, or save a .ork backup first — the file keeps them.
                </p>
              </Note>
            )}

            <div className="modal-actions">
              <button className="file-btn" onClick={onSaveBackup}>
                Save a .ork backup first
              </button>
              <button
                className="file-btn file-btn-primary"
                onClick={apply}
                disabled={!usable}
              >
                Scale to {(factor * 100).toFixed(1)} %
              </button>
              <button className="file-btn" onClick={onClose}>Cancel</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
