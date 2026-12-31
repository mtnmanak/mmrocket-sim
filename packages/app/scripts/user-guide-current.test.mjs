/**
 * The committed packages/app/src/data/userGuide.ts must be exactly what
 * scripts/build-user-guide.mjs compiles from the markdown and the shipped motor
 * data TODAY (audit 2026-09-22, Tests row 526).
 *
 * WHY THE COMMITTED COPY MATTERS when every deploy recompiles it: the deploy runs
 * `npm test` BEFORE `npm run build`, so GuideDialog.test.tsx and anything else
 * that imports GUIDE_SECTIONS test whatever was last committed; and the guide's
 * {{TOKENS}} (motor counts, the catalogue date, the curve shares) are compiled
 * from motors.json and motorCurves.json, which the weekly refresh rewrites. A
 * refresh that committed only the JSON left the repo's guide quoting the
 * previous catalogue until some unrelated build happened to rewrite it. Since
 * 2026-10-01 the nozzle coverage comes from nozzles.json the same way, and that
 * file is rebuilt by hand on one machine, so a rebuild that skips the guide is
 * caught here too.
 *
 * NOT FLAKY BY CONSTRUCTION: the compile is a pure function of four committed
 * files (no clock, no network, no locale beyond the pinned 'en-US'), and the
 * comparison ignores only a Windows checkout's CRLF, which git's autocrlf adds
 * and removes and the generator never writes.
 *
 * The fix when this fails is always the same, and the message says it:
 *   node scripts/build-user-guide.mjs
 */
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  DATA, GuideError, OUT, SRC, compileGuide, motorCorrectionsSentence,
} from '../../../scripts/build-user-guide.mjs';
import { RETIRED_CORRECTIONS } from './motor-corrections.testSupport.mjs';

const committed = () => readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n');

it('describes the simulation-only setting displayed for Launch and Batch results', () => {
  const paragraph = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith('**Saved simulations** shows'));
  expect(paragraph).toContain('Launch and Batch both label a simulation-only setting, for example **F25W (Custom simulation, 7 s)**.');
});

it('Dec21:S7c-1 describes where an excluded RASAero booster is disclosed and saved', () => {
  const paragraph = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith('When a RASAero simulation excludes a booster'));
  expect(paragraph).toContain('**+ New from loaded motors** copies the inactive mark');
  expect(paragraph).toContain('saved-run downloads and print report identify the carried stage');
  expect(paragraph).toContain('downloading a recovery .ork keeps the inactive mark for that configuration');
});

it('Dec21:BX-8 describes why desktop flight time can extend past touchdown', () => {
  const paragraph = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith('**Flight time / time to apogee**'));
  expect(paragraph).toContain("Desktop OpenRocket's total flight time ends at its last recorded time");
});

it('Dec21:S7a-b1 describes group delays for motors that did not ignite in flight', () => {
  const paragraph = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith('- **Group delays (s)**'));
  expect(paragraph).toContain('A motor that did not ignite in flight has `delayS: null` and `ignited: false`.');
});

it('describes both keyboard focus destinations for Show all', () => {
  const paragraph = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith('After you activate **Show all**'));
  expect(paragraph).toContain('the selected tree row, or the rocket row if no component is selected');
});

it('S13a-9-11 distinguishes a delayed start from a running simulation', () => {
  const paragraph = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith('Assign a motor, set conditions'));
  expect(paragraph).toMatch(/A hidden tab may still be waiting for that paint.*Once the simulation is running.*even in a visible tab/);
});

it('S13a-9-7 describes why opening the same desktop design can repeat a direct curve download', () => {
  const paragraph = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith('The app ships every thrust curve'));
  expect(paragraph).toMatch(/added motor.*thrustcurve\.org itself.*curated curves file.*cannot be read/);
  expect(paragraph).toMatch(/caches the samples from the usual source file before any scaling.*selects a different file leaves that cache entry alone.*saved digest names a curve the cache lacks, opening the same design again can repeat the download/);
});

it('describes the different-loading exception, held card and file comparisons', () => {
  const guide = readFileSync(SRC, 'utf8');
  expect(guide).toMatch(/over 3 %[^\n]+propellant mass[^\n]+same direction[^\n]+half to one and a half times[^\n]+unless the listed impulse was confirmed/);
  expect(guide).toMatch(/For a held total the card has no such box: it shows that the curve is flown as filed, with both impulses/);
  expect(guide).toMatch(/When desktop OpenRocket selects the same source file, it flies it unscaled/);
  expect(guide).toMatch(/compares the catalogue source file and the design’s file[^\n]+gives the impulse the app flies/);
  expect(guide).not.toContain('The thrust curve is trusted verbatim');
});

it('S11-11 discloses the conditions on automatic network requests', () => {
  const paragraph = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith('**What needs the network'));
  expect(paragraph).toMatch(/version badge.*new tab.*at most once an hour unless the device clock moves backward/);
  expect(paragraph).toMatch(/separate automatic `version\.json` request.*registration.*reconnect.*return to the page/);
  expect(paragraph).toMatch(/motor catalogue check.*automatically when the app loads online and browser storage is writable/);
});

it('S11-11 also gives the clock-reversal exception in the updates section', () => {
  const paragraph = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith('When a new version ships'));
  expect(paragraph).toMatch(/at most once an hour unless the device clock moves backward/);
});

it('S11-11 identifies the inputs sent by weather and curve requests', () => {
  const paragraph = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith('**What needs the network'));
  expect(paragraph).toMatch(/carry no design file.*curve download request to thrustcurve\.org carries the motor’s catalogue ID/);
  expect(paragraph).toMatch(/sends Open-Meteo .*the place.*with the date and your site altitude/);
});

it('S7c-5 r2 explains when an unquoted decimal comma still fits the CSV header', () => {
  const paragraph = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith('A nonblank numeric cell'));
  expect(paragraph).toMatch(/unquoted decimal comma.*two separate values.*omitted trailing cell/i);
});

it.each(['An unresolved imported motor', 'A RASAero **Parabolic** nose'])(
  'S13a-14-2 r3 documents all three CDX1 launch weight outcomes in %s', start => {
    const paragraph = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith(start));
    expect(paragraph).toMatch(/written launch weight.*includes (?:that|the) motor.*excludes it.*unstated/i);
  },
);

