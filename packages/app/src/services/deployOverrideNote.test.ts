// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { deployOverrideNote, describeDeployment, flightParameterOverrideNote, sameDeployment, type DeploySetting } from './deployOverrideNote.js';
import { exportOrk, importOrk } from './orkFile.js';
import { resolveFlightState } from './flightState.js';

it('J4 S7b-g9 rounds separation and ignition note delays', () => {
  for (const kind of ['separation', 'ignition'] as const) {
    const tuple = kind === 'separation' ? { separationEvent: 'burnout', separationAltitude: 0, separationDelay: 0.1 + 0.2 }
      : { event: 'burnout' as const, delay: 0.1 + 0.2 };
    const note = flightParameterOverrideNote(kind, 'part', tuple, tuple, null);
    expect(note).toContain('+ 0.3 s');
    expect(note).not.toContain('000000000');
  }
});

it('Dec21:S3c-b9 omits a dormant Never delay from the import receipt', () => {
  const never = { event: 'never' as const, delay: 5 };
  const launch = { event: 'launch' as const, delay: 1 };
  const receipt = flightParameterOverrideNote('ignition', 'Mount', launch, never, 'Test');
  expect(receipt).toContain('it uses Never,');
  expect(receipt).not.toContain('5 s');
});

it('Dec21:S3c-b9 omits dormant Never delays for deployment and separation', () => {
  const deployment = { deployEvent: 'NEVER', deployDelay: 5, deployAltitude: 200 };
  expect.soft(describeDeployment(deployment)).toBe('Never');
  const separation = { separationEvent: 'never', separationDelay: 5, separationAltitude: 200 };
  const receipt = flightParameterOverrideNote('separation', 'Booster', { ...separation, separationEvent: 'apogee' }, separation, 'Test');
  expect(receipt).toContain('it uses Never,');
});

it.each(['never', 'burnout'])('Dec21:S3c-b9 keeps dormant overrides on import without an override note (%s)', event => {
  const xml = lem('', '', false)
    .replaceAll(/<deployevent>(altitude|ejection)<\/deployevent>/g, '<deployevent>never</deployevent>')
    .replace('<deployaltitude>200.0</deployaltitude><deploydelay>0.0</deploydelay>',
      '<deployaltitude>200.0</deployaltitude><deploydelay>5</deploydelay>')
    .replace('</subcomponents></rocket>', `<stage><separationevent>never</separationevent>
      <separationconfiguration configid="cfg-a"><separationevent>never</separationevent><separationdelay>5</separationdelay></separationconfiguration>
      <subcomponents><bodytube><motormount mmrignitions='[["cfg-a","never",5]]'><ignitionevent>${event}</ignitionevent>
      </motormount></bodytube></subcomponents></stage></subcomponents></rocket>`);
  const opened = importOrk(xml);
  const config = opened.configs.find(c => c.id === opened.chosenConfigId)!;
  expect(Object.values(config.deployments)).toEqual([expect.objectContaining({ deployDelay: 5 })]);
  expect(Object.values(config.separations)).toEqual([expect.objectContaining({ separationDelay: 5 })]);
  expect(Object.values(config.ignitions ?? {})).toEqual([{ event: 'never', delay: 5 }]);
  expect(opened.notes.filter(t => /overrides (?:the deployment|separation|ignition)/.test(t))).toEqual([]);
});

const effective = (r: ReturnType<typeof importOrk>) => resolveFlightState(r.tree,
  r.configs.map(c => ({ ...c, motors: {} })), r.chosenConfigId, {}, {}).tree;

it.each(['', '  '])('S7b-g4 r2 names cleared subjects in deployment, separation and ignition notices (%j)', name => {
  const own = { separationEvent: 'ejection', separationDelay: 0, separationAltitude: 200 };
  expect(flightParameterOverrideNote('separation', name, own, { ...own, separationDelay: 1 }, null)).toContain('for Stage:');
  const ignition = { event: 'launch' as const, delay: 0 };
  expect(flightParameterOverrideNote('ignition', name, ignition, { ...ignition, delay: 1 }, null)).toContain('for Motor mount:');
});

it.each(['', '  '].flatMap(name => ['parachute', 'streamer'].map(kind => ({ name, kind }))))(
  'S7b-g4 r2 names a cleared recovery subject directly (%j)', ({ name, kind }) => {
    const setting = { deployEvent: 'apogee', deployDelay: 0, deployAltitude: 0 };
    expect(deployOverrideNote([{ name, kind, own: setting, flown: { ...setting, deployDelay: 1 } }], null))
      .toContain(`${kind === 'parachute' ? 'Parachute' : 'Streamer'} flies at`);
  });

