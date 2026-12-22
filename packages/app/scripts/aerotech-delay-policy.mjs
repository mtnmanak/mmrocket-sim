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
    A3FJ: 'FJ', B4FJ: 'FJ', D16FJ: 'FJ',
    B6W: 'W', C18W: 'W', D20W: 'W', D22W: 'W', E26W: 'W', E35W: 'W', F41W: 'W',
  },
};

const catalog = 'Data Sheets/2009-2010 AeroTech Product Catalog.pdf (p. 4)';
const matrix = 'AeroTech Master Motor Matrix (12-19-24).xlsx';
export const AEROTECH_MATRIX_LOADABLES = new Set(['G77R/L', 'G78G/L', 'G79W/L']);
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

// Matrix designations mapped to the catalogue's spelling for the same product.
// Keep distinct products apart, especially the RMS and DMS versions.
const matrixPlugged = {
  ...Object.fromEntries([
    'C3.4T', 'D2.3T', 'G8ST', 'G12ST', 'H13ST', 'H14ST', 'G69N', 'G339N', 'H669N',
    'I49N', 'H999N', 'I59WN', 'I1299N', 'I599N', 'J99N', 'J1299N', 'J1799N', 'K2050ST', 'K62N', 'O6000W',
  ].map(model => [model, `${model}-P`])),
  ...Object.fromEntries([
    'K805G', 'K375NW', 'K480W', 'K700W', 'K828FJ', 'K1275R', 'K1050W', 'L1090W', 'K1499N', 'K750ST',
    'K560W', 'K780R', 'K1000T', 'L850W', 'L1150R', 'L1256WS', 'L1390G', 'L1520T', 'L1940X', 'L1040DM',
    'L1170FJ', 'L1365M', 'L1420R', 'L2200G', 'L900DM', 'M1297W', 'M1500G', 'M1780NT', 'M2225WS', 'L1250DM',
    'M650W', 'M1315W', 'M1550R', 'M1850W', 'M685W', 'L875DM', 'M1350W', 'K458W', 'K650T', 'K680R', 'K1999N',
    'L339N', 'L400W', 'L952W', 'L1300R', 'L1500T', 'L2500ST', 'M1075DM', 'M1305M', 'M1419W', 'M1600R',
    'M1845NT', 'M2100G', 'M2400T', 'M4500ST', 'M750W', 'M1800FJ', 'M1939W', 'M2000R', 'M2500T', 'M6000ST',
    'N2000W', 'N2220DM', 'N1000W', 'N3300R', 'M1340W',
  ].map(model => [model, `${model}-PS`])),
  ...Object.fromEntries([
    'D7-RCT', 'E6-RCT', 'E7-RCT', 'E12-RCJ', 'F13-RCT', 'F16-RCJ', 'G12-RCT',
    'I40N-P', 'K76WN-P', 'L2775ST-PS', 'N2700W-PS', 'N4000W-PS', 'N1100W-PS', 'N1975W-PS', 'O5500X-PS',
  ].map(name => [name, name])),
  'HP-H45W': 'H45W-PS',
  'K1800ST-P': 'K1800ST-PS',
  'M2050X-P': 'M2050X-PS',
};

