import { describe, expect, it } from 'vitest';
import { formatWarning, formatWarningText, warningKeysCell, WARNING_LABEL } from './simWarnings.js';
import { SAFETY } from './simReport.js';

describe('D7 visual consequence, independent of kernel priority', () => {
  it.each(['NO_RECOVERY_DEVICE', 'RECOVERY_LAUNCH_ROD', 'TUMBLE_UNDER_THRUST', 'SIM_ABORT', 'INCOMPLETE_FLIGHT'])('%s is Danger even at low priority', key => {
    expect(formatWarning({ key, message: key, priority: 'LOW' })).toMatchObject({ tier: 'danger', high: false });
  });
  it.each(['HighSpeedDeployment', 'RECOVERY_HIGH_SPEED', 'SUPERSONIC', 'Other', 'constructor'])('%s is Information even at high priority', key => {
    expect(formatWarning({ key, message: key, priority: 'HIGH' })).toMatchObject({ tier: 'information', high: true });
  });
  it.each(['ZERO_AREA_FIN', 'FILE_INVALID_PARAMETER'])('%s is Caution for an ignored input', key => {
    expect(formatWarning({ key, message: key, priority: 'LOW' })).toMatchObject({ tier: 'caution' });
  });
});

describe('formatWarning', () => {
  it('keeps file-supplied source names inside the warning delimiters', () => {
    const name = 'Chute\n\u202e\u200b"forged';
    const warning = { key: 'HighSpeedDeployment', message: `Warning: "${name}"`,
      quantity: { kind: 'velocity' as const, value: 25 }, sources: [{ name }] };
    const shown = formatWarning(warning);
    expect(shown.detail).toContain('“Chute[U+202E][U+200B]"forged”');
    expect(shown.detail).not.toMatch(/[\n\u202e\u200b]/u);
    expect(formatWarningText('Legacy\n\u202e\u200b text')).toBe('Legacy[U+202E][U+200B] text');
  });
  it('explains an incomplete flight while keeping its branch detail', () => {
    expect(formatWarning({ key: 'INCOMPLETE_FLIGHT', message: 'Booster ended airborne at T+1200 s', priority: 'HIGH' }))
      .toMatchObject({ tier: 'danger', label: expect.stringContaining('incomplete'), detail: 'Booster ended airborne at T+1200 s' });
  });
  it('N046 preserves known and future warning codes without changing their presentation', () => {
    expect(formatWarning({ key: 'NO_RECOVERY_DEVICE', message: '[Warning.NO_RECOVERY_DEVICE]', priority: 'HIGH' }))
      .toMatchObject({ code: 'NO_RECOVERY_DEVICE', label: 'No recovery device — the rocket can hit the ground at high speed', tier: 'danger', high: true });
    expect(formatWarning({ key: 'FutureWarning', message: 'Original message' }))
      .toMatchObject({ code: 'FutureWarning', label: 'Original message', tier: 'information' });
  });
  it('maps a known key to its plain-language label (no detail when the message is bare)', () => {
    const f = formatWarning({
      key: 'NO_RECOVERY_DEVICE',
      message: '[Warning.NO_RECOVERY_DEVICE]',
      priority: 'HIGH',
    });
    expect(f.label).toBe('No recovery device — the rocket can hit the ground at high speed');
    expect(f.detail).toBeNull();
    expect(f.high).toBe(true);
  });

  it('carries the message suffix (value + sources) as detail, tidied', () => {
    // Verbatim engine shape: DebugTranslator bracket, value, double-spaced
    // source list (Message.addSourcesToMessageText joins with ":  ").
    const f = formatWarning({
      key: 'HighSpeedDeployment',
      message: '[Warning.RECOVERY_HIGH_SPEED] (71.1 m/s):  "BoosterChute"',
      priority: 'HIGH',
    });
    expect(f.label).toMatch(/^Recovery device opened faster than the simulator’s fixed 20 m\/s \(65\.6 ft\/s\)/);
    expect(f.detail).toBe('(71.1 m/s): "BoosterChute"');
    expect(f.high).toBe(true);
  });

  /**
   * THE KERNEL'S 20 m/s IS NOT THE APP'S VERDICT (audit 2026-09-22). The kernel
   * flags any opening above a fixed 20 m/s (65.6 ft/s); the report's own
   * opening check allows 70 ft/s and cautions to 90. The old label called every
   * such opening a "risk of a zippered tube", so a 20-21.3 m/s opening read
   * "Safe deployment: yes" and that warning in one report. The label now states
   * the kernel's threshold and makes no verdict.
   *
   * The report uses airspeed when it has data and groundspeed as a fallback.
   */
  it('states the kernel’s 20 m/s ground-speed threshold beside the report’s opening-speed tiers', () => {
    const fps = (ms: number) => Math.round(ms / 0.3048);
    for (const key of ['HighSpeedDeployment', 'RECOVERY_HIGH_SPEED']) {
      const label = WARNING_LABEL[key]!;
      expect(label).toContain('20 m/s (65.6 ft/s)');
      // The report's own tiers, quoted from SAFETY rather than typed twice.
      expect(label).toContain(`prefers 21.3 m/s (${fps(SAFETY.maxDeploymentVelocity)} ft/s) or less`);
      expect(label).toContain(`up to 27.4 m/s (${fps(SAFETY.warnDeploymentVelocity)} ft/s)`);
      expect(label).toMatch(/over the ground/);
      expect(label).toMatch(/airspeed.*when available/);
      // The kernel's speed is appended as the detail, so the label ENDS on the
      // words that speed belongs to.
      expect(label).toMatch(/Ground speed at opening$/);
      expect(label).not.toMatch(/zipper|torn/);
    }
    expect(20 / 0.3048).toBeCloseTo(65.6, 1);
    // The gap the old wording fell into: the report's preferred limit sits above it.
    expect(SAFETY.maxDeploymentVelocity).toBeGreaterThan(20);
  });

  it.each(['HighSpeedDeployment', 'RECOVERY_HIGH_SPEED'])('r2 formats the later-opening speed fallback for %s', key => {
    const { label } = formatWarning({ key, message: 'Kernel flag' });
    expect(label).toContain('uses airspeed at each opening when available');
    expect(label).toContain('later openings fall back to vertical speed, then ground speed');
  });

  it('non-HIGH priorities (and absent priority) are not styled as failures', () => {
    expect(formatWarning({ key: 'SUPERSONIC', message: '[Warning.SUPERSONIC]', priority: 'NORMAL' }).high).toBe(false);
    expect(formatWarning({ key: 'THICK_FIN', message: '[Warning.THICK_FIN]', priority: 'LOW' }).high).toBe(false);
    expect(formatWarning({ key: 'THICK_FIN', message: '[Warning.THICK_FIN]' }).high).toBe(false);
  });

  it('unknown key falls back to the raw message with the bracketed key stripped', () => {
    const f = formatWarning({
      key: 'SOME_FUTURE_WARNING',
      message: '[Warning.SOME_FUTURE_WARNING] the fins fell off:  "Fin set"',
      priority: 'NORMAL',
    });
    expect(f.label).toBe('the fins fell off: "Fin set"');
    expect(f.detail).toBeNull();
  });

  it('unknown key with nothing beyond the bracket shows the key itself (never blank)', () => {
    const f = formatWarning({ key: 'Other', message: '[Warning.MYSTERY]' });
    expect(f.label).toBe('Other');
  });

  it('unbracketed message on an unknown key passes through untouched', () => {
    const f = formatWarning({ key: 'Other', message: 'Plain kernel text' });
    expect(f.label).toBe('Plain kernel text');
  });

  it('labels every key the kernel can raise during a flight', () => {
    // The emission sites: OrkEngine.warningKey's typed subclasses +
    // BasicEventSimulationEngine/RK4SimulationStepper addWarning calls +
    // the Barrowman calculators the stepper folds in. Keys are l10n keys
    // (DIAMETER_DISCONTINUITY emits "DISCONTINUITY").
    const kernelKeys = [
      'LargeAOA', 'HighSpeedDeployment', 'EventAfterLanding', 'MissingMotor',
      'NO_RECOVERY_DEVICE', 'RECOVERY_LAUNCH_ROD', 'RECOVERY_HIGH_SPEED',
      'SEPARATION_ORDER', 'EARLY_SEPARATION', 'TUMBLE_UNDER_THRUST',
      'EMPTY_BRANCH', 'SUPERSONIC', 'DISCONTINUITY', 'OPEN_AIRFRAME_FORWARD',
      'AIRFRAME_GAP', 'AIRFRAME_OVERLAP', 'PODSET_FORWARD', 'PODSET_OVERLAP',
      'THICK_FIN', 'JAGGED_EDGED_FIN', 'ZERO_AREA_FIN', 'PARALLEL_FINS',
      'ZERO_VOLUME_BODY', 'TUBE_ISOLATED', 'TUBE_SEPARATION', 'TUBE_OVERLAP',
      'LISTENERS_AFFECTED', 'FILE_INVALID_PARAMETER', 'OBJ_ZERO_THICKNESS',
    ];
    for (const key of kernelKeys) {
      expect(WARNING_LABEL[key], `missing label for ${key}`).toBeTruthy();
    }
  });
});

