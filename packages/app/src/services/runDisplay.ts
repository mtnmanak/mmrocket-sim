import { fmtSi, noticeQuantity } from '../prefs/units.js';
import type { FlownCurveReport } from './flownCurves.js';
import { noteText } from './noteField.js';
import { SHARED_RECOVERY_NAME, type DeploymentReport } from './simReport.js';

const fixed = (value: number | null | undefined, digits = 2, missing = '—') =>
  Number.isFinite(value) ? value!.toFixed(digits) : missing;

export function formatMach(value: number | null | undefined, missing = '—'): string {
  return fixed(value, 3, missing);
}

export function formatThrustToWeight(value: number | null | undefined, missing = '—'): string {
  return Number.isFinite(value) ? `${fixed(value, 1)} : 1` : missing;
}

/** The effective coefficient and, for a vented canopy, the recorded basis for it. */
export function flownCd(d: DeploymentReport, lengthUnit: string, missing = '—'): string {
  if (!Number.isFinite(d.cd)) return d.cdUnavailableReason === 'shared-name' ? `Unavailable (${SHARED_RECOVERY_NAME})` : missing;
  const flown = fixed(d.cd);
  const vented = Number.isFinite(d.spillHoleDiameter) && d.spillHoleDiameter! > 0
    && Number.isFinite(d.cdNominal) && Math.abs(d.cdNominal! - d.cd!) > 1e-9;
  if (!vented) return d.cdAutomatic ? `${flown} (auto)` : flown;
  const nominal = d.cdAutomatic ? `${fixed(d.cdNominal)} auto,` : fixed(d.cdNominal);
  const diameter = d.spillHoleDiameter!;
  const vent = lengthUnit === 'mm' ? `${fmtSi('length', lengthUnit, diameter, 3)} mm`
    : noticeQuantity('length', diameter, lengthUnit, { parenthesized: true });
  return `${flown} (${nominal} less a ${vent} vent)`;
}

export function flownCurveDisplay(curve: FlownCurveReport): { label: string; impulse: string; detail: string } {
  const comparison = curve.catalogueRatio === null ? 'catalogue total unavailable'
    : `${fixed(curve.catalogueRatio * 100, 1)}% of catalogue total (${fixed(curve.catalogueImpulseNs)} N·s)`;
  const scale = curve.curveScale
    ? ` · Scaled from ${fixed(curve.curveScale.fileNs)} N·s to the listed ${fixed(curve.curveScale.listedNs)} N·s` : '';
  return {
    label: `Flown curve for ${noteText(curve.motor)} (${noteText(curve.mount)})`,
    impulse: `${fixed(curve.impulseNs)} N·s`,
    detail: ` · ${comparison}${scale} · ${noteText(curve.source)}${curve.missingPublishedExit === true ? ' · No published nozzle exit' : ''}`,
  };
}
