import { nozzleData } from '../../app/src/services/nozzleData.js';
import { noteStrings } from './fileStrings.js';

// Public fields only. The bundled provenance and alternative assembly drawings name local files.
const MOTOR_FIELDS = [
  'motorId', 'manufacturer', 'designation', 'catalogDesignation', 'commonName', 'caseFamily', 'docFamily',
  'casingDiameterMm', 'nozzlePartNo', 'exitDiameterM', 'exitDiameterIn', 'throatDiameterM', 'throatDiameterIn',
  'exitSource', 'exitConfidence', 'confidenceNote', 'throatVariants', 'exitAmbiguous', 'exitPickedBy', 'customExitNote',
] as const;
const ALTERNATIVE_FIELDS = ['nozzlePartNo', 'exitDiameterM', 'exitDiameterIn', 'throatDiameterM', 'lomDescription'] as const;
const MEDUSA_FIELDS = ['openOuterThroats', 'outerCountAssumed', 'centerExitIn', 'outerExitIn', 'centerThroatIn', 'outerThroatIn'] as const;

function pick<T extends object, K extends keyof T>(row: T, fields: readonly K[]): Pick<T, K> {
  return Object.fromEntries(fields.filter(field => field in row).map(field => [field, row[field]])) as Pick<T, K>;
}

export async function nozzleSnapshot(ids: ReadonlySet<string>) {
  const { generated, catalogueGenerated, source, rule, motors } = (await nozzleData.load()).default;
  return noteStrings({ generated, catalogueGenerated, source, rule, motors: motors
    .filter(row => row.motorId && (!ids.size || ids.has(row.motorId)))
    .map(row => ({ ...pick(row, MOTOR_FIELDS),
      ...(row.alternatives ? { alternatives: row.alternatives.map(alternative => pick(alternative, ALTERNATIVE_FIELDS)) } : {}),
      ...(row.medusa ? { medusa: pick(row.medusa, MEDUSA_FIELDS) } : {}),
    })),
  });
}
