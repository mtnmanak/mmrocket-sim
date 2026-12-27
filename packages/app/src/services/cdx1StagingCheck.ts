import type { ComponentNode } from '@online-openrocket/engine';
import type { FlightTree } from '../model/design.js';
import { asStageNodes, mountsIn, nameOr } from '../tree/treeModel.js';
import { numOpt } from '../tree/nodeNum.js';
import { noticeNumber } from '../prefs/units.js';
import { noteField } from './noteField.js';

/**
 * DESIGNS THAT v0.271 OR EARLIER OPENED FROM A .CDX1 (CDX1-STAGE-1, 27 December 2026).
 *
 * Those versions took RASAero's ignition delay as counted from the burnout of the stage below. RASAero counts it from that stage's
 * separation (Users Manual p. 103), so with a separation delay the upper motor lights too early. A saved design holds the parsed
 * number, not the file, so this names the design and moves nothing. Two cases, because the right delay is never below the separation's:
 *
 * - IGNITION BEFORE SEPARATION is wrong whoever wrote it, and stops being so when it is corrected: named on every opening.
 * - IGNITION AFTER IT may be the old reading or a corrected one; nothing tells them apart. Named once: a file saved since carries
 *   CDX1_STAGING_STAMP on the rocket's <name> (desktop warns about an attribute it does not know on the root or on a component, not on
 *   a text element), an autosave `cdx1StagingVersion`.
 *
 * The .CDX1 reader names its configurations `rasaero-sim-N`, and .ork files, share links and autosaves keep that name.
 */
const FROM_CDX1 = /^rasaero-sim-\d+$/;
export const CDX1_STAGING_STAMP = ' mmrsim-staging="separation"';

interface StagedConfig {
  id: string;
  motors?: Record<string, unknown>;
  unmatchedRefs?: Record<string, unknown>;
  separations?: Record<string, { separationEvent?: string; separationDelay?: number } | undefined>;
  ignitions?: Record<string, { event: string; delay: number } | undefined>;
}

export const fromCdx1 = (configs: readonly { id: string }[] | undefined): boolean => Boolean(configs?.some(config => FROM_CDX1.test(config.id)));

/** Without the strap-ons, which are stages of their own: their burnout is not that of the stage that carries them. */
const ownParts = (nodes: ComponentNode[]): ComponentNode[] => nodes.filter(node => node.type !== 'parallelstage')
  .map(node => node.children?.length ? { ...node, children: ownParts(node.children) } : node);

/** The cautions for such a design. `checked`: the file or autosave was written since, so only what is wrong for certain is named. */
export function cdx1StagingNotes(tree: FlightTree, configs: readonly StagedConfig[], checked: boolean): string[] {
  const stages = asStageNodes(tree);
  const own = <T,>(table: Record<string, T> | undefined, id: string | undefined): T | undefined => table && id && Object.hasOwn(table, id) ? table[id] : undefined;
  const before = new Set<string>(), after = new Set<string>();
  if (!fromCdx1(configs)) return [];
  for (const config of configs) {
    // A configuration that was copied or added since has an id of its own: named only when it is wrong for certain.
    const maybe = !checked && FROM_CDX1.test(config.id);
    const loaded = (stage: (typeof stages)[number]) => mountsIn(ownParts(stage.children ?? []))
      .filter(mount => own(config.motors, mount.id) !== undefined || own(config.unmatchedRefs, mount.id) !== undefined);
    for (const [i, lower] of stages.entries()) {
      const upper = stages[i - 1];
      if (!upper || !loaded(lower).length) continue;
      const separation = own(config.separations, lower.id);
      const event = separation?.separationEvent ?? lower['separationEvent'], leaves = separation?.separationDelay ?? numOpt(lower, 'separationDelay') ?? 0;
      if (event !== 'burnout' || !(leaves > 0)) continue;
      for (const mount of loaded(upper)) {
        const ignition = own(config.ignitions, mount.id) ?? own(tree.ignitionDefaults, mount.id);
        if (ignition?.event !== 'burnout') continue;
        const name = `“${noteField(nameOr(upper, i === 1 ? 'Sustainer' : `Stage ${i}`))}”`;
        if (ignition.delay < leaves - 1e-9) before.add(`${name} ${noticeNumber(ignition.delay)} s after burnout, the stage below it separates ${noticeNumber(leaves)} s after burnout`);
        else if (maybe) after.add(`${name} lights ${noticeNumber(ignition.delay)} s after burnout, the stage below it separates ${noticeNumber(leaves)} s after burnout`);
      }
    }
  }
  const list = (set: Set<string>) => [...set].slice(0, 4).join('; ') + (set.size > 4 ? `; and ${set.size - 4} more` : '');
  return [
    ...(before.size ? [`This design comes from a RASAero file, and an upper motor lights before the stage below it has separated: ${list(before)}. `
      + 'RASAero counts the ignition delay from the separation; the app took it as counted from burnout until v0.271. '
      + 'If you set it this way on purpose, leave it. Otherwise open the .CDX1 file again, or add the separation delay to the ignition delay of that motor on Motors & Configuration, and check every configuration.'] : []),
    ...(after.size ? [`An earlier version of the app opened this design from a RASAero file and took the ignition delay of an upper motor as counted from burnout: ${list(after)}. `
      + 'RASAero counts it from the separation, so the motor may light too early here. Compare the delay with the .CDX1 file, or open that file again.'] : [])];
}
