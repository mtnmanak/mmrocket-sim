import { expect, it } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { meshExportNotes, shroudWidthNotice, surfaceOmissionNotes } from './meshExportNotes.js';
import { IMPERIAL_UNITS } from '../prefs/units.js';
import { buildPieces } from '../tree/pieces.js';

it.each([true, false])('S4a-8 omits a collapsed shroud and discloses it (conformal=%s)', conformal => {
  const shroud: ComponentNode = { type: 'fairing', name: 'Camera', length: 0.08,
    width: 0.025, height: 0.02, conformal };
  const tree: RocketTree = { components: [{ type: 'bodytube', length: 0.2, outerRadius: 0, children: [shroud] }] };
  expect.soft(buildPieces(tree).pieces).toHaveLength(0);
  expect(meshExportNotes(tree)[0]).toMatch(/omitted.*no usable width/i);
});

it('discloses a zero-length shroud omitted from the view and shell exports', () => {
  const tree: RocketTree = { components: [{ type: 'bodytube', outerRadius: 0.027, children: [
    { type: 'fairing', name: 'Camera\nplate', length: 0, width: 0.025, height: 0.02 },
  ] }] };
  expect(meshExportNotes(tree).join(' ')).toMatch(/Cameraplate.*zero length.*omitted.*mass and drag/);
});

it.each(['length', 'width', 'height'])('Dec21:S4b-8 discloses a drag bump with zero %s in mesh exports', dim => {
  const bump: ComponentNode = { type: 'protuberance' as ComponentNode['type'], name: 'Aft\nbump',
    length: 0.02, width: 0.02, height: 0.01, [dim]: 0 };
  const tree: RocketTree = { components: [{ type: 'bodytube', children: [bump] }] };
  expect(buildPieces(tree).pieces.some(piece => piece.key.startsWith('prot'))).toBe(false);
  expect(meshExportNotes(tree)).toEqual([expect.stringMatching(new RegExp(`Aftbump.*zero ${dim}.*omitted`))]);
  expect(meshExportNotes({ components: [{ type: 'bodytube', children: [{ ...bump, [dim]: 0.02 }] }] })).toEqual([]);
});

it('Dec21:S4b-8 discloses collapsed external hardware, with a bounded drawing summary', () => {
  const children: ComponentNode[] = [
    { type: 'launchlug', id: 'lug', name: 'Tail lug', length: 0, outerRadius: 0.0022 },
    { type: 'railbutton', name: 'Forward button', outerDiameter: 0, totalHeight: 0.0097 },
    { type: 'ellipticalfinset', name: 'Fins', thickness: 0 },
    { type: 'launchlug', name: 'Forward lug', length: 0.02, outerRadius: 0 },
    { type: 'railbutton', name: 'Aft button', totalHeight: 0 },
    { type: 'launchlug', name: 'Good lug' },
  ];
  const tree: RocketTree = { components: [{ type: 'bodytube', length: 0.3, outerRadius: 0.02, children }] };
  const notes = surfaceOmissionNotes(tree);
  expect(notes.summary).toBe('Not drawn: "Tail lug" (length 0), "Forward button" (outer diameter 0), "Fins" (thickness 0) and 2 more.');
  expect(notes.details).toHaveLength(5);
  expect(notes.details[3]).toContain('“Forward lug” has zero outer diameter');
  expect(notes.details[4]).toContain('“Aft button” has zero total height');
  expect(meshExportNotes(tree)).toEqual(notes.details);
  expect(surfaceOmissionNotes(tree, new Set(['lug'])).summary).not.toContain('Tail lug');
  const pieces = buildPieces(tree).pieces;
  expect(pieces.filter(piece => piece.key.startsWith('lug'))).toHaveLength(1);
  expect(pieces.some(piece => /^(rbtn|fin)/.test(piece.key))).toBe(false);
});

it('Dec21:S4b-8 names a freeform fin omitted because its outline has no area', () => {
  const fin: ComponentNode = { type: 'freeformfinset', name: 'Flat fins', thickness: 0.003,
    points: [[0, 0], [0.04, 0], [0.10, 0]] };
  const tree = (node: ComponentNode): RocketTree => ({ components: [{ type: 'bodytube',
    length: 0.3, outerRadius: 0.02, children: [node] }] });
  const flat = tree(fin);
  expect(buildPieces(flat).pieces).toHaveLength(1);
  const notes = surfaceOmissionNotes(flat);
  expect(notes.summary).toBe('Not drawn: "Flat fins" (no area).');
  expect(notes.details).toEqual([expect.stringMatching(/Flat fins.*no area.*omitted/)]);
  expect(meshExportNotes(flat)).toEqual(notes.details);
  const restored = tree({ ...fin, points: [[0, 0], [0.04, 0.02], [0.10, 0]] });
  expect(surfaceOmissionNotes(restored)).toEqual({ summary: null, details: [] });
  expect(meshExportNotes(restored)).toEqual([]);
});

