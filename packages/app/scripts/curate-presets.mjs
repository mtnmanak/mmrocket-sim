/**
 * Per-row curations of the preset database: rows to DROP, part numbers and descriptions to FIX.
 *
 * WHY THIS EXISTS. `presets.json` is regenerated wholesale by
 * fetch-component-presets.mjs, so a hand edit is silently wiped on the next
 * run. `apply-preset-corrections.mjs` is the sanctioned post-regeneration patch
 * step, but it can only change FIELDS on a UNIQUELY keyed row — it exits with
 * AMBIGUOUS KEY the moment two rows share a key, which is precisely the
 * situation every curation below is about. So the curations needed a home that
 * can address one row *inside* a duplicate group, and this is it.
 *
 * It is the LAST step of the regeneration, after every merge and after
 * apply-preset-corrections.mjs; the whole order is CLAUDE.md's "REGENERATION
 * ORDER", the one copy of it.
 *
 *   node packages/app/scripts/curate-presets.mjs          # report only
 *   node packages/app/scripts/curate-presets.mjs --write  # apply
 *
 * ADDRESSING. `key` selects the kind|manufacturer|partNo group through the
 * shared presetKey, so it is the NORMALISED part number — lowercased,
 * punctuation stripped, `+` kept. `CR-7-18` is addressed as `cr718`. Getting
 * that wrong is caught rather than ignored: the first draft of this table used
 * the raw part numbers and every one of those nine entries failed loudly.
 * `match` narrows
 * within that group by exact field equality, and `descIncludes` by a substring
 * of the description. Together they must select EXACTLY ONE row: zero or two is
 * a hard error, never a silent skip, because "the data moved under us" is the
 * failure this file has to catch rather than paper over. A rename's target
 * number must also be FREE under its kind and manufacturer — landing on an
 * occupied one files two parts under one key, and is the same hard error.
 *
 * IDEMPOTENT. A drop whose row is already gone, and a rename whose target name
 * is already in place, both count as done. Running twice changes nothing and
 * says so.
 *
 * PROVENANCE. Every entry carries `why` with the measurement behind it. These
 * were ruled by the owner on 2026-09-01 from
 * docs/testing/preset-duplicate-decisions-2026-09-01.md ("change all as
 * recommended"). Groups the sheet said to LEAVE ALONE are deliberately absent —
 * notably the four SEMROC [R] transitions, where the recommendation was to
 * change no data and raise an upstream issue instead, because a rename-and-drop
 * there would trade a catalogue mass for a computed one.
 */
import { isMain } from '../../../scripts/is-main.mjs';
import { atomicWriteFileSync } from './atomic-write.mjs';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { presetKey, presetOrder } from './manufacturers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const DB_PATH = join(here, '../src/data/presets.json');

