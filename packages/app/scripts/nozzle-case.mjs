const lokiCaseKey = value => typeof value === 'string' ? value.trim().toLowerCase().replace(/\s*[/-]\s*/g, '/') : '';

/** A case-table reading needs the same case family in the active catalogue. */
export function nozzleCaseDiffers(motor, nozzle) {
  if (!motor || nozzle?.exitSource !== 'loki-case-table') return false;
  const currentCase = lokiCaseKey(motor.caseInfo);
  return !currentCase || currentCase !== lokiCaseKey(nozzle.caseFamily);
}