describe('W4Q guide disclosures', () => {
  const markdown = readFileSync(SRC, 'utf8');
  const paragraph = (start) => markdown.split('\n\n').find((text) => text.startsWith(start));

  it('explains the deleted catalogue curve wherever it describes the bundled coverage', () => {
    expect(paragraph('With the airframe drawn')).toContain('curves it has cleared for use');
    const database = paragraph('The app bundles **{{MOTOR_COUNT}} thrustcurve.org motors**');
    expect(database).toContain('{{CURVE_MISSING}} motors without a bundled curve');
    expect(database).toMatch(/RATT K600TR-P has none:.*another motor's data.*has deleted it/);
    expect(paragraph('**What is in the offline copy:')).toContain('bundled thrust curves');
    expect(markdown.match(/RATT K600TR-P/g)).toHaveLength(1);
  });

  it('S13a-1-1 distinguishes the peak-moment cutoff from the lone-burn radius', () => {
    const thrust = paragraph('**Unbalanced thrust** is checked');
    expect(thrust).toMatch(/peak-moment rating.*offset.*below 1 mm/);
    expect(thrust).toMatch(/separate \*\*Caution\*\*.*at least 1 mm from the centreline.*at least 0\.5 s/);
    expect(thrust).toContain('average at least 5 % of the group’s peak combined thrust.');
    const glossary = paragraph('**Asymmetric thrust / unbalanced thrust**');
    expect(glossary).toContain('The peak-moment rating starts at a 1 mm thrust-line offset.');
    expect(glossary).toContain('separate lone-burn Caution');
  });

  it('S13a-1-3 distinguishes an absent curated curve from a failed file read', () => {
    expect(paragraph('The app ships every thrust curve')).toMatch(/added motor.*tries thrustcurve\.org itself if the curated curves file has no usable curve for it or the file cannot be read/);
    const network = paragraph('**What needs the network');
    expect(network).toContain('from thrustcurve.org for an added motor whose curated curves file has no usable curve or cannot be read');
    expect(network).toContain('a shipped motor then says the curves file could not be read, and an added motor goes on to thrustcurve.org)');
    const glossary = paragraph('**Thrust curve**');
    expect(glossary).toContain('one bundled with the app, a catalogue curve fetched from the curated curves file or downloaded from thrustcurve.org, or an `.eng`, `.rse` or `.txt` file of your own');
    expect(glossary).toContain('See *Motors → The database and browser* for how the app finds catalogue curves.');
  });

  it('S13a-3-3 qualifies extension retention and describes the import caution', () => {
    const extensions = paragraph('**Desktop simulation extensions.**');
    expect(extensions).toContain('when each is valid on its own.');
    expect(extensions).toContain('If an inherited namespace prefix makes the extracted XML invalid, the import Caution explains why the extension was omitted.');
    expect(extensions).toContain('An inherited default namespace can be lost on save even when the extension XML is kept.');
    expect(paragraph('Imported `.ork` canopy')).toContain('Direct standalone simulation extensions keep their nested XML when opened and saved.');
  });

  it('S13a-7-4 distinguishes general bumps from hardware that can round-trip on a booster or fin can', () => {
    const bumps = paragraph('RASAero `.CDX1` protuberance entries');
    expect(bumps).toContain('The app writes the general protuberance block only on sustainer body tubes.');
    expect(bumps).toMatch(/rail guides and launch shoes can return to their native\s+hardware fields on a sustainer body tube, booster body or fin-can tube/);
  });

  it('S13a-8-5 documents the distinguishing prefix in a loaded motor label', () => {
    expect(paragraph('**Motor designation / common name**')).toContain('Motor labels keep a distinguishing prefix or suffix when tidying would make motors from the same maker collide.');
    expect(paragraph('**Schematic (2D)**')).toContain('loaded label');
  });

  it('S13a-8-6 bases stage duplication naming on the text in the slot', () => {
    const duplicate = markdown.split('\n').find((line) => line.startsWith('| ⧉ **Duplicate** |'));
    expect(duplicate).toContain("A stage with its position's default name is named for its new position");
    const stages = paragraph('**Duplicating a stage');
    expect(stages).toMatch(/matches its position.s default.*even if you typed that name yourself/);
    expect(stages).toContain('An existing **Booster** below it becomes **Booster 2**');
    expect(stages).toContain('custom-named stage gets *(copy)*');
    // W4Q post-cap: the Duplicate-vs-Paste summary must not deny the stage suffix again.
    expect(paragraph('**Duplicate and Copy + Paste are not the same thing.**')).not.toContain('for everything but a stage');
  });

  it('W4Q post-cap names the vitals Flight item, the same-version update label and the RockSim blank-stage rule', () => {
    expect(markdown).not.toMatch(/vitals strip.s \*\*Motor\*\*/);
    expect(markdown).toContain("in the vitals strip's **Flight** item");
    expect(markdown).toContain("the one the vitals strip's **Flight** item names");
    expect(markdown).toContain('or the downloaded build carries the same number as the one running');
    expect(markdown).toContain('blank stages reopen blank and fly the automatic exit if every motor that can ignite has a usable exit,');
  });

  it('S13a-8-7 qualifies the drawing label by its fit', () => {
    expect(paragraph('A true-scale side view')).toContain('its designation appears if the label fits inside the case at fit scale');
    expect(paragraph('**Schematic (2D)**')).toContain('with its loaded label when it fits inside the case at fit scale');
  });

  it('S13a-10-7 states the Undo exception for answering the file-open motor question', () => {
    expect(paragraph('The app **header**')).toMatch(/(?:^|[.!?] )Undo past an answer to the open-file motor question restores the motors it replaced\./);
  });

  it('S13a-12-4 describes Twr across the whole branch', () => {
    const twr = markdown.split('\n').find((line) => line.startsWith('| `Twr` |'));
    expect(twr).toBe('| `Twr` | Thrust-to-weight ratio at that step, total thrust ÷ (mass × g) on that branch. It reads zero when no motor on the branch is producing thrust. |');
  });

  it('S13a-13-1 distinguishes the imported ignition trigger from the burnout fallback', () => {
    const rocksim = markdown.split('\n').find((line) => line.startsWith('| **.rkt**'));
    expect(rocksim).toMatch(/card shows \*\*Lower stage ejection charge \+ delay\*\* and the file.s upper-stage delay/);
    expect(rocksim).toContain('a 6 s lower-stage ejection delay and a 2 s upper-stage timer show 2 s after the charge.');
    expect(rocksim).toContain('With that trigger, entering 8 s would light the upper motor 6 s later than the file specifies.');
    expect(rocksim).toMatch(/unresolved.*burnout.*configuration’s own import note/);
  });

  it('S13a-13-4 explains automatic tour startup and replay from a shared design', () => {
    const quickStart = paragraph('The starter design is a complete');
    expect(quickStart).toMatch(/first visit.*directly.*browser storage.*\*\*seven-step tour\*\*/);
    expect(quickStart).toContain(' A shared-design link skips the automatic tour. ');
    expect(quickStart).toContain('replay the tour any time with the **⟲ Tour** button');
    expect(quickStart).toContain('re-arms the tour for your next direct visit with browser storage available.');
  });

  it('S13a-13-4 qualifies automatic startup and re-arming in Preferences', () => {
    const preferences = paragraph('Open **Preferences** to switch');
    expect(preferences).toContain('the seven-step interface tour starts on your first visit when you open the app directly and browser storage is available.');
    expect(preferences).toContain('Setting it back to **On** re-arms it for the next time you open the app directly with browser storage available.');
  });

  it('OWNER-1 credits measurements and uses source-neutral wording for automatic nozzle exits', () => {
    expect(paragraph('When **Nozzle exit diameter** is blank')).toMatch(/measured.*source.*note/);
    expect(paragraph('**Nozzle exit diameter** —')).toMatch(/exit the app looks up.*published by the maker, listed by Tripoli Motor Testing or measured/);
    expect(paragraph('Mixed batches work on one inner tube')).toContain('Other mixed rows use the automatic equivalent exit when');
    expect(markdown).not.toMatch(/published (?:nozzle lookup|exits? (?:areas|across|used to divide)|equivalent|figure when the two differ)/);
  });

  it('OWNER-1 gives the conditions for the typed-exit comparison and button', () => {
    const savedValue = markdown.split('\n').find((line) => line.startsWith('- **A value in a file is not overwritten on open.**'));
    const matchedPair = paragraph('**So the exit diameter and the thrust curve are a matched pair.**');
    const comparison = 'The app shows both numbers and offers a button to return to automatic when a positive typed exit differs by more than 0.05 mm from the equivalent exit of all installed motors, including any that cannot ignite.';
    const unavailable = 'If any installed motor has no known exit, the comparison is unavailable.';
    expect(savedValue).toContain(comparison);
    expect(matchedPair).toContain(comparison);
    expect(savedValue).toContain(unavailable);
    expect(matchedPair).toContain(unavailable);
    expect(paragraph('The typed-exit comparison includes')).toContain('the field can still show the comparison if every installed motor has a known exit');
    expect(paragraph('**Equivalent nozzle exit diameter**')).toContain('compares a positive typed exit with the equivalent exit of all installed motors when the difference exceeds 0.05 mm and every installed exit is known.');
  });

  it('OWNER-1 scopes automatic exits to the motors that can ignite', () => {
    expect(paragraph('`A_exit` is the area')).toContain('when blank, the complete equivalent of the usable exits of the motors that can ignite.');
    const exports = markdown.split('\n').find((line) => line.startsWith('- **Exports.** Saving an `.ork` here'));
    const rocksim = markdown.split('\n').find((line) => line.startsWith('| **.rkt**'));
    const automatic = 'stage reopens blank and uses the automatic exit if every motor that can ignite has a usable exit';
    expect(exports).toContain(automatic);
    expect(rocksim).toContain(automatic);
  });

  it('OWNER-1 describes when Undo shows the cleared nozzle note', () => {
    expect(paragraph('**Where Undo stops.**')).toContain('If it clears a typed value and no automatic exit is available, a note says what the cleared value belonged to.');
  });
});

it('S13a-10-3 distinguishes source motor CG from captured CG in the guide', () => {
  const markdown = readFileSync(SRC, 'utf8');
  const overview = markdown.split('\n').find(line => line.startsWith('The caveat worth repeating about'));
  expect(overview).toContain('A valid EX snapshot embedded in an .ork keeps its captured CG.');
  for (const start of ["At every step the kernel computes", "A motor is a table of measured samples"]) {
    const paragraph = markdown.split('\n').find(line => line.startsWith(start));
    expect(paragraph).toContain('captured CG');
  }
  const glossary = markdown.split('\n').find(line => line.startsWith('**Center of gravity, CG**'));
  expect(glossary).toContain('When converting motor-file data, the app uses the case midpoint unless');
  expect(glossary).toContain('A valid EX snapshot embedded in an `.ork` keeps its captured CG.');
  // W4L post-cap: the Motors section no longer states the midpoint as universal.
  const motors = markdown.split('\n').find(line => line.includes('A motor converted from a thrustcurve.org or RASP file has its CG at half its length'));
  expect(motors).toContain('an EX motor restored from a `.ork` archive keeps the CG captured with it');
  expect(markdown).not.toContain("A motor's CG sits at half its length");
  expect(markdown).toContain('retained per-point masses (discarded duplicate slots are ignored)');
});

it('S13a-9-9 describes the whole-file motor limit and continued scanning', () => {
  const paragraph = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith('You can **import experimental motors**'));
  expect(paragraph).toMatch(/10,000 parsed motors.*skips the whole file.*keeps checking later files/);
  expect(paragraph).not.toContain('stops an import at its ten-thousandth motor');
});

