// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { archiveExMotors } from './exMotorArchive.js';
import { addExMotors, exToMotorSpec, getExMotor, loadExMotors, parseEng, parseRse } from './exMotors.js';
import { exportOrk } from './orkFile.js';
import { defaultTree, motorMounts } from '../tree/treeModel.js';

afterEach(() => {
  localStorage.clear();
  loadExMotors();
  vi.restoreAllMocks();
});

it.each(['live', 'copied aside'])('Save names the missing legacy maker when refused EX data is %s', state => {
  const motor = parseEng('Legacy 29 100 P 0.05 0.1 OriginalMaker\n0 0\n0.5 20\n1 0')[0]!;
  const refused = { ...motor, totalWeightG: 'bad' };
  const key = 'online-openrocket.ex-motors.v1';
  localStorage.setItem(state === 'live' ? key : `${key}.unreadable-backup`, JSON.stringify([refused]));
  const notes: string[] = [];
  const spec = exToMotorSpec(motor, Infinity);
  delete spec.exDefinition; // A session saved before source definitions were captured.
  const ref = { exMotorId: motor.motorId, designation: 'Legacy\n\u202e', diameter: 0.029,
    length: 0.1, delay: Infinity, exMotorSpec: spec };
  archiveExMotors([ref], notes);
  expect(notes.join(' ')).toContain('no maker is available');
  expect(notes.join(' ')).toContain('.eng, .rse or .txt');
  expect(notes.join(' ')).toContain('desktop OR');
  expect(notes.join(' ')).not.toMatch(/[\n\u202e]/);
  const tree = defaultTree(), saveNotes: string[] = [];
  exportOrk({ name: 'Legacy', tree, motors: { [motorMounts(tree)[0]!.id!]: ref }, notes: saveNotes });
  expect(saveNotes.join(' ')).toContain('no maker is available');
});

const libraryKey = 'online-openrocket.ex-motors.v1';
const sampleMotor = () => parseEng('Legacy 29 100 P 0.05 0.1 Maker\n0 0\n0.5 20\n1 0')[0]!;

it('Dec21:S1c-b1 assigns a later duplicate a stable unused ID and keeps the first curve', () => {
  const first = sampleMotor();
  const later = { ...first, samples: first.samples.map(p => ({ ...p, thrust: 2 * p.thrust })) };
  const occupied = { ...first, motorId: `${first.motorId}~2` };
  localStorage.setItem(libraryKey, JSON.stringify([first, later, occupied]));
  const notes: string[] = [];
  expect(loadExMotors(notes).map(m => m.motorId)).toEqual([first.motorId, `${first.motorId}~3`, occupied.motorId]);
  expect(JSON.parse(localStorage.getItem(libraryKey)!).map((m: typeof first) => m.motorId))
    .toEqual([first.motorId, `${first.motorId}~3`, occupied.motorId]);
  expect(getExMotor(first.motorId)?.samples).toEqual(first.samples);
  expect(getExMotor(`${first.motorId}~3`)?.samples).toEqual(later.samples);
  expect(notes.filter(n => n.includes('shared ID'))).toHaveLength(1);
  expect(notes.join(' ')).toContain('Check the curve when choosing a variant.');
  expect(loadExMotors(notes)).toHaveLength(3);
  expect(notes.filter(n => n.includes('shared ID'))).toHaveLength(1);
});

it('keeps the ID repair notice through reload until a dialog displays it', async () => {
  const first = sampleMotor();
  localStorage.setItem(libraryKey, JSON.stringify([first, first]));
  loadExMotors();
  vi.resetModules();
  const reloaded = await import('./exMotors.js');
  const notes: string[] = [];
  expect(reloaded.loadExMotors(notes, undefined, false)).toHaveLength(2);
  expect(notes.join(' ')).toContain('shared ID');
  expect(notes.join(' ')).not.toContain('Check the curve when choosing a variant.');
  const pending: string[] = [];
  reloaded.loadExMotors(pending, undefined, false);
  expect(pending).toEqual(notes);
  reloaded.acknowledgeExMotorIdRepair();
  const after: string[] = [];
  reloaded.loadExMotors(after);
  expect(after).toEqual([]);
});

it('retries writing repaired IDs on read without announcing an acknowledged repair again', () => {
  const motor = sampleMotor();
  const raw = JSON.stringify([motor, motor]);
  localStorage.setItem(libraryKey, raw);
  const storage = localStorage;
  const notes: string[] = [];
  vi.stubGlobal('localStorage', {
    getItem: storage.getItem.bind(storage), removeItem: storage.removeItem.bind(storage),
    setItem: () => { throw new Error('quota'); },
  });
  try {
    loadExMotors(notes);
    expect(notes.join(' ')).toContain('Browser storage did not save the new IDs.');
    expect(localStorage.getItem(libraryKey)).toBe(raw);
  } finally {
    vi.unstubAllGlobals();
  }
  const ids = [motor.motorId, `${motor.motorId}~2`];
  const laterNotes: string[] = [];
  expect(loadExMotors(laterNotes).map(m => m.motorId)).toEqual(ids);
  expect(JSON.parse(localStorage.getItem(libraryKey)!).map((m: typeof motor) => m.motorId)).toEqual(ids);
  expect(laterNotes).toEqual([]);
});

