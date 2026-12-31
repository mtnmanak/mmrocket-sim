/**
 * Post-merge corrections to the bundled component-preset database.
 *
 * PIPELINE ORDER: CLAUDE.md, "REGENERATION ORDER" — the ONE copy, and every
 * step in it must run or its data is lost, because the first step overwrites
 * presets.json wholesale. This header used to restate the order and had
 * drifted (it had no Fruity Chutes merge), and a restated order is how an
 * order drifts — so it points instead. This script
 * PATCHES the rows its table names, after every merge and before the curations.
 *
 * Why this exists (2026-08-29, owner ruling "fix it"): four centering-ring
 * rows ship an outer diameter that cannot centre the tube their own part
 * number names, because the upstream openrocket-database .orc files carry
 * the errors LIVE on master (checked 2026-08-29) — so a regeneration
 * re-imports them, and the pipeline's documented merge policy ("github
 * wins") discarded the CORRECT figures it saw twice, in desktop 24.12's
 * bms-legacy.orc and in RockSim CRDATA.CSV rows 147/151. Each correction
 * below cites all agreeing references. None of these rows carries a `mass`
 * field, so mass follows geometry (presets.ts writes overrideMass only when
 * a row has `mass`) — fixing the dimensions fixes the mass.
 *
 * CONTRACT: idempotent, and LOUD on surprise. For every keyed field the
 * current value must be either the known-bad value (correction applied) or
 * the corrected value (already applied); anything else exits non-zero so a
 * future regeneration cannot silently strand or double-apply a correction.
 */

import { isMain } from '../../../scripts/is-main.mjs';
import { atomicWriteFileSync } from './atomic-write.mjs';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { presetKey } from './manufacturers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const DB_PATH = join(here, '..', 'src', 'data', 'presets.json');
const RETIRED_MASSES_PATH = join(here, '..', 'src', 'data', 'retiredPresetMasses.json');

// The key is the shared `presetKey` (scripts/manufacturers.mjs). This file used
// to carry its own copy under a comment reading "keep in lockstep with
// fetch-component-presets"; they did stay in lockstep, and the THIRD copy in
// merge-rocksim-parts.mjs did not, which is the whole defect.


/**
 * Canopies whose stated Cd does not belong to the circle of their stated size (28 December 2026, owner ruling "go").
 * The app flies Cd times that circle. SkyAngle rates its Cd on "the circular cap only", Rocketman measures a parabolic
 * canopy over the top and a hexagon from flat to flat. The size stays what the maker prints; the Cd becomes the one that
 * gives the maker's own loads at the maker's own speeds. Sources and sums: docs/research/catalogue-canopies-2026-12-28.
 * [part numbers, Cd in the source, Cd on the circle of the size]
 */
const B2 = 'https://www.b2rocketry.com/Classic.htm and Cert-3.htm: loads for 17 to 25 ft/s at sea level; "Cd calculation is based on reference surface area of the circular cap only".';
const RATED_ON_ANOTHER_AREA = [
  ['b2rocketrycompany', 0.8, 0.94, ['CL-20', 'CL2-20'], B2],
  ['b2rocketrycompany', 1.16, 0.94, ['CL-24-N', 'CRT-024-D'], B2],
  ['b2rocketrycompany', 0.93, 1, ['CL-28', 'CL2-28'], B2],
  ['b2rocketrycompany', 1.14, 1.07, ['CL-32-N', 'CL2-32-N'], B2],
  ['b2rocketrycompany', 1.34, 1.1, ['CL-36', 'CL2-36'], B2],
  ['b2rocketrycompany', 1.87, 1.21, ['CL-44', 'CL2-44'], B2],
  ['b2rocketrycompany', 1.46, 1.35, ['CL-52', 'CL2-52'], B2],
  ['b2rocketrycompany', 1.89, 1.52, ['CL-60', 'CL2-60'], B2],
  ['b2rocketrycompany', 1.26, 1.35, ['CRT-080 L'], B2],
  ['b2rocketrycompany', 2.59, 1.74, ['CRT-100-XL'], B2],
  ['b2rocketrycompany', 2.92, 2.22, ['CRT-120-XXL'], B2],
  ['rocketman', 0.97, 0.83, [...[1, 2, 3, 4, 5, 6, 7, 12].map(n => `BA-${two(n)}`), ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14].map(n => `PX-${two(n)}`),
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 18, 19, 20].map(n => `LS-${two(n)}`)],
  'the-rocketman.com: "Sizes are measured over the top: from the line, to top loop, back down to the line." Its load tables give a median of 0.86 to 0.81 at 15 to 25 ft/s on the circle of the size, from 24 in. up.'],
  ['rocketman', 1.6, 1.35, [24, 36, 48, 60, 72, 84, 96, 120].map(n => `EL-0${n}`.replace('EL-0120', 'EL-120')),
    'the-rocketman.com: the loads give 1.26 to 1.44 on the circle of the size from 36 in. up (EL-024: 1.00 on the shop page, 1.47 on an older one); the stated projected area is 0.96 of it, less a spill hole.'],
  ['rocketman', 0.85, 0.99, [3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16].map(n => `LA-${two(n)}`),
    'the-rocketman.com: the loads give 0.99 to 1.02 on the circle of the size in all eleven sizes. The vent is inside that figure: add no spill hole.'],
  ['rocketman', 0.75, 0.83, [9, 12, 15, 18, 24, 30, 36, 42, 48, 60, 72, 84, 96, 120].map(n => `HX-${String(n).padStart(3, '0')}`),
    'the-rocketman.com: the stated areas are 0.866 x D2, a hexagon measured flat to flat, 1.103 times the circle.'],
];
function two(n) { return String(n).padStart(2, '0'); }
const LOCAL_ORC = 'value comes from a desktop 24.12 internal .orc, a released artifact that will not change';

