// Manufacturer records under RCS Schematics. Seconds are nominal sold delays.
//
// Verified maker spellings for fixed families outside AeroTech, checked 2026-12-10.
// The delay (or P) goes between the model and the listed suffix.
// Estes standard and mini: https://estesrockets.com/pages/certificates-of-compliance
// Quest black powder B4-4: https://www.nar.org/content.aspx?club_id=114127&module_id=670148&page_id=22
// Quest Q-Jet: https://aerotech-rocketry.com/collections/q-jets
// Quest 24 mm Q-Jet: https://aerotech-rocketry.com/collections/qjet-24mm-wl/us-mailable
/** @type {Readonly<Record<string, Readonly<Record<string, string>>>>} */
export const VERIFIED_FIXED_DELAY_SUFFIXES = {
  Estes: {
    '1/4A3': 'T', '1/2A3': 'T', A3: 'T', A10: 'T',
    A8: '', B4: '', B6: '', C5: '', C6: '', C11: '', D12: '', E12: '', E16: '', F15: '',
  },
  Quest: {
    'B4-4': '', A3: 'FJ', B4: 'FJ', C12: 'FJ', D16: 'FJ',
    B6W: 'W', C18W: 'W', D20W: 'W', E35W: 'W', F41W: 'W',
  },
};

const catalog = 'Data Sheets/2009-2010 AeroTech Product Catalog.pdf (p. 4)';
const upc = 'Data Sheets/AeroTech UPC Listing.pdf';
const lms = 'Instructions/Model Rocket LMS Loadable Motor Kit Instructions/';
const releases = 'Other Docs/Information Releases/';
const tra = 'Cert Docs/TRA/';
const dms = 'Instructions/High-Power Single-Use Motor Instructions/DMS 29-54mm Disposable Motor System Instructions.pdf';
// Adjustable DMS models documented by the 29, 38 and 54 mm DMS Motor Designs
// drawings and the TRA DMS certification sheets (including F115SN, G80NT and
// H219T). A positive ThrustCurve adjustment flag is still required.
export const AEROTECH_DMS_WITH_SIX_SECOND_MINIMUM = new Set([
  'F115SN', 'G72DM', 'G75M', 'G80NT', 'G80T', 'G125T', 'H115DM', 'H135W', 'H169WS', 'H182R', 'H195NT', 'I205W',
  'H100W', 'H219T', 'H283ST', 'H550ST', 'I140W', 'I175WS', 'I280DM', 'I500T', 'J270W', 'J425R', 'J435WS',
  'J250W', 'J450DM', 'J1265ST', 'K400C', 'K455NW', 'K535W', 'K850DM', 'L1000W',
]);

// Raw catalogue or drawing filename aliases, checked against the DMS assembly
// title blocks and TRA certifications. The H218T filename's title is H219T.
/** @type {Readonly<Record<string, string>>} */
export const AEROTECH_DMS_ALIASES = {
  H100W_DMS: 'H100W',
  H218T: 'H219T',
  'H169WS-13': 'H169WS',
  J1265T: 'J1265ST',
  'K455NW-17': 'K455NW',
};

/**
 * @param {number[]} soldDelays
 * @param {string} source
 * @param {boolean} [plugged]
 * @param {string} [pluggedName]
 * @returns {{ kind: 'fixed', soldDelays: number[], plugged: boolean, source: string, checked: string, pluggedName?: string }}
 */
const fixed = (soldDelays, source, plugged = false, pluggedName) => ({
  kind: 'fixed', soldDelays, plugged, source, checked: '2026-12-10',
  ...(pluggedName ? { pluggedName } : {}),
});

/** @type {Readonly<Record<string, ReturnType<typeof fixed>>>} */
export const AEROTECH_DELAY_POLICY = {
  D10W: fixed([3, 5, 7], catalog),
  D21T: fixed([4, 7], upc),
  // ThrustCurve files these two Quest Q-Jets under AeroTech.
  D22W: fixed([4, 7, 10], tra + '24mm Quest Single Use/Quest Q-Jet D22-4, 7, 10W.pdf'),
  // AeroTech Motor Data Sheet calls the plugged SKU 051500 E15-PW.
  E15W: fixed([4, 7], upc + '; ' + catalog + '; AeroTech Motor Data Sheet (051500)', true, 'E15-PW'),
  E20W: fixed([4, 7], 'Data Sheets/E20W Promotional Flyer.pdf'),
  E24C: fixed([4, 7, 10], tra + '29mm Model Rocket Single Use/E24-4, 7, 10C.pdf'),
  E26W: fixed([4, 7, 10], tra + '24mm Quest Single Use/Quest Q-Jet E26-4, 7, 10W.pdf'),
  E30T: fixed([4, 7], upc),
  'F20W/L': fixed([4, 7], lms + 'F20W-L LMS Instructions.pdf'),
  F23FJ: fixed([4, 7], upc),
  'F23FJ/L': fixed([4, 7], catalog),
  'F27R/L': fixed([4, 8], lms + 'F27R-L LMS Instructions.pdf'),
  'F42T/L': fixed([4, 8], lms + 'F42T-L LMS Instructions.pdf'),
  F25W: fixed([4, 6, 9], upc),
  F26FJ: fixed([6, 9], catalog),
  F32T: fixed([4, 6, 8], catalog),
  F50T: fixed([4, 6, 9], upc),
  F52C: fixed([5, 8, 12], tra + '29mm Model Rocket Single Use/F52-5, 8, 11C.pdf (designation and nominal delay table)'),
  F67C: fixed([6, 9, 14], tra + '29mm Model Rocket Single Use/F67-6, 9, 14C.pdf'),
  G38FJ: fixed([4, 7], upc),
  G40W: fixed([4, 7, 10], upc),
  G73C: fixed([7, 11, 15], tra + '29mm Model Rocket Single Use/G73-7, 11, 13C.pdf (Manufacturer\'s Designation)'),
  'HP-G75M': fixed([4, 7, 10], releases + 'AeroTech Information Release 3-22-10.pdf'),
  'G77R/L': fixed([4, 7, 10], catalog + '; ' + lms + 'G77R-L LMS Instructions.pdf'),
  'G78G/L': fixed([4, 7, 10], catalog + '; ' + lms + 'G78G-L LMS Instructions.pdf'),
  'G79W/L': fixed([4, 7, 10], catalog + '; ' + lms + 'G79W-L LMS Instructions.pdf'),
  I350R: fixed([10], catalog + '; Instructions/High-Power Single-Use Motor Instructions/I350R Single-Use Instructions.pdf'),
  // The catalogue rows are plugged. The charged certification is a separate documented variant.
  I65W: fixed([], dms + '; Cert Docs/NAR/54mm High Power Single-Use/I65W-P.pdf', true),
  'HP-I65W': fixed([], dms + '; DMS Motor Designs/54mm/I65W-PS.pdf', true, 'I65W-PS'),
  J125W: fixed([], tra + '54mm High Power Single-Use/J125W-P.pdf', true),
  'K1050W-SU': fixed([], tra + '54mm High Power Single-Use/K1050W-P.pdf', true, 'K1050W-P'),
  K250W: fixed([], catalog + '; Instructions/High-Power LMS Loadable Motor Kit Instructions/K250W-P-L Instructions.pdf', true),
};
