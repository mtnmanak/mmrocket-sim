// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenMotorDialog } from './OpenMotorDialog.js';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { addExMotors, exToDbEntry, loadExMotors, parseEng } from '../services/exMotors.js';
import { EX_NO_MOTOR_FILES_NOTE } from '../services/exMotorLimits.js';
import { OpenMotorOffersChanged, type OpenMotorIdentity } from '../services/openMotorChoices.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const [candidate] = parseEng('F67C 29 127 6 0.043 0.112 AeroTech\n0 0\n0.1 80\n2 0');
const classic = { ...exToDbEntry(candidate!), motorId: 'dialog-classic', manufacturerAbbrev: 'AeroTech', propInfo: 'Classic' };
const white = { ...classic, motorId: 'dialog-white', designation: 'F67W', propInfo: 'White Lightning' };
const identities: OpenMotorIdentity[] = ['Enerjet', 'Another maker'].map((manufacturer, i) => ({
  key: String(i), ref: { manufacturer, designation: 'F67', diameter: 0.0286, length: 0.127, delay: 6 },
  candidates: [classic, white],
  carriedBy: [`Mount ${i + 1} — Configuration ${i + 1}`], locations: [],
}));
let host: HTMLDivElement;
let root: Root;
const apply = vi.fn().mockResolvedValue(undefined);
const later = vi.fn();
const button = (text: string) => [...host.querySelectorAll('button')].find(b => b.textContent === text)!;
const render = () => act(() => root.render(<OpenMotorDialog identities={identities} onApply={apply} onLater={later} />));
it('H1 cancels an EX import when the open-motor dialog unmounts', async () => {
  render();
  let finish!: (bytes: ArrayBuffer) => void;
  const file = new File([enerjetEng], 'pending.eng');
  Object.defineProperty(file, 'arrayBuffer', { value: () => new Promise<ArrayBuffer>(resolve => { finish = resolve; }) });
  const input = host.querySelector<HTMLInputElement>('input[type=file]')!;
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  button('Import .eng/.rse/.txt…').focus();
  act(() => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(document.activeElement?.textContent).toBe('Choose motors for this file');
  act(() => root.render(null));
  await act(async () => { finish(new TextEncoder().encode(enerjetEng).buffer); await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(loadExMotors()).toEqual([]);
});
it('gives an Apply failure its own Caution tier after an information import', async () => {
  render();
  await importText(0, enerjetEng);
  apply.mockRejectedValueOnce(new Error('Apply failed'));
  await act(async () => button('Apply').click());
  expect(host.querySelector('[role="alert"] .message-caution')?.textContent).toContain('Apply failed');
});
it('shows partial recovery at Caution and keeps readable library entries', async () => {
  const good = parseEng(enerjetEng)[0]!;
  localStorage.setItem('online-openrocket.ex-motors.v1', JSON.stringify([good, { ...good, motorId: 'ex:bad', totalWeightG: 'bad' }]));
  render();
  await importText(0, enerjetEng);
  const status = host.querySelector('[role="status"]')!;
  expect(status.classList.contains('message-caution')).toBe(true);
  expect(status.textContent).toContain('Refused motor entries were set aside');
  expect(status.textContent).toContain('rest of the library was kept');
  expect(status.textContent).not.toContain('started a new library');
});
it('S1c-12 shows an unreadable EX library caution when choosing motors for a file', () => {
  const key = 'online-openrocket.ex-motors.v1';
  const unreadable = '{broken';
  localStorage.setItem(key, unreadable);
  render();

  const status = host.querySelector('[role="status"].message-caution');
  expect(status?.textContent ?? '').toContain('The stored motor library could not be read. Its data was left in this browser.');
  expect(status?.classList.contains('sr-only')).toBe(false);
  expect(localStorage.getItem(key)).toBe(unreadable);
});
it('establishes a silent outcome region before a motor answer', async () => {
  render();
  const status = host.querySelector('[role="status"]');
  expect(status).not.toBeNull();
  expect(status!.textContent).toBe('');
  expect(status!.classList.contains('sr-only')).toBe(true);
  await importText(0, enerjetEng);
  expect(host.querySelector('[role="status"]')).toBe(status);
  expect(status!.textContent).toContain('Imported 1 EX motor');
  expect(status!.classList.contains('sr-only')).toBe(false);
});

it('shows the EX ID repair in its status region and then acknowledges it', () => {
  localStorage.setItem('online-openrocket.ex-motors.v1', JSON.stringify([candidate, candidate]));
  loadExMotors();
  render();
  expect(host.querySelector('[role="status"].message-caution')?.textContent).toContain('shared ID');
  const notes: string[] = [];
  loadExMotors(notes);
  expect(notes).toEqual([]);
});
it('B establishes an empty alert region that receives a refused selection', async () => {
  render();
  const alert = host.querySelector('[role="alert"]');
  expect(alert).not.toBeNull();
  expect(alert!.textContent).toBe('');
  const input = host.querySelectorAll<HTMLInputElement>('input[type=file]')[0]!;
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'notes.pdf')] });
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
  expect(host.querySelector('[role="alert"]')).toBe(alert);
  expect(alert!.textContent).toBe(EX_NO_MOTOR_FILES_NOTE);
});
async function importText(section: number, text: string, click = true) {
  if (click) act(() => host.querySelectorAll('fieldset')[section]!.querySelector('button')!.click());
  const inputs = host.querySelectorAll<HTMLInputElement>('input[type=file]');
  const input = inputs[section] ?? inputs[0]!;
  Object.defineProperty(input, 'files', { configurable: true, value: [new File([text], 'Enerjet_F67.eng')] });
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
}
// Al's complete 504-byte Enerjet_F67.eng, inlined so CI does not depend on docs/.
const enerjetEng = `; Enerjet F67 (1971 catalog No. 741) - digitized from catalog thrust curve,
; scaled to catalog total impulse 80 N-s. Approximation, not measured data.
F67 28.6 127 6 0.0430 0.1120 Enerjet
   0.030 36.13
   0.050 87.16
   0.080 76.78
   0.105 58.71
   0.140 56.90
   0.200 59.16
   0.300 64.58
   0.400 69.55
   0.500 74.52
   0.600 79.03
   0.700 84.00
   0.800 88.97
   0.870 91.23
   0.920 90.32
   0.950 86.26
   1.000 65.48
   1.050 48.32
   1.100 32.52
   1.150 17.61
   1.200 3.61
   1.230 0.00
;
`;
beforeEach(() => {
  localStorage.clear(); apply.mockClear(); later.mockClear();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('open motor dialog', () => {
  it('S7a-4 offers an imported EX motor only to a question with a matching length', async () => {
    const short = identities[0]!;
    const long = { ...short, key: 'long', ref: { ...short.ref, length: 0.2 } };
    act(() => root.render(<OpenMotorDialog identities={[short, long]} onApply={apply} onLater={later} />));
    await importText(0, enerjetEng);
    const [shortQuestion, longQuestion] = host.querySelectorAll('fieldset');
    expect(shortQuestion?.querySelector('input:checked')?.parentElement?.textContent).toContain('Enerjet F67 (EX');
    expect(longQuestion?.textContent).not.toContain('Enerjet F67 (EX');
  });

  it('S7a-4 refreshes the affected offers and waits for a new answer', async () => {
    const kept = identities[0]!.candidates[1]!;
    apply.mockRejectedValueOnce(new OpenMotorOffersChanged('0', [kept]));
    render();
    await act(async () => button('Apply').click());
    const [updated, other] = host.querySelectorAll('fieldset');
    expect(updated?.querySelectorAll('input[type=radio]')).toHaveLength(2);
    expect(updated?.querySelector('input:checked')).toBeNull();
    expect(other?.querySelector('input:checked')).not.toBeNull();
    expect(button('Apply').disabled).toBe(true);
    act(() => updated?.querySelector<HTMLInputElement>('input[type=radio]')?.click());
    await act(async () => button('Apply').click());
    expect(apply.mock.calls[1]?.[0]['0']).toEqual({ kind: 'catalogue', motor: kept });
  });

  it.each(['mm', 'in'])('S1c-2 / S3c-b2 labels EX snapshots in %s', unit => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { motorDimensions: unit } }));
    addExMotors([{ ...parseEng('E20 29 100 P 0.05 0.1 Home\n0 0\n0.5 40\n1 0')[0]!, flightSnapshot: {
      designation: 'H100', diameter: 0.054, length: 0.3, cgX: 0.15,
      times: [0, 1, 2], thrusts: [0, 200, 0], masses: [0.5, 0.4, 0.3],
    } }]);
    const group = { ...identities[0]!, ref: {
      manufacturer: 'Home', designation: 'H100', diameter: 0.054, length: 0.3, delay: 5,
    } };
    act(() => root.render(<PrefsProvider><OpenMotorDialog identities={[group]} onApply={apply} onLater={later} /></PrefsProvider>));
    const labels = [...host.querySelectorAll('label')].map(label => label.textContent);
    expect(labels).toContain(unit === 'mm' ? 'Home H100 (EX, 54 mm (2.126 in))' : 'Home H100 (EX, 2.126 in (54 mm))');
    expect(labels.some(label => label?.includes('E20'))).toBe(false);
  });

  it.each([true, false])('B1 selects the real Enerjet file using the LEM-1 reference (button click %s)', async click => {
    render();
    expect(new TextEncoder().encode(enerjetEng)).toHaveLength(504);
    await importText(0, enerjetEng, click);
    expect(host.textContent).toContain('Enerjet F67 (EX, 28.6 mm (1.126 in))');
    expect(host.textContent).not.toContain('No imported motor matches');
    expect(host.querySelectorAll('fieldset')[0]!.querySelector('input:checked')!.parentElement!.textContent).toContain('Enerjet F67 (EX');
    await act(async () => button('Apply').click());
    expect(apply.mock.calls[0]![0]['0']).toMatchObject({ kind: 'ex', motor: { realManufacturer: 'Enerjet', diameter: 28.6 } });
  });

  it.each([28.6, 38])('C2 reconciles another section EX choice after a %s mm replacement', async diameter => {
    render();
    await importText(0, enerjetEng);
    const storedEnd = loadExMotors()[0]!.samples.at(-1)!.time;
    await importText(1, `F67 ${diameter} 127 6 0.043 0.112 Enerjet\n0 0\n0.1 160\n${storedEnd} 0\n;\nF67 28.6 127 6 0.043 0.112 Another maker\n0 0\n0.1 90\n1 0`);
    const checked = host.querySelectorAll('fieldset')[0]!.querySelectorAll('input:checked');
    expect(checked).toHaveLength(1);
    await act(async () => button('Apply').click());
    const choice = apply.mock.calls[0]![0]['0'];
    if (diameter === 38) {
      expect(choice).toEqual({ kind: 'catalogue', motor: identities[0]!.candidates[0] });
      expect(checked[0]!.parentElement!.textContent).toContain('AeroTech F67C');
    } else {
      expect(choice.kind).toBe('ex');
      expect(choice.motor.samples.some((s: { thrust: number }) => s.thrust === 160)).toBe(true);
      expect(checked[0]!.parentElement!.textContent).toContain('Enerjet F67 (EX');
    }
  });

  it('shows two identities and their mounts/configurations, defaults to the matched rows', async () => {
    render();
    expect(host.querySelector('legend')?.textContent).toBe('Enerjet F67 (28.6 mm (1.126 in) × 127 mm (5 in))');
    expect(host.querySelectorAll('fieldset')).toHaveLength(2);
    expect(host.textContent).toContain('The file names Enerjet F67. The motor database has no Enerjet F67.');
    expect(host.textContent).toContain('Mount 2 — Configuration 2');
    expect(host.textContent).toContain(`AeroTech F67C (29 mm [1.142 in], ${Math.round(classic.totImpulseNs * 10) / 10} Ns, Classic)`);
    expect(host.querySelectorAll('input[type=radio]:checked')).toHaveLength(2);
    await act(async () => button('Apply').click());
    expect(apply).toHaveBeenCalledWith(Object.fromEntries(identities.map(g => [g.key, { kind: 'catalogue', motor: g.candidates[0] }])));
  });
  it('applies a rival and leave-empty together', async () => {
    render();
    const sections = host.querySelectorAll('fieldset');
    act(() => {
      sections[0]!.querySelectorAll<HTMLInputElement>('input')[1]!.click();
      sections[1]!.querySelectorAll<HTMLInputElement>('input')[2]!.click();
    });
    await act(async () => button('Apply').click());
    expect(apply).toHaveBeenCalledWith({ '0': { kind: 'catalogue', motor: identities[0]!.candidates[1] }, '1': { kind: 'empty' } });
  });
  it.each(['button', 'Escape'])('decide later via %s never applies edited selections', mode => {
    render();
    act(() => host.querySelectorAll<HTMLInputElement>('input[type=radio]')[2]!.click());
    act(() => {
      if (mode === 'button') button('Decide later').click();
      else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(later).toHaveBeenCalledOnce(); expect(apply).not.toHaveBeenCalled();
  });
  it('reuses the real EX import and selects its unique matching curve', async () => {
    render();
    const input = host.querySelector<HTMLInputElement>('input[type=file]')!;
    const openPicker = vi.spyOn(input, 'click').mockImplementation(() => {});
    const importer = button('Import .eng/.rse/.txt…');
    try {
      importer.focus();
      act(() => importer.click());
      expect(openPicker).toHaveBeenCalledOnce();
    } finally {
      openPicker.mockRestore();
    }
    const file = new File(['F67 28.6 127 6 0.043 0.112 Enerjet\n0 0\n0.1 80\n1 0'], 'Enerjet.eng');
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    expect(loadExMotors()).toHaveLength(1);
    expect(host.textContent).toContain('Enerjet F67 (EX, 28.6 mm (1.126 in))');
    await act(async () => button('Apply').click());
    expect(apply.mock.calls[0]![0]['0']).toMatchObject({ kind: 'ex', motor: { realManufacturer: 'Enerjet', designation: 'F67' } });
  });
  it('Dec21:S3d-b1 distinguishes matching imported curve choices', () => {
    const first = parseEng('F67 28.6 127 6 0.043 0.112 Enerjet\n0 0\n0.1 80\n1 0')[0]!;
    const second = { ...first, motorId: `${first.motorId}~2`, samples: first.samples.map(p => ({ ...p, time: p.time * 2 })) };
    const third = { ...first, motorId: `${first.motorId}~3`, delays: '8' };
    localStorage.setItem('online-openrocket.ex-motors.v1', JSON.stringify([first, second, third]));
    render();
    const labels = [...host.querySelectorAll('fieldset label')].map(label => label.textContent ?? '').filter(label => label.includes('Enerjet F67 (EX'));
    expect(labels).toHaveLength(3);
    expect(new Set(labels).size).toBe(3);
    expect(labels.every(label => label.includes('Ns') && label.includes(' s'))).toBe(true);
  });

  it('V257-3 pairs an imported maker with an equivalent spelling', () => {
    const ex = parseEng('F67 28.6 127 6 0.043 0.112 Ener-jet\n0 0\n0.1 80\n1 0')[0]!;
    localStorage.setItem('online-openrocket.ex-motors.v1', JSON.stringify([ex]));
    render();
    expect(host.textContent).toContain('Ener-jet F67 (EX');
  });
  it('keeps choices and shows a failed Apply, allowing retry', async () => {
    let reject!: (error: Error) => void;
    apply.mockReturnValueOnce(new Promise<void>((_, fail) => { reject = fail; }));
    render();
    const source = button('Apply');
    source.focus();
    act(() => source.click());
    expect(source.disabled).toBe(true);
    expect(document.activeElement?.textContent).toBe('Choose motors for this file');
    await act(async () => reject(new Error('Curve unavailable')));
    expect(host.querySelector('[role=alert]')!.textContent).toBe('⚠ Caution: Curve unavailable');
    expect(button('Apply').disabled).toBe(false);
    expect(host.querySelectorAll('input[type=radio]:checked')).toHaveLength(2);
    expect(later).not.toHaveBeenCalled();
  });
});