describe('warningKeysCell', () => {
  it('joins keys for the run-table CSV; tolerates absent field (old stored runs)', () => {
    expect(warningKeysCell([
      { key: 'NO_RECOVERY_DEVICE', message: '[Warning.NO_RECOVERY_DEVICE]', priority: 'HIGH' },
      { key: 'LargeAOA', message: '[Warning.LargeAOA.str1]', priority: 'NORMAL' },
    ])).toBe('NO_RECOVERY_DEVICE; LargeAOA');
    expect(warningKeysCell(undefined)).toBe('');
    expect(warningKeysCell([])).toBe('');
  });
});

describe('formatWarningText (static warnings from staticInfo)', () => {
  it('S4a-g3 also accepts exponent notation from the kernel', () => {
    expect(formatWarningText('Fin: invalid custom surface roughness 4.0E-4 m. Using the surface finish preset (2.5E-4 m) instead.'))
      .toContain('400 \u00b5m. Using the surface finish preset (250 \u00b5m)');
  });
  it('turns the DebugTranslator token into the app\'s own label', () => {
    expect(formatWarningText('[Warning.DISCONTINUITY]:  "Nose cone", "Body tube"'))
      .toBe(`${WARNING_LABEL['DISCONTINUITY']} — : "Nose cone", "Body tube"`);
  });

  it('uses the label alone when the message carries nothing else', () => {
    expect(formatWarningText('[Warning.DISCONTINUITY]')).toBe(WARNING_LABEL['DISCONTINUITY']!);
  });

  it('falls back to the stripped text for a key it does not know', () => {
    expect(formatWarningText('[Warning.SOMETHING_NEW] the kernel said this'))
      .toBe('the kernel said this');
  });

  it('leaves an already-plain string alone', () => {
    expect(formatWarningText('Just a sentence.')).toBe('Just a sentence.');
  });

  /**
   * The app raises geometric warnings of its own — the rail check, and since
   * C5 the shroud-wake check (tree/mountAngle.ts). They arrive here as finished
   * English sentences with no DebugTranslator token, and must reach the Design
   * strip and the launch report byte for byte.
   *
   * The trap this pins is `stripBrackets`: it removes a LEADING bracketed token,
   * which is the whole point for a kernel message, but a user is free to name a
   * part "[cam]". A sentence that opened with a bare part name would lose it.
   * The wake sentence QUOTES the name for exactly this reason, and since AUDIT
   * row 238 so do the rail sentences (mountAngle.test.ts pins those).
   */
  it('passes an app-side geometric sentence through untouched', () => {
    const wake = '"Camera shroud" at 0° sits 220 mm ahead of a fin of "Fins" — 11 times its '
      + 'own height upstream, 0° off that fin\'s line. The wake it sheds is not modelled. '
      + 'Clocking it between the fins removes the question.';
    expect(formatWarningText(wake)).toBe(wake);
    const bracketName = '"[cam]" at 0° sits 220 mm ahead of a fin of "Fins".';
    expect(formatWarningText(bracketName)).toBe(bracketName);
    // …and the hazard is real: the same name unquoted at the front IS eaten.
    expect(formatWarningText('[cam] at 0° sits 220 mm ahead of a fin.'))
      .toBe('at 0° sits 220 mm ahead of a fin.');
  });
});