/** @type {Readonly<Record<string, ReturnType<typeof fixed>>>} */
const matrixAndCertificationPolicy = {
  ...Object.fromEntries(Object.entries(matrixPlugged).map(([model, name]) => [model, fixed([], matrix, true, name)])),
  D13W: fixed([4, 7, 10], matrix),
  D24T: fixed([4, 7, 10], matrix),
  D15T: fixed([4, 7], matrix),
  D9W: fixed([4, 7], matrix),
  E11J: fixed([3], matrix),
  E16W: fixed([4, 7], matrix),
  E18W: fixed([4, 7], matrix),
  E23T: fixed([5, 8], matrix),
  E28T: fixed([4, 7], matrix),
  F12J: fixed([3, 5], matrix),
  F22J: fixed([5, 7], matrix),
  F24W: fixed([4, 7], matrix),
  F35W: fixed([5, 8, 11], matrix),
  F39T: fixed([6, 9], matrix),
  F40W: fixed([4, 7, 10], matrix),
  F51NT: fixed([10], matrix),
  F52T: fixed([5, 8, 11], matrix),
  F62FJ: fixed([10], matrix),
  F63R: fixed([10], matrix),
  G33: fixed([5, 7], 'Motor Assembly Drawings/RMS-29-40-120/G33-5J Assembly.pdf; G33-7J Assembly.pdf'),
  G53FJ: fixed([5, 7, 10], matrix),
  G64W: fixed([4, 7, 10], matrix),
  G71R: fixed([4, 7, 10], 'Data Sheets/2009-2010 AeroTech Product Catalog.pdf (p. 7)'),
  G76G: fixed([4, 7, 10], matrix),
  'F23-RCW-SK': fixed([], 'Data Sheets/2009-2010 AeroTech Product Catalog.pdf (p. 7)', true, 'F23-RCW-SK'),
  F30FJ: fixed([4, 6, 8], matrix),
  F44W: fixed([4, 8], matrix),
  F67W: fixed([4, 6, 9], matrix),
  G11ST: fixed([], 'thrustcurve.org (G11ST listing)', true, 'G11-P'),
  // Earlier catalogue snapshots list the same motor as G11.
  G11: fixed([], 'thrustcurve.org (G11ST listing)', true, 'G11-P'),
  G74W: fixed([4, 6, 9], matrix),
  'J550ST-14': fixed([14], tra + 'RMS-54-852/J550ST-14.pdf', true),
  // Per Eric (11 Dec 2026), the matrix's K270W-14A designation for part
  // 112714 is a typo. The product page names it K270W-PS and lists it plugged.
  K270W: {
    ...fixed([], 'https://aerotech-rocketry.com/products/product_b6137b6f-6064-eda8-1d83-7b79461ccd0a', true, 'K270W-PS'),
    checked: '2026-12-11',
  },
  'N3120X-PS': fixed([], tra + '75mm High Power Single Use/N3120W-PS DMS.pdf', true, 'N3120X-PS'),
  // Three out-of-production motors follow their certifications (Eric, 21 Dec 2026, replacing his 11 Dec rulings).
  // Tripoli certified both reloads with a short, a medium and a long delay (S, M and L in the maker's name).
  G101T: { ...fixed([5, 8, 12], 'Tripoli certification letter, 25 July 2001 (G101T-SML, G85-5/8/12)'), checked: '2026-12-21' },
  'J350W-OLD': { ...fixed([6, 10, 14], tra + 'RMS-38-720/J350W (Small Core).pdf (31 December 1998, J350W-SML, J394-6/10/14)'), checked: '2026-12-21' },
  // The single-use E6 is a different product from the plugged E6-RCT reload. NAR withdrew its 2 s delay in July 1998.
  E6: { ...fixed([4, 6, 8], 'NAR certification sheet for the AeroTech E6 (updated 9/98)', true), checked: '2026-12-21' },
};

/** Certified fixed delays for Quest Q-Jets that ThrustCurve previously filed under AeroTech. */
/** @type {Readonly<Record<string, ReturnType<typeof fixed>>>} */
export const QUEST_FIXED_DELAY_POLICY = {
  D22W: fixed([4, 7, 10], tra + '24mm Quest Single Use/Quest Q-Jet D22-4, 7, 10W.pdf'),
  E26W: fixed([4, 7, 10], tra + '24mm Quest Single Use/Quest Q-Jet E26-4, 7, 10W.pdf'),
};

