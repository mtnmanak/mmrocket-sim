import { effectiveSafetyLimits, type SafetyLimits } from '../services/safetyLimits.js';
import { candidateDelayText } from '../services/batchLoadout.js';
import { formatThrustToWeight } from '../services/runDisplay.js';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { usePrefs } from '../prefs/PrefsContext.js';
import { RULER_LEFT, RULER_TOP } from './TreeSchematic.js';
import { ROLL_COL } from './RollControl.js';
import { fmtSi, type Quantity } from '../prefs/units.js';
import {
  formatRunStability, formatStability, hasAerodynamicForce, hasLoadedCg, runStabilityState, runStoppedEarly, shownCp, shownStability,
  designStabilityReadout, stabilityPercent, stabilityState,
  type DesignStaticInfo, type SimRun, type StabilityUnit,
  mainFlightStoppedClimbing, reachedApogeeAt,
} from '../services/simReport.js';
import { recoveryMassTitle, type RecoveryMass } from '../services/recoveryMass.js';
import { CD_REFERENCE_MACH } from '../services/designCd.js';
import { guideExitValueSource } from '../services/guideExitValues.js';
import { UnitChip } from './UnitChip.js';
import { STABILITY_CLASS, STABILITY_GLYPH, STABILITY_WORD } from './stabilityWording.js';

export function stabilityGlyphClass(cal: number | null | undefined, floorCal?: number, limits?: SafetyLimits) {
  const st = stabilityState(cal, floorCal, limits);
  // `null` means "not known", and it used to fall through to the ✓ — so an
  // absent or non-finite margin painted the same green tick as a good one.
  // Unknown gets its own neutral glyph. Words also name every tier to screen
  // readers, where a triangle alone is meaningless (audit 2026-10-11, S2-5).
  return st === null ? { glyph: '–', cls: 'stability-unknown', label: 'unknown', short: false }
    : { glyph: STABILITY_GLYPH[st], cls: STABILITY_CLASS[st],
      label: st === 'ok' ? 'stable' : STABILITY_WORD[st], short: st === 'short-ok' };
}

function Tile({ label, value, unit, quantity, className, title }: {
  label: string;
  value: ReactNode;
  unit?: string;
  /** When set, the unit is a click-to-change chip for this quantity group. */
  quantity?: Quantity;
  className?: string;
  /** Hover/long-press explanation for the tile as a whole. */
  title?: string;
}) {
  return (
    <div className="stat-tile" title={title}>
      <div className="stat-label">{label}</div>
      <div className={`stat-value ${className ?? ''}`}>
        {value}
        {quantity
          ? <span className="stat-unit"><UnitChip quantity={quantity} /></span>
          : unit && <span className="stat-unit">{unit}</span>}
      </div>
    </div>
  );
}

/** Reference Mach for the design-tab drag coefficient; defined beside the sweep (services/designCd.ts). */
export { CD_REFERENCE_MACH };