it('S13a-14-4 and ENG-NOMAKER-1 describe RASP header boundaries and makerless motors', () => {
  const lines = readFileSync(SRC, 'utf8').split('\n');
  for (const start of ['You can **import experimental motors**', '| **.eng** (RASP motor file)']) {
    const entry = lines.find(line => line.startsWith(start));
    expect(entry).toMatch(/two decimal numbers.*seven or more fields start a new header: the motor before it ends there, even if that header is invalid, and the app then skips and names only the invalid one/);
    expect(entry).toContain('An `.eng` from OpenMotor can leave the maker out when the size, delays and masses are readable; that motor appears as EX.');
    expect(entry).toContain('A file whose first such line is prose rather than a header is refused as not RASP.');
    expect(entry).toContain('Unrecognized delay values give no prescribed delay.');
  }
});

it('S1d-b6 explains why snapping a time step just below the minimum can be silent', () => {
  const paragraph = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith('**Leave it blank and you get 0.05 s**'));
  expect(paragraph).toContain('shows a caution unless the difference is just numerical rounding');
});

it('S11-b7 explains the bounded ThrustCurve pause across reconnects', () => {
  const paragraph = readFileSync(SRC, 'utf8').split('\n').find(line => line.includes('Reconnecting clears a pause for connection failures.'));
  expect(paragraph).toContain('The app limits a wait requested by thrustcurve.org to 1–60 minutes. This pause survives reconnecting');
});

it('W3C r2 names both gust estimate buttons in the weather guide', () => {
  const paragraph = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith('A forecast does not give'));
  expect(paragraph).toContain('**Estimate from forecast gust**');
  expect(paragraph).toContain('**Estimate from reanalysis gust**');
  expect(paragraph).not.toContain('**Estimate**');
});

it('W3C r3 tells readers that selecting a replaced Recent copy triggers the refresh', () => {
  const paragraph = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith('**Recent…**'));
  expect(paragraph).toMatch(/If you select a row whose copy another tab replaced[^.]*, the list refreshes/);
});

it('S4b-2 documents omission notes in all three drawing views', () => {
  const paragraph = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith('Validation in the fin editor stops'));
  expect(paragraph).toMatch(/omitted from the side, aft and 3D views.*All three views, the panel and the export notices flag the omission/);
});

it('S4b-b5 qualifies the flat-print fallback in the STL file format row', () => {
  const stl = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith('| **.stl**'));
  expect(stl).toContain('When the outline yields a printable solid');
  expect(stl).toContain('The app also refuses a fin STL if two regions would touch only at an edge.');
});

it('S11-g5 documents navigation refresh cooldowns and local motor imports offline', () => {
  const markdown = readFileSync(SRC, 'utf8');
  const network = markdown.split('**What needs the network, and what you see without it.**')[1].split('\n\n')[0];
  expect(network).toMatch(/site navigation band.*browser storage.*five minutes after a successful refresh or one minute after a failed one\./);
  expect(network).not.toContain('on every page load');
  const curves = markdown.split('**The {{CURVE_MISSING}} catalogued motors')[1].split('\n\n')[0];
  expect(curves).toMatch(/download.*before you leave.*import.*offline/i);
});

