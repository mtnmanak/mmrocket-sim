import type { RocketTree } from '@online-openrocket/engine';
import { noteField } from './noteField.js';
import type { MountMotor } from '../model/design.js';
import { noticeEqual } from '../prefs/units.js';
import { kernelStageIdByNode, nozzleMotorCount, stagesWithNozzle } from '../tree/treeModel.js';

/**
 * Is the typed nozzle exit diameter physically possible for the motors in the
 * stage that carries it? (2026-09-08.)
 *
 * The field takes 1-200 mm and nothing has ever checked it. That was cheap
 * while it only trimmed base drag - the worst a silly value could do was about
 * half a percent of apogee. Since 2026-09-08 the same number buys thrust: the
 * kernel adds `A_exit x (101325 - P(h))` to the burning stage under Rogers Kbf
 * or the supersonic model, so a typo is now a large error in a safety number.
 * The corpus already holds the evidence - RASAero over-predicted an N1000W
 * flight by 55-61 % on a 2.737 in exit, and G record 2023 carries 0.45 in where
 * Chuck's own notes say 0.20 in
 * (docs/research/thrust-with-altitude-2026-09-08.md, Risks). Eric ruled the
 * check in on 2026-09-08: warn when the exit is wider than the motor casing.
 * A nozzle extension can be wider and right (26 December 2026), so it stays a warning.
 *
 * WHY THE CASING AREAS ARE SUMMED, not compared one at a time. The field is
 * defined as the SINGLE EQUIVALENT nozzle with the exit AREAS added
 * (`schema.ts`), and the kernel charges exactly one such area per stage - so
 * three 29 mm motors each with a 20 mm exit are entered as 20 x sqrt(3) =
 * 34.6 mm, which is wider than any one casing and entirely correct. Comparing
 * against a single casing would fire on every honest cluster. The bound is
 * therefore sqrt(sum of count x casing^2) over every motor loaded in the stage:
 * without a nozzle extension, the exit plane cannot be wider than the motors it
 * comes out of, however many there are.
 *
 * Silent when nothing is typed and silent when no motor is loaded - a stage
 * with a nozzle and no motor is a design in progress, not a mistake.
 */

/** Below this the two diameters read as the same number on screen, so a warning would say "20 mm is wider than 20 mm". */
const NOZZLE_SLOP_M = 5e-5;

export interface NozzleOversize {
  /** The stage node's id - the notice key, so one bad stage cannot mask another. */
  stageId: string;
  stageName: string;
  /** What the user typed, SI metres. */
  exitDiameterM: number;
  /** sqrt(sum of count x casing^2) over the motors loaded in that stage, SI metres. */
  casingEquivalentM: number;
  /** How many motors that bound was built from (cluster and pod counts included). */
  motorCount: number;
}

/**
 * Every stage whose typed nozzle exit diameter exceeds the motors loaded in
 * it, in tree order. Pure - App renders these, and the batch dialog never
 * needs them because it strips the nozzle from the sweep entirely.
 */
export function nozzleOversize(
  tree: RocketTree,
  /** Installed `[mountId, record]` pairs, including mounts set to Never ignition. */
  assigned: readonly (readonly [string, MountMotor])[],
): NozzleOversize[] {
  // Which STAGE ID owns each mount. Keyed by id, never by index: `stages()`
  // filters `tree.components` to type 'stage' while `stageIndexOf` indexes it
  // unfiltered, so the two index spaces agree only while every top-level node
  // IS a stage — and `asStageNodes` exists precisely because the legacy flat
  // shape does not satisfy that. Off by one there would accuse a stage whose
  // motors were never counted (2026-09-08, review).
  // Kernel ownership (2026-09-21): a strap-on's casing must not pad the
  // core stage's bound, for the same reason its exit must not pad the core's
  // equivalent nozzle — see nozzleFollow.stageMotors.
  const stageOfNode = kernelStageIdByNode(tree);

  // Summed casing AREA per stage id, plus how many motors went into it.
  const sumSq = new Map<string, { area: number; count: number }>();
  for (const [mountId, mm] of assigned) {
    const d = mm.spec?.diameter;
    if (typeof d !== 'number' || !Number.isFinite(d) || d <= 0) continue;
    const stageId = stageOfNode.get(mountId);
    // Absent = a stale record whose mount the tree no longer has; it flies
    // nothing, so it must not raise (or suppress) a warning.
    if (stageId === undefined) continue;
    // HOW MANY MOTORS THAT MOUNT FIRES, read off the TREE. It used to read
    // `mm.meta.motorCount`, which NOTHING in the app ever writes onto a
    // MountMotor - every construction site omits it (motorMatch's
    // `mountMotorFromDb`, MotorBrowser's onSelect), and the count is derived
    // from `node.cluster` at report time instead (App.tsx, hardwareMass.ts).
    // So the cluster branch below was dead in production and an honest 4x29 mm
    // cluster entered as its 36 mm equivalent got a permanent, non-dismissible
    // warning against a 29 mm bound (2026-09-08, review).
    //
    // The count is `nozzleMotorCount`, the cluster times pod sets strictly
    // below its owning stage. This comment used to say "same call
    // as every other consumer" while it read the cluster alone and the pad-mass
    // arithmetic did not — so three pods with a 20 mm exit each, entered
    // honestly as their 34.6 mm equivalent, drew a "wider than its motors"
    // warning against one pod's casing. The owning parallel stage's ring is
    // excluded: its field and casing bound describe ONE strap-on.
    const n = nozzleMotorCount(tree, mountId);
    const cur = sumSq.get(stageId) ?? { area: 0, count: 0 };
    sumSq.set(stageId, { area: cur.area + n * d * d, count: cur.count + n });
  }

  const out: NozzleOversize[] = [];
  for (const st of stagesWithNozzle(tree)) {
    const loaded = sumSq.get(st.id);
    if (!loaded || loaded.count === 0) continue;
    const casing = Math.sqrt(loaded.area);
    if (st.exitDiameterM <= casing + NOZZLE_SLOP_M || noticeEqual(st.exitDiameterM, casing + NOZZLE_SLOP_M)) continue;
    out.push({
      stageId: st.id,
      stageName: st.name,
      exitDiameterM: st.exitDiameterM,
      casingEquivalentM: casing,
      motorCount: loaded.count,
    });
  }
  return out;
}

/**
 * The warning in words. `len` formats an SI metre length the way the user has
 * asked to see lengths, so the two numbers match the box they were typed into;
 * keeping it a callback is what lets this sentence be tested without prefs.
 */
export function nozzleOversizeText(w: NozzleOversize, len: (m: number) => string): string {
  const bound = w.motorCount > 1
    ? `the ${len(w.casingEquivalentM)} its ${w.motorCount} motors add up to (exit areas summed, as the field expects)`
    : `the ${len(w.casingEquivalentM)} casing of the motor loaded in it`;
  return `${noteField(w.stageName)}: the nozzle exit diameter is ${len(w.exitDiameterM)}, wider than ${bound}`
    + ' — only a nozzle extension can be wider than the motor it comes out of. Classic Extended Barrowman ignores the exit.'
    + ' Under Rogers Kbf, Supersonic and Hybrid, its exit area adjusts thrust for ambient pressure and reduces base drag'
    + ' while the motor burns. An oversized exit can distort the apogee estimate with those models.'
    + ' Under Auto, the model used for the flight determines whether these corrections apply.'
    + ' Check it beside the stage’s motors on Motors & Configuration, where it is edited.';
}
