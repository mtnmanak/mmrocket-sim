// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import type { ComponentNode } from '@online-openrocket/engine';
import { exportOrk, importOrk } from './orkFile.js';
import { MAX_DIMENSION_M } from '../tree/schema.js';

// J5-S3: desktop RingComponent.getComponentMass includes N, but its override
// replaces that aggregate once (MassCalculation.calculateStructure). These
// passing preservation tests refute the lane's per-instance export hypothesis.
// Only radius rings support line counts. Thickness rings inherit the single
// instance from RocketComponent and desktop's loader ignores their count tags.
it.each(['centeringring', 'bulkhead', 'tubecoupler', 'engineblock'])('J5-S3 preservation (passes on base): %s counts follow desktop type support', type => {
  const xml = `<openrocket version="1.10"><rocket><name>Instances</name><subcomponents><stage><subcomponents>
    <bodytube><radius>0.03</radius><length>0.5</length><subcomponents><${type}><name>Repeated</name>
    <length>0.005</length><instancecount>3</instancecount><instanceseparation>0.1</instanceseparation>
    <overridemass>0.06</overridemass><massoverridden>true</massoverridden>
    </${type}></subcomponents></bodytube></subcomponents></stage></subcomponents></rocket></openrocket>`;
  const part = (tree: ReturnType<typeof importOrk>['tree']) => tree.components[0]!.children![0]!.children![0]!;
  const loaded = importOrk(xml);
  if (type === 'centeringring' || type === 'bulkhead') {
    expect(loaded.notes.join(' ')).toContain('simulation uses every copy and its spacing');
    expect(loaded.notes.join(' ')).not.toContain('simulation currently show one');
  }
  const check = (node: ComponentNode) => {
    expect(node).toMatchObject({ type, overrideMass: 0.06 });
    if (type === 'centeringring' || type === 'bulkhead') {
      expect(node).toMatchObject({ instanceCount: 3, instanceSeparation: 0.1 });
    } else {
      expect(node.instanceCount).toBeUndefined();
      expect(node.instanceSeparation).toBeUndefined();
    }
  };
  check(part(loaded.tree));
  check(part(importOrk(exportOrk({ tree: loaded.tree, name: 'Instances' })).tree));
});

// Characterization of the existing import clamp; kernel signed offsets are guarded by RadiusRingInstancesTest.
it.each(['centeringring', 'bulkhead'])('J5-S3 characterization (passes on base): %s spacing remains signed and bounded on import', type => {
  for (const spacing of [-0.1, 0, 0.1, -1e6, 1e6]) {
    const xml = `<openrocket version="1.10"><rocket><subcomponents><stage><subcomponents>
      <bodytube><radius>0.03</radius><length>0.5</length><subcomponents><${type}>
      <length>0.005</length><instancecount>3</instancecount><instanceseparation>${spacing}</instanceseparation>
      </${type}></subcomponents></bodytube></subcomponents></stage></subcomponents></rocket></openrocket>`;
    const loaded = importOrk(xml);
    const part = loaded.tree.components[0]!.children![0]!.children![0]!;
    expect(part.instanceSeparation ?? 0).toBe(Math.min(MAX_DIMENSION_M, Math.max(-MAX_DIMENSION_M, spacing)));
    expect(part.instanceCount).toBe(3);
  }
});