it('S11-g5 describes the analytics requests separately from the navigation cooldown', () => {
  const network = readFileSync(SRC, 'utf8').split('**What needs the network, and what you see without it.**')[1].split('\n\n')[0];
  expect(network).toMatch(/failed one\. Cloudflare.s hosting adds two \*\*Cloudflare Web Analytics\*\* requests/);
});

it('S4b-5 qualifies the assumed bore in the STL and DXF guide', () => {
  const coupler = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith('For tubes held inside a coupler'));
  expect(coupler).toMatch(/neither radius available, an off-axis or clustered mount inside a coupler still blocks export/);
});

it('S5-11 tells readers to save a separate copy before removing an excluded booster', () => {
  const markdown = readFileSync(SRC, 'utf8');
  for (const start of ['A RASAero **Parabolic** nose', 'RASAero launch lugs open']) {
    const paragraph = markdown.split('\n').find(line => line.startsWith(start));
    expect(paragraph).toMatch(/save a separate copy of the design before deleting that stage/i);
    expect(paragraph).toContain('removes it from every flight configuration');
  }
});

it('S3b-b3 gives the printed imported deployment speed its recorded-source label', () => {
  const paragraph = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith('An imported app summary that records the first opening'));
  expect(paragraph).toContain('**Stored deployment speed (basis and device unknown)**');
  expect(paragraph).toContain('**Stored first-opening airspeed**');
});

it.each([
  ['S13a-2-4', 'Cardboard marked as the default when there is no usable positive fillet density'],
  ['S7d-g1', 'deployment, serial-stage separation and parallel-stage separation altitudes in the parts list'],
])('%s describes the printed Parts rows', (_id, wording) => {
  const paragraph = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith('Choose **Print design / flight report…**'));
  expect(paragraph).toContain(wording);
});

it('S2-b1 explains the file-motor exception to diameter-class fit', () => {
  const markdown = readFileSync(SRC, 'utf8');
  const fit = markdown.split('## Diameter-class fit (adapter-down)')[1].split('## Delays')[0];
  expect(fit).toContain('The browser excludes wider motors from ordinary catalogue choices.');
  expect(fit).toContain('**file motor**');
  expect(fit).toContain('See **Files, Units, and Offline Use**');
});

it('S3a-b2 r4 explains retyping the rounded rail-button minimum', () => {
  const height = readFileSync(SRC, 'utf8').split("A rail button's **Total height**")[1].split('\n\n')[0];
  expect(height).toContain('Retyping the rounded minimum shown in your chosen unit keeps the exact 4 mm height');
});

it('S3a-b2 r3 distinguishes refused rail-button typing from the restore clamp', () => {
  const markdown = readFileSync(SRC, 'utf8');
  const height = markdown.split("A rail button's **Total height**")[1].split('\n\n')[0];
  expect(height).toContain('Typing a smaller value is refused');
  expect(height).toContain('Restoring a smaller saved value raises it to that minimum');
  expect(height).not.toContain('Typing or restoring a smaller value raises it');
  const glossary = markdown.split('**Rail button dimensions**')[1].split('\n\n')[0];
  expect(glossary).toContain('A saved total height below 4 mm is raised to 4 mm when restored');
  expect(glossary).toContain('typing below the minimum is refused');
  expect(glossary).not.toContain('the drawing still uses the stored dimensions');
});

it('S7b-2 guide qualifies full-stage formulas and explains typed shares', () => {
  const markdown = readFileSync(SRC, 'utf8');
  expect(markdown).toContain('This full-stage formula applies while every motor burns');
  expect(markdown).toContain('While every motor burns, the kernel subtracts up to the full nozzle-exit area from the stage’s exposed aft-most base');
  expect(markdown).toContain('The full stage exit area applies only while all motors burn');
  expect(markdown).toContain('A typed stage area is divided among all installed motor copies by their usable exit areas');
  expect(markdown).toContain('including motors that never light; if any exit is unknown');
  expect(markdown).toContain("switching to a configuration with other motors clears it to automatic");
  expect(markdown).toContain("each pod's credit need not follow its own motor's burning state");
  expect(markdown).toContain('**CD power-on**, which assumes every motor burns');
  expect(markdown).not.toContain('A stage gets its whole summed area whenever any motor burns');
});

it('explains following suggestions consistently in both file guidance sections', () => {
  const markdown = readFileSync(SRC, 'utf8');
  const where = markdown.split('**Where the file goes.**')[1].split('\n\n')[0];
  expect(where).toContain('current rocket name when the filename follows it');
  expect(where).toContain("When an opened filename still matches the rocket's name, its own spelling is offered");
  expect(where).toContain('A file named differently from its rocket keeps its own stem');
  expect(where).toContain('even after saving it again');
  // The rule's own paragraph: "Where the file goes" above also names **Save .ork offers**.
  const rule = markdown.split('\n\n**Save .ork offers** ')[1].split('\n\n')[0];
  expect(rule).toContain("current file's own spelling, including spaces, punctuation and non-ASCII characters, even after saving it again");
  expect(rule).toContain('Renaming back before the next save restores that spelling');
  expect(rule).toContain('matching uses that original name');
  expect(rule).toContain('matches neither the written nor the file-safe rocket name');
  expect(rule).toContain('Older app saves without a recorded following rule keep their saved file name');
  expect(rule).toContain("default name (New_Rocket or My_Rocket), which follows the rocket's name");
  expect(rule).toContain('A file with no rocket name of its own keeps its disk name');
  const newer = markdown.split('**Newer OpenRocket files.**')[1].split('\n\n')[0];
  expect(newer).toContain('automatic shroud-line and shock-cord lengths into fixed numbers');
  expect(newer).toContain("three times the rocket's length (measured along the main body");
  expect(markdown.match(/Opening an OpenRocket 26\.11 file turns automatic/g)).toHaveLength(1);
  expect(markdown).not.toContain('active core body length');
  const header = markdown.split('\n\nThe header shows')[1].split('\n\n')[0];
  expect(header).toContain('current suggestion');
  expect(header).toContain('in parentheses');
  expect(markdown).not.toContain('The header says **Save offers**');
});