/**
 * A recovery device whose flight configuration overrides its own deployment
 * (2026-10-10, @atestani's LEM-1-2026 re-saved by Eric in desktop OR 24.12):
 * the component setting says 300 ft, the configuration says ejection charge.
 * Desktop OR's dialog shows the first and flies the second; so does the app,
 * and now it says so.
 */
const ALT_300: DeploySetting = { deployEvent: 'altitude', deployAltitude: 91.44, deployDelay: 0 };
const EJECTION: DeploySetting = { deployEvent: 'ejection', deployAltitude: 200, deployDelay: 0 };

/** The LEM-1-2026_2 shape: two chutes, own setting 300 ft, default configuration overrides to ejection. */
function lem(configName = '', extraConfig = '', secondChute = true): string {
  const chute = (name: string) => `
            <parachute><name>${name}</name><diameter>0.9144</diameter><cd>auto</cd>
              <deployevent>altitude</deployevent><deployaltitude>91.44</deployaltitude><deploydelay>0.0</deploydelay>
              <deploymentconfiguration configid="cfg-a">
                <deployevent>ejection</deployevent><deployaltitude>200.0</deployaltitude><deploydelay>0.0</deploydelay>
              </deploymentconfiguration>
            </parachute>`;
  return `<openrocket version="1.10" creator="OpenRocket 24.12"><rocket>
    <name>LEM</name>
    ${extraConfig}
    <motorconfiguration configid="cfg-a" default="true">${configName ? `<name>${configName}</name>` : ''}
      <stage number="0" active="true"/></motorconfiguration>
    <subcomponents><stage><name>Sustainer</name><subcomponents>
      <nosecone><name>N</name><length>0.1</length><thickness>0.002</thickness>
        <shape>ogive</shape><aftradius>0.044</aftradius></nosecone>
      <bodytube><name>B</name><length>0.4</length><thickness>0.006</thickness><radius>0.044</radius>
        <subcomponents>${chute('Parachute')}${secondChute ? chute('Parachute') : ''}</subcomponents>
      </bodytube>
    </subcomponents></stage></subcomponents></rocket></openrocket>`;
}

const overrideNotes = (notes: readonly string[]) => notes.filter((n) => n.startsWith('Recovery: '));

describe('sameDeployment', () => {
  it('ignores the altitude unless the event is altitude, and compares the delay', () => {
    expect(sameDeployment(EJECTION, { ...EJECTION, deployAltitude: 91.44 })).toBe(true);
    expect(sameDeployment(ALT_300, { ...ALT_300, deployAltitude: 100 })).toBe(false);
    expect(sameDeployment(EJECTION, { ...EJECTION, deployDelay: 1 })).toBe(false);
    expect(sameDeployment(EJECTION, ALT_300)).toBe(false);
  });

  it('RECOV-CASE compares the event the way the kernel reads it, case-blind', () => {
    // "Altitude" and "altitude" fly the same; at a different altitude they do not.
    expect(sameDeployment({ ...ALT_300, deployEvent: 'Altitude' }, ALT_300)).toBe(true);
    expect(sameDeployment({ ...ALT_300, deployEvent: 'ALTITUDE' }, { ...ALT_300, deployAltitude: 100 })).toBe(false);
    expect(sameDeployment({ ...EJECTION, deployEvent: 'Ejection' }, EJECTION)).toBe(true);
    // Unsupported spellings fly the same ejection fallback.
    expect(sameDeployment({ ...EJECTION, deployEvent: 'lowerstageseparation' }, EJECTION)).toBe(true);
  });
});

describe('describeDeployment', () => {
  it('uses the Deploy at labels, with metres and feet for an altitude and a delay when set', () => {
    expect(describeDeployment(EJECTION)).toBe('Motor ejection charge');
    expect(describeDeployment(ALT_300)).toBe('Altitude (descending), 91.44 m (300 ft)');
    expect(describeDeployment({ deployEvent: 'apogee', deployAltitude: 0, deployDelay: 1.5 })).toBe('Apogee + 1.5 s');
    expect(describeDeployment({ ...ALT_300, deployEvent: 'Altitude' })).toBe('Altitude (descending), 91.44 m (300 ft)');
    expect(describeDeployment({ ...EJECTION, deployEvent: 'APOGEE' })).toBe('Apogee');
    expect(describeDeployment({ ...EJECTION, deployEvent: 'lowerstageseparation' }))
      .toBe('Motor ejection charge (file value “lowerstageseparation” is kept; the app uses the motor ejection charge)');
  });
});

