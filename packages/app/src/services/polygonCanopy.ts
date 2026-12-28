/**
 * RKT-POLY-1: a canopy with straight sides is measured across its corners, in RockSim files and in the parts catalogue. The app flies round
 * canopies, so such a one opens with the diameter of the circle that has the polygon's area: this times the diameter across the corners.
 * 1 for anything that is not a polygon.
 */
export function polygonDiameterScale(sides: number): number {
  return Number.isSafeInteger(sides) && sides >= 3 ? Math.sqrt(sides * Math.sin(2 * Math.PI / sides) / (2 * Math.PI)) : 1;
}
