import { strFromU8, unzipSync } from 'fflate';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { authenticatedWorker as worker } from './auth.testSupport.js';
import { bytesOf, orkOf } from './fixtures.testSupport.js';
import { decodeShareFragment, MAX_INFLATED_BYTES } from '../../app/src/services/shareLink.js';

const appUrl = 'https://mmrsim.mountainmanrockets.com/';
const fetchSpy = vi.fn(() => { throw new Error('describe must not fetch'); });
beforeEach(() => { fetchSpy.mockClear(); vi.stubGlobal('fetch', fetchSpy); });
afterEach(() => { vi.unstubAllGlobals(); expect(fetchSpy).not.toHaveBeenCalled(); });
const post = (body: Uint8Array, filename = 'reference.ork') => worker.fetch(new Request(`http://local/describe?filename=${filename}`,
  { method: 'POST', body: new Uint8Array(body).buffer }), {}, { waitUntil: () => {} });

it('puts the root path before the design fragment without a network request', async () => {
  const response = await post(bytesOf('reference.ork'));
  expect(response.status).toBe(200);
  const out = await response.json() as { link: string; fragment: string };
  expect(out.link).toBe(appUrl + out.fragment);
  expect(out.fragment).toMatch(/^#d=1\./);
  // The API emits the link; its reader is the app's shared codec, not an upload endpoint.
  const suffixed = new URL(out.link + '&motor=5f4294d2000231000000001d&delay=5');
  expect(await decodeShareFragment(suffixed.hash)).toBe(await decodeShareFragment(out.fragment));
});

it('points an oversized-link refusal to the same app root path', async () => {
  const xml = strFromU8(unzipSync(bytesOf('reference.ork'))['rocket.ork']!);
  const body = orkOf(xml.replace('<rocket>', '<rocket><comment>' + 'x'.repeat(MAX_INFLATED_BYTES) + '</comment>'));
  const response = await post(body);
  expect(response.status).toBe(413);
  const out = await response.json() as { error: { code: string; message: string } };
  expect(out.error.code).toBe('LINK_TOO_LARGE');
  expect(out.error.message).toContain('Use ' + appUrl + ' with the file itself.');
});

it('Dec21:S7c-1 preserves the excluded booster in the CDX1 share link', async () => {
  const filename = '38-54 2-stage.CDX1';
  const response = await worker.fetch(new Request(`http://local/describe?filename=${encodeURIComponent(filename)}`,
    { method: 'POST', body: bytesOf(filename) }), {}, { waitUntil() {} });
  expect(response.status).toBe(200);
  const out = await response.json() as { fragment: string; notes: { export: string[] } };
  expect(out.notes.export).toContainEqual(expect.stringContaining('Results for configurations with inactive stages are written as outdated'));
  const xml = await decodeShareFragment(out.fragment);
  const inactiveConfigs = [...xml.matchAll(/<motorconfiguration configid="([^"]+)"[^>]*>([\s\S]*?)<\/motorconfiguration>/g)]
    .filter(([, , stages]) => stages?.includes('<stage number="1" active="false"/>')).map(([, id]) => id);
  expect(inactiveConfigs).toEqual(['rasaero-sim-1']);
});

it('Dec21:V259-2 explains measured figures and plugged delays without browser controls', async () => {
  const xml = strFromU8(unzipSync(bytesOf('reference.ork'))['rocket.ork']!);
  const body = orkOf(xml.replace('<rocket>', '<rocket><measuredmass>0.03</measuredmass>')
    .replace('<delay>5.0</delay>', '<delay>Infinity</delay>'));
  const response = await post(body);
  expect(response.status).toBe(200);
  const { notes } = await response.json();
  expect(notes.analysis).toContain('The file states a measured mass or CG. The analysis reports the computed airframe; the measured values travel in the link.');
  expect(notes.analysis.join(' ')).not.toContain('Design tab');
  expect(notes.import.text).toContain('set its ejection delay in the design');
  expect(notes.import.text).not.toMatch(/Motors & Configuration|Browse motors/);
});

it('Dec21:V259-2 preserves a quoted design name that contains browser directions', async () => {
  const xml = strFromU8(unzipSync(bytesOf('reference.ork'))['rocket.ork']!);
  const body = orkOf(xml.replace('<name>Reference Rocket</name>', '<name>set it on Motors &amp; Configuration</name>'));
  const response = await post(body);
  expect(response.status).toBe(200);
  const { name, notes } = await response.json();
  expect(name).toBe('set it on Motors & Configuration');
  expect(notes.import.text).toContain(`Loaded “${name}”.`);
});

it('Dec21:V259-2 describes the geodetic fallback and preserves the model name', async () => {
  const xml = strFromU8(unzipSync(bytesOf('reference.ork'))['rocket.ork']!);
  const body = orkOf(xml.replace('<simulations>', `<simulations><simulation status="notsimulated"><name>Unknown geodetic model</name>
    <conditions><configid>b61d1bfe-9ef0-4607-9756-382bf2bab907</configid>
    <geodeticmethod>the Design tab</geodeticmethod></conditions></simulation>`));
  const response = await post(body);
  expect(response.status).toBe(200);
  const { notes } = await response.json();
  expect(notes.import.text).toContain('names the geodetic model “the Design tab”');
  expect(notes.import.text).toContain('set the geodetic model in the design to change it.');
  expect(notes.import.text).not.toContain('Launch panel');
});

it('Dec21:V259-2 distinguishes per-stage measurements from whole-rocket figures', async () => {
  const xml = `<RockSimDocument><DesignInformation><RocketDesign>
    <Name>Measured stages</Name><StageCount>2</StageCount><UseKnownMass>1</UseKnownMass>
    <Stage3Mass>50</Stage3Mass><Stage2Mass>30</Stage2Mass>
    <Stage3Parts><BodyTube><Len>300</Len><OD>30</OD><ID>29</ID></BodyTube></Stage3Parts>
    <Stage2Parts><BodyTube><Len>150</Len><OD>30</OD><ID>29</ID></BodyTube></Stage2Parts>
    </RocketDesign></DesignInformation></RockSimDocument>`;
  const response = await post(new TextEncoder().encode(xml), 'measured-stages.rkt');
  expect(response.status).toBe(200);
  const { analysis, notes } = await response.json();
  expect(analysis.measuredMassKg).toBeNull();
  expect(notes.import.text).toContain('file states a measured mass per stage');
  expect(notes.import.text).toContain('The per-stage measurements are reported separately. Nothing has been applied to the simulation.');
  expect(notes.import.text).toContain('You can record measured mass and CG for the design. They cover the whole rocket.');
});

it.each([
  ['5e-324', '5e-324', false],
  ['5e-324', '150', true],
  ['30', '5e-324', true],
  ['30', '150', true],
])('Dec21:S8b-12 describes only measurements the link writes (%s g, %s mm)', async (mass, cg, carried) => {
  const xml = new TextDecoder().decode(bytesOf('rocksimTestRocket1.rkt'))
    .replace('<UseKnownMass>0</UseKnownMass>', '<UseKnownMass>1</UseKnownMass>')
    .replace('<Stage3Mass>0.</Stage3Mass>', `<Stage3Mass>${mass}</Stage3Mass>`)
    .replace('<Stage3CG>0.</Stage3CG>', `<Stage3CG>${cg}</Stage3CG>`);
  const response = await post(new TextEncoder().encode(xml), 'measured.rkt');
  expect(response.status).toBe(200);
  const { analysis, fragment, notes } = await response.json();
  expect(analysis.measuredMassKg).toBe(mass === '5e-324' ? 0 : 0.03);
  const reopened = await decodeShareFragment(fragment);
  expect(reopened?.includes('<measuredmass>')).toBe(mass !== '5e-324');
  expect(reopened?.includes('<measuredcg>')).toBe(cg !== '5e-324');
  expect(notes.analysis.some((note: string) => note.includes('travel in the link'))).toBe(carried);
  expect(notes.import.text).toContain("The file's measured mass and CG are reported on their own. Nothing has been applied to the simulation.");
});