/**
 * Reference values agreed by three independent sources: desktop 24.12
 * datafiles/components/internal/bms-legacy.orc, RockSim CRDATA.CSV rows
 * 147/151 (docs/materials, local-only), and the same manufacturers' FIBER
 * siblings already shipped correct. 1.593 in = 0.0404622 m (centres BT-60),
 * 2.556 in = 0.0649224 m (centres BT-80), 0.978 in = 0.0248412 m (rides a
 * BT-50 motor tube), 0.125 in = 0.003175 m lite-ply thickness.
 *
 * EXPORTED, and each entry carries an `upstream` descriptor naming the file,
 * the part number and the raw inch strings the upstream .orc is expected to
 * hold. `scripts/check-upstream.mjs` reads exactly this table over the network,
 * so the corrections and the vigilance check cannot drift apart — there is one
 * list, not two. Eric, 2026-08-31: *"i have no way of knowing whether they will
 * fix the issue on their end, so maintain vigilance on anything we rely on from
 * third party sources."*
 */
export const CORRECTIONS = [
  ...RATED_ON_ANOTHER_AREA.flatMap(([maker, bad, good, partNos, why]) => partNos.map(partNo => ({
    key: `Parachute|${maker}|${partNo.toLowerCase().replace(/[^a-z0-9+]/g, '')}`, why,
    fields: { dragCoefficient: { bad, good } }, statedCd: [bad, good], unwatched: LOCAL_ORC,
  }))),
  {
    key: 'Parachute|frontrangerocketrecovery|fr31260',
    why: 'Front_Range_Rocket_Recovery.orc repeats the 48 in. of FR3-12-48. Its own descent table (6300 g at 20 ft/s with Cd 1.5), the 90 in. lines (1.5 times the size, as in every row) and the part number say 60 in.',
    fields: { diameter: { bad: 1.2192, good: 1.524 } }, unwatched: LOCAL_ORC,
  },
  ...['lp14', 'lp142022'].map(partNo => ({
    key: `Parachute|locprecision|${partNo}`,
    why: 'locprecision.com sells it as 14 in. and says that the canopy is really 15 in. in diameter.',
    fields: { diameter: { bad: 0.3556, good: 0.381 } },
    unwatched: 'upstream has the trade size 14 in. in the field its drag is worked out from; reported through @thzero on 31 December 2026',
  })),
  {
    key: 'Parachute|rocketman|tc24',
    why: 'Rocketman.orc repeats the 15 g of TC-18; the-rocketman.com states 23 g for the 24 in. canopy.',
    fields: { mass: { bad: 0.015, good: 0.023 },
      description: { bad: 'TARC Parachute [Cd 1.5 (15.0 g) 2.62 in^3]', good: 'TARC Parachute [Cd 1.5, may be too high (23.0 g) 2.62 in^3]' } }, unwatched: LOCAL_ORC,
  },
  // The maker's loads give 0.5 to 1.2 on the circle, but grow with the speed instead of its square: no figure to put in.
  ...[['tc12', '9.0 g', '1.77'], ['tc15', '10.0 g', '1.84'], ['tc18', '15.0 g', '2.62'], ['tc30', '34.0 g', '5.69']].map(([partNo, grams, packed]) => ({
    key: `Parachute|rocketman|${partNo}`,
    why: 'the-rocketman.com: the load table does not fit Cd 1.5 on the circle of the size and contradicts itself. The value stays, the name warns.',
    fields: { description: { bad: `TARC Parachute [Cd 1.5 (${grams}) ${packed} in^3]`, good: `TARC Parachute [Cd 1.5, may be too high (${grams}) ${packed} in^3]` } }, unwatched: LOCAL_ORC,
  })),
  // BMS CONES1.asp (19 November 2026), nose-block OD in inches.
  // bms-legacy.orc has no NB rows; its BHT80 siblings confirm 2.558 in.
  ...[
    ['NB20-2', 0.000422, '0.422', '0.710', 0.018034],
    ['NB50-2', 0.00095, '0.950', '0.950', 0.02413],
    ['NB55-2', 0.001283, '1.283', '1.283', 0.0325882],
    ['NB55-3', 0.001283, '1.283', '1.283', 0.0325882],
    ['NB60-4', 0.001595, '1.595', '1.595', 0.040513],
    ['NB70-4', 0.00218, '2.180', '2.180', 0.055372],
    ['NB80-4', 0.002558, '2.558', '2.558', 0.0649732],
  ].map(([partNo, bad, rawBad, inches, good]) => ({
    key: `BulkHead|balsamachining|${partNo.toLowerCase().replaceAll('-', '')}`,
    why: `https://www.balsamachining.com/CONES1.asp lists ${partNo} at ${inches} inches OD. BMS.ORC labels inch figures as mm; NB20-2 also copies NB10's 0.422. Lengths are already correct. Desktop 24.12 bms-legacy.orc contains no NB rows; BHT80-F/W agree on 2.558 inches for BT80.`,
    fields: { outsideDiameter: { bad, good } },
    upstream: { file: 'BMS.ORC', element: 'BulkHead', partNo,
      fields: { OutsideDiameter: { bad: rawBad, good: String(Number((good * 1000).toFixed(7))) } } },
  })),
  // Tier 0 row 148, owner ruling 2026-11-18: use computed tube masses.
  {
    key: 'BodyTube|apogee|10064',
    why: 'RockSim Body_tubeDATA.CSV:11,191 repeats the adjacent 10086 row (:12) mass of 8.1 g on a 2.75 in tube instead of the 18 in tube. Same wall and paper density compute about 1.26 g; clear the copied mass, not a measured replacement.',
    fields: { mass: { bad: 0.0081, good: undefined } },
    unwatched: 'value comes from local RockSim Body_tubeDATA.CSV, not a watched github .orc',
  },
  {
    key: 'TubeCoupler|quest|10100',
    why: 'desktop 24.12 Quest-legacy.orc:813-822 gives this paper coupler exactly one ounce (0.0283495231 kg), as it does 10104 at :823-832. Github-sourced Q10100/Q10104 carry no mass. Clear the placeholder so the stated geometry and Kraft Phenolic density compute its mass (about 2.92 g).',
    fields: { mass: { bad: 0.0283495231, good: undefined } },
    unwatched: 'value comes from desktop 24.12 internal Quest-legacy.orc, a released artifact that will not change',
  },
  {
    key: 'TubeCoupler|quest|10104',
    why: 'desktop 24.12 Quest-legacy.orc:823-832 repeats the 10100 one-ounce placeholder (0.0283495231 kg). Github-sourced Q10100/Q10104 carry no mass. Clear the placeholder so the stated geometry and Kraft Phenolic density compute its mass (about 3.26 g).',
    fields: { mass: { bad: 0.0283495231, good: undefined } },
    unwatched: 'value comes from desktop 24.12 internal Quest-legacy.orc, a released artifact that will not change',
  },
  // 2026-10-08 too-light screen: only the eight ruled CLEAR/REPLACE rows.
  {
    key: 'EngineBlock|quest|14101',
    why: 'desktop 24.12 Quest-legacy.orc gives this D5 thrust ring 1.0E-5 kg (0.01 g), a data-entry slip against its 0.656 g paper annulus. Sibling thrust rings 14000 and 14103 have no mass override. Clear the unsupported mass to use geometry; no measured replacement mass is known.',
    fields: { mass: { bad: 0.00001, good: undefined } },
    unwatched: 'value comes from a desktop 24.12 internal .orc, a released artifact that will not change',
  },
  {
    key: 'BodyTube|quest|10315',
    why: 'desktop 24.12 gives this D5 motor-mount tube the 0.01 oz placeholder (0.2835 g), against 1.864 g from its paper wall at the stated density; the catalogue mass would require paper at about 93 kg/m3. Clear the unsupported mass to use geometry; no measured replacement mass is known.',
    fields: { mass: { bad: 0.000283495231, good: undefined } },
    unwatched: 'value comes from a desktop 24.12 internal .orc, a released artifact that will not change',
  },
  {
    key: 'BodyTube|fliskits|bt50529',
    why: 'desktop 24.12 fliskits-legacy.orc repeats the 1.75 in BT-5-0175 mass (0.5953 g) on this 5.29 in tube. Its wall computes 1.958 g, consistent with the longer BT-5-08, BT-5-0944 and BT-5-18 siblings. Clear the copied mass to use geometry; no measured replacement mass is known.',
    fields: { mass: { bad: 0.0005953399851, good: undefined } },
    unwatched: 'value comes from a desktop 24.12 internal .orc, a released artifact that will not change',
  },
  {
    key: 'NoseCone|semroc|bnc3a',
    why: 'desktop 24.12 semroc-legacy.orc and its RockSim source give this small conical balsa nose the 0.01 oz placeholder (0.2835 g), against 0.1082 g for its solid cone and shoulder at the stated density. Clear the unsupported mass to use geometry; no published replacement mass was found.',
    fields: { mass: { bad: 0.000283495231, good: undefined } },
    unwatched: 'value comes from a desktop 24.12 internal .orc, a released artifact that will not change',
  },
  {
    key: 'BodyTube|quest|9527',
    why: 'desktop 24.12 Quest-legacy.orc repeats the 0.05 oz placeholder (1.4175 g) on the 7 mm and 10 mm MMX tubes; this 7 mm tube computes 0.5020 g at the stated paper density. Its Q9527 counterpart also uses geometry without a mass override. Clear only 9527; the separate 9528 verdict is KEEP and no measured replacement mass is known.',
    fields: { mass: { bad: 0.001417476155, good: undefined } },
    unwatched: 'value comes from a desktop 24.12 internal .orc, a released artifact that will not change',
  },
  {
    key: 'NoseCone|rocketarium|bt80knosecone825long',
    why: 'Rocketarium BT-80k maker page https://www.rocketarium.com/index.php?main_page=product_info&cPath=19_59&products_id=1529 publishes 2.54 oz (72 g), replacing the 76 g in ROCKETARIUM.ORC. Retain a catalogue override: the filled geometry is not a measured plastic shell.',
    fields: { mass: { bad: 0.076, good: 0.072 } },
    upstream: {
      file: 'ROCKETARIUM.ORC', element: 'NoseCone', partNo: 'BT-80K Nose Cone. 8.25" Long',
      fields: { Mass: { bad: '76', good: '72' } },
    },
  },
  {
    key: 'NoseCone|rocketarium|bt70nosecone75long',
    why: 'Rocketarium BT-70 maker page https://www.rocketarium.com/Build/Nose-Cones/NC-70 publishes 2.19 oz (62 g), replacing the 59 g in ROCKETARIUM.ORC. Retain a catalogue override: the filled geometry is not a measured plastic shell.',
    fields: { mass: { bad: 0.059, good: 0.062 } },
    upstream: {
      file: 'ROCKETARIUM.ORC', element: 'NoseCone', partNo: 'BT-70 Nose Cone. 7.5" Long',
      fields: { Mass: { bad: '59', good: '62' } },
    },
  },
  {
    key: 'NoseCone|aerotech|11261',
    why: 'AeroTech 2.6 inch 5:1 Ogive Plastic Nose Cone - 11261 maker page https://aerotech-rocketry.com/products/product_637eb802-7393-2cb9-d471-c0b15a4ccce1 publishes Weight 3.75 oz. (106 g), replacing the RockSim catalogue value 68.0389 g. Keep the maker mass as an override rather than using the approximate shell geometry.',
    fields: { mass: { bad: 0.0680389, good: 0.106 } },
    unwatched: 'value comes from the local RockSim NoseconeDATA.CSV, not a watched github .orc',
  },
  {
    key: 'BodyTube|quest|10311',
    why: 'desktop 24.12 lists this bare MMX engine tube at the 0.05 oz placeholder (1.417 g), 14.28 times its paper wall (0.0993 g at the stated density) and 2.38 times even a solid cylinder. Clear the mass to use the geometry-derived path; no measured replacement mass is known.',
    fields: { mass: { bad: 0.001417476155, good: undefined } },
    unwatched: 'value comes from a desktop 24.12 internal .orc, a released artifact that will not change',
  },
  {
    key: 'EngineBlock|quest|14005',
    why: 'desktop 24.12 lists this bare MMX thrust ring at the 0.01 oz placeholder (0.2835 g), 3.66 times its paper annulus (0.0776 g at the stated density) and 2.35 times even a solid cylinder. Clear the mass to use the geometry-derived path; no measured replacement mass is known.',
    fields: { mass: { bad: 0.000283495231, good: undefined } },
    unwatched: 'value comes from a desktop 24.12 internal .orc, a released artifact that will not change',
  },
  {
    key: 'Transition|semroc|bc1050r',
    why: 'desktop 24.12 lists BC-1050 [R] at 30.901 g, 4.56 times its ellipsoid and solid shoulder (6.771 g at the stated balsa density), 3.17 times the solid-cylinder envelope, and 5.45 times the forward copy in that legacy source. Clear the unsupported mass to use the geometry-derived path; no measured replacement mass is known.',
    fields: { mass: { bad: 0.030900980179, good: undefined } },
    unwatched: 'value comes from a desktop 24.12 internal .orc, a released artifact that will not change',
  },
  {
    key: 'NoseCone|fliskits|ncb201o',
    why: 'desktop 24.12 lists this tiny solid balsa ogive at the 0.01 oz placeholder (0.2835 g), 3.99 times its ogive and solid shoulder (0.0710 g at the stated density) and 2.42 times the solid-cylinder envelope; the research found no indication of ballast. Clear the mass to use the geometry-derived path; no measured replacement mass is known.',
    fields: { mass: { bad: 0.000283495231, good: undefined } },
    unwatched: 'value comes from a desktop 24.12 internal .orc, a released artifact that will not change',
  },
  {
    key: 'NoseCone|fliskits|ncb25p',
    why: 'desktop 24.12 lists this tiny solid balsa nose at the 0.01 oz placeholder (0.2835 g), 3.25 times its modelled ellipsoid and solid shoulder (0.0873 g at the stated density) and 2.40 times even the solid-cylinder envelope despite its special blunt profile; the research found no indication of ballast. Clear the mass to use the geometry-derived path; no measured replacement mass is known.',
    fields: { mass: { bad: 0.000283495231, good: undefined } },
    unwatched: 'value comes from a desktop 24.12 internal .orc, a released artifact that will not change',
  },
  {
    key: 'Transition|semroc|ta5055lr',
    why: 'desktop 24.12 lists TA-5055L [R] at 20.128 g, 6.10 times its solid balsa body frustum (3.300 g at the stated density). Clear the mass to use the geometry-derived path; no measured replacement mass is known.',
    fields: { mass: { bad: 0.020128161401, good: undefined } },
    unwatched: 'value comes from a desktop 24.12 internal .orc, a released artifact that will not change',
  },
  {
    key: 'CenteringRing|balsamachining|cr5060w',
    why: 'upstream BMS.ORC ships OD 1.283 in on a T50-to-T60 ring; 1.593 in per bms-legacy.orc + CRDATA.CSV:147 + the CR5060-F sibling',
    fields: { outsideDiameter: { bad: 0.0325882, good: 0.0404622 } },
    upstream: {
      file: 'BMS.ORC', element: 'CenteringRing', partNo: 'CR5060-W',
      fields: { OutsideDiameter: { bad: '1.283', good: '1.593' } },
    },
  },
  {
    key: 'CenteringRing|balsamachining|cr5080w',
    why: 'upstream BMS.ORC ships OD 2.178 in and ID 1.000 in on a T50-to-T80 ring; 2.556/0.978 in per bms-legacy.orc + CRDATA.CSV:151 + the CR5080-F sibling',
    fields: {
      outsideDiameter: { bad: 0.0553212, good: 0.0649224 },
      insideDiameter: { bad: 0.0254, good: 0.0248412 },
    },
    upstream: {
      file: 'BMS.ORC', element: 'CenteringRing', partNo: 'CR5080-W',
      fields: {
        OutsideDiameter: { bad: '2.178', good: '2.556' },
        InsideDiameter: { bad: '1.000', good: '0.978' },
      },
    },
  },
  {
    key: 'CenteringRing|rocketarium|cr5060w',
    why: 'upstream ROCKETARIUM.ORC ships OD 1.238 in against its own description "1.593x.978x.125thk"',
    fields: { outsideDiameter: { bad: 0.0314452, good: 0.0404622 } },
    upstream: {
      file: 'ROCKETARIUM.ORC', element: 'CenteringRing', partNo: 'CR5060-W',
      fields: { OutsideDiameter: { bad: '1.238', good: '1.593' } },
    },
  },
  {
    key: 'CenteringRing|rocketarium|cr5080w',
    why: 'upstream ROCKETARIUM.ORC duplicated the CR50MF70-W row above it (2.178x1.00x.05, description string included) under the CR5080-W part number; corrected to the CR5080 geometry every reference agrees on',
    fields: {
      description: { bad: '2.178x1.00x.05thk lite-ply', good: '2.556 x 0.978 x 0.125 in lite-ply' },
      outsideDiameter: { bad: 0.0553212, good: 0.0649224 },
      insideDiameter: { bad: 0.0254, good: 0.0248412 },
      length: { bad: 0.00127, good: 0.003175 },
    },
    upstream: {
      file: 'ROCKETARIUM.ORC', element: 'CenteringRing', partNo: 'CR5080-W',
      fields: {
        Description: { bad: '2.178x1.00x.05thk lite-ply', good: '2.556 x 0.978 x 0.125 in lite-ply' },
        OutsideDiameter: { bad: '2.178', good: '2.556' },
        InsideDiameter: { bad: '1.000', good: '0.978' },
        Length: { bad: '0.05', good: '0.125' },
      },
    },
  },
  {
    // Found by the limits table (seam review of audit 2026-09-22): the only row
    // in the catalogue whose pick it had to repair — a -10.668 mm wall, so the
    // coupler was stored at 0 mm and weighed nothing. NOT a swap of the two
    // diameters (a 10.7 mm paper wall): the inside diameter is simply wrong.
    key: 'TubeCoupler|semroc|htc11',
    why: 'upstream semroc.orc ships ID 1.968 in inside an OD of 1.128 in; 1.088 in per desktop 24.12 semroc-legacy.orc and SEMROC\'s own RockSim TCDATA.CSV (HTC-11, ID 1.088 / OD 1.130) — a 0.020 in wall, the HTC-10 sibling\'s 0.021',
    fields: { insideDiameter: { bad: 0.0499872, good: 0.0276352 } },
    upstream: {
      file: 'semroc.orc', element: 'TubeCoupler', partNo: 'HTC-11',
      fields: { InsideDiameter: { bad: '1.968', good: '1.088' } },
    },
  },
];

