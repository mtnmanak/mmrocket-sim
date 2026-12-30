import type { SavedConfig, StatedGuide } from '../model/design.js';
import { noticeQuantity } from '../prefs/units.js';
import type { ImportNote } from './importNotes.js';
import { noteField } from './noteField.js';

export const MAX_STATED_GUIDES = 256;
const GUIDE_NAME_SOURCE_LIMIT = 80;
// A code point can expand to a marker such as [U+E0100].
const GUIDE_NAME_LIMIT = GUIDE_NAME_SOURCE_LIMIT * 10;
export const MAX_STATED_GUIDES_ATTRIBUTE = MAX_STATED_GUIDES * (96 + GUIDE_NAME_LIMIT * 2);
export const usableRktGuideLength = (length: number): boolean => length >= 0.1 && length <= 100;

export function statedGuideName(name: string): string {
  return noteField(name, GUIDE_NAME_SOURCE_LIMIT).trim().replaceAll('|', '/');
}

export function validStatedGuides(value: unknown): value is StatedGuide[] {
  return Array.isArray(value) && value.length <= MAX_STATED_GUIDES && value.every(entry =>
    entry && typeof entry === 'object' && Object.keys(entry).every(key =>
      key === 'simulation' || key === 'lengthM' || key === 'name' || key === 'originalFile')
    && Number.isSafeInteger(entry.simulation) && entry.simulation > 0
    && (entry.lengthM === null || (Number.isFinite(entry.lengthM) && entry.lengthM >= 0))
    && (entry.name === undefined || (typeof entry.name === 'string' && entry.name.length > 0
      && entry.name.length <= GUIDE_NAME_LIMIT && !entry.name.includes('|') && noteField(entry.name) === entry.name
      && entry.name.trim() === entry.name))
    && (entry.originalFile === undefined || entry.originalFile === true));
}

/** Compare guides at the same 0.01 mm precision used to corroborate their units. */
export const sameRktGuideLength = (a: number, b: number): boolean => Math.abs(a - b) * 1000 <= 0.01;

/** Keep an example of each length before spending the remaining slots on repeats. */
export function limitStatedGuides(guides: StatedGuide[]): { guides: StatedGuide[]; note?: ImportNote } {
  if (guides.length <= MAX_STATED_GUIDES) return { guides };
  const distinct: StatedGuide[] = [];
  const repeats: StatedGuide[] = [];
  for (const guide of guides) {
    const length = guide.lengthM;
    if (distinct.some(first => length === null || first.lengthM === null
      ? length === first.lengthM : sameRktGuideLength(length, first.lengthM))) repeats.push(guide);
    else distinct.push(guide);
    if (distinct.length === MAX_STATED_GUIDES) break;
  }
  const kept = new Set([...distinct, ...repeats.slice(0, MAX_STATED_GUIDES - distinct.length)]);
  return {
    guides: guides.filter(guide => kept.has(guide)),
    note: {
      kind: 'I24.guide-record-limit', tier: 'caution',
      text: `The app kept guide length information from ${kept.size} of ${guides.length} simulations in this configuration. Check the original guide lengths and set Rod length before flying.`,
    },
  };
}

export function rktGuideLengthText(metres: number, unit = 'm'): string {
  return noticeQuantity('length', metres, unit, { digits: 6, otherUnit: unit === 'in' || unit === 'ft' ? 'm' : 'ft', otherDigits: 4 });
}

export const isStatedGuideNote = (kind: string): boolean =>
  kind === 'I24.configuration-shorter-guide' || kind === 'I24.configuration-longer-guide';

/** "Simulation 2", "Simulations 2 and 5", "Simulations 2, 3, 4, 5, 6 and 12 others". */
const simulationsText = (guides: readonly StatedGuide[]): string => {
  const label = ({ name, simulation }: StatedGuide) => name ? `\u201c${name}\u201d` : String(simulation);
  const names = guides.length > 6 ? [...guides.slice(0, 5).map(label), `${guides.length - 5} others`] : guides.map(label);
  return names.length === 1 ? `Simulation ${names[0]!}` : `Simulations ${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`;
};

/** The configuration's stated guides that differ from the Rod length in use: one line per length, however many simulations share it. */
export function statedGuideNotes(config: Pick<SavedConfig, 'statedGuides'> | undefined, rodM: number, unit?: string): ImportNote[] {
  const groups: { lengthM: number | null; originalFile?: true; simulations: StatedGuide[] }[] = [];
  for (const guide of config?.statedGuides ?? []) {
    const { simulation, lengthM, originalFile } = guide;
    if (lengthM !== null && sameRktGuideLength(lengthM, rodM)) continue;
    const group = groups.find(g => g.originalFile === originalFile
      && (g.lengthM === null || lengthM === null ? g.lengthM === lengthM : sameRktGuideLength(g.lengthM, lengthM)));
    if (!group) groups.push({ lengthM, originalFile, simulations: [guide] });
    else if (!group.simulations.some(stored => stored.simulation === simulation)) group.simulations.push(guide);
  }
  return groups.map(({ lengthM, originalFile, simulations }): ImportNote => {
    const shorter = lengthM !== null && lengthM < rodM;
    const one = simulations.length === 1;
    const states = `${simulationsText(simulations)} state${one ? 's' : ''}`;
    const source = originalFile ? ' in the original file' : '';
    return {
      kind: shorter ? 'I24.configuration-shorter-guide' : 'I24.configuration-longer-guide',
      tier: shorter ? 'caution' : 'information',
      text: lengthM === null
        ? `${states} no usable guide length${source}; ${one ? 'it flies' : 'they fly'} the Rod length setting, ${rktGuideLengthText(rodM, unit)}.`
        : `${states} a guide length of ${rktGuideLengthText(lengthM, unit)}${source}, but Rod length is ${rktGuideLengthText(rodM, unit)}. `
          + 'Rod length is one setting for all configurations; set it under Launch conditions on Motors & Configuration before you fly this one.'
          + (shorter ? ' A longer guide can make the reported guide-exit speed too high.' : ''),
    };
  });
}