it('refuses inherited curve-source names instead of undercounting source shares', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guide-source-'));
  try {
    for (const file of ['motors.json', 'nozzles.json']) copyFileSync(join(DATA, file), join(dir, file));
    const curves = JSON.parse(readFileSync(join(DATA, 'motorCurves.json'), 'utf8'));
    const file = Object.values(curves.curves).find((list) => list.length)[0];
    for (const source of ['constructor', '__proto__', 'toString']) {
      file.source = source;
      writeFileSync(join(dir, 'motorCurves.json'), JSON.stringify(curves));
      expect(() => compileGuide({ dataDir: dir })).toThrow(`source "${source}"`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('file-saving and Saved simulation glossary explain tagged historical imports consistently', () => {
  const markdown = readFileSync(SRC, 'utf8');
  const fileSection = markdown.split('**Flight results travel too.**')[1].split('**Where the file goes.**')[0];
  const glossary = markdown.split('| Saved simulation |')[1].split('\n')[0];
  expect(fileSection).toContain('marked historical (`outdated`)');
  expect(fileSection).toContain('file association survives edits and session restore');
  expect(fileSection).toContain('results from other opened files are never used as this fallback');
  expect(fileSection).toContain('reopening does not duplicate');
  expect(fileSection).toContain('those remain unknown');
  expect(fileSection).toContain('Ground-hit speed stays');
  expect(glossary).toContain('appends recognised tagged summaries into free spaces');
  expect(glossary).toContain('preferring a matching app flight over an imported historical summary');
  expect(markdown).not.toContain('puts nothing into');
  expect(glossary).not.toContain('leaves it untouched');
});

describe('glossary anchors', () => {
  const markdown = '<a id="glossary"></a>\n## Glossary\n\n### A–F\n\n**Alpha (A)** — One.\n\n**Fin** — Two.\n\n**Flutter** — Three.\n\n## Table\nNotes.\n\n**Bold prose** without an entry separator.\n';
  it('generates stable entry anchors and first-entry letter links, with disabled absent letters', () => {
    const { ts } = compileGuide({ markdown });
    const html = JSON.parse(ts.match(/"html": (".*")/)[1]);
    expect(html).toContain('<p id="glossary-alpha-a" tabindex="-1"><strong>Alpha (A)</strong>');
    expect(html).toContain('<a href="#glossary-fin" aria-label="Glossary: F">F</a>');
    expect(html).not.toContain('href="#glossary-flutter"');
    expect(html).toContain('<span aria-disabled="true">B</span>');
    expect(html).not.toContain('glossary-table');
    expect(html).not.toContain('glossary-bold-prose');
    expect(compileGuide({ markdown: markdown.replace('**Fin**', '**Beta** — New.\n\n**Fin**') }).ts).toContain('glossary-fin');
    const other = compileGuide({ markdown: markdown.replace('id="glossary"', 'id="other"') }).ts;
    expect(other).not.toContain('guide-letters');
    expect(other).not.toContain('glossary-fin');
  });
  it('refuses empty and colliding glossary ids', () => {
    expect(() => compileGuide({ markdown: markdown.replace('Flutter', 'Fin!') })).toThrow(/duplicate glossary anchor/);
    expect(() => compileGuide({ markdown: markdown.replace('Flutter', '?!') })).toThrow(/empty or duplicate glossary anchor/);
    expect(() => compileGuide({ markdown: '<a id="glossary"></a>\n## Glossary\n' })).toThrow(/has no content/);
  });
});

describe('bare-figure check', () => {
  // A section needs its anchor; the current value of a count token is read back
  // through the compiler itself.
  const doc = (body) => `<a id="s"></a>\n## S\n\n${body}`;
  const tokenValue = (key) => {
    const { ts } = compileGuide({ markdown: doc(`X{{${key}}}Y`) });
    return JSON.parse(ts.match(/"html": (".*")/)[1]).match(/X([\d,]+)Y/)[1];
  };
  it('reads a figure glued to a letter as a designation, and still refuses the bare count', () => {
    const n = tokenValue('CURVE_MISSING');
    expect(() => compileGuide({ markdown: doc(`A makerless G${n} loads the other maker's motor.`) })).not.toThrow();
    expect(() => compileGuide({ markdown: doc(`${n} have no published curve.`) })).toThrow(/typed by hand/);
  });
  it('reads a figure in a list that ends in a unit as that unit (the 7 December 2026 refresh failure)', () => {
    for (const key of ['CURVE_MISSING', 'CURVE_MISSING_OOP']) {
      const n = tokenValue(key);
      expect(() => compileGuide({ markdown: doc(`Casings: 6, 13, ${n}, 75/76, 98 mm and up.`) })).not.toThrow();
      expect(() => compileGuide({ markdown: doc(`Other diameters: 10.5, ${n} and 161 mm among them.`) })).not.toThrow();
      expect(() => compileGuide({ markdown: doc(`Sizes 29, ${n} or 38 mm.`) })).not.toThrow();
      // Still a count: a list with no unit at its end, and a figure followed by a word.
      expect(() => compileGuide({ markdown: doc(`${n}, 12 and 40 have no published curve.`) })).toThrow(/typed by hand/);
      expect(() => compileGuide({ markdown: doc(`${n} motors, 29 mm and up, have no curve.`) })).toThrow(/typed by hand/);
    }
  });
});

it('J23N r4 explains CDX1 automatic-mode loss and the drag curve sentence', () => {
  const md = readFileSync(SRC, 'utf8');
  expect(md).toContain('preserves typed serial-stage exits and explicit 0 (OFF) for the sustainer and each booster that carries an exported RASAero engine');
  expect(md.match(/the sustainer and each booster that carries an exported RASAero engine/g)).toHaveLength(3);
  expect(md.split('A booster without an exported engine loses its nozzle exit and reopens as 0 (OFF).')).toHaveLength(4);
  expect(md).toMatch(/automatic motor-following is lost on reopen/i);
  expect(md).toContain('or 0 (OFF) if there is no automatic exit, with any aerodynamics model');
  expect(md).not.toContain('reopening may independently fill');
  expect(md).not.toContain(') and a dashed **power-on** curve appears:');
  expect(md).toContain('If you re-import an EX motor with a different nozzle while it stays mounted, its automatic exit can change after save and reopen or in a headless flight.');
  expect(md).toContain('Re-importing a library entry does not change a typed stage exit.');
});

it('W2I r2 describes the CDX1 burnout timer fallback for an exported motor', () => {
  const md = readFileSync(SRC, 'utf8');
  expect(md.includes('An exported motor set to ignite on burnout reopens at launch with no delay if the file has no lower engine.')).toBe(true);
});

it('W2I r4 explains which motors supply recovery ignition and separation triggers', () => {
  const entry = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith('**Recovery mass / recovery weight**'));
  expect(entry).toContain('**Automatic** uses launch for the bottom core stage and strap-ons, and lower-stage ejection for other core stages.');
  expect(entry).toContain('A fixed plugged motor supplies no charge. A motor set to **Auto** delay can supply a charge even if its stored delay is plugged.');
  expect(entry).toContain('For these three triggers, the motor must be in the separating stage.');
  expect(entry).toContain('Upper-stage ignition separation uses the motor ignition of the previous stage in the simulator’s stage numbering, which can be a strap-on between two core stages.');
  expect(entry).toContain('If that strap-on has no motor that can ignite, the estimate keeps the lower core stage attached.');
});

it('W2-a links Undo and Redo of an opened motor choice to the staging notice', () => {
  const entry = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith('For a staged RockSim file,'));
  expect(entry).toContain('Undo and Redo restore the staging lines in **Notices** along with the motors and ignition settings.');
});

it('S1d-3 explains what Dismiss remembers when browser storage refuses it', () => {
  const entry = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith('If the browser’s saved history is unreadable,'));
  expect(entry).toContain('If browser storage cannot save the dismissal, the app remembers it in this tab until you reload.');
});

it('S4b-b1 includes canted fins in the tube bore clearance rule', () => {
  const entry = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith('RockSim imports first check'));
  expect(entry).toContain('A fin can pass through a tube fin’s bore, even with cant, if the whole plate clears the wall.');
});