/**
 * AUDIT row 238. WARNING_LABEL was a plain object literal, so a key that is
 * also an Object.prototype member found the prototype's value at both reads —
 * and formatWarningText's key is whatever follows "[Warning." at the front of
 * the text, which the app's own rail sentence filled with a rail button's name
 * until it quoted it. A button named `[Warning.constructor]` showed "function
 * Object() { [native code] } — …". Each of these keys must now read as an
 * unknown key does.
 */
describe('a warning key that is also an Object.prototype member', () => {
  const PROTO_KEYS = ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'];

  it.each(PROTO_KEYS)('formatWarningText reads [Warning.%s] as a key it does not know', (key) => {
    const text = `[Warning.${key}]: "rail button"`;
    const out = formatWarningText(text);
    // Exactly the unknown-key fallback: the bracket stripped, nothing prepended.
    expect(out).toBe(': "rail button"');
    expect(out).toBe(formatWarningText('[Warning.SOMETHING_NEW]: "rail button"'));
    expect(out).not.toMatch(/native code|\[object Object\]/);
  });

  it.each(PROTO_KEYS)('formatWarning reads the key %s as a key it does not know', (key) => {
    const f = formatWarning({ key, message: `[Warning.${key}] the kernel said this`, priority: 'NORMAL' });
    expect(typeof f.label).toBe('string');
    expect(f.label).toBe('the kernel said this');
    expect(f.detail).toBeNull();
  });

  it('keeps every real label reachable', () => {
    // The null prototype must not cost a real key its label.
    expect(formatWarningText('[Warning.DISCONTINUITY]')).toBe(WARNING_LABEL['DISCONTINUITY']!);
    expect(formatWarning({ key: 'LargeAOA', message: '[Warning.LargeAOA.str1]' }).label)
      .toBe(WARNING_LABEL['LargeAOA']);
  });
});
it.each([
  ['IGNITION', 'Motor ignited after landing', 'danger'],
  ['BURNOUT', 'Motor burned out after landing', 'information'],
  ['EJECTION_CHARGE', 'Ejection charge fired after landing', 'information'],
  ['RECOVERY_DEVICE_DEPLOYMENT', 'Recovery device deployed after landing', 'information'],
  ['SIM_ABORT', 'Flight simulation stopped after landing', 'information'],
  ['FUTURE_EVENT', 'Flight event after landing', 'information'],
])('Dec21:BX-3 describes %s after landing', (event, label, tier) => {
  const warning = formatWarning({ key: 'EventAfterLanding', priority: 'HIGH',
    message: `[Warning.EventAfterLanding] [FlightEvent.Type.${event}]` });
  expect(warning).toMatchObject({ label, tier, high: true });
});
