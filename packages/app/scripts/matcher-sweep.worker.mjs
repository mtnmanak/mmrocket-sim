import { readFileSync, appendFileSync } from 'node:fs';
import { atomicWriteFileSync as writeFileSync } from './atomic-write.mjs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { Window } from 'happy-dom';
import { inlineXmlCdata, replayXml, xmlNum, xmlText } from '../src/services/xmlUtil.ts';
import { contentFormatBytes, parseDesignFile } from '../src/services/designFile.ts';
import { gunzipCapped, unzipMember } from '../src/services/zipMember.ts';
import { unpackDesignXml } from '../src/services/orkLargeFile.ts';
import { rktDelayValue, rktEjectionDelay } from '../src/services/rocksimFile.ts';
import { matcherBoosterEnabled } from './matcher-inventory.mjs';
import { matcherEngineName } from './matcher-engine-name.mjs';
import { readVerifiedInput } from './matcher-sweep.input.mjs';
import { resolveMatcherCommit } from './matcher-sweep.revision.mjs';
import { G80_EQUIVALENT } from '../src/services/motorMatchPolicy.ts';
import { isMain } from '../../../scripts/is-main.mjs';

// Mirror the record wrappers recognized by importRkt. Number only eligible
// simulations, as the importer does when constructing configuration IDs.
function rockSimRecords(doc) {
  const root = doc.documentElement;
  const design = doc.querySelector('RockSimDocument > DesignInformation > RocketDesign')
    ?? (root.tagName.split(':').at(-1) === 'RockSimDocument' ? root.querySelector(':scope > DesignInformation > RocketDesign') : null);
  const roots = new Set([root, design]);
  const ownsRecords = el => !!el && (roots.has(el) || (el.tagName === 'SimulationResultsList' && roots.has(el.parentElement)));
  const simulations = new Map([...doc.querySelectorAll('SimulationResults')]
    .filter(el => ownsRecords(el.parentElement)).map((el, i) => [el, i + 1]));
  return el => {
    const parent = el.parentElement;
    const slot = /^Stage([123])Engines$/.exec(parent?.tagName);
    const wrapper = slot ? parent.parentElement : parent;
    return { number: simulations.get(wrapper), eligible: ownsRecords(wrapper) || simulations.has(wrapper),
      stage: slot ? 3 - Number(slot[1]) : 0 };
  };
}

const sameEngine = (row, ref) => ref.designation === row.designation && (!row.manufacturer || ref.manufacturer === row.manufacturer);
function consistentDelay(row, ref) {
  return ref.statedDelay === undefined || ref.statedDelay === row.delay;
}

function frozenRockSimReferences(raw, refs) {
  const groups = new Map();
  for (const row of raw) {
    if (row.excluded || !row.designation) continue;
    if (!groups.has(row.config)) groups.set(row.config, []);
    groups.get(row.config).push(row);
  }
  const groupKeys = new Map([...groups].map(([config, rows]) => [config, JSON.stringify(rows.map(r => r.fingerprint).sort())]));
  const retained = new Set(refs.map(ref => ref.config));
  return row => {
    const configs = retained.has(row.config) ? [row.config]
      : [...retained].filter(config => groupKeys.get(config) === groupKeys.get(row.config));
    const names = refs.map((ref, index) => ({ ref, index })).filter(({ ref }) => sameEngine(row, ref.ref));
    const routed = names.filter(({ ref }) => configs.includes(ref.config));
    const candidates = routed.filter(({ ref }) => consistentDelay(row, ref.ref));
    if (candidates.length === 1) {
      const [{ ref, index }] = candidates;
      const contenders = groups.get(row.config).filter(r => sameEngine(r, ref.ref) && consistentDelay(r, ref.ref));
      // Identical rows naming one serial can describe copies of a cluster.
      if (new Set(contenders.map(r => r.mount ? r.fingerprint : r.ordinal)).size === 1) return { config: ref.config, index };
    }
    // A matching engine without a proven route could have been folded after
    // the importer repaired a serial. There is no evidence it was discarded.
    const plausible = routed.length || (!configs.length && names.some(({ ref }) => consistentDelay(row, ref.ref)));
    return plausible ? { unresolved: 'frozen RockSim mount attribution is unresolved' } : {};
  };
}

