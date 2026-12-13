// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { MotorSpec } from '@online-openrocket/engine';
import { MotorBrowser } from './MotorBrowser.js';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { displayDesignation, hasMassData, MOTOR_DB, MOTOR_DB_DATE, setCatalogueOverlay } from '../services/motorDb.js';
import { PREFERRED_CURVE_FILES, isPreferredFlightCurve } from '../services/curveCuration.mjs';
import { bundledFiles, knownNoPublishedCurve, motorCurveFiles } from '../services/thrustcurve.js';
import { screenEntry } from '../services/catalogueOverlay.js';
import { CURATED_CHECK_SINCE } from '../services/catalogueClient.js';

vi.mock('../data/motors.json', async importOriginal => {
  const real = await importOriginal<{ default: { generated: string } }>();
  const { PREFERRED_CURVE_FILES, isPreferredFlightCurve } = await import('../services/curveCuration.mjs');
  const shipped = {
    motorId: 'closure-shipped-no-mass', designation: 'ClosureShipped', commonName: 'E20',
    manufacturerAbbrev: 'AT', diameter: 29, length: 100, avgThrustN: 20, maxThrustN: 40,
    totImpulseNs: 40, burnTimeS: 2, type: 'SU',
    impulseClass: 'E', availability: 'regular', delays: '5',
  };
  const preferred = PREFERRED_CURVE_FILES.find(f => isPreferredFlightCurve(f.motorId, f.simfileId))!;
  const curated = { ...shipped, motorId: preferred.motorId, designation: 'CuratedMass', commonName: 'CuratedMass' };
  return { default: { generated: real.default.generated, count: 2, motors: [shipped, curated] } };
});

