// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { gzipSync, strToU8, zipSync } from 'fflate';
import { openDesignFile } from './designFile.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { exportOrk, importOrk } from './orkFile.js';
import { importedLaunch } from './importApply.js';
import { stripLargeOrkPoints } from './orkLargeFile.js';
import { isaPressurePa } from './atmosphere.js';
import { decodeShareFragment, encodeShareFragment } from './shareLink.js';
import { fixtureXml } from './xmlParseParity.js';

const configuration = (id: string, name = id, flag = '') =>
  `<motorconfiguration configid="${id}" ${flag}><name>${name}</name></motorconfiguration>`;
const simulation = (id: string, conditions: string, extra = '') =>
  `<simulation><name>Flight ${id}</name><conditions><configid>${id}</configid>${conditions}</conditions>${extra}</simulation>`;
const fixture = (sims = '', fields = '', stage = '', version = '1.11') =>
  `<openrocket version="${version}"><rocket><name>Test rocket</name>${fields}<subcomponents><stage><name>Booster</name>${stage}`
  + '<subcomponents><bodytube><length>0.25</length><radius>0.015</radius></bodytube></subcomponents>'
  + `</stage></subcomponents></rocket><simulations>${sims}</simulations></openrocket>`;

it('Dec21:S1a-2 names the fallback simulation and its configuration', () => {
  const fields = configuration('a', 'Alpha') + configuration('b', 'Bravo', 'default="true"');
  const opened = importOrk(fixture(simulation('a', '<launchrodlength>3</launchrodlength>'), fields));
  expect(opened.chosenConfigId).toBe('b');
  expect(opened.launch?.launchRodLengthM).toBe(3);
  expect(opened.notes.join('\n')).toMatch(/launch settings.*Flight a.*Alpha/i);
  expect(opened.notes.join('\n')).toContain('Launch conditions on Motors & Configuration');
});

it('Dec21:S1a-2 describes missing and unnamed fallback configurations', () => {
  const fallback = (fields: string, mount = '') => importOrk(fixture(simulation('a', '<launchrodlength>3</launchrodlength>'),
    fields + configuration('b', 'Bravo', 'default="true"')).replace('</radius>', '</radius>' + mount))
    .noteTiers?.find(note => note.kind === 'I25.launch-source')?.text;
  expect(fallback('')).toContain('a configuration the file no longer has');
  expect(fallback('<motorconfiguration configid="a"/>', '<motormount><motor configid="a">'
    + '<designation>C6-5</designation><delay>5</delay></motor></motormount>')).toContain('“[C6-5]”');
});

it.each(['', '<configid> </configid>'])('round 2 S1a-b7 names a fallback with no configuration (%s)', id => {
  const fields = configuration('a', 'Alpha') + configuration('b', 'Bravo', 'default="true"');
  const sim = simulation('a', '<launchrodlength>3</launchrodlength><windaverage>6</windaverage>')
    .replace('<configid>a</configid>', id);
  const opened = importOrk(fixture(sim, fields));
  expect(opened.launch).toMatchObject({ launchRodLengthM: 3, windAverage: 6 });
  expect(opened.noteTiers?.find(note => note.kind === 'I25.launch-source')?.text)
    .toContain('simulation “Flight a”, which names no configuration.');
  expect(importOrk(fixture(sim, configuration('b'))).noteTiers?.some(note => note.kind === 'I25.launch-source'))
    .toBeFalsy();
});

it.each([
  ['293.15', '1013.25', 'pressure', 'temperature'],
  ['20', '90000', 'temperature', 'pressure'],
])('Dec21:S1a-4 discloses only the %s K / %s Pa field that was replaced', (t, p, replaced, kept) => {
  const xml = fixture(simulation('a', `<atmosphere model="extendedisa"><basetemperature>${t}</basetemperature>`
    + `<basepressure>${p}</basepressure></atmosphere>`));
  const opened = importOrk(xml);
  expect(opened.notes.join('\n')).toMatch(new RegExp(`standard ${replaced}.*file.s ${kept}.*in use`, 'i'));
  expect(kept === 'temperature' ? opened.launch?.temperatureC : opened.launch?.pressureHPa)
    .toBeCloseTo(kept === 'temperature' ? 20 : 900);
});

