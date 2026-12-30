// @vitest-environment node
import { afterAll, beforeAll, expect, it } from 'vitest';
import { simulateFile } from './simulateFile.js';
import { setXmlParser } from './xmlParse.js';
import { jsXmlParser } from './xmlParseJs.js';
import { importOrk } from './orkFile.js';
import { motorOpenCautions } from './importApply.js';
import { IMPERIAL_UNITS } from '../prefs/units.js';
/** EXIT-BOUND-2: a 41 mm rocket on a 38 mm J510W with a nozzle extension. */
const ork = (motorExit = '', stageExit = '') => new TextEncoder().encode(`<?xml version="1.0"?><openrocket version="1.11" creator="OpenRocket 26.11"><rocket><name>Ext</name>
<motorconfiguration configid="a" default="true"/><subcomponents><stage><name>S</name>${stageExit}<subcomponents>
<nosecone><name>N</name><length>0.25</length><thickness>0.002</thickness><shape>ogive</shape><aftradius>0.0205</aftradius><material type="bulk" density="1850">Fiberglass</material></nosecone>
<bodytube><name>B</name><length>1.1</length><thickness>0.0013</thickness><radius>0.0205</radius><material type="bulk" density="1600">Carbon</material>
<motormount><ignitionevent>automatic</ignitionevent><ignitiondelay>0</ignitiondelay><overhang>0</overhang><motor configid="a"><type>reload</type><manufacturer>AeroTech</manufacturer><designation>J510W</designation><diameter>0.038</diameter><length>0.5842</length><delay>none</delay>${motorExit}</motor></motormount>
<subcomponents><trapezoidfinset><name>F</name><fincount>3</fincount><thickness>0.003</thickness><crosssection>airfoil</crosssection><rootchord>0.12</rootchord><tipchord>0.05</tipchord><sweeplength>0.07</sweeplength><height>0.045</height><position type="bottom">0</position><material type="bulk" density="1600">Carbon</material></trapezoidfinset>
<masscomponent><name>M</name><packedlength>0.1</packedlength><packedradius>0.015</packedradius><mass>0.5</mass><position type="top">0.05</position></masscomponent></subcomponents></bodytube>
</subcomponents></stage></subcomponents></rocket><simulations><simulation status="outdated"><name>s</name><conditions><configid>a</configid><launchrodlength>3</launchrodlength><launchaltitude>4000</launchaltitude><atmosphere model="isa"/></conditions></simulation></simulations></openrocket>`);
beforeAll(() => setXmlParser(jsXmlParser));
afterAll(() => setXmlParser(null));

it('S7b-g4 formats the refusal in Motor dimensions and keeps its caution code', () => {
  const xml = new TextDecoder().decode(ork('<nozzleexitdiameter>0.0508</nozzleexitdiameter>'));
  const out = importOrk(xml, { units: IMPERIAL_UNITS });
  const text = out.notes.find(note => note.includes('but the case is'))!;
  expect(text).toContain('states a 2 in nozzle exit, but the case is 1.49606 in wide');
  expect(motorOpenCautions([text, text])).toMatchObject([{ kind: 'I11.motor-nozzle-exit-too-wide' }]);
});

it('S7b-g4 distinguishes close widths just outside the half-micrometre allowance', () => {
  const open = (exit: number) => importOrk(ork(`<nozzleexitdiameter>${exit}</nozzleexitdiameter>`), { units: IMPERIAL_UNITS });
  expect(open(0.0380004).notes.some(note => note.includes('ignored this exit'))).toBe(false);
  const warning = open(0.0380006).notes.find(note => note.includes('but the case is'))!;
  expect(warning).toContain('1.49609 in nozzle exit, but the case is 1.49606 in wide');
});

it('leaves out a stated exit wider than the case, says to type it, and flies a typed one', async () => {
  const tag = '<nozzleexitdiameter>0.04</nozzleexitdiameter>';
  const fly = async (motorExit?: string, stageExit?: string) => {
    const out = await simulateFile(ork(motorExit, stageExit), 'extension.ork');
    return { apogee: out.result.summary.maxAltitude, notes: out.importNote.text.split('\n').filter(line => line.includes('but the case is')) };
  };
  const [plain, stated, typed] = [await fly(), await fly(tag), await fly('', tag)];
  expect(plain.notes).toEqual([]);
  expect(stated.apogee).toBe(plain.apogee);
  expect(stated.notes).toEqual(['Motor “J510W”: the file states a 40 mm nozzle exit, but the case is 38 mm wide. The app ignored this exit. '
    + 'If the motor has a nozzle extension, set the stage’s nozzle exit diameter in the design.']);
  expect(typed.apogee / plain.apogee).toBeGreaterThan(1.05);
}, 30_000);
