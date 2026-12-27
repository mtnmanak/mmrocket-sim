// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { exportOrk, importOrk } from './orkFile.js';
import { exportRkt } from './rocksimFile.js';
import { exportCdx1 } from './rasaeroFile.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { parseXml, currentXmlParser, browserXmlParser, setXmlParser } from './xmlParse.js';
import { jsXmlParser } from './xmlParseJs.js';
import { noteFlags } from './importNotes.js';
import { explanationFor } from './noteExplanations.js';
import { planImport, resolveImportMotors } from './importApply.js';
import { designStateFromSession } from './sessionRestore.js';
import { gzipSync, strToU8, zipSync } from 'fflate';
import { preservedSimulationExtensions } from './orkExtensions.js';
import { autosaveToOrk } from './autosaveBackup.js';
import { flightDataForExport, importedSummaryRuns, summaryDocument } from './orkFlightData.js';
import { CONFORMANCE_DOCS, CONFORMANCE_QUERIES } from './xmlParseParity.js';

// Hand-written XML, deliberately unlike a serializer's output (CRLF, entities,
// single quotes, CDATA, comments, and a > inside an attribute).
const script = `<extension extensionid='info.openrocket.core.simulation.extension.impl.ScriptingExtension' note="a > b">\r\n`
  + `  <entry type="string" key="language">JavaScript</entry>\r\n`
  + `  <!-- keep &amp; this comment -->\r\n`
  + `  <entry key='script' type='string'>globalThis.__extensionExecuted();\r\n`
  + `var text = "&lt;extension extensionid='fake'/&gt;&lt;/simulation&gt;";</entry>\r\n`
  + `  <entry key="enabled" type="boolean">true</entry>\r\n</extension>`;
const air = `<extension extensionid="net.sf.openrocket.simulation.extension.example.AirStart">`
  + `<entry key="launchAltitude" type="double">100.00</entry>`
  + `<entry key="launchVelocity" type="double">5&#48;</entry></extension>`;
const sim = (id: string, extensions: string, name = id) => `<simulation status="notsimulated"><name>${name}</name>`
  + `<conditions><configid>${id}</configid></conditions>${extensions}</simulation>`;
const fixture = (sims = sim('B', air) + sim('A', script), configs = true) =>
  `<openrocket version="1.10"><rocket><name>Extensions</name>${configs
    ? '<motorconfiguration configid="A" default="true"><name>A</name></motorconfiguration>'
      + '<motorconfiguration configid="B"><name>B</name></motorconfiguration>' : ''}`
  + `<subcomponents><stage><name>Main</name><subcomponents><bodytube><length>0.3</length>`
  + `<radius>0.02</radius><thickness>0.001</thickness></bodytube></subcomponents></stage></subcomponents>`
  + `</rocket><simulations>${sims}</simulations></openrocket>`;
const save = (opened: ReturnType<typeof importOrk>, notes: string[] = []) => exportOrk({
  ...opened, launch: DEFAULT_CONDITIONS, configs: opened.configs, activeConfigId: opened.chosenConfigId, notes,
});
const simulations = (xml: string) => Array.from(parseXml(xml.replace(/^<\?xml[^?]*\?>/, ''), 'bad export')
  .querySelectorAll('simulations > simulation'));

afterEach(() => vi.unstubAllGlobals());

