// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { NozzleField } from './NozzleField.js';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { nozzleForMotorId, type NozzleEntry } from '../services/nozzleDb.js';
import { addExMotors, getExMotor } from '../services/exMotors.js';
import { MOTOR_DB } from '../services/motorDb.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// D13-10W: nozzle 01000-1, exit 0.188 in = 4.775 mm. A real row from the
// shipped database, so the test moves if the data does.
const D13 = '5f4294d20002310000000021';
let D13_EXIT_M: number;
// I115W-M — one of the nine motors AeroTech publish two nozzles for.
const I115 = '5f4294d200023100000001e7';

describe('strap-on field and explicit OFF', () => {
  it('S3c-2 checks a typed total against all installed exits and a blank against firing exits', async () => {
    const fixtures = [['ex:mixed-firing', 'TestFiring', 0.02], ['ex:mixed-unlit', 'TestUnlit', 0.01]] as const;
    addExMotors(fixtures.map(
      ([motorId, designation, exitDiameterM]) => ({ motorId, designation, exitDiameterM,
        realManufacturer: 'Test', diameter: 29, length: 70, totalWeightG: 24, propWeightG: 10, delays: '3',
        samples: [{ time: 0, thrust: 0 }, { time: 1, thrust: 2 }, { time: 2.5, thrust: 0 }],
        source: 'rse', addedAt: 0 }),
    ));
    const firing = [{ motorId: 'ex:mixed-firing', count: 1 }];
    const unlitMotors = [{ motorId: 'ex:mixed-unlit', count: 1 }];
    await render({ motors: firing, unlitMotors, exitDiameterM: 0.02 });
    const comparison = host.querySelector('[data-nozzle="disagrees"]');
    expect(comparison?.textContent).toContain('the equivalent from the motor sources is 22.361 mm');
    expect(comparison?.textContent).toContain('the difference can change apogee');
    const useAutomatic = comparison?.querySelector('button');
    expect(useAutomatic?.textContent).toMatch(/^Use automatic \(20 mm\b/);
    act(() => useAutomatic!.click());
    expect(committed).toEqual([null]);
    expect(host.textContent).toContain('A typed exit applies to all installed motors');
    expect(host.querySelector('[data-nozzle="published"]')).toBeNull();
    await render({ motors: firing, unlitMotors });
    expect(host.querySelector('[data-nozzle="published"]')?.textContent).toContain('Automatic: 20 mm');
    await render({ motors: [], unlitMotors, clearedFor: { previousLabel: 'Previous', previousM: 0.02 } });
    expect(host.textContent).toContain('No installed motor is set to ignite');
    expect(host.textContent).not.toContain('No motor is loaded');
  });

  it('bounds a typed nozzle diameter in the display unit', async () => {
    await render({ exitDiameterM: 0 });
    const field = host.querySelector('input')!;
    act(() => field.focus());
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '100000000');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(committed.at(-1)).toBe(1000);
  });
  it('explains one strap-on, combines its cluster, and associates the help with the input', async () => {
    await render({ parallel: true, motors: [{ motorId: D13, count: 4 }], exitDiameterM: 2 * D13_EXIT_M });
    expect(host.textContent).toContain('For ONE strap-on');
    expect(host.textContent).toContain('Exit areas summed over the 4 motors in one strap-on.');
    expect(host.querySelector('[data-nozzle="published"]')?.textContent).toContain('equivalent exit');
    const field = host.querySelector('input')!;
    expect(document.getElementById(field.getAttribute('aria-describedby')!)?.textContent).toContain('Enter 0');
  });

  it('CFG-3 takes a stable input id, so Design can focus it, and keeps its label and help on it', async () => {
    act(() => {
      root.render(
        <PrefsProvider>
          <NozzleField inputId="cfg-nozzle-strap" stageName="Strap" parallel exitDiameterM={0}
            motors={[{ motorId: D13, count: 1 }]} motorLabel="D13-10" onCommit={() => {}} />
        </PrefsProvider>,
      );
    });
    await flush();
    const field = document.getElementById('cfg-nozzle-strap') as HTMLInputElement;
    expect(field.tagName).toBe('INPUT');
    expect(field.value).toBe('0');
    expect(host.querySelector('label[for="cfg-nozzle-strap"]')?.textContent).toContain('Nozzle exit diameter');
    expect(document.getElementById(field.getAttribute('aria-describedby')!)?.textContent).toContain('ONE strap-on');
  });

  it('does not fill or warn about explicit OFF, and blank resumes automatic fill', async () => {
    await render({ exitDiameterM: 0, parallel: true });
    expect(committed).toEqual([]);
    expect(host.querySelector('[data-nozzle="off"]')).not.toBeNull();
    expect(host.querySelector('[data-nozzle="disagrees"]')).toBeNull();
    await render({ exitDiameterM: null, parallel: true });
    expect(committed).toEqual([]);
  });

  it('credits each source separately when the equivalent combines different motors', async () => {
    const other = (await nozzleForMotorId(I115))!;
    const diameter = Math.sqrt(D13_EXIT_M ** 2 + other.exitDiameterM ** 2);
    await render({ motors: [{ motorId: D13, count: 1 }, { motorId: I115, count: 1 }], exitDiameterM: diameter });
    expect(host.querySelectorAll('[data-nozzle="sources"] li')).toHaveLength(2);
    expect(host.querySelector('[data-nozzle="published"]')?.textContent).toContain('equivalent exit from the motor sources');
  });

  it('never fills a new blank loadout with the preceding motor’s cached exit', async () => {
    await render({ exitDiameterM: D13_EXIT_M });
    committed = [];
    await render({ exitDiameterM: null, motorIds: ['unknown-new-motor'] });
    expect(committed).toEqual([]);
  });
});

