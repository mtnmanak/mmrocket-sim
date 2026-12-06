/**
 * Desktop OpenRocket 24.12 built-in materials, extracted verbatim from
 * info.openrocket.core.database.Databases, plus documented app-only additions.
 * Densities: BULK kg/m3, SURFACE kg/m2, LINE kg/m. Upstream names/values stay
 * unchanged; app-only names travel in .ork with their explicit density.
 */

export interface MaterialDef {
  name: string;
  displayName?: string;
  /** kg/m3 (bulk), kg/m2 (surface) or kg/m (line). */
  density: number;
  group: string;
}

// WEST SYSTEM Six10 Thickened Epoxy Adhesive TDS: cured SG 1.18,
// rounded to a typical silica fillet paste. Eric's default ruling, 2026-10-08.
export const DEFAULT_FILLET_MATERIAL: MaterialDef = {
  name: 'Epoxy + silica (fillet paste)', density: 1200, group: 'ADHESIVES',
};

export const BULK_MATERIALS: MaterialDef[] = [
  { name: 'Acrylic', density: 1190, group: 'PLASTICS' },
  { name: 'Aluminum', density: 2700, group: 'METALS' },
  { name: 'Balsa', density: 170, group: 'WOODS' },
  { name: 'Basswood', density: 500, group: 'WOODS' },
  { name: 'Birch', density: 670, group: 'WOODS' },
  { name: 'Brass', density: 8600, group: 'METALS' },
  { name: 'Cardboard', density: 680, group: 'PAPER' },
  { name: 'Carbon fiber', density: 1780, group: 'COMPOSITES' },
  { name: 'Cork', density: 240, group: 'WOODS' },
  { name: 'Delrin', density: 1420, group: 'PLASTICS' },
  { name: 'Depron (XPS)', density: 40, group: 'FOAMS' },
  { name: 'Fiberglass', density: 1850, group: 'COMPOSITES' },
  { name: 'Kraft phenolic', density: 950, group: 'COMPOSITES' },
  { name: 'Maple', density: 755, group: 'WOODS' },
  { name: 'Nylon', density: 1150, group: 'FIBERS' },
  { name: 'Paper (office)', density: 820, group: 'PAPER' },
  { name: 'Pine', density: 530, group: 'WOODS' },
  { name: 'Plywood (birch)', density: 630, group: 'WOODS' },
  { name: 'Polycarbonate (Lexan)', density: 1200, group: 'PLASTICS' },
  { name: 'Polystyrene', density: 1050, group: 'PLASTICS' },
  { name: 'PVC', density: 1390, group: 'PLASTICS' },
  { name: 'Spruce', density: 450, group: 'WOODS' },
  { name: 'Steel', density: 7850, group: 'METALS' },
  { name: 'Styrofoam (generic EPS)', density: 20, group: 'FOAMS' },
  // Databases.java:68. Missed in the original transcription and found by the
  // 2026-09-05 audit's row-by-row diff — the one row of 81 that was absent.
  { name: 'Styrofoam "Blue foam" (XPS)', density: 32, group: 'FOAMS' },
  { name: 'Titanium', density: 4500, group: 'METALS' },
  { name: 'Quantum tubing', density: 1050, group: 'PLASTICS' },
  { name: 'Blue tube', density: 1300, group: 'COMPOSITES' },
  { name: 'PLA - 100% infill', density: 1250, group: 'PLASTICS' },
  { name: 'PETG - 100% infill', density: 1250, group: 'PLASTICS' },
  { name: 'ABS - 100% infill', density: 1050, group: 'PLASTICS' },
  // Adhesives are mixed/cured systems, not filler powders. ADHESIVES is local
  // catalogue metadata; omit it from .ork, like other newly selected materials.
  // Desktop 24.12 accepts the name + density as custom, but not an unknown group.
  // WEST SYSTEM 105/205 and 105/207 TDS; Devcon 5 Minute Epoxy TDS: cured 1100-1180.
  { name: 'Epoxy, unfilled (cured)', density: 1150, group: 'ADHESIVES' },
  DEFAULT_FILLET_MATERIAL,
  // WEST SYSTEM 404 High-Density TDS: peanut-butter mix; cured/mixed unspecified.
  { name: 'Epoxy + high-density filler', density: 1290, group: 'ADHESIVES' },
  // WEST SYSTEM 403 Microfibers TDS: peanut-butter mix; cured/mixed unspecified.
  { name: 'Epoxy + microfibers', density: 1080, group: 'ADHESIVES' },
  // WEST SYSTEM 410 Microlight TDS (2013): cured 105/206 mix, 430-530; not phenolic powder.
  { name: 'Epoxy + microballoons', density: 450, group: 'ADHESIVES' },
  // Glenmarc G5000 RocketPoxy data sheet: mixed SG 1.50; no published cured figure.
  // Epoxy loses roughly 1% mass during cure; that is not a measured cured density.
  { name: 'RocketPoxy', density: 1500, group: 'ADHESIVES' },
];

