export interface CuratedCurveFile {
  readonly motorId: string;
  readonly simfileId: string;
  readonly reason: string;
  readonly ruledOn: string;
  readonly source: string;
}
export const PREFERRED_CURVE_FILES: readonly CuratedCurveFile[];
export const QUARANTINED_CURVE_FILES: readonly CuratedCurveFile[];
export const SIMFILE_OBJECT_ID: RegExp;
export function isQuarantinedCurveFile(simfileId: unknown): boolean;
export function curveQuarantineVersion(motorId: string): string;
export function simfileCreatedDate(simfileId: unknown): string | undefined;
export function hasCurveCurationMetadata(file: { simfileId?: unknown; preferred?: unknown; fileCreated?: unknown }): boolean;