export async function runMatcherInput(file, libraries, emit) {
  for (const side of ['baseline', 'current']) {
    const win = new Window();
    Object.assign(globalThis, { DOMParser: win.DOMParser, XMLSerializer: win.XMLSerializer, localStorage: win.localStorage });
    globalThis.fetch = () => Promise.reject(new Error('Offline matcher sweep'));
    const lib = libraries[side];
    const data = readVerifiedInput(file);
    let kind = /\.rkt$/i.test(file.path) ? 'rkt' : /\.cdx1$/i.test(file.path) ? 'cdx1' : 'ork';
    try {
      const extensions = [`.${kind}`, '.ork', '.rkt', '.cdx1'];
      const bytes = side === 'current' ? unpackDesignXml(data, extensions, kind).bytes
        : data[0] === 0x50 && data[1] === 0x4b ? unzipMember(data, extensions, kind)
          : data[0] === 0x1f && data[1] === 0x8b ? gunzipCapped(data, kind) : data;
      kind = contentFormatBytes(bytes) ?? kind;
      if (kind === 'rkt' && new TextDecoder().decode(bytes.subarray(0, 64)).includes('[[RS')) {
        let rejection;
        try { lib.importRkt(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)); }
        catch (error) { rejection = String(error); }
        if (!rejection?.includes('BINARY RockSim')) throw new Error('Binary importer rejection changed');
        emit({ ...file, side, kind, status: 'unsupported-binary', error: rejection, raw: null });
        await win.happyDOM.close();
        continue;
      }
      const xml = inlineXmlCdata(lib.decodeXml(bytes).xml.replace(/^\uFEFF?\s*<\?xml[^?]*\?>/, ''));
      const doc = new win.DOMParser().parseFromString(xml, 'text/xml');
      if (doc.querySelector('parsererror')) throw new Error('Raw inventory XML parse failure');
      if (kind === 'rkt' && doc.documentElement.tagName === 'SOAP-ENV:Envelope'
        && xml.includes('clr/nsassem/RASAero/')) {
        let rejection;
        try { lib.importRkt(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)); }
        catch (error) { rejection = String(error); }
        if (!rejection?.includes('missing RocketDesign')) throw new Error('Legacy RASAero rejection changed');
        emit({ ...file, side, kind, status: 'unsupported-legacy-rasaero', error: rejection,
          legacyEngineNames: [...doc.querySelectorAll('EngineName')].map(el => el.textContent.trim()) });
        await win.happyDOM.close();
        continue;
      }
      const text = (el, tag) => el.querySelector(`:scope > ${tag}`)?.textContent?.trim() ?? '';
      const simNumbers = kind === 'cdx1'
        ? new Map(Array.from(doc.querySelectorAll('SimulationList > Simulation'), (sim, i) => [sim, i + 1]))
        : undefined;
      const rockSimRecord = kind === 'rkt' ? rockSimRecords(doc) : undefined;
      const raw = kind === 'rkt' ? [...doc.querySelectorAll('EngineSet')].map((el, ordinal) => {
        const { number, eligible, stage } = rockSimRecord(el);
        const designation = xmlText(el, ':scope > EngineCode') ?? '';
        const manufacturer = xmlText(el, ':scope > EngineMfg') ?? '';
        // RockSim serials are trimmed strings. Numeric delay fields instead
        // use the importer's last-usable-field and sentinel rules.
        const mount = xmlText(el, ':scope > MountSerialNo') ?? '';
        const ejection = xmlText(el, ':scope > EjectionDelay') ?? '';
        const delay = rktDelayValue(replayXml(el, ':scope > EjectionDelay', NaN, rktEjectionDelay));
        const ignition = xmlNum(el, 'IgnitionDelay', 0);
        return { ordinal, designation, manufacturer, mount, ejection, delay,
          config: number === undefined ? 'rocksim-design' : `rocksim-sim-${number}`,
          fingerprint: JSON.stringify([designation, manufacturer || 'unknown', mount, stage, ignition, delay]),
          excluded: eligible ? undefined : 'ineligible RockSim loadout wrapper' };
      })
        : kind === 'ork' ? [...doc.querySelectorAll('motormount > motor')].map((el, ordinal) => ({ ordinal, designation: text(el, 'designation'), manufacturer: text(el, 'manufacturer'), config: el.getAttribute('configid') }))
          : [...doc.querySelectorAll('SustainerEngine, Booster1Engine, Booster2Engine')].map((el, ordinal) => {
            const s = el.parentElement;
            const number = simNumbers.get(s);
            const name = el.textContent.trim();
            const engine = libraries.current.parseCdx1Engine(name);
            const enabled = matcherBoosterEnabled(el, s);
            return { ordinal, designation: engine?.designation, manufacturer: engine?.manufacturer, original: name,
              config: `rasaero-sim-${number ?? 0}`, slot: el.tagName,
              excluded: number === undefined ? 'ineligible RASAero simulation or engine wrapper'
                : !enabled ? 'disabled booster' : name.includes('NoThrust') || !name ? 'empty/NoThrust' : !engine ? 'unreadable engine string' : undefined };
          });
      const input = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
      const motorAssignments = new Map();
      const imported = kind === 'rkt' ? lib.importRkt(input, { motorAssignments })
        : kind === 'ork' ? side === 'current' ? await parseDesignFile(input, file.path, { presets: [] }) : lib.importOrk(input)
          : lib.importCdx1Flown ? await lib.importCdx1Flown(input) : lib.importCdx1(input);
      const refs = [];
      const results = new Map();
      const cachedMatch = async ref => {
        const key = JSON.stringify(ref);
        if (!results.has(key)) results.set(key, await lib.matchImportedMotor(ref));
        return results.get(key);
      };
      const resolved = await lib.resolveImportMotors(imported, cachedMatch);
      for (const [ci, cfg] of (imported.configs ?? []).entries()) {
        for (const [ri, [nodeId, ref]] of Object.entries(cfg.motors).entries()) {
          const owners = ref.digest && ref.exMotorId === undefined && lib.bundledDigestOwners
            ? await lib.bundledDigestOwners(ref.digest) : [];
          let how = lib.resolveDbRow ? lib.resolveDbRow(ref, {}, owners).how
            : lib.matchDbMotor(ref.designation, ref.diameter > 0 ? ref.diameter * 1000 : undefined,
              undefined, ref.manufacturer, ref.matchContext);
          const result = (cfg.id === imported.chosenConfigId ? resolved.working[nodeId] : resolved.configResults?.[cfg.id]?.[nodeId])
            ?? await cachedMatch(ref);
          if (how?.curveEquivalent && result.motor?.meta.motorId === how.curveEquivalent.motorId) {
            how = { motor: how.curveEquivalent, tier: how.tier, rivals: [], reason: G80_EQUIVALENT };
          }
          refs.push({ config: cfg.id, configOrdinal: ci, motorOrdinal: ri, mountId: ref.mountId, ref: { ...ref, mountId: undefined }, id: result.motor?.meta.motorId ?? how?.motor.motorId ?? null,
            designation: result.motor?.meta.exMotorId ? result.motor.spec.designation
              : lib.MOTOR_DB.find(m => m.motorId === result.motor?.meta.motorId)?.designation ?? how?.motor.designation,
            tier: how?.tier, rivals: how?.rivals.map(m => m.motorId), reason: how?.reason,
            loaded: !!result.motor, missing: result.missing, note: result.openNote ?? result.note });
        }
      }
      const referenceIndex = new Map(refs.map((ref, i) => [JSON.stringify([ref.config, ref.mountId]), i]));
      const frozenReference = kind === 'rkt' && side === 'baseline' && !motorAssignments.size
        ? frozenRockSimReferences(raw, refs) : undefined;
      const claimed = new Set();
      for (const r of raw) {
        if (r.excluded || !r.designation) { r.excluded ??= 'empty motor name'; r.resolved = []; continue; }
        let config = r.config;
        let index;
        if (frozenReference) {
          const assignment = frozenReference(r);
          ({ config, index } = assignment);
          if (assignment.unresolved) r.unresolved = assignment.unresolved;
        } else if (kind === 'rkt') {
          const assignment = motorAssignments.get(r.ordinal);
          config = assignment?.configId;
          if (assignment) index = referenceIndex.get(JSON.stringify([config, assignment.mountId]));
        } else {
          const parsed = kind === 'cdx1' && side === 'baseline' ? lib.parseCdx1Engine?.(r.original) : undefined;
          const original = kind === 'cdx1' && !lib.parseCdx1Engine ? matcherEngineName(r.original)?.[0] : undefined;
          const names = original ? [original, original.replace(/-([0-9]+|[pP])$/, '')] : [parsed?.designation ?? r.designation];
          const matches = refs.map((x, i) => ({ x, i })).filter(({ x }) => x.config === config
            && names.includes(x.ref.designation) && (!r.manufacturer || x.ref.manufacturer === r.manufacturer));
          index = matches.find(({ i }) => !claimed.has(i))?.i;
          if (index !== undefined) claimed.add(index);
        }
        r.resolved = index === undefined ? [] : [index];
        if (r.resolved.length) r.reconciliation = config === r.config ? 'direct' : 'folded duplicate simulation';
        else if (!r.unresolved) r.excluded = 'unattached or importer-discarded; review file notes';
      }
      const textUnits = { mass: kg => `${kg} kg`, length: m => `${m} m` };
      const plan = lib.planImport(imported, resolved, { launch: { ...lib.DEFAULT_CONDITIONS }, text: textUnits });
      const switches = plan.snapshot.savedConfigs.map(c => ({ config: c.id,
        note: lib.planConfigSwitch({ ...plan.snapshot, unmatchedRefs: plan.unmatchedRefs }, c, textUnits).note }));
      emit({ ...file, side, kind, raw, refs, notes: imported.notes, opened: plan.snapshot.activeConfigId, openNote: plan.note, switches, status: 'ok' });
    } catch (error) { emit({ ...file, side, status: 'error', error: String(error) }); }
    await win.happyDOM.close();
  }
}