/**
 * MASS CORRECTIONS RETIRED because upstream now ships the corrected figure, so
 * the correction had become a no-op (check-upstream.mjs flags exactly that and
 * asks for the entry to be retired). The entry leaves CORRECTIONS, and with it
 * the upstream watch; its known-bad mass does NOT leave
 * retiredPresetMasses.json, because a design saved while the catalogue carried
 * that mass still holds it as a catalogue mass, and holdsCatalogueMass
 * (presets.ts) has to go on reading it as one, so a re-pick clears it rather
 * than keeping it as a weighing. Loud on surprise, as the table above is: a
 * regeneration that brings the known-bad mass back stops here.
 */
export const RETIRED_MASS_CORRECTIONS = [
  {
    key: 'Transition|semroc|btc20bbr',
    bad: 0.00595339985625,
    why: 'upstream semroc.orc gave BTC-20BB [R] 0.21 oz, the figure of the BTC-18VY tail cone (its entry was a clone of that one); corrected in v0.167 to SEMROC\'s own NetWeight of 0.82 oz (23.2 g), e.g. https://web.archive.org/web/20131208121434/http://www.semroc.com:80/Store/Products/NoseCones.asp. Retired 2026-10-11: openrocket-database master\'s semroc.orc carries <Mass Unit="oz">0.82</Mass> for it (check-upstream, 2026-10-10; read again 2026-10-11).',
  },
];

