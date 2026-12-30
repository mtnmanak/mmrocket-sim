/**
 * Corrections to thrustcurve.org motor-catalogue rows, each one sourced.
 *
 * The motor catalogue, src/data/motors.json, is thrustcurve.org's, refreshed
 * weekly by fetch-motor-db.mjs. Two of its rows carry figures no motor can have,
 * and thrustcurve.org has served both unchanged since 2019 (its API gave
 * `updatedOn: 2019-04-17` for each on 2026-10-01). They were the only two rows of
 * 1,156 that the app's own plausibility screen refuses (screenEntry in
 * src/services/catalogueOverlay.ts), and motor-catalogue-screen.test.mjs now
 * keeps any other from shipping. Board Tier 1 row 6.
 *
 * A third carries a figure a motor can have, just not this one, which no
 * plausibility screen can see: the AeroTech K62N, 274 mm long where its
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
 * for a source. Two such corrections were wrong and are gone since 2026-12-30:
 * the F52C's and H13ST's peaks (74.6 and 50.4 N, Tier 0 row 57) came from the
 * drafts and from product pages that copy them. Tripoli's final letters, dated
 * September 14, 2020, give the listed 64.33 and 43.51 N. A letter without a date
 * is no source. On 30 December 2026 thrustcurve.org had just entered the draft
 * figures at our request, so both motors have an entry with `restores`: it puts
 * back a figure that we ourselves got wrong upstream, and one dated certification
 * letter is enough for that. No other entry may use it.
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
export const MOTOR_CORRECTIONS = [
  {
    motorId: '5f5e57811e865c0004c955d8',
    manufacturer: 'AeroTech',
    designation: 'F52C',
    fields: { maxThrustN: { bad: 74.57, good: 64.33 } },
    restores: 'On 30 December 2026 thrustcurve.org entered 74.57 N because we had asked for it, from an undated draft of the '
      + 'letter. This puts back what it listed before. Retire the entry when thrustcurve.org has done the same.',
    why: 'Tripoli\'s final certification letter, dated September 14, 2020, gives 64.33 N. Every thrust figure in the draft '
      + 'is 1.159 times the final one. The flown samples are unchanged.',
    sources: [
      {
        by: 'Tripoli Motor Testing Division, certification letter F52C, dated September 14, 2020, signed Alan C. Whitmore',
        url: 'https://www.thrustcurve.org/motors/cert/6b22bb214a5c9f5ec110b810/F52C_cert_letter.pdf',
        says: 'Total Impulse 66.20 N.s; Max Impulse 64.33 N; Average Impulse 52.65 N',
        states: { maxThrustN: '64.33' },
        read: '2026-12-30',
      },
    ],
  },
  {
    motorId: '5f5e58171e865c0004c955f8',
    manufacturer: 'AeroTech',
    designation: 'H13ST',
    fields: { maxThrustN: { bad: 50.42, good: 43.51 } },
    restores: 'On 30 December 2026 thrustcurve.org entered 50.42 N because we had asked for it, from an undated draft of the '
      + 'letter. This puts back what it listed before. Retire the entry when thrustcurve.org has done the same.',
    why: 'Tripoli\'s final certification letter, dated September 14, 2020, gives 43.51 N. Every thrust figure in the draft '
      + 'is 1.159 times the final one. The flown samples are unchanged.',
    sources: [
      {
        by: 'Tripoli Motor Testing Division, certification letter H13ST, dated September 14, 2020, signed Alan C. Whitmore',
        url: 'https://www.thrustcurve.org/motors/cert/6b22bb224a5c9f5ec110b816/H13ST_cert_letter.pdf',
        says: 'Total Impulse 211.19 N.s; Max Impulse 43.51 N; Average Impulse 13.89 N',
        states: { maxThrustN: '43.51' },
        read: '2026-12-30',
      },
    ],
  },
];

const BY_ID = new Map(MOTOR_CORRECTIONS.map((c) => [c.motorId, c]));

/**
 * The row with every known-bad figure it carries corrected, as a copy — or the
 * row itself when nothing applies. Never throws, and leaves a THIRD value alone:
 * that is for the screen and the refresh to judge, not for this to guess at.
 */
export function correctMotorRow(row) {
  const c = row ? BY_ID.get(row.motorId) : undefined;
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
export function applyMotorCorrections(motors) {
  const found = { applied: [], already: [], unexpected: [], missing: [] };
  const present = new Set(motors.map((m) => m.motorId));
  for (const c of MOTOR_CORRECTIONS) {
    if (!present.has(c.motorId)) found.missing.push(`${c.manufacturer} ${c.designation} (${c.motorId})`);
  }
  const corrected = motors.map((m) => {
    const c = BY_ID.get(m.motorId);
    if (!c) return m;
    for (const [field, { bad, good }] of Object.entries(c.fields)) {
      const at = `${c.manufacturer} ${c.designation} ${field}`;
      if (m[field] === bad) found.applied.push(`${at}: ${bad} -> ${good}`);
      else if (m[field] === good) found.already.push(`${at} = ${good}`);
      else found.unexpected.push(`${at} = ${JSON.stringify(m[field])}, expected the known-bad ${bad} or the corrected ${good}`);
    }
    return correctMotorRow(m);
  });
  return { motors: corrected, ...found };
}