describe('opaque desktop simulation extensions', () => {
  it('S1a-10 retains a whitespace-only owner on a simulation extension', () => {
    const opened = importOrk(fixture(sim('B', '') + sim(' ', air, 'Space ID'))
      .replace('configid="A" default="true"', 'configid=" "')
      .replace('configid="B"', 'configid="B" default="true"'));
    expect(preservedSimulationExtensions(opened.tree)).toMatchObject([{ configId: ' ', name: 'Space ID' }]);
    const [owner] = preservedSimulationExtensions(importOrk(save(opened)).tree);
    expect(owner?.configId).toBe(' ');
    expect(owner?.xml).toEqual([air]);
  });
  it('ORK r2 associates extensions with last scalar IDs and names without descendant text', () => {
    const opened = importOrk(fixture('<simulation><name>Old</name><name> Last  </name>'
      + '<conditions><configid>B</configid><configid> A </configid></conditions>' + air + '</simulation>'));
    expect.soft(preservedSimulationExtensions(opened.tree)).toMatchObject([{ configId: ' A ', name: ' Last  ' }]);
    const nested = importOrk(fixture('<simulation><name>Mis<x>leading</x></name>'
      + '<conditions><configid>B<x>ad</x></configid></conditions>' + air + '</simulation>'));
    expect.soft(preservedSimulationExtensions(nested.tree)).toMatchObject([{ configId: nested.chosenConfigId, name: null }]);
    const noConfigs = importOrk(fixture('<simulation><conditions><configid>B</configid><configid>A</configid></conditions>'
      + air + '</simulation>' + sim('A', ''), false));
    expect(preservedSimulationExtensions(noConfigs.tree)).toHaveLength(2);
    expect(preservedSimulationExtensions(noConfigs.tree).every(g => g.defaultSimulation)).toBe(true);
  });
  // happy-dom 20 rejects all CDATA; the JS project tests the valid XML that
  // native browser DOMParser accepts. Do not weaken the production parser.
  it.skipIf(currentXmlParser() === browserXmlParser)('preserves CDATA containing fake closing tags', () => {
    const cdata = `<extension extensionid="custom.Cdata"><entry><![CDATA[</extension></simulation><extension/>]]></entry></extension>`;
    expect(save(importOrk(fixture(sim('A', '<?keep <extension/> ?>' + cdata))))).toContain(cdata);
  });
  it('round-trips each raw block in its own simulation, after conditions and before flightdata', () => {
    const opened = importOrk(fixture());
    const output = exportOrk({ ...opened, launch: DEFAULT_CONDITIONS,
      flightData: { A: { maxAltitude: 12 } }, activeConfigId: 'A' });
    expect(output).toContain(script);
    expect(output).toContain(air);
    const sims = simulations(output);
    expect(sims.find(s => s.querySelector('conditions > configid')?.textContent === 'A')?.querySelector('extension')?.getAttribute('extensionid'))
      .toContain('ScriptingExtension');
    expect(sims.find(s => s.querySelector('conditions > configid')?.textContent === 'B')?.querySelector('extension')?.getAttribute('extensionid'))
      .toContain('AirStart');
    expect(output.indexOf(script)).toBeGreaterThan(output.lastIndexOf('</conditions>', output.indexOf(script)));
    expect(output.indexOf(script)).toBeLessThan(output.indexOf('<flightdata'));
    // Desktop gets each preserved simulation and one separate app result.
    expect(sims[0]?.getAttribute('status')).toBe('notsimulated');
    expect(sims.find(s => s.getAttribute('mmrappflight') === 'true')?.getAttribute('status')).toBe('uptodate');
    expect(save(importOrk(output))).toContain(script);
    for (const node of opened.tree.components) expect(output).not.toContain(`id="${node.id}"`);
  });

  it('states counts, kinds, the execution limit and the enabled-script consequence', async () => {
    const opened = importOrk(fixture());
    const note = opened.notes.join('\n');
    expect(note).toContain('This file contains 2 simulation extensions');
    expect(note).toContain('JavaScript script');
    expect(note).toContain('Air-start');
    expect(note).toContain('the app keeps them when you save as .ork but does not run them; flights here run without them.');
    expect(note).toMatch(/enabled.*desktop OpenRocket would run.*trusted.*app.*numbers may differ/i);
    const plan = planImport(opened, await resolveImportMotors(opened), {
      launch: DEFAULT_CONDITIONS, text: { mass: kg => `${kg} kg`, length: m => `${m} m` },
    });
    expect(plan.note.severity).toBe('warn');
    const restored = designStateFromSession(JSON.parse(JSON.stringify({ ...plan.snapshot,
      launch: DEFAULT_CONDITIONS, savedAt: 1, emptyConfigVersion: 1 })), { legacyMaxMotorLengthM: null });
    expect(restored.state.savedConfigs.every(c => Object.keys(c.motors).length === 0)).toBe(true);
    expect(exportOrk({ name: opened.name, tree: restored.state.tree,
      configs: restored.state.savedConfigs.map(c => ({ ...c, motors: {} })),
      launch: DEFAULT_CONDITIONS })).toContain(script);
    expect(autosaveToOrk({ ...restored.state, savedAt: 1 }).xml).toContain(script);
    expect(preservedSimulationExtensions(restored.state.tree).map(g => g.configId)).toEqual(['B', 'A']);
  });

  it('explains non-execution for a standalone design with an enabled script and Air-start', () => {
    const opened = importOrk(fixture());
    const note = noteFlags(opened.notes).find(n => n.kind === 'I02.not-run')!;
    expect(note.text).toMatch(/enabled.*desktop OpenRocket would run.*numbers may differ/i);
    expect(note.tier).toBe('caution');
    expect(save(opened)).toContain(script);
    expect(save(opened)).toContain(air);
    const explanation = explanationFor(note.kind);
    expect(explanation.meaning).toMatch(/simulation extensions.*does not run/i);
    expect(explanation.meaning).toMatch(/flight.*differ.*desktop OpenRocket/i);
    expect(explanation.remedy).toMatch(/desktop OpenRocket.*extensions/i);
    expect(explanation.remedy).toMatch(/enabled scripts.*trusted/i);
    expect(explanation.remedy).not.toMatch(/open a standalone design/i);
  });

  it('explains extension loss from ancestor namespace declarations', () => {
    const previous = currentXmlParser();
    setXmlParser(jsXmlParser); // happy-dom does not enforce XML namespace bindings.
    try {
      const dependent = '<extension extensionid="custom.Ns"><x:entry/></extension>';
      const opened = importOrk(fixture(sim('A', dependent))
        .replace('<openrocket ', '<openrocket xmlns:x="urn:example" '));
      const note = noteFlags(opened.notes).find(n => n.kind === 'I02.not-standalone')!;
      expect(note.tier).toBe('caution');
      expect(save(opened)).not.toContain(dependent);
      const explanation = explanationFor(note.kind);
      expect(explanation.meaning).toMatch(/simulation extension.*not preserved/i);
      expect(explanation.meaning).toMatch(/namespace declarations/i);
      expect(explanation.remedy).toMatch(/original.*file/i);
      expect(explanation.remedy).toMatch(/saving.*loses.*extension/i);
      expect(explanation.remedy).not.toMatch(/standalone design/i);
    } finally { setXmlParser(previous); }
  });

  it("names desktop's example extensions as desktop does and keeps unknown ids verbatim", () => {
    const ext = (id: string) => `<extension extensionid="${id}"></extension>`;
    const note = importOrk(fixture(sim('A', ext('info.openrocket.core.simulation.extension.example.RollControl')
      + ext('net.sf.openrocket.simulation.extension.example.DampingMoment')
      + ext('info.openrocket.core.simulation.extension.example.CSVSave')
      + ext('com.example.MyListener')))).notes.join('\n');
    expect(note).toContain('(Roll Control, Damping Moment Coefficient (Cdm), CSVSave, com.example.MyListener)');
    expect(note).not.toContain('example.RollControl');
  });

  it('keeps an id that collides with an Object.prototype name verbatim', () => {
    const note = importOrk(fixture(sim('A', '<extension extensionid="constructor"></extension>'
      + '<extension extensionid="toString"></extension>'))).notes.join('\n');
    expect(note).toContain('(constructor, toString)');
    expect(note).not.toContain('native code');
  });

  it('does not merge extensions from separate simulations sharing a configuration', () => {
    const output = save(importOrk(fixture(sim('A', script, 'Script run') + sim('A', air, 'Air run'))));
    const sims = simulations(output).filter(s => s.querySelector('conditions > configid')?.textContent === 'A');
    expect(sims).toHaveLength(2);
    expect(sims.map(s => s.querySelectorAll('extension').length)).toEqual([1, 1]);
    expect(sims.map(s => s.querySelector('name')?.textContent)).toEqual(['Script run', 'Air run']);
  });

  it('keeps a configuration-level historical summary separate from preserved simulation names', () => {
    const withData = (name: string, altitude: number, runId: string, extension: string) => sim('A',
      extension + `<flightdata maxaltitude="${altitude}"/><aeromodel runid="${runId}">classic</aeromodel>`, name);
    const opened = importOrk(fixture(withData('First', 111, 'first-run', script)
      + withData('Second', 222, 'second-run', air)));
    const output = exportOrk({ ...opened, launch: DEFAULT_CONDITIONS, configs: opened.configs,
      activeConfigId: 'A', flightData: { A: { maxAltitude: 222, aeroModel: 'classic', runId: 'second-run', importedSummary: true } } });
    const sims = simulations(output).filter(s => s.querySelector('conditions > configid')?.textContent === 'A');
    expect(sims.map(s => s.querySelector('name')?.textContent)).toEqual(['First', 'Second', 'Saved app summary']);
    expect(sims.map(s => s.querySelector('flightdata')?.getAttribute('maxaltitude'))).toEqual([undefined, undefined, '222']);
    expect(sims.map(s => s.querySelector('aeromodel')?.getAttribute('runid'))).toEqual([undefined, undefined, 'second-run']);
    expect(sims.map(s => s.querySelectorAll('extension').length)).toEqual([1, 1, 0]);
    expect(sims.map(s => s.getAttribute('status'))).toEqual(['notsimulated', 'notsimulated', 'outdated']);
    expect(sims[0]!.querySelector('extension')?.getAttribute('extensionid')).toBe('info.openrocket.core.simulation.extension.impl.ScriptingExtension');
    expect(sims[1]!.querySelector('extension')?.getAttribute('extensionid')).toBe('net.sf.openrocket.simulation.extension.example.AirStart');
  });

  it.each([false, true])('S1a-14 saves the first of two historical summaries in one configuration (extensions %s)', withExtensions => {
    const withData = (name: string, altitude: number, runId: string, extension: string) => sim('A',
      (withExtensions ? extension : '') + `<flightdata maxaltitude="${altitude}"/><aeromodel runid="${runId}">classic</aeromodel>`, name);
    const opened = importOrk(fixture(withData('First', 111, 'first-run', script)
      + withData('Second', 222, 'second-run', air)));
    expect(importedSummaryRuns(opened).map(run => [run.id, run.maxAltitude]))
      .toEqual([['first-run', 111], ['second-run', 222]]);
    const notes: string[] = [];
    const flightData = flightDataForExport({
      importedDocument: summaryDocument(opened),
      runs: importedSummaryRuns(opened),
      savedConfigs: opened.configs.map(config => ({ id: config.id, name: config.name, isDefault: config.isDefault, motors: {} })),
      activeConfigId: 'A', assigned: [], mountIds: [], designKey: '', conditionsKey: '',
      model: { aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false },
      hasNozzle: false, hardwareDeltaKg: 0, motorSetKeyOf: () => '', primaryMountOf: () => null,
    }, undefined, notes);
    expect(notes).toEqual(['This copy leaves out 1 additional app flight summary. Keep the original .ork, if you still have it, to retain it.']);
    const saved = exportOrk({ ...opened, launch: DEFAULT_CONDITIONS, configs: opened.configs,
      activeConfigId: 'A', flightData });
    const reopened = importOrk(saved);
    expect(reopened.storedSimulations).toEqual([
      expect.objectContaining({ configId: 'A', status: 'outdated', data: expect.objectContaining({ runId: 'first-run', maxAltitude: 111 }) }),
    ]);
    expect(importedSummaryRuns(reopened).map(run => [run.id, run.maxAltitude])).toEqual([['first-run', 111]]);
    expect(preservedSimulationExtensions(reopened.tree).map(owner => owner.name)).toEqual(withExtensions ? ['First', 'Second'] : []);
  });

  it('reports dropped extensions when their configuration is deleted, without moving them to the remaining one', () => {
    const opened = importOrk(fixture());
    opened.configs = opened.configs.filter(c => c.id !== 'A');
    const notes: string[] = [];
    const output = save(opened, notes);
    expect(output).not.toContain(script);
    expect(output).toContain(air);
    expect(notes.join(' ')).toMatch(/1 simulation extension.*not saved.*simulation.*no longer/i);
    expect(noteFlags(notes)).toContainEqual(expect.objectContaining({ kind: 'export-loss', tier: 'caution' }));
  });

  it('states an unmappable simulation loss, including saves without launch conditions', () => {
    const opened = importOrk(fixture(sim('missing', script)));
    const notes: string[] = [];
    expect(save(opened, notes)).not.toContain(script);
    expect(notes.join(' ')).toMatch(/1 simulation extension.*not saved/i);
    const noLaunch: string[] = [];
    exportOrk({ ...importOrk(fixture()), launch: undefined, notes: noLaunch });
    expect(noLaunch.join(' ')).toMatch(/2 simulation extensions.*not saved/i);
  });

  it('keeps a dry unnamed configuration with extensions, and maps the no-config fallback', () => {
    const dry = fixture(sim('A', script)).replace('<name>A</name></motorconfiguration>', '</motorconfiguration>')
      .replace('<motorconfiguration configid="B"><name>B</name></motorconfiguration>', '');
    expect(importOrk(dry).configs).toHaveLength(1);
    expect(save(importOrk(dry))).toContain(script);
    const untagged = dry.replace('<configid>A</configid>', '');
    expect(importOrk(untagged).configs).toHaveLength(1);
    expect(save(importOrk(untagged))).toContain(script);
    expect(save(importOrk(fixture(sim('', script), false)))).toContain(script);
    const noConfigs = save(importOrk(fixture(sim('', script) + sim('', air), false)));
    expect(noConfigs).toContain(script);
    expect(noConfigs).toContain(air);
  });

  it('refuses aggregate extension XML beyond 1 MiB, counting UTF-8 bytes across simulations', () => {
    const block = `<extension extensionid="unknown"><entry>${'é'.repeat(270000)}</entry></extension>`;
    expect(() => importOrk(fixture(sim('A', block) + sim('B', block))))
      .toThrow(/simulation extension.*1,048,576.*bytes/i);
    expect(save(importOrk(fixture(sim('A', block))))).toContain(block);
  });

  it('keeps unknown ids and Java code, ignores lookalikes in comments, and never executes scripts', () => {
    const executed = vi.fn();
    vi.stubGlobal('__extensionExecuted', executed);
    const java = '<extension extensionid="info.openrocket.core.simulation.extension.impl.JavaCode"/>';
    const unknown = '<extension extensionid="custom.Unknown"><entry type="string">&lt;script&gt;</entry></extension>';
    const opened = importOrk(fixture(sim('A', script + java + unknown + '<!-- <extension/> -->')));
    const output = save(opened);
    expect(opened.notes.join(' ')).toContain('3 simulation extensions');
    expect(opened.notes.join(' ')).toContain('Java code');
    expect(opened.notes.join(' ')).toContain('custom.Unknown');
    for (const block of [script, java, unknown]) expect(output).toContain(block);
    expect(executed).not.toHaveBeenCalled();
  });

  it.each(['zip', 'gzip'] as const)('preserves raw extension bytes from a %s .ork', format => {
    const bytes = format === 'zip' ? zipSync({ 'rocket.ork': strToU8(fixture()) }) : gzipSync(strToU8(fixture()));
    const xml = save(importOrk(bytes.buffer as ArrayBuffer));
    expect(xml).toContain(script);
    expect(xml).toContain(air);
  });

  it('does not call a disabled script enabled, and retains its language and flag', () => {
    const disabled = script.replace('>true</entry>', '>false</entry>').replace('>JavaScript<', '>Groovy<');
    const opened = importOrk(fixture(sim('A', disabled)));
    expect(opened.notes.join(' ')).toContain('Groovy script');
    expect(opened.notes.join(' ')).not.toContain('desktop OpenRocket would run');
    expect(save(opened)).toContain(disabled);
  });

  it.each(['<wrapper>', '<wrapper><simulation>'])('keeps ignored nested Air-start ignored after save (%s)', wrapper => {
    const close = wrapper === '<wrapper>' ? '</wrapper>' : '</simulation></wrapper>';
    const input = fixture(sim('A', wrapper + air + close));
    // SingleSimulationHandler only recognizes direct children; DelegatorHandler
    // skips unknown wrappers and their descendants in OpenRocket 24.12.
    expect(simulations(input)[0]!.querySelectorAll(':scope > extension')).toHaveLength(0);
    const opened = importOrk(input);
    const output = save(opened);
    expect(simulations(output).flatMap(s => Array.from(s.querySelectorAll(':scope > extension')))).toHaveLength(0);
    expect(output).not.toContain(air);
    expect(preservedSimulationExtensions(importOrk(output).tree)).toHaveLength(0);
    expect(opened.notes.join(' ')).toMatch(/nested simulation extension.*not preserved.*save/i);
    expect(opened.notes.join(' ')).not.toContain('Air-start');
    expect(opened.notes.join(' ')).not.toContain('the app keeps them');
    const note = noteFlags(opened.notes).find(n => n.kind === 'I02.nested-dropped')!;
    expect(note.tier).toBe('caution');
    const explanation = explanationFor(note.kind);
    expect(explanation.meaning).toMatch(/simulation extension.*inside other elements/i);
    expect(explanation.meaning).toMatch(/not preserved.*save/i);
    expect(explanation.remedy).toMatch(/original.*file/i);
    expect(explanation.remedy).toMatch(/direct.*simulation/i);
    expect(explanation.remedy).not.toMatch(/standalone design/i);
  });

  it('preserves direct extension payloads while omitting wrapped siblings', () => {
    const nested = '<extension extensionid="custom.Container"><entry>' + air + '</entry></extension>';
    const opened = importOrk(fixture(sim('A', '<wrapper>' + air + '</wrapper>' + script + nested)));
    const output = save(opened);
    const direct = simulations(output).flatMap(s => Array.from(s.querySelectorAll(':scope > extension')));
    expect(direct.map(e => e.getAttribute('extensionid'))).toEqual([
      'info.openrocket.core.simulation.extension.impl.ScriptingExtension', 'custom.Container',
    ]);
    expect(output).toContain(script);
    expect(output).toContain(nested);
    expect(opened.notes.join(' ')).toContain('This file contains 2 simulation extensions');
    expect(opened.notes.join(' ')).toMatch(/1 nested simulation extension.*not preserved.*save/i);
    expect(opened.notes.join(' ')).not.toContain('Air-start');
  });

  it('refuses corrupt or oversized raw XML restored from a session before emitting it', () => {
    for (const raw of ['<rocket/>', '<extension/></simulation><simulation><extension/>', '<extension><broken></extension>',
      `<extension>${'x'.repeat(1024 * 1024)}</extension>`]) {
      const opened = importOrk(fixture());
      const stored = preservedSimulationExtensions(opened.tree);
      stored[0]!.xml[0] = raw;
      expect(() => save(opened)).toThrow(/simulation extension.*(invalid|bytes)/i);
    }
  });

  it('Dec26:S1a-2 refuses an oversized owner ID on a stored simulation extension', () => {
    const opened = importOrk(fixture());
    const [stored] = preservedSimulationExtensions(opened.tree);
    stored!.configId = 'x'.repeat(1025);
    expect(() => preservedSimulationExtensions(opened.tree)).toThrow(/stored simulation extensions are invalid/i);
  });

  it.each([['.rkt', exportRkt], ['.CDX1', exportCdx1]] as const)('reports %s extension loss', (format, writer) => {
    const opened = importOrk(fixture());
    const notes: string[] = [];
    expect(writer({ name: opened.name, tree: opened.tree, notes })).not.toContain('<extension');
    expect(notes.join(' ')).toContain(`Simulation extensions are not carried in ${format}`);
  });
});