export const CURATIONS = [
  {
    action: 'describe', key: 'NoseCone|madcow|20148',
    match: { source: 'rocksim', filled: true, mass: 0.2981 },
    descriptionFrom: 'PNC-4.00" (98mm) x 9.5', descriptionTo: 'PNC-4.00" (98mm) x 16.5',
    why: 'The solid 20148 catalogue row is 16.5 inches long; its description copied 20147\'s 9.5-inch length.',
  },
  // J8-D: keep the desktop catalogue rows; these RockSim listings add no part.
  ...['PNC25', 'PNC35'].map(description => ({
    action: 'drop', dropsGroup: true, key: 'NoseCone|quest|quest',
    match: { source: 'rocksim', description },
    why: `${description} is already in the desktop catalogue; "Quest" is a misplaced manufacturer, not a part number.`,
  })),
  ...[
    ['estes', 'reliantvikingbt20', 'PNC-20 re-listed with its Reliant/Viking description in the part-number column.'],
    ['estes', 'solarracer', 'PNC-20 re-listed with its Solar racer description in the part-number column.'],
    ['balsamachining', '20140', 'PNC300K re-listed with only a conflicting wall thickness; keep the desktop row.'],
    ['publicmissiles', 'fnc114hrpn', 'FNC-11.4-HAR re-listed with only a conflicting wall thickness; keep the desktop row.'],
  ].map(([maker, part, why]) => ({
    action: 'drop', dropsGroup: true, key: `NoseCone|${maker}|${part}`,
    match: { source: 'rocksim' }, why,
  })),
  ...['20147', '20148'].map(part => ({
    action: 'drop', key: `NoseCone|madcow|${part}`,
    match: { source: 'rocksim', filled: undefined, mass: undefined },
    why: 'The hollow massless duplicate loses to the solid row with catalogue mass, ruled 2026-11-26; keep its existing part number.',
  })),
  // ---- the same part filed twice: a row goes -----------------------------
  {
    action: 'drop', key: 'BodyTube|balsamachining|t5plus34',
    match: { outsideDiameter: 0.0138176 },
    why: 'Two T5Plus-34 rows. The 0.544 in one is byte-identical to the plain BMS T5-34 '
      + 'row in every field but the part number, so it carries no distinct information; the '
      + '0.585 in one has the bore that clears T5-34 (a BMS "Plus" tube slips OVER its plain '
      + 'tube, the same relationship T4Plus has to T4) and matches SEMROC BT-5+ exactly.',
  },
  {
    action: 'drop', key: 'BulkHead|rocketarium|1638mmbulkplate',
    match: { outsideDiameter: 0.0290576 },
    why: 'Two rows for the 38 mm bulkplate; the dropped one is 29.06 mm across, which is '
      + 'EXACTLY the OD of the 1.1 in (29 mm) plate on the row above it — a copied value. '
      + 'The survivor at 38.0 mm sits just under the matching Rocketarium tube bore, which '
      + 'is how every other plate in that family is dimensioned.',
  },
  ...['tb5', 'tb7', 'tr7'].map((pn) => ({
    action: 'drop', key: `EngineBlock|semroc|${pn}`,
    match: { source: 'rocksim' },
    why: 'Same part from two sources, identical geometry, differing only in material: '
      + 'desktop-24.12 says Fiber (656.76 kg/m³), RockSim says "Paper (office)" (820) — a '
      + '25 % density difference. SEMROC thrust blocks are vulcanised-fibre stock and '
      + '"Paper (office)" is RockSim\'s generic mapping; 27 fibre rows against 3 in the same '
      + 'kind across the SEMROC catalogue.',
  })),
  {
    action: 'drop', key: 'EngineBlock|semroc|ts9',
    match: { source: 'rocksim' },
    why: 'The clearest of the four: the RockSim row carries NO material at all. presetPatch '
      + 'only writes a material when one is present, so applying it left the component on '
      + 'whatever material it already had — silently.',
  },
  {
    action: 'drop', key: 'NoseCone|semroc|bnc80hacs',
    descIncludes: 'BNC-80HACS, 10.6', // the survivor's description says BTH-80
    why: 'Two identical BNC-80HACS rows. The survivor is the only nose cone in the whole '
      + '4,723-row file whose description contains "BTH-80"; drop that one instead and a '
      + 'search for BTH-80 returns no balsa cone at all.',
  },
  ...['pn18', 'pn24'].map((pn) => ({
    action: 'drop', key: `Parachute|semroc|${pn}`,
    match: { source: 'rocksim' },
    why: 'Same chute from two sources with identical canopy geometry. The desktop row keeps '
      + 'the more specific line density; the RockSim row rounds it off. On PN-24 the two '
      + 'genuinely disagree on shroud-line length (24.0 in vs 26.0 in) and the desktop 24.0 '
      + 'is kept — flagged in the response doc rather than settled silently.',
  })),

  // ---- different parts sharing a part number: the NAME is the fix --------
  {
    action: 'rename', key: 'NoseCone|semroc|bnc50sf1', match: { mass: 0.00368543800625 },
    to: 'BNC-50SF2',
    why: 'Two different BNC-50SF1 cones — a plain conical and a cylinder-conical combo. '
      + 'SF2 is the only gap in an otherwise contiguous SF1–SF5 run and 0 rows use it. '
      + 'Direction is domain reasoning, not measurement: the set runs monotonically blunter '
      + 'as the number rises, which puts the plain cone at SF1.',
  },
  {
    action: 'rename', key: 'BodyTube|quest|t303000q9523', match: { length: 0.127 },
    to: 'Q11421',
    why: 'A 30 in and a 5 in tube share one part number. The 5 in row\'s OWN description '
      + 'already reads "PN Q11421", and it is the only 5 in 30 mm Quest tube in the file.',
  },
  {
    action: 'rename', key: 'BodyTube|semroc|t2034', match: { outsideDiameter: 0.051816 },
    to: 'ST-20-34',
    why: 'A BT-20 (0.736 in) and an ST-20 (2.040 in) both filed as T-20-34 — a factor of '
      + '2.77 apart. The file itself sets the convention: ST-7-34, ST-8-34 and ST-10-34 are '
      + 'all present at 34 inches, so no catalogue is needed to name this one.',
  },
  {
    action: 'rename', key: 'CenteringRing|semroc|cr718', descIncludes: 'engine hook slot',
    to: 'CR-7-18EH',
    why: 'A plain ring and a hook-slotted ring, identical in geometry because a slot does '
      + 'not change the blank. The file already carries 8 SEMROC "EH" rings.',
  },
  {
    action: 'rename', key: 'CenteringRing|semroc|cr9175p', descIncludes: '4 fin locks',
    to: 'CR-9-175-4F',
    why: 'A plain ring and one slotted for through-the-wall fin tabs. The exact analogue is '
      + 'already filed that way: five fin-lock rows (CR-115-175-4F, CR-9-225-4F and friends) '
      + 'all drop the trailing P though all five are plywood.',
  },
  {
    action: 'rename', key: 'NoseCone|madcow|fwnc60mc', match: { shape: 'HAACK' },
    to: 'FWNC60M-VK',
    why: 'A 5:1 conical and a 5.5:1 von Karman under one number. No FWNC60M-VK exists in '
      + 'the file, and its 33.0 in length sits exactly where the -VK family expects.',
  },
  {
    action: 'rename', key: 'NoseCone|semroc|bc926', match: { shape: 'OGIVE' },
    to: 'BC-928',
    why: 'A 2.6 in rounded ogive and a 2.8 in ogive share BC-926 — the number encodes the '
      + 'length, so the 2.8 in one is BC-928. 0 rows use it here or in desktop 24.12\'s '
      + 'semroc-legacy.orc.',
  },
  {
    action: 'rename', key: 'NoseCone|semroc|bnc55x', match: { shape: 'OGIVE' },
    to: 'BNC-55Y',
    why: 'The row\'s OWN description reads "BNC-55Y, 5.9\\", ogive, BNC-50Y upscale". '
      + '0 rows use BNC-55Y, and it already sorts between BNC-55X and BNC-55Z.',
  },
  {
    action: 'rename', key: 'NoseCone|semroc|bnc58g4', match: { length: 0.21336 },
    to: 'BNC-58G5',
    why: 'The row\'s OWN description reads "PN BNC-58G5, 5:1 ogive". 0 rows use it.',
  },
  {
    action: 'rename', key: 'Transition|semroc|br5t20r', match: { length: 0.0254 },
    to: 'BR-5-T20A [R]',
    why: 'Two reversed transitions at 0.750 and 1.000 in. The 1.000 in one is the exact '
      + 'reverse of BR-5-T20A (same diameters, same shoulders) with its "A" lost. Nothing '
      + 'exists at the target name and no mass is at stake.',
  },

  // ---- the manufacturer pasted into the part number ----------------------
  // AUDIT THE CLASS: a sweep for partNo === manufacturer finds exactly four
  // rows, and all four are fixed here rather than only the pair that happened
  // to collide. presetPatch builds a component's name as manufacturer + partNo,
  // so these were applying as "AeroTech Aerotech".
  {
    action: 'rename', key: 'TubeCoupler|aerotech|aerotech', descIncludes: 'CP-1.9',
    to: 'CP-1.9',
    why: 'partNo was the manufacturer name; the description already carries the real one.',
  },
  {
    action: 'rename', key: 'TubeCoupler|aerotech|aerotech', descIncludes: 'CP-2.6',
    to: 'CP-2.6',
    why: 'partNo was the manufacturer name; the description already carries the real one.',
  },
  {
    action: 'rename', key: 'BodyTube|estes|estes', descIncludes: 'BT-3',
    to: 'BT-3',
    why: 'Same class as the AeroTech couplers, found by sweeping for partNo === manufacturer.',
  },
  // --- Fruity Chutes: the ten RockSim duplicates go.
  //
  // OWNER RULING, 2026-09-03: "drop the ten RockSim rows and size-prefix the
  // OpenRocket descriptions — yes", and the standing rule that supersedes the
  // v0.096 patches these entries used to carry: "For Fruity Chutes, the standing
  // rule should be to take the information they have on their website as
  // canonical and it should supercede anything from other sources."
  //
  // WHY DROP RATHER THAN PATCH. Each of the ten is a mass-exact duplicate of an
  // OpenRocket row (matched to the gram: 29184's 539 g is IFC-84-N's 538.6 g,
  // NOT IFC-84-S's 380 g — the "maps to two rows" worry resolves 1:1), and the
  // RockSim set carries strictly less: no spill hole, no packed dimensions, no
  // gore count, a line count of 18 on every row against the real 6-18, a canopy
  // density of 0.067 kg/m2 (1.9 oz fabric) where Fruity Chutes state 1.1 oz, and
  // a generic "braided nylon" line where the real one is Spectra or Paraline.
  //
  // WHAT REPLACES THE FRIENDLY NAMES they were picked for: merge-fruity-chutes
  // rewrites every surviving row size-first — `84" Iris Ultra Compact — Cd 2.2,
  // 12 oz, 12 gores` — so "84 inch" still finds it.
  //
  // The v0.096 `set` actions that patched Cd onto these ten are GONE, superseded:
  // the Cd now comes from the manufacturer's own published data, with the spill
  // hole it is referenced to, in merge-fruity-chutes.mjs.
  ...[
    ['29161', '15" Drogue Chute', 'CFC-15 (the page states 1.5 oz / 43 g — our row is 43 g exact)'],
    ['29162', '18" Drogue Chute', 'CFC-18 (our 60 g is the product page\'s own erroneous figure; oz, API and store all say 48-49 g)'],
    ['29163', '24" Nylon Elliptical', 'CFC-24'],
    ['29165', '36" Nylon Elliptical', 'CFC-36'],
    ['29167', '48" Nylon Elliptical', 'CFC-48'],
    ['29181', '48" Nylon Toroidal', 'IFC-48'],
    ['29182', '60" Nylon Toroidal', 'IFC-60'],
    ['29183', '72" Nylon Toroidal', 'IFC-72'],
    ['29184', '84" Nylon Toroidal', 'IFC-84 (539 g = IFC-84-N 538.6 g, not the -S at 380 g)'],
    ['29185', '96" Nylon Toroidal', 'IFC-96'],
  ].map(([pn, name, dup]) => ({
    // Each of these is the ONLY row under its key, so the drop empties the
    // group — see `dropsGroup` in planCurations.
    action: 'drop', dropsGroup: true, key: `Parachute|fruitychutes|${pn}`,
    why: `RockSim's "${name}" is a mass-exact duplicate of ${dup}, which carries the `
      + 'manufacturer\'s own Cd, spill hole, gore count and fabric. Ruled 2026-09-03.',
  })),
  // --- Quest PNC35N: the RockSim row goes, the desktop row stays.
  //
  // This USED to be a rename ('Quest' → PNC35N, same class as the AeroTech
  // couplers), and the rename landed on a number that was already taken: the
  // desktop-24.12 PNC35N, 8.0 in and 25.5 g. The file then held two "Quest
  // PNC35N" nose cones, and the RockSim one's 13.3 g became the overrideMass of
  // any nose it was applied to — against 23.5–25.5 g from two independent
  // sources (audit 2026-09-22). Settled by the owner's standing "keep desktop,
  // drop RockSim" rule (open-items.md, 2026-09-03b: "no decision needed").
  // planCurations now refuses any rename onto an occupied key.
  //
  // Two entries for one row, because it can arrive in two shapes: a fresh
  // regeneration still files it as partNo "Quest" (the first entry, which
  // empties its group — hence `dropsGroup`), and a presets.json curated before
  // this fix already carries the collided "PNC35N" (the second). Each reads as
  // `already` in the other's shape. Typo protection for the `dropsGroup` entry
  // is manufacturers.test.mjs, which asserts exactly one Quest PNC35N remains
  // and that it is the desktop row.
  {
    action: 'drop', dropsGroup: true, key: 'NoseCone|quest|quest', descIncludes: 'PNC35N',
    why: 'RockSim\'s PNC35N (8.31 in, 13.3 g) against desktop 24.12\'s (8.0 in, 25.5 g) and a '
      + 'third catalogue\'s Q20201 (8.0 in, 23.5 g). Two sources agree and it is the outlier; '
      + '"keep desktop, drop RockSim".',
  },
  {
    action: 'drop', key: 'NoseCone|quest|pnc35n', match: { source: 'rocksim' },
    why: 'The same RockSim row, in the shape the old collided rename left it: filed on top of '
      + 'the desktop PNC35N.',
  },
];