/**
 * MATERIAL-DENSITY CORRECTIONS (2026-09-05). Found by the second engineering
 * audit, which was told to hunt for numbers the app presents as real that are
 * not. Six upstream <Material> definitions are physically impossible, and the
 * 25 rows below that use them carry NO catalogued mass — so the density is the
 * only thing that weighs the part, and presetPatch (presets.ts) writes it
 * straight into the component. Faithfully transcribed, upstream wrong; the
 * standing rule (Eric, 2026-08-31) is to correct and keep watching.
 *
 * Each entry's `fields` uses the dotted path 'material.density'. Upstream is
 * described one of two ways: `upstreamMaterial` names a <Material> block in a
 * github .orc for check-upstream.mjs to keep watching (optional `units` also
 * watches UnitsOfMeasure), and `unwatched` states
 * why no watch is possible — the value comes from a desktop-24.12 internal
 * file, a released artifact that will not change.
 */
const PAPER_BULK_BAD = 0.0011;
/**
 * 'Fiber, bulk' — the density BMS.ORC and ROCKETARIUM.ORC give their own
 * FIBER rings (657 kg/m3), which is what a "paper" centering ring physically
 * is; several of these rows' descriptions say "fiber" outright. Not the app's
 * generic Cardboard (680): the siblings are the closer reference.
 */
