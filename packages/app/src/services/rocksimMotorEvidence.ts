import type { MotorMatchContext } from './motorMatchPolicy.js';
import { parseDecimal } from './xmlUtil.js';
import type { XmlDocument, XmlElement } from './xmlParse.js';
import { cautionNote } from './importNotes.js';

// Corpus maxima: 51 fields, 2 characters per field, 93 total characters.
export const MAX_RKT_SERIAL_LENGTH = 256;
export const MAX_RKT_SERIAL_RECORDS = 8192;
export const MAX_RKT_SERIAL_CHARACTERS = 1024 * 1024;

const lastField = (el: XmlElement | null, tag: string): XmlElement | undefined => {
  const fields = el?.querySelectorAll(`:scope > ${tag}`);
  return fields?.[fields.length - 1];
};
const scalarText = (el: XmlElement | undefined): string | undefined =>
  el && el.children.length === 0 ? el.textContent?.trim() : undefined;
const value = (el: XmlElement | null, tag: string, absent = NaN): number => {
  const field = lastField(el, tag);
  if (!field) return absent;
  const raw = scalarText(field);
  return raw ? parseDecimal(raw) : NaN;
};

export interface RocksimMotorIndex {
  mountsBySerial: ReadonlyMap<string, XmlElement | null>;
  mountFacts: Map<XmlElement, { tagName: string; bore: number; isMotorMount: number }>;
  simulationSets: ReadonlyMap<XmlElement, readonly XmlElement[]>;
  fileVersion: number;
  stageCount: number;
  useKnownMass: number;
  stage3Mass: number;
}

/** S1b-7: the importer already resolves mount identity before reading evidence. */
export function resolvedRocksimMotorIndex(doc: XmlDocument, design: XmlElement,
  simulationSets: RocksimMotorIndex['simulationSets']): RocksimMotorIndex {
  return { mountsBySerial: new Map(), mountFacts: new Map(), simulationSets, fileVersion: value(doc.documentElement, 'FileVersion'),
    stageCount: value(design, 'StageCount'), useKnownMass: value(design, 'UseKnownMass'), stage3Mass: value(design, 'Stage3Mass') };
}

/** One design walk per import; duplicate serials remain ambiguous. */
export function indexRocksimMotors(
  doc: XmlDocument, design: XmlElement, simulationSets: RocksimMotorIndex['simulationSets'], notes: string[] = [],
  importedParts?: ReadonlySet<XmlElement>,
): RocksimMotorIndex {
  const mountsBySerial = new Map<string, XmlElement | null>();
  const isMount = new Map<XmlElement, boolean>();
  let records = 0;
  let characters = 0;
  let omitted = false;
  const serialOwners = new Set<XmlElement>();
  for (const el of Array.from(design.querySelectorAll('SerialNo')).reverse()) {
    if (importedParts && (!el.parentElement || !importedParts.has(el.parentElement))) continue;
    if (el.parentElement?.tagName === 'SerialNo') continue;
    const owner = el.parentElement;
    if (!owner || serialOwners.has(owner)) continue;
    serialOwners.add(owner);
    // Never read descendant text: nested serials otherwise share and amplify it.
    if (el.children.length > 0) { omitted = true; continue; }
    const serial = el.textContent?.trim() ?? '';
    if (serial.length > MAX_RKT_SERIAL_LENGTH) { omitted = true; continue; }
    if (++records > MAX_RKT_SERIAL_RECORDS || (characters += serial.length) > MAX_RKT_SERIAL_CHARACTERS) {
      // A partial index could mistake a duplicate serial for an unambiguous mount.
      mountsBySerial.clear();
      omitted = true;
      break;
    }
    const mount = el.parentElement;
    if (mount?.tagName !== 'BodyTube') continue;
    if (!isMount.has(mount)) isMount.set(mount, value(mount, 'IsMotorMount') === 1);
    if (!isMount.get(mount)) continue;
    mountsBySerial.set(serial, mountsBySerial.has(serial) ? null : mount);
  }
  if (omitted) {
    // Even one skipped field can conceal a duplicate of an otherwise valid serial.
    mountsBySerial.clear();
    cautionNote(notes, 'I15.serial-evidence-limited',
      'Some motor mount serial fields were too large, nested or too numerous. Motor size and loaded-mass checks may be missing; check the selected motors before flying.');
  }
  return { ...resolvedRocksimMotorIndex(doc, design, simulationSets), mountsBySerial };
}