const matches = (p, c) => {
  if (c.descIncludes && !String(p.description ?? '').includes(c.descIncludes)) return false;
  for (const [k, v] of Object.entries(c.match ?? {})) {
    if (JSON.stringify(p[k]) !== JSON.stringify(v)) return false;
  }
  return true;
};

function holdsKey(row, key) {
  return presetKey(row) === key || row.altPartNos?.some(partNo => presetKey({ ...row, partNo }) === key);
}

/**
 * The plan for `curations` (the table above unless a test passes its own)
 * against `rows`: each entry `todo` with the row's index, `already`, or
 * `error` with a detail.
 */
export function planCurations(rows, curations = CURATIONS) {
  const plan = [];
  // Read backwards so a superseded rename can recognize the later rule's
  // already-applied row. Restore rule order before checking or applying edits.
  const appliedRenames = new Map();
  for (const c of curations.toReversed()) {
    // Numerical corrections stay in apply-preset-corrections. `describe`
    // addresses a label inside a duplicate group without touching its numbers.
    if (!['drop', 'rename', 'describe'].includes(c.action)) {
      plan.push({ c, status: 'error', detail: `unknown action "${c.action}" (drop, rename or describe)` });
      continue;
    }
    const group = rows
      .map((p, i) => ({ i, p }))
      .filter(({ p }) => presetKey(p) === c.key);
    const hits = group.filter(({ p }) => matches(p, c));

    if (c.action === 'rename') {
      // Already applied? The target name is present and the source group no
      // longer holds a matching row under the old key.
      const done = rows.find((p) => String(p.partNo) === c.to
        && presetKey({ ...p, partNo: c.key.split('|')[2] }) === c.key && matches(p, c));
      if (done && hits.length === 0) {
        // Done only if the renamed row is ALONE on its number: a rename that
        // already landed on an occupied one (Quest PNC35N, until 2026-09-22) is
        // a collision sitting in the data, not a finished curation.
        const shared = rows.find((p) => p !== done && holdsKey(p, presetKey(done)));
        if (shared) {
          plan.push({
            c, status: 'error',
            detail: `${c.to} is already taken by "${shared.description}" (${shared.source ?? 'no source'}) `
              + 'as well as the renamed row — drop one of the two',
          });
          continue;
        }
        if (!appliedRenames.has(c.key)) appliedRenames.set(c.key, new Set());
        appliedRenames.get(c.key).add(done);
        plan.push({ c, status: 'already' });
        continue;
      }
      const laterRows = [...appliedRenames.get(c.key) ?? []].filter((p) => matches(p, c));
      if (hits.length === 0 && laterRows.length === 1) {
        plan.push({ c, status: 'already' });
        continue;
      }
    } else if (c.action === 'drop' && hits.length === 0 && group.length > 0) {
      plan.push({ c, status: 'already' });
      continue;
    } else if (c.action === 'drop' && hits.length === 0 && group.length === 0 && c.dropsGroup) {
      // A drop that removes the LAST row under its key leaves no group behind,
      // so the rule above cannot see that it already ran. Only entries that say
      // `dropsGroup` get this reading: everywhere else an empty group still
      // means a mistyped key, which is the failure this file exists to catch
      // loudly (the first draft of the table mistyped nine of them).
      //
      // The typo protection those entries lose is bought back by tests:
      // `parachute-cd.test.mjs` asserts BOTH that the ten Fruity Chutes part
      // numbers are absent AND that all 68 published Fruity Chutes models are
      // present, and `manufacturers.test.mjs` that exactly one Quest PNC35N —
      // the desktop row — remains, so a key typed wrong here fails there
      // instead of passing silently.
      plan.push({ c, status: 'already' });
      continue;
    }

    if (hits.length !== 1) {
      plan.push({ c, status: 'error', detail: `${hits.length} rows matched (expected 1)` });
      continue;
    }
    if (c.action === 'describe') {
      const description = hits[0].p.description;
      if (description === c.descriptionTo) {
        plan.push({ c, status: 'already' });
        continue;
      }
      if (description !== c.descriptionFrom) {
        plan.push({ c, status: 'error', detail: `unexpected description ${JSON.stringify(description)}` });
        continue;
      }
    }
    plan.push({ c, status: 'todo', index: hits[0].i });
  }
  plan.reverse();

  // Apply uses the last rename for each surviving row, so only that target
  // can collide. Check it against the existing rows and other final targets.
  const finalRenames = new Map();
  const drops = new Set();
  for (const entry of plan) {
    if (entry.status !== 'todo') continue;
    if (entry.c.action === 'rename') finalRenames.set(entry.index, entry);
    if (entry.c.action === 'drop') drops.add(entry.index);
  }
  const reserved = new Map();
  for (const entry of plan) {
    const { c, index } = entry;
    if (finalRenames.get(index) !== entry || drops.has(index)) continue;
    const row = rows[index];
    const target = presetKey({ ...row, partNo: c.to });
    const taken = rows.find((p, i) => i !== index && holdsKey(p, target)) ?? reserved.get(target);
    if (taken) {
      entry.status = 'error';
      entry.detail = `the target ${c.to} is already taken by "${taken.description}" `
        + `(${taken.source ?? 'no source'}) — drop one of the two instead of renaming`;
    } else {
      reserved.set(target, row);
    }
  }
  return plan;
}

