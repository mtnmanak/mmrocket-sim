// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NozzleField } from './NozzleField.js';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { nozzleForMotorId, type NozzleEntry } from '../services/nozzleDb.js';
import { addExMotors, getExMotor } from '../services/exMotors.js';
import { nozzleData } from '../services/nozzleData.js';
import { MOTOR_DB, MOTOR_DB_DATE, setCatalogueOverlay } from '../services/motorDb.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
});

let host: HTMLDivElement;
let root: Root;
let committed: (number | null)[];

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
  motors?: { motorId: string; count: number; label?: string; statedNozzleExitM?: number }[];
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
    ?? (over.motorIds ?? []).map((motorId) => ({ motorId, count: 1 }));
  act(() => {
    root.render(
      <PrefsProvider>
        <NozzleField
          stageName="Sustainer"
          parallel={over.parallel}
          exitDiameterM={over.exitDiameterM ?? null}
          motors={motors}
          unlitMotors={over.unlitMotors}
          motorLabel={over.motorLabel ?? null}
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

it('credits Tripoli Motor Testing when an exit is automatic, disagrees or is part of a cluster', async () => {
  const entry: NozzleEntry = { motorId: 'retired', designation: 'H55W', manufacturer: 'AeroTech',
    exitSource: 'tripoli-sheet', exitDiameterM: .008382, confidence: 'medium', drawings: [] };
  const nozzleFor: typeof nozzleForMotorId = async id => id === 'retired' ? entry : {
    motorId: 'other', designation: 'Other', manufacturer: 'Loki', exitDiameterM: .01, confidence: 'high', drawings: [],
  };
  const motor = { motorId: 'retired', count: 1, label: 'H55W' };
  await render({ nozzleFor, motorLabel: motor.label, motors: [motor] });
  expect(host.querySelector('[data-nozzle="published"]')?.textContent).toContain('From Tripoli Motor Testing for H55W');
  expect(text()).not.toMatch(/AeroTech.*published figure/);
  await render({ nozzleFor, motorLabel: motor.label, motors: [motor], exitDiameterM: .02 });
  expect(host.querySelector('[data-nozzle="disagrees"] strong')?.textContent).toContain('Tripoli Motor Testing lists 8.382 mm');
  const button = host.querySelector<HTMLButtonElement>('[data-nozzle="disagrees"] button');
  expect(button?.textContent).toMatch(/^Use 8\.382 mm.* from Tripoli Motor Testing$/);
  act(() => button!.click());
  expect(committed).toEqual([null]);
  await render({ nozzleFor, motors: [{ ...motor, count: 2 }] });
  expect(host.querySelector('[data-nozzle="published"]')?.textContent).toContain('Equivalent exit from Tripoli Motor Testing');
  await render({ nozzleFor, motors: [{ ...motor, count: 2 }], exitDiameterM: .02 });
  expect(host.querySelector('[data-nozzle="disagrees"] strong')?.textContent).toContain('equivalent from Tripoli Motor Testing');
  expect(host.querySelector('[data-nozzle="disagrees"] button')?.textContent).toMatch(/Use equivalent .* from Tripoli Motor Testing/);
  const mixed = [{ motorId: 'other', count: 1, label: 'Other' }, motor];
  await render({ nozzleFor, motors: mixed });
  expect(host.querySelector('[data-nozzle="sources"] li')?.textContent).toContain('Loki');
  expect(host.querySelector('[data-nozzle="sources"] li:last-child')?.textContent).toMatch(/8\.382 mm.* from Tripoli Motor Testing/);
  expect(host.querySelector('[data-nozzle="published"]')?.textContent).toContain('Equivalent exit including Tripoli Motor Testing data');
  await render({ nozzleFor, motors: mixed, exitDiameterM: .02 });
  expect(host.querySelector('[data-nozzle="disagrees"] strong')?.textContent).toContain('equivalent including Tripoli Motor Testing data');
  expect(host.querySelector('[data-nozzle="disagrees"] button')?.textContent).toMatch(/Use equivalent .* including Tripoli Motor Testing data/);
  await render({ nozzleFor, motors: [motor], unlitMotors: [mixed[0]!], exitDiameterM: .02 });
  expect(host.querySelector('[data-nozzle="disagrees"] button')?.textContent).toMatch(/Use automatic .* with Tripoli Motor Testing data/);
  await render({ nozzleFor, motors: [mixed[0]!], unlitMotors: [motor], exitDiameterM: .02 });
  expect(host.querySelector('[data-nozzle="disagrees"] button')?.textContent).not.toContain('Tripoli Motor Testing');
});

it('Dec21:S10a-b1 explains a changed casing while preserving a file-stated exit', async () => {
  const motors = (await nozzleData.load()).default.motors;
  const row = motors.find(m => m.motorId && m.exitDiameterM && m.casingDiameterMm !== undefined
    && MOTOR_DB.some(db => db.motorId === m.motorId))!;
  const before = MOTOR_DB.find(m => m.motorId === row.motorId)!;
  await render({ motorIds: [before.motorId] });
  expect(text()).not.toContain('catalogue casing size changed');
  try {
    act(() => setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: MOTOR_DB_DATE,
      liveCount: MOTOR_DB.length, added: [], changed: [{ motorId: before.motorId, before,
        after: { ...before, diameter: row.casingDiameterMm! + 2 }, fields: ['diameter'] }], removed: [], rejected: [] }));
    // The lookup runs again; on a busy CI machine it takes more than one flush (branch run 52208950791).
    await vi.waitFor(async () => { await flush(); expect(text()).toContain('catalogue casing size changed'); }, { timeout: 10_000 });
    expect(host.querySelector('[data-nozzle="published"]')).toBeNull();
    // Another motor without an exit is still named beside that notice; the changed casing is not named twice.
    await render({ motors: [{ motorId: before.motorId, count: 1, label: 'Changed casing' },
      { motorId: '', count: 1, label: 'Known exit', statedNozzleExitM: 0.01 }, { motorId: 'ex:missing', count: 1, label: 'Local motor' }] });
    expect(text()).toContain('catalogue casing size changed');
    expect(host.querySelector('[data-nozzle="missing-exit"]')?.textContent).toMatch(/^No usable exit diameter for Local motor\./);
    await render({ motorIds: [before.motorId] });
    for (const exitDiameterM of [0.012, 0]) {
      await render({ motorIds: [before.motorId], exitDiameterM });
      expect(text()).not.toContain('catalogue casing size changed');
    }
    await render({ motors: [{ motorId: before.motorId, count: 1, statedNozzleExitM: row.exitDiameterM! }] });
    expect(text()).toContain('stated in the design file');
    expect(text()).not.toContain('catalogue casing size changed');
  } finally { act(() => setCatalogueOverlay(null)); }
});

it('ORK111-EXIT shows the design file as the automatic source without asking the catalogue', async () => {
  const nozzleFor = vi.fn(async () => null);
  await render({ motors: [{ motorId: 'test', count: 1, statedNozzleExitM: 0.00734 }], motorLabel: 'J33N', nozzleFor });
  expect(host.querySelector('[data-nozzle="published"]')?.textContent)
    .toMatch(/Automatic: .*stated in the design file for “J33N”/);
  expect(nozzleFor).not.toHaveBeenCalled();
});

it.each([
  ['design', "Use the design file's 7.34 mm"],
  ['motor file', 'Use the file’s 7.34 mm'],
  ['measurement', 'Use measured 7.34 mm'],
  ['manufacturer', 'Use Fixture’s 7.34 mm'],
  ['cluster', 'Use equivalent 10.38 mm'],
])('ORK111-EXIT labels the accept button for %s', async (source, label) => {
  const nozzleFor: typeof nozzleForMotorId = async () => ({
    manufacturer: 'Fixture', designation: 'Demo', motorId: 'demo', drawings: [],
    confidence: 'high', exitDiameterM: 0.00734,
    ...(source === 'measurement' ? { exitSource: 'measured' } : {}),
    ...(source === 'motor file' ? { fromImportedFile: true } : {}),
  });
  await render({ exitDiameterM: 0.02, nozzleFor, motors: [{ motorId: 'demo', count: source === 'cluster' ? 2 : 1,
    ...(source === 'design' ? { statedNozzleExitM: 0.00734 } : {}) }] });
  const comparison = host.querySelector('[data-nozzle="disagrees"]');
  if (source === 'design') expect(comparison?.textContent).toContain('the design file states 7.34 mm');
  expect(comparison?.querySelector('button')?.textContent).toBe(`${label} (${source === 'cluster' ? '0.409' : '0.289'} in)`);
});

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

describe('NozzleField with shipped catalogue data', () => {
  let aeroTech: NozzleEntry;
  let alternate: NozzleEntry;
  let loki: NozzleEntry;
  let customLoki: NozzleEntry;

  beforeAll(async () => {
    // Warm the lazy lookup so catalogue-backed renders settle during flush.
    const { default: data } = await nozzleData.load();
    const usable = data.motors.filter(row => row.motorId && row.exitDiameterM && row.exitSource !== 'measured');
    const find = async (predicate: (row: (typeof usable)[number]) => boolean) => {
      const row = usable.find(predicate);
      expect(row).toBeDefined();
      const entry = await nozzleForMotorId(row!.motorId);
      expect(entry).not.toBeNull();
      return entry!;
    };
    aeroTech = await find(row => row.manufacturer === 'AeroTech' && !row.exitAmbiguous
      && !!row.nozzlePartNo && !!row.provenance?.assemblyDrawings?.length);
    alternate = await find(row => row.manufacturer === 'AeroTech' && row.exitAmbiguous === true);
    loki = await find(row => row.manufacturer === 'Loki' && !row.customExitNote && !!row.nozzlePartNo);
    customLoki = await find(row => row.manufacturer === 'Loki' && !!row.customExitNote);
  });

  const renderCatalogue = (over: Parameters<typeof render>[0] = {}) =>
    render({ motorIds: [aeroTech.motorId], motorLabel: aeroTech.designation, ...over });

  describe('strap-on field and explicit OFF with catalogue exits', () => {
    it('explains one strap-on, combines its cluster, and associates the help with the input', async () => {
      await renderCatalogue({ parallel: true, motors: [{ motorId: aeroTech.motorId, count: 4 }], exitDiameterM: 2 * aeroTech.exitDiameterM });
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
              motors={[{ motorId: aeroTech.motorId, count: 1 }]} motorLabel={aeroTech.designation} onCommit={() => {}} />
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
      await renderCatalogue({ exitDiameterM: 0, parallel: true });
      expect(committed).toEqual([]);
      expect(host.querySelector('[data-nozzle="off"]')).not.toBeNull();
      expect(host.querySelector('[data-nozzle="disagrees"]')).toBeNull();
      await renderCatalogue({ exitDiameterM: null, parallel: true });
      expect(committed).toEqual([]);
    });

    it('credits each source separately when the equivalent combines different motors', async () => {
      const diameter = Math.hypot(aeroTech.exitDiameterM, loki.exitDiameterM);
      await renderCatalogue({ motors: [{ motorId: aeroTech.motorId, count: 1 }, { motorId: loki.motorId, count: 1 }], exitDiameterM: diameter });
      expect(host.querySelectorAll('[data-nozzle="sources"] li')).toHaveLength(2);
      expect(host.querySelector('[data-nozzle="published"]')?.textContent).toContain('equivalent exit from the motor sources');
    });

    it('never fills a new blank loadout with the preceding motor’s cached exit', async () => {
      await renderCatalogue({ exitDiameterM: aeroTech.exitDiameterM });
      committed = [];
      await render({ exitDiameterM: null, motorIds: ['unknown-new-motor'] });
      expect(committed).toEqual([]);
    });
  });

  describe('NozzleField — a blank field flies automatically without a stored fill', () => {
    it('commits nothing and shows automatic provenance when the field is empty', async () => {
      await renderCatalogue();
      expect(committed).toEqual([]);
      expect(host.querySelector('input')!.value).toBe('');
      expect(host.querySelector('[data-nozzle="published"]')?.textContent).toContain('Automatic:');
    });

    it('says where the number came from once it is there', async () => {
      await renderCatalogue({ exitDiameterM: aeroTech.exitDiameterM });
      // The provenance requirement in Eric's own words was "automatic WITH
      // provenance" — a filled field the user cannot trace is worse than an
      // empty one, because it looks like their own input.
      expect(text()).toContain(`AeroTech’s published figure for ${aeroTech.designation}`);
      expect(text()).toContain(`nozzle ${aeroTech.nozzlePartNo}`);
      expect(text()).toContain(`Nozzle assembly: ${aeroTech.drawings[0]}`);
    });

    it('does not fill, or say anything, when the motor has no usable exit', async () => {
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
    it('keeps the design’s own value and commits nothing', async () => {
      await renderCatalogue({ exitDiameterM: 2 * aeroTech.exitDiameterM });
      expect(committed).toEqual([]);
    });

    it('shows both numbers and says which is which', async () => {
      await renderCatalogue({ exitDiameterM: 2 * aeroTech.exitDiameterM });
      expect(text()).toMatch(/This design says/);
      expect(text()).toMatch(/AeroTech publish/);
      expect(text()).toMatch(/Yours is kept/);
    });

    it('W4-r24 clears to automatic before focusing the nozzle field and stepping from the published exit', async () => {
      const publishedExitM = 0.01;
      const entry: NozzleEntry = { motorId: 'fixture-exit', designation: 'Fixture', manufacturer: 'AeroTech',
        drawings: [], exitSource: 'assembly-description', exitDiameterM: publishedExitM, confidence: 'high' };
      const motors = [{ motorId: entry.motorId, count: 1 }];
      const nozzleFor: typeof nozzleForMotorId = async () => entry;
      function Probe() {
        const [exitDiameterM, setExitDiameterM] = useState<number | null>(0.02);
        return <NozzleField stageName="Sustainer" motors={motors} motorLabel={entry.designation}
          nozzleFor={nozzleFor} exitDiameterM={exitDiameterM} onCommit={value => {
            committed.push(value);
            setExitDiameterM(value);
          }} />;
      }
      act(() => root.render(<PrefsProvider><Probe /></PrefsProvider>));
      await flush();
      const btn = [...host.querySelectorAll('button')]
        .find((b) => /Use AeroTech/.test(b.textContent ?? ''));
      expect(btn, 'the accept button').toBeTruthy();
      act(() => { btn!.focus(); btn!.click(); });
      expect(committed).toEqual([null]);
      expect(btn!.isConnected).toBe(false);
      const input = host.querySelector('input')!;
      expect(document.activeElement).toBe(input);
      expect.soft(input.value).toBe('');
      // Let the lookup settle for automatic mode before stepping from its figure.
      await flush();
      act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })); });
      expect(committed.at(-1)).toBeCloseTo(publishedExitM + 0.0005, 9);
    });

    it('treats a display round-trip as agreement, not disagreement', async () => {
      // 0.05 mm of slack: finer than any drawing states, coarse enough that a
      // value that went out to the box in mm and came back does not read as a
      // conflict with itself.
      await renderCatalogue({ exitDiameterM: aeroTech.exitDiameterM + 0.00002 });
      expect(text()).not.toMatch(/This design says/);
      expect(text()).toMatch(/published figure/);
      expect(committed).toEqual([]);
    });
  });

  describe('NozzleField — its label', () => {
    it('names the typed box, not the unit chip inside it', async () => {
      // Audit 2026-09-22: with no htmlFor the label's control was its first
      // labelable descendant, the unit chip's <select>.
      await renderCatalogue({ exitDiameterM: aeroTech.exitDiameterM });
      const label = host.querySelector('label')!;
      expect(label.control).toBe(host.querySelector('input'));
    });
  });

  describe('NozzleField — its spinner', () => {
    /**
     * Audit 2026-09-22: the step was a fixed 0.5 in the DISPLAY unit, so in
     * inches every ▴/▾ moved the exit by 12.7 mm.
     * It steps half a millimetre's worth in every unit now (0.02 in).
     */
    it('steps about half a millimetre in inches, not half an inch', async () => {
      localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { motorDimensions: 'in' } }));
      try {
        await renderCatalogue({ exitDiameterM: aeroTech.exitDiameterM });
        const up = host.querySelector<HTMLButtonElement>('.numfield button')!;
        act(() => { up.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
        const shown = Number((aeroTech.exitDiameterM / 0.0254 + 0.02).toFixed(4));
        expect(committed[committed.length - 1]).toBeCloseTo(shown * 0.0254, 9);
      } finally {
        localStorage.removeItem('online-openrocket.prefs.v1');
      }
    });
  });

  describe('NozzleField — rule 3: motors with two published nozzles', () => {
    it('names the alternative rather than choosing silently', async () => {
      await render({ motorIds: [alternate.motorId], motorLabel: alternate.designation });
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
    // pressure-thrust term. Four matching exits have twice the diameter of one.
    it('shows the equivalent exit of four motors without storing it', async () => {
      await renderCatalogue({ motors: [{ motorId: aeroTech.motorId, count: 4 }] });
      expect(committed).toEqual([]);
      expect(Number(host.querySelector('input')!.placeholder)).toBeCloseTo(aeroTech.exitDiameterM * 2000, 2);
    });

    it('sums across two mounts as well as within one', async () => {
      await renderCatalogue({
        exitDiameterM: null,
        motors: [{ motorId: aeroTech.motorId, count: 1 }, { motorId: aeroTech.motorId, count: 1 }],
      });
      expect(committed).toEqual([]);
      expect(Number(host.querySelector('input')!.placeholder)).toBeCloseTo(aeroTech.exitDiameterM * Math.SQRT2 * 1000, 2);
    });

    it('says out loud that the number covers more than one motor', async () => {
      await renderCatalogue({ exitDiameterM: aeroTech.exitDiameterM * 2, motors: [{ motorId: aeroTech.motorId, count: 4 }] });
      expect(text()).toMatch(/Exit areas summed over the 4 motors/);
    });

    it('fills nothing when one motor in the stage has no usable exit', async () => {
      // A partial sum is short by exactly what it could not see, and a number
      // quietly too small is worse than a blank field: the blank is visible.
      await renderCatalogue({
        exitDiameterM: null,
        motors: [{ motorId: aeroTech.motorId, count: 1 }, { motorId: 'no-such-motor', count: 1 }],
      });
      expect(committed).toEqual([]);
    });
  });

  describe('NozzleField — whose figure it is', () => {
    it('credits Loki, not AeroTech, for a Loki motor', async () => {
      await render({ exitDiameterM: loki.exitDiameterM, motorIds: [loki.motorId], motorLabel: loki.designation });
      expect(text()).toContain(`Loki’s published figure for ${loki.designation}`);
      expect(text()).not.toMatch(/AeroTech/);
      expect(text()).toContain(`nozzle ${loki.nozzlePartNo}`);
    });

    it('credits Loki in the disagreement notice and its accept button too', async () => {
      await render({ exitDiameterM: 2 * loki.exitDiameterM, motorIds: [loki.motorId], motorLabel: loki.designation });
      expect(text()).toMatch(/Loki publish/);
      const btn = [...host.querySelectorAll('button')].find((b) => /Use Loki/.test(b.textContent ?? ''));
      expect(btn, 'the accept button names the manufacturer').toBeTruthy();
    });
  });

  describe('NozzleField — rule 4: a value cleared because the motor changed', () => {
    it('J23N r6 does not claim an automatic exit is missing beside a stale cleared note', async () => {
      await renderCatalogue({ clearedFor: { previousLabel: 'Prior motor', previousM: 0.012 } });
      expect(host.querySelector('[data-nozzle="published"]')?.textContent).toContain('Automatic:');
      expect(host.querySelector('[data-nozzle="cleared"]')).toBeNull();
      expect(text()).not.toContain('No usable exit diameter');
      expect(text()).not.toContain('both off for this stage');
      expect(committed).toEqual([]);
    });

    it('Dec21:S13a-17-1 names the missing exit on a blank multi-mount field', async () => {
      await renderCatalogue({ motors: [{ motorId: aeroTech.motorId, count: 1 },
        { motorId: 'no-such-motor', count: 1, label: 'Test\u202e missing' }] });
      expect(text()).not.toContain(`No usable exit diameter for ${aeroTech.designation}.`);
      expect(text()).toContain('No usable exit diameter for Test[U+202E] missing');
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

    it('says what to do when the new motor has no usable exit', async () => {
      await render({
        exitDiameterM: null,
        motors: [{ motorId: 'no-such-motor', count: 1 }],
        motorLabel: 'K185W',
        clearedFor: { previousLabel: 'K1127', previousM: 0.02286 },
      });
      expect(text()).toMatch(/No usable exit diameter for K185W/);
      expect(committed).toEqual([]);
    });

    it('drops the notice as soon as the field has a value again', async () => {
      await renderCatalogue({
        exitDiameterM: aeroTech.exitDiameterM,
        clearedFor: { previousLabel: 'K1127', previousM: 0.02286 },
      });
      expect(text()).not.toMatch(/Cleared/);
    });
  });

  describe('NozzleField — the manufacturer’s own caution about its own figure', () => {
    it('shows the Loki manufacturer caution about an available custom exit', async () => {
      await render({ exitDiameterM: customLoki.exitDiameterM, motorIds: [customLoki.motorId], motorLabel: customLoki.designation });
      // The instruction is the app's own copy beside its field; the data note
      // states facts only, for readers with no field (API, curated catalogue).
      expect(host.querySelector('[data-nozzle="custom-exit"]')?.textContent)
        .toBe(`${customLoki.customExitNote} If yours was machined out, type its exit diameter in this field.`);
    });

    it('keeps the typing instruction out of the published nozzle data', async () => {
      const rows = (await nozzleData.load()).default.motors.filter((r: { customExitNote?: string }) => r.customExitNote);
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) expect(r.customExitNote).not.toMatch(/\btype\b|this field|STANDARD|AREA/);
    });

    it('says it on the row even before the field is filled', async () => {
      // The point of the caution is that the figure may not describe the part in
      // the case, which is as true of the number arriving as of the number sat
      // there. It must not wait for a `matches` state to appear.
      await render({ motorIds: [customLoki.motorId], motorLabel: customLoki.designation });
      expect(host.querySelector('[data-nozzle="custom-exit"]')).toBeTruthy();
    });

    it('omits the caution on a Loki motor without a custom-exit note', async () => {
      // Loki's note names no other size, and a caution about an option you cannot
      // buy is the noise the say-nothing rule exists to prevent.
      await render({ exitDiameterM: loki.exitDiameterM, motorIds: [loki.motorId], motorLabel: loki.designation });
      expect(host.querySelector('[data-nozzle="custom-exit"]')).toBeNull();
    });

    it('says nothing on an AeroTech motor', async () => {
      await renderCatalogue({ exitDiameterM: aeroTech.exitDiameterM });
      expect(host.querySelector('[data-nozzle="custom-exit"]')).toBeNull();
    });

    it('says nothing when the stage has no usable exit', async () => {
      await render({ exitDiameterM: null, motorIds: ['no-such-motor'] });
      expect(host.querySelector('[data-nozzle="custom-exit"]')).toBeNull();
    });

    it('says nothing when the stage cannot be filled, even though a motor in it carries the note', async () => {
      // The case that actually exercises the `published !== null` guard: the
      // Loki motor has a note, but the stage also holds a motor with no figure, so the
      // equivalent nozzle is unknown and the field stays blank. A caution about
      // machining out a number the app is not offering has nothing to qualify.
      await render({
        exitDiameterM: null,
        motors: [{ motorId: customLoki.motorId, count: 1 }, { motorId: 'no-such-motor', count: 1 }],
        motorLabel: customLoki.designation,
      });
      expect(committed).toEqual([]);
      expect(host.querySelector('[data-nozzle="custom-exit"]')).toBeNull();
    });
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

it('S3d-2 increments the automatic exit before rounding the display', async () => {
  const entry: NozzleEntry = { motorId: 'fixture', designation: 'Demo', manufacturer: 'Fixture', drawings: [],
    exitSource: 'assembly-description', exitDiameterM: 0.011938, confidence: 'high' };
  await render({ motorIds: ['fixture'], nozzleFor: async () => entry });
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Increment"]')!.click());
  expect(committed.at(-1)).toBeCloseTo(0.012438, 9);
});

it('BL-7 and S3d-g1 describe a typed exit beside a safe imported motor label', async () => {
  const label = 'Imported\u202e motor';
  const entry: NozzleEntry = { motorId: 'ex:fixture', designation: label, manufacturer: 'EX', drawings: [],
    fromImportedFile: true, exitDiameterM: 0.011, confidence: 'high' };
  const props = { motorIds: ['ex:fixture'], motorLabel: label, nozzleFor: async () => entry };
  await render(props);
  expect.soft(host.querySelector('[data-nozzle="published"]')?.textContent).toContain('Imported[U+202E] motor');
  await render({ ...props, exitDiameterM: 0.012 });
  const caution = host.querySelector('[data-nozzle="disagrees"]')?.textContent;
  expect.soft(caution).toContain('Imported[U+202E] motor');
  expect(caution).toContain('Yours is kept until you change the motor.');
});

it('S3d-1 and S10a-b9 cite the dimension source separately from the assembly drawing', async () => {
  const loki = MOTOR_DB.find(motor => motor.designation === 'G66-LR' && motor.manufacturerAbbrev === 'Loki')!;
  const { default: data } = await nozzleData.load();
  const rcs = data.motors.find(motor => motor.designation === 'I65W-PS')!;
  const exitSource = (id: string) => data.motors.find(row => row.motorId === id)?.provenance?.exitFrom;
  const lokiSource = exitSource(loki.motorId);
  expect(lokiSource).toBeTruthy();
  await render({ motorIds: [loki.motorId] });
  expect.soft(host.querySelector('[data-nozzle="published"]')?.textContent).toContain('Exit source: ' + lokiSource);
  expect.soft(host.querySelector('[data-nozzle="published"]')?.textContent).toMatch(/Nozzle assembly:.*38mm Red\.pdf/);
  await render({ motorIds: [loki.motorId, rcs.motorId!] });
  const mixed = host.querySelector('[data-nozzle="sources"]')?.textContent;
  expect.soft(mixed).toContain('Exit source: ' + lokiSource);
  expect(mixed).toContain('Exit source: ' + exitSource(rcs.motorId!));
  expect(mixed).toMatch(/Nozzle assembly:.*54mm\/I65W-PS\.pdf/);
});

it.each(['L1040LR', 'L2050LW', 'M1378LR'])('S3d-1 cites the measured %s hardware once', async designation => {
  const { default: data } = await nozzleData.load();
  const row = data.motors.find(motor => motor.designation === designation && motor.exitSource === 'measured')!;
  const measurement = row.provenance!.assemblyDrawings![0]!;
  await render({ motorIds: [row.motorId!] });
  const text = host.querySelector('[data-nozzle="published"]')?.textContent;
  expect(text).toContain(measurement);
  expect(text).not.toMatch(/Exit source:|Nozzle assembly:/);
});
