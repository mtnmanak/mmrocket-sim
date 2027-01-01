// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { loadRasaeroMotorNames, matchDbMotor, type MotorDbEntry } from './motorDb.js';
import { MOTOR_MATCH_POLICY, type MotorMatchContext } from './motorMatchPolicy.js';
import { importCdx1 } from './rasaeroFile.js';
import { resolveDbRow } from './motorMatch.js';
import { setXmlParser } from './xmlParse.js';
import { jsXmlParser } from './xmlParseJs.js';

vi.mock('../data/rasaeroMotorNames.json', () => ({
  default: { motors: [['AMW', 'K700BB', 52, 400]] },
}));

it('F7-2 keeps the historical advice unless the RASAero list established the motor', async () => {
  const row: MotorDbEntry = {
    motorId: MOTOR_MATCH_POLICY.blueBaboonK700, designation: 'K700BB', commonName: 'K700',
    manufacturerAbbrev: 'AMW', diameter: 52, length: 400, impulseClass: 'K', avgThrustN: 700,
    delays: 'P', propInfo: 'Blue Baboon', totImpulseNs: 1500, totalWeightG: 1500, availability: 'regular',
    burnTimeS: 2, propWeightG: 750, type: 'SU',
  };
  const context: MotorMatchContext = { source: 'rasaero', rasaeroCase: { maker: 'AMW', name: 'K700BB' } };
  const historical = /RockSim used K700BB/;
  const find = (rows = [row], evidence = context) => matchDbMotor('K700BB', undefined, rows, 'AMW', evidence);
  expect(find()?.reason).toMatch(historical);
  await loadRasaeroMotorNames();
  expect(find()?.motor.motorId).toBe(row.motorId);
  expect(find()?.reason ?? '').not.toMatch(historical);
  expect(find([{ ...row, length: 510 }])?.reason).toMatch(historical);
  expect(find([row, { ...row, motorId: 'another-row', availability: 'OOP' }])?.reason).toMatch(historical);
  expect(find([row], { source: 'rocksim' })?.reason).toMatch(historical);
  setXmlParser(jsXmlParser);
  const cdx = importCdx1(`<RASAeroDocument><RocketDesign><BodyTube><PartType>BodyTube</PartType>
    <Length>20</Length><Diameter>3</Diameter></BodyTube></RocketDesign><SimulationList><Simulation>
    <SustainerEngine>K700BB  (AMW)</SustainerEngine></Simulation></SimulationList></RASAeroDocument>`,
  { catalogue: [row] });
  const ref = Object.values(cdx.motors)[0]!;
  expect(ref.matchContext?.rasaeroCase?.name).toBe('K700BB');
  expect(resolveDbRow(ref, { catalogue: [row] }).how?.reason ?? '').not.toMatch(historical);
});
