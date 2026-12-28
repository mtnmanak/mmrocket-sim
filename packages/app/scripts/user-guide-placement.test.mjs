import { expect, it } from 'vitest';
import { compileGuide } from '../../../scripts/build-user-guide.mjs';

// Check rendered paragraphs: a nearby unanchored paragraph is not part of an entry.
const html = () => [...compileGuide().ts.matchAll(/"html": (".*")/g)]
  .map((match) => JSON.parse(match[1])).join('\n');

it('RECOVERY-CHARGES-1 and RKT-12-1 describe charge weight, file marks and omitted parts', () => {
  const rendered = html();
  expect.soft(rendered).toContain('a mass override for a part or stage already stands for everything inside it');
  expect.soft(rendered).toContain('valid assignments');
  expect.soft(rendered).toContain('For a charge with an app assignment or a recorded altimeter, each mass object written also keeps the charge type, altimeter and note');
  expect.soft(rendered).toContain('These details survive even when the assignment cannot be written.');
  expect.soft(rendered).toContain('<strong>Print design / flight report…</strong>');
  expect.soft(rendered).toContain('Their weight and drag are not in the flight, unless a measured or stated total weight includes them.');
});

it('round 2 #17 explains 26.11 motor curves at import and hand-loaded exits with nozzle settings', () => {
  const paragraphs = html().split('</p>');
  const newer = paragraphs.findIndex(p => p.includes('<strong>Newer OpenRocket files.</strong>'));
  expect(newer).toBeGreaterThanOrEqual(0);
  expect(paragraphs[newer + 1]).toContain('EX library');
  expect(paragraphs[newer + 1]).toContain('<strong>Remove this imported motor</strong>');
  expect(paragraphs[newer + 2]).toContain('EX library');
  expect(paragraphs[newer + 2]).toMatch(/v0\.263 or earlier.*original 26\.11 file/);
  const exits = paragraphs.find(p => p.includes('Zero or missing per-motor exits'));
  expect(exits).toContain('load a motor by hand');
  expect(exits).toContain('maker and case size');
});

it('Dec21:S5b-1 and Dec21:S5b-2 link to the shipped license files', () => {
  const rendered = html();
  for (const name of ['LICENSE.txt', 'THIRD-PARTY-NOTICES.txt']) {
    expect(rendered).toContain(`href="https://mmrsim.mountainmanrockets.com/${name}"`);
  }
});

it('Dec21:S4a-4 names Auto-align fin sets in the canted plate instructions', () => {
  expect(html().includes('<strong>🧭 Auto-align fin sets</strong> also checks whether a canted plate')).toBe(true);
});

