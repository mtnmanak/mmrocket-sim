/**
 * Corrections to thrustcurve.org motor-catalogue rows, each one sourced.
 *
 * The motor catalogue, src/data/motors.json, is thrustcurve.org's, refreshed
 * weekly by fetch-motor-db.mjs. Two of its rows once carried figures no motor
 * can have, and thrustcurve.org served both unchanged from 2019 (its API gave
 * `updatedOn: 2019-04-17` for each on 2026-10-01). They were the only two rows of
 * 1,156 that the app's own plausibility screen refused (screenEntry in
 * src/services/catalogueOverlay.ts), and motor-catalogue-screen.test.mjs now
 * keeps any other from shipping. Board Tier 1 row 6.
 *
 * A third carried a plausible figure that disagreed with its certification record: the AeroTech K62N, 274 mm long where its
 * certification letter measured 374.25 mm and AeroTech's own drawing makes the
 * case alone 358 mm (thrustcurve.org's `updatedOn: 2023-01-09`). It was found by
 * aerotech-certified.test.mjs, which holds the catalogue to AeroTech's
 * certification letters and keeps any other such row from shipping
 * unremarked. Board Tier 1 row 37.
 *
 * ONE TABLE, FOUR READERS — the rule apply-preset-corrections.mjs set for the
 * parts catalogue, "one list, not two":
 *  - fetch-motor-db.mjs applies it to every refresh before it writes, so
 *    `npm run motors:refresh` and the weekly workflow keep the corrections;
 *  - src/services/catalogueOverlay.ts applies it to the live pull behind "Check
 *    thrustcurve.org", so a live row still carrying the known-bad figure is the
 *    shipped row and not a change, which the screen would otherwise refuse and
 *    report on every check;
 *  - scripts/check-upstream.mjs reads it to watch thrustcurve.org, so the day a
 *    row is fixed there the entry is flagged for retirement (Eric, 2026-08-31:
 *    "maintain vigilance on anything we rely on from third party sources");
 *  - scripts/build-user-guide.mjs phrases the guide's sentence on corrected rows
 *    from it ({{MOTOR_CORRECTIONS}}), so a retired entry leaves the guide too.
 *
 * BROWSER-SAFE, because catalogueOverlay.ts puts it in the app bundle: no
 * imports of any kind (motor-corrections.test.mjs and an ESLint rule hold that),
 * and the app sees it only through motor-corrections.d.mts, kept in step.
 *
 * THE RULE FOR AN ENTRY. A figure is corrected only from the manufacturer's own
 * published data or a certification record, quoted with its URL. thrustcurve.org
 * is where the error is, so it is never a source for its own correction. A field
 * nobody authoritative publishes stays as it is: no "obvious typo" is fixed on a
 * guess, however obvious. And never on one document: a second document (not a
 * second link to the same one) has to STATE the same figure, because a
 * certification letter can be the one that is wrong (the F52C's and H13ST's are
 * undated drafts that AeroTech's own pages and the NAR's list contradict on
 * total impulse: aerotech-certified.test.mjs, KNOWN). A source that states a
 * corrected figure gives it in `states`, as it prints it, and must agree with
 * the correction and rule out the known-bad figure, each to its own last printed
 * digit (the NAR's list keeps whole millimetres, so the K62N's 374.25 mm is its
 * 375). A source that only bounds the figure or explains it is quoted without
 * `states`, and is not the second: the K62N's drawing gives its case alone, a
 * floor under its length.
 * Where the sources disagree, nothing is corrected unless Eric explicitly rules
 * for a source. Two such corrections were reversed on 30 December 2026:
 * the F52C's and H13ST's peaks (74.6 and 50.4 N, Tier 0 row 57) came from the
 * drafts and from product pages that copy them. Tripoli's final letters, dated
 * September 14, 2020, give the listed 64.33 and 43.51 N. A letter without a date
 * is no source. On 30 December 2026 thrustcurve.org had just entered the draft
 * figures at our request, so both motors had an entry with `restores`. On
 * 31 December 2026 thrustcurve.org restored the final figures and both entries
 * retired. An empty table is normal when there are no active corrections.
 * Use `restores` only to put back a figure that we ourselves got wrong upstream.
 * One dated certification letter is enough for that.
 *
 * CONTRACT, as apply-preset-corrections.mjs's: idempotent, and loud on surprise.
 * A row holding the known-bad figure is corrected. A row already holding the
 * corrected figure is left alone: thrustcurve.org has fixed it, and the entry
 * should be retired (fetch-motor-db.mjs logs it, check-upstream.mjs flags it).
 * A THIRD value is reported, and the refresh refuses to write rather than ship
 * either figure unexamined. So does a motor no longer in the catalogue, as
 * apply-preset-corrections.mjs's MISSING ROW does: withdrawing a motor is
 * thrustcurve.org's call, but this table, the guide's sentence and
 * motor-corrections.test.mjs would all go on naming it, and the deploy gate the
 * weekly refresh runs fails on that test. The refresh waits for the entry to be
 * retired (or moved to the motor's new id), and says so before writing anything.
 */
export const MOTOR_CORRECTIONS = [];

/**
 * The row with every known-bad figure it carries corrected, as a copy — or the
 * row itself when nothing applies. Never throws, and leaves a THIRD value alone:
 * that is for the screen and the refresh to judge, not for this to guess at.
 */
export function correctMotorRow(row, corrections = MOTOR_CORRECTIONS) {
  const c = row && corrections.find((entry) => entry.motorId === row.motorId);
  if (!c) return row;
  let out = row;
  for (const [field, { bad, good }] of Object.entries(c.fields)) {
    if (row[field] === bad) {
      if (out === row) out = { ...row };
      out[field] = good;
    }
  }
  return out;
}

/**
 * The table against a whole catalogue: the corrected rows, and what was found.
 * `applied` held the known-bad figure and is corrected; `already` holds the
 * corrected figure (thrustcurve.org fixed it: retire the entry); `unexpected`
 * holds neither (re-examine the entry: a refresh must not write); `missing`
 * names a motor the catalogue no longer has (retire the entry).
 */
export function applyMotorCorrections(motors, corrections = MOTOR_CORRECTIONS) {
  const found = { applied: [], already: [], unexpected: [], missing: [] };
  const present = new Set(motors.map((m) => m.motorId));
  for (const c of corrections) {
    if (!present.has(c.motorId)) found.missing.push(`${c.manufacturer} ${c.designation} (${c.motorId})`);
  }
  const corrected = motors.map((m) => {
    const c = corrections.find((entry) => entry.motorId === m.motorId);
    if (!c) return m;
    for (const [field, { bad, good }] of Object.entries(c.fields)) {
      const at = `${c.manufacturer} ${c.designation} ${field}`;
      if (m[field] === bad) found.applied.push(`${at}: ${bad} -> ${good}`);
      else if (m[field] === good) found.already.push(`${at} = ${good}`);
      else found.unexpected.push(`${at} = ${JSON.stringify(m[field])}, expected the known-bad ${bad} or the corrected ${good}`);
    }
    return correctMotorRow(m, corrections);
  });
  return { motors: corrected, ...found };
}