describe('the committed userGuide.ts is current', () => {
  it('matches a fresh compile of user-guide.md and the shipped motor data, byte for byte', () => {
    const { ts } = compileGuide();
    // Not toBe(): a 50 kB string diff is unreadable, and the remedy is one command.
    if (ts !== committed()) {
      expect.fail('packages/app/src/data/userGuide.ts is stale: it is not what user-guide.md and the '
        + 'shipped motors.json / motorCurves.json / nozzles.json compile to. Run `node scripts/build-user-guide.mjs` '
        + 'and commit the result.');
    }
    expect(ts).toBe(committed());
  });

  it('is a pure function of its inputs: two compiles agree', () => {
    expect(compileGuide().ts).toBe(compileGuide().ts);
  });

  it('is recompiled by `npm run motors:refresh`, after both data files it quotes', () => {
    // Every "run `npm run motors:refresh`" remedy in the repo (check-upstream,
    // motor-db-age.test.mjs, motor-diff-summary) is a hand-run refresh. If the
    // script wrote only the JSON, committing its output as told would fail the
    // first test in this file on the deploy. The weekly workflow spells out the
    // same commands to add --full-out; deploy-workflow.test.mjs guards drift.
    const pkg = JSON.parse(readFileSync(join(DATA, '..', '..', '..', '..', 'package.json'), 'utf8'));
    const steps = pkg.scripts['motors:refresh'].split('&&').map((s) => s.trim());
    expect(steps).toEqual([
      'node packages/app/scripts/fetch-motor-db.mjs',
      'node packages/app/scripts/fetch-motor-curves.mjs',
      'node scripts/build-user-guide.mjs',
    ]);
  });
});

describe('the check can see what it exists to see', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guide-current-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('a catalogue refresh without a recompile reads as stale', () => {
    // The refresh stamps a new `generated` date into motors.json; the guide
    // prints it as {{MOTOR_DB_DATE}}. Nothing else changes, and that alone
    // must be enough to make the committed file stale.
    copyFileSync(join(DATA, 'motorCurves.json'), join(dir, 'motorCurves.json'));
    copyFileSync(join(DATA, 'nozzles.json'), join(dir, 'nozzles.json'));
    const motors = JSON.parse(readFileSync(join(DATA, 'motors.json'), 'utf8'));
    const refreshed = motors.generated === '2099-01-04' ? '2099-01-05' : '2099-01-04';
    writeFileSync(join(dir, 'motors.json'), JSON.stringify({ ...motors, generated: refreshed }));
    const { ts } = compileGuide({ dataDir: dir });
    expect(ts).not.toBe(committed());
    expect(ts).toContain(refreshed === '2099-01-04' ? '4 January 2099' : '5 January 2099');
  });

  it('an edited markdown without a recompile reads as stale', () => {
    const md = readFileSync(SRC, 'utf8').replace(/\r\n/g, '\n');
    const at = md.indexOf('\n## ', md.indexOf('<a id='));
    const edited = `${md.slice(0, at + 1)}## ${md.slice(at + 4).replace(/\n/, ' (edited)\n')}`;
    expect(compileGuide({ markdown: edited }).ts).not.toBe(committed());
  });

  it('refuses unsupported markdown by THROWING, so importing it never exits the test runner', () => {
    const md = readFileSync(SRC, 'utf8').replace(/\r\n/g, '\n');
    const bad = md.replace(/\n## /, '\n<div>raw html</div>\n\n## ');
    expect(() => compileGuide({ markdown: bad })).toThrow(GuideError);
    expect(() => compileGuide({ markdown: bad })).toThrow(/^build-user-guide: .*\n {2}at packages\/app\/user-guide\.md:\d+$/);
  });
});

/**
 * THE NOZZLE DATABASE'S FIGURES (board Tier 1 row 17). The guide's nozzle
 * section quoted counts out of nozzles.json by hand, and they went stale the way
 * the motor counts did: v0.133 fixed "278 motors you can load" to 279 and left
 * "221 of AeroTech's 272" one clause away, so the paragraph's own parts summed
 * to 275. Coverage now comes from the file at build time; the figures the prose
 * writes in words come with names and reasons no token can carry, so they are
 * checked against the file instead, and a rebuild that moves one fails the guide
 * build until the sentence is rewritten.
 */
const shippedNozzles = () => JSON.parse(readFileSync(join(DATA, 'nozzles.json'), 'utf8'));
const coverageSum = (db, maker, key) => Object.values(db.coverage.byManufacturer[maker].byCasingDiameterMm)
  .reduce((s, e) => s + e[key], 0);
/** Every section's html, joined: a sentence can be in any of them. */
const allHtml = (ts) => [...ts.matchAll(/"html": (".*")/g)].map((m) => JSON.parse(m[1])).join('\n');