it('Dec21:S1a-4 never says either weather value stayed in use when both were refused', () => {
  const opened = importOrk(fixture(simulation('a', '<atmosphere model="extendedisa">'
    + '<basetemperature>20</basetemperature><basepressure>1013.25</basepressure></atmosphere>')));
  expect(opened.launch).toMatchObject({ temperatureC: null, pressureHPa: null });
  expect(opened.notes.join('\n')).not.toContain('stays in use');
});

it('Dec21:S1a-b6 replays temperature and pressure and uses the last atmosphere model', () => {
  const isa = '<atmosphere model="isa"><basepressure>90000</basepressure></atmosphere>';
  const extended = '<atmosphere model="extendedisa"><basetemperature>310.15</basetemperature></atmosphere>';
  const config = configuration('a') + configuration('b');
  const opened = importOrk(fixture(simulation('a', isa + extended) + simulation('b', extended + isa), config));
  expect(opened.launch?.temperatureC).toBeCloseTo(37);
  expect(opened.launch?.pressureHPa).toBe(900);
  expect(opened.tree.distinctOrkLaunch).toBe(true);
  const notes: string[] = [];
  exportOrk({ ...opened, launch: { ...DEFAULT_CONDITIONS, ...opened.launch }, notes });
  expect(notes.join('\n')).toContain('different launch settings');
  const preset = '<atmosphere model="extendedisa"><basepressure>95000</basepressure></atmosphere>';
  const reset = importOrk(fixture(simulation('a', preset + '<atmosphere model="isa"/>' + extended)));
  expect(reset.launch?.temperatureC).toBeCloseTo(37);
  expect(reset.launch?.pressureHPa).toBeNull();
});

it('Dec21:S1a-b7 keeps only the last applicable pad-mass value and provenance', () => {
  const legacy = '<measuredpadmass>0.2</measuredpadmass>';
  const keyed = '<measuredpadmass configid="a">0.1</measuredpadmass>';
  const open = (tags: string) => importOrk(fixture('', configuration('a') + tags));
  const opened = open(legacy + keyed);
  expect(opened.configs[0]!.padMassKg).toBe(0.1);
  expect(opened.configs[0]!.padMassLegacy).toBeUndefined();
  expect(opened.notes.join('\n')).not.toContain('saved by an earlier version');
  expect(open(keyed + legacy).configs[0]!.padMassLegacy).toBe(true);
});

it('Dec21:S1a-b6 replays a site reset under ISA for Open and Save', () => {
  const isa = '<atmosphere model="isa"><basepressure>90000</basepressure></atmosphere>';
  const extended = '<atmosphere model="extendedisa"><basetemperature>310.15</basetemperature></atmosphere>';
  const altitude = '<launchaltitude>2000</launchaltitude>';
  const opened = importOrk(fixture(simulation('a', isa + altitude + extended) + simulation('b', altitude + isa + extended),
    configuration('a') + configuration('b')));
  expect(opened.launch?.temperatureC).toBeCloseTo(37);
  expect(opened.launch?.pressureHPa ?? isaPressurePa(2000) / 100).toBeCloseTo(isaPressurePa(2000) / 100);
  expect(opened.tree.distinctOrkLaunch).toBe(true);
  const notes: string[] = [];
  exportOrk({ ...opened, launch: { ...DEFAULT_CONDITIONS, ...opened.launch }, notes });
  expect(notes.join('\n')).toContain('different launch settings');
});

it('Dec21:S1a-b6 keeps the earlier site’s standard pressure when one extended block comes before the altitude', () => {
  const extended = '<atmosphere model="extendedisa"><basetemperature>310.15</basetemperature></atmosphere>';
  const altitude = '<launchaltitude>2000</launchaltitude>';
  const pressure = (weather: string) => importOrk(fixture(simulation('a', weather))).launch?.pressureHPa;
  expect(pressure(extended + altitude)).toBeCloseTo(isaPressurePa(0) / 100, 6);
  expect(pressure(altitude + extended)).toBeNull(); // blank: the standard pressure at 2,000 m
});