it('Dec21:BX-16 qualifies the ignition default in both places', () => {
  const rendered = html();
  for (const paragraph of [
    rendered.match(/<p>The app has to start somewhere.*?<\/p>/s)?.[0],
    rendered.match(/<p id="glossary-ignition-event-ignition-delay"[^>]*>.*?<\/p>/s)?.[0],
  ]) {
    expect.soft(paragraph).toContain('burnout + 1 s');
    expect.soft(paragraph).toMatch(/mount['’]s own setting.*configuration override/);
  }
  for (const entry of ['black-powder-motor', 'composite-motor', 'ejection-charge', 'hybrid-motor']) {
    const paragraph = rendered.match(new RegExp(`<p id="glossary-${entry}"[^>]*>.*?</p>`, 's'))?.[0];
    expect.soft(paragraph, entry).toMatch(/no ignition setting (?:is )?saved for the mount or configuration/);
  }
});

it('Dec21:S13a-10-3 explains why the two drag curves can overlap', () => {
  const rendered = html();
  for (const paragraph of [
    rendered.match(/<li>The main chart shows the .*?<\/li>/s)?.[0],
    rendered.match(/<p id="glossary-drag-analysis-aerodynamic-sweep"[^>]*>.*?<\/p>/s)?.[0],
  ]) expect.soft(paragraph).toContain('no stage with an exit has an exposed base');
});

it('Dec21:S13a-11-2 explains what a blank nozzle writes in every CDX1 description', () => {
  const rendered = html();
  const automaticExit = '.CDX1 writes the automatic exit for the loaded motors, or 0 (OFF) if there is no automatic exit, with any aerodynamics model.';
  expect(rendered.split(automaticExit)).toHaveLength(4);
});

it('Dec21:S13a-12-2 and Dec21:S13a-13-1 separate tumbling from the large-angle warning', () => {
  const rendered = html();
  for (const paragraph of [
    rendered.match(/<li><strong>Small-angle \/ attached-flow aerodynamics\.<\/strong>.*?<\/li>/s)?.[0],
    rendered.match(/<p id="glossary-stall"[^>]*>.*?<\/p>/s)?.[0],
    rendered.match(/<p id="glossary-tumble-tumbling"[^>]*>.*?<\/p>/s)?.[0],
  ]) {
    expect.soft(paragraph).toMatch(/filtered angle of attack[^.]*above 60°/);
    expect.soft(paragraph).toMatch(/17\.5°[^.]*warning.*Separated stages/);
    expect.soft(paragraph).not.toMatch(/unstable (?:rocket|one).*tumbl/);
  }
  expect(rendered.match(/<p id="glossary-tumble-tumbling"[^>]*>.*?<\/p>/s)?.[0]).toContain('nothing makes lift tumbles at once');
});

it('Dec21:S13a-12-3 names all plugged labels in the motor browser', () => {
  const paragraph = html().match(/<p id="glossary-plugged-motor-p-delay"[^>]*>.*?<\/p>/s)?.[0];
  expect(paragraph).toMatch(/Plugged — no ejection charge.*Custom \(plugged\).*purchase name/);
});

it('Dec21:S13a-15-3 describes the recovery copy during a motor change', () => {
  const paragraph = html().match(/<p>The typed-exit comparison includes motors.*?<\/p>/s)?.[0];
  expect(paragraph).toMatch(/autosave keeps the new motor.*positive exit typed for the previous motor blank.*\.ork.*share link.*\.CDX1/s);
});

it('Dec21:S13a-16-1 explains the motor link notice for an unsold catalogue delay', () => {
  const paragraph = html().match(/<p>An unknown motor loads nothing from the link.*?<\/p>/s)?.[0];
  expect(paragraph).toMatch(/catalogue lists.*sold with.*opening notice.*Custom simulation/);
});

it('Dec21:S13a-16-5 distinguishes the two booster recovery messages', () => {
  const paragraph = html().match(/<p id="glossary-ballistic-descent"[^>]*>.*?<\/p>/s)?.[0];
  expect(paragraph).toMatch(/has NO recovery device.*none is fitted.*recovery device never opened.*device is fitted/);
});

it('Dec21:S13a-17-3 points to the Flight tooltip for the selected adjustable delay', () => {
  const paragraph = html().match(/<p id="glossary-motor-designation-common-name"[^>]*>.*?<\/p>/s)?.[0];
  expect(paragraph).toMatch(/adjustable.*only the motor name.*Flight<\/strong> tooltip.*delay/);
});

it('Dec21:S13a-17-4 uses the same fixed-delay label in the drawing and the strip', () => {
  const paragraph = html().match(/<p id="glossary-schematic-2d"[^>]*>.*?<\/p>/s)?.[0];
  expect(paragraph).toContain('<code>D10-5W</code> as shown in the vitals strip');
});

it('Dec21:S13a-1-2 distinguishes mirror skipping from mixed-ring eligibility', () => {
  const rendered = html();
  const mirrors = rendered.match(/<p><strong>Skip mirror arrangements<\/strong> starts off.*?<\/p>/s)?.[0];
  expect(mirrors).toContain('directly inside the same body tube');
  expect(rendered).toContain('same body tube, inner tube or tube coupler as parent');
});

it('Dec21:S7f-2 explains which catalogue Apply uses for all mounts', () => {
  expect(html().includes('An update that arrives during <strong>Apply</strong> does not change it: every affected mount and configuration gets the catalogue you chose from.')).toBe(true);
});

it('Dec21:S1d-g2 explains dormant fillet density in the fingerprint limits', () => {
  const limits = html().match(/<p><strong>Limits\.<\/strong> Inherited stage exits.*?<\/p>/s)?.[0];
  expect(limits).toContain('Changing fillet material density on fins with a zero fillet radius can change the fingerprint');
});

it('ORK111-EXIT describes nozzle precedence, supported OpenRocket files and the fingerprint limit', () => {
  const rendered = html();
  expect.soft(rendered).toContain('A typed stage exit takes priority.');
  expect.soft(rendered).toContain('From OpenRocket 26.11 onward, a design file can state a nozzle exit for each motor');
  const roundTrip = rendered.match(/<p>Save, share links, flight-data bundles and recovery.*?<\/p>/s)?.[0];
  expect.soft(roundTrip).toContain('The app keeps that motor exit in its own part of the <code>.ork</code> file, which desktop OpenRocket ignores.');
  const limits = rendered.match(/<p><strong>Limits\.<\/strong> Inherited stage exits.*?<\/p>/s)?.[0];
  expect(limits).toContain('A motor exit stated in a design file can change the flight while leaving the fingerprint unchanged.');
});

it('Dec21:S1d-b9 quotes the complete RockSim warning button in bold', () => {
  const save = html().match(/<p>When <strong>Save \.rkt<\/strong> or <strong>Save \.CDX1<\/strong>.*?<\/p>/s)?.[0];
  expect(save).toContain("<strong>⚠ The RockSim file format (.rkt) can't store 3 items from this design. Save as .ork to keep the design in the app’s native format.</strong>");
});

it('names all motor file types in the duplicate embedded ID instructions', () => {
  const paragraph = html().match(/<p>An embedded EX motor with unreadable fields.*?<\/p>/s)?.[0];
  expect(paragraph).toContain('re-import the original <code>.eng</code>, <code>.rse</code> or <code>.txt</code> motor files');
});

it('explains how the app flies a stage .CDX1 leaves out, and the motor above it', () => {
  const paragraph = html().match(/<p>For <code>\.CDX1<\/code>, a blank .*?<\/p>/s)?.[0];
  expect(paragraph).toContain("The app's own flights still include that stage and any motor loaded for flight.");
  expect(paragraph).toContain('the motor above would stay unlit on reopening, and the save note says so.');
});

it('Dec21:BX-15 describes the Rocket filename fallback with room for an export prefix', () => {
  expect(html().match(/Generated filenames for that design[^.]+\./)?.[0])
    .toBe('Generated filenames for that design use <strong>Rocket</strong> as the rocket’s name.');
});

it('S13a-11-8 explains the case-airframe exception in the Solid glossary entry', () => {
  const entry = html().match(/<p id="glossary-solid-filled"[^>]*>.*?<\/p>/)?.[0];
  expect(entry).toContain('Motor browser fit and Scale use the tube’s outside diameter');
  expect(entry).toContain('<strong>Recovery sizing</strong> still treats it as a solid bay');
});

it('S13a-11-8 explains the Estimate exception in the Design overview and Solid glossary', () => {
  const rendered = html();
  const overview = rendered.match(/<p>A motor mount is usually .*?<\/p>/s)?.[0];
  const glossary = rendered.match(/<p id="glossary-solid-filled"[^>]*>.*?<\/p>/)?.[0];
  expect.soft(overview).toContain('With <strong>Sub-minimum: motor case is the airframe</strong> ticked, <strong>⌾ Estimate</strong> uses the tube’s outside diameter to check clearance');
  expect.soft(glossary).toContain('<strong>Sub-minimum: motor case is the airframe</strong> is also ticked. <strong>⌾ Estimate</strong> uses that same diameter to check clearance.');
});

it('W3-r20 distinguishes oversized joints from shoulders that block needed cuts', () => {
  const entry = html().match(/<p>Some parts refuse to split.*?<\/p>/)?.[0];
  expect(entry).toContain('generated joints that make a piece too tall');
  expect(entry).toContain('shoulders or end faces that block the cuts needed to fit');
});

it('S3a-b11 limits the fin template to the three plate-fin types in both instructions and file glossary', () => {
  const rendered = html();
  const instructions = rendered.match(/<p>From [^<]*<strong>📐 Fin template \(1:1\)<\/strong> exports .*?<\/p>/s)?.[0];
  expect.soft(instructions).toContain('a trapezoidal, elliptical or freeform fin set');
  const glossary = rendered.match(/<tr>\s*<td>SVG<\/td>(.*?)<\/tr>/s)?.[1];
  expect(glossary).toContain('on a trapezoidal, elliptical or freeform fin set');
});

it('S13a-11-9 quotes the current no-mass caption in the CG override glossary', () => {
  const glossary = html().match(/<p id="glossary-mass-override-cg-override"[^>]*>(.*?)<\/p>/s)?.[1];
  expect(glossary).toContain('<strong>CG not applied: no mass.</strong>');
});

it('W3-r19 names all three outcomes of the tab fit in the glossary', () => {
  const glossary = html().match(/<p id="glossary-fin-tab-through-the-wall-tab"[^>]*>(.*?)<\/p>/s)?.[1];
  expect(glossary).toContain('<strong>Fit tab to motor tube</strong>');
  expect(glossary).toContain('<strong>Fit tab to inner tube</strong>');
  expect(glossary).toContain('<strong>Fit tab to body wall</strong>');
});

it('S5-12 names the printable STL and the shoulder wall omission in the glossary', () => {
  const glossary = html().match(/<p id="glossary-shoulder-coupler"[^>]*>(.*?)<\/p>/s)?.[1];
  expect(glossary).toContain('<strong>STL for printing</strong> export');
  expect(glossary).toContain('leaves out a shoulder and its cap if the shoulder has no usable wall');
});

it('S3c-5 limits the Fly readout to app flights in both the instructions and glossary', () => {
  const rendered = html();
  const instructions = rendered.match(/<p>On a phone the app opens on <strong>Fly<\/strong>.*?<\/p>/)?.[0];
  const glossary = rendered.match(/<p[^>]*><strong>Fly screen<\/strong>.*?<\/p>/)?.[0];
  expect(instructions).toContain('or the app flight picked in <strong>Saved simulations</strong>');
  expect(glossary).toContain('or those of an app flight you pick in <strong>Saved simulations</strong>');
  for (const entry of [instructions, glossary]) {
    expect(entry).toContain('Imported summaries open in <strong>Results</strong>');
  }
});

it('S2-2 names the header control that checks for an update', () => {
  const updates = html().match(/<p>Automatic reloads also wait.*?<\/p>/)?.[0];
  expect(updates).toContain('the header’s update button (for example, <strong>↻ v0.2NN available — Reload</strong>)');
});

it('S2-3 describes the automatic reload hold during file saves', () => {
  const updates = html().match(/<p>Automatic reloads also wait.*?<\/p>/)?.[0];
  // The hold covers the picker and the write, not preparation before them (Codex W3A r3).
  expect(updates).toContain('while a save dialog is open or the app is writing the chosen file');
  expect(updates).not.toContain('while the app saves a file');
});

it('S3b-14 gives the design-site longitude exception in the coordinate glossary entry', () => {
  const entry = html().match(/<p id="glossary-latitude-longitude"[^>]*>.*?<\/p>/)?.[0];
  expect(entry).toContain('a longitude other than the default −80.6°');
});

it('S2-b6 describes an exact resonance touch in the linked glossary entry', () => {
  const entry = html().match(/<p id="glossary-roll-pitch-resonance"[^>]*>.*?<\/p>/)?.[0];
  expect(entry).toContain('reached or crossed ωn');
});

it('S3c-b10 explains duplicate names once after introducing Export layout', () => {
  const rendered = html();
  const matches = [...rendered.matchAll(/<p>When (?:saved export layouts share a name|layout names match).*?<\/p>/g)];
  expect(matches).toHaveLength(1);
  const intro = rendered.indexOf('<p><strong>Export layout</strong> controls the flight-data');
  expect(intro).toBeGreaterThanOrEqual(0);
  expect(matches[0].index).toBeGreaterThan(intro);
  expect(matches[0][0]).toContain('If those also match, it numbers the matching copies.');
});

it('CR-2 describes both imported formats in the experimental motors instructions', () => {
  const instructions = html().match(/<p>You can <strong>import experimental motors<\/strong>.*?<\/p>/)?.[0] ?? '';
  expect(instructions).toContain('RASP text and RockSim XML can both arrive in a <code>.txt</code> file.');
  expect(instructions).toContain('The picked motor’s details name its format beside its real maker.');
});

it('S10a-g1 describes a late-start step with two different thrust readings', () => {
  const paragraph = html().match(/<p>If the first two readings share a time after zero.*?<\/p>/)?.[0];
  expect(paragraph).toContain('one zero-thrust reading and one nonzero reading');
  expect(paragraph).toContain('the remaining readings are at later times');
  expect(paragraph).toContain('If that initial pair is at time zero, the app drops the zero-thrust reading.');
});

it('S7b-b1 r3 explains which refused mount the pad-mass receipt names', () => {
  const paragraph = html().match(/<p>If the build leaves out an assigned motor,.*?<\/p>/)?.[0];
  expect(paragraph).toContain('If the build accepts the primary motor, the line names any secondary mount whose motor was refused.');
  expect(paragraph).toContain('If the primary motor is refused, Launch stops.');
});

it('S7b-2 describes Launch estimates and Batch blanks in the stability glossary', () => {
  const row = html().match(/<tr><td><code>S<\/code><\/td>.*?<\/tr>/)?.[0];
  expect(row).toContain('When Launch has no usable guide-exit sample');
  expect(row).toContain('New Batch flights leave these values blank');
});

it('BH-5 describes the complete Batch download count in the motor-mount section', () => {
  const paragraph = html().match(/<p>Every mount also takes.*?<\/p>/)?.[0];
  expect(paragraph).toContain('When a Batch row keeps any motor outside the candidate mounts, the downloaded count covers the complete installed loadout.');
});

it('S8-b2 describes measured bore limits for both Batch selectors', () => {
  const rendered = html();
  const owned = rendered.match(/<p><strong>Fly only my motors<\/strong> uses.*?<\/p>/)?.[0];
  const matching = rendered.match(/<p>Choose the mount in the.*?<\/p>/)?.[0];
  expect(owned).toContain('uses the smallest measured bore among the targets, if any');
  expect(owned).toContain('fit each target’s measured bore, where available, and maximum motor length');
  expect(matching).toContain('too wide for a target’s measured bore or too long for its maximum motor length');
});

it('S8-b1 explains zero mass beside the Design stats and keeps the diagnostics introduction', () => {
  const rendered = html();
  const stats = rendered.indexOf('A true-scale side view drawn from the tree.');
  const zeroMass = rendered.indexOf('A design with zero loaded mass');
  expect(stats).toBeGreaterThanOrEqual(0);
  expect(zeroMass).toBeGreaterThan(stats);
  expect(zeroMass).toBeLessThan(rendered.indexOf('<strong>Dimensional rulers</strong>'));
  expect(/Stability diagnostics<\/h3>\s*<p>These are diagnostics/.test(rendered)).toBe(true);
  expect(rendered.includes('Auto-place is also disabled when the loaded mass is zero')).toBe(true);
});

it('W1B describes the recorded Batch setup, run evidence and save outcome', () => {
  const rendered = html();
  for (const phrase of [
    'Only rows saved when the sweep ended have an',
    'Mounts refused at build time are left empty unless selected as targets',
    'A motor set to <strong>Never</strong> or waiting for a lower stage that does not exist stays at its provisional delay',
    'shows a configured stage exit',
    'Saved simulations</strong>, Fly and the optional <strong>Optimal delay</strong> tile name the recorded mounts',
  ]) {
    expect(rendered.includes(phrase), phrase).toBe(true);
  }
});

it('W1B r3 qualifies the Batch loadout and mixed-ring rules in the guide and glossary', () => {
  const rendered = html();
  expect(rendered.includes('inside the cluster that the build accepted')).toBe(true);
  const loadout = rendered.match(/<p[^>]*>Mounts with the same displayed name are numbered.*?<\/p>/s)?.[0];
  const batch = rendered.match(/<p id="glossary-batch-simulation"[^>]*>.*?<\/p>/s)?.[0];
  const cluster = rendered.match(/<p id="glossary-cluster"[^>]*>.*?<\/p>/s)?.[0];
  for (const paragraph of [loadout, batch]) {
    expect(paragraph).toContain('Flown loadout unavailable');
    expect(paragraph).toContain('compact group labels');
  }
  for (const entry of [batch, cluster]) {
    expect(entry).toContain('same body tube, inner tube or tube coupler as parent');
    expect(entry).toContain('to sweep only the ring');
  }
});

it('BH-2 distinguishes recovery charge ownership from stage separation in the Ejection charge entry', () => {
  const entry = html().match(/<p id="glossary-ejection-charge"[^>]*>.*?<\/p>/)?.[0];
  expect(entry).toMatch(/<strong>Motor ejection charge<\/strong>.*same recovery assembly/);
  expect(entry).toMatch(/<strong>This stage.s ejection charge<\/strong>.*motor in that stage/);
});

it('describes the wind level seeds and the pad gust setting separately', () => {
  const rendered = html();
  for (const phrase of [
    'Each level gets its own repeatable turbulence seed',
    'the kernel seeds each level separately',
    'If two levels straddle the pad, the field blends their settings by height',
  ]) expect.soft(rendered.includes(phrase), phrase).toBe(true);
});

it('describes the nominal RK4 step limit and the placement used for rail and wake checks', () => {
  const rendered = html();
  expect.soft([...rendered.matchAll(/nominal RK4 step limit/g)]).toHaveLength(4);
  expect.soft(rendered.match(/<p><strong>If a file asks for a finer step<\/strong>.*?<\/p>/s)?.[0])
    .toContain('sets the nominal RK4 step limit');
  expect.soft(rendered.includes('the longest stride')).toBe(false);
  for (const phrase of [
    'share the parent’s rail check, shroud-wake check and fin snap angles',
    'Changing only <strong>Relative to</strong> keeps the same position',
    'uses 0° until you set an angle',
  ]) expect.soft(rendered.includes(phrase), phrase).toBe(true);
});

it('describes the seated motor and both bulkhead exceptions in the Design overview', () => {
  const overview = html().match(/<p>A motor mount is usually .*?<\/p>/s)?.[0];
  expect.soft(overview).toContain('from the seated motor’s aft face forward to the first obstruction');
  expect.soft(overview).toContain('skipping any with a hole large enough for the motor');
  expect.soft(overview).toContain('skips a bulkhead flush with the mount’s aft rim when the motor seats at or beyond that rim');
});

it('S4b-8 qualifies both between-fin snap references in the camera shroud instructions', () => {
  const rendered = html();
  const angle = rendered.match(/<p><strong>Angle around body<\/strong> places the shroud.*?<\/p>/s)?.[0];
  const wake = rendered.match(/<p><strong>A shroud in front of a fin.*?<\/p>/s)?.[0];
  expect.soft(angle).toContain('appears when a gap is wide enough');
  expect(wake).toContain('When that button is available');
});

it('R2-8 introduces the motor catalogue and browser before explaining its three dates', () => {
  const rendered = html();
  const explanation = rendered.indexOf('The catalogue line reads');
  expect(explanation).toBeGreaterThan(rendered.indexOf('The browser\'s header names the source'));
  expect(rendered.indexOf('The browser\'s header names the source')).toBeGreaterThan(-1);
  for (const phrase of ['Motor data last changed', 'This browser last looked', "since the app's built-in data of"]) {
    expect(rendered.slice(explanation)).toContain(phrase);
  }
  expect(rendered).not.toContain('whether the bundled catalogue is still fresh');
});

it('J4 r4 introduces recovery weight and sizing before their detailed limits', () => {
  const rendered = html();
  const intro = rendered.indexOf('Under the component properties on the right');
  for (const detail of ['Parachutes on the same trigger', 'Chutes set to <strong>Never</strong> are excluded']) {
    expect(rendered.indexOf(detail), detail).toBeGreaterThan(intro);
  }
});

it('J4 r2 keeps section introductions ahead of new limits and export details', () => {
  const rendered = html();
  for (const [intro, detail] of [
    ['Under the component tree on the Design workspace', 'is limited to 1,000 m'],
    ['An interactive 3D model of the rocket', 'Image and SVG export headers list refused'],
    ["The prescribed delays from the motor's label", 'accepts up to 60 s'],
    ['The two CSV buttons at the top of the picker', 'A nonblank numeric cell must contain'],
  ]) {
    expect(rendered.indexOf(intro), intro).toBeGreaterThan(-1);
    expect(rendered.indexOf(detail), detail).toBeGreaterThan(-1);
    expect(rendered.indexOf(intro), intro).toBeLessThan(rendered.indexOf(detail));
  }
});

it('J4 r3 keeps the measured button antecedent and original section introductions', () => {
  const rendered = html();
  expect(rendered.indexOf('Press it and the app inserts')).toBeLessThan(rendered.indexOf('is limited to 1,000 m'));
  for (const [intro, detail] of [
    ['Solid and structural parts pick', 'The original flat 19 mm'],
    ['You can <strong>import experimental motors</strong>', 'Different maker/name pairs are kept separately'],
    ['The app reads and writes several formats.', 'When a desktop OpenRocket file requests'],
  ]) {
    expect(rendered.indexOf(intro), intro).toBeGreaterThan(-1);
    expect(rendered.indexOf(intro), intro).toBeLessThan(rendered.indexOf(detail));
  }
});

it('round 2 puts the RASAero save-note explanation before the Optimum round-trip detail', () => {
  const rendered = html();
  const note = rendered.indexOf('The save note names the parts that reopen at a different roughness.');
  expect(note).toBeGreaterThan(-1);
  expect(note).toBeLessThan(rendered.indexOf('Preset finishes save as these RASAero surfaces'));
});

it('keeps the Mach-Alt import rule inside its anchored glossary entry', () => {
  const entry = html().match(/<p id="glossary-mach-alt-table"[^>]*>(.*?)<\/p>/s)?.[1];
  expect(entry).toContain('each nonblank row must contain exactly two period-decimal numbers');
  expect(entry).toContain('Unreadable or unsupported rows are dropped with a caution');
});

it('keeps flight angle preferences with the existing AoA glossary text', () => {
  const entry = html().match(/<p id="glossary-angle-of-attack-aoa-or"[^>]*>(.*?)<\/p>/s)?.[1];
  expect(entry).toContain('Angle of attack in Flight loads, the flight charts, custom plots and launch-guide-exit report follows');
  expect(entry).toContain('recorded flight data stays in radians');
});

it('W1F r2 describes missed deployments in the aggregate and saved-run indicator', () => {
  const rendered = html();
  const row = rendered.match(/<tr>\s*<td>Safe deployment<\/td>(.*?)<\/tr>/s)?.[1];
  expect(row).toContain('The recovery table\'s <strong>Verdict</strong> grades each device that opened');
  expect(row).toContain('also includes missed deployments');
  const history = rendered.match(/<p id="glossary-saved-run-run-history"[^>]*>(.*?)<\/p>/s)?.[1];
  expect(history).toContain('for a caution-band opening, a missed deployment');
});

it('W1F r3 qualifies the glossary’s passing deployment verdict', () => {
  const glossary = html().match(/<p id="glossary-safe-deployment"[^>]*>(.*?)<\/p>/s)?.[1];
  expect(glossary).toMatch(/Safe deployment reads <strong>✓ yes<\/strong> if every opening passes and no fitted device missed its deployment/);
});

it('S13a-11-7 explains the saved-run Safe grades from independent notes', () => {
  const entry = html().match(/<p id="glossary-saved-run-run-history"[^>]*>.*?<\/p>/s)?.[0];
  expect(entry).toMatch(/<strong>⚠<\/strong>[^.]*a recorded Danger note/);
  expect(entry).toMatch(/<strong>△<\/strong>[^.]*a recorded Caution note/);
  expect(entry).toContain('Open the run to read its notes');
});
it('Dec21:S3a-14, S4b-8 and S7c-b9 describe the live zoom stop, shroud notices and diameter dash', () => {
  const rendered = html();
  expect(rendered).toContain('The camera stops before it enters the rocket.');
  expect(rendered).toContain('zero <strong>Length (along body)</strong>, <strong>Width (across body)</strong> or <strong>Height (off the surface)</strong>');
  expect(rendered).toContain('The side drawing, Fly, Aft and 3D name the part.');
  const glossary = rendered.match(/<p id="glossary-reference-length-lr-reference-diameter"[^>]*>.*?<\/p>/)?.[0];
  expect(glossary).toContain('uses a dash when no body reaches 1 mm');
});
