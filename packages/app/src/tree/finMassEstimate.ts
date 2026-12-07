import type { ComponentNode } from '@online-openrocket/engine';
import { finCountOf } from './counts.js';
import { KERNEL_DEFAULT_MATERIALS, kernelNum } from './kernelDefaults.js';
import { num, numOpt } from './nodeNum.js';
import { signedArea } from './polygon.js';
import { finPlanformPoints } from './finPlanform.js';
import { cantedRootY, finOnMount, type MountSurface } from './finRoot.js';

function cantedArea(points: [number, number][], mount: MountSurface, front: number, cant: number, freeform: boolean): number {
  // FinSet samples the lower curve at its physics resolution, even on a
  // straight tube under cant. Its upper curve shares the adjusted endpoints.
  const { root, outline } = finOnMount(points, front, { ...mount, flat: false, curved: true }, 100);
  const halfChord = points.at(-1)![0] / 2;
  const canted = root.map(([x, y]): [number, number] => [x, cantedRootY(mount, front, halfChord, cant, x, y)]);
  const interior = (freeform ? outline : points).slice(1, points.length - 1);
  return Math.abs(signedArea([canted[0]!, ...interior, ...canted.slice(1).reverse()]));
}

/** Outline-only airfoil mass in kg; tabs and fillets are deliberately omitted. */
export function airfoilFinMassEstimate(node: ComponentNode, mount?: MountSurface, front = 0): number | undefined {
  const points = finPlanformPoints(node);
  if (!points) return undefined;
  const freeform = node.type === 'freeformfinset';
  const cant = Math.max(-Math.PI / 12, Math.min(Math.PI / 12, num(node, 'cant', 0)));
  const lobes = freeform && mount ? finOnMount(points, front, mount, 100).lobes : [points];
  const canted = mount && cant !== 0 && front < mount.length && front + points.at(-1)![0] > 0;
  const area = canted ? cantedArea(points, mount, front, cant, freeform)
    : lobes.reduce((sum, lobe) => sum + Math.abs(signedArea(lobe)), 0);
  const thickness = kernelNum(node, 'thickness');
  const density = numOpt(node, 'density');
  const bulkDensity = density !== undefined && density > 0 ? density : KERNEL_DEFAULT_MATERIALS.bulk.density;
  // FinSet.CrossSection.AIRFOIL's volume factor, independent of the drawing law.
  const mass = finCountOf(node) * area * thickness * bulkDensity * 0.85;
  return Number.isFinite(area) && area > 0 && Number.isFinite(thickness) && thickness > 0
    && Number.isFinite(mass) && mass > 0 ? mass : undefined;
}