it.each([['basetemperature', '310.15', 'pressureHPa', 900], ['basepressure', '90000', 'temperatureC', 35]] as const)(
  'Dec21:S1a-b6 a block that states only <%s> does not keep the other value of the previous design', (tag, value, other, before) => {
    const opened = importOrk(fixture(simulation('a', `<atmosphere model="extendedisa"><${tag}>${value}</${tag}></atmosphere>`)));
    expect(importedLaunch({ ...DEFAULT_CONDITIONS, [other]: before }, opened.launch)[other]).toBeNull();
  });

it('ABS-IMPORT-4 reads the last gravity model in the file', () => {
  const notes = (order: string[]) => importOrk(fixture(simulation('a', order.map(model => `<gravity model="${model}"/>`).join('')))).notes.join('\n');
  expect(notes(['wgs', 'constant'])).toContain('constant gravity');
  expect(notes(['constant', 'wgs'])).not.toContain('constant gravity');
});

it('Dec21:S1a-g2 keeps writer-marked standard pressure blank at 9500 m', () => {
  const opened = importOrk(fixture());
  const xml = exportOrk({ ...opened, launch: { ...DEFAULT_CONDITIONS, launchAltitudeM: 9500, temperatureC: 20, pressureHPa: null } });
  const again = importOrk(xml);
  expect(again.launch?.pressureHPa).toBeNull();
  expect(again.noteTiers?.some(note => note.kind === 'I25.pressure')).toBe(false);
  const edited = xml.replace(/<basepressure>[^<]+<\/basepressure>/, '<basepressure>90000</basepressure>');
  expect(importOrk(edited).launch?.pressureHPa).toBe(900);
});

it('Dec21:S1a-g4 compares the source wind profiles at a below-sea-level site', () => {
  const profile = (ref: string) => '<launchaltitude>-85</launchaltitude><windmodeltype>multilevel</windmodeltype>'
    + `<wind model="multilevel" altituderef="${ref}"><windlevel altitude="0" speed="2" direction="0"/>`
    + '<windlevel altitude="100" speed="2" direction="0"/></wind>';
  const opened = importOrk(fixture(simulation('a', profile('msl')) + simulation('b', profile('agl')),
    configuration('a') + configuration('b')));
  expect(opened.launch?.windLevels?.map(level => level.altitude)).toEqual([0, 100]);
  expect(opened.tree.distinctOrkLaunch).toBe(true);
});

it('Dec21:S1c-g5 skips a leading comment beginning with > when identifying the file', async () => {
  const xml = '<!--><RockSimDocument/>-->' + fixture();
  const opened = await openDesignFile(new TextEncoder().encode(xml).buffer, 'misnamed.rkt', { presets: [] });
  expect(opened.sourceFormat).toBe('ork');
});

it('Dec21:S1c-g5 skips a comment beginning with > when slicing simulation extensions', () => {
  const xml = '<!--><openrocket>-->' + fixture(simulation('a', '', '<extension extensionid="example"/>'));
  expect(() => importOrk(xml)).not.toThrow();
});

it('Dec21:S1d-b4 opens a negative separation delay as zero with one stage-specific caution', () => {
  const delay = '<separationdelay>-0.0001</separationdelay>';
  const open = (fields: string, stage: string) => importOrk(fixture('', fields, stage)
    .replace('<stage><name>Booster', '<stage><name>Sustainer</name></stage><stage><name>Booster'));
  const bare = open('', delay);
  expect(bare.tree.components[1]!.separationDelay ?? 0).toBe(0);
  const keyed = open(configuration('a'), `<separationconfiguration configid="a">${delay}</separationconfiguration>`);
  expect(Object.values(keyed.configs[0]!.separations).every(s => (s.separationDelay ?? 0) === 0)).toBe(true);
  for (const opened of [bare, keyed]) {
    expect(opened.notes.filter(note => /Booster.*separation delay.*-0\.0001 s.*0 s/i.test(note))).toHaveLength(1);
  }
});