const engineSetCount = (sim: XmlElement, index: RocksimMotorIndex): number =>
  index.simulationSets.get(sim)?.length ?? 0;

/** A serial can name any element, including a padded unknown subtree. Read
 * only its direct children, once, even when many simulations name it. */
function mountFacts(mount: XmlElement | null, index: RocksimMotorIndex) {
  if (!mount) return undefined;
  let facts = index.mountFacts.get(mount);
  if (!facts) {
    const fields = new Map<string, number>();
    for (const child of mount.children) {
      if (['ID', 'IsMotorMount'].includes(child.tagName)) {
        const raw = scalarText(child);
        fields.set(child.tagName, raw ? parseDecimal(raw) : NaN);
      }
    }
    facts = { tagName: mount.tagName, bore: fields.get('ID') ?? NaN,
      isMotorMount: fields.get('IsMotorMount') ?? NaN };
    index.mountFacts.set(mount, facts);
  }
  return facts;
}

/** A stored result can identify a possible curve mismatch without a dry-mass
 * override. Seconds have the same meaning in legacy v2/v3 and v4 files.
 * Never attribute the final burnout of a cluster or staged flight to one motor.
 */
export function rocksimBurnTime(engineSet: XmlElement, index: RocksimMotorIndex): number | undefined {
  const sim = engineSet.closest('SimulationResults');
  const stageCount = index.stageCount;
  if (stageCount !== 1 || !sim
    || engineSetCount(sim, index) !== 1 || value(engineSet, 'EngineCount', 1) !== 1) return undefined;
  const ignition = value(engineSet, 'IgnitionDelay');
  const burn = value(sim, 'TimeToBurnout') - ignition;
  return Number.isFinite(ignition) && ignition >= 0 && Number.isFinite(burn) && burn > 0 ? burn : undefined;
}

/** Raw XML provenance only: defaults/sanitized geometry are not measurements.
 * RockSim v4 stores Mass0 in grams. Older v3 corpus files store kilograms;
 * they are deliberately ineligible rather than guessed from the magnitude.
 * An enabled single-stage dry-mass override is the only accepted dry mass.
 */
export function rocksimMotorEvidence(engineSet: XmlElement, index: RocksimMotorIndex, resolvedMount?: XmlElement | null): MotorMatchContext {
  const context: MotorMatchContext = { source: 'rocksim' };
  // A resolved node has identity even when its serial is absent or duplicated.
  // Explicit null means resolution failed; only standalone callers use raw serials.
  const serial = resolvedMount === undefined ? scalarText(lastField(engineSet, 'MountSerialNo')) : undefined;
  const mount = resolvedMount !== undefined ? resolvedMount : serial === undefined ? null : index.mountsBySerial.get(serial) ?? null;
  const facts = mountFacts(mount, index);
  const bore = facts?.bore ?? NaN;
  if (facts?.tagName === 'BodyTube' && facts.isMotorMount === 1 && bore > 0 && Number.isFinite(bore)) context.mountBoreMm = bore;
  const sim = engineSet.closest('SimulationResults');
  const { fileVersion, stageCount, useKnownMass } = index;
  if (fileVersion !== 4 || stageCount !== 1
    || useKnownMass !== 1 || !sim
    || engineSetCount(sim, index) !== 1 || value(engineSet, 'EngineCount') !== 1
    || facts?.isMotorMount !== 1) return context;
  const loadedMassG = value(sim, 'Mass0');
  const dryMassG = index.stage3Mass;
  const ignition = value(engineSet, 'IgnitionDelay');
  const burnTimeS = value(sim, 'TimeToBurnout') - ignition;
  if (![loadedMassG, dryMassG, burnTimeS].every(v => Number.isFinite(v) && v > 0)
    || !Number.isFinite(ignition) || ignition < 0 || loadedMassG <= dryMassG) return context;
  context.physical = { provenance: 'rocksim-single-stage-single-motor-known-dry-mass', loadedMassG, dryMassG,
    motorMassG: loadedMassG - dryMassG, burnTimeS };
  return context;
}
