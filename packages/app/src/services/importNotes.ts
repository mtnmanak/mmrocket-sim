import { noteField } from './noteField.js';
import type { NoteTier } from '../components/Note.js';
import { INITIAL_UNITS, noticeQuantity, type UnitSelection } from '../prefs/units.js';
import { KERNEL_DEFAULT_MATERIALS } from '../tree/kernelDefaults.js';

/**
 * PER-LINE CONSEQUENCE TIERS FOR FILE-OPEN AND RESTORE NOTES (D7 §4, Eric
 * 2026-10-12, ruling 3).
 *
 * An open's note used to be one string with one severity for the whole box,
 * so a routine translation and a dropped flight input looked the same. Each
 * line is now an entry whose tier is set by the PRODUCER, at the point the
 * condition is known — never inferred by reading the English afterwards. A
 * line nobody flagged is Information, whatever it says: that is how a stored
 * or replayed plain string (an older autosave, a motor's persisted openNote)
 * renders, and why rewording a message can never change its tier.
 *
 * WHY A SIDE RECORD AND NOT A NEW ARRAY TYPE. The three readers and the tree
 * normaliser share `notes: string[]` with dozens of helpers and hundreds of
 * test assertions; a flagged line is pushed into that same array AND recorded
 * against it here (`flagNote`), so every existing reader of the text is
 * untouched. The reader hands its records across with `noteFlags(notes)`, and
 * `tierLines` pairs each record with ITS OWN pushed line — an identity join on
 * the exact string the producer wrote in the same call, consumed once per
 * occurrence, not a search for words.
 */
export interface ImportNote {
  /** Stable producer kind (R6 id plus a slug); N046 shows typed codes beside the line. */
  kind: string;
  tier: NoteTier;
  text: string;
  /** The part the line is about, when the producer knows it. */
  part?: string;
  /** The flight configuration the line is about, when the producer knows it. */
  configuration?: string;
  pluggedMotor?: PluggedMotorEvidence;
}

// RKT-12-1: shared by native and RockSim import and their note explanation.
export const OMITTED_PARTS_CONSEQUENCE = 'Their drag is not in the flight. Their weight counts only if a weight set for the whole stage includes it.';

export interface PluggedMotorEvidence {
  designation: string;
  fileField?: string;
  configId?: string;
  mounts: { mountId: string; identity?: string; configId?: string | null }[];
}

export function pluggedMotorText(evidence: PluggedMotorEvidence, count = evidence.mounts.length): string {
  const mounts = count > 1 ? ` (${count} mounts)` : '';
  const file = evidence.fileField === undefined ? '' : `, file EjectionDelay ${evidence.fileField}`;
  return `Motor ${noteField(evidence.designation)}${mounts}: plugged (no ejection charge${file}) — `
    + 'make sure recovery deploys on apogee/altitude, not the ejection charge.';
}

export function isStringNoteArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(note => typeof note === 'string');
}

const RANK: Record<NoteTier, number> = { information: 0, caution: 1, danger: 2 };

const flags = new WeakMap<string[], ImportNote[]>();

/** The density the engine flies in place of a zero bulk density, as every notice prints it. */
export function zeroDensityStandIn(units: UnitSelection = INITIAL_UNITS, parenthesized = false): string {
  return noticeQuantity('density', KERNEL_DEFAULT_MATERIALS.bulk.density, units, { parenthesized });
}

export function zeroBulkDensityNote(notes: string[], part: string, units: UnitSelection, density?: number): void {
  const replacement = density === undefined ? zeroDensityStandIn(units) : noticeQuantity('density', density, units);
  cautionNote(notes, 'I21.zero-bulk-density', `“${noteField(part)}”: zero bulk density cannot be flown by the app's engine; it uses ${replacement} instead, adding mass. Saving replaces the zero density. Check the part mass before flying.`);
}

export function zeroBulkDensityRemainder(notes: string[], count: number): void {
  cautionNote(notes, 'I21.zero-bulk-density', `${count} more part${count === 1 ? '' : 's'} with zero bulk density also use${count === 1 ? 's' : ''} a replacement, adding mass. Saving replaces the zero density. Check the part mass before flying.`);
}

/** Push a flagged line: the text into `notes`, the entry into its record. */
export function flagNote(notes: string[], entry: ImportNote): void {
  notes.push(entry.text);
  const list = flags.get(notes);
  if (list) list.push(entry); else flags.set(notes, [entry]);
}