describe('deployOverrideNote', () => {
  it('keeps file-supplied names and unknown events on one note line', () => {
    const note = deployOverrideNote([{ name: 'Chute\nFORGED', kind: 'parachute', own: ALT_300,
      flown: { ...EJECTION, deployEvent: 'foo\nFORGED' } }], 'Config\nFORGED')!;
    expect(note).not.toContain('\n');
    expect(note).toContain('Motor ejection charge');
    expect(note).toContain('file value');
  });
  it('says nothing when nothing is overridden', () => {
    expect(deployOverrideNote([], null)).toBeNull();
  });

  it('counts identical devices once and names both settings and Reset in the panel', () => {
    const o = { name: 'Parachute', kind: 'parachute', own: ALT_300, flown: EJECTION };
    const note = deployOverrideNote([o, o], null)!;
    expect(note).toContain('Parachute (×2) flies at Motor ejection charge, not at its own setting (Altitude (descending), 91.44 m [300 ft])');
    expect(note).toContain('Recovery: The flight configuration this file opens with overrides');
    // CFG-3: both settings, and Reset, live on Motors & Configuration's Recovery rows.
    expect(note).toContain('The Recovery section on Motors & Configuration shows both');
    expect(note).not.toContain('parachute panel');
    expect(note).toContain("Reset to own setting there returns this configuration to the component's own setting");
    expect(note).not.toContain('The app shows and flies the override');
  });
});

describe('importOrk — a configuration that overrides a recovery device', () => {
  it('retains defaults, resolves the override, and says so once for both chutes', () => {
    const r = importOrk(lem());
    const chutes = r.tree.components[0]!.children![1]!.children!;
    expect(chutes.map((c) => c['deployEvent'])).toEqual(['altitude', 'altitude']);
    expect(effective(r).components[0]!.children![1]!.children!.map(c => c['deployEvent'])).toEqual(['ejection', 'ejection']);
    const notes = overrideNotes(r.notes);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('Parachute (×2) flies at Motor ejection charge');
    expect(notes[0]).toContain('91.44 m [300 ft]');
  });

  it('names the configuration when the file names it', () => {
    expect(overrideNotes(importOrk(lem('JLCR flight')).notes)[0]).toContain('Recovery: Flight configuration “JLCR flight” overrides');
  });

  it('is silent when the override repeats the component setting (every file the app saves)', () => {
    const same = lem().replace(/<deployevent>ejection<\/deployevent>/g, '<deployevent>altitude</deployevent>')
      .replace(/<deployaltitude>200.0<\/deployaltitude>/g, '<deployaltitude>91.44</deployaltitude>');
    expect(overrideNotes(importOrk(same).notes)).toEqual([]);
  });

  it('Dec21:S7b-b9 retains a sub-millisecond override without a flight-change caution', () => {
    const xml = lem('', '', false).replace('<deployevent>altitude</deployevent>', '<deployevent>apogee</deployevent>')
      .replace('<deployevent>ejection</deployevent>', '<deployevent>apogee</deployevent>')
      .replace('<deployaltitude>200.0</deployaltitude><deploydelay>0.0</deploydelay>',
        '<deployaltitude>200.0</deployaltitude><deploydelay>0.0005</deploydelay>');
    const opened = importOrk(xml);
    expect(opened.tree.components[0]!.children![1]!.children![0]!.deployDelay).toBe(0);
    expect(effective(opened).components[0]!.children![1]!.children![0]!.deployDelay).toBe(0.0005);
    expect(overrideNotes(opened.notes)).toEqual([]);
  });

  it('is silent when only a configuration the file does NOT open with overrides', () => {
    const other = lem('', '', false).replace('configid="cfg-a">\n', 'configid="cfg-z">\n')
      .replace('<deploymentconfiguration configid="cfg-a">', '<deploymentconfiguration configid="cfg-z">');
    const withZ = other.replace('<name>LEM</name>',
      '<name>LEM</name><motorconfiguration configid="cfg-z"><stage number="0" active="true"/></motorconfiguration>');
    const r = importOrk(withZ);
    expect(r.tree.components[0]!.children![1]!.children![0]!['deployEvent']).toBe('altitude');
    expect(overrideNotes(r.notes)).toEqual([]);
  });

  it('opens the app\'s own save with both settings and the same override note', () => {
    const first = importOrk(lem());
    const saved = exportOrk({ name: first.name, tree: first.tree, motors: first.motors, configs: first.configs, activeConfigId: first.chosenConfigId });
    const again = importOrk(saved);
    expect(again.tree.components[0]!.children![1]!.children!.map((c) => c['deployEvent'])).toEqual(['altitude', 'altitude']);
    expect(effective(again).components[0]!.children![1]!.children!.map(c => c['deployEvent'])).toEqual(['ejection', 'ejection']);
    expect(overrideNotes(again.notes)).toEqual(overrideNotes(first.notes));
  });
});
