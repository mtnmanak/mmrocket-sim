import type { SavedConfig, StatedGuide } from '../model/design.js';
import { noticeQuantity } from '../prefs/units.js';
import type { ImportNote } from './importNotes.js';

export const MAX_STATED_GUIDES = 256;
export const usableRktGuideLength = (length: number): boolean => length >= 0.1 && length <= 100;

export function validStatedGuides(value: unknown): value is StatedGuide[] {
  return Array.isArray(value) && value.length <= MAX_STATED_GUIDES && value.every(entry =>
    entry && typeof entry === 'object' && Object.keys(entry).length === 2
    && Number.isSafeInteger(entry.simulation) && entry.simulation > 0
    && (entry.lengthM === null || (Number.isFinite(entry.lengthM) && entry.lengthM >= 0)));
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

export function rktGuideLengthText(metres: number): string {
  return noticeQuantity('length', metres, 'm', { digits: 6, otherUnit: 'ft', otherDigits: 4 });
}

export const isStatedGuideNote = (kind: string): boolean =>
  kind === 'I24.configuration-shorter-guide' || kind === 'I24.configuration-longer-guide';

/** "Simulation 2", "Simulations 2 and 5", "Simulations 2, 3, 4, 5, 6 and 12 others". */
const simulationsText = (numbers: readonly number[]): string => {
  const names = numbers.length > 6 ? [...numbers.slice(0, 5).map(String), `${numbers.length - 5} others`] : numbers.map(String);
  return names.length === 1 ? `Simulation ${names[0]!}` : `Simulations ${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`;
};

/** The configuration's stated guides that differ from the Rod length in use: one line per length, however many simulations share it. */
export function statedGuideNotes(config: Pick<SavedConfig, 'statedGuides'> | undefined, rodM: number): ImportNote[] {
  const groups: { lengthM: number | null; simulations: number[] }[] = [];
  for (const { simulation, lengthM } of config?.statedGuides ?? []) {
    if (lengthM !== null && sameRktGuideLength(lengthM, rodM)) continue;
    const group = groups.find(g => g.lengthM === null || lengthM === null ? g.lengthM === lengthM : sameRktGuideLength(g.lengthM, lengthM));
    if (!group) groups.push({ lengthM, simulations: [simulation] });
    else if (!group.simulations.includes(simulation)) group.simulations.push(simulation);
  }
  return groups.map(({ lengthM, simulations }): ImportNote => {
    const shorter = lengthM !== null && lengthM < rodM;
    const one = simulations.length === 1;
    const states = `${simulationsText(simulations)} state${one ? 's' : ''}`;
    return {
      kind: shorter ? 'I24.configuration-shorter-guide' : 'I24.configuration-longer-guide',
      tier: shorter ? 'caution' : 'information',
      text: lengthM === null
        ? `${states} no usable guide length; ${one ? 'it flies' : 'they fly'} the Rod length setting, ${rktGuideLengthText(rodM)}.`
        : `${states} a guide length of ${rktGuideLengthText(lengthM)}, but Rod length is ${rktGuideLengthText(rodM)}. `
          + 'Rod length is one setting for all configurations; set it under Launch conditions on Motors & Configuration before you fly this one.'
          + (shorter ? ' A longer guide can make the reported guide-exit speed too high.' : ''),
    };
  });
}