const PAPER_BULK_GOOD = 657;

const paperRow = (kind, mfrKeyPart, partNo, file) => ({
  key: `${kind}|${mfrKeyPart}`,
  why: `upstream ${file} declares "Paper, bulk" at 0.0011 kg/m3 (six orders of magnitude light — a hundred-thousandth of air); the row has no <Mass>, so it weighed nothing. Pinned to the 657 kg/m3 the same file gives its own fiber rings.`,
  fields: { 'material.density': { bad: PAPER_BULK_BAD, good: PAPER_BULK_GOOD } },
  upstreamMaterial: { file, name: 'Paper, bulk', bad: '.0011' },
  partNo,
});

export const PARTS_RECOVERY_CORRECTIONS = [
  ...[
    ['estes', ['302262']],
    ['semroc', ['cp12', 'cp16', 'cp20', 'cp24', 'cp32']],
  ].flatMap(([maker, parts]) => parts.map(part => ({
    key: `Parachute|${maker}|${part}`,
    why: 'Owner ruling 2026-11-18: use 0.0235 kg/m2 for unweighed LDPE canopies, matching shipped Estes PK-10/PK-12 and SEMROC CP-12BW/CP-16O/CP-20R/CP-24Y/CP-32Y 1.0 mil polyethylene siblings. The desktop Estes and semroc legacy .orc files reference BULK LDPE as SURFACE; semroc-legacy.orc:46-49 supplies the 0.025 mm sheet (0.02347634 kg/m2). The 1.0 mil sibling sheet is the ruled assumption, not a measured canopy weight. Leave the three Estes listed-mass rows alone.',
    fields: { 'material.density': { bad: undefined, good: 0.0235 } },
    unwatched: 'target comes from desktop 24.12 internal .orc files, released artifacts that will not change',
  }))),
  {
    key: 'Streamer|publicmissiles|pmltbd123',
    why: 'publicmissiles-legacy.orc:266-274 defines LDPE bulk at 924.26533818 kg/m3 and its 0.051 mm sheet at 0.046952679179544 kg/m2. The streamer at :1331-1338 states 50.8 micrometre thickness: bulk density times thickness gives that surface density, replacing the unrelated nylon default.',
    fields: { 'material.density': { bad: undefined, good: 0.046952679179544 } },
    unwatched: 'value comes from desktop 24.12 internal publicmissiles-legacy.orc, a released artifact that will not change',
  },
  ...['14', '18', '24', '30', '36'].map(size => ({
    key: `Parachute|semroc|pn${size}`,
    why: 'semroc-legacy.orc:51-54 defines Rip stop nylon at 0.06685 kg/m2; PN-14 through PN-36 at :8302-8356 reference Rip Stop Nylon with different capitalization and no listed mass. Use the same-file sheet density.',
    fields: { 'material.density': { bad: undefined, good: 0.06685 } },
    unwatched: 'value comes from desktop 24.12 internal semroc-legacy.orc, a released artifact that will not change',
  })),
  ...['036', '048', '060', '072', '084', '096', '120'].map(size => ({
    key: `Parachute|fruitychutes|ifc${size}n`,
    why: 'Fruity_Chutes_Enhanced.orc:480-483 defines Nylon #400 IIIa Paraline [flat 6.4 mm, 1/4 in] at 0.003718285 kg/m. The seven IFC nylon rows at :854-974 omit #400 from that material name (e.g. :866), leaving density unresolved. Same width and IIIa grade; keep every listed whole-canopy mass.',
    fields: { 'lineMaterial.density': { bad: undefined, good: 0.003718285 } },
    unwatched: 'value comes from desktop 24.12 internal Fruity_Chutes_Enhanced.orc, a released artifact that will not change',
  })),
];

