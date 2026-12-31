export interface CuratedCurveFile {
  readonly motorId: string;
  readonly simfileId: string;
  readonly reason: string;
  readonly ruledOn: string;
  readonly source: string;
  readonly removedOn?: string;
}
export const PREFERRED_CURVE_FILES: readonly CuratedCurveFile[];
export const HELD_PREFERRED_CURVE_FILES: readonly Pick<CuratedCurveFile, 'motorId' | 'simfileId' | 'reason'>[];
export function isPreferredFlightCurve(motorId: string, simfileId: unknown): boolean;
export const QUARANTINED_CURVE_FILES: readonly CuratedCurveFile[];
export function isQuarantinedCurveFile(simfileId: unknown): boolean;
export function withholdsPublishedCurve(motorId: string, files?: readonly { motorId: string; removedOn?: string }[]): boolean;
export function makeCurveFlightRules(
  preferred: readonly Pick<CuratedCurveFile, 'motorId' | 'simfileId'>[],
  held: readonly Pick<CuratedCurveFile, 'motorId' | 'simfileId'>[],
  quarantined: readonly Pick<CuratedCurveFile, 'simfileId'>[],
): { isPreferredFlightCurve: typeof isPreferredFlightCurve; isQuarantinedCurveFile: typeof isQuarantinedCurveFile };
export function curveQuarantineVersion(motorId: string): string;
export function hasTraceableCurveId(motorId: string, id: unknown): boolean;
export function simfileCreatedDate(simfileId: unknown): string | undefined;
export function hasCurveCurationMetadata(file: { simfileId?: unknown; preferred?: unknown; fileCreated?: unknown }): boolean;