it('says where the 3D view leaves out a sound fin whose edge runs through a curved body', () => {
  const at = (height: number): RocketTree => ({ components: [{ type: 'stage', id: 's', children: [
    { type: 'transition', id: 't', length: 0.16, foreRadius: 0.03, aftRadius: 0.06, shape: 'ogive', children: [
      { type: 'freeformfinset', id: 'f', name: 'Low fins', finCount: 3, thickness: 0.003, position: { method: 'bottom', offset: 0 },
        points: [[0, 0], [0.0768, height], [0.1307, height], [0.1493, 0]] }] }] }] });
  for (const [height, drawn] of [[0.0215, false], [0.06, true]] as const) {
    const tree = at(height);
    expect(buildPieces(tree).pieces.some(piece => piece.key.includes('f'))).toBe(drawn);
    expect(surfaceOmissionNotes(tree, undefined, true).summary)
      .toBe(drawn ? null : 'Not drawn: "Low fins" (an edge runs through the body).');
    expect(meshExportNotes(tree).join()).toMatch(drawn ? /^$/ : /^“Low fins”: where it sits on the body, an edge of this fin runs through the body\./);
    // The side and Aft views draw it, so they stay silent.
    expect(surfaceOmissionNotes(tree)).toEqual({ summary: null, details: [] });
  }
});

it('Dec21:S4b-8 names just the diameter when a tube fin has zero outer diameter', () => {
  const tree: RocketTree = { components: [{ type: 'bodytube', outerRadius: 0.012, children: [
    { type: 'tubefinset', name: 'Tail tubes', length: 0.05, outerRadius: 0, thickness: 0.001 },
  ] }] };
  const notes = surfaceOmissionNotes(tree);
  expect(notes.summary).toBe('Not drawn: "Tail tubes" (outer diameter 0).');
  expect(notes.details).toEqual([expect.stringMatching(/Tail tubes.*zero outer diameter and is omitted/)]);
  expect(meshExportNotes(tree)).toEqual(notes.details);
});

it('Dec21:S4b-12 keeps tube fins on a resolved automatic transition out of the omission notices', () => {
  const tree: RocketTree = { components: [{ type: 'stage', children: [
    { type: 'bodytube', length: 0.3, outerRadius: 0.025 },
    { type: 'transition', length: 0.09, children: [{ type: 'tubefinset', length: 0.05, thickness: 0.001 }] },
    { type: 'bodytube', length: 0.3, outerRadius: 0.02 },
  ] }] };
  expect(buildPieces(tree).pieces.some(piece => piece.key.startsWith('tubefin'))).toBe(true);
  expect(surfaceOmissionNotes(tree)).toEqual({ summary: null, details: [] });
  expect(meshExportNotes(tree)).toEqual([]);
});

it('discloses a shroud omitted because its mounting surface has zero radius', () => {
  const tree: RocketTree = { components: [{ type: 'bodytube', outerRadius: 0, children: [
    { type: 'fairing', length: 0.08, width: 0.025, height: 0.02 },
  ] }] };
  expect(meshExportNotes(tree).join(' ')).toMatch(/zero radius.*omitted.*3D view.*whole-rocket mesh exports/);
  // The drawings name it too, and say it once.
  expect(surfaceOmissionNotes(tree)).toEqual({ summary: 'Not drawn: "Camera shroud" (mounting radius 0).', details: meshExportNotes(tree) });
  tree.components[0]!['outerRadius'] = 0.012;
  expect(surfaceOmissionNotes(tree)).toEqual({ summary: null, details: [] });
});

it('S4a-b2 discloses the capped width, including shrouds on pods', () => {
  const shroud: ComponentNode = { type: 'fairing', name: 'Camera\n[bad]', width: 0.025 };
  const tree: RocketTree = { components: [{ type: 'stage', children: [{ type: 'bodytube', outerRadius: 0.03,
    children: [{ type: 'podset', children: [{ type: 'bodytube', outerRadius: 0.012, children: [shroud] }] }] }] }] };
  const notes = meshExportNotes(tree);
  expect(notes).toHaveLength(1);
  expect(notes[0]).toMatch(/23.52 mm.*25 mm/);
  expect(notes[0]).toMatch(/Aerodynamics still use the specified width/);
  expect(notes[0]).not.toContain('\n');
  expect(shroudWidthNotice(shroud, 0.012, IMPERIAL_UNITS)).toMatch(/in/);
  expect(shroudWidthNotice({ ...shroud, conformal: false }, 0.012)).toBeNull();
  expect(shroudWidthNotice({ ...shroud, width: 1, conformal: false }, 0.012)).toMatch(/48 mm/);
  const limit = 2 * 0.012 * 0.98;
  expect(shroudWidthNotice({ ...shroud, width: limit }, 0.012)).toBeNull();
  const close = shroudWidthNotice({ ...shroud, width: limit + 1e-10 }, 0.012);
  expect.soft(close).toMatch(/use a width just below the specified 23\.52 mm/);
  expect(close?.match(/23\.52 mm/g)).toHaveLength(1);
});

it('Dec26 S4b-8 discloses crossed fins omitted only by the 3D view and shell exports', () => {
  const tree: RocketTree = { components: [{ type: 'bodytube', outerRadius: 0.027, children: [
    { type: 'freeformfinset', id: 'fin', name: 'Crossed fins', thickness: 0.002,
      points: [[0, 0], [0.05, 0.04], [0.02, 0.035], [0.06, 0.01], [0.08, 0]] },
  ] }] };
  expect(buildPieces(tree).pieces.some(piece => piece.key.startsWith('fin'))).toBe(false);
  expect(surfaceOmissionNotes(tree).summary).toBeNull();
  expect(surfaceOmissionNotes(tree, undefined, true).summary).toMatch(/Crossed fins.*crosses/);
  expect(meshExportNotes(tree).join(' ')).toMatch(/Crossed fins.*crosses.*mesh exports/);
});