/** Shorthand for the common case: a Caution line of `kind`. */
export function cautionNote(notes: string[], kind: string, text: string, extra?: Pick<ImportNote, 'part' | 'configuration'>): void {
  flagNote(notes, { kind, tier: 'caution', text, ...extra });
}

/** The entries flagged against `notes` (a copy); empty when none were. */
export function noteFlags(notes: readonly string[]): ImportNote[] {
  return [...(flags.get(notes as string[]) ?? [])];
}

/** Carry `from`'s lines AND their flags onto `into` (a helper wrote into its own array). */
export function appendNotes(into: string[], from: readonly string[]): void {
  const fromFlags = noteFlags(from);
  into.push(...from);
  if (!fromFlags.length) return;
  const list = flags.get(into);
  if (list) list.push(...fromFlags); else flags.set(into, fromFlags);
}

/** Re-attach records to an array that replaced the one they were flagged on (a filter, a copy). */
export function carryFlags(into: string[], records: readonly ImportNote[]): string[] {
  if (!records.length) return into;
  const list = flags.get(into);
  if (list) list.push(...records); else flags.set(into, [...records]);
  return into;
}

/** An unflagged line: Information. */
export function infoLine(text: string, kind = 'note'): ImportNote {
  return { kind, tier: 'information', text };
}

/**
 * Each text line as an entry: the producer's record where one was flagged for
 * that exact line (each record used once), else Information.
 */
export function tierLines(texts: readonly string[], records: readonly ImportNote[] = []): ImportNote[] {
  const pool = new Map<string, { entries: ImportNote[]; next: number }>();
  for (const record of records) {
    const text = record.text;
    const group = pool.get(text);
    if (group) group.entries.push(record);
    else pool.set(text, { entries: [record], next: 0 });
  }
  return texts.map((text) => {
    const group = pool.get(text);
    return group && group.next < group.entries.length ? group.entries[group.next++]! : infoLine(text);
  });
}

/** Legacy plain text (a stored or replayed note): every line Information. */
export function plainLines(text: string): ImportNote[] {
  return text.split('\n').filter((l) => l.length > 0).map((l) => infoLine(l));
}

export function tierRank(tier: NoteTier): number {
  return RANK[tier];
}

export function highestTier(lines: readonly Pick<ImportNote, 'tier'>[]): NoteTier {
  return lines.reduce<NoteTier>((acc, l) => (RANK[l.tier] > RANK[acc] ? l.tier : acc), 'information');
}

/** Danger, then Caution, then Information — stable within each tier. */
export function orderedLines<T extends Pick<ImportNote, 'tier'>>(lines: readonly T[]): T[] {
  return lines.map((l, i) => [l, i] as const)
    .sort(([a, i], [b, j]) => RANK[b.tier] - RANK[a.tier] || i - j)
    .map(([l]) => l);
}

/** "1 change" / "N changes". */
export function changesText(n: number): string {
  return `${n} change${n === 1 ? '' : 's'}`;
}

/**
 * A file-open/restore note as the notice bar draws it: an optional heading
 * ("Loaded “X”.") and the lines below it. `text` beside it (HeldNote, Notice)
 * stays the whole note, so everything that keys or names the note is as before.
 */
export interface NoteGroup {
  heading?: string;
  lines: ImportNote[];
}

/** The whole note's text: heading, then each line, as one string. */
export function groupText(group: NoteGroup): string {
  return [group.heading, ...group.lines.map((l) => l.text)].filter((t): t is string => !!t).join('\n');
}

/**
 * A held note's group, or — for a note written as plain text (an older
 * session's, a replayed one) — its lines as Information.
 */
export function groupOf(note: { text: string; group?: NoteGroup }): NoteGroup {
  return note.group ?? { lines: plainLines(note.text) };
}

/** The group without the lines whose text is in `drop` (identity of a line already shown). */
export function withoutLines(group: NoteGroup, drop: ReadonlySet<string>): NoteGroup {
  return { ...group, lines: group.lines.filter((l) => !drop.has(l.text)) };
}

/**
 * Rewrite one pushed line's text, keeping its record (and so its tier): the
 * open rewrites configuration labels once motors are known.
 */
export function renameNote(notes: string[], index: number, text: string): void {
  const before = notes[index];
  notes[index] = text;
  const hit = flags.get(notes)?.find((r) => r.text === before);
  if (hit) hit.text = text;
}

export function unpoweredStageIgnitionNote(designation: string): string {
  return `“${noteField(designation)}”: this configuration has no motor in the stage below, so this motor will not ignite. Check the staging on Motors & Configuration before flying.`;
}
