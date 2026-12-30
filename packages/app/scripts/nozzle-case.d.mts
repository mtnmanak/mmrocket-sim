export function nozzleCaseDiffers(
  motor: { caseInfo?: string | null } | undefined,
  nozzle: { exitSource?: string; caseFamily?: string },
): boolean;