it('opens and shares negative mount and recovery delays as zero with one caution per part', async () => {
  const ignition = '<ignitiondelay>-0.5</ignitiondelay>';
  const deploy = '<deploydelay>-0.125</deploydelay>';
  const xml = fixture('', configuration('a')).replace('</radius></bodytube>', '</radius><name>Mount</name><motormount>'
    + ignition + '<ignitionconfiguration configid="a"><ignitiondelay>-1</ignitiondelay></ignitionconfiguration>'
    + '</motormount><subcomponents><parachute><name>Chute</name>' + deploy
    + '<deploymentconfiguration configid="a"><deploydelay>-0.25</deploydelay></deploymentconfiguration>'
    + '</parachute></subcomponents></bodytube>');
  for (const source of [xml, await decodeShareFragment(await encodeShareFragment(xml))]) {
    const opened = importOrk(source);
    const mount = opened.tree.components[0]!.children![0]!;
    expect(opened.tree.ignitionDefaults?.[mount.id!]?.delay).toBe(0);
    expect(mount.children![0]!.deployDelay).toBe(0);
    expect(opened.noteTiers?.filter(note => /I25\.(ignition|deployment)-delay/.test(note.kind))).toEqual([
      expect.objectContaining({ tier: 'caution', text: expect.stringMatching(/Mount.*-0\.5 s/) }),
      expect.objectContaining({ tier: 'caution', text: expect.stringMatching(/Chute.*-0\.125 s/) }),
    ]);
  }
});

it('clamps keyed ignition and deployment with positive own delays', () => {
  const xml = fixture('', configuration('a')).replace('</radius></bodytube>', '</radius><motormount>'
    + '<ignitiondelay>0.25</ignitiondelay><motor configid="a"><designation>C6</designation><delay>5</delay></motor>'
    + '<ignitionconfiguration configid="a"><ignitiondelay>-0.5</ignitiondelay></ignitionconfiguration>'
    + '</motormount><subcomponents><parachute><deploydelay>0.5</deploydelay>'
    + '<deploymentconfiguration configid="a"><deploydelay>-0.25</deploydelay></deploymentconfiguration>'
    + '</parachute></subcomponents></bodytube>');
  const opened = importOrk(xml);
  const mount = opened.tree.components[0]!.children![0]!;
  const chute = mount.children![0]!;
  expect(opened.tree.ignitionDefaults?.[mount.id!]?.delay).toBe(0.25);
  expect(chute.deployDelay).toBe(0.5);
  expect(opened.configs[0]!.ignitions?.[mount.id!]?.delay).toBe(0);
  expect(opened.configs[0]!.motors[mount.id!]?.ignitionDelay).toBe(0);
  expect(opened.configs[0]!.deployments[chute.id!]?.deployDelay).toBe(0);
});

it('ABS-IMPORT-4 / OR2611-3 gives one notice for the chosen simulation’s unsupported launch models', () => {
  const supported = '<gravity model="wgs"/><simulationsteppermethod>rk4</simulationsteppermethod>'
    + '<atmosphere model="extendedisa"><baserelativehumidity>0</baserelativehumidity></atmosphere>';
  const different = '<gravity model="constant"/><simulationsteppermethod>euler</simulationsteppermethod>'
    + '<draglookup file="drag.csv"/><stabilitylookup file="stability.csv"/>'
    + '<atmosphere model="extendedisa"><baserelativehumidity>0.5</baserelativehumidity></atmosphere>';
  const fields = configuration('a') + configuration('b');
  const opened = importOrk(fixture(simulation('a', different, '<landingdispersion runs="100"/>') + simulation('b', different), fields));
  expect(opened.notes.filter(note => /humidity.*gravity.*euler.*drag table.*stability table.*landing dispersion/i.test(note))).toHaveLength(1);
  const standard = importOrk(fixture(simulation('a', supported) + simulation('b', different), fields));
  expect(standard.notes.join('\n')).not.toMatch(/humidity|constant gravity|euler/i);
});

