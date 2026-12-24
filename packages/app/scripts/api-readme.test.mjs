import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// Keep these public claims consistent with the Worker's summary and flight options.
// Runtime route tests cover the behavior; these catch stale prose surviving a rewrite.
const readme = readFileSync(new URL('../../api/README.md', import.meta.url), 'utf8');
const readmeLines = readme.split('\n');

it('Dec21:S13a-16-1 describes the catalogue-only delay accepted by the motor-link reader', () => {
  const mount = readmeLines.find(line => line.startsWith('`launchMount` names')) ?? '';
  expect(mount).toMatch(/catalogue lists for that motor.*can be drilled to.*fixed-delay motor.*Custom simulation/);
});

it('describes recorded ignition and its no-events fallback rather than installed motors', () => {
  expect(readme).not.toContain('installed motors with counts');
  expect(readme).not.toContain('The motor list uses post-projection ignition');
  expect(readme).toMatch(/recorded `IGNITION` event/);
  expect(readme).toContain('If no mount has recorded ignition');
  expect(readme).toContain('knownUnlitIgnition');
});

it('documents the Auto Mach probe, API flight controls and dry model selection', () => {
  expect(readme).not.toContain('The Worker runs no Mach probes.');
  expect(readme).toMatch(/0\.05 s minimum[^.]*reported flight, Auto delay probes and the Auto aerodynamics Mach probe/);
  expect(readme).toContain('The Auto aerodynamics Mach probe is capped at the lesser of its usual duration and the flight-time limit.');
  expect(readme).toMatch(/very short stored Maximum flight time, Auto in the app can stay on Kbf[^.]*switch to Supersonic/);
  expect(readme).toContain('`/describe?aero=auto` starts a fresh Auto session and uses Kbf for its dry figures.');
  expect(readme).toContain('Use `/describe?aero=supersonic` for the Supersonic statics');
  expect(readme).toContain('The optional `aero` parameter selects the aerodynamic model.');
  expect(readme).not.toContain('no thrustcurve.org calls or caller options');
  expect(readme).toContain('The API charges a single per-key work or refusal bucket per request.');
});

it('describes summary airspeed grading and the legacy recovery-opening fallback', () => {
  expect(readme).toMatch(/Summary series include local sound speed \(`Vs`\)[^.]*graded on airspeed/);
  expect(readme).toContain('risk of damage to the recovery gear or airframe');
  expect(readme).toContain('Older results without usable Mach and sound-speed samples retain the ground-speed fallback');
  expect(readme).toMatch(/29 November 2026.*four files.*26–34 MiB/);
  expect(readme).toContain('The CPU timings in that run overlapped other tests.');
  expect(readme).toMatch(/idle-laptop rerun on the v0\.222 production bundle measured 31\.7 s of local Node CPU.*33\.1 s on v0\.221/);
  expect(readme).not.toContain('must be repeated before the next API deploy');
});

it('describes the limits of the rate, disconnect and upload policies', () => {
  expect(readme).toMatch(/approximate.*20.*per 60 seconds.*per Cloudflare location/);
  expect(readme).toMatch(/binding denies.*429.*Retry-After: 60/);
  expect(readme).toMatch(/disconnect.*up to 30 seconds.*settle/);
  expect(readme).toContain('A job can still be canceled by the platform before its promise settles.');
  expect(readme).toMatch(/If the reader reaches its deadline while the request is still active, [^.]*408 `BODY_TIMEOUT`/);
  expect(readme).toMatch(/fixed \*\*Maximum flight time\*\* of 1,200 s/);
  const timing = readmeLines.find(line => line.startsWith('Clients must allow more than 300 s')) ?? '';
  expect(timing).toMatch(/After a client timeout or disconnect, admitted work may still be running under `ctx\.waitUntil`/);
});

it('distinguishes omitted flight samples from branches retained for import diagnostics', () => {
  expect(readme).toMatch(/ordinary.*stored samples.*`extension`.*`parsererror`/);
  expect(readme).toMatch(/A nested extension can produce an `I02\.nested-dropped` note, and a literal `parsererror` makes the import fail/);
  expect(readme).not.toContain('No importer reads below `<flightdata>`');
});

