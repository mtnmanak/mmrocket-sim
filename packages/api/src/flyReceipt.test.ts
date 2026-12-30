import { strFromU8, unzipSync } from 'fflate';
import { expect, it } from 'vitest';
import { parseEng } from '../../app/src/services/exMotors.js';
import { authenticatedWorker } from './auth.testSupport.js';
import { bytesOf, orkOf } from './fixtures.testSupport.js';

const reference = () => strFromU8(unzipSync(bytesOf('reference.ork'))['rocket.ork']!);
const configId = 'b61d1bfe-9ef0-4607-9756-382bf2bab907';

async function fly(xml: string) {
  const response = await authenticatedWorker.fetch(new Request('http://local/experimental/fly?filename=receipt.ork', {
    method: 'POST', body: new Uint8Array(orkOf(xml)).buffer,
  }), {}, { waitUntil() {} });
  const out = await response.json();
  expect(response.status, out.error?.message).toBe(200);
  return out;
}

it('S8a-b4 reports the mass basis that the run used', async () => {
  const xml = reference();
  expect(await fly(xml)).toMatchObject({ massBasis: 'pad', notes: { padMass: null } });
  const weighed = xml.replace('<rocket>', `<rocket><measuredpadmass configid="${configId}">0.06</measuredpadmass>`);
  expect(await fly(weighed)).toMatchObject({ massBasis: 'airframe' });
  const measured = xml.replace('<rocket>', '<rocket><measuredmass>0.1</measuredmass>');
  expect(await fly(measured)).toMatchObject({ massBasis: null });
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
