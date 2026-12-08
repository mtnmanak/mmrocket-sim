import { afterEach, expect, it, vi } from 'vitest';
import { fileURLToPath } from 'node:url';

const { read, write } = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }));
vi.mock('node:fs', async original => ({ ...await original(), readFileSync: read }));
vi.mock('./atomic-write.mjs', () => ({ atomicWriteFileSync: write }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
  read.mockReset();
  write.mockReset();
});

const valid = { kind: 'BodyTube', manufacturer: 'Composite Warehouse', partNo: '4.5 Inch Airframe',
  insideDiameter: 0.111125, outsideDiameter: 0.1143, source: 'cw-tubes' };
const contaminated = { ...valid, source: 'desktop-24.12', length: 0.9144, mass: 0.39 };

async function expectConflict(presets) {
  read.mockReturnValue(JSON.stringify({ count: presets.length, presets }, null, 1) + '\n');
  const exit = vi.fn(() => { throw new Error('exit'); });
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const argv = ['node', fileURLToPath(new URL('./merge-cw-tubes.mjs', import.meta.url))];
  vi.stubGlobal('process', { ...process, argv, exit });

  await expect(import('./merge-cw-tubes.mjs')).rejects.toThrow('exit');
  expect(exit).toHaveBeenCalledWith(1);
  expect(error).toHaveBeenCalledWith(expect.stringContaining('CONFLICT'));
  expect(write).not.toHaveBeenCalled();
}

it.each([
  { source: 'desktop-24.12', length: 0.9144, mass: 0.39 },
  { source: 'desktop-24.12' },
  { length: 0.9144 },
  { mass: 0.39 },
])('refuses a same-diameter 4.5 inch airframe collision: %j', async fields => {
  await expectConflict([{ ...valid, ...fields }]);
});

it.each([
  { order: 'first', presets: [contaminated, valid] },
  { order: 'last', presets: [valid, contaminated] },
])('refuses a contaminated row that comes $order at the same CW key', async ({ presets }) => {
  await expectConflict(presets);
});