/** Fixed entries already in use before the matrix-based catalogue policy. */
/** @type {Readonly<Record<string, ReturnType<typeof fixed>>>} */
export const LEGACY_AEROTECH_DELAY_POLICY = {
  D10W: fixed([3, 5, 7], catalog),
  D21T: fixed([4, 7], upc),
  ...QUEST_FIXED_DELAY_POLICY,
  // AeroTech Motor Data Sheet calls the plugged SKU 051500 E15-PW.
  E15W: fixed([4, 7], upc + '; ' + catalog + '; AeroTech Motor Data Sheet (051500)', true, 'E15-PW'),
  E20W: fixed([4, 7], 'Data Sheets/E20W Promotional Flyer.pdf'),
  E24C: fixed([4, 7, 10], tra + '29mm Model Rocket Single Use/E24-4, 7, 10C.pdf'),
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

export const AEROTECH_DELAY_POLICY = { ...matrixAndCertificationPolicy, ...LEGACY_AEROTECH_DELAY_POLICY };

// ThrustCurve has one combined SU record. Revisit after the split requested
// of John in the 11 Dec 2026 delay list (Enerjet fixed SKUs and DMS G80T-14A).
export const AEROTECH_G80T_DELAY = {
  fixed: new Map([[7, 'G80-7T'], [10, 'G80-10T'], [13, 'G80-13T']]),
  adjustableName: 'G80T-14A',
  settings: [6, 7, 8, 9, 10, 11, 12, 13, 14],
  source: matrix,
};

// Matrix RMS SKU suffixes give the shipped delay. K270W is factory-plugged.
// RMS-54/426: Eric's ruling, 11 Dec 2026: "all the AT 54/426 motors shipped with
// a 14 second delay, except the I599 which is plugged". The matrix's 10 s Time
// Delay cell for I115W, I117FJ, I170G, I215R and I229T, and the instructions
// index's "I170G-10A", are wrong; their -14A SKU names are right. I599N stays
// plugged-only (matrixPlugged above).
export const AEROTECH_RMS_SHIPPED_DELAYS = new Map([
  ...['G25W', 'G75J', 'H97J', 'H73J', 'H112J', 'I154J', 'I195J'].map(model => /** @type {const} */ ([model, 10])),
  ['J520W', 13],
  ...[
    'HP-G138T', 'F37W', 'F62T', 'G54W', 'G104T', 'G79W', 'G77R', 'H128W', 'H165R', 'H238T',
    'H180W', 'H220T', 'H210R', 'H250G', 'H268R', 'I200W', 'G61W', 'G67R', 'H123W', 'H130W',
    'H148R', 'H242T', 'I161W', 'I180W', 'I218R', 'I245G', 'I357T', 'H170M', 'H178DM', 'H550ST',
    'I211W', 'I225FJ', 'I285R', 'I300T', 'I284W', 'I305FJ', 'I366R', 'I435T', 'I327DM', 'I364FJ',
    'I600R', 'J340M', 'J350W', 'J420R', 'J500G', 'J570W', 'J575FJ', 'J825R', 'J510W',
    'J90W', 'J180T', 'J250FJ', 'J275W', 'J315R', 'J460T',
    'J135W', 'J401FJ', 'J415W', 'J540R', 'J800T', 'K185W', 'K456DM', 'K513FJ', 'K540M', 'K550W',
    'K695R', 'K1103X', 'K1100T', 'K990DM',
    'I115W', 'I117FJ', 'I170G', 'I215R', 'I229T',
  ].map(model => /** @type {const} */ ([model, 14])),
]);
export const AEROTECH_RMS_SHIPPED_DELAY_SOURCE = matrix;

export const AEROTECH_PURCHASE_NAME_MODELS = new Set([
  ...Object.keys(AEROTECH_DELAY_POLICY).filter(model => AEROTECH_DELAY_POLICY[model]?.source === matrix),
  ...AEROTECH_MATRIX_LOADABLES,
  'G33', 'G71R', 'F23-RCW-SK', 'G11', 'G11ST', 'J550ST-14', 'K270W', 'N3120X-PS',
]);

/** @type {Readonly<Record<string, { settings: readonly number[], source: string }>>} */
export const AEROTECH_ADJUSTABLE_DELAY_SETTINGS = {
  'J615ST-20A': {
    settings: [12, 14, 16, 18, 20],
    source: 'AeroTech RMS J615ST-20A Aerospike Rocket Motor Reload Kit New Product Information Release (8/12/22), https://aerotech-rocketry.com/pages/news',
  },
};