vi.mock('../data/motorCurves.json', async () => {
  const { MOTOR_DB_DATE } = await import('../services/motorDb.js');
  const { PREFERRED_CURVE_FILES, isPreferredFlightCurve } = await import('../services/curveCuration.mjs');
  const { motorId, simfileId } = PREFERRED_CURVE_FILES.find(f => isPreferredFlightCurve(f.motorId, f.simfileId))!;
  const certified = { simfileId: 'massless-certified', source: 'cert', format: 'RASP', samples: [[0, 0], [1, 40], [2, 0]] };
  const curated = { ...certified, simfileId, source: 'user', masses: { totalWeightG: 100, propWeightG: 50 } };
  return { default: { catalogueGenerated: MOTOR_DB_DATE, complete: true, curves: { [motorId]: [certified, curated] } } };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('unlocks the preview and loads using the same curated file weights', async () => {
  const { motorId, simfileId } = PREFERRED_CURVE_FILES.find(f => isPreferredFlightCurve(f.motorId, f.simfileId))!;
  const motor = MOTOR_DB.find(m => m.motorId === motorId)!;
  expect(hasMassData(motor)).toBe(false);
  await bundledFiles(motorId);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const selected: MotorSpec[] = [];
  try {
    await act(async () => root.render(<PrefsProvider><MotorBrowser mountDiameterMm={motor.diameter} maxMotorLengthM={null}
      onClose={() => {}} onSelect={(_label, spec) => selected.push(spec)} /></PrefsProvider>));
    const row = [...host.querySelectorAll<HTMLTableRowElement>('tbody tr')].find(r => r.textContent?.includes(motor.designation))!;
    expect(row).toBeDefined();
    expect(row.getAttribute('aria-disabled')).toBeNull();
    await act(async () => row.click());
    const load = [...host.querySelectorAll<HTMLButtonElement>('.motor-load-row button')].find(b => b.textContent?.includes('Load'))!;
    await act(async () => load.click());
    expect(selected).toHaveLength(1);
    expect(motorCurveFiles(selected[0]!)?.flown.simfileId).toBe(simfileId);
    expect(selected[0]!.masses[0]).toBeCloseTo(0.1, 12);
  } finally {
    act(() => root.unmount());
    host.remove();
    localStorage.clear();
  }
});

it.each(['overlay', 'shipped'])('loads network masses for a %s motor absent from the complete bundle after a catalogue check', async source => {
  let motor = { ...MOTOR_DB[0]!, motorId: 'closure-new-motor', designation: 'ClosureNew', availability: 'regular' as const };
  if (source === 'shipped') {
    motor = { ...MOTOR_DB[0]!, availability: 'regular' };
  }
  expect(hasMassData(motor)).toBe(false);
  expect(screenEntry(motor)).toBeNull();
  localStorage.clear();
  localStorage.setItem('online-openrocket.motor-filters.v1', JSON.stringify({ includeOOP: true }));
  // A thrustcurve.org pull (before row 110) is dated before CURATED_CHECK_SINCE
  // and after the build. Once the build is newer than that, no such pull can
  // exist: a check dated after the build is curated, the shipped motor keeps
  // its no-curve memory and its row stays disabled (the D.7 test below covers
  // the snapshot side).
  const legacyAt = Date.parse(CURATED_CHECK_SINCE) - 86400_000;
  const legacyPull = legacyAt > Date.parse(MOTOR_DB_DATE);
  const overlay = { baseGenerated: MOTOR_DB_DATE,
    fetchedAt: new Date(legacyPull ? legacyAt : Date.parse(MOTOR_DB_DATE) + 86400_000).toISOString(),
    liveCount: MOTOR_DB.length + 1, added: source === 'overlay' ? [motor] : [], changed: [], removed: [], rejected: [] };
  setCatalogueOverlay(source === 'overlay' ? overlay : null);
  if (source === 'shipped') expect(await knownNoPublishedCurve(motor.motorId)).toBe(true);
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ results: [{ motorId: motor.motorId, format: 'RASP', source: 'cert',
    samples: [{ time: 0, thrust: 0 }, { time: 1, thrust: 40 }, { time: 2, thrust: 0 }],
    data: btoa('ClosureNew 29 100 P 0.05 0.1 Home\n0 0\n1 40\n2 0'),
  }] }), { headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fetcher);
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  const selected: MotorSpec[] = [];
  try {
    await act(async () => root.render(<PrefsProvider><MotorBrowser mountDiameterMm={motor.diameter} maxMotorLengthM={null}
      onClose={() => {}} onSelect={(_label, spec) => selected.push(spec)} /></PrefsProvider>));
    const search = host.querySelector<HTMLInputElement>('input[type=search]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, motor.designation);
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    const label = displayDesignation(motor.designation, motor.manufacturerAbbrev);
    const row = [...host.querySelectorAll<HTMLTableRowElement>('tbody tr')].find(r => {
      const cell = r.cells[0]?.cloneNode(true) as HTMLTableCellElement | undefined;
      cell?.querySelectorAll('.motor-oop, .motor-mass-note').forEach(note => note.remove());
      return cell?.textContent?.trim() === label;
    })!;
    expect(row).toBeDefined();
    if (source === 'shipped') {
      expect(row.getAttribute('aria-disabled'), host.textContent ?? '').toBe('true');
      await act(async () => { setCatalogueOverlay(overlay); });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
      if (!legacyPull) {
        expect(row.getAttribute('aria-disabled')).toBe('true');
        expect(fetcher).not.toHaveBeenCalled();
        return;
      }
    }
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(row.getAttribute('aria-disabled')).toBeNull();
    });
    await act(async () => row.click());
    const load = [...host.querySelectorAll<HTMLButtonElement>('.motor-load-row button')].find(b => b.textContent?.includes('Load'))!;
    await act(async () => {
      load.click();
      await vi.waitFor(() => expect(selected).toHaveLength(1));
    });
    expect(selected, host.textContent ?? '').toHaveLength(1);
    expect(selected[0]!.masses[0]).toBeCloseTo(0.1, 12);
    expect(fetcher).toHaveBeenCalledOnce();
    if (source === 'shipped') {
      await act(async () => { setCatalogueOverlay(null); });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
      expect(row.getAttribute('aria-disabled')).toBe('true');
    }
  } finally {
    act(() => root.unmount()); host.remove(); setCatalogueOverlay(null); localStorage.clear(); vi.unstubAllGlobals();
  }
});