export function DesignStats({ info, maxDiameterM = info.refDiameter, motorLabel, cd, recovery, unresolvedLoadout }: {
  info: DesignStaticInfo;
  maxDiameterM?: number | null;
  motorLabel?: string;
  /**
   * Power-off total Cd at CD_REFERENCE_MACH, or null while it is unavailable.
   * Added 2026-08-23: the owner pointed out that with no Cd anywhere on the
   * Design tab, setting a Cd override changed nothing the user could see —
   * the whole override feature had no feedback loop.
   */
  cd?: number | null;
  /** {@link RecoveryMass} for the current motor set; omitted = not computed. */
  recovery?: RecoveryMass;
  unresolvedLoadout?: string | null;
}) {
  const { prefs } = usePrefs();
  const len = prefs.units.length;
  const mass = prefs.units.mass;
  const dryCgAvailable = info.massEmpty > 0 && Number.isFinite(info.cgEmpty);
  // No aerodynamic normal force -> the CP and the margin are artefacts, not
  // answers (see hasAerodynamicForce). Report them as unavailable rather than
  // printing a number the design does not support.
  const aero = hasAerodynamicForce(info);
  const loadedCg = hasLoadedCg(info);
  const safety = effectiveSafetyLimits(info.safetyLimits);
  const marginAvailable = aero && loadedCg;
  const { glyph, cls, label: stabilityLabel, short } = stabilityGlyphClass(
    marginAvailable ? shownStability(info) : null, info.stabilityFloorCal, safety);
  const pct = marginAvailable ? stabilityPercent(info) : null;
  const margin = marginAvailable ? designStabilityReadout(info) : null;
  const percent = pct === null ? null : designStabilityReadout(info, 'pct');
  // Only worth showing when the clocking actually changes the answer: three or
  // more fins measure identically swept or not.
  const planeDiffers = info.cpWorst !== undefined
    && Math.abs(info.cpWorst - info.cp) > 1e-9;
  return (
    <>
      <div className="stat-row">
        <Tile label="Length" value={fmtSi('length', len, info.length, 3)} quantity="length" />
        <Tile label="Max diameter" value={maxDiameterM === null ? '—' : fmtSi('length', len, maxDiameterM, 3)}
          quantity={maxDiameterM === null ? undefined : 'length'} />
        <Tile label="Mass (empty)" value={fmtSi('mass', mass, info.massEmpty)} quantity="mass" />
        {unresolvedLoadout
          ? <Tile label="Mass (loaded)" value="Unavailable" title={unresolvedLoadout} className="stat-value-muted" />
          : <Tile label="Mass (loaded)" value={fmtSi('mass', mass, info.mass)} quantity="mass" />}
        {/*
          Recovery weight sits HERE, right of the loaded mass, because the two
          are read together: the pair is what tells a flyer that the number to
          size a canopy on is the lighter one. It needs a motor — the spent
          casing is part of the answer — so with none loaded it says so rather
          than printing the dry mass and letting it be mistaken for the real
          figure. See services/recoveryMass.ts for the 8.786 vs 11.7 kg case
          that prompted it.
        */}
        {recovery && (
          <Tile
            label={recovery.state === 'ok' && recovery.estimate ? 'Recovery weight (estimate)' : 'Recovery weight'}
            value={recovery.state === 'ok'
              ? fmtSi('mass', mass, recovery.mass)
              : recovery.state === 'no-motor' ? 'load a motor' : unresolvedLoadout ?? '—'}
            quantity={recovery.state === 'ok' ? 'mass' : undefined}
            className={recovery.state === 'ok' ? '' : 'stat-value-muted'}
            title={recoveryMassTitle(recovery)}
          />
        )}
        {motorLabel && <Tile label="Motor" value={motorLabel} />}
      </div>
      <div className="stat-row">
        <Tile label="CG (empty)" value={dryCgAvailable ? fmtSi('length', len, info.cgEmpty, 3) : '—'}
          quantity={dryCgAvailable ? 'length' : undefined} />
        <Tile label="CG (loaded)" value={loadedCg ? fmtSi('length', len, info.cg, 3) : '—'}
          quantity={loadedCg ? 'length' : undefined} />
        <Tile
          label="CP"
          value={aero ? fmtSi('length', len, shownCp(info), 3) : '—'}
          quantity={aero ? 'length' : undefined}
        />
        <Tile
          label="Stability"
          value={loadedCg ? <><span aria-hidden="true">{glyph}</span><span className={short ? undefined : 'sr-only'}>{stabilityLabel} </span> {margin?.value ?? 'no lift yet'}</> : '—'}
          unit={margin?.unit}
          className={cls}
        />
        {/* The All-stats drawer is the "everything" view, so it has a tile for
            each form whatever the stability-unit preference, and the two must
            not both read "Stability". Near a limit either one shows words or
            calibers instead of a figure that would round onto the limit. */}
        <Tile
          label="Stability (of length)"
          value={percent?.value ?? '—'}
          unit={percent?.unit}
          className={cls}
        />
        {/* The single-plane figure, kept because the swept one deliberately
            cannot see it. CP and Stability above are the most-forward CP over
            a full roll sweep, which is clocking-independent — right for a
            safety readout, and exactly why rotating a camera shroud no longer
            moves them. This tile is where that still shows: mount a shroud on
            the side and THIS number moves while the headline holds at the
            worst case. Hidden when the two agree, which is every symmetric
            design, so it does not add a tile to rockets it tells nothing
            about. */}
        {aero && planeDiffers && (
          <Tile
            label="CP in this plane"
            value={fmtSi('length', len, info.cp, 3)}
            quantity="length"
          />
        )}
        <Tile
          label={`Cd (M${CD_REFERENCE_MACH})`}
          value={cd === null || cd === undefined ? '—' : cd.toFixed(3)}
        />
      </div>
      {/*
        Moments of inertia (v0.088). Loaded, about the CG, in kg·m² — rendered
        raw rather than through a UnitChip, because there is no `inertia`
        quantity group and adding one would put a persisted unit preference on
        the screen for a quantity almost nobody switches.

        These are here because they were the quantity NOTHING displayed. A
        covering mass override scaled the mass and left the inertia summing the
        children's geometric masses, and the defect survived two years precisely
        because no screen, no export except the flight-data XLSX, and not even
        desktop OpenRocket's design tab shows the number. Publishing it is what
        makes the fix checkable by the person whose rocket it is.

        Roll is the axis a canted fin set spins the rocket about; pitch is the
        one that governs weathercocking, which is why a wrong value shows up as
        downwind drift long before it shows up in apogee.
      */}
      <div className="stat-row">
        <Tile label="Roll inertia (loaded)"
          value={fmtInertia(info.rotationalInertia)} unit="kg·m²" />
        <Tile label="Pitch inertia (loaded)"
          value={fmtInertia(info.longitudinalInertia)} unit="kg·m²" />
      </div>
    </>
  );
}

