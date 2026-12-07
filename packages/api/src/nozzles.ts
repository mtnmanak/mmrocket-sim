import { nozzleData } from '../../app/src/services/nozzleData.js';
import { projectNozzleRow } from '../../app/src/services/nozzleProjection.mjs';
import { noteStrings } from './fileStrings.js';

export async function nozzleSnapshot(ids: ReadonlySet<string>) {
  const { generated, catalogueGenerated, source, rule, motors } = (await nozzleData.load()).default;
  return noteStrings({ generated, catalogueGenerated, source, rule, motors: motors
    .filter(row => row.motorId && (!ids.size || ids.has(row.motorId)))
    .map(projectNozzleRow),
  });
}