if (isMain(import.meta.url)) {
  if (process.argv.length !== 2) {
    console.error('Usage: matcher-sweep.worker.mjs (invoked by matcher-sweep.mjs). No flags.');
    process.exit(4);
  }
  const root = process.cwd().replaceAll('\\', '/');
  const emit = row => appendFileSync(process.env.MATCHER_OUT, JSON.stringify(row) + '\n');
  writeFileSync(`${process.env.MATCHER_OUT}.pid`, String(process.pid));
  const revision = resolveMatcherCommit(process.env.MATCHER_BASELINE);
  const baselineHas = path => execFileSync('git', ['ls-tree', '--name-only', revision, path], { encoding: 'utf8' }).trim() !== '';
  const libraries = {};
  for (const side of ['baseline', 'current']) {
    const src = side === 'baseline' ? `${root}/.matcher-sweep/baseline/packages/app/src` : `${root}/packages/app/src`;
    const mod = file => import(pathToFileURL(`${src}/services/${file}.ts`).href);
    // DEFAULT_CONDITIONS, from the React-free services/launchConditions.ts. A baseline from before that module
    // (audit 2026-09-30, Step 8 item 22) has it only in components/LaunchPanel.tsx, which the loader compiles
    // from the frozen tree alone.
    const launch = side === 'current' || baselineHas('packages/app/src/services/launchConditions.ts')
      ? `${src}/services/launchConditions.ts` : `${src}/components/LaunchPanel.tsx`;
    libraries[side] = { ...await mod('orkFile'), ...await mod('rocksimFile'), ...await mod('rasaeroFile'), ...await mod('motorDb'), ...await mod('motorMatch'), ...await mod('thrustcurve'), ...await mod('zipMember'), ...await mod('xmlUtil'), ...await mod('importApply'),
      ...await import(pathToFileURL(launch).href) };
  }
  const files = JSON.parse(readFileSync(process.env.MATCHER_LIST, 'utf8'));
  for (const file of files) await runMatcherInput(file, libraries, emit);
}