/**
 * Inertia spans orders of magnitude across the designs this app sees — a BT-5
 * micro is ~1e-7 kg·m² on roll while a 6-inch two-stage is ~1e-1 on pitch — so
 * a fixed number of decimal places prints either "0.000" or a wall of digits.
 * Four significant figures, and exponent notation once a fixed-point rendering
 * would round to nothing.
 */
function fmtInertia(v: number): string {
  if (!Number.isFinite(v)) return '—';
  if (v === 0) return '0';
  return Math.abs(v) < 1e-4 ? v.toExponential(3) : v.toPrecision(4);
}

/**
 * Floating stats chip on the design canvas (S1, batch 08-21c): the five
 * numbers the owner checks constantly, overlaid on canvas sky so the stat grid
 * can live in a drawer. Read-only by design — units follow preferences but
 * the chip offers no unit chips (that's the drawer's job).
 */
/** Where the chip sits and whether it's folded to the one-line pill —
 *  remembered so it stays where the user put it (batch 08-21e). */
const CHIP_KEY = 'online-openrocket.chip.v1';

function loadChipState(): { x: number; y: number; folded: boolean; positioned: boolean } {
  try {
    const raw = localStorage.getItem(CHIP_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<ReturnType<typeof loadChipState>>;
      // eslint-disable-next-line mmr/compound-number-guard -- the chip’s screen coordinates come from JSON
      if (typeof p.x === 'number' && typeof p.y === 'number') {
        return { x: p.x, y: p.y, folded: p.folded === true, positioned: p.positioned !== false };
      }
    }
  } catch { /* fall through */ }
  // Clear of the 2D view's ruler gutters and roll column — the chip is the
  // one thing on the canvas that starts in the top-left corner, which is
  // exactly where the rulers now meet. (v0.076 moved the 3D view's buttons
  // out from under this chip for the same reason.) A position the user has
  // dragged to is stored and wins; this is only where it starts.
  return { x: ROLL_COL + RULER_LEFT + 8, y: RULER_TOP + 8, folded: false, positioned: false };
}

/**
 * Keep the chip inside the VISIBLE canvas: the stage, less whatever the All
 * Stats drawer is covering at the bottom.
 *
 * `covered` is the point of this. The drawer paints over the chip (z-index 3
 * against the chip's 2), so a chip clamped to the whole stage can be dragged —
 * or restored from storage — into the drawer's footprint and simply disappear,
 * with no reset control to get it back. That is half of the owner's
 * 2026-09-01 "there is almost no way to fit it in the canvas window".
 * @internal Exported for components/StatsChip.test.tsx; no other module imports it.
 */
export function clampToVisible(
  { x, y, hostW, hostH, elW, elH, covered }:
  { x: number; y: number; hostW: number; hostH: number; elW: number; elH: number; covered: number },
): { x: number; y: number } {
  return {
    x: Math.min(Math.max(0, x), Math.max(0, hostW - elW)),
    y: Math.min(Math.max(0, y), Math.max(0, hostH - covered - elH)),
  };
}