/**
 * D.7 (owner 2026-10-27): under a curated-snapshot overlay the same shipped
 * motor reads the snapshot's curves file, not thrustcurve.org. The legacy
 * cases above keep today's download.
 */
it('under a snapshot overlay, loads a shipped motor absent from the bundle from the snapshot\'s curves file, with no thrustcurve.org request', async () => {
  const { catalogueFetch, daysAfter, manifestOf, publication } = await import('../services/catalogueFixture.testSupport.js');
  const motor = { ...MOTOR_DB[0]!, availability: 'regular' };
  expect(hasMassData(motor)).toBe(false);
  localStorage.clear();
  localStorage.setItem('online-openrocket.motor-filters.v1', JSON.stringify({ includeOOP: true }));
  const generated = daysAfter(MOTOR_DB_DATE, 2);
  const pub = await publication(`${generated}.2`, MOTOR_DB, { [motor.motorId]: [{ simfileId: 's1', source: 'cert', format: 'RASP',
    samples: [[0, 0], [1, 40], [2, 0]], masses: { totalWeightG: 100, propWeightG: 50 } }] });
  const serve = catalogueFetch(manifestOf(pub), [pub]);
  const thrustcurveOrg = vi.fn();
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).startsWith('https://catalogue.mountainmanrockets.com/')) return serve(input, init);
    thrustcurveOrg(String(input));
    return new Response(JSON.stringify({ results: [] }));
  });
  vi.stubGlobal('fetch', fetcher);
  setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: new Date().toISOString(), liveCount: 1,
    added: [], changed: [], removed: [], rejected: [],
    snapshot: { id: pub.id, generated, motorsSha256: pub.entry.motors.sha256,
      curves: { path: pub.entry.curves.path, bytes: pub.entry.curves.bytes, sha256: pub.entry.curves.sha256 } } });
  // Not yet read: unknown, so the row is pickable and Load asks the file.
  expect(await knownNoPublishedCurve(motor.motorId)).toBe(false);
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  const selected: MotorSpec[] = [];
  try {
    await act(async () => root.render(<PrefsProvider><MotorBrowser mountDiameterMm={motor.diameter} maxMotorLengthM={null}
      onClose={() => {}} onSelect={(_label, spec) => selected.push(spec)} /></PrefsProvider>));
    const search = host.querySelector<HTMLInputElement>('input[type=search]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, motor.designation);
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    const label = displayDesignation(motor.designation, motor.manufacturerAbbrev);
    const row = [...host.querySelectorAll<HTMLTableRowElement>('tbody tr')].find(r => {
      const cell = r.cells[0]?.cloneNode(true) as HTMLTableCellElement | undefined;
      cell?.querySelectorAll('.motor-oop, .motor-mass-note').forEach(note => note.remove());
      return cell?.textContent?.trim() === label;
    })!;
    await vi.waitFor(() => expect(row.getAttribute('aria-disabled')).toBeNull());
    await act(async () => row.click());
    const load = [...host.querySelectorAll<HTMLButtonElement>('.motor-load-row button')].find(b => b.textContent?.includes('Load'))!;
    await act(async () => {
      load.click();
      await vi.waitFor(() => expect(selected).toHaveLength(1));
    });
    expect(selected[0]!.masses[0]).toBeCloseTo(0.1, 12);
    expect(thrustcurveOrg).not.toHaveBeenCalled();
    expect(fetcher.mock.calls.map(c => String(c[0]))).toEqual([`https://catalogue.mountainmanrockets.com/${pub.entry.curves.path}`]);
  } finally {
    act(() => root.unmount()); host.remove(); setCatalogueOverlay(null); localStorage.clear(); vi.unstubAllGlobals();
  }
});
