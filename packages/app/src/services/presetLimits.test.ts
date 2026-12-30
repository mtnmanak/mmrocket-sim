import { describe, expect, it } from 'vitest';
import type { ComponentNode, ComponentType } from '@online-openrocket/engine';
import { limitPatch } from '../tree/sanitize.js';
import { csvToPresets, KIND_FOR_TYPE, loadPresets, presetPatch, type Preset } from './presets.js';

/**
 * A PRESET PICK WRITES INSIDE THE LIMITS TABLE (seam review of audit
 * 2026-09-22). The table is enforced by the property panel's typed commit and
 * by the load boundary's sanitize pass; a pick went through neither, so the
 * catalogue and a user's own CSV could store what both forbid — and a restored
 * session then repaired it with no note, on a value the current build wrote.
 */
describe('limitPatch — a preset patch brought inside the limits table', () => {
  const coupler = { id: 'c1', type: 'tubecoupler', name: 'Coupler', length: 0.05, thickness: 0.0005 } as ComponentNode;

  it("repairs a row's negative wall, in the words a reopened file gives", () => {
    // My parts CSV carries the wall directly, without requiring a catalogue bore.
    const [row] = csvToPresets('kind,manufacturer,partNo,description,outsideDiameter,length,thickness,savedComponent\n'
      + 'TubeCoupler,My parts,Test,Tube coupler,0.0286512,0.03175,-0.010668,true\n');
    const patch = presetPatch('tubecoupler', row!, undefined, undefined, { saved: true });
    expect(patch['thickness']).toBeCloseTo(-0.010668, 9);
    const notes: string[] = [];
    const fixed = limitPatch(coupler, patch, notes);
    expect(fixed['thickness']).toBe(0);
    expect(fixed['outerRadius']).toBe(patch['outerRadius']);
    expect(notes).toEqual(['“My parts Test”: wall thickness -10.668 mm (-0.42 in) cannot be negative — set to 0 mm (0 in).']);
  });

  it('S10b-b1 refuses a catalogue coupler whose bore exceeds its outside diameter', () => {
    // The original HTC-11 fixture reproduced upstream dimensions, not a usable pick.
    const row: Preset = { kind: 'TubeCoupler', manufacturer: 'SEMROC', partNo: 'HTC-11', description: 'Tube coupler',
      insideDiameter: 0.0499872, outsideDiameter: 0.0286512, length: 0.03175 };
    const notes: string[] = [];
    expect(presetPatch('tubecoupler', row, undefined, undefined, { notes })).toEqual({});
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('Both diameters were left unchanged; the catalogue part was not applied.');
  });

  it('caps a CSV canopy of a million shroud lines, which weighed 540 kg', () => {
    const [row] = csvToPresets('kind,manufacturer,partNo,description,diameter,lineCount\n'
      + 'PARACHUTE,Me,BIG,Hostile,0.6,1000000\n') as Preset[];
    const chute = { id: 'p1', type: 'parachute', name: 'Chute', diameter: 0.3 } as ComponentNode;
    const notes: string[] = [];
    const fixed = limitPatch(chute, presetPatch('parachute', row!), notes);
    expect(fixed['lineCount']).toBeLessThan(1000000);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/^“Me BIG”: line count 1000000 is over the limit of \d+ \(.*\) — set to \d+\.$/);
  });

  it("reads a CSV's numbers as decimals, as every design-file reader does", () => {
    // Number() read "0x10" as 16 — a 16 m canopy from a hex typo — where the
    // file readers' parseDecimal (audit 2026-09-22) and desktop's
    // Double.parseDouble both refuse it; the numeric caution refuses the import.
    const notes: string[] = [];
    const [row] = csvToPresets('kind,manufacturer,partNo,description,diameter,lineCount,lineLength\n'
      + 'Parachute,Me,HEX,Typo,0x10,0b110,1.5e-1\n', notes) as Preset[];
    expect(row).toBeUndefined();
    expect(notes.join(' ')).toMatch(/HEX.*diameter.*dot-decimal/);
    expect(notes.join(' ')).toContain('This row was skipped');
    const valid = csvToPresets('kind,manufacturer,partNo,lineLength\nParachute,Me,EXP,1.5e-1\n');
    expect(valid[0]!['lineLength']).toBe(0.15);
  });

  /**
   * THE SCREEN, on the SHIPPED catalogue (review of the seam fixes, 2026-09-22):
   * a row the pick has to repair is a row that is wrong, and the repair stores
   * a part that is not the catalogue's. HTC-11 formerly picked a coupler that
   * weighs nothing. The row is corrected at its source, and this keeps a
   * regeneration from bringing it, or one like it, back.
   */
  it('every row the shipped catalogue offers picks inside the limits table', async () => {
    const presets = await loadPresets();
    const offenders: string[] = [];
    // Rows that the pick refuses because their bore is not smaller than the outside. A regeneration that
    // brings another one fails here.
    const refused: string[] = [];
    for (const [type, kind] of Object.entries(KIND_FOR_TYPE) as [ComponentType, string][]) {
      for (const row of presets.filter((p) => p.kind === kind)) {
        const notes: string[] = [];
        limitPatch({ id: 'n', type } as ComponentNode, presetPatch(type, row, undefined, undefined, { notes }), offenders);
        if (notes.some(n => n.includes('inside diameter is not smaller'))) refused.push(`${row.manufacturer} ${row.partNo}`);
      }
    }
    expect(presets.length).toBeGreaterThan(4000);
    expect(offenders, offenders.join('\n')).toEqual([]);
    expect([...new Set(refused)].sort()).toEqual(['AeroTech CP-1.9', 'AeroTech CP-2.6', 'Quest CR2924, Q14022', 'SEMROC RA-55-70']);
  });

  it('hands back the same patch, and no note, when nothing is out of limits', () => {
    const patch = { name: 'X', length: 0.1, thickness: 0.001 };
    const notes: string[] = [];
    expect(limitPatch(coupler, patch, notes)).toBe(patch);
    expect(notes).toEqual([]);
  });
});