export function StatsChip({ info, drawerOpen = false, tight = false, unresolvedLoadout }: {
  info: DesignStaticInfo;
  drawerOpen?: boolean;
  unresolvedLoadout?: string | null;
  /**
   * The canvas is too short to carry an unfolded chip (App's own
   * `drawerAutoState` verdict). A SECOND reason to fold, and it has to be
   * here: once the drawer auto-collapses on a short window the chip would
   * otherwise spring back open onto the canvas that had just been rescued
   * (2026-09-21).
   */
  tight?: boolean;
}) {
  const { prefs } = usePrefs();
  const len = prefs.units.length;
  const aero = hasAerodynamicForce(info);
  const loadedCg = hasLoadedCg(info);
  const safety = effectiveSafetyLimits(info.safetyLimits);
  const { glyph, cls, label: stabilityLabel, short } = stabilityGlyphClass(
    aero && loadedCg ? shownStability(info) : null, info.stabilityFloorCal, safety);
  const [chip, setChip] = useState(loadChipState);
  const ref = useRef<HTMLDivElement | null>(null);
  // Drag bookkeeping: pointer-to-chip offset at grab, and whether the pointer
  // actually traveled (a still click on the pill toggles the fold instead).
  const dragFrom = useRef<{ dx: number; dy: number; moved: boolean } | null>(null);
  /**
   * Detach for a drag in flight, so unmounting mid-gesture takes its window
   * listeners with it. The listeners are on `window`, not on the chip, so
   * React's own teardown does not reach them.
   */
  const dragCleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => dragCleanup.current?.(), []);

  /**
   * Where the USER put the chip, and whether they folded it — exactly what
   * storage holds. `chip` is what is DRAWN, and it is often not this: the
   * reclamp below pulls it inside a narrow window, and the drawer folds it.
   * Only deliberate acts write here (a drop, the fold button, the arrow keys),
   * and each writes only what it changed. It used to be one state for both, so
   * the fold button persisted `{ ...chip, folded }` — a window-resize clamp,
   * or the drawer's automatic fold on a drag, saved as the user's own choice
   * (audit 2026-09-22).
   */
  const placed = useRef(chip);
  const persist = (next: ReturnType<typeof loadChipState>) => {
    placed.current = next;
    const { positioned, ...position } = next;
    try { localStorage.setItem(CHIP_KEY, JSON.stringify(positioned ? position : next)); } catch { /* ignore */ }
  };

  /**
   * Keep the chip inside the VISIBLE canvas (the position: relative rocket
   * stage, less whatever the All Stats drawer is covering).
   *
   * The drawer paints over the chip (z-index 3 against the chip's 2), so a
   * chip clamped to the whole stage could be dragged — or restored from
   * storage — into the drawer's footprint and simply disappear, with no reset
   * control to get it back. That is half of "there is nowhere to put it".
   */
  const clamp = (x: number, y: number) => {
    const el = ref.current;
    const host = el?.offsetParent as HTMLElement | null;
    if (!el || !host) return { x, y };
    const drawer = host.querySelector('.stats-drawer') as HTMLElement | null;
    return clampToVisible({
      x,
      y,
      hostW: host.clientWidth,
      hostH: host.clientHeight,
      elW: el.offsetWidth,
      elH: el.offsetHeight,
      covered: drawer ? drawer.offsetHeight : 0,
    });
  };

  // Re-clamp on mount and whenever the canvas resizes. clamp() only ever ran
  // DURING a drag, so a position saved on a wide window restored unchanged on a
  // narrow one — outside the overflow:hidden stage, invisible, with no reset
  // control to get it back. Clamping the rendered position without rewriting
  // storage means the chip reappears here now and still returns to where the
  // user put it once the window is wide again — clamped FROM their placement,
  // not from the last drawn position, or it only ever came back after a
  // reload. Mid-drag the pointer owns the position, so it is left alone.
  useLayoutEffect(() => {
    const el = ref.current;
    const host = el?.offsetParent as HTMLElement | null;
    if (!el || !host) return;
    let observedToolbar: Element | null = null;
    const findToolbar = () => host.querySelector('.schematic-controls');
    const reclamp = () => {
      const toolbar = findToolbar();
      const belowToolbar = toolbar ? toolbar.getBoundingClientRect().bottom - host.getBoundingClientRect().top + 8 : 0;
      setChip((c) => {
        const from = dragFrom.current ? c : placed.current;
        const yMin = dragFrom.current || from.positioned ? from.y : Math.max(from.y, belowToolbar);
        const { x, y } = clamp(from.x, yMin);
        return x === c.x && y === c.y ? c : { ...c, x, y };
      });
    };
    const ro = new ResizeObserver(reclamp);
    ro.observe(host);
    // The chip's OWN size is half the clamp too (audit 2026-09-30): a readout
    // that grows where it stands — a label wrapping after a unit change, the
    // display font arriving — runs past the edge with nothing else moving.
    ro.observe(el);
    const observeCurrentToolbar = () => {
      const toolbar = findToolbar();
      if (toolbar === observedToolbar) return;
      if (observedToolbar) ro.unobserve(observedToolbar);
      if (toolbar) ro.observe(toolbar);
      observedToolbar = toolbar;
      reclamp();
    };
    observeCurrentToolbar();
    if (!observedToolbar) reclamp();
    // The drawing swaps its toolbar out while the chip stays mounted.
    const views = new MutationObserver(observeCurrentToolbar);
    views.observe(host, { childList: true, subtree: true });
    window.addEventListener('resize', reclamp);
    return () => {
      ro.disconnect();
      views.disconnect();
      window.removeEventListener('resize', reclamp);
    };
    // Re-runs when the drawer opens or closes: that changes how much of the
    // stage is covered, and a chip sitting where the drawer is about to appear
    // has to come back up before it is painted over. And on a fold, the
    // biggest change the chip makes to its own size (the 30 px pill to the
    // 124 px readout): the observer above catches that too, but a frame late,
    // after the readout has been painted under the stage edge or the drawer.
  }, [drawerOpen, chip.folded]);

  /**
   * Fold to the one-line pill while the All Stats drawer is open.
   *
   * Not a space-saving trick: the drawer shows a strict SUPERSET of the chip's
   * five numbers (length, loaded mass, CG, CP, stability are all tiles in it),
   * so an unfolded chip over an open drawer is duplicate information sitting on
   * the rocket. Measured on a 1920x1080 window the chip is 124px tall and the
   * sky above the rocket is ~15px with the drawer open, so no amount of canvas
   * growth fits it there.
   *
   * setChip, NOT persist: the user's own folded preference is never overwritten,
   * so the chip returns to whatever they chose when the drawer closes. Unfolding
   * by hand while the drawer is open still works and is not fought.
   */
  const autoFolded = useRef(false);
  /**
   * The gadget OPENS by default (owner ruling, 2026-09-01b: *"the gadget auto fold is fine, but
   * default it to open"*).
   *
   * The All Stats drawer is open by default, so without this the auto-fold fired during the very
   * first render and the gadget was folded before anyone had seen it — a new user would never
   * meet the full readout at all. The fold is a response to the user OPENING the drawer, not to
   * finding it already open, so the first render is skipped and the stored preference stands.
   */
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) { firstRender.current = false; return; }
    // EITHER reason folds; the chip comes back only when BOTH are gone.
    if (drawerOpen || tight) {
      setChip((c) => {
        if (c.folded) return c;
        autoFolded.current = true;
        return { ...c, folded: true };
      });
    } else if (autoFolded.current) {
      autoFolded.current = false;
      setChip((c) => (c.folded ? { ...c, folded: false } : c));
    }
  }, [drawerOpen, tight]);

  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('button')) return;
    // The primary button of the primary pointer, and one drag at a time (audit
    // 2026-09-22). Any button used to pick the chip up: a macOS right-click
    // then lost its release to the context menu and left the chip glued to the
    // cursor. And the window listeners below heard EVERY pointer, so a second
    // finger anywhere on the page steered the first one's drag.
    if (e.button !== 0 || !e.isPrimary || dragFrom.current) return;
    const el = ref.current;
    if (!el) return;
    e.preventDefault();
    const pointerId = e.pointerId;
    const start = { dx: e.clientX - chip.x, dy: e.clientY - chip.y, moved: false };
    dragFrom.current = start;
    // Where the last move drew it — the drop point for a release never heard.
    let last = { x: chip.x, y: chip.y };
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId || !dragFrom.current) return;
      // Button already up: the release happened where these listeners could
      // not hear it (outside the window, or into a ctrl-click's menu). Drop the
      // chip where it was, rather than letting it follow a bare pointer.
      if ((ev.buttons & 1) === 0) { drop(last.x, last.y); return; }
      const { x, y } = clamp(ev.clientX - start.dx, ev.clientY - start.dy);
      if (Math.abs(x - chip.x) + Math.abs(y - chip.y) > 3) dragFrom.current.moved = true;
      last = { x, y };
      setChip((c) => ({ ...c, x, y }));
    };
    // ONE teardown, shared by pointerup and pointercancel (2026-09-08 audit).
    // `pointerup` was the only thing that removed these, so a gesture the
    // BROWSER takes over — a long-press context menu, an interrupted scroll —
    // fires `pointercancel` instead and left the listeners attached: the chip
    // then kept following the finger with nothing pressed, and setChip ran on
    // every move for the rest of the session. Unmounting mid-drag leaked both.
    const detach = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      dragCleanup.current = null;
    };
    const drop = (x: number, y: number) => {
      detach();
      const from = dragFrom.current;
      dragFrom.current = null;
      if (from && !from.moved) {
        // A still click on the folded pill unfolds it — cheaper than aiming at
        // the tiny fold button on a phone. A still click is not a PLACEMENT,
        // though: the position it would record is only where the chip is
        // drawn, which may be a narrow window's clamp of the user's own.
        if (chip.folded) {
          autoFolded.current = false;
          setChip((c) => ({ ...c, folded: false }));
          persist({ ...placed.current, folded: false });
        }
        return;
      }
      setChip((c) => ({ ...c, x, y }));
      persist({ ...placed.current, x, y, positioned: true });
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const { x, y } = clamp(ev.clientX - start.dx, ev.clientY - start.dy);
      drop(x, y);
    };
    // A CANCELLED gesture is not a drop: the chip keeps wherever the last move
    // put it, and nothing is persisted as a deliberate placement.
    const onCancel = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      detach();
      dragFrom.current = null;
    };
    dragCleanup.current = detach;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  /**
   * Arrow keys move the focused chip — 10 px a press, 50 with Shift (audit
   * 2026-09-22: it could be repositioned only by pointer drag). Only when the
   * chip ITSELF has focus, so the fold button inside keeps its own keys. A
   * keyed move is a deliberate placement, so it is remembered like a drop.
   */
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    const step = e.shiftKey ? 50 : 10;
    const move: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step],
    };
    const d = move[e.key];
    if (!d) return;
    e.preventDefault();
    const { x, y } = clamp(chip.x + d[0], chip.y + d[1]);
    setChip((c) => ({ ...c, x, y }));
    persist({ ...placed.current, x, y, positioned: true });
  };

  const row = (label: string, value: ReactNode, cls2?: string) => (
    <div className="stats-chip-row">
      <span className="stats-chip-label">{label}</span>
      <span className={`stats-chip-value ${cls2 ?? ''}`}>{value}</span>
    </div>
  );

  return (
    <div
      ref={ref}
      className={`stats-chip${chip.folded ? ' stats-chip-folded' : ''}`}
      style={{ left: chip.x, top: chip.y }}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      tabIndex={0}
      role="group"
      aria-label="Design stats readout. Arrow keys move it."
      title="Drag to move this readout anywhere on the canvas, or focus it and use the arrow keys"
    >
      <button
        className="stats-chip-fold"
        aria-label={chip.folded ? 'Expand the stats readout' : 'Collapse the stats readout to one line'}
        title={chip.folded ? 'Expand' : 'Collapse to one line'}
        onClick={() => {
          // The fold is the only thing this changes — the position stored is
          // the user's own, not wherever a narrow window has clamped it to.
          autoFolded.current = false;
          const folded = !chip.folded;
          setChip((c) => ({ ...c, folded }));
          persist({ ...placed.current, folded });
        }}
      >
        {chip.folded ? '▸' : '▾'}
      </button>
      {chip.folded
        ? (
          <div className="stats-chip-row">
            <span className={`stats-chip-value ${cls}`}>
              {loadedCg ? <><span aria-hidden="true">{glyph}</span><span className={short ? undefined : 'sr-only'}>{stabilityLabel} </span> {aero ? formatStability(info, prefs.stabilityUnit) : 'no lift'}</> : '—'}
            </span>
          </div>
        )
        : (
          <>
            {row('Length', `${fmtSi('length', len, info.length, 3)} ${len}`)}
            {row('Mass loaded', unresolvedLoadout
              ? <span title={unresolvedLoadout}>Unavailable</span>
              : `${fmtSi('mass', prefs.units.mass, info.mass)} ${prefs.units.mass}`)}
            {row('CG', loadedCg ? `${fmtSi('length', len, info.cg, 3)} ${len}` : '—')}
            {/* The same "no force, no CP" rule as the drawer's CP tile — this
                row printed the kernel's 0 as "CP 0.000" (audit 2026-09-22). */}
            {row('CP', aero ? `${fmtSi('length', len, shownCp(info), 3)} ${len}` : '—')}
            {row('Stability', loadedCg ? <><span aria-hidden="true">{glyph}</span><span className={short ? undefined : 'sr-only'}>{stabilityLabel} </span> {aero ? formatStability(info, prefs.stabilityUnit) : 'no lift yet'}</> : '—', cls)}
          </>
        )}
    </div>
  );
}

