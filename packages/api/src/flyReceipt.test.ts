import { strFromU8, unzipSync } from 'fflate';
import { expect, it } from 'vitest';
import { parseEng } from '../../app/src/services/exMotors.js';
import { simulateFile } from '../../app/src/services/simulateFile.js';
import { authenticatedWorker } from './auth.testSupport.js';
import { bytesOf, orkOf } from './fixtures.testSupport.js';

const reference = () => strFromU8(unzipSync(bytesOf('reference.ork'))['rocket.ork']!);
const configId = 'b61d1bfe-9ef0-4607-9756-382bf2bab907';

async function fly(xml: string, filename = 'receipt.ork') {
  const body = filename.endsWith('.rkt') ? new TextEncoder().encode(xml) : orkOf(xml);
  const response = await authenticatedWorker.fetch(new Request(`http://local/experimental/fly?filename=${filename}`, {
    method: 'POST', body: new Uint8Array(body).buffer,
  }), {}, { waitUntil() {} });
  const out = await response.json();
  expect(response.status, out.error?.message).toBe(200);
  return out;
}

const measured = '<measuredmass>0.1</measuredmass>';
const pad = (kg: number) => `<measuredpadmass configid="${configId}">${kg}</measuredpadmass>`;

it.each([
  ['neither', '', 'pad'],
  ['airframe only', measured, 'pad'],
  ['pad only', pad(0.06), 'airframe'],
  ['both', measured + pad(0.15), null],
  ['airframe and an implausible pad mass', measured + pad(0.06), 'pad'],
  ['airframe and a pad mass for an unknown configuration', measured + pad(0.15).replace(configId, 'missing'), 'pad'],
])('S8a-b4 reports the mass basis with %s weighed', async (_label, figures, massBasis) => {
  const xml = reference().replace('<rocket>', `<rocket>${figures}`);
  expect(await fly(xml)).toMatchObject({ massBasis, notes: { padMass: null } });
});

it('S8a-b4 reports an unweighed pad when the recorded motor set is stale', async () => {
  const xml = reference().replace('<rocket>', `<rocket>${measured}${pad(0.15)}`)
    .replace(/<innertube>[\s\S]*?<\/innertube>/, tube => tube + tube
      .replace('<name>Inner Tube</name>', '<name>Unavailable mount</name>')
      .replace(/<id>[^<]*<\/id>/, '<id>unavailable-mount</id>')
      .replace(/<digest>[^<]*<\/digest>/, '')
      .replace('<designation>C6</designation>', '<designation>Fixture-Missing-C6</designation>'));
  expect((await simulateFile(orkOf(xml), 'receipt.ork')).build.hardware.state).toBe('stale-set');
  expect(await fly(xml)).toMatchObject({ massBasis: 'pad' });
});

it('S8a-b4 reports an unweighed pad for a RockSim file with a known airframe mass', async () => {
  const xml = new TextDecoder().decode(bytesOf('TubeFins2.rkt'))
    .replace('<UseKnownMass>0</UseKnownMass>', '<UseKnownMass>1</UseKnownMass>')
    .replace('<Stage3Mass>0.</Stage3Mass>', '<Stage3Mass>120</Stage3Mass>');
  expect(await fly(xml, 'receipt.rkt')).toMatchObject({ massBasis: 'pad',
    notes: { import: { text: expect.stringContaining('This file states a measured mass') } } });
});

it('Dec21:S8a-b1 reports both guide lengths and the recorded single-button reason', async () => {
  const xml = reference().replace('<innertube>', '<railbutton><name>One button</name><outerdiameter>0.0097</outerdiameter>'
    + '<instancecount>1</instancecount></railbutton><innertube>')
    .replace('<simulations>', `<simulations><simulation status="notsimulated"><name>Rail</name><conditions>
      <configid>${configId}</configid><launchrodlength>1.5</launchrodlength><launchguideallowance>true</launchguideallowance>
      </conditions></simulation>`);
  expect(await fly(xml)).toMatchObject({ enteredRodLengthM: 1.5, guidedLengthM: 0, launchGuideReason: 'single-button' });
});

it('Dec21:S7a-b1 omits the mount first ignited after landing', async () => {
  const xml = reference().replace(/<innertube>[\s\S]*?<\/innertube>/, tube => tube + tube
    .replace('Inner Tube', 'Late mount')
    .replace(/<id>[^<]*<\/id>/, '<id>late-mount</id>')
    .replaceAll('<ignitionevent>automatic', '<ignitionevent>launch')
    .replaceAll('<ignitiondelay>0.0', '<ignitiondelay>1000'));
  const out = await fly(xml);
  expect(out.motors).toMatchObject([{ mount: 'Inner Tube' }]);
  expect(out.motors[0]).not.toHaveProperty('litAfterLanding');
});

it('Dec21:S8a-1 distinguishes equal names across installed EX curves, including an unlit mount', async () => {
  const motors = [18, 20].map((thrust, index) => ({
    ...parseEng(`Test-C 18 70 5 0.01 0.025 Fixture\n0 0\n0.1 ${thrust}\n1 0`)[0]!,
    motorId: `ex:fixture-test-c-${index + 1}`,
  }));
  const xml = reference().replace('<rocket>', `<rocket><mmrexmotors version="1">${JSON.stringify(motors)}</mmrexmotors>`)
    .replace(/<innertube>[\s\S]*?<\/innertube>/, tube => motors.map((motor, i) => tube
      .replace('Inner Tube', `Mount ${i + 1}`)
      .replace(/<id>[^<]*<\/id>/, `<id>test-mount-${i}</id>`)
      .replace(/<digest>[^<]*<\/digest>/, '')
      .replace('<manufacturer>custom</manufacturer>', '<manufacturer>Fixture</manufacturer>')
      .replace('<designation>C6</designation>', `<designation>${motor.designation}</designation><mmrexmotorid>${motor.motorId}</mmrexmotorid>`))
      .join(''));
  const { motors: both } = await fly(xml);
  expect(both.map((motor: { displayName: string }) => motor.displayName).sort()).toEqual(['EX Test-C (1)', 'EX Test-C (2)']);
  const { motors: firing } = await fly(xml.replace(/(<name>Mount 2<\/name>[\s\S]*?<\/innertube>)/,
    tube => tube.replaceAll('<ignitionevent>automatic', '<ignitionevent>never')));
  expect(firing).toEqual([both[0]]);
});