it('S1a-5 keeps a nested openrocket inside an extension opaque on open and save', () => {
  const opaque = '<extension extensionid="nested"><openrocket><simulations><simulation/></simulations></openrocket></extension>';
  const r = importOrk(fixture(sim('A', opaque)));
  expect(preservedSimulationExtensions(r.tree)).toHaveLength(1);
  expect(preservedSimulationExtensions(r.tree)[0]!.xml).toEqual([opaque]);
  expect(save(r)).toContain(opaque);
  expect(preservedSimulationExtensions(importOrk(save(r)).tree)[0]!.xml).toEqual([opaque]);
});

it('saves and reopens the simulation boundary and refuses one extra configuration', () => {
  const extension = '<extension extensionid="test"/>';
  const r = importOrk(fixture(sim('A', extension).repeat(1000)).replace('<motorconfiguration configid="B"><name>B</name></motorconfiguration>', ''));
  const saved = save(r);
  expect(preservedSimulationExtensions(importOrk(saved).tree)).toHaveLength(1000);
  const configs = [...r.configs!, { id: 'extra', name: 'Extra', motors: {}, isDefault: false }];
  expect(() => exportOrk({ ...r, configs, launch: { ...DEFAULT_CONDITIONS, ...r.launch },
    activeConfigId: r.chosenConfigId }))
    .toThrow(/^This design would save 1,001 simulations, past the 1,000 the app will open\./);
});

it('parity fixture distinguishes root simulations from extension descendants', () => {
  const doc = parseXml(CONFORMANCE_DOCS['docChains']!, 'Invalid parity fixture');
  expect(doc.querySelectorAll('openrocket > simulations > simulation')).toHaveLength(3);
  expect(doc.documentElement.querySelectorAll(':scope > simulations > simulation')).toHaveLength(2);
  expect(CONFORMANCE_QUERIES).toContainEqual({ doc: 'docChains', from: [], op: 'qsa',
    arg: ':scope > simulations > simulation' });
});