it('Dec21:S1a-b6 carries usable humidity into a later block and ignores out-of-range values', () => {
  const extended = (humidity: string) => `<atmosphere model="extendedisa">${humidity}</atmosphere>`;
  const value = (rh: number) => `<baserelativehumidity>${rh}</baserelativehumidity>`;
  const notes = (weather: string) => importOrk(fixture(simulation('a', weather))).notes.join('\n');
  expect(notes(extended(value(0.5)) + extended(value(1.5)))).toContain('relative humidity');
  expect(notes(extended(value(1.5)))).not.toContain('relative humidity');
});

it('ABS-IMPORT-5 flags two radian-range coordinates while keeping the stored readings', () => {
  const open = (lon: number) => importOrk(fixture(simulation('a', '<launchlatitude>0.614573</launchlatitude>'
    + `<launchlongitude>${lon}</launchlongitude>`)));
  const opened = open(-1.7);
  expect(opened.launch).toMatchObject({ latitudeDeg: 0.614573, longitudeDeg: -1.7 });
  expect(opened.notes.join('\n')).toMatch(/radians.*35\.2/i);
  expect(opened.noteTiers?.find(note => note.kind === 'I25.site-radians')?.tier).toBe('caution');
});

it.each([[0.614573, -97.496515, '0.6146°', '35.21°'], [1.3521, 103.82, '1.3521°', '77.47°']])(
  'ABS-IMPORT-5 shows an Information line for %s° / %s°',
  (lat, lon, displayed, equivalent) => {
    const opened = importOrk(fixture(simulation('a', `<launchlatitude>${lat}</launchlatitude><launchlongitude>${lon}</launchlongitude>`)));
    expect(opened.launch).toMatchObject({ latitudeDeg: lat, longitudeDeg: lon });
    expect(opened.noteTiers?.filter(note => note.kind === 'I25.site-radians')).toEqual([expect.objectContaining({
      tier: 'information', text: expect.stringContaining(`launch latitude as ${displayed}, close to the equator. Some programs store this angle in radians; that would be ${equivalent}.`),
    })]);
  });

it.each([[35.2, -97.5, ''], [0, 0, ''], [0.614573, -1.7, ' creator="MMRocket Sim"']])(
  'ABS-IMPORT-5 keeps %s° / %s° (%s) quiet',
  (lat, lon, creator) => {
    const xml = fixture(simulation('a', `<launchlatitude>${lat}</launchlatitude><launchlongitude>${lon}</launchlongitude>`))
      .replace('<openrocket ', `<openrocket${creator} `);
    expect(importOrk(xml).noteTiers?.some(note => note.kind === 'I25.site-radians')).toBe(false);
  });

it.each(['<broken ', '<broken attr="'])('ABS-IMPORT-1 scans an unclosed tag in linear work (%s)', prefix => {
  const work = (length: number) => {
    const filter = stripLargeOrkPoints();
    const input = strToU8(prefix + 'a'.repeat(length));
    const scanned = vi.spyOn(String.prototype, 'charCodeAt');
    let count: number;
    try {
      for (let at = 0; at < input.length; at += 127) filter.push(input.subarray(at, at + 127));
      count = scanned.mock.calls.length;
    } finally {
      scanned.mockRestore();
    }
    expect(() => filter.finish()).toThrow(/Incomplete XML/);
    return count;
  };
  const n = work(2048);
  const twice = work(4096);
  expect(n).toBeGreaterThanOrEqual(2048);
  expect(twice).toBeLessThanOrEqual(2 * n + 16);
});

