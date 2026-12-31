// Shared by the offline bundle, catalogue publisher and browser.
const preferredSource = 'Motor Dashboard curated corrections, 1 Nov 2026';
const preferredReason = 'corrected curve uploaded to thrustcurve.org';

export const PREFERRED_CURVE_FILES = Object.freeze([
  ['5f4294d2000231000000001d', '6ae12ec28f42880002951e10'], // AeroTech D9W (user/RASP)
  ['5f4294d20002310000000251', '6ab402553bbe8a0002268603'], // AeroTech F32T (user/RASP)
  ['5f4294d2000231000000004d', '6b33e3667c84770002855af3'], // AeroTech F62T (user/RockSim)
  ['5f4294d2000231000000006c', '6ab53d3884e29c0002a58672'], // AeroTech G101T (user/RASP)
  ['5f4294d2000231000000006d', '6ab5567a84e29c0002a64fe1'], // AeroTech G104T (user/RockSim)
  ['5f4294d20002310000000230', '682f41400b264d0002aaad78'], // AeroTech G78G/L (user/RASP)
  ['5f4294d2000231000000008e', '6ab556bd84e29c0002a65242'], // AeroTech H220T (user/RockSim)
  ['5f4294d20002310000000090', '6ab556c184e29c0002a65271'], // AeroTech H238T (user/RockSim)
  ['5f4294d20002310000000091', '6ab556c484e29c0002a652a0'], // AeroTech H242T (user/RockSim)
  ['5f4294d2000231000000007a', '67af54a17d466b00024ccea1'], // AeroTech H73J (user/RockSim)
  ['5f4294d2000231000000007c', '6ab556c884e29c0002a652e4'], // AeroTech H97J (user/RockSim)
  ['5f4294d200023100000000ad', '6ab556cc84e29c0002a65326'], // AeroTech I154J (user/RockSim)
  ['5f4294d200023100000000b9', '6ab556d084e29c0002a65379'], // AeroTech I211W (user/RockSim)
  ['5f4294d200023100000000c5', '6ab556d384e29c0002a653cf'], // AeroTech I284W (user/RockSim)
  ['5f4294d200023100000000cb', '6ab5571d84e29c0002a65a6a'], // AeroTech I300T (user/RockSim)
  ['5f4294d200023100000000d3', '6ab5572184e29c0002a65acf'], // AeroTech I357T (user/RockSim)
  ['5f4294d200023100000000da', '6ab5572484e29c0002a65b0d'], // AeroTech I435T (user/RockSim)
  ['5f4294d200023100000000e4', '6ab5572884e29c0002a65b92'], // AeroTech J135W (user/RockSim)
  ['5f4294d2000231000000010e', '6ab5572c84e29c0002a65be8'], // AeroTech J350W-OLD (user/RockSim)
  ['5f4294d2000231000000011a', '6ab5573084e29c0002a65c4c'], // AeroTech J415W (user/RockSim)
  ['5f4294d2000231000000011f', '6ab5573384e29c0002a65c87'], // AeroTech J460T (user/RockSim)
  ['5f4294d20002310000000129', '6ab5573784e29c0002a65cc4'], // AeroTech J800T (user/RockSim)
  ['5f4294d200023100000000df', '6ab5578284e29c0002a65e3a'], // AeroTech J90W (user/RockSim)
  ['5f4294d2000231000000024e', '6ab53ec384e29c0002a58fe4'], // AeroTech K1050W (user/RockSim)
  ['5f4294d20002310000000166', '6ab5578684e29c0002a65e5a'], // AeroTech K1100T (user/RockSim)
  ['5f4294d2000231000000013e', '6ab5578a84e29c0002a65e6e'], // AeroTech K458W (user/RockSim)
  ['5f4294d20002310000000146', '6ab5578d84e29c0002a65e85'], // AeroTech K550W (user/RockSim)
  ['5f4294d20002310000000066', '6ab53eea84e29c0002a590d4'], // Cesaroni 129G79-13A (user/RockSim)
  ['5f4294d20002310000000066', '5f4294d20002e90000000132'], // Cesaroni 129G79-13A (user/RASP)
  ['5f4294d20002310000000143', '5f4294d20002e90000000123'], // Cesaroni 2486K510-P (mfr/RASP)
  ['5f4294d2000231000000017c', '6ab53eed84e29c0002a590f8'], // Cesaroni 2765L730-P (user/RockSim)
  ['5f4294d2000231000000017f', '5f4294d20002e90000000124'], // Cesaroni 3757L800-P (mfr/RASP)
  ['5f4294d2000231000000018a', '6ab5579184e29c0002a65e9d'], // Cesaroni 4815L1090-P (user/RockSim)
  ['5f4294d200023100000000f0', '5f4294d20002e900000008b9'], // Cesaroni 836J210-16A (mfr/RASP)
  ['5f4294d2000231000000006b', '6ab53ef184e29c0002a59127'], // Contrail G100-PVC (user/RockSim)
  ['5f4294d20002310000000070', '6ab53f2784e29c0002a5929c'], // Contrail G130-PVC (user/RockSim)
  ['5f4294d2000231000000008f', '6ab53f2b84e29c0002a592c0'], // Contrail H222-HP (user/RockSim)
  ['5f4294d20002310000000095', '6ab53f2e84e29c0002a592e0'], // Contrail H277-HP (user/RockSim)
  ['5f4294d20002310000000096', '6ab53f3284e29c0002a59305'], // Contrail H300-HP (user/RockSim)
  ['5f4294d20002310000000097', '6ab53f3684e29c0002a59321'], // Contrail H303-PVC (user/RockSim)
  ['5f4294d20002310000000098', '6ab53fd584e29c0002a5a64c'], // Contrail H340-SP (user/RockSim)
  ['5f4294d200023100000000b8', '6ab5405184e29c0002a5bb06'], // Contrail I210-PVC (user/RockSim)
  ['5f4294d200023100000000bc', '6ab5405484e29c0002a5bb22'], // Contrail I221-PVC (user/RockSim)
  ['5f4294d200023100000000ca', '6ab5405884e29c0002a5bb45'], // Contrail I290-SP (user/RockSim)
  ['5f4294d200023100000000de', '6ab5579584e29c0002a65eb2'], // Contrail I747-HP (user/RockSim)
  ['5f4294d200023100000000e9', '6ab5405c84e29c0002a5bb5f'], // Contrail J150-HP (user/RockSim)
  ['5f4294d200023100000000f7', '6ab5579984e29c0002a65ed0'], // Contrail J245-BG (user/RockSim)
  ['5f4294d2000231000000010b', '6ab5405f84e29c0002a5bb8a'], // Contrail J333-HP (user/RockSim)
  ['5f4294d2000231000000010f', '6ab5579c84e29c0002a65ee6'], // Contrail J355-BG (user/RockSim)
  ['5f4294d2000231000000011b', '6ab5406384e29c0002a5bba8'], // Contrail J416-SP (user/RockSim)
  ['5f4294d20002310000000125', '6ab540a484e29c0002a5bcc8'], // Contrail J555-HP (user/RockSim)
  ['5f4294d2000231000000012e', '6ab557e084e29c0002a6603b'], // Contrail K234-BG (user/RockSim)
  ['5f4294d20002310000000134', '6ab540a884e29c0002a5bce5'], // Contrail K265-SP (user/RockSim)
  ['5f4294d20002310000000135', '6ab557e484e29c0002a66052'], // Contrail K300-BS (user/RockSim)
  ['5f4294d20002310000000209', '6ab540ab84e29c0002a5bd03'], // Contrail K543-BS (user/RockSim)
  ['5f4294d2000231000000015c', '6ab540af84e29c0002a5bd28'], // Contrail K777-SP (user/RockSim)
  ['5f4294d2000231000000020a', '6ab540b384e29c0002a5bd52'], // Contrail K888-BM (user/RockSim)
  ['5f4294d20002310000000190', '6ab540b784e29c0002a5bd7b'], // Contrail L1222-SM (user/RockSim)
  ['5f4294d2000231000000020b', '6ab540ba84e29c0002a5bd9c'], // Contrail L1428-SF (user/RockSim)
  ['5f4294d2000231000000016b', '6ab557e784e29c0002a66066'], // Contrail L2525-GF (user/RockSim)
  ['5f4294d2000231000000020c', '6ab540fb84e29c0002a5bff8'], // Contrail M1491-BM (user/RockSim)
  ['5f4294d200023100000001b5', '6ab540ff84e29c0002a5c03e'], // Contrail M2281-BF (user/RockSim)
  ['5f4294d20002310000000198', '6ab5410384e29c0002a5c085'], // Contrail M711-BS (user/RockSim)
  ['5f4294d200023100000000ac', '6ab557ef84e29c0002a6608f'], // Ellis I150 (user/RockSim)
  ['5f4294d200023100000000bf', '6ab557f384e29c0002a660aa'], // Ellis I230 (user/RockSim)
  ['5f4294d200023100000000fc', '6ab557f784e29c0002a660c0'], // Ellis J270 (user/RockSim)
  ['5f4294d20002310000000205', '6ab557eb84e29c0002a6607a'], // Loki I110-LW (user/RockSim)
  ['5f4294d20002310000000241', '6ab5410784e29c0002a5c0c5'], // Roadrunner E25 (user/RockSim)
  ['5f4294d20002310000000241', '6ab5414f84e29c0002a5c534'], // Roadrunner E25 (user/RASP)
  ['5f4294d200023100000001e1', '6ab5415284e29c0002a5c5a2'], // Roadrunner F45 (user/RockSim)
  ['5f4294d200023100000000ab', '6ab5415684e29c0002a5c600'], // SkyR I147 (user/RockSim)
].map(([motorId, simfileId]) => Object.freeze({
  motorId, simfileId,
  reason: simfileId === '6ae12ec28f42880002951e10' ? preferredReason + ' on 27 Oct 2026'
    : simfileId === '6b33e3667c84770002855af3' ? preferredReason + ' on 29 Dec 2026, traced from the kit label' : preferredReason,
  ruledOn: simfileId === '6b33e3667c84770002855af3' ? '2026-12-29' : '2026-11-01',
  source: preferredSource,
})));