// ---- Customizable results tiles (issue 2026-08-05b #3) ----

interface TileSpec {
  id: string;
  label: string;
  /** null value → tile renders an em-dash. */
  render: (
    run: SimRun,
    u: { alt: string; vel: string; acc: string; mass: string; stability?: StabilityUnit },
  ) => { value: string; quantity?: Quantity; unit?: string; qualification?: string; className?: string };
}

/** What a tile shows when the kernel produced no number for it. */
const NO_VALUE = '—';

/**
 * EVERY tile below must go through `tileSi`/`tileFixed`. Nothing in this table
 * may read a SimRun result field directly.
 *
 * SimRun's "Results (SI)" fields — maxAltitude, maxVelocity, maxMach,
 * maxAcceleration, timeToApogee, groundHitVelocity, totalFlightTime — are all
 * typed `number`, but they arrive as `null` whenever the kernel could not
 * compute them: FlightData initialises maxAcceleration, maxMachNumber and
 * groundHitVelocity to NaN, and the Java→JS bridge's num() writes null for any
 * NaN or Infinity. A mount with no motor aborts exactly like that, and on the
 * beta corpus 17 of the 72 flyable imports end that way
 * (simReport.kernel.test.ts, "a rocket that cannot fly surfaces SIM_ABORT") —
 * so the null path is a routine flight, not an edge case.
 *
 * Two ways it used to break, both fixed here:
 *  - `r.maxMach.toFixed(2)` threw `Cannot read properties of null`. There was no
 *    error boundary above FlightStats then (the only one in the app wrapped the
 *    site band), so React 18 unmounted the whole tree and the user lost the
 *    design. (Since audit 2026-09-22 a PanelBoundary wraps the report, and
 *    AppBoundary the app.)
 *  - fmtSi divides by the unit factor and JS coerces null to 0, so an unguarded
 *    tile printed "Landing rate 0.000 ft/s" — the safest possible reading of
 *    the most safety-relevant tile on the page — for a rocket that never left
 *    the pad.
 *
 * `Number.isFinite`, never `=== null`: the same field can be NaN as well as
 * null (an older stored run flown before the bridge nulled non-finites carries
 * the NaN verbatim), and `=== null` catches only half of that.
 */