describe('the nozzle database figures the guide quotes', () => {
  const doc = (body) => `<a id="s"></a>\n## S\n\n${body}`;

  it("compiles Loki's coverage from the file's own per-casing counts", () => {
    const db = shippedNozzles();
    const { ts } = compileGuide({ markdown: doc('X{{NOZZLE_LOKI_WITH_EXIT}}Y{{NOZZLE_LOKI_IN_PRODUCTION}}Z') });
    expect(allHtml(ts)).toContain(`X${coverageSum(db, 'Loki', 'withExitDiameter')}Y${coverageSum(db, 'Loki', 'inProduction')}Z`);
  });

  it('refuses a coverage figure typed by hand, whatever the number', () => {
    expect(() => compileGuide({ markdown: doc('Loki: 54 of their 58 in production.') })).toThrow(/hand-typed nozzle coverage/);
    expect(() => compileGuide({ markdown: doc("AeroTech: 222 of AeroTech's 272 motors in production.") }))
      .toThrow(/hand-typed nozzle coverage/);
    // A count of something else that happens to say "of the" is not coverage.
    expect(() => compileGuide({ markdown: doc('30 of the 72 hours had a gust.') })).not.toThrow();
  });

  it('gives a coverage figure the coverage message even when its number is also a catalogue token', () => {
    // 7 December 2026: the refresh made CURVE_MISSING_OOP 54, and "Loki: 54 of their 58 in production." got the
    // bare-token message instead. Build the collision from the shipped data, so it holds whatever the counts are.
    const shown = (token) => allHtml(compileGuide({ markdown: doc(`X{{${token}}}Y`) }).ts).match(/X(.*?)Y/)[1];
    for (const token of ['MOTOR_COUNT', 'CURVE_MISSING', 'CURVE_MISSING_OOP']) {
      const n = shown(token);
      const said = `Loki: **${n}** of their ${n}9 in production.`;
      expect(() => compileGuide({ markdown: doc(said) }), said).toThrow(/hand-typed nozzle coverage/);
    }
  });

  it('refuses it in the shapes the guide writes it: bold, hyphenated, with or without "their"', () => {
    for (const said of [
      'Loki: **54** of their 58 in production.', // the bold the old guide used
      "Together that is **221** of AeroTech's 272 in production.",
      '222 of their 272 in-production motors have an exit.',
      'Loki: 54 of 58 in production.',
      'Loki: 54 out of their 58 in production.',
      "54 of Loki Research's 58 motors in production.",
      '222 of the 272 AeroTech motors in production.',
      '*54* of their *58* in production.',
    ]) {
      expect(() => compileGuide({ markdown: doc(said) }), said).toThrow(/hand-typed nozzle coverage/);
    }
  });

  it('refuses a catalogue count in bold as it does in plain text', () => {
    // A stale figure, so no token's current value can be what catches it.
    expect(() => compileGuide({ markdown: doc('The app bundles 1,129 motors.') })).toThrow(/hand-typed catalogue count/);
    expect(() => compileGuide({ markdown: doc('The app bundles **1,129** motors.') })).toThrow(/hand-typed catalogue count/);
    expect(() => compileGuide({ markdown: doc('**1,129 bundled** motors.') })).toThrow(/hand-typed catalogue count/);
  });

  it('is stated in the shipped guide, every figure the build checks, so no check is vacuous', () => {
    const md = readFileSync(SRC, 'utf8');
    expect(md).toContain('{{NOZZLE_LOKI_WITH_EXIT}} of Loki Research\'s {{NOZZLE_LOKI_IN_PRODUCTION}} motors in production');
    expect(md).toMatch(/\b[A-Za-z]+ AeroTech motors have two published nozzles\b/);
    expect(md).toMatch(/K1100T's two options differ by \d+ % in area/);
    expect(md).toMatch(/\d*\.\d+″ against the standard \d*\.\d+″ is \d+ % more area, and against the \d*\.\d+″ band it is \d+ %/);
  });
});

describe('a nozzle-database rebuild the guide has not caught up with', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guide-nozzles-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  copyFileSync(join(DATA, 'motors.json'), join(dir, 'motors.json'));
  copyFileSync(join(DATA, 'motorCurves.json'), join(dir, 'motorCurves.json'));
  /** The shipped nozzles.json with one edit, as a data directory to compile against. */
  const rebuilt = (edit) => {
    const db = shippedNozzles();
    edit(db);
    writeFileSync(join(dir, 'nozzles.json'), JSON.stringify(db));
    return dir;
  };
  const row = (db, designation) => db.motors.find((m) => m.designation === designation);
  const loki = (db, mm) => db.coverage.byManufacturer.Loki.byCasingDiameterMm[mm];

  it('reads as stale when the coverage it quotes moves', () => {
    // A new in-production 38 mm Loki motor with a measured exit counts toward
    // coverage even though the manufacturer publishes no exit for it.
    const { ts } = compileGuide({
      dataDir: rebuilt((db) => {
        const e = loki(db, '38');
        e.inProduction += 1; e.withNozzleRow += 1; e.withExitDiameter += 1;
        db.motors.push({ motorId: 'fixture-loki-measured', manufacturer: 'Loki', designation: 'Fixture measured motor',
          casingDiameterMm: 38, exitSource: 'measured', exitDiameterIn: 1 });
      }),
    });
    expect(ts).not.toBe(committed());
    const db = shippedNozzles();
    const html = allHtml(ts).split('\n').filter(line => line.includes('Nozzle exit diameter')
      || line.includes('The number follows the motor') || line.includes('A value in a file is not overwritten')).join('\n');
    expect(html).toContain(`The app has an exit diameter for ${coverageSum(db, 'Loki', 'withExitDiameter') + 1} of Loki Research's `
      + `${coverageSum(db, 'Loki', 'inProduction') + 1} motors in production.`);
    expect(html).toContain('The next flight uses automatic nozzle lookup for the firing motors.');
    expect(html).toContain('The app shows both numbers and offers a button to return to automatic');
    expect(html).toContain('If any installed motor has no known exit, the comparison is unavailable.');
  });

  it('refuses to compile when the two-nozzle or K1100T figures move', () => {
    const fewer = rebuilt((db) => { delete row(db, 'K550W-L').exitAmbiguous; });
    expect(() => compileGuide({ dataDir: fewer })).toThrow(/AeroTech motors have two published nozzles.*eight/);
    const altered = rebuilt((db) => { row(db, 'K1100T-L').alternatives[0].exitDiameterIn = 1.0; });
    expect(() => compileGuide({ dataDir: altered })).toThrow(/K1100T.*56 %/);
  });

  it('S5b-b6 checks a second nozzle claim on the same line or a later one', () => {
    const source = readFileSync(SRC, 'utf8');
    const claim = /K1100T's two options differ by \d+ % in area/;
    for (const separator of ['. ', '\n\n']) {
      const markdown = source.replace(claim, `$&${separator}K1100T's two options differ by 1 % in area`);
      expect(() => compileGuide({ markdown })).toThrow(/K1100T.*1 % in area/);
    }
    const markdown = source.replace(claim, "$&\n\nK1100T's two options differ by 1 % in area.\n\nK1100T's two options differ by 2 % in area.");
    const [, one, two] = markdown.split('\n').flatMap((line, i) => claim.test(line) ? [i + 1] : []);
    expect(() => compileGuide({ markdown })).toThrow(new RegExp(`1 % in area[^\n]*\n  at packages/app/user-guide.md:${one}\n.*2 % in area[^\n]*\n  at packages/app/user-guide.md:${two}`));
  });

  it("refuses to compile when Loki's 76 mm bands or their machined-out exit move", () => {
    const loki76 = (db) => db.motors.filter((m) => m.manufacturer === 'Loki' && m.casingDiameterMm === 76);
    // A rebuild that reads the 76/3600 band as 1.550 in: the guide's 1.500 and its 78 % go stale together.
    const band = rebuilt((db) => { for (const r of loki76(db)) if (r.exitDiameterIn === 1.5) r.exitDiameterIn = 1.55; });
    expect(() => compileGuide({ dataDir: band })).toThrow(/76 mm Loki exits are 1\.818 and 1\.55 in/);
    // A third band: the sentence names two.
    const third = rebuilt((db) => { row(db, 'M3464LB').exitDiameterIn = 1.9; });
    expect(() => compileGuide({ dataDir: third })).toThrow(/76 mm Loki exits are 1\.9, 1\.818 and 1\.5 in/);
    // Loki machine their 76 mm exits out further.
    const further = rebuilt((db) => {
      for (const r of loki76(db)) r.customExitNote = r.customExitNote.replace('out to 2.0 in', 'out to 2.1 in');
    });
    expect(() => compileGuide({ dataDir: further })).toThrow(/machined out to 2\.0″; nozzles\.json's 76 mm Loki rows say 2\.1 in/);
  });

  it('S5b-b6 catches a compact percent and a repeated Loki band in the guide', () => {
    const source = readFileSync(SRC, 'utf8');
    const duplicate = source.replace(/K1100T's two options differ by \d+ % in area/,
      "$&\n\nK1100T's two options differ by 1% in area.");
    expect.soft(() => compileGuide({ markdown: duplicate })).toThrow(/K1100T.*1 % in area/);
    const repeatedBand = source.replace(/against the \d+\.\d+″ band it is \d+ %/, 'against the 1.818″ band it is 21 %');
    expect.soft(() => compileGuide({ markdown: repeatedBand })).toThrow(/76 mm Loki exits/);
  });

  it('refuses to compile when the 76 mm percentages are not the areas of their own diameters', () => {
    const md = readFileSync(SRC, 'utf8');
    expect(md).toContain('1.818″ is 21 % more area');
    // 21 % is the area; the diameter is 10 % wider, the shape v0.133's note got wrong.
    expect(() => compileGuide({ markdown: md.replace('1.818″ is 21 % more area', '1.818″ is 10 % more area') }))
      .toThrow(/against 1\.818″ says 10 %; the area grows 21 %/);
    expect(() => compileGuide({ markdown: md.replace('1.500″ band it is 78 %', '1.500″ band it is 33 %') }))
      .toThrow(/against 1\.500″ says 33 %; the area grows 78 %/);
  });

  it('compiles the shipped file unchanged, so each refusal above is the edit and not the copy', () => {
    expect(compileGuide({ dataDir: rebuilt(() => {}) }).ts).toBe(compileGuide().ts);
  });
});

/**
 * THE CATALOGUE ROWS THE APP CORRECTS (board Tier 1 rows 6 and 37). The guide
 * describes corrections whenever the table holds entries. A retired correction
 * leaves the guide as well, and a correction to an unfamiliar field stops the build.
 */
describe('the motor-catalogue corrections the guide states', () => {
  const motors = JSON.parse(readFileSync(join(DATA, 'motors.json'), 'utf8')).motors;
  const n = (v) => v.toLocaleString('en-US');

  it('names every corrected figure and its upstream value when compiling the guide with corrections', () => {
    expect(readFileSync(SRC, 'utf8')).toContain('{{MOTOR_CORRECTIONS}}');
    const html = allHtml(compileGuide({ corrections: RETIRED_CORRECTIONS }).ts);
    const correctionSentence = `In the corrected catalogue, ${motorCorrectionsSentence(RETIRED_CORRECTIONS, motors)}.`;
    expect(html.includes(correctionSentence), 'the generated clauses complete the guide sentence').toBe(true);
    expect(html).toContain('fly it. The app applies corrections');
    expect(html).toContain('The catalogue check keeps those corrections. When a motor');
    for (const c of RETIRED_CORRECTIONS) {
      for (const { bad, good } of Object.values(c.fields)) {
        expect(html).toMatch(new RegExp(`${c.manufacturer} ${c.designation}[^;.]*\\b${n(good).replace('.', '\\.')} [^;]*thrustcurve\\.org lists ${n(bad)}\\b`));
      }
    }
  });

  it('is phrased from the table, field by field, and refuses a field it has no words for', () => {
    const [c] = RETIRED_CORRECTIONS;
    expect(motorCorrectionsSentence([c], motors)).toMatch(new RegExp(`^the ${c.manufacturer} ${c.designation} `));
    const unworded = { ...c, fields: { avgThrustN: { bad: 1, good: 2 } } };
    expect(() => motorCorrectionsSentence([unworded], motors)).toThrow(/no wording for .*avgThrustN/);
    expect(motorCorrectionsSentence([], motors)).toBe('');
  });

  it('joins several corrections with semicolons, since each carries its own comma', () => {
    const first = motorCorrectionsSentence(RETIRED_CORRECTIONS.slice(0, 1), motors);
    const last = motorCorrectionsSentence(RETIRED_CORRECTIONS.slice(-1), motors);
    const all = motorCorrectionsSentence(RETIRED_CORRECTIONS, motors);
    expect(all.startsWith(`${first}; `)).toBe(true);
    expect(all.endsWith(`; and ${last}`)).toBe(true);
  });

  it('omits the whole correction passage when the table is empty', () => {
    const html = allHtml(compileGuide({ corrections: [] }).ts);
    expect(html.includes('fly it. When a motor'), 'the surrounding sentences should read together').toBe(true);
    expect(/The app applies corrections to the thrustcurve\.org catalogue|In the corrected catalogue|The catalogue check keeps those corrections/.test(html),
      'the correction passage should be absent').toBe(false);
  });
});
it('Dec21:S1b-6 documents the exact RockSim every-delay sentinel in both places', () => {
  const lines = readFileSync(SRC, 'utf8').split('\n');
  const rkt = lines.find(line => line.startsWith('| **.rkt** (RockSim)'));
  expect(rkt).toContain('a finite negative delay other than exactly −1');
  expect(rkt).toContain('run (exactly −1)');
  expect(lines.find(line => line.startsWith('**Negative motor ejection delays.**'))).toContain('exactly −1 means every delay.');
});

it('W4N distinguishes the RockSim card delay from the time after burnout', () => {
  const row = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith('| **.rkt** (RockSim)'));
  expect(row).toContain('Ignition occurs 8 s after lower-stage burnout.');
});