export const MATERIAL_CORRECTIONS = [
  ...['36', '50', '58', '78', '86'].map(part => ({
    key: `Parachute|locprecision|lp${part}`,
    why: 'LOC legacy tubular nylon is declared as 2 oz/ft (0.186020865374 kg/m); the shroud lines alone exceed the listed whole parachute mass. Omit this invalid density pending a verified replacement, as shipped before the material lookup fix.',
    fields: { 'lineMaterial.density': { bad: 0.186020865374, good: undefined } },
    unwatched: 'value comes from desktop 24.12 internal LocPrecision-legacy.orc, a released artifact that will not change',
  })),
  ...PARTS_RECOVERY_CORRECTIONS,
  // --- Recovery sheets: kg/m2 label on a g/m2 value, or the reverse.
  ...[
    ['fliskits', ['stc236', 'std440', 'std660'],
      'fliskits-legacy.orc:21-25 defines its own Paper SURFACE at 90 with a kg/m2 label; Streamer rows 1262-1288 use it'],
    ['semroc', ['rs118', 'rs124', 'rs136', 'rs224', 'rs236', 'rsw36', 'sm1a'],
      'semroc-legacy.orc:8568-8621,8642-8650 references Paper SURFACE, but defines Paper only as BULK at 26-30; the pipeline\'s pooled material lookup inherits FlisKits\' own Paper SURFACE 90 with a kg/m2 label from fliskits-legacy.orc:21-25'],
  ].flatMap(([maker, parts, origin]) => parts.map(part => ({
    key: `Streamer|${maker}|${part}`,
    why: `desktop 24.12 ${origin}. Paper at 90 kg/m2 makes these unweighed streamers 1000 times too heavy. Correct 90 g/m2 to 0.09 kg/m2, consistent with draft paper and the app's 0.08 kg/m2 office paper.`,
    fields: { 'material.density': { bad: 90, good: 0.09 } },
    unwatched: 'value comes from desktop 24.12 internal .orc files, released artifacts that will not change',
  }))),
  ...['24', '36', '48', '60', '72', '84'].map(size => ({
    key: `Parachute|giantleap|tac${size}`,
    why: 'openrocket/openrocket-database orc/giantleaprocketry.orc:26-31 labels Rip stop nylon UnitsOfMeasure="g/m2" but its raw Density 0.06685 is a kg/m2 value (roughly 1.9 oz fabric). The pipeline honours that incorrect unit label and divides by 1000, producing 0.00006685 kg/m2. Correct to 0.06685 kg/m2, agreeing with desktop 24.12 giantleaprocketry-legacy.orc:26-30; keep the TAC listed mass overrides.',
    fields: { 'material.density': { bad: 0.00006685, good: 0.06685 } },
    upstreamMaterial: { file: 'giantleaprocketry.orc', name: 'Rip stop nylon', bad: '0.06685', units: 'g/m2' },
  })),
  // --- Paper, bulk at 0.0011 kg/m3 — 18 rows, two makers, one shared upstream error
  ...['cr2050p', 'cr2050p1', 'cr35p', 'cr5052hp', 'cr5052hp1', 'cr5055p', 'cr520p']
    .map((k) => paperRow('CenteringRing', `balsamachining|${k}`, k.toUpperCase().replace(/P(1?)$/, '-P$1'), 'BMS.ORC')),
  ...['cr2050p', 'cr2050p1', 'cr35p', 'cr5052hp', 'cr5052hp1', 'cr5055p', 'cr520p']
    .map((k) => paperRow('CenteringRing', `rocketarium|${k}`, k.toUpperCase().replace(/P(1?)$/, '-P$1'), 'ROCKETARIUM.ORC')),
  ...['eb13p', 'eb18p', 'eb24p', 'eb29p']
    .map((k) => paperRow('EngineBlock', `balsamachining|${k}`, k.toUpperCase().replace(/P$/, '-P'), 'BMS.ORC')),

  // --- Rocketarium kraft motor-mount tubes: two decimal slips in one file
  {
    key: 'BodyTube|rocketarium|bt50x325motortubes',
    why: 'upstream ROCKETARIUM.ORC declares "Paper, spiral kraft, Motor Mount, BT-50, bulk" at 9072 kg/m3 — heavier than steel; its own "Motor Mount, BT-50, long" is 887.12. 907.2 is 9072 with the decimal moved and sits where the siblings do. Row has no <Mass>: at 9072 the 82.55 mm tube weighed 19.0 g against 1.9 g.',
    fields: { 'material.density': { bad: 9072, good: 907.2 } },
    upstreamMaterial: { file: 'ROCKETARIUM.ORC', name: 'Paper, spiral kraft, Motor Mount, BT-50, bulk', bad: '9072' },
  },
  ...[['29mmmotormounttube12tw', '29mm Motor Mount tube 12" (TW)'], ['29mmmotormounttube18tw', '29mm Motor Mount tube 18" (TW)']]
    .map(([k, partNo]) => ({
      key: `BodyTube|rocketarium|${k}`,
      why: 'upstream ROCKETARIUM.ORC declares "Paper, spiral kraft, Motor Mount, 29mm, 12\\", thick, bulk" at 110.62 kg/m3 where its own non-thick "29mm, 12\\"" kraft is 842.4. Density is a property of the paper, not the wall, so the thick tube takes its sibling\'s figure. Row has no <Mass>: at 110.62 the 12 in tube weighed 3.5 g against 26.6 g.',
      fields: { 'material.density': { bad: 110.62, good: 842.4 } },
      upstreamMaterial: { file: 'ROCKETARIUM.ORC', name: 'Paper, spiral kraft, Motor Mount, 29mm, 12", thick, bulk', bad: '110.62' },
      partNo,
    })),

  // --- Public Missiles fiberglass nose cones at balsa density (desktop-24.12 internal file)
  ...['pmlfnc1141', 'pmlfnc114hrpn', 'pmlfnc600', 'pmlfnc751'].map((k) => ({
    key: `NoseCone|publicmissiles|${k}`,
    why: 'desktop 24.12 publicmissiles-legacy.orc declares this maker\'s "Fiberglass" at 128.147704 kg/m3 — exactly 8 lb/ft3, the BALSA figure. Three of the four rows carry a <Mass> that overrides it; FNC-11.4HRPN does not and computed 0.076 kg for a cone its catalogued sibling lists at 2.27 kg. 1900 is what github publicmissiles.orc gives the same maker\'s "Fiberglass, generic, bulk".',
    fields: { 'material.density': { bad: 128.147704, good: 1900 } },
    unwatched: 'value comes from desktop 24.12\'s bundled publicmissiles-legacy.orc, a released artifact that will not change; the github publicmissiles.orc for the same maker already carries 1900',
  })),

  // --- FlisKits engine block: a material declared at exactly zero
  {
    key: 'EngineBlock|fliskits|eb25',
    why: 'desktop 24.12\'s bundled fliskits .orc declares "Light Ply" at 0 kg/m3, so the block weighed exactly nothing. 352.4 is what 148 other rows in this catalogue give "Plywood, light, bulk" and 3 more give "lite ply" — the same material by its own siblings.',
    fields: { 'material.density': { bad: 0, good: 352.4 } },
    unwatched: 'value comes from a desktop 24.12 internal .orc, a released artifact that will not change',
  },

  // --- Rows with NO density at all (found by the density screen the same day).
  // All eleven carry a catalogued <Mass>, so their weight was right — presetPatch
  // writes overrideMass — but the property panel showed a material with no
  // density, and clearing the override would have left the part weightless.
  // LOC's legacy .orc names the material "[material:[material:polystyrene PS]]",
  // a reference wrapped twice, so it matched no <Material> block; the singly
  // wrapped "[material:Polystyrene PS]" in the same file is 1049.2093527.
  ...['locpnc152', 'locpnc214', 'locpnc256', 'locpnc300', 'locpnc390', 'locpnc538', 'locpnc538l', 'locpnc751']
    .map((k) => ({
      key: `NoseCone|locprecision|${k}`,
      why: 'desktop 24.12 loc-legacy .orc references the material as "[material:[material:polystyrene PS]]" — wrapped twice — so no <Material> block matched and the row shipped with no density. 1049.2093527 is the same file\'s "[material:Polystyrene PS]".',
      fields: { 'material.density': { bad: undefined, good: 1049.2093527 } },
      unwatched: 'value comes from a desktop 24.12 internal .orc, a released artifact that will not change; the pipeline now also unwraps a doubly-wrapped reference (fetch-component-presets.mjs)',
    })),
  {
    key: 'Transition|locprecision|ptc390',
    why: 'same doubly-wrapped "[material:[material:Polystyrene PS]]" reference as the LOC nose cones above; no density shipped.',
    fields: { 'material.density': { bad: undefined, good: 1049.2093527 } },
    unwatched: 'value comes from a desktop 24.12 internal .orc, a released artifact that will not change',
  },
  // Retired 2026-11-27: TubeCoupler|quest|10100 and 10104 ("Kraft Phenolic", no exact <Material> block). The fetch's
  // case-folded lookup now finds Quest-legacy.orc's OWN "Kraft phenolic" (943.48749426) and gives every Quest kraft-phenolic
  // reference that one figure; the old 958.70503449 came from another file's pool entry.

  // --- Rocketarium launch lugs: three sizes of the same glassine kraft, three
  // densities. 616.44 (the 1/4 in lug) is the only one a paper can have.
  {
    key: 'LaunchLug|rocketarium|18launchlug',
    why: 'upstream ROCKETARIUM.ORC declares the 1/8 in lug\'s kraft at 2525.42 kg/m3 (aluminium is 2700) while its own 1/4 in lug is 616.44. Tiny part, tiny mass, but a density no paper can have.',
    fields: { 'material.density': { bad: 2525.42, good: 616.44 } },
    upstreamMaterial: { file: 'ROCKETARIUM.ORC', name: 'Paper, spiral kraft glassine, 1/8" Lugs, bulk', bad: '2525.42' },
  },
  {
    key: 'LaunchLug|rocketarium|316launchlug',
    why: 'upstream ROCKETARIUM.ORC declares the 3/16 in lug\'s kraft at 1498.77 kg/m3 — denser than solid phenolic — while its own 1/4 in lug is 616.44.',
    fields: { 'material.density': { bad: 1498.77, good: 616.44 } },
    upstreamMaterial: { file: 'ROCKETARIUM.ORC', name: 'Paper, spiral kraft glassine, 3/16" Lugs, bulk', bad: '1498.77' },
  },
];
CORRECTIONS.push(...MATERIAL_CORRECTIONS);

