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

/** Keep file-readable angles as entered and wrap angles the reader would refuse. */
export function clockAngleForFile(radians: number): number {
  return validClockDegrees(degreesFromRadians(radians)) ? radians : radians % (2 * Math.PI);
}

/** FinSet and TubeFinSet use MathUtil.reducePi with Java's ties-to-even rint. */
export function finRotationForFile(radians: number): number {
  if (validClockDegrees(degreesFromRadians(radians))) return radians;
  const turns = radians / (2 * Math.PI);
  const nearest = Math.round(turns);
  const even = nearest - (nearest - turns === 0.5 && nearest % 2 !== 0 ? 1 : 0);
  const reduced = radians - even * 2 * Math.PI;
  if (!Number.isFinite(reduced)) return clockAngleForFile(radians);
  // Cancellation can leave a large residual. Keep its direction within the file limit.
  return validClockDegrees(degreesFromRadians(reduced)) ? reduced : Math.atan2(Math.sin(reduced), Math.cos(reduced));
}
