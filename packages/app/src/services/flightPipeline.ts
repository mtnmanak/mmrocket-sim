import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { installedMotorLabel, type MountMotor } from '../model/design.js';
import type { SimRun } from './simReport.js';
import { findParent, mountMotorCount, stageIndexOf } from '../tree/treeModel.js';
import { lookupTable } from './xmlUtil.js';

/**
 * The three-way aerodynamics mode, as `effectiveAero` in prefs/PrefsContext
 * returns it. Spelled out rather than imported: PrefsContext is a .tsx module
 * that pulls React in, and nothing else here needs it.
 */
export type AeroMode = 'classic' | 'supersonic' | 'auto' | 'hybrid';

/**
 * The decisions `onLaunch` makes that are pure functions of the design, the
 * motors and the aero settings — the parts that write numbers and labels into
 * every stored run.
 *
 * They lived inside the component closure, where the only way the suite could
 * reach them was to read App.tsx as text (services/savedMarkSites.test.ts,
 * components/statsDrawerDefault.test.ts). That is inverted coverage on a repo
 * where a push to main IS production: moving a line failed CI while changing
 * the aeroModel stamp — which is written permanently into every user's saved
 * run history — passed untouched. Everything here is now reachable from a
 * unit test with a plain object.
 *
 * The two OTHER pure pieces of the flight path already live outside the
 * component and are already tested there: the Mach-probe truncation
 * (`machProbeSeconds`, services/machProbe.ts) and the auto-delay rounding
 * (`recommendDelay`, services/simReport.ts). Nothing is duplicated here.
 */

/**
 * Per-branch motor info for the launch report's staging safety checks — a
 * chuteless booster above the high-power line has to warn.
 *
 * Branches are named after the SERIAL stage, EXCEPT mounts inside a parallel
 * stage (a strap-on booster), whose branch carries the parallelstage node's own
 * name. Keyed by the name the branch will actually have, so a strap-on booster
 * neither misses its warning nor overwrites its host stage's entry. Motors are
 * grouped by stage identity; labels require agreement across namesakes, while
 * any high-power namesake keeps the safety warning.
 */
export function stageMotorInfo(
  tree: RocketTree,
  assigned: readonly (readonly [string, MountMotor])[],
  stageList: ComponentNode[],
  byId = false,
): Record<string, { label?: string; highPower?: boolean }> {
  // Keyed by a STAGE NAME, which is file or user text: on a plain object a
  // stage called `constructor` found Object as its "previous" entry and was
  // labelled "undefined + H128W" (audit 2026-09-22).
  const out = lookupTable<{ label?: string; highPower?: boolean }>({});
  const byStage = new Map<ComponentNode, { label: string; highPower: boolean }>();
  // Serial mounts below use stageList; App's projected flight tree can clone
  // those nodes. Namesake checks must use the same objects as attribution.
  const branchStages: ComponentNode[] = [...stageList];
  const collect = (nodes: ComponentNode[]) => {
    for (const n of nodes) {
      if (n.type === 'parallelstage') branchStages.push(n);
      collect(n.children ?? []);
    }
  };
  collect(tree.components);
  for (const [id, mm] of assigned) {
    let branchStage: ComponentNode | undefined;
    let p = findParent(tree, id);
    while (p && p !== 'stage') {
      if (p.type === 'parallelstage') { branchStage = p; break; }
      p = p.id ? findParent(tree, p.id) : null;
    }
    branchStage ??= stageList[stageIndexOf(tree, id)];
    if (branchStage && (byId ? branchStage.id : branchStage.name)) {
      // MERGE, never overwrite (2026-09-21, from the 19 Sep review). A branch
      // can carry more than one mount, and `assigned` arrives in assignment
      // order, so writing the entry outright let the LAST motor decide the
      // branch: a D12 assigned after an H128 un-classified the branch and
      // swapped the "no recovery device" warning for the milder landing-rate
      // line. Any high-power motor on a branch makes the branch high power —
      // a second, smaller motor cannot un-certify the first — and the label
      // names every motor rather than an arbitrary one of them.
      const prev = byStage.get(branchStage);
      const label = installedMotorLabel(mm.label, mountMotorCount(tree, id));
      byStage.set(branchStage, {
        label: prev ? `${prev.label} + ${label}` : label,
        highPower: prev?.highPower === true || mm.meta.highPower === true,
      });
    }
  }
  for (const [stage, info] of byStage) {
    if (byId) {
      if (stage.id) out[stage.id] = info;
      continue;
    }
    // The kernel reports names without ids. Labels require every namesake to
    // agree, including motorless stages. Safety comes first for high power:
    // a lower-power namesake may get a conservative recovery warning.
    const namesakes = branchStages.filter(s => s.name === stage.name);
    const sameLabel = namesakes.every(s => byStage.get(s)?.label === info.label);
    const highPower = namesakes.some(s => byStage.get(s)?.highPower === true);
    const knownPower = highPower || namesakes.every(s => byStage.get(s)?.highPower === false);
    if (sameLabel || knownPower) out[stage.name!] = {
      ...(sameLabel ? { label: info.label } : {}),
      ...(knownPower ? { highPower } : {}),
    };
  }
  return out;
}

/**
 * Which aerodynamics model this flight is recorded as having used.
 *
 * 'auto-supersonic' and 'supersonic' are the SAME physics; they are told apart
 * so the report can say whether the user chose the model or Auto upgraded into
 * it. The stamp is permanent — it decides, for the life of that run, whether a
 * later look at it is labelled "flown on a different model" — so it must
 * describe what the kernel actually did, never what was selected before the
 * Mach probe ran.
 */
export function aeroModelFor(aeroMode: AeroMode, usedSupersonic: boolean): SimRun['aeroModel'] {
  if (aeroMode === 'hybrid') return 'hybrid';
  if (aeroMode === 'auto' && usedSupersonic) return 'auto-supersonic';
  return usedSupersonic ? 'supersonic' : 'classic';
}

/**
 * Whether Rogers Modified Barrowman (Kbf) applies to this flight.
 *
 * Kbf only matters on the classic model — the supersonic model supersedes it —
 * so a supersonic flight records `false` however the preference is set.
 * `effectiveKbf` here is always the EFFECTIVE value, never the raw preference:
 * with the vitals strip's session override active the two differ, and stamping
 * the preference onto a run flown the other way would put a permanent lie in
 * the run history.
 */
export function rogersKbfFor(effectiveKbf: boolean, usedSupersonic: boolean): boolean {
  return effectiveKbf && !usedSupersonic;
}
