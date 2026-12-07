import { expect, it } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { meshExportNotes, shroudWidthNotice } from './meshExportNotes.js';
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

it('discloses a shroud omitted because its mounting surface has zero radius', () => {
  const tree: RocketTree = { components: [{ type: 'bodytube', outerRadius: 0, children: [
    { type: 'fairing', length: 0.08, width: 0.025, height: 0.02 },
  ] }] };
  expect(meshExportNotes(tree).join(' ')).toMatch(/zero radius.*omitted.*3D view.*whole-rocket mesh exports/);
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
