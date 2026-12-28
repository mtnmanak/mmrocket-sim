// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import vectors from '../vendor/bp-calculator/vectors.json';
import { compute, PIN_TYPES, type BpState } from '../vendor/bp-calculator/engine.mjs';
import {
  BP_CALCULATOR_VERSION, bpCalculatorLink, calculateCharge, CHARGE_DEFAULTS, PACKINGS, PIN_CHOICES, typedCharge, withTypedCharge, type ChargeInputs,
} from './chargeCalculator.js';

/** 3.9 in x 12 in, three #2-56 pins, opening 900 ft above a site at 100 ft, 70 degrees F. */
const inputs: ChargeInputs = {
  boreM: 0.09906, lengthM: 0.3048, heightM: 274.32, pins: { type: '2-56', count: 3 }, ...CHARGE_DEFAULTS, extraPct: 0,
  siteAltitudeM: 30.48, padTemperatureK: 294.2611,
};
const ok = (patch: Partial<ChargeInputs> = {}, metric = false) => {
  const r = calculateCharge({ ...inputs, ...patch }, metric);
  if (r.state !== 'ok') throw new Error(JSON.stringify(r));
  return r;
};
const warned = (patch: Partial<ChargeInputs>, text: string) => {
  const r = calculateCharge({ ...inputs, ...patch });
  return r.state === 'missing' ? undefined : r.warnings.find(w => w.text.includes(text))?.tier;
};
const params = (link: string) => new URL(link).searchParams;

