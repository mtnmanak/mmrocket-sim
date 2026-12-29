// Public fields only. The bundled provenance and alternative assembly drawings name local files.
export const MOTOR_FIELDS = [
  'motorId', 'manufacturer', 'designation', 'catalogDesignation', 'commonName', 'caseFamily', 'docFamily',
  'casingDiameterMm', 'nozzlePartNo', 'exitDiameterM', 'exitDiameterIn', 'throatDiameterM', 'throatDiameterIn',
  'exitSource', 'exitConfidence', 'confidenceNote', 'throatVariants', 'exitAmbiguous', 'exitPickedBy', 'customExitNote',
];
export const ALTERNATIVE_FIELDS = ['nozzlePartNo', 'exitDiameterM', 'exitDiameterIn', 'throatDiameterM', 'lomDescription'];
export const MEDUSA_FIELDS = ['openOuterThroats', 'outerCountAssumed', 'centerExitIn', 'outerExitIn', 'centerThroatIn', 'outerThroatIn'];

function pick(row, fields) {
  return Object.fromEntries(fields.filter(field => field in row).map(field => [field, row[field]]));
}

export function projectNozzleRow(row) {
  return { ...pick(row, MOTOR_FIELDS),
    ...(row.alternatives ? { alternatives: row.alternatives.map(alternative => ({
      ...pick(alternative, ALTERNATIVE_FIELDS),
      ...(alternative.medusa ? { medusa: pick(alternative.medusa, MEDUSA_FIELDS) } : {}),
    })) } : {}),
    ...(row.medusa ? { medusa: pick(row.medusa, MEDUSA_FIELDS) } : {}),
  };
}