function tileSi(
  quantity: Quantity, symbol: string, si: number | null | undefined, digits?: number,
): string {
  return Number.isFinite(si) ? fmtSi(quantity, symbol, si as number, digits) : NO_VALUE;
}

/** {@link tileSi} for the tiles that carry no unit conversion (Mach, seconds). */
function tileFixed(v: number | null | undefined, digits: number): string {
  return Number.isFinite(v) ? (v as number).toFixed(digits) : NO_VALUE;
}

/** Every metric the highlighted tiles can show, in display order. */
export const RESULT_TILE_METRICS: TileSpec[] = [
  { id: 'apogee', label: 'Apogee', render: (r, u) => ({ value: tileSi('altitude', u.alt, r.maxAltitude), quantity: 'altitude',
    ...(mainFlightStoppedClimbing(r) ? { qualification: 'highest recorded' } : {}) }) },
  { id: 'maxVelocity', label: 'Max velocity', render: (r, u) => ({ value: tileSi('velocity', u.vel, r.maxVelocity), quantity: 'velocity' }) },
  { id: 'maxMach', label: 'Max Mach', render: (r) => ({ value: tileFixed(r.maxMach, 2) }) },
  { id: 'maxAccel', label: 'Max accel', render: (r, u) => ({ value: tileSi('acceleration', u.acc, r.maxAcceleration), quantity: 'acceleration' }) },
  { id: 'apogeeAt', label: 'Apogee at', render: (r) => ({ value: tileFixed(reachedApogeeAt(r), 1), unit: 's' }) },
  {
    // "Landing rate" is the most-screenshotted string in the app, and from
    // v0.100 it means what a flyer means by it: the VERTICAL descent rate.
    // It used to show the ground-hit velocity, which under canopy carries the
    // full horizontal wind drift — so in a 5 m/s wind a rocket descending at a
    // healthy 13 ft/s was shown, and judged, at 21.
    id: 'landingRate', label: 'Landing rate',
    // The fallback tests FINITENESS, not `?? `: a stored run whose landingRate
    // is NaN (rather than null) would keep the NaN through `??` and print
    // "NaN ft/s", where the ground-hit velocity beside it is usable.
    render: (r, u) => ({
      value: Number.isFinite(r.landingRate)
        ? tileSi('velocity', u.vel, r.landingRate)
        : tileSi('velocity', u.vel, r.importedSummary ? null : r.groundHitVelocity),
      quantity: 'velocity',
    }),
  },
  {
    // The other half of the same fact: what it actually hits the ground at,
    // drift included. Not a default tile — it only matters in wind — but it is
    // what reconciles the landing rate with the drift figure beside it.
    id: 'groundSpeed', label: 'Ground speed at landing',
    render: (r, u) => {
      const landing = (r.deployments ?? []).find((x) => x.isLanding)?.groundSpeed;
      const g = Number.isFinite(landing) ? landing : r.groundHitVelocity;
      return { value: tileSi('velocity', u.vel, g), quantity: 'velocity' };
    },
  },
  {
    id: 'drogueRate', label: 'Drogue descent',
    render: (r, u) => ({
      value: tileSi('velocity', u.vel, (r.deployments ?? []).find((x) => !x.isLanding)?.descentRate),
      quantity: 'velocity',
    }),
  },
  { id: 'flightTime', label: 'Flight time', render: (r) => ({ value: tileFixed(r.totalFlightTime, 0), unit: 's' }) },
  {
    id: 'padWeight', label: 'Pad weight',
    render: (r, u) => ({ value: tileSi('mass', u.mass, r.launchMass), quantity: 'mass' }),
  },
  {
    id: 'recoveryWeight', label: 'Recovery weight',
    render: (r, u) => ({ value: tileSi('mass', u.mass, r.burnoutMass), quantity: 'mass' }),
  },
  {
    id: 'thrustToWeight', label: 'Thrust : weight',
    render: (r) => ({ value: formatThrustToWeight(r.thrustToWeightAtRod) }),
  },
  {
    id: 'guideVelocity', label: 'Guide departure',
    render: (r, u) => ({ value: tileSi('velocity', u.vel, r.rodExitVelocity), quantity: 'velocity' }),
  },
  {
    id: 'staticMargin', label: 'Static margin',
    render: (r, u) => {
      const source = guideExitValueSource(r, 'stability');
      const state = runStabilityState(r);
      const margin = formatRunStability(r, u.stability, state);
      const verdict = state === 'ok' && runStoppedEarly(r) ? null : state;
      const qualification = source === 'flight sample' || source === 'unavailable' ? undefined : source;
      return {
        ...margin,
        ...(verdict ? { value: `${STABILITY_GLYPH[verdict]} ${margin.value}`, className: STABILITY_CLASS[verdict] } : {}),
        qualification: verdict ? [STABILITY_WORD[verdict], qualification].filter(Boolean).join('; ') : qualification,
      };
    },
  },
  {
    id: 'optimalDelay', label: 'Optimal delay',
    render: (r) => {
      const mixed = candidateDelayText(r, 'rawOptimum', v => `${v.toFixed(1)} s`);
      return mixed ? { value: mixed } : { value: tileFixed(r.optimumDelayS, 1), unit: 's' };
    },
  },
];