export const UPSTREAM_WATCH = [
  // The preset picker flags these dimension conflicts. Keep watching the
  // upstream value while the maker's exact ring dimensions are unverified.
  {
    file: 'ROCKETARIUM.ORC', element: 'CenteringRing',
    partNos: ['CR5055-P', 'CR5055-F', 'CR5055-W', 'CR50H55-W'],
    field: 'OutsideDiameter', expect: '1.238', unit: 'in',
    why: 'upstream issue #5 is unfixed for Rocketarium BT-55 rings — each row ships OD 1.238 in under a Description that says 1.283 (verified live 2026-08-31)',
  },
];

/** Read/write a dotted path on a row: getAt(row, 'material.density'). */
function getAt(obj, path) {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}
function expectedMaterial(key, parent) {
  if (parent === 'lineMaterial' && key.startsWith('Parachute|locprecision|lp')) return { name: '[material:3/8 in. tubular nylon]', type: 'LINE' };
  if (parent === 'lineMaterial' && key.startsWith('Parachute|fruitychutes|')) return { name: 'Nylon IIIa Paraline [flat 6.4 mm, 1/4 in]', type: 'LINE' };
  if (key.startsWith('Parachute|semroc|pn')) return { name: 'Rip Stop Nylon', type: 'SURFACE' };
  if (key.startsWith('NoseCone|locprecision|')) return { name: '[material:[material:polystyrene PS]]', type: 'BULK' };
  if (key === 'Transition|locprecision|ptc390') return { name: '[material:[material:Polystyrene PS]]', type: 'BULK' };
  if (key.startsWith('TubeCoupler|quest|')) return { name: 'Kraft Phenolic', type: 'BULK' };
  if (key.startsWith('Parachute|semroc|cp') || key === 'Parachute|estes|302262' || key === 'Streamer|publicmissiles|pmltbd123') return { name: 'Polyethylene LDPE', type: 'SURFACE' };
  throw new Error(`Missing expected material contract for ${key} ${parent}`);
}
export function setAt(obj, path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  const target = keys.reduce((o, k) => {
    if (!o || typeof o[k] !== 'object' || o[k] === null || Array.isArray(o[k])) {
      throw new Error(`MISSING PARENT at ${path}`);
    }
    return o[k];
  }, obj);
  if (value === undefined) delete target[last];
  else target[last] = value;
}