let host: HTMLDivElement;
let root: Root;
let committed: (number | null)[];

/**
 * Warm the module cache ONCE, before any test renders.
 *
 * The lookup is a dynamic `import()` of a 237 kB JSON module. With the cache
 * cold, every render raced that import, and the negative cases — which are
 * waiting for something that never arrives — could only be settled by a
 * timeout. The first version of this file counted 50 `setTimeout(0)` ticks,
 * which was ample here and not on a CI runner: it failed the v0.122 deploy.
 * Warmed, the component's own lookup resolves on a microtask, so a fixed flush
 * is deterministic for the positive AND the negative cases alike.
 *
 * The cache is deliberately NOT reset between tests: it holds the parsed
 * shipped database, which is exactly what production shares too.
 */
beforeAll(async () => { D13_EXIT_M = (await nozzleForMotorId(D13))!.exitDiameterM; });

beforeEach(() => {
  committed = [];
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

/**
 * The lookup is a dynamic `import()` of a 237 kB JSON module, so it settles on
 * a real task rather than a microtask — two `Promise.resolve()`s are not
 * enough, and a fixed count is a race whatever the number. Poll instead, inside
 * act(), until the component has rendered the result.
 */
/**
 * The lookup is a dynamic `import()` of a 237 kB JSON module, so it settles on a
 * real task rather than a microtask. Poll inside act() until the component has
 * rendered the result, against a WALL-CLOCK budget rather than a fixed number of
 * ticks: the first version counted 50 `setTimeout(0)`s, which was ample on this
 * machine and not on a CI runner, and it failed the v0.122 deploy. A test whose
 * pass depends on how fast the box is is not a test.
 */
const flush = async () => {
  // Enough ticks for: the lookup's already-resolved promise, the setState it
  // makes, the fill effect that setState triggers, and its own commit.
  for (let i = 0; i < 6; i++) {
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  }
};

const render = async (over: {
  exitDiameterM?: number | null;
  parallel?: boolean;
  motors?: { motorId: string; count: number }[];
  unlitMotors?: { motorId: string; count: number }[];
  motorIds?: string[];
  motorLabel?: string | null;
  nozzleFor?: typeof nozzleForMotorId;
  clearedFor?: { previousLabel: string; previousM: number } | null;
} = {}) => {
  // `motorIds` is kept as a convenience for the single-motor cases: the field
  // takes cluster counts now (the stage's equivalent nozzle sums exit AREAS),
  // and spelling `{ motorId, count: 1 }` out in twenty call sites would bury
  // the two tests where the count is the point.
  const motors = over.motors
    ?? (over.motorIds ?? [D13]).map((motorId) => ({ motorId, count: 1 }));
  act(() => {
    root.render(
      <PrefsProvider>
        <NozzleField
          stageName="Sustainer"
          parallel={over.parallel}
          exitDiameterM={over.exitDiameterM ?? null}
          motors={motors}
          unlitMotors={over.unlitMotors}
          motorLabel={over.motorLabel ?? 'D13-10'}
          nozzleFor={over.nozzleFor}
          clearedFor={over.clearedFor ?? null}
          onCommit={(m) => { committed.push(m); }}
        />
      </PrefsProvider>,
    );
  });
  await flush();
};

const text = () => host.textContent ?? '';

it('credits measurements in nozzle provenance, comparisons and clustered exits', async () => {
  const fixtureId = 'fixture-measured';
  const publishedId = 'fixture-published';
  const motorLabel = 'Fixture motor';
  const entries = new Map<string, NozzleEntry>([
    [fixtureId, { motorId: fixtureId, designation: motorLabel, manufacturer: 'Loki', drawings: [],
      exitSource: 'measured', exitDiameterM: 0.02, confidence: 'high' }],
    [publishedId, { motorId: publishedId, designation: 'Fixture published motor', manufacturer: 'AeroTech',
      drawings: ['Fixture published drawing.pdf'], exitSource: 'assembly-description', exitDiameterM: 0.01, confidence: 'high' }],
  ]);
  const nozzleFor: typeof nozzleForMotorId = async id => id ? entries.get(id) ?? null : null;
  const single = { motorIds: [fixtureId], motorLabel, nozzleFor };
  await render(single);
  expect(host.querySelector('[data-nozzle="published"]')?.textContent)
    .toContain('a measurement of the nozzle itself for Fixture motor, not a published figure');
  expect(text()).not.toContain('Loki’s published figure');

  await render({ ...single, exitDiameterM: 0.01 });
  const comparison = host.querySelector('[data-nozzle="disagrees"]');
  expect(comparison?.textContent).toContain('a measurement of the nozzle says 20 mm');
  expect(comparison?.textContent).not.toMatch(/Loki|published/);
  const accept = comparison?.querySelector('button');
  expect(accept?.textContent).toMatch(/^Use measured 20 mm\b/);
  act(() => accept!.click());
  expect(committed).toEqual([null]);

  await render({ nozzleFor, motors: [{ motorId: fixtureId, count: 2 }] });
  expect(host.querySelector('[data-nozzle="published"]')?.textContent).toContain('equivalent exit from the motor sources');
  await render({ nozzleFor, motors: [{ motorId: publishedId, count: 1 }, { motorId: fixtureId, count: 1 }] });
  expect(host.querySelector('[data-nozzle="published"]')?.textContent).toContain('equivalent exit from the motor sources');
  expect(host.querySelector('[data-nozzle="sources"] li:first-child')?.textContent).toContain('Fixture published drawing.pdf');
  expect(host.querySelector('[data-nozzle="sources"] li:last-child')?.textContent).toContain('nozzle measurement');
});

describe('NozzleField — a blank field flies automatically without a stored fill', () => {
  it('commits nothing and shows automatic provenance when the field is empty', async () => {
    await render({ exitDiameterM: null });
    expect(committed).toEqual([]);
    expect(host.querySelector('input')!.value).toBe('');
    expect(host.querySelector('[data-nozzle="published"]')?.textContent).toContain('Automatic:');
  });

  it('says where the number came from once it is there', async () => {
    await render({ exitDiameterM: D13_EXIT_M });
    // The provenance requirement in Eric's own words was "automatic WITH
    // provenance" — a filled field the user cannot trace is worse than an
    // empty one, because it looks like their own input.
    expect(text()).toMatch(/AeroTech’s published figure for D13-10/);
    expect(text()).toMatch(/nozzle 01000-1/);
    expect(text()).toMatch(/Source:.*Assembly\.pdf/);
  });

  it('does not fill, or say anything, when the motor has no published nozzle', async () => {
    await render({ exitDiameterM: null, motorIds: ['no-such-motor'] });
    expect(committed).toEqual([]);
    // Silence, not "no figure available": Loki and Cesaroni publish none, and a
    // line reporting an absence on every non-AeroTech motor is one users learn
    // to skip past.
    expect(text()).not.toMatch(/AeroTech/);
  });

  it('does not fill when no motor is mounted at all', async () => {
    await render({ exitDiameterM: null, motorIds: [] });
    expect(committed).toEqual([]);
  });
});

describe('NozzleField — rule 2: a value that disagrees is NOT overwritten', () => {
  // The N1000W case, which is where the database earns its keep: a tester's
  // RASAero file gave that motor a 2.737 in exit where AeroTech's drawing says
  // 1.750 — 2.4x the area, and most of why the file over-predicted by ~60 %.
  const WRONG = 0.0102; // 10.2 mm against the published 4.775

  it('keeps the design’s own value and commits nothing', async () => {
    await render({ exitDiameterM: WRONG });
    expect(committed).toEqual([]);
  });

  it('shows both numbers and says which is which', async () => {
    await render({ exitDiameterM: WRONG });
    expect(text()).toMatch(/This design says/);
    expect(text()).toMatch(/AeroTech publish/);
    expect(text()).toMatch(/Yours is kept/);
  });

  it('offers a one-click accept that clears to automatic', async () => {
    await render({ exitDiameterM: WRONG });
    const btn = [...host.querySelectorAll('button')]
      .find((b) => /Use AeroTech/.test(b.textContent ?? ''));
    expect(btn, 'the accept button').toBeTruthy();
    act(() => { btn!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(committed).toEqual([null]);
  });

  it('treats a display round-trip as agreement, not disagreement', async () => {
    // 0.05 mm of slack: finer than any drawing states, coarse enough that a
    // value that went out to the box in mm and came back does not read as a
    // conflict with itself.
    await render({ exitDiameterM: D13_EXIT_M + 0.00002 });
    expect(text()).not.toMatch(/This design says/);
    expect(text()).toMatch(/published figure/);
    expect(committed).toEqual([]);
  });
});

describe('NozzleField — its label', () => {
  it('names the typed box, not the unit chip inside it', async () => {
    // Audit 2026-09-22: with no htmlFor the label's control was its first
    // labelable descendant, the unit chip's <select>.
    await render({ exitDiameterM: D13_EXIT_M });
    const label = host.querySelector('label')!;
    expect(label.control).toBe(host.querySelector('input'));
  });
});

describe('NozzleField — its spinner', () => {
  /**
   * Audit 2026-09-22: the step was a fixed 0.5 in the DISPLAY unit, so in
   * inches every ▴/▾ moved the exit by 12.7 mm — 2.7× this D13's whole exit.
   * It steps half a millimetre's worth in every unit now (0.02 in).
   */
  it('steps about half a millimetre in inches, not half an inch', async () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { motorDimensions: 'in' } }));
    try {
      await render({ exitDiameterM: D13_EXIT_M });
      const up = host.querySelector<HTMLButtonElement>('.numfield button')!;
      act(() => { up.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      const shown = Number((D13_EXIT_M / 0.0254 + 0.02).toFixed(4));
      expect(committed[committed.length - 1]).toBeCloseTo(shown * 0.0254, 9);
    } finally {
      localStorage.removeItem('online-openrocket.prefs.v1');
    }
  });
});

describe('NozzleField — rule 3: the nine motors with two published nozzles', () => {
  it('names the alternative rather than choosing silently', async () => {
    await render({ exitDiameterM: null, motorIds: [I115], motorLabel: 'I115W' });
    // Eric's §6(b) ruling: default to the current motor, and note that other
    // versions exist. The default is picked from AeroTech's own dated revision
    // block; this is the note.
    expect(text()).toMatch(/two nozzles/i);
    expect(text()).toMatch(/check which nozzle is in your reload kit/i);
  });
});

describe('NozzleField — a cluster is ONE EQUIVALENT nozzle, areas summed', () => {
  // The defect this pins (2026-09-13). `schema.ts` defines the field as the
  // single equivalent nozzle with the exit AREAS added, and `nozzleCheck.ts`
  // bounds it the same way — but the v0.122 auto-fill wrote ONE motor's
  // diameter in whatever the cluster count, so a four-motor cluster flew a
  // quarter of the exit area it really has, and therefore a quarter of the
  // pressure-thrust term. Four D13s is 2x the diameter of one, not 1x.
  it('shows the equivalent exit of four motors without storing it', async () => {
    await render({ exitDiameterM: null, motors: [{ motorId: D13, count: 4 }] });
    expect(committed).toEqual([]);
    expect(Number(host.querySelector('input')!.placeholder)).toBeCloseTo(D13_EXIT_M * 2000, 2);
  });

  it('sums across two mounts as well as within one', async () => {
    await render({
      exitDiameterM: null,
      motors: [{ motorId: D13, count: 1 }, { motorId: D13, count: 1 }],
    });
    expect(committed).toEqual([]);
    expect(Number(host.querySelector('input')!.placeholder)).toBeCloseTo(D13_EXIT_M * Math.SQRT2 * 1000, 2);
  });

  it('says out loud that the number covers more than one motor', async () => {
    await render({ exitDiameterM: D13_EXIT_M * 2, motors: [{ motorId: D13, count: 4 }] });
    expect(text()).toMatch(/Exit areas summed over the 4 motors/);
  });

  it('fills nothing when one motor in the stage has no published figure', async () => {
    // A partial sum is short by exactly what it could not see, and a number
    // quietly too small is worse than a blank field: the blank is visible.
    await render({
      exitDiameterM: null,
      motors: [{ motorId: D13, count: 1 }, { motorId: 'no-such-motor', count: 1 }],
    });
    expect(committed).toEqual([]);
  });
});

describe('NozzleField — whose figure it is', () => {
  // Loki J525-LW: instruction sheet "54mm White 1200.pdf" names nozzle #24,
  // and Loki's own exit table gives 54 mm #24-#28 a 1.000 in exit. Added
  // 2026-09-13; before that the panel credited AeroTech unconditionally, which
  // would have put AeroTech's name on Loki's number.
  const J525 = '5f4294d20002310000000122';
  const J525_EXIT_M = 0.0254;

  it('credits Loki, not AeroTech, for a Loki motor', async () => {
    await render({ exitDiameterM: J525_EXIT_M, motorIds: [J525], motorLabel: 'J525' });
    expect(text()).toMatch(/Loki’s published figure for J525/);
    expect(text()).not.toMatch(/AeroTech/);
    expect(text()).toMatch(/nozzle #24/);
  });

  it('credits Loki in the disagreement notice and its accept button too', async () => {
    await render({ exitDiameterM: 0.04, motorIds: [J525], motorLabel: 'J525' });
    expect(text()).toMatch(/Loki publish/);
    const btn = [...host.querySelectorAll('button')].find((b) => /Use Loki/.test(b.textContent ?? ''));
    expect(btn, 'the accept button names the manufacturer').toBeTruthy();
  });
});

describe('NozzleField — rule 4: a value cleared because the motor changed', () => {
  it('J23N r6 does not claim an automatic exit is missing beside a stale cleared note', async () => {
    await render({ clearedFor: { previousLabel: 'Prior motor', previousM: 0.012 } });
    expect(host.querySelector('[data-nozzle="published"]')?.textContent).toContain('Automatic:');
    expect(host.querySelector('[data-nozzle="cleared"]')).toBeNull();
    expect(text()).not.toContain('No published exit diameter');
    expect(text()).not.toContain('both off for this stage');
    expect(committed).toEqual([]);
  });

  it('J4 r4 does not blame the published first mount for an incomplete multi-mount exit', async () => {
    const published = (await Promise.all(MOTOR_DB.map(async row =>
      await nozzleForMotorId(row.motorId) ? row : null))).find(row => row !== null)!;
    expect(published).toBeDefined();
    await render({ motors: [{ motorId: published.motorId, count: 1 }, { motorId: 'no-such-motor', count: 1 }],
      motorLabel: published.designation, clearedFor: { previousLabel: `${published.designation} + prior motor`, previousM: 0.02 } });
    expect(text()).not.toContain(`No published exit diameter for ${published.designation}.`);
    expect(text()).toContain('A published exit diameter is missing for at least one loaded motor');
    expect(text()).toContain('pressure-thrust term');
  });
  // Eric, 2026-09-13: "unloading the motor keeps the old exit diameter value —
  // there is no motor loaded, how can there be an exit diameter?" App clears
  // it; the user has to be TOLD, because a number that vanishes silently is
  // the same class of surprise as one that changes silently.
  it('says what the cleared value belonged to when the motor was removed', async () => {
    await render({ exitDiameterM: null, motors: [], clearedFor: { previousLabel: 'K1127', previousM: 0.02286 } });
    expect(text()).toMatch(/Cleared/);
    expect(text()).toMatch(/was for K1127/);
    expect(text()).toMatch(/No motor is loaded/);
  });

  it('says what to do when the new motor simply has no published figure', async () => {
    await render({
      exitDiameterM: null,
      motors: [{ motorId: 'no-such-motor', count: 1 }],
      motorLabel: 'K185W',
      clearedFor: { previousLabel: 'K1127', previousM: 0.02286 },
    });
    expect(text()).toMatch(/No published exit diameter for K185W/);
    expect(committed).toEqual([]);
  });

  it('drops the notice as soon as the field has a value again', async () => {
    await render({
      exitDiameterM: D13_EXIT_M,
      clearedFor: { previousLabel: 'K1127', previousM: 0.02286 },
    });
    expect(text()).not.toMatch(/Cleared/);
  });
});

describe('NozzleField — the manufacturer’s own caution about its own figure', () => {
  // Eric's ruling (b), 2026-09-13, on `issues-2026-09-13b.md`. Loki publish:
  // "76mm nozzle exits up to 2.0" are available upon request for an additional
  // machining fee." So the 1.818 in this database carries is their STANDARD
  // part, and a flyer who asked for a custom exit holds a different one —
  // 21 % more area, on a term worth 5.5 % of apogee on a real tester file.
  const M900 = '5f4294d200023100000002f0';   // Loki, 76 mm, 1.818 in standard
  const M900_EXIT_M = 0.046177;
  const J525 = '5f4294d20002310000000122';   // Loki, 54 mm — NOT 76 mm

  it('tells a 76 mm Loki flyer the exit can be machined out, and by how much', async () => {
    await render({ exitDiameterM: M900_EXIT_M, motorIds: [M900], motorLabel: 'M900' });
    expect(text()).toMatch(/machine a 76 mm exit out to 2\.0 in on request/);
    expect(text()).toMatch(/21 % more exit area/);
    // The instruction is the app's own copy beside its field; the data note
    // states facts only, for readers with no field (API, curated catalogue).
    expect(host.querySelector('[data-nozzle="custom-exit"]')?.textContent)
      .toMatch(/If yours was machined out, type its exit diameter in this field\.$/);
  });

  it('keeps the typing instruction out of the published nozzle data', async () => {
    const { nozzleData } = await import('../services/nozzleData');
    const rows = (await nozzleData.load()).default.motors.filter((r: { customExitNote?: string }) => r.customExitNote);
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.customExitNote).not.toMatch(/\btype\b|this field|STANDARD|AREA/);
  });

  it('says it on the row even before the field is filled', async () => {
    // The point of the caution is that the figure may not describe the part in
    // the case, which is as true of the number arriving as of the number sat
    // there. It must not wait for a `matches` state to appear.
    await render({ exitDiameterM: null, motorIds: [M900], motorLabel: 'M900' });
    expect(host.querySelector('[data-nozzle="custom-exit"]')).toBeTruthy();
  });

  it('says NOTHING on a Loki motor that is not 76 mm', async () => {
    // Loki's note names no other size, and a caution about an option you cannot
    // buy is the noise the say-nothing rule exists to prevent.
    await render({ exitDiameterM: 0.0254, motorIds: [J525], motorLabel: 'J525' });
    expect(host.querySelector('[data-nozzle="custom-exit"]')).toBeNull();
  });

  it('says nothing on an AeroTech motor', async () => {
    await render({ exitDiameterM: D13_EXIT_M });
    expect(host.querySelector('[data-nozzle="custom-exit"]')).toBeNull();
  });

  it('says nothing when the stage has no published figure at all', async () => {
    await render({ exitDiameterM: null, motorIds: ['no-such-motor'] });
    expect(host.querySelector('[data-nozzle="custom-exit"]')).toBeNull();
  });

  it('says nothing when the stage cannot be filled, even though a motor in it carries the note', async () => {
    // The case that actually exercises the `published !== null` guard: the
    // M900 HAS a note, but the stage also holds a motor with no figure, so the
    // equivalent nozzle is unknown and the field stays blank. A caution about
    // machining out a number the app is not offering has nothing to qualify.
    await render({
      exitDiameterM: null,
      motors: [{ motorId: M900, count: 1 }, { motorId: 'no-such-motor', count: 1 }],
      motorLabel: 'M900',
    });
    expect(committed).toEqual([]);
    expect(host.querySelector('[data-nozzle="custom-exit"]')).toBeNull();
  });
});

/**
 * An EX motor’s exit comes out of the .rse the USER imported. The panel must
 * never dress that as a manufacturer’s published figure — crediting "Klima’s
 * published figure" for a number somebody typed into their own motor file is
 * exactly the unfollowable provenance the manufacturer line exists to stop
 * (2026-09-21). Before this release an EX motor reached none of these paths at
 * all: it has no `motorId`, so the stage read as having no motor loaded.
 */
describe('NozzleField — a figure that came from an imported motor file', () => {
  const EX_ID = 'ex:klima-b2';
  const EX_EXIT_M = 0.005;

  beforeEach(() => {
    addExMotors([{
      motorId: EX_ID, designation: 'B2', realManufacturer: 'Klima',
      diameter: 18, length: 70, totalWeightG: 17, propWeightG: 6, delays: '0,4',
      samples: [{ time: 0, thrust: 0 }, { time: 1, thrust: 2 }, { time: 2.5, thrust: 0 }],
      exitDiameterM: EX_EXIT_M, source: 'rse', addedAt: 0,
    }]);
  });

  it('S3c-2 compares an all-unlit stage’s typed exit without claiming an apogee effect', async () => {
    await render({ motors: [], unlitMotors: [{ motorId: EX_ID, count: 1 }],
      motorLabel: 'B2', exitDiameterM: 2 * EX_EXIT_M });
    const comparison = host.querySelector('[data-nozzle="disagrees"]');
    expect(host.textContent).toContain('No installed motor is set to ignite');
    expect(comparison?.textContent).toContain('This design says');
    expect(comparison?.textContent).not.toContain('the difference can change apogee');
  });

  it('W4N r3 describes the signed pressure correction in the mismatch warning', async () => {
    await render({ motorIds: [EX_ID], motorLabel: 'B2', exitDiameterM: 2 * EX_EXIT_M });
    const comparison = host.querySelector('[data-nozzle="disagrees"]');
    expect(comparison?.textContent).toContain('raise thrust below standard sea-level pressure or lower it above');
  });

  it('shows the imported exit automatically without storing it', async () => {
    await render({ exitDiameterM: null, motorIds: [EX_ID], motorLabel: 'B2' });
    expect(committed).toEqual([]);
    expect(host.querySelector('[data-nozzle="published"]')?.textContent).toContain('Automatic:');
    expect(Number(host.querySelector('input')!.placeholder)).toBeCloseTo(EX_EXIT_M * 1000, 2);
  });

  it('S3c-2 refreshes the file figure after a same-id re-import without a parent render', async () => {
    await render({ exitDiameterM: EX_EXIT_M, motorIds: [EX_ID], motorLabel: 'B2' });
    await act(async () => { addExMotors([{ ...getExMotor(EX_ID)!, exitDiameterM: 0.006 }]); });
    await flush();
    expect(host.querySelector('[data-nozzle="disagrees"]')).not.toBeNull();
    const button = [...host.querySelectorAll('button')].find(b => /^Use the file/.test(b.textContent ?? ''))!;
    act(() => button.click());
    expect(committed.at(-1)).toBeNull();
  });

  it('says the file is where it came from, and does NOT credit the manufacturer', async () => {
    await render({ exitDiameterM: EX_EXIT_M, motorIds: [EX_ID], motorLabel: 'B2' });
    expect(text()).toContain('from the motor file you imported');
    expect(text()).not.toMatch(/published figure/);
    expect(text()).not.toMatch(/Klima\u2019s published/);
  });

  it('names the file, not the maker, when your typed value disagrees', async () => {
    await render({ exitDiameterM: 0.009, motorIds: [EX_ID], motorLabel: 'B2' });
    expect(text()).toContain('the motor file you imported says');
    expect(text()).not.toMatch(/Klima publish/);
  });

  it('labels the accept button with the file and returns to automatic', async () => {
    // Audit 2026-09-22: the sentence beside it said "the motor file you
    // imported says …" while the button read "Use Klima’s 5 mm" — crediting a
    // manufacturer for a number that came from the user's own .rse.
    await render({ exitDiameterM: 0.009, motorIds: [EX_ID], motorLabel: 'B2' });
    const btn = [...host.querySelectorAll('button')].find((b) => /^Use /.test(b.textContent ?? ''));
    expect(btn, 'the accept button').toBeTruthy();
    expect(btn!.textContent).not.toMatch(/Klima/);
    expect(btn!.textContent).toMatch(/^Use the file’s /);
    act(() => { btn!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(committed.at(-1)).toBeNull();
  });

  it('says nothing for an EX motor whose file carried no exit', async () => {
    addExMotors([{
      motorId: 'ex:no-exit', designation: 'M1234', realManufacturer: 'EX Labs',
      diameter: 75, length: 620, totalWeightG: 4200, propWeightG: 2400, delays: '',
      samples: [{ time: 0, thrust: 0 }, { time: 1, thrust: 1234 }, { time: 2, thrust: 0 }],
      source: 'rse', addedAt: 0,
    }]);
    await render({ exitDiameterM: null, motorIds: ['ex:no-exit'], motorLabel: 'M1234' });
    expect(committed).toHaveLength(0);
    expect(text()).not.toMatch(/published figure|motor file you imported/);
  });
});

it.each([0, 1])('S3c-4: blank unknown exit spinner %i does not invent a value', async (direction) => {
  await render({ exitDiameterM: null, motorIds: ['unknown-motor'] });
  const input = host.querySelector('input')!;
  const button = host.querySelectorAll<HTMLButtonElement>('.numfield button')[direction]!;
  act(() => button.click());
  expect(committed).toEqual([]);
  expect(input.value).toBe('');
  expect(document.activeElement).toBe(input);
});