/** The classic six (with "Descent hits" renamed to Landing rate). */
const DEFAULT_TILES = ['apogee', 'maxVelocity', 'maxAccel', 'apogeeAt', 'landingRate', 'flightTime'];

export function FlightStats({ run }: { run: SimRun }) {
  const { prefs, editPrefs } = usePrefs();
  const [picking, setPicking] = useState(false);
  const u = {
    alt: prefs.units.altitude, vel: prefs.units.velocity,
    acc: prefs.units.acceleration, mass: prefs.units.mass,
    stability: prefs.stabilityUnit,
  };
  const chosen = prefs.resultTiles ?? DEFAULT_TILES;
  const shown = RESULT_TILE_METRICS.filter((m) => chosen.includes(m.id));
  const toggle = (id: string) => {
    editPrefs(latest => {
      const tiles = latest.resultTiles ?? DEFAULT_TILES;
      const next = tiles.includes(id) ? tiles.filter(x => x !== id) : [...tiles, id];
      // Persist in catalog order; never drop to zero tiles.
      const ordered = RESULT_TILE_METRICS.map(m => m.id).filter(x => next.includes(x));
      return { ...latest, resultTiles: ordered.length ? ordered : DEFAULT_TILES };
    });
  };
  return (
    <>
      <div className="stat-row" style={{ position: 'relative' }}>
        {shown.map((m) => {
          const v = m.render(run, u);
          const label = v.qualification ? `${m.label} (${v.qualification})` : m.label;
          return <Tile key={m.id} label={label} value={v.value} quantity={v.quantity} unit={v.unit} className={v.className} />;
        })}
        {/* A bare ⚙ at 12 px, top-aligned against a row of tall stat tiles, was
            "almost unnoticeable" (the owner, 2026-08-23). It carries its name now,
            sits on the tiles' centre line, and announces its state. The
            aria-label CONTAINS the visible words (WCAG 2.5.3, label in name),
            so "click choose metrics" reaches it by voice. */}
        <button
          className="file-btn stat-pick-btn"
          aria-label="Choose metrics shown here"
          aria-expanded={picking}
          aria-controls="stat-pick-panel"
          title="Choose which metrics show here"
          onClick={() => setPicking(!picking)}
        >
          ⚙ Choose metrics
        </button>
      </div>
      {picking && (
        <div id="stat-pick-panel" className="panel" style={{ marginTop: 6, padding: '8px 12px' }}>
          <p className="comp-stats" style={{ margin: '0 0 6px' }}>
            Highlighted metrics — your picks are remembered. Everything is
            always available under “Show all details”.
          </p>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            {RESULT_TILE_METRICS.map((m) => (
              <label key={m.id} className="motor-inline-label" style={{ whiteSpace: 'nowrap', cursor: 'pointer' }}>
                <input type="checkbox" style={{ width: 'auto' }}
                  checked={chosen.includes(m.id)} onChange={() => toggle(m.id)} />
                {m.label}
              </label>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
