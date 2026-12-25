// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { inlineXmlCdata } from '../src/services/xmlUtil.ts';

it('preserves comments containing CDATA openers while inlining real text', () => {
  const xml = '<r><!-- example <![CDATA[ --><Name><![CDATA[Fabric & thread]]></Name></r>';
  const doc = new DOMParser().parseFromString(inlineXmlCdata(xml), 'text/xml');
  expect(doc.querySelector('parsererror')).toBeNull();
  expect(doc.querySelector('Name').textContent).toBe('Fabric & thread');
});