// Held from the usual pick pending the curator's explanation. The catalogue
// still publishes the preference, and a saved digest may still name the file.
export const HELD_PREFERRED_CURVE_FILES = Object.freeze([
  Object.freeze({
    motorId: '5f4294d2000231000000012e',
    simfileId: '6ab557e084e29c0002a6603b',
    reason: 'Contrail K234-BG integrates to 1,597 N·s versus 1,656.95 N·s listed',
  }),
  Object.freeze({
    motorId: '5f4294d20002310000000143',
    simfileId: '5f4294d20002e90000000123',
    reason: 'Cesaroni 2486K510-P integrates to 2,428.6 N·s versus 2,486 N·s listed',
  }),
]);

// removedOn: ThrustCurve no longer lists the file, so the motor simply has no published curve. The entry stays,
// because browsers, saved designs and old snapshots can still hold a copy of the wrong curve.
export const QUARANTINED_CURVE_FILES = Object.freeze([Object.freeze({
  motorId: '5f4294d2000231000000038c',
  simfileId: '692f10f500b9e000020f7816',
  reason: "the file holds another motor's data (an I-class HSM 38 400 DIY curve, -72.6 % against the listed 2,170 N s)",
  ruledOn: '2026-12-11',
  removedOn: '2026-12-30',
  source: 'Motor Dashboard curve census, recorded 5 Dec 2026, and Eric’s ruling, 11 Dec 2026',
})]);