export function applyCurationPlan(rows, plan) {
  if (plan.some(p => p.status === 'error')) throw new Error('Cannot apply a curation plan with errors.');
  const edits = new Map();
  for (const p of plan.filter(p => p.status === 'todo')) {
    if (!edits.has(p.index)) edits.set(p.index, []);
    edits.get(p.index).push(p.c);
  }
  return rows.flatMap((row, i) => {
    const changes = edits.get(i);
    if (!changes) return [row];
    if (changes.some(c => c.action === 'drop')) return [];
    const updated = { ...row };
    for (const c of changes) {
      if (c.action === 'rename') updated.partNo = c.to;
      else updated.description = c.descriptionTo;
    }
    return [updated];
  });
}

function main() {
  let write;
  try {
    ({ values: { write } } = parseArgs({ options: { write: { type: 'boolean' } } }));
  } catch (error) {
    console.error(`${error.message}\nOptions: --write`);
    return 4;
  }
  const raw = readFileSync(DB_PATH, 'utf8');
  const db = JSON.parse(raw);
  if (JSON.stringify(JSON.parse(raw), null, 1) + '\n' !== raw) {
    console.error('presets.json no longer round-trips at indent 1 — fix the serializer guard first.');
    process.exit(1);
  }

  const plan = planCurations(db.presets);
  const errors = plan.filter((x) => x.status === 'error');
  for (const e of errors) {
    console.error(`CANNOT ADDRESS "${e.c.key}"${e.c.to ? ` -> ${e.c.to}` : ''}: ${e.detail}`);
  }
  if (errors.length) {
    console.error('\nThe data moved under a curation. Re-check before shipping — do NOT delete '
      + 'the entry to make this pass.');
    process.exit(1);
  }

  const todo = plan.filter((x) => x.status === 'todo');
  for (const t of todo) {
    if (t.c.action === 'drop') console.log(`  drop    ${t.c.key}`);
    else if (t.c.action === 'rename') console.log(`  rename  ${t.c.key} -> ${t.c.to}`);
    else console.log(`  describe ${t.c.key} -> ${t.c.descriptionTo}`);
  }
  console.log(`\n${todo.filter((t) => t.c.action === 'drop').length} drop(s), `
    + `${todo.filter((t) => t.c.action === 'rename').length} rename(s); `
    + `${todo.filter((t) => t.c.action === 'describe').length} description(s); `
    + `${plan.length - todo.length} already in place.`);

  if (!write) { console.log('\n(report only — pass --write to apply)'); return; }
  if (!todo.length) { console.log('\ndatabase unchanged.'); return; }

  db.presets = applyCurationPlan(db.presets, plan);
  db.presets.sort(presetOrder);
  db.count = db.presets.length;
  atomicWriteFileSync(DB_PATH, JSON.stringify(db, null, 1) + '\n');
  console.log(`\ndatabase updated — ${db.presets.length} rows remain.`);
}

if (isMain(import.meta.url)) process.exitCode = main();