export const SURFACE_MATERIALS: MaterialDef[] = [
  { name: 'Ripstop nylon', density: 0.067, group: 'FABRICS' },
  { name: 'Mylar', density: 0.021, group: 'PLASTICS' },
  { name: 'Polyethylene (thin)', density: 0.015, group: 'PLASTICS' },
  { name: 'Polyethylene (heavy)', density: 0.04, group: 'PLASTICS' },
  { name: 'Silk', density: 0.06, group: 'FABRICS' },
  { name: 'Paper (office)', density: 0.08, group: 'PAPER' },
  { name: 'Cellophane', density: 0.018, group: 'PLASTICS' },
  { name: 'Cr\u00eape paper', density: 0.025, group: 'PAPER' },
];

export const LINE_MATERIALS: MaterialDef[] = [
  { name: 'Thread (heavy-duty)', density: 0.0003, group: 'THREADS_LINES' },
  { name: 'Elastic cord (round 2 mm, 1/16 in)', density: 0.0018, group: 'THREADS_LINES' },
  { name: 'Elastic cord (flat 6 mm, 1/4 in)', density: 0.0043, group: 'THREADS_LINES' },
  { name: 'Elastic cord (flat 12 mm, 1/2 in)', density: 0.008, group: 'THREADS_LINES' },
  { name: 'Elastic cord (flat 19 mm, 3/4 in)', density: 0.0012, group: 'THREADS_LINES' },
  { name: 'Elastic cord (flat 25 mm, 1 in)', density: 0.0016, group: 'THREADS_LINES' },
  // ── The two corrected alternatives (owner's ruling, 2026-09-07: "yes") ────
  //
  // The two rows directly above are WRONG, and wrong upstream. OpenRocket
  // 24.12's own table (`Databases.java:86-90`) rises 0.0018 → 0.0043 → 0.0080
  // with width and then collapses to 0.0012 at 19 mm — a 3/4 in flat elastic
  // lighter than a 1/16 in round one. They are transcribed faithfully and are
  // NOT ours to edit: `.ork` exchange matches a material by NAME, so silently
  // changing what "Elastic cord (flat 19 mm, 3/4 in)" weighs would make our
  // files disagree with the desktop's on the same named material. That is why
  // `materials.test.ts` pins them and `check-upstream.mjs` watches them.
  //
  // These are the way out that costs no parity: NEW names, so nothing that
  // already exists changes meaning, and a design that uses one still opens
  // correctly on the desktop — the `.ork` writer emits the density as an
  // attribute on the material element (`orkFile.ts`, `<material type="line"
  // density="…">`), so desktop takes the number from the file and creates a
  // custom material for the unrecognised name.
  //
  // THE VALUES ARE DERIVED FROM UPSTREAM'S OWN CONSISTENT POINTS, not invented:
  // a straight line through its 6 mm (0.0043) and 12 mm (0.0080) entries gives
  // 0.000617 kg/m per mm of width and reads 0.0123 at 19 mm and 0.0160 at
  // 25 mm. That is independently the listed values with the decimal point moved
  // one place (0.0012 → 0.012, 0.0016 → 0.016, both within 2.5 %), which is
  // what the error looks like. Flat elastic is a constant-thickness ribbon, so
  // mass per length scaling with width is the right model.
  //
  // WHY IT MATTERS: 30 ft of 3/4 in flat elastic is an ordinary mid/high-power
  // harness. At the upstream figure the app weighs it at 11.0 g; at this one,
  // 112 g. `recoveryMass.ts` derives the recovery weight from `massEmpty`, so
  // the upstream value sizes the canopy against a rocket ~100 g light — the
  // direction that undersizes it.
  { name: 'Elastic cord, corrected (flat 19 mm, 3/4 in)', density: 0.0123, group: 'THREADS_LINES' },
  { name: 'Elastic cord, corrected (flat 25 mm, 1 in)', density: 0.0160, group: 'THREADS_LINES' },
  { name: 'Braided nylon (2 mm, 1/16 in)', density: 0.001, group: 'THREADS_LINES' },
  { name: 'Braided nylon (3 mm, 1/8 in)', density: 0.0035, group: 'THREADS_LINES' },
  { name: 'Tubular nylon (11 mm, 7/16 in)', density: 0.013, group: 'THREADS_LINES' },
  { name: 'Tubular nylon (14 mm, 9/16 in)', density: 0.016, group: 'THREADS_LINES' },
  { name: 'Tubular nylon (25 mm, 1 in)', density: 0.029, group: 'THREADS_LINES' },
  { name: 'Kevlar thread 138  (0.4 mm, 1/64 in)', density: 0.00014808, group: 'THREADS_LINES' },
  { name: 'Kevlar thread 207  (0.5 mm, 1/64 in)', density: 0.00023622, group: 'THREADS_LINES' },
  { name: 'Kevlar thread 346  (0.7 mm, 1/32 in)', density: 0.00047243, group: 'THREADS_LINES' },
  { name: 'Kevlar thread 415  (0.8 mm, 1/32 in)', density: 0.00055117, group: 'THREADS_LINES' },
  { name: 'Kevlar thread 800 (1.1 mm, 3/64 in)', density: 0.00099211, group: 'THREADS_LINES' },
  { name: 'Kevlar 12-strand (3.2 mm, 1/8 in)', density: 0.00967306, group: 'THREADS_LINES' },
  { name: 'Kevlar 12-strand (4.8 mm, 3/16 in)', density: 0.01785797, group: 'THREADS_LINES' },
  { name: 'Kevlar 12-strand (6.4 mm, 1/4 in)', density: 0.02976328, group: 'THREADS_LINES' },
  { name: 'Kevlar 12-strand (7.9 mm, 5/16 in)', density: 0.04464491, group: 'THREADS_LINES' },
  { name: 'Kevlar 12-strand (10 mm, 3/8 in)', density: 0.05952655, group: 'THREADS_LINES' },
  { name: 'Kevlar 12-strand (11 mm, 7/16 in)', density: 0.07440819, group: 'THREADS_LINES' },
  { name: 'Kevlar 12-strand (13 mm, 1/2 in)', density: 0.11607678, group: 'THREADS_LINES' },
  { name: 'Kevlar 12-strand (14 mm, 9/16 in)', density: 0.20834293, group: 'THREADS_LINES' },
  { name: 'Kevlar 12-strand (16 mm, 5/8 in)', density: 0.28721562, group: 'THREADS_LINES' },
  { name: 'Kevlar 12-strand (19 mm, 3/4 in)', density: 0.3497185, group: 'THREADS_LINES' },
  { name: 'Kevlar 12-strand (25 mm, 1 in)', density: 0.45686629, group: 'THREADS_LINES' },
  { name: 'Nylon flat webbing md. (10 mm, 3/8 in)', density: 0.00951444, group: 'THREADS_LINES' },
  { name: 'Nylon flat webbing md. (13 mm, 1/2  in)', density: 0.01334208, group: 'THREADS_LINES' },
  { name: 'Nylon flat webbing md. (16 mm, 5/8 in)', density: 0.01618548, group: 'THREADS_LINES' },
  { name: 'Nylon flat webbing lg. (14 mm, 9/16 in)', density: 0.02723097, group: 'THREADS_LINES' },
  { name: 'Nylon flat webbing lg. (25 mm, 1 in)', density: 0.03969816, group: 'THREADS_LINES' },
  // The matching IIIA reference in the Fruity Chutes catalogue specifies 1/4 in.
  { name: 'Paraline small IIIA (6.4 mm, 1.4 in)', displayName: 'Paraline small IIIA (6.4 mm, 1/4 in)', density: 0.00371829, group: 'THREADS_LINES' },
  { name: 'Elastic rubber band (flat 3.2 mm, 1/8 in)', density: 0.00297638, group: 'THREADS_LINES' },
  { name: 'Elastic rubber band (flat 6.4 mm, 1/4 in)', density: 0.00613107, group: 'THREADS_LINES' },
  { name: 'Elastic braided cord (flat 3.2 mm, 1/8 in)', density: 0.00106, group: 'THREADS_LINES' },
  { name: 'Elastic braided cord (flat 4 mm, 5/32 in)', density: 0.002, group: 'THREADS_LINES' },
  { name: 'Elastic braided cord (flat 6.4 mm, 1/4 in)', density: 0.00254, group: 'THREADS_LINES' },
  { name: 'Elastic braided cord (round 2 mm, 1/16 in)', density: 0.0035, group: 'THREADS_LINES' },
  { name: 'Elastic braided cord (round 2.5 mm, 3/32 in)', density: 0.0038, group: 'THREADS_LINES' },
  { name: 'Elastic braided cord (flat 10 mm, 3/8 in)', density: 0.00381, group: 'THREADS_LINES' },
  { name: 'Elastic braided cord (flat 13 mm, 1/2 in)', density: 0.00551172, group: 'THREADS_LINES' },
];
