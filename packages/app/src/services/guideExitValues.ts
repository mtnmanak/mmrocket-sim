import type { SimRun } from './simReport.js';

export type GuideExitValue = 'cg' | 'cp' | 'stability';
const FIELD = { cg: 'launchCG', cp: 'launchCP', stability: 'launchStaticMarginCal' } as const;
const LABEL = { cg: 'CG', cp: 'CP', stability: 'Static margin' } as const;

export const NO_LIFTOFF_ABORT_DETAIL = 'The motor burned out without lifting the rocket — it needs more thrust, or the design needs to be lighter.';
const DESIGN_ESTIMATE = 'design estimate; no guide-exit sample';

/** Missing provenance on older runs cannot establish a flight sample. */
export function guideExitValueSource(run: SimRun, key: GuideExitValue, value = run[FIELD[key]]): string {
  if ((key === 'stability' && run.importedSummary) || !Number.isFinite(value)) return 'unavailable';
  if (Array.isArray(run.launchGuideDesignValues)) {
    if (run.launchGuideDesignValues.includes(key)) return DESIGN_ESTIMATE;
    return run.guideExitSampleAfterSeparation ? 'first CP sample after stage separation' : 'flight sample';
  }
  // Older runs kept the app's abort warning instead of the engine event.
  // Only the main flight's specific no-liftoff cause establishes a substitute.
  return run.simWarnings?.some(w => w.key === 'SIM_ABORT' && w.message?.startsWith('The flight stopped')
    && w.message?.endsWith(NO_LIFTOFF_ABORT_DETAIL)) ? DESIGN_ESTIMATE : 'source not recorded';
}

export function guideExitValueLabel(run: SimRun, key: GuideExitValue): string {
  const source = guideExitValueSource(run, key);
  return source === 'flight sample' || source === 'unavailable'
    ? `${LABEL[key]} at launch guide exit` : `${LABEL[key]} (${source})`;
}

export function guideExitValueSources(run: SimRun): string {
  return (['cg', 'cp', 'stability'] as const)
    .map(key => `${LABEL[key]}: ${guideExitValueSource(run, key)}`).join('; ');
}
