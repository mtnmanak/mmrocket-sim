// Catalogue rival census, shared by the hand-run baseline comparison and its tests.
// A key is (maker or makerless, lower-case designation); a request additionally
// specifies diameter and file length. Neither population is a count of flights.
// Reproduce using matcher-sweep.catalogue-run.mjs; its header gives the exact command.
import { resolveMatcherCommit } from './matcher-sweep.revision.mjs';

export function catalogueSweepExitCode(baseline, changedPicks, resolveCommit = resolveMatcherCommit) {
  return changedPicks.length && resolveCommit(baseline) === '43ce77d7dedf4ec55d2372b018d8dd3ee62c4f53' ? 1 : 0;
}

function catalogueLookups(library) {
  const lookups = new Map();
  for (const row of library.MOTOR_DB) {
    for (const designation of [row.commonName, row.designation, library.displayDesignation(row.designation, row.manufacturerAbbrev)]) {
      for (const maker of [row.manufacturerAbbrev, undefined]) {
        for (const diameter of [undefined, row.diameter]) {
          for (const lengthMm of [undefined, ...(Number.isFinite(row.length) && row.length > 0 ? [row.length] : [])]) {
            const key = JSON.stringify([maker, designation.toLowerCase(), diameter, lengthMm]);
            lookups.set(key, { maker, designation, diameter, lengthMm });
          }
        }
      }
    }
  }
  return lookups;
}

export function catalogueRivalCensus(before, after) {
  const lookups = catalogueLookups(after);
  const combined = new Map([...catalogueLookups(before), ...lookups]);
  const keyOf = lookup => JSON.stringify([lookup.maker ?? null, lookup.designation.toLowerCase()]);
  const gained = [], changedPicks = [], scopes = {};
  for (const [key, lookup] of combined) {
    const match = lib => lib.matchDbMotor(lookup.designation, lookup.diameter, lib.MOTOR_DB, lookup.maker,
      undefined, undefined, undefined, lookup.lengthMm === undefined ? {} : { lengthMm: lookup.lengthMm });
    const b = match(before), a = match(after);
    if (b?.motor.motorId !== a?.motor.motorId) changedPicks.push({ lookup, before: b?.motor.motorId ?? null, after: a?.motor.motorId ?? null });
    if (!lookups.has(key)) continue;
    const scope = `${lookup.maker === undefined ? 'makerless' : 'named'}/${lookup.lengthMm === undefined ? 'no-length' : 'with-length'}`;
    const counts = scopes[scope] ??= { lookups: 0, lookupsGainingRivals: 0, keys: new Set() };
    counts.lookups++;
    const added = a?.rivals.filter(r => !b?.rivals.some(old => old.motorId === r.motorId)) ?? [];
    if (added.length) {
      counts.lookupsGainingRivals++;
      counts.keys.add(keyOf(lookup));
      gained.push({ ...lookup, pickedId: a.motor.motorId, hadRivals: !!b?.rivals.length,
        added: added.map(r => ({ id: r.motorId, designation: r.designation })) });
    }
  }
  const keys = [...new Set(gained.map(keyOf))].sort();
  return { catalogueRows: after.MOTOR_DB.length, designationKeys: new Set([...lookups.values()].map(keyOf)).size,
    lookups: lookups.size, keysGainingRivals: keys.length, keys, lookupsGainingRivals: gained.length,
    scopes: Object.fromEntries(Object.entries(scopes).map(([scope, { keys, ...counts }]) => [scope, { ...counts, keysGainingRivals: keys.size }])),
    changedPicks, gained };
}