/** "[Cd 1.87 (7 oz)" becomes "[Cd 1.21, maker states 1.87 (7 oz)". Loud when the text states neither. */
export function describeCd(description, stated, flown) {
  if (description.includes(`[Cd ${flown}, maker states ${stated} (`)) return description;
  const text = String(stated).replace(/^0/, '');
  const found = [`[Cd ${stated} (`, `[Cd ${text} (`].find(start => description.includes(start));
  if (!found) throw new Error(`UNEXPECTED DESCRIPTION "${description}": expected Cd ${stated}.`);
  return description.replace(found, `[Cd ${flown}, maker states ${stated} (`);
}

function main() {
  const raw = readFileSync(DB_PATH, 'utf8');
  const db = JSON.parse(raw);
  // The DB serializes byte-stably at indent 1 (verified 2026-08-29); guard
  // it so a formatting change upstream fails loudly instead of producing a
  // whole-file diff that buries the four-row fix.
  if (JSON.stringify(JSON.parse(raw), null, 1) + '\n' !== raw) {
    console.error('presets.json no longer round-trips at indent 1 — fix the serializer guard before applying corrections.');
    process.exit(1);
  }

  const byKey = new Map();
  for (const p of db.presets) {
    const k = presetKey(p);
    byKey.set(k, byKey.has(k) ? 'DUPLICATE' : p);
  }

  let applied = 0;
  let already = 0;
  for (const c of CORRECTIONS) {
    const row = byKey.get(c.key);
    if (!row) {
      console.error(`MISSING ROW for correction key "${c.key}" — the regeneration dropped or renamed it; re-check before shipping.`);
      process.exit(1);
    }
    if (row === 'DUPLICATE') {
      console.error(`AMBIGUOUS KEY "${c.key}" matches more than one row — the dedupe contract changed; re-check before shipping.`);
      process.exit(1);
    }
    if (c.statedCd) {
      const text = describeCd(row.description ?? '', ...c.statedCd);
      if (text !== row.description) { row.description = text; applied++; }
    }
    for (const [field, { bad, good }] of Object.entries(c.fields)) {
      if (field.includes('.') && (bad === undefined || good === undefined)) {
        const parent = field.split('.')[0];
        const material = row[parent];
        const expected = expectedMaterial(c.key, parent);
        if (!material || material.name !== expected.name || material.type !== expected.type) {
          throw new Error(`UNEXPECTED MATERIAL at ${c.key} ${field}: expected ${expected.type} ${expected.name}`);
        }
      }
      // `field` may be a dotted path — 'material.density' — since 2026-09-05,
      // when six upstream MATERIAL definitions turned out to be impossible
      // (paper at 0.0011 kg/m3, fiberglass at balsa density, a kraft tube
      // heavier than steel) and the rows that use them carry no mass of their
      // own, so the density is the only thing that weighs them.
      const cur = getAt(row, field);
      if (cur === good) {
        already++;
      } else if (cur === bad) {
        setAt(row, field, good);
        applied++;
        console.log(`fixed ${c.key} ${field}: ${bad} -> ${good}`);
      } else {
        console.error(`UNEXPECTED VALUE at ${c.key} ${field}: ${cur} (expected the known-bad ${bad} or the corrected ${good}).`);
        console.error(`Context: ${c.why}`);
        process.exit(1);
      }
    }
  }

  for (const r of RETIRED_MASS_CORRECTIONS) {
    const row = byKey.get(r.key);
    if (row && row !== 'DUPLICATE' && row.mass === r.bad) {
      console.error(`RETIRED CORRECTION NEEDED AGAIN: ${r.key} holds the known-bad mass ${r.bad}; upstream has gone back to it. Move the entry back into CORRECTIONS.`);
      console.error(`Context: ${r.why}`);
      process.exit(1);
    }
  }

  if (applied > 0) {
    atomicWriteFileSync(DB_PATH, JSON.stringify(db, null, 1) + '\n');
  }
  // Saved designs can still carry these overrides after the catalogue changes.
  // Generate browser-safe history from the SAME correction table, including
  // replacements as well as removals. Keep past mass corrections in the table,
  // or in RETIRED_MASS_CORRECTIONS once upstream has fixed them.
  // Do this even on an already-corrected DB, but only after every guard passed.
  const retiredMasses = Object.create(null);
  for (const { key, fields } of CORRECTIONS) {
    const mass = fields.mass;
    if (mass && Number.isFinite(mass.bad) && mass.bad > 0 && mass.bad !== mass.good) {
      (retiredMasses[key] ??= []).push(mass.bad);
    }
  }
  for (const { key, bad } of RETIRED_MASS_CORRECTIONS) (retiredMasses[key] ??= []).push(bad);
  atomicWriteFileSync(RETIRED_MASSES_PATH, JSON.stringify(retiredMasses, null, 1) + '\n');
  console.log(`corrections: ${applied} field(s) applied, ${already} already in place — database ${applied > 0 ? 'updated' : 'unchanged'}.`);
}

// Run only when invoked directly. check-upstream.mjs imports CORRECTIONS from
// here, and an unguarded main() would rewrite presets.json as a side effect of
// a read-only network check.
if (isMain(import.meta.url)) {
  try {
    if (parseArgs({ args: process.argv.slice(2), tokens: true }).tokens.length) throw new Error('This script takes no arguments');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 4;
  }
  if (process.exitCode !== 4) main();
}