it('W4N r3 documents which RockSim saves include recovery overrides', () => {
  const row = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith('| **.rkt** (RockSim)'));
  expect(row).toContain('Their overrides are omitted when the save writes no motor records');
  expect(row).toContain('unsupported setting stops the save when it would be written');
  expect(row).toContain('motor records, including unresolved references');
  expect(row).toContain('the active recovery settings as one RockSim simulation');
});

it.each(['**Flight configuration** —', '| `.rkt` |', '**Files and older autosaves.**', 'The app writes recovery '])('W4N r3 limits saved active recovery settings to RockSim saves writing motor records (%s)', prefix => {
  const line = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith(prefix));
  expect(line).toMatch(/motor records, including unresolved references.*active recovery settings/i);
});

it('W4N r3 explains the nozzle correction and the thrust stand reference', () => {
  const nozzle = readFileSync(SRC, 'utf8').split('## Nozzle exit diameter: power-on drag and pressure thrust')[1]?.split('\n## ')[0];
  expect(nozzle).toContain('at the test stand’s ambient pressure');
  expect(nozzle).toContain('raises thrust below standard sea-level pressure and lowers it above');
});

it('W4N describes the signed pressure-thrust adjustment in the walkthrough', () => {
  const guide = readFileSync(SRC, 'utf8');
  const intro = guide.split('\n').find(line => line.startsWith('**Pressure thrust:'));
  const consequences = guide.split('\n').find(line => line.startsWith('`A_exit` is the area'));
  expect(intro).toContain('adjusts thrust by multiplying the exit area by the difference between the reference and ambient pressures');
  expect(consequences).toContain('higher below 101,325 Pa, lower above it and unchanged at exactly 101,325 Pa');
  expect(guide).toContain('the correction is zero when ambient pressure equals the 101,325 Pa reference');
  expect(guide).not.toContain('the **Thrust** plot sits above');
});

it.each(['Each separated booster has its own', '**Recovery mass / recovery weight** —'])('W4N requires a booster landing for its recovery weight (%s)', prefix => {
  const line = readFileSync(SRC, 'utf8').split('\n').find(line => line.startsWith(prefix));
  expect(line).toMatch(/recorded ground contact.*\babort/);
});

it('W4N names the sustainer scope for the deployment scalar and drogue tile', () => {
  const guide = readFileSync(SRC, 'utf8').split('\n');
  expect(guide.find(line => line.startsWith('**Deployment velocity / opening speed**'))).toContain('first device on the sustainer branch');
  expect(guide.find(line => line.startsWith('**Drogue**'))).toContain('on the sustainer branch just before the final recovery group opens');
});