it.each(['zip', 'gzip'])('ABS-IMPORT-1 opens oversized %s flight data and verifies its checksum', async kind => {
  const data = '<flightdata><databranch>'
    + '<!-- ><datapoint>ignore</datapoint> --><datapoint>' + '1,'.repeat(34 * 1024 * 1024)
    + '</datapoint></databranch></flightdata>';
  const xml = fixture(simulation('a', '<launchrodlength>3</launchrodlength>', data),
    '<comment>Keep &lt;datapoint&gt; in this comment.</comment>');
  const compressed = kind === 'zip' ? zipSync({ 'rocket.ork': strToU8(xml) }) : gzipSync(strToU8(xml));
  const buffer = new Uint8Array(compressed).buffer;
  const opened = await openDesignFile(buffer, 'large.ork', { presets: [] });
  expect(opened.launch?.launchRodLengthM).toBe(3);
  expect(opened.notes.filter(note => /flight data.*1 simulation.*too large/i.test(note))).toHaveLength(1);
  await expect(openDesignFile(buffer, 'large.ork', { presets: [], maxInflatedBytes: 16 * 1024 * 1024 }))
    .rejects.toThrow(/(?:expands to|inflated to).*MiB.*16 MiB/i);
  expect(fixtureXml('large.ork', compressed)).toContain('<datapoint></datapoint>');
  const corrupted = compressed.slice();
  const checksumAt = kind === 'zip' ? corrupted.length - 22 - 46 - 'rocket.ork'.length + 16 : corrupted.length - 8;
  corrupted[checksumAt] = corrupted[checksumAt]! ^ 1;
  await expect(openDesignFile(corrupted.buffer, 'large.ork', { presets: [] })).rejects.toThrow(/checksum/);
});

it.each(['UTF-16', 'DOCTYPE', 'tag'])('ABS-IMPORT-1 describes the recovery limit for an intact %s archive', async reason => {
  const xml = (reason === 'DOCTYPE' ? '<!DOCTYPE openrocket>' : '')
    + fixture('', reason === 'tag' ? '<comment x="' + 'a'.repeat(256 * 1024) + '"/>' : '')
    + ' '.repeat((reason === 'UTF-16' ? 33 : 65) * 1024 * 1024);
  let bytes = strToU8(xml);
  if (reason === 'UTF-16') {
    const words = new Uint16Array(bytes.length);
    words.set(bytes);
    bytes = new Uint8Array(words.buffer);
  }
  const compressed = zipSync({ 'rocket.ork': bytes });
  const opening = openDesignFile(compressed.buffer as ArrayBuffer, 'large.ork', { presets: [] });
  await expect(opening).rejects.toThrow(new RegExp(`MiB.*64 MiB.*${reason}`, 'i'));
  await expect(opening).rejects.not.toThrow(/damaged/i);
});

it('ABS-IMPORT-1 names the compressed size at the compressed-file ceiling', async () => {
  const input = new Uint8Array(64 * 1024 * 1024 + 1);
  input.set([0x50, 0x4b]);
  await expect(openDesignFile(input.buffer, 'large.ork', { presets: [] }))
    .rejects.toThrow(/compressed design file.*67,108,865 bytes.*compressed size limit.*67,108,864 bytes/i);
});

it('ABS-IMPORT-1 preserves comments, names and CDATA across split markup', () => {
  const lookalikes = '<!-- ><datapoint>comment</datapoint> -->'
    + '<name><![CDATA[<datapoint>name</datapoint>]]></name><name>&lt;datapoint&gt;</name>';
  const branch = (points: string) => `<flightdata><databranch>${lookalikes}${points}</databranch></flightdata>`;
  const xml = fixture(simulation('a', '', branch('<datapoint>1,2</datapoint><datapoint><![CDATA[3,4]]></datapoint>'))
    + simulation('b', '', branch('<datapoint>5,6</datapoint>')) + simulation('c', '', branch(''))
    + simulation('d', '', branch('<datapoint><![CDATA[]]></datapoint>')));
  const filter = stripLargeOrkPoints();
  const bytes = strToU8(xml);
  for (let i = 0; i < bytes.length; i += 7) filter.push(bytes.subarray(i, i + 7));
  const filtered = filter.finish();
  expect(filtered.affected).toBe(2);
  expect(new TextDecoder().decode(filtered.bytes)).toBe(xml.replace('1,2', '').replace('3,4', '').replace('5,6', ''));
});
