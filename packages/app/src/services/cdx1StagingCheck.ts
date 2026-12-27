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
 * number, not the file, and nothing in it says whether somebody has corrected it since: so this names the design and moves nothing.
 *
 * The .CDX1 reader names its configurations `rasaero-sim-N`, and .ork files, share links and autosaves keep that name. A file saved
 * since carries CDX1_STAGING_STAMP, an autosave `cdx1StagingVersion`; both only where such a configuration exists, or once.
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

/** The caution for such a design, or undefined when no upper motor of a RASAero configuration waits for a stage that separates late. */
export function cdx1StagingNote(tree: FlightTree, configs: readonly StagedConfig[]): string | undefined {
  const stages = asStageNodes(tree);
  const own = <T,>(table: Record<string, T> | undefined, id: string | undefined): T | undefined => table && id && Object.hasOwn(table, id) ? table[id] : undefined;
  const early = new Set<string>();
  for (const config of configs) {
    if (!FROM_CDX1.test(config.id)) continue;
    for (const [i, lower] of stages.entries()) {
      const upper = stages[i - 1];
      if (!upper) continue;
      const separation = own(config.separations, lower.id);
      const event = separation?.separationEvent ?? lower['separationEvent'], delay = separation?.separationDelay ?? numOpt(lower, 'separationDelay') ?? 0;
      const mount = mountsIn(upper.children ?? []).find(m => own(config.motors, m.id) !== undefined || own(config.unmatchedRefs, m.id) !== undefined);
      const ignition = own(config.ignitions, mount?.id) ?? own(tree.ignitionDefaults, mount?.id);
      if (event === 'burnout' && delay > 0 && mount && ignition?.event === 'burnout') early.add(`${noticeNumber(delay)} s for “${noteField(nameOr(upper, 'Sustainer'))}”`);
    }
  }
  return early.size ? 'An earlier version of the app opened this design from a RASAero file. It counted the ignition delay of an upper motor from the burnout of the stage below; '
    + `RASAero counts it from the separation of that stage, which comes later: ${[...early].slice(0, 6).join(', ')}. The motor may light too early here. `
    + 'Open the .CDX1 file again, or add those seconds to the ignition delay under Motors & Configuration.' : undefined;
}
