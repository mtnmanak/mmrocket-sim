import { describe, expect, it } from 'vitest';
import { guideExitValueLabel, guideExitValueSource, guideExitValueSources } from './guideExitValues.js';
import type { SimRun } from './simReport.js';
import { restoredWarnings } from './storedWarnings.js';

describe('guide-exit value provenance', () => {
  it('Dec21:S1d-1 shows unknown provenance when the restored stop lacks a message', () => {
    const simWarnings = restoredWarnings([{ key: 'SIM_ABORT' } as NonNullable<SimRun['simWarnings']>[number]]);
    expect(guideExitValueSources({ launchCG: 0.2, simWarnings } as SimRun)).toContain('CG: source not recorded');
  });
  const run = { launchCG: 0.2, launchCP: 0.3, launchStaticMarginCal: 1,
    launchGuideDesignValues: [] } as unknown as SimRun;
  it('keeps genuine flight samples labelled as guide-exit values', () => {
    expect(guideExitValueSource(run, 'cp')).toBe('flight sample');
    expect(guideExitValueLabel(run, 'cg')).toBe('CG at launch guide exit');
  });
  it('tracks each substitute independently, without relabelling measured neighbours', () => {
    const partial: SimRun = { ...run, launchGuideDesignValues: ['stability'] };
    expect(guideExitValueLabel(partial, 'stability'))
      .toBe('Static margin (design estimate; no guide-exit sample)');
    expect(guideExitValueLabel(partial, 'cp')).toBe('CP at launch guide exit');
  });
  it('does not infer a flight measurement from absent legacy or malformed evidence', () => {
    for (const evidence of [undefined, null, {}, 'cg']) {
      const legacy = { ...run, launchGuideDesignValues: evidence } as SimRun;
      expect(guideExitValueLabel(legacy, 'cg')).toBe('CG (source not recorded)');
      expect(guideExitValueLabel(legacy, 'cp')).toBe('CP (source not recorded)');
      expect(guideExitValueLabel(legacy, 'stability')).toBe('Static margin (source not recorded)');
      expect(guideExitValueSource(legacy, 'cg')).toBe('source not recorded');
      expect(guideExitValueSources(legacy)).toContain('CP: source not recorded');
    }
  });
  it('does not call a missing numerical value a design estimate', () => {
    const missing = { ...run, launchCP: null, launchGuideDesignValues: ['cp'] } as SimRun;
    expect(guideExitValueSource(missing, 'cp')).toBe('unavailable');
  });
  it('uses a recorded main-flight no-liftoff cause, independently of booster aborts', () => {
    const cause = 'The motor burned out without lifting the rocket — it needs more thrust, or the design needs to be lighter.';
    const legacy = (subject: string): SimRun => ({ ...run, launchGuideDesignValues: undefined,
      simWarnings: [{ key: 'SIM_ABORT', message: `${subject} stopped at T+1.00 s before it finished, so the numbers below are incomplete. ${cause}` }],
    });
    expect(guideExitValueLabel(legacy('The flight'), 'cg')).toBe('CG (design estimate; no guide-exit sample)');
    expect(guideExitValueSource(legacy("The Booster stage's flight"), 'cg')).toBe('source not recorded');
  });
});