export function makeCurveFlightRules(preferred, held, quarantined) {
  const curveKey = (motorId, simfileId) => `${motorId}:${simfileId.toLowerCase()}`;
  const heldKeys = new Set(held.map(({ motorId, simfileId }) => curveKey(motorId, simfileId)));
  const preferredKeys = new Set(preferred.map(({ motorId, simfileId }) => curveKey(motorId, simfileId)));
  const quarantinedIds = new Set(quarantined.map(file => file.simfileId.toLowerCase()));
  const isQuarantinedCurveFile = (simfileId) =>
    typeof simfileId === 'string' && quarantinedIds.has(simfileId.trim().toLowerCase());
  const isPreferredFlightCurve = (motorId, simfileId) => {
    if (typeof simfileId !== 'string' || isQuarantinedCurveFile(simfileId)) return false;
    const key = curveKey(motorId, simfileId);
    return preferredKeys.has(key) && !heldKeys.has(key);
  };
  return { isQuarantinedCurveFile, isPreferredFlightCurve };
}

export const { isQuarantinedCurveFile, isPreferredFlightCurve } =
  makeCurveFlightRules(PREFERRED_CURVE_FILES, HELD_PREFERRED_CURVE_FILES, QUARANTINED_CURVE_FILES);

// A new quarantine for a motor invalidates every older cache entry for it.
export const curveQuarantineVersion = (motorId) => QUARANTINED_CURVE_FILES
  .filter(file => file.motorId === motorId)
  .map(file => file.simfileId)
  .sort()
  .join('.');

/** Does ThrustCurve still publish a file that is withheld for this motor? */
export const withholdsPublishedCurve = (motorId, files = QUARANTINED_CURVE_FILES) =>
  files.some(file => file.motorId === motorId && !file.removedOn);

// Dec21:S1e-b1: an affected motor needs an ID that can be checked against the quarantine.
export const hasTraceableCurveId = (motorId, id) => !curveQuarantineVersion(motorId)
  || (typeof id === 'string' && id.trim() !== '');

const SIMFILE_OBJECT_ID = /^[0-9a-f]{24}$/i;

export function simfileCreatedDate(simfileId) {
  if (typeof simfileId !== 'string' || !SIMFILE_OBJECT_ID.test(simfileId)) return undefined;
  return new Date(Number.parseInt(simfileId.slice(0, 8), 16) * 1000).toISOString().slice(0, 10);
}

export function hasCurveCurationMetadata(file) {
  return (file.preferred === undefined || file.preferred === true)
    && (file.fileCreated === undefined || (typeof file.fileCreated === 'string'
      && file.fileCreated === simfileCreatedDate(file.simfileId)));
}