it('documents the retained branches in both SAX gate comments', () => {
  const parser = readFileSync(new URL('../src/services/xmlParseJs.ts', import.meta.url), 'utf8');
  expect(parser).toMatch(/`omitOrkSamples` the gate[^*]*(?:\* [^*]*)*?`extension` or `parsererror`/);
  expect(parser).toMatch(/Host opt-in, never a default[^*]*(?:\* [^*]*)*?`extension` or `parsererror`/);
});

it('includes retained diagnostic branches in the comment on the API DOM budget', () => {
  const limits = readFileSync(new URL('../../api/src/xmlLimits.ts', import.meta.url), 'utf8').replace(/\n\/\/ /g, ' ');
  expect(limits).toMatch(/validates the contents of ordinary stored \.ork sample branches and omits them from the DOM/);
  expect(limits).toMatch(/Each branch wrapper counts toward the DOM budget/);
  expect(limits).toMatch(/<extension> or <parsererror> stays whole and counts in full/);
});

it('describes ZIP selection and the filename-derived mismatch check in the describe request', () => {
  const request = readmeLines.find(line => line.startsWith('**Request.** `POST /describe')) ?? '';
  expect(request).toMatch(/For ZIP uploads a supported design suffix \(otherwise `\.ork`\) sets the first member preference\./);
  expect(request).toMatch(/The XML root of the selected file identifies the reader when recognized/);
  expect(request).toMatch(/import note.*disagrees with the filename-derived format hint/);
  expect(request).toMatch(/`archive\.zip`.*defaults to OpenRocket.*produces no mismatch note/);
});

it('describes ZIP selection before XML root detection in the filename reference', () => {
  const filename = readmeLines.find(line => line.startsWith('A refusal that repeats `?filename=`')) ?? '';
  expect(filename).toMatch(/For ZIP uploads, a supported design suffix in the filename sets the first member preference\. Other filenames start with `\.ork`\./);
  expect(filename).toMatch(/If no usable member has the preferred suffix, the reader looks for `\.ork`, `\.rkt` and `\.cdx1` in that order, then picks the first usable member if none match\./);
  expect(filename).toMatch(/XML root.*reader and `sourceFormat` when recognizable\. Otherwise it uses the same format hint/);
});

it('describes ZIP member preference in the app guide', () => {
  const guide = readFileSync(new URL('../user-guide.md', import.meta.url), 'utf8');
  const fileContents = guide.split('\n').find(line => line.startsWith('**File contents and names.**')) ?? '';
  expect(fileContents).toMatch(/For a ZIP, a supported design suffix in the uploaded name takes priority\. Other names start with `\.ork`\./);
  expect(fileContents).toMatch(/If no usable member has the preferred suffix, Open looks for `\.ork`, `\.rkt` and `\.CDX1` in that order, then picks the first usable member if none match\./);
});

it('documents the both-sides edge case for invisible import fields in the app guide', () => {
  const guide = readFileSync(new URL('../user-guide.md', import.meta.url), 'utf8');
  const fields = guide.split('\n').find(line => line.startsWith('**Damaged import fields.**')) ?? '';
  expect(fields).toMatch(/It also marks the run when both sides are field ends or curly quotes\./);
});

it('describes the API display processing of warning quotes and import notes', () => {
  expect(readme).toMatch(/quoted.*exact raw source name.*head-and-tail/);
  expect(readme).toMatch(/Other quoted warning spans.*200-code-point head-only cut/);
  const noteLimits = readmeLines.find(line => line.startsWith('Notes, nested note entries,')) ?? '';
  expect(noteLimits).toMatch(/limited to 4,000 code points per entry/);
  const ruling = readmeLines.find(line => line.startsWith("2. **Ruled: keep the app's import note.")) ?? '';
  expect(ruling).toMatch(/`notes\.import`.*API display processing/);
  expect(ruling).toContain('The per-entry rules above can sanitize or shorten the text.');
  expect(ruling).toMatch(/`docs\/open-items\.md`.*Row 116.*verbatim/);
  expect(ruling).toMatch(/`docs\/cloud-briefs\/25-api-golive-gate\.md`.*item F/);
  expect(readme).toMatch(/Non-`Cf`.*both sides.*string edges or curly quotes/);
});
