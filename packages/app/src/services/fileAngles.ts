/** Preserve ordinary conversion results and avoid overflow in the intermediate product. */
export function radiansFromDegrees(degrees: number): number {
  const product = degrees * Math.PI;
  return Number.isFinite(product) ? product / 180 : degrees * (Math.PI / 180);
}

export function degreesFromRadians(radians: number): number {
  const product = radians * 180;
  return Number.isFinite(product) ? product / Math.PI : radians * (180 / Math.PI);
}

/** Huge clock angles can absorb the spacing added by each instance at placement. */
export function validClockDegrees(degrees: number): boolean {
  return Math.abs(degrees) <= 1e6;
}