it('drops an unseen repair notice when the library is cleared', () => {
  const first = sampleMotor();
  localStorage.setItem(libraryKey, JSON.stringify([first, first]));
  loadExMotors();
  expect(localStorage.getItem(`${libraryKey}.id-repairs`)).not.toBeNull();
  localStorage.removeItem(libraryKey);
  const notes: string[] = [];
  expect(loadExMotors(notes)).toEqual([]);
  expect(notes).toEqual([]);
  // A motor imported later must not bring back the notice of the library that is gone.
  expect(localStorage.getItem(`${libraryKey}.id-repairs`)).toBeNull();
  addExMotors([sampleMotor()]);
  loadExMotors(notes);
  expect(notes).toEqual([]);
});

it.each([false, true])('reports whether repaired IDs reached storage (later write succeeds: %s)', restored => {
  const first = sampleMotor();
  const raw = JSON.stringify([first, first]);
  localStorage.setItem(libraryKey, raw);
  const storage = localStorage;
  vi.stubGlobal('localStorage', { getItem: storage.getItem.bind(storage), removeItem: storage.removeItem.bind(storage),
    setItem: () => { throw new Error('quota'); }, length: storage.length });
  expect(loadExMotors().map(m => m.motorId)).toEqual([first.motorId, `${first.motorId}~2`]);
  expect(localStorage.getItem(libraryKey)).toBe(raw);
  try {
    if (restored) {
      vi.unstubAllGlobals();
      expect(addExMotors([{ ...first, designation: 'Another' }]).stored).toBe(true);
    }
    const notes: string[] = [];
    loadExMotors(notes);
    expect(notes.join(' ')).toContain('shared ID');
    expect(notes.join(' ').includes('Browser storage did not save the new IDs.')).toBe(!restored);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('tells desktop OpenRocket users how to rename TXT originals in the save receipt', () => {
  const motor = sampleMotor();
  const tree = defaultTree();
  const notes: string[] = [];
  exportOrk({ name: 'EX snapshot', tree, notes, motors: { [motorMounts(tree)[0]!.id!]: {
    exMotorId: motor.motorId, exMotorSpec: exToMotorSpec(motor, Infinity),
    manufacturer: motor.realManufacturer, designation: motor.designation, diameter: 0.029, length: 0.1, delay: Infinity,
  } } });
  expect(notes.join(' ')).toContain('Rename a .txt motor file to .eng (RASP text) or .rse (RockSim XML) first.');
});

it.each(['totalWeightG', 'propWeightG'])('Dec21:S1c-2 refuses a damaged %s and retains the healthy sibling', key => {
  const healthy = sampleMotor();
  const broken = { ...healthy, designation: 'Broken', [key]: { toString: 0 } };
  localStorage.setItem(libraryKey, JSON.stringify([broken, healthy]));
  const notes: string[] = [];
  expect(loadExMotors(notes)).toEqual([healthy]);
  expect(notes.join(' ')).toMatch(/Broken.*mass.*object.*\.eng, \.rse or \.txt/);
});

it('Dec21:S1c-g4 names all three original file extensions in the unreadable-library caution', () => {
  localStorage.setItem(libraryKey, '{');
  const notes: string[] = [];
  expect(loadExMotors(notes)).toEqual([]);
  expect(notes.join(' ')).toContain('Keep the original .eng, .rse or .txt files');
});

it.each(['5,5', '5 mm', '', '0.'])('Dec21:S1c-3 distinguishes unreadable exits from unset exits (%s)', exit => {
  const notes: string[] = [];
  const [motor] = parseRse(`<engine-database><engine-list><engine code="B2" mfg="Test" dia="18" len="70" initWt="20" propWt="5" exitDia="${exit}"><data><eng-data t="0" f="0"/><eng-data t="0.1" f="5"/><eng-data t="1" f="0"/></data></engine></engine-list></engine-database>`, notes);
  expect(motor?.designation).toBe('B2');
  expect(motor?.exitDiameterM).toBeUndefined();
  expect(notes.some(n => n.includes('nozzle exit') && n.includes('was not used'))).toBe(exit === '5,5' || exit === '5 mm');
});

it('reports copying refused EX rows aside in the library write result', () => {
  const motor = parseEng('New 29 100 P 0.05 0.1 Maker\n0 0\n0.5 20\n1 0')[0]!;
  localStorage.setItem('online-openrocket.ex-motors.v1', JSON.stringify([{ ...motor, motorId: 'ex:legacy', totalWeightG: 'bad' }]));
  expect(addExMotors([motor])).toMatchObject({ stored: true, backedUp: true });
});