describe('RECOVERY-CHARGES-1 the charge calculator', () => {
  it('names the version of the engine that was copied', () => {
    expect(BP_CALCULATOR_VERSION).toBe(vectors.version);
  });

  it('gives what the engine gives for the same rocket in its own units', () => {
    const engine = compute({ target: 'force', method: 'direct', deployLoc: 'aft', dia: 3.9, len: 12, pack: 0.7,
      pins: [{ type: '2-56', count: 3, f: 31 }], nosefric: 2, emargin: 40, mr: 0, nose: 0, shoulder: 2.925, stroke: 3.9, psi: 14,
      useBand: false, useAlt: true, alt: 1000, ambF: 70, pistonAbs: 0.75, margin: 0 });
    const r = ok();
    expect(r.grams).toBeCloseTo(engine.charge, 2);
    expect(r.grams).toBeGreaterThan(1.8);
    expect(r.grams).toBeLessThan(2);
    expect(r.forceLbf).toBeCloseTo((3 * 31 + 2) * 1.4, 6);
    expect(r.pressurePsi).toBeCloseTo(133 / (Math.PI / 4 * 3.9 ** 2), 6);
    // 0.000516 g per psi and cubic inch: the number RockSim's calculator is built on.
    expect(r.classicGrams / (r.pressurePsi * Math.PI / 4 * 3.9 ** 2 * 12)).toBeCloseTo(0.000516, 6);
    expect(r.speed).toBeNull();
    expect(r.warnings).toEqual([]);
  });

  it('asks for every unknown instead of assuming it', () => {
    const missing = (patch: Partial<ChargeInputs>) => {
      const r = calculateCharge({ ...inputs, ...patch });
      return r.state === 'missing' ? r.missing : r.state;
    };
    expect(missing({ boreM: undefined })).toEqual(['the inner diameter of the bay']);
    expect(missing({ lengthM: 0 })).toEqual(['the length of the bay']);
    expect(missing({ heightM: NaN })).toEqual(['the opening height']);
    expect(missing({ pins: undefined })).toEqual(['the shear pins (or None)']);
    for (const count of [undefined, 0, 1.5, 51]) {
      expect(missing({ pins: { type: '2-56', count } }), String(count)).toEqual(['the number of shear pins']);
    }
    expect(missing({ pins: 'none' })).toBe('ok');
    expect(missing({ heightM: 0 })).toBe('ok');
  });

  it('adds the backup percentage on top, to the classic number too', () => {
    const primary = ok(), backup = ok({ extraPct: 25 });
    expect(Math.abs(backup.grams - 1.25 * primary.grams)).toBeLessThan(0.0125); // both are rounded to 0.01 g
    expect(backup.classicGrams / primary.classicGrams).toBeCloseTo(1.25, 9);
    expect(backup.warnings).toEqual([]);
  });

  it('counts the height above sea level and works out the speed only from both weights', () => {
    expect(ok({ siteAltitudeM: 1500 }).grams).toBeGreaterThan(ok().grams);
    expect(ok({ siteAltitudeM: 1500 }).grams).toBe(ok({ heightM: 274.32 + 1469.52 }).grams);
    expect(ok({ siteAltitudeM: -400, heightM: 0 }).grams).toBeGreaterThan(0);
    expect(ok({ wholeKg: 6.8 }).speed).toBeNull();
    const speed = ok({ wholeKg: 15 * 0.45359237, pushedKg: 2 * 0.45359237, travelM: 2.93 * 0.0254 }).speed!;
    expect(speed / 0.3048).toBeCloseTo(34.5, 0);
  });

  it('warns at the limits of the BP Calculator and not before', () => {
    const ft = (height: number) => ({ siteAltitudeM: 0, heightM: height * 0.3048 });
    expect(warned(ft(7990), 'thin air')).toBeUndefined();
    expect(warned(ft(8000), 'thin air')).toBe('caution');
    expect(warned(ft(18000), 'never meant')).toBeUndefined();
    expect(warned(ft(22000), 'never meant')).toBe('caution');
    expect(warned(ft(44990), 'hardly burns')).toBeUndefined();
    expect(warned(ft(45000), 'hardly burns')).toBe('danger');
    expect(warned({ boreM: 4 * 0.0254 }, 'wider than the tubes')).toBeUndefined();
    expect(warned({ boreM: 4.1 * 0.0254 }, 'wider than the tubes')).toBe('caution');
    expect(warned({ safetyPct: 40 }, 'below the usual')).toBeUndefined();
    expect(warned({ safetyPct: 39 }, 'below the usual')).toBe('caution');
    expect(warned({ pins: { type: '2-56', count: 1 } }, 'single shear pin')).toBe('caution');
    expect(warned({ pins: { type: '2-56', count: 2 } }, 'single shear pin')).toBeUndefined();
    expect(warned({ pins: 'none' }, 'very small charge')).toBe('caution');
    expect(warned({ pins: { type: '2-56', count: 2 }, lengthM: 0.03 }, 'very small charge')).toBeUndefined();
    expect(warned({ extraPct: 29 }, 'times the')).toBeUndefined();
    expect(warned({ extraPct: 31 }, 'times the')).toBe('caution');
    expect(warned({ extraPct: 98 }, 'times the')).toBe('caution');
    expect(warned({ extraPct: 100 }, 'times the')).toBe('danger');
    expect(warned({ pins: 'none', boreM: 0.2, lengthM: 9 }, 'very small charge')).toBeUndefined();
    expect(warned({ lengthM: 0.45 }, 'this many pins')).toBeUndefined();
    expect(warned({ lengthM: 0.55 }, 'this many pins')).toBe('caution');
    expect(warned({ lengthM: 0.9, pins: { type: '2-56', count: 2 } }, 'this many pins')).toBeUndefined();
    // Two #2-56 pins and 2 lbf at 40 %: 89.6 lbf, which is 80 psi on 1.194 in.
    expect(warned({ boreM: 1.2 * 0.0254, pins: { type: '2-56', count: 2 } }, 'pressure is high')).toBeUndefined();
    expect(warned({ boreM: 1.18 * 0.0254, pins: { type: '2-56', count: 2 } }, 'pressure is high')).toBe('caution');
    const mass = (whole: number, pushed: number) => ({ wholeKg: whole, pushedKg: pushed });
    expect(warned(mass(6.8, 0.9), 'separate')).toBeUndefined();
    expect(warned(mass(20, 5), 'separate slowly')).toBe('caution');
    expect(warned(mass(6.8, 0.1), 'separate hard')).toBe('caution');
  });

  it('gives no number where the formulas have none', () => {
    const r = calculateCharge({ ...inputs, boreM: 0.0127, lengthM: 5, pins: { type: '8-32', count: 50 }, siteAltitudeM: 0, heightM: 18000 });
    expect(r).toMatchObject({ state: 'none', warnings: [{ tier: 'danger' }] });
  });

  it('writes fixed links, with the end check last and nothing about the design', () => {
    const { link } = ok({ extraPct: 25 }, true);
    expect(Object.fromEntries(params(link))).toMatchObject({ cfg: '1', d: '3.9', l: '12', pk: '0.7', nf: '2', sf: '40', mr: '0', nc: '0',
      sh: '2.925', alt: '1000', tf: '70', cu: '25', u: 'mm', ha: '1', auto: '0', pins: '2-56*3*31' });
    expect(link).toMatch(/&e=[0-9a-z]+$/);
    expect(params(ok({ pins: 'none' }).link).get('pins')).toBe('none');
    // Three links that the BP Calculator v2.31 itself opened as undamaged (the next test does it where its checkout exists).
    const start = 'https://bp.mountainmanrockets.com/?cfg=1&d=3.9&l=12&pk=0.7&nf=2&sf=40';
    expect(ok().link).toBe(`${start}&mr=0&nc=0&sh=2.925&alt=1000&tf=70&cu=0&u=in&ha=1&auto=0&pins=2-56*3*31&e=uc3eqa`);
    expect(ok({ pins: 'none', extraPct: 25 }).link).toBe(`${start}&mr=0&nc=0&sh=2.925&alt=1000&tf=70&cu=25&u=in&ha=1&auto=0&pins=none&e=15xo3os`);
    expect(ok({ wholeKg: 6.8, pushedKg: 0.9, travelM: 0.08 }).link)
      .toBe(`${start}&mr=14.991&nc=1.984&sh=3.15&alt=1000&tf=70&cu=0&u=in&ha=1&auto=0&pins=2-56*3*31&e=wfk5f5`);
  });

  const config = 'C:/git/bp_calculator/src/config.js';
  it.skipIf(!existsSync(config))('opens in the BP Calculator as the same setup, unchanged and checked', () => {
    for (const patch of [{}, { extraPct: 25 }, { pins: 'none' as const }, { boreM: 0.0541, lengthM: 0.3333, wholeKg: 5.1234, pushedKg: 0.4567, travelM: 0.0601 }, { wholeKg: 6.8, pushedKg: 0.9, travelM: 0.08 },
      ...PIN_CHOICES.map(({ type }) => ({ pins: { type, count: 4 } }))]) {
      const r = ok(patch, true);
      // The original restore code, with the page's own starting state and no page.
      const ui = readFileSync('C:/git/bp_calculator/src/ui.js', 'utf8');
      const start = /var S = \{[\s\S]*?\n\};/.exec(ui)![0];
      const context = vm.createContext({ PIN_TYPES, MM: 25.4, document: { getElementById: () => null }, $: () => null,
        location: { search: new URL(r.link).search }, window: { localStorage: { getItem: () => null } } });
      vm.runInContext(`${start}\nvar S_DEFAULTS = JSON.parse(JSON.stringify(S));\n${readFileSync(config, 'utf8')}\ncfgFromUrl();`, context);
      const opened = vm.runInContext('({ S: S, check: cfgLinkCheck, notes: Object.keys(cfgRangeNotes), hadSF: cfgHadSF })', context) as
        { S: BpState & { autoSF: boolean; units: string }; check: string; notes: string[]; hadSF: boolean };
      expect(opened.check, r.link).toBe('ok');
      expect(opened.notes).toHaveLength(0);
      expect(opened.S.autoSF).toBe(false);
      expect(opened.S.units).toBe('mm');
      expect(Number(compute(opened.S).flight.toFixed(2)), r.link).toBe(r.grams);
    }
  });

  it('hands every input to the engine', () => {
    const state: BpState = { target: 'force', method: 'direct', deployLoc: 'aft', dia: 3.9, len: 12, pack: 0.7,
      pins: [{ type: '2-56', count: 3, f: 31 }], nosefric: 2, emargin: 40, mr: 0, nose: 0, shoulder: 2.925, stroke: 3.9, psi: 14,
      useBand: false, useAlt: true, alt: 1000, ambF: 70, pistonAbs: 0.75, margin: 0 };
    const base = ok().grams;
    const cases: [Partial<ChargeInputs>, Partial<BpState>][] = [
      ...PACKINGS.filter(([value]) => value !== 0.7).map(([value]): [Partial<ChargeInputs>, Partial<BpState>] => [{ packing: value }, { pack: value }]),
      [{ frictionLbf: 10 }, { nosefric: 10 }], [{ safetyPct: 100 }, { emargin: 100 }], [{ safetyPct: 10 }, { emargin: 10 }],
      [{ boreM: 0.0762 }, { dia: 3 }], [{ lengthM: 0.508 }, { len: 20 }], [{ heightM: 3017.52 }, { alt: 10000 }],
      [{ siteAltitudeM: 1554.48 }, { alt: 6000 }], [{ pins: { type: '4-40', count: 2 } }, { pins: [{ type: '4-40', count: 2, f: 50 }] }],
      [{ padTemperatureK: 233.15 }, { ambF: -40 }], [{ extraPct: 30 }, { margin: 30 }],
    ];
    for (const [patch, changed] of cases) {
      const label = JSON.stringify(patch);
      expect(ok(patch).grams, label).toBeCloseTo(compute({ ...state, ...changed }).flight, 2);
      expect(ok(patch).grams, label).not.toBe(base);
    }
    expect(PACKINGS.map(([value]) => value)).toEqual([0.25, 0.5, 0.7, 1]); // the BP Calculator's presets
  });

  it('gives no number when nothing holds the joint', () => {
    expect(calculateCharge({ ...inputs, pins: 'none', frictionLbf: 0 })).toEqual({ state: 'missing',
      missing: ['the friction, or shear pins (something has to hold the joint)'] });
    expect(ok({ frictionLbf: 0 }).grams).toBeGreaterThan(0);
    expect(calculateCharge({ ...inputs, pins: 'none', frictionLbf: 0.05 })).toMatchObject({ state: 'none',
      warnings: [{ tier: 'caution', text: expect.stringContaining('less than 0.01 g') }] });
  });

  it('names the air it calculated for, after the limits', () => {
    expect(ok().altitudeM).toBeCloseTo(304.8, 6);
    expect(ok().temperatureK).toBeCloseTo(294.26, 1);
    expect(ok({ padTemperatureK: 213.15 }).temperatureK).toBeCloseTo(233.15, 6);
    expect(ok({ siteAltitudeM: 5000, heightM: 18000 }).altitudeM).toBeCloseTo(18288, 6);
  });

  it('keeps a typed height with its flight configuration and everything else with the device', () => {
    let all = withTypedCharge({}, 'config:a', 'main', { heightM: 500, lengthM: 0.4 });
    expect(typedCharge(all, 'config:a', 'main')).toEqual({ heightM: 500, lengthM: 0.4 });
    expect(typedCharge(all, 'config:b', 'main')).toEqual({ lengthM: 0.4 });
    expect(typedCharge(all, 'config:a', 'drogue')).toEqual({});
    all = withTypedCharge(all, 'config:b', 'main', { heightM: 900, lengthM: 0.5 });
    expect(typedCharge(all, 'config:a', 'main')).toEqual({ heightM: 500, lengthM: 0.5 });
    all = withTypedCharge(all, 'config:a', 'main', { lengthM: 0.5 });
    expect(typedCharge(all, 'config:a', 'main')).toEqual({ lengthM: 0.5 });
    expect(typedCharge(all, 'config:b', 'main').heightM).toBe(900);
  });

  it('keeps the link key order of the end check', () => {
    // FNV-1a over "cfg=1&d=3&...": any other order opens there as a damaged link.
    const state = vectors.base as BpState;
    const keys = [...params(bpCalculatorLink(state, false)).keys()];
    expect(keys).toEqual(['cfg', 'd', 'l', 'pk', 'nf', 'sf', 'mr', 'nc', 'sh', 'alt', 'tf', 'cu', 'u', 'ha', 'auto', 'pins', 'e']);
  });
});
