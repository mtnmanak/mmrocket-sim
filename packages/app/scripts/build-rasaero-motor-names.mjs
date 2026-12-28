import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { requireOpenrocketSrc } from '../../../scripts/openrocket-src.mjs';

// CDX1-NAMES-1: copy only the RASP header's name, maker and dimensions.
export function rasaeroMotorNameRows(text) {
  const rows = new Map();
  for (const line of text.split(/\r?\n/)) {
    const header = line.split(';', 1)[0].trim().split(/\s+/);
    if (header.length !== 7) continue;
    const [name, diameter, length, , propellant, loaded, maker] = header;
    const diameterMm = Number(diameter), lengthMm = Number(length);
    if (![diameterMm, lengthMm].every(value => Number.isFinite(value) && value > 0)
        || ![propellant, loaded].every(value => Number.isFinite(Number(value)) && Number(value) >= 0)
        || Number(loaded) < Number(propellant)) continue;
    const row = [maker, name, diameterMm, lengthMm];
    rows.set(JSON.stringify(row), row);
  }
  return [...rows.values()];
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { source: { type: 'string' } } });
  const path = 'core/src/main/resources/datafiles/thrustcurves/RASAero/RASAero_Motors.eng';
  const root = requireOpenrocketSrc(values.source, 'build-rasaero-motor-names');
  const rows = rasaeroMotorNameRows(readFileSync(join(root, path), 'latin1'));
  if (!rows.length) throw new Error(`No motor headers in ${path}`);
  const source = `OpenRocket 24.12 (GPL-3.0-or-later), ${path}. Maker abbreviation, exact name, case diameter and length in mm, for opening and saving .CDX1.`;
  const data = `{
  "source": ${JSON.stringify(source)},
  "motors": [
${rows.map(row => `    ${JSON.stringify(row)}`).join(',\n')}
  ]
}\n`;
  writeFileSync(new URL('../src/data/rasaeroMotorNames.json', import.meta.url), data, 'utf8');
  console.log(`Wrote ${rows.length} RASAero motor name records.`);
}
