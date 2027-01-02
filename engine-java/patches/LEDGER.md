# Patch ledger

## Round 2 row 24: roll from canted fins, forcing and damping corrected together, the non-Classic default (Tier 0 row 230, 2027-01-01)

- **Ruling.** Eric, 1 January 2027: *"make the corrected roll the default in every model except Classic"*. Built on 31 December 2026 as a switch
  that was off.
- **Why.** 24.12's roll forcing uses `1 + tau`, the factor for a body at an angle of attack: 2.0 to 2.7 times the measured forcing below
  Mach 1 (Basic Finner, Allen's configuration 3, Arcas). Its damping strip uses the two-dimensional slope `2 pi / beta`: 3.5 to 14 times the measured
  damping. The steady roll rate is their ratio, 0.33 to 0.51 of the measured one from Mach 0.22 to 1.38. OpenRocket's pull 3263 changed the forcing
  alone, which lowers that further (0.50 to 0.35 at Mach 0.22). Found through @thzero's comparison of engines.
- **Change.** `FinSetCalc`: the forcing takes `kWIncidence1307`, equation 19 of NACA Report 1307; the damping strip takes the slope
  `calculateFinCNa1` gives the same fin at zero angle, at every Mach number, with each strip limited at 15 degrees and the root and tip strips at half weight (trapezoid rule; at full
  weight the sum read 0.8 to 2.7 % high). No airspeed or no finite roll rate gives 0, where 24.12 gives NaN for a fin root on the axis. That replaces
  three branches, a linear blend from Mach 0.9 to 1.5 and a jump of 2.6 times at a tip angle of 15 degrees above Mach 1.5 (ROLL-15DEG-1).
- **Default and scope.** `experimentalRollPair` is true in `BarrowmanCalculator` and in `OrkEngine.RocketCtx`; `usesRollPair()` lets it act only when
  `rogersKbf || supersonicAero`, so Rogers Kbf, Supersonic, both Hybrid endpoints and Auto take it and Classic never reads it. The model alone
  decides (`setRogersKbf` and `setSupersonicAero` drop the cached calculators when they change), nothing is switched when the model changes, and each call builds its calculator afresh. For A/B research `setExperimentalRollPair(false)`
  per rocket or `experimentalRollPair: false` per flight flies 24.12's pair. No UI, no file field. Carved base files unchanged.
- **What is still wrong.** The rate is right because two errors cancel.
  - Up to about Mach 1.3 each coefficient stays too high (forcing 1.2 to 2.2, damping 1.2 to 2.5 times the measured one): the spin-up is too quick.
  - In Kbf above Mach 1.8 both are too low on the Basic Finner (forcing 0.43 to 0.56, damping 0.48 to 0.64): the spin-up is too slow. The forcing on
    Arcas and Tomahawk went from 0.74 to 0.99 down to 0.54 to 0.69 there. In Supersonic and Hybrid it is 0.98 to 1.11 (was 1.33 to 1.55).
  - AEDC's Modified Basic Finner (short, strongly swept): the Supersonic damping goes from 6 to 16 % low to 20 to 32 % high (Mach 1.76 to 2.5).
  - Above about 10 degrees of cant the strips reach their 15 degree limit and the rate climbs steeply, because the forcing has no such limit:
    at 15 degrees the 4 inch test rocket turns 343 times a second at Mach 1.7 (161 before). No measurement goes there (ROLL-LIMIT-1).
  - The equations of rotation have no gyroscopic term (24.12's `RK4SimulationStepper`, all models; GYRO-EULER-1): the world-frame rotation rate is integrated without
    `omega x I omega`. A fast roll then changes weathercocking, drift and apogee in a way that does not follow the roll inertia, and the faster roll makes it larger:
    6 inch rocket, 4 fins, 3 degrees, 8 m/s of wind, apogee 3,003 to 3,022 m, drift at apogee 832 to 790 m (at a step of 0.01 s 3,022 and 793). Not a prediction.
  - A fin in a pod keeps its lever arm about the pod's own axis, as in 24.12 (POD-ROLL-ARM-1).
  - Cant lowers the root's outline into the tube and that adds to `finArea`, not to the strips: the damping below Mach 0.9 drops by 0.1 % at 1 degree and, on a
    low wide fin, by 21 % at 15 degrees. Left as it is.
  - Report 1307 leaves differential incidence out of its scope. Only the Basic Finner has a measured roll rate at a known cant.
  - Tube fins are untouched: their calculator has its own rule, and the bridge passes them no cant.
- **Scored again on this build** (Basic Finner, steady rate over the measured one, Mach 0.22 to 3.78): Kbf, Supersonic and Hybrid 0.86 to 1.04 (before:
  Kbf 0.33 to 1.26, Supersonic 0.37 to 2.29); Classic unchanged. A force sample flies at 20 degrees C, 343.4 m/s; the first table used 340.4 and
  read about 1 % high.
- **Who moves.** Every design with flat-fin cant in a non-Classic model. OpenRocket's two canted examples (Kbf, as opened): peak roll 6.5 to
  22.2 and 2.9 to 10.9 rad/s, apogee +1.2 and +0.5 m of 2,413 m, landing distance 65 to 104 and 46 to 71 m, stability unchanged. Time of the
  calculation: median 1.5 times at 1 degree, 1.9 at 3, 1.3 at 10 (1.1 to 2.5, longest 10 s). 432 flights with 1 to 8 fins at 1, 3 and 10 degrees
  in Kbf, Supersonic and Hybrid: no rocket with a positive stability margin aborts. A statically unstable one can go either way, because the missing gyroscopic term lets
  a fast roll hold it straight: 2 small fins, 3 degrees, margin -9.7 calibers, flew to 3.9 km and now tumbles at 110 m; 4 small fins, 1 degree, margin -2.1, tumbled and
  now flies to 3.8 km in Kbf and Hybrid.
  **Without cant a flight CAN move**, against the first version of this entry: hard pitching leaves a roll from the integration, and the
  damping gate of 24.12 (0.1 rad/s) lets the new law act on it. Old against new kernel in one process, 133 files without cant times Kbf, Supersonic,
  Hybrid and Auto: one flight moves (a three-stage .CDX1 in Hybrid, apogee -2 cm, landing distance +0.2 m). Random designs without cant in
  wind: about one in 200, and with two fins the apogee can move by hundreds of metres, because such a rocket has no restoring moment in one plane and its
  flight hangs on the roll angle. Those designs are chaotic in the OLD kernel too: up to 914 m for a step of 0.0499 instead of 0.05 s. Classic: identical in every flight
- **Golden JVM and artifact (2027-01-01, laptop, JDK 17).** All 558 earlier lines identical with the switch off and on: none of them rolls in a
  non-Classic model. Nine rows appended: `aero.rollpair.{classic, kbf, supersonic, hybrid}.{20, 3000}` and `flight.rollpair.kbf`. `difftest.mjs` (Node 24):
  2 of 567, the known flight.nozzleImpulse.default / reliefOff. Artifact: `usesRollPair` 2, `setRollPair` 4, both default initialisers read 1.
- **Evidence.** `docs/research/roll-cant-2026-12-31/` (predictions in `verdict.md` before this was built; the first build met each within 0.02, the half weights then added up to 0.03
  to the rates). Physics gate and its scripts: `gate-fable/` there.
- **App.** `PHYSICS_REVISIONS` `canted-fin-roll-v21` (flat fins with cant, every model except Classic) and `roll-damping-v20` (no cant, same models, a camera
  shroud counts as a fin, and a recorded peak roll rate of 0.01 rad/s or more, or none on record).
- **Checks.** `packages/engine/src/rollPair.test.ts`.

## CORD-25-1: a shock cord of exactly 25 mm keeps its length (2027-01-01)

- **Why.** `ShockCord.setCordLength` returns early when the new length equals `this.length`, the PACKED length. A new cord is packed to 25 mm, so a cord of
  exactly 25 mm kept the constructor's 400 mm: 0.72 g instead of 0.045 g at 1.8 g/m.
- **Change.** Bridge only (`ComponentFactory.setStatedCordLength`), no carved file: when the setter did not take the length, the packed length steps aside
  for one call and comes back. Every other cord takes the plain setter, as before. OpenRocket 24.12 itself still loses the length, and the
  note on saving an `.ork` still says so.
- **Who moves.** Designs with a cord of exactly 25 mm and no typed mass, in every model. None of the 135 tester and example files that fly moves. `PHYSICS_REVISIONS` `cord-length-25-mm-v19`.
- **Checks.** `packages/engine/src/packedRecovery.test.ts`.

## SETTLE-1: ring walls, transition shoulders and fin tabs are set once every part has its place (2026-12-31)

- **Why.** `ComponentFactory` set them while the tree was still being attached. A part then sits at its raw offset and has
  no neighbour behind it, and each of these setters clamps against a radius that depends on one of the two. A coupler,
  engine block or ring at `bottom` 0 of a nose cone was measured at the tip and flew at 0 g (audit F1-1). An automatic
  transition end read the kernel's 25 mm default, so its shoulder was cut to 50 mm (SHOULDER-AUTO-1): 10.25 g instead of
  32.04 g on a 156 mm tube. A fin tab on a widening transition was cut to the radius at the wrong station.
- **Change.** Bridge only (`api/ComponentFactory.java`, `api/OrkEngine.java`), no carved file. `attachChildren` queues these
  setters, parents first. `buildRocket` attaches the whole tree and places every part, in two events (a clipped transition
  keeps the profile of the first one). It runs the queue with events off and enables them again. One event per setter would be quadratic in the number of parts. The wall and the
  filled flag of a transition are set again there too, since the wall clamps to the wider end. Two automatic ends that face
  each other have no size in the kernel (-1, which it squares: 67 kg for a body of 32 g, in 24.12's own rule too). They now
  fly at the default radius of 25 mm, at which the app draws them.
- **Reference.** OpenRocket 24.12 itself, loading 16 designs from `.ork` files: 15 equal to 0.002 g. Eight of them were wrong
  before, and the seven that were right did not move. The sixteenth, a shoulder typed wider than its own part, is limited to that
  end here on purpose (the comment in the nose branch of `create` covers both).
- **Who moves.** 1,069 design files opened with both kernels, 18,916 parts: none. None of
  them has an automatic transition end: a new transition starts with both diameters, and the `.ork` reader turns `auto` into
  a number. Such an end comes only from a file without the tag. The automatic diameter of a coupler or ring stays automatic on import.
- **Checks.** `packages/engine/src/settledDimensions.test.ts`.

## S4b-b1: canted fin roots beyond the tube radius

- **Change.** `rocketcomponent/FinSet.java` keeps the original aft cutoff and uses
  the same zero-offset fallback ahead of the pivot when the squared radicand is
  negative. The magnitude check and the comparison of the rounded squares leave
  already-finite offsets bit-identical, including exact forward tangency.
- **Regression.** On a 50 mm OD tube, a 200 mm root at 15 degrees or a 600 mm
  root at 5 degrees put the forward corner beyond the available radius and
  yielded null fin and rocket mass and CG. The nearby 200 mm / 14.4 degree
  case stays finite. If the bridge still reports invalid mass or CG, the app
  refuses the design and names the part when identified by its own mass or CG.
- **Verification.** Rebuilt 30 December 2026; the artifact differs only in getFinCantYOffset. Regressions pass (engine 3,
  app 122). `difftest.mjs`: 2 of 558 lines on Node 24 and 3 on Node 22, the known lines (board DIFFTEST-N22), and the
  JavaScript values of every differing line are identical with the kernel before this change.

## TUMBLE-GATE-1: an airframe that turns nose first even broadside does not tumble (2026-12-28)

- **Why.** The detector of OR #3183 asks one thing: did a high angle of attack last? In still air every rocket has that just
  after apogee. So a nose-heavy rocket without a working recovery was handed to the slow tumble descent in calm air and came
  down nose first in 2 m/s of wind: 11.9 against 56.9 m/s for the test rocket. The slow figure is the unsafe one. Eric ruled on
  28 December 2026 (Tier 0 row 226): build our own rule. OpenRocket's pull 3473 is NOT ported: it changes the detector's time
  constant, leaves this case as it is, and loses the stop for a stable rocket that turns over while its motor burns.
- **Change.** `simulation/BasicEventSimulationEngine.java`: when the detector says "tumbling", `staysNoseFirst()` asks the
  flight's own aerodynamic model for the CP at 1e-4 rad and at 90 degrees, in eight roll planes over half a turn (with one or two
  fins, or one or two finned pods, the CP moves with the side that faces the wind), at the row's Mach number, at least 0.05 for the
  second, because the kernel scales body lift down below that. CP behind the recorded CG at both angles (for a separated stage
  by half a reference length at 90 degrees) and thrust at or under the 0.01 N of the TUMBLE handler: no TUMBLE event, the 6DOF
  flight goes on. Any missing number, a branch on which nothing makes lift, or a burning motor leaves the detector's verdict as
  it was. The detector itself, its filter and the 60 degrees are untouched.
- **Why half a caliber for a separated stage.** The CP at 90 degrees is an estimate. With a nose cone it lies too far forward (see
  *Limit*), so 0 is a careful limit for a whole rocket. A dropped stage usually has no nose, so no such bias; a strap-on with a nose is
  held to the same margin. Without a margin 5 of 35 random Estes-like boosters turned from a
  tumble (7 to 10 m/s) into a nose-first fall (20 to 25 m/s) in Classic, on arms of 0.2 to 6 mm; such boosters are built to tumble.
- **All models, Classic too:** this is a rule about flight events, not an aerodynamic law.
- **What else can move in a flight that loses a TUMBLE.** The tumble descent ignores a motor that lights later; the 6DOF flight
  burns it, or stops with TUMBLE_UNDER_THRUST if the rocket is still broadside. Another branch of the same flight can shift a
  little (the RK4 stepper keeps its last time step from branch to branch, as upstream). In a flight that is stopped under thrust the counts
  in `summary.pressureThrustTailoff` can be higher (the thrust is asked again; by one as a rule, at every excused step in a thrust tail under 0.01 N); the app only reads whether they are above 0.
- **Residue.** The eight planes can miss a fin plane by 11 degrees: a two-fin rocket with its CG in the front quarter can still be
  judged by its clocking (built case: 300 g in the nose of the small test rocket).
- **Limit.** The CP at 90 degrees is the kernel's own, and the kernel keeps the nose's lift there (board row BODY-90-1). No
  recorded real flight on file settles how such rockets fall (`docs/research/tumble-tc-2026-12-28/CHECK.md`).
- **App.** Physics revision `tumble-gate-v18` (`services/revisionTumble.ts`): a saved flight reads Changed only if it tumbled
  or fell for more than 0.5 s before its first canopy, or has no opening on record.
- **Who moves.** 121 tester files that fly (`reference.ork` included), old and new kernel, same Node, every series, event and summary value:
  as the files are, 6 change in each of Classic, Kbf, Hybrid and Supersonic, all without an open device (in Kbf LOC2P1-1 and -2, two copies each,
  and the two ThreeStageEstes: landing 18 to 24 -> 97 to 161 m/s); with 2 m/s of wind 1 (Project Y's booster, 40 -> 137 m/s),
  in Classic 3. Branches in which a device opens: 0 of 91 to 95 change. With all recovery set to Never: 12, 6 and 0 of 121 in Kbf at
  the file's wind, 2 and 5 m/s; 12, 9 and 2 in Classic. No apogee of a main flight moves.
- **Checks.** `packages/engine/src/tumbleGate.test.ts`: the tests of the rule fail on the old kernel; *two fins* fails if one roll plane is asked, *small booster* without the margin. `difftest.mjs`: the same 2 lines as
  before (flight.nozzleImpulse.default / reliefOff, DIFFTEST-IMPULSE). Artifact md5 `43376fae...` -> `64712494...`.

## BUTTON-FRONT-1: a rail button at the very front no longer stops the flight (2026-12-28)

- **Why.** `RailButtonCalc.calculatePressureCD` (24.12) works out the boundary layer from the button's distance behind the
  front of the rocket. At distance 0 that is 0 / 0, ahead of the front a root of a negative number: the drag is NaN and the flight
  fails with "The number NaN cannot be converted to a BigInt". A design that starts with a body tube (no nose cone) and has a button
  at its front end does this; 1 mm further back it flies. OpenRocket pull 3531 (merged 4 December 2026) guards the same place.
- **Change.** At or ahead of the front the button sees the full airspeed (a boundary layer of thickness 0). Every other
  position takes the unchanged path. The other guards of pull 3531 are not ported: no flight reaches them here, and its rewrite of
  `TubeCalc` changes rounding.
- **Checks.** `packages/engine/src/railButtonFront.test.ts`: all three tests fail on the old kernel. JVM golden: 558 rows byte-identical.
  `difftest.mjs`: the same 2 lines as before (flight.nozzleImpulse.default / reliefOff, DIFFTEST-IMPULSE). Tester files: 121
  flights, old and new kernel, same Node, every series and the summary bit-identical. Artifact md5 `e0a06e4a...` -> `43376fae...`.

## RATE-FLIP-1: pitch and yaw rate are recorded about the rocket's own axes (2026-12-28)

- **Why.** `AbstractSimulationStepper.calculateFlightConditions` (24.12) turns the body rates into the airflow plane before it
  stores them. The aerodynamics need that; the recording took the same numbers. The plane's axes turn over whenever the
  sideways airflow reverses, so the recorded lines jumped between plus and minus, and 24.12 writes 0 for both when that
  airflow is under 1 mm/s although the rocket turns (up to 0.17 rad/s in the tester files). Eric ruled on 28 December 2026:
  the rates about the rocket's own axes, as a gyro measures them.
- **Change.** `DataStore.bodyPitchRate` / `bodyYawRate` keep `y` / `x` of the body rotation from before the turn, computed ahead of the listener hook; `storeData` records them.
  `FlightConditions`, the damping and the time step still use the airflow-plane rates. The descent steppers blank the
  conditions' rates with NaN: those rows stay blank. `landedValues` sets both to 0. Upstream's own change (OpenRocket pull 3119)
  is NOT ported: it takes the turn out of `FlightConditions`, which this damping needs.
- **App.** Yaw rate has its own chart and is in the Stability diagnostics set (Eric, 28 December): with the rod leaned across and
  no wind the pitch line is almost flat (`reference.ork`, rod 5 deg at aim 90, Kbf: peak pitch 0.959 -> 0.023, yaw 0.019 -> 0.959 rad/s).
  Without roll the body y axis (pitch) stays near north and the surface wind comes from the east, so pitch is the swing in line
  with that wind and yaw the swing across it (`SimulationStatus` constructor: the start roll angle cancels the rod direction).
- **Who moves.** Only the series d-theta and d-Psi. Every tester file that flies (121 flights with `reference.ork`, old and new kernel, same
  Node): every other full series and the whole summary bit-identical; the combined rate hypot(pitch, yaw) equal to 3e-12 relative
  wherever 24.12 did not write 0.
- **Checks.** `packages/engine/src/bodyRates.test.ts` works the rates out again from the recorded nose direction and roll
  rate, without and with canted fins, Classic and Kbf; four of its tests fail on the old kernel. JVM golden: the 554 rows byte-identical, 4 new
  rows `flight.bodyrate.*`. `difftest.mjs`: 558 lines, the same 2 as before (flight.nozzleImpulse.default / reliefOff, DIFFTEST-IMPULSE).
  Artifact md5 `235bb6d7...` -> `e0a06e4a...`.

## No event-queue text per event; the in-line-pod index belongs to one rocket copy (2026-12-25)

- **`simulation/BasicEventSimulationEngine.java`, handleEvents.** Upstream (24.12, the same line) builds
  `"Remaining EventQueue = " + getEventQueue().toString()` for every event, for a trace log. No build of ours prints it, but
  the text was still made. A flight queues one event per thrust-curve point and motor mount (a cluster in one mount counts
  once), so the cost grew with the square of the queue, and faster with several stages. The line is gone; no other statement changed. API flights of
  generated files (Node 24, laptop, wall time, old -> new, responses identical; each motor in its own mount): 40 motors 5.1 -> 0.9 s, 80 motors
  16.0 -> 1.4 s, one motor with 1,000 curve points 7.3 -> 1.0 s, two stages of 10 motors 24.8 -> 0.9 s; two stages of 50
  over 170 s -> 6.0 s. `packages/engine/src/kernelEventQueue.test.ts` holds the line out of the artifact.
- **`aerodynamics/BarrowmanCalculator.java`, the in-line-pod base index (audit row KL2-1).** The index holds component
  objects but was kept by modification ID alone. When a recovery device opens before apogee (ejection charge, or a delay from launch), `computeCoastTime` flies a
  `copyWithOriginalID()` copy with the same calculator, and the copy keeps the IDs: every identity test failed and no
  base of a stage with an in-line pod got the nozzle credit. The index now also remembers its rocket. Only `summary.optimumDelay` moves, and only for a
  design with an in-line pod, a nozzle exit, a model that gives the credit (not Classic) and a deployment before
  apogee (0.05 s on the test rocket). `inlinePodBase.test.ts`, *finds the same best delay for an in-line boat-tail pod and its
  plain twin*, fails on the old kernel.
- **Checks.** TeaVM GoldenMain: all 554 lines identical before and after. `difftest.mjs`: the same 2 lines as before the
  change (flight.nozzleImpulse.default / reliefOff, board DIFFTEST-IMPULSE), the same digits on the old and the new
  kernel. Engine suite 506. Artifact md5 `6c6e100a...` -> `7970bdff...`.

## C18: boat-tail base law A16, the default in Supersonic, Hybrid and Auto (Round 2 row 18, decision 12)

- **Why.** NSWC TR 81-156 eq. 18 (R-100 p. 11; Hoerner eq. 35) puts the base behind a boat tail on the cube of the
  diameter ratio where the kernel uses the square. On the component cells (`docs/research/wave2-2026-12-14/C18-tables.md`)
  A16 moves all 60 of its base-only movers toward the data and passes nine more gates in Supersonic and Hybrid, none
  from pass to fail; the 16 deg cap stops A on the steep tails no cell covers (25.6-37.3 deg in the ledger). Eric ruled on
  15 Dec 2026: *"go on ... C18 (b)"*, ship A16 as the default where A acts, in its own release.
- **Change.** `BoatTailCandidate` defaults to `A16` in `BarrowmanCalculator` and in `OrkEngine.RocketCtx` (the research
  switch's code is unchanged; see the row 18 entry below). `off` (the pre-C18 law), `A`, `B`, `A8` and `A10` stay as
  research values through `setBoatTailCandidate` per rocket or `boatTailCandidate` per flight. `validation/score.mjs`
  takes the switch as `--boat-tail` (default A16; the research branch's `--candidate` collided with C17's).
- **Scope.** Supersonic, Hybrid's supersonic endpoint and Auto when it re-flies Supersonic (`boatTailCubeBase`: the A
  family needs `supersonicAero`). Rogers Kbf and Classic never take it. Above Mach 1.05 only, on the base owned by a
  narrowing part whose chord angle atan((r_fore - r_aft) / length) is at most 16.001 deg. No UI, no file field.
- **Who moves.** Tester corpus (Node 22 both sides, base v0.247 `04cbf45b`; 139 files, the same 117 fly and the same 22
  are refused in every pass): as opened (all 117 in Kbf) nothing changes; forced Supersonic or Auto, 6 files rise +0.91
  to +1.59 % (Mach2.trf.ork the most), recommended Auto delay +1 s on 2 (Mach2.trf 24 -> 25 s, LEM-M2B 20 -> 21 s);
  forced Hybrid, 10 rise +0.02 to +1.58 %. Recovery evidence, warning keys and note counts unchanged in every pass.
  Flight ledger on this tree (Node 22, off vs A16, 955 runs each, TRF holdouts not flown; statuses identical, 914
  flown): 889 bit-identical, 25 move, all Supersonic / Hybrid / Auto: WM Mach 2 +1.59 % (error +13.84 -> +15.65 %;
  Hybrid +14.29 -> +16.10 %), MESOS +0.32 to +0.34 %, AeroPac 104K +0.063 %, Half Fast G12ST `file` +0.020 % (Hybrid),
  HMC Adventurer <= +0.005 %. Qu8k and Proteus 6 (`rasp`) bit-identical; no Kbf or Classic run moves.
- **Gates (217).** Classic 15, Kbf 46 (identical scorecards apart from the law header), Supersonic 80 -> 89, Hybrid
  81 -> 90: nine ARCAS supersonic total-drag points FAIL -> PASS, 0 PASS -> FAIL, 160 rows better and 5 worse by more
  than 0.0005 (ARCAS Mach 3.95-5), one informational RASAero parity row (ARCAS Short Mach 5) inside -> outside.
- **Golden JVM and artifact (2026-12-15, laptop, JDK 17.0.20).** v0.247 `04cbf45b`: 554 lines, SHA-256
  `7e66d65f...8fbd4`. Merged tree (C17 + C12 + C18 switch) with the default temporarily OFF: byte-identical
  (`7e66d65f`). Default `A16`: 554 lines, `a802a70c...4a8f5`. 5 rows change, all Supersonic: ssphase5.boattail.4 / 11 /
  21 (total CD -2.3 / -3.8 / -4.2 %, base -29 / -43 / -43 % at Mach 1.15 / 1.5 / 2.0) and
  inlinepodbase.boat-tail.supersonic / can-and-tail.supersonic (supersonic base -20 / -27 %). All 17 `*classic*` rows
  and every Kbf row byte-identical. `difftest.mjs` (Node 22): the same 3 lines as v0.247 (flight.offaxis.split.canted,
  DIFFTEST-N22; flight.nozzleImpulse.default / reliefOff, the ill-conditioned impulse integrals); no new line; tolerance
  unchanged. Artifact `7b6188a4...`: `BoatTailCandidate_A16` 8, both default initialisers read it;
  `setBoatTailCandidate` 17, `boatTailWithinCap` 2, `boatTailBaseFactor` 2, `boatTailCubeBase` 2.
- **App.** `PHYSICS_REVISIONS` `boat-tail-base-a16-v16`, scoped by model (Supersonic, Hybrid, Auto-supersonic), by
  geometry (a narrowing transition at <= 16.001 deg, a superset: the exposed base is not tested) and by the run's
  recorded peak Mach (below 1.0 is unreached; the corpus's G record 2023 peaks at 1.045 in Supersonic and is
  bit-identical). C17's form: it refuses Auto-delay and recovery evidence too.

## C12: pitch/yaw damping about the CG, the non-Classic default (Round 2 row 12, decision 4)

- **Why.** 24.12's rotary damping takes every arm from the nose tip (the pitch centre no
  caller sets), keeps an unexplained x3, and has no yaw damping at all (its magnitude is
  clamped against Cyaw, which is always 0). On the Basic Finner that term is 2-11 % of the
  measured pitch damping (DREV-TM-9703 free flight, Mach 1.08-4.3; Franzmann 2022 ISL
  tunnel, Mach 0.59-1.96). Eric ruled on 15 Dec 2026 after the component tables
  (`docs/research/wave2-2026-12-14/C12-tables.md`): *"go on C12 (a)"*, ship `arm+linear1` as
  the default in Rogers Kbf, Supersonic, Hybrid and Auto; Classic keeps 24.12's damping.
- **Change.** `PitchDampingCandidate` defaults to `ARM_LINEAR1` in `BarrowmanCalculator` and
  in `OrkEngine.RocketCtx` (the research switch's code is unchanged; see the row 12 entry
  below): CG arms over the active stages' body, the 24.12 quadratic term at x1 capped at the
  moment about the CG, out-of-plane damping on with RK4's sign, plus linear rotary damping
  sum CNa_i (x_i - x_cg)^2 w / (V d). `off` (the pre-C12 term), `arm` and `arm+linear3` stay as
  research values through `setPitchDampingCandidate` per rocket or `pitchDampingCandidate`
  per flight. `getForceSamplesAbout` takes an eighth argument, theta (the roll angle of the
  angle-of-attack plane), for the pre-ship guard; the TS wrapper passes 0 when it is absent.
- **Scope.** Rogers Kbf, Supersonic, Hybrid (both endpoints) and Auto (`rogersKbf ||
  supersonicAero`). Classic never reads the field. No UI, no file field;
  `validation/score.mjs --pitch-damping off` scores the old term (static anchors: identical).
- **Who moves.** Every non-Classic flight that pitches or yaws after the launch guide. Ledger
  class means +0.004 to +0.04 % apogee, up to +0.3 % on flights that oscillate after the rail;
  coast damping ratio x2.2-2.7 on class medians (lane C12). Gates (217) unchanged at the new
  default and with `--pitch-damping off`: Classic 15, Kbf 46, Supersonic 80, Hybrid 81.
- **Golden JVM and artifact (2026-12-15, laptop, JDK 17.0.20).** Merged tree (C17 + C12
  switch) with the switch default off: 554 lines, SHA-256 `39bbbb54...25887`, byte-identical to
  main `fe9c3f97`. Default `ARM_LINEAR1`: 554 lines, `7e66d65f...8fbd4`. 13 rows change, all
  non-Classic: flight.pthrust.kbf / ss / nonozzle / kbf.pad / para1 / para2 / para3,
  flight.podnozzle.pods.kbf / podmotors.kbf, flight.nozzleImpulse.default / pressureOff /
  reliefOff (flight rows: apogee by at most 2.2e-7 relative; impulse integrals -0.06 % default, +0.38 % reliefOff), and aero.forcecp.rates (a direct
  Kbf calculator with rates and no pitch centre: Cm 152.246 -> 151.649). All 17 `*classic*`
  rows byte-identical. No row appended. `difftest.mjs`: 3 of 554 over tolerance on Node 22 and
  2 on Node 24: the known flight.offaxis.split.canted (board DIFFTEST-N22, Node 22 only) and
  flight.nozzleImpulse.default (1.2e-9 relative) / reliefOff (9.4e-9) on both Node versions,
  against a 1e-9 flight tolerance. Not a miscompile: aero.forcecp.rates exercises the new term
  and matches at 1e-13; these two impulse integrals are ill-conditioned on every variant (a
  1-ULP launch-altitude change moves the off-switch impulse 2e-7, main included). The
  tolerance was not changed. Artifact: `PitchDampingCandidate_ARM_LINEAR1` 7, both default
  initialisers read it; `setPitchDampingCandidate` 17, `getForceSamplesAbout` 5,
  `calculateCandidateDampingMoments` 2, `setBodyBaseCandidate` 18.
- **Pre-ship guard.** `orkEngine.test.ts` "at theta != 0 the damping opposes the body
  rotation through RK4's frame chain": body rates rotated by -theta, the force pass at theta,
  the torque rotated back by +theta, for every non-Classic model and variant. A theta rotation
  inside the damping (pull 3410's form, for body-frame rates) fails it in Kbf, Supersonic and
  Hybrid while the theta = 0 test still passes (mutation, lane C12S).
- **Tester corpus.** Node 22 both sides (base main `fe9c3f97`). 139 files: the
  same 117 fly and the same 22 are refused; all 117 open in Kbf. On the 111 completed flights
  apogee changes on 109, median +0.006 %, -0.016 to +0.673 % (pringles baseconehack). Six end
  in SIM_ABORT (LargeAOA); two of them read +5.16 % because the stop moves 0.13 s later. The
  recommended Auto delay is +1 s on 7 files (optimum within 0.03 s of a rounding boundary);
  recovery events are identical on all 117. Forced Classic: the same 117 fly and the same 22
  are refused, and no file changes in any recorded field.

## C17: body-base law A, the non-Classic default (Round 2 row 17, decision 2)

- **Why.** NACA/NASA free-flight and tunnel base measurements (TR R-100, RM A53D02,
  L52E06, TN D-4821) put the subsonic base drag of a plain aft-facing body base well
  below OpenRocket's 0.12 + 0.13 M^2: round 2 measured every gated drag point it moves
  better and none worse. Eric ruled on 14 Dec 2026 after the component and flight tables:
  *"go on C17 A"*, ship candidate A as the default in Rogers Kbf, Supersonic, Hybrid and
  Auto; Classic Extended Barrowman keeps OpenRocket's law.
- **Change.** The exposed aft-facing body-base pass (`exposedBodyBaseCD`, the base pass
  only) uses min(shipped law, candidate) below Mach 1.05. A, the default: 0.136 to
  Mach 0.9, then linear to the shared join 0.25/1.05 at Mach 1.05 (the old law is lower
  below about Mach 0.34, so A only bites from there). The pressure pass keeps its
  coefficient. `BodyBaseCandidate` defaults to `A` in `BarrowmanCalculator` and in
  `OrkEngine.RocketCtx`. `off` (the pre-C17 law), `B` (level 0.12) and `D4821` (the
  two-read TN D-4821 Fig. 15(b) cylinder curve) stay as research values through
  `setBodyBaseCandidate` per rocket or `bodyBaseCandidate` per flight; the per-flight
  option overrides. Both Hybrid endpoints and their clones carry the choice; the M0.3
  body-normalization probe follows it and drops its cache when it changes.
- **Scope.** Rogers Kbf, Supersonic, Hybrid and Auto (every calculator with
  `rogersKbf || supersonicAero`). Classic ignores the field. No UI, no file field;
  `validation/score.mjs --candidate off` scores the old law.
- **Who moves.** Every non-Classic flight that passes about Mach 0.34 with an exposed
  aft body base (lower coast drag, higher apogee); flights that stay below it, and every
  Classic flight, are unchanged. Gates (217): Kbf 45 → 46, Supersonic 79 → 80, Hybrid
  80 → 81 (TR R-100 config 78 finned C_D,T at M1.00), Classic 15 unchanged.
- **Golden JVM and artifact (2026-12-14, laptop, JDK 17.0.20).** `goldenJvm` before
  (branch head, switch default off): 554 lines, SHA-256 `dd739ebb...cdb67`; after
  (default A): 554 lines, `39bbbb54...25887`. 34 rows change, every one a non-Classic
  value: ssjunction 0.6/0.85 (Supersonic fields only), ssphase5.boattail.0,
  stubby.ogive.6, ssphase6.finwave.0/2, ssphase6.airfoilwave.0/2, parity.nozzlebase (Kbf
  and Supersonic fields only), flight.pthrust.kbf.pad / para2 / para3,
  podnozzle.bare.1 / pods.1 / step.1 / pods.ss.1, flight.podnozzle.pods.kbf /
  podmotors.kbf, inlinepodbase.{boat-tail, flush-can, can-and-tail, inset-can,
  recessed-tail, can-and-recessed-tail, can-and-aft-tube}.{kbf, supersonic},
  flight.nozzleImpulse.default / reliefOff. A Mach-0.9 base of 0.2253 becomes 0.136.
  Classic: all 17 `*classic*` rows and the Classic fields of ssjunction and
  parity.nozzlebase byte-identical; flights below about Mach 0.34 (pthrust.kbf / ss /
  nonozzle / para1) unchanged. No row appended. `difftest.mjs`: 554 lines (393
  bit-identical, 161 within tolerance). Artifact: the two default initialisers read
  `BodyBaseCandidate_A` (`setBodyBaseCandidate` 18 occurrences, `exposedBodyBaseCD` 2).
  The research switch's first build (default off) was byte-identical to the pre-C17
  kernel: goldenJvm `dd739ebb` both, and switch-absent scorecards byte-identical.

## Round 2 row 25 and Tier 0 row 199: pressure-thrust tail-off research switch (C25)

- **Why.** Finding D4 and row 25 (decision 11): the pressure-thrust term A_e (101325 - P) assumes a nozzle flowing full,
  and during tail-off the flow separates, so the full term overstates. Issue 2026-12-15a (burnout-step D-refute) showed
  the visible consequence: both nozzle terms switch off in one step at burnout (34.4 N thrust and +21.6 N drag on
  BadaBoom's K550W at Mach 2.29) and on in one step at ignition. Tier 0 row 199 (Eric, 15 Dec 2026, "option a")
  extended row 25: the base relief fades with the same fraction, and both reach exactly zero by the end of the curve.
- **Change.** `pressureThrustTailoff` = OFF | SP8039 | SP8039_G118 | SP8039_G125 | SP8039_E092 | SP8039_E098 | CUT on
  `BarrowmanCalculator` (copied by both `newInstance` paths). `AbstractSimulationStepper.applyThrustState` calls
  `applyNozzleTailoff`, which, under a non-Classic model with the switch on, computes per burning motor copy the NASA
  SP-8039 fade f (`NozzleTailoff`: stand inversion at 101,325 Pa, eq. 32 onset in the physical sense, eqs. 66-67, exact
  fall-through, clamp to [0, 1], eps <= 1 not faded) and the stage factor g = sum(copies d_e^2 f) / sum(copies d_e^2),
  stored in `FlightConditions.stageNozzleFades`. `RK4SimulationStepper.calculatePressureThrust` and both relief paths in
  `BarrowmanCalculator.calculateBaseCD` (aft base, pods-only budget) multiply the burning share by g, skipped when g is
  exactly 1 (round 2: the relief paths read their own factor; see the round-2 bullet). Closing rule: below the stand choke
  thrust F* (P_c <= ((gamma+1)/2)^(gamma/(gamma-1)) max(P_ref, P_h)) the stand inversion has no meaning, and
  f(F) = f(F*) F / F*: continuous at F* and exactly 0 at F = 0 (both ends of the burn). It goes to zero because row 199
  requires continuity at ignition and burnout, NOT because the flight thrust vanishes: in flight at altitude the same
  chamber is still choked and would still give some thrust above the stand's (Fable verification, 15 Dec 2026; about
  3-4 N s under-credited on BALLS-25's K250W). (Round 1's text gave an unchoked-flight reason; corrected in round 2.) Mounts carry two bridge-only
  flight inputs, `nozzleThroatDiameter` and `nozzleCopyExitDiameter` (`RocketComponent`, NaN default), which the app
  sets only for automatic catalogue exits (`withFlownNozzles`, flight copy; the shared headless runner). Diagnostics:
  `FlightDataBranch` counters, emitted as `summary.pressureThrustTailoff` only when non-zero. Bridge: per rocket
  (`setPressureThrustTailoff`), per flight (`pressureThrustTailoff`), and `probePressureThrustTailoff` for the
  equation tests.
- **Scope.** Research only, default OFF, no UI, no file field, no app default. Classic ignores it. Typed and imported
  exits carry no throat and keep the shipped step (decided: without a throat there is no chamber pressure to fade on).
  The 101,325 Pa reference, the zero floor and the shipped term are unchanged.
- **Who moves.** Nobody until a ruling. A ship ruling must also wire the interactive and batch flight paths
  (`App.tsx`, `batchSweep.ts`) and rewrite the user guide's tail-off sentences (SWEEP-C25).
- **Golden JVM and artifact.** `goldenJvm` with the switch absent: 554 lines, byte-identical to
  v0.248 (SHA-256 `a802a70c...4a8f5` both). `difftest.mjs`: 3 of 554, the same three lines as v0.248 (flight.offaxis.split.canted
  and the two ill-conditioned nozzle-impulse rows). Artifact `6efa5c8a...` grep: `setPressureThrustTailoff` 15,
  `probePressureThrustTailoff` 5, `PressureThrustTailoff_SP8039` 25, `nozzleThroatDiameter` 5. The four `score.mjs`
  scorecards byte-identical to v0.248. Mutations (swapped eq. 32 inequality; dropped fall-through; fade with the switch
  off) fail 6, 2 and 2 engine tests.
- **Flight ledger (Node 22, 955 runs per arm, holdouts not flown; PREREG saved before the first flight).** Off identical
  to the v0.248 default arm on all 955 runs. sp8039 and cut: 754/754 exact-zero rows unmoved, 160/160 movers within the
  pre-registered prediction; WM Mach 2 -2.19 % (Kbf) / -1.87 % (Supersonic, Hybrid, Auto), LEM-IV -0.14 %, HMC 0.00 to
  -0.3 %; no clamp hit. BadaBoom (Kbf, automatic exits): Seymour -1.65 %, BALLS-25 -9.68 % (the K250W is separated on
  the stand for 4.7 of its 10.2 s); the burnout term falls from 11-62 N to 0.5-1.9 N and the drag step from +10-22 N to
  about 0.
- **Round 2: the base relief's own flight-state factor (Eric, Tier 0 row 202 (a), 15 Dec 2026).** Round 1 faded the
  relief with f, which carries the sea-level stand's separation benefit, so it removed relief while the flight nozzle
  flowed full (Fable verification, 15 Dec 2026). Now `NozzleTailoff.fade` also sets `lastRelief` r: 1 while the flight
  nozzle flows full at the inverted P_c and the flight (free-stream static) ambient; eps_i/eps once it separates, the
  share of the exit plane inside the separated jet (SP-8039 Fig. 15 p. 33, eq. 32 p. 34, section 3.1.3.2.3 pp. 69-70);
  r(F*) F/F* below F*; f for CUT. The stage factor R (same weights as g) goes to `FlightConditions.stageReliefFades`, which
  both relief paths read. Pressure-thrust half unchanged. New arm `SP8039_R95` (relief upper bound eps_0.95/eps); probe
  returns `relief`; counter `reliefFaded`; `getDragSweep` research/test option `nozzleReliefFade`. r >= f on every
  shipped nozzle (979,368-point grid). Switch absent: goldenJvm byte-identical (`a802a70c`), difftest the same three
  lines, scorecards byte-identical, ledger off arm identical to v0.248 on 955/955; artifact `0d682389...`. sp8039:
  754/754 exact-zero rows unmoved, 160/160 movers within PREREG section 7 (realized minus predicted -0.022 to +0.052 pp),
  every mover less negative than round 1 (by 0.000 to +0.344 pp): WM Mach 2 -1.85 % (Kbf) / -1.60 %, LEM-IV -0.12 %.
  BadaBoom: BALLS-25 -8.58 % (round 1 -9.68 %; the relief half now -0.60 % alone, was -1.63 %), Seymour -1.41 %; the
  drag step at the three readable burnouts -0.02 to -0.06 N. Mutations M4-M10 (cluster weights, pods-only fade, choke
  at P_ref, relief from the stand state, aft path reading g, relief ramp dropped, relief faded only below F*) each fail.
- **Round 3: candidate B, the one-parameter linear fade (C25 PREREG2 section 1, 15 Dec 2026; research arms, default
  OFF).** New values `SEP_LINEAR` (psi 0.40), `SEP_LINEAR_P30`, `SEP_LINEAR_P50` (sensitivity; `psi` on the enum, NaN for
  the other values; bridge strings `sep-linear`, `sep-linear-p30`, `sep-linear-p50`). `NozzleTailoff` takes psi; for
  these arms `fade` skips eq. (32), the separated-flow factors and the closing ramp and returns f = min(1, F / F_sep,stand)
  with r = min(1, F / F_sep,flight): F_sep is the class's own stand thrust eta P_c A_t C_F,total(P_c / P_ref) at the chamber
  pressure where the isentropic full-flow exit pressure equals psi P_ref (stand; a per-mount constant, `mountConstants`
  slot 6) or psi P_h (flight; per call). psi = 0.40 is the Summerfield criterion (P_sep about 0.4 P_a), a literature value,
  not fitted. Exactly 1 at F >= F_sep (no stage entry: bit-identical main burn), continuous at F_sep, linear below it,
  exactly 0 at F = 0 (the closing is the factor itself). F_sep not positive and finite (no positive stand thrust at that
  chamber pressure): factor 1. eps <= 1, missing throats, stage weighting (copies d_e^2), counters and both relief paths
  exactly as SP8039. Reasons: 2 when f < 1, 1 when only r < 1 (a pad above P_ref), 0 otherwise; the closing-ramp and clamp
  counters stay 0. Probe adds `sepThrustStand` and `sepThrustFlight` (null for the other arms). Off and the SP8039 arms
  unchanged. Detail and measurements: `.lane/REPORT-C25-r3-B.md` of the lane (worktree `C:\git\oor-wt\c25b`).
- **Equation tests (E1-E3), continuity and identities.** `packages/engine/src/pressureThrustTailoff.test.ts`; the
  references are computed in the test from the reader's forms (calc-k480.mjs), never hard-coded. Detail: the C25 lane
  report.
- **SHIPPED as the default in v0.265 (Tier 0 row 203; Eric, 25 Dec 2026: "go ahead with the gradual fade").** `SEP_LINEAR`
  (psi 0.40) is the default of `BarrowmanCalculator` and of the bridge; `OFF` (the step shipped until v0.264) and all other
  values stay as research arms. Classic ignores it. The app gives the throat to every catalogue motor on a stage whose exit
  flies, automatic, typed or stated in the design file (`withFlownNozzles`, Batch: `throatsFor`); the copy exit is the stage's
  area split by the burning shares, and every copy gets it. A motor without a throat (imported) enters the stage's means with
  f = r = 1 (counted in `missingThroatStages`): in December it switched the fade off for its whole stage, which made the
  correction jump when it burned out before a catalogue motor beside it. An exit no wider than the throat also keeps f = r = 1
  (`epsAtMostOne`). At very low ambient pressure (F_sep,flight not positive: below 4 to 23 kPa by motor) the relief keeps r = 1
  to burnout, so its step stays there.
  Evidence: no thrust step on 1326, 1319, 131, 333, 340 and BadaBoom at Seymour (28 Feb 2026: largest 30 ms drop 6.5 N against
  47.6 N); the size in the main burn of motors separated on the stand (K250W, K270W) is not measured.
- **KL2-1 contract clarification.** With a copy exit present, a burning motor
  without a throat contributes its full share and other motors can fade beside
  it. A missing copy exit on any burning mount leaves both stage factors at 1.
  Typed and imported exits are eligible for the same per-copy fade.
- **Limits.** The separated-flow correlation is extrapolated below P_c/P_a = 10 (SP-8039 Fig. 14 plots no lower) and was
  built on large conical nozzles; hobby-nozzle validity is unmeasured; the primary source (Kalt and Badal 1965) is not in
  the library. No thrust-against-altitude anchor exists. The closing rule is a continuity device, not a measured law.
  eta_F scales the stand inversion only (round 2, decided: f is a ratio of two increments of one C_F model, so a lumped
  eta cancels; Fable's eta-on-the-benefit form would remove 0.96 times as much pressure thrust). The relief's flight
  ambient is free-stream static; in supersonic flight the nozzle exhausts into the lower base pressure, unsourced either way.

## Round 2 row 12 and decision 4: pitch/yaw damping research switch

*Default and scope superseded by the C12 entry above (15 Dec 2026: `ARM_LINEAR1` is the
non-Classic default). The switch's code, its variants and the evidence below stand.*

- **Why.** 24.12 measures every damping arm from the nose tip: the multiplier
  reads `conditions.getPitchCenter().x`, which stays at the origin because no
  caller sets it. On the Basic Finner that term is 1.9 to 5.9 % of DREV-TM-9703's
  measured pitch damping at 7 rad/s. Decision 4 asks for one candidate, the
  x3 decided inside the A/B, and a separate ruling before anything ships.
- **Change.** `pitchDampingCandidate`: OFF (24.12, untouched), ARM, ARM_LINEAR1,
  ARM_LINEAR3, read only when `rogersKbf || supersonicAero`. When it is on,
  `RK4SimulationStepper.calculateForces` sets the pitch centre to the CG. ARM is
  the 24.12 quadratic multiplier with arms from the CG over the active stages'
  body extents (cached per configuration state), x3, capped at the moment about
  the CG, with the yaw rate negated: Cyaw is applied about -x, so 24.12's yaw
  term pushes the out-of-plane rate along itself (OpenRocket pull 3410 makes the
  same correction). ARM_LINEAR1/3 take that quadratic term x1 or x3 and add
  linear rotary damping sum CNa_i (x_i - x_cg)^2 q / (V d), summed over the
  per-instance CNa and CP of the same non-axial pass (Barrowman 3-108 to 3-114).
  A net negative sum adds nothing. The bridge accepts the option per rocket or
  per flight; both Hybrid endpoints and both `newInstance` paths carry it.
  `getForceSamplesAbout` lets a research script give the pitch centre a flight
  would take from its CG; OFF ignores it.
- **Scope.** Research only, default OFF. Classic ignores the switch. No UI, no
  file field. Jet damping was not built.
- **Who moves.** Nobody until a ruling.
- **Golden JVM and artifact (2026-12-14, laptop, JDK 17.0.20).** `goldenJvm`
  before and after, switch absent: 554 lines each, byte-identical (SHA-256
  `dd739ebb...cdb67` both). With each variant as the bridge default, 12
  non-Classic flight rows move (apogee by at most 3e-7 relative; the
  nozzle-impulse rows by up to 0.42 %); everything else is byte-identical.
  `difftest.mjs`: 554 lines OK (394 bit-identical, 160 within tolerance).
  Artifact grep: `setPitchDampingCandidate` 17, `getForceSamplesAbout` 5,
  `calculateCandidateDampingMoments` 2, `getCgDampingMultiplier` 2.
- **Component score.** `.lane/drev/drev-damping.md` in the lane worktree: Kbf
  0.50 to 0.83 of DREV above Mach 1.2 with the linear term, Supersonic and Hybrid
  0.72 to 0.98; ARM alone 0.2 to 0.6 %, a tenth of the shipped term.
- **Flight ledger (lane, Node 22, 955 runs per variant, TRF holdouts not flown).**
  Classic bit-identical on all 182 pairs per variant. Kbf apogee change, class
  means: ARM -0.003 % (RASAero 30), -0.004 % (Harvey Mudd); ARM_LINEAR1 +0.024 %
  and +0.018 %, largest +0.29 % (AeroPac 104K), LEM-IV +0.12 %. ARM_LINEAR3
  differs from ARM_LINEAR1 by under 0.003 pp on class means. Median coast
  damping ratio (rotary + heave) x2.2 to x2.3 with the linear term, x2.7 where
  the coast starts above Mach 2; ARM leaves it at x1.00.
- **Correction (2026-12-14, adversarial verification; the sentences above are
  kept as written).** The yaw clause in *Change* is wrong as stated: 24.12 clamps
  the yaw damping magnitude against Cyaw, which is always 0, so the 24.12 yaw
  damping moment is identically zero: out-of-plane rotation gets no rotary
  damping. As written its sign is opposite to RK4's -x convention, so lifting
  the clamp alone would anti-damp. The candidate switches yaw damping on with
  the right sign. A sign flip alone is byte-identical (64 engine flights incl.
  crosswind, 95 ledger records on 8 designs), so there is no standalone fix;
  making yaw damping live is a behaviour change of about 0.02 % apogee that
  belongs with decision 4 (Classic: row 163). Same code verbatim in upstream
  24.12 (BarrowmanCalculator.java:990-1010, clamp at 1005). Also: the DREV
  ratios in *Component score* used 340.29 m/s; `forceSamples` flies 293.15 K
  (343.42 m/s), so every ratio rises 0.9 % (Kbf 0.50 to 0.84 above Mach 1.2,
  Supersonic and Hybrid 0.73 to 0.99; no in/out change), and ARM's reduction is
  9.5x on the Basic Finner but 4 to 10x across rockets, depending on the CG.

## Round 2 row 18 and decision 12: boat-tail research switch (candidates A and B)

- **Why.** Finding D6: in Kbf and Classic a boat tail of fineness 3 or more has
  zero pressure drag at every Mach, and the Supersonic model's transonic boat-tail
  plateau is too strong at Mach 1.05-1.2. Three handbooks put the base behind a
  boat tail on the cube of the diameter ratio where the kernel uses the square
  (NSWC TR 81-156 eq. 18, C_AB = -C_PAB(M,1)(R_B/R_ref)^3; R-100 p. 11;
  Hoerner eq. 35). NSWC's own caveat, whole (p. 14, PDF p. 27): eq. 18 "is
  approximately valid at higher supersonic Mach numbers and invalid at other
  Mach numbers except for very small boattail angles". Decision 12 (Eric,
  14 Dec 2026): build each candidate alone and score it; neither ships without
  his ruling; Classic is not changed.
- **Change.** `boatTailCandidate` = OFF | A | B on `BarrowmanCalculator`.
  A (Supersonic model, so Hybrid's supersonic endpoint and Auto once it re-flies
  Supersonic): in the base pass, a base whose component is a decreasing
  transition takes the coefficient times 1 + w (r_b/r_fore - 1), w = 0 at
  Mach <= 1.05, linear to 1 at Mach 1.2, so the cube law from Mach 1.2. The
  nozzle-relief credit uses the same coefficient. B (Kbf only; Hybrid's Kbf
  endpoint is given OFF): the same base law, plus, in
  `SymmetricComponentCalc`, the existing Prandtl-Meyer expansion term for every
  decreasing transition, whole from Mach 1.2 and reached by a linear ramp from
  the subsonic estimate over Mach 1.05-1.2; no 0.90-1.05 rise and no 1.05-1.2
  plateau. The Supersonic model's own rise and plateau are unchanged (held). The
  bridge takes the switch per rocket (`setBoatTailCandidate`) or per flight
  (`boatTailCandidate`); clones and both Hybrid paths keep it.
- **Scope.** Research only, default off, no UI or file field. Classic ignores
  both. The M0.3 body-reference probe is unaffected (both act above Mach 1.05).
- **Who moves.** Nobody until a ruling.
- **Golden JVM and artifact (2026-12-14, laptop, JDK 17.0.20).** `goldenJvm`
  on the base kernel and on this patch (switch absent): 554 lines each,
  byte-identical (SHA-256 `dd739ebb...cdb67` both). `difftest.mjs`: 554 lines
  (394 bit-identical, 160 within tolerance). Artifact grep:
  `setBoatTailCandidate` 17, `boatTailBaseFactor` 2, `boatTailCubeBase` 2,
  `setBoatTailExpansion` 4. Switch-off scorecards: every pre-existing cell
  section byte-identical to the base kernel's (the 13 R-100 increments excepted,
  whose anchor values changed); gates 15/45/79/80 of 178 unchanged.
- **Component cells (informational, `validation/anchors.json`).** Gates of 178:
  Supersonic 79 -> 88 with A, Hybrid 80 -> 89 with A (0 PASS->FAIL each), Kbf
  45 -> 49 with B (1 PASS->FAIL, ARCAS Short-nosection at Mach 3.95). Detail:
  the C18 lane report.
- **Flight ledger (Node 22, 955 runs per arm, holdouts not flown).** Off is
  identical to lane C17's off ledger on all 955 runs. Every run outside the
  candidate's own model, and every design without a decreasing transition,
  flies bit-identically. A (Supersonic/Hybrid/Auto): WM Mach 2 +1.6 %, Qu8k
  +2.4 %, Proteus 6 +1.7 %, MESOS +0.54 to +0.56 %, AeroPac +0.06 %. B (Kbf):
  WM Mach 2 -6.1 %, Qu8k -3.2 %, Proteus 6 -2.9 %, MESOS -1.8 to -2.0 %,
  Half Fast G12ST (.CDX1) -0.33 %, AeroPac +0.06 %, Adventurer <= 0.04 %.
- **C18-cap: A capped by boat-tail angle (`A8`, `A10`, `A16`; research, default
  off).** The same law and models as A, applied to a base only when the
  narrowing component that owns it has a chord half-angle
  atan((r_fore - r_aft) / length) at or below 8, 10 or 16 deg (inclusive,
  + 0.001 deg for inch/metric rounding of nominal angles). That is the cone
  half-angle of a conical tail and the mean angle of an ogive, arc, parabolic
  or power tail (the angle TN D-7192's arcs are quoted at); above the cap the
  shipped square law stays. Why: the component cells span 3-16 deg, the one
  steep cell (D-7192 config 1, mean 17.0 deg) goes 26-27 % low with A, NSWC
  limits eq. 18 to "very small boattail angles" away from high supersonic Mach,
  and the largest A flight movers are 26-37 deg tails. Golden JVM with the
  switch absent: 554 lines byte-identical before and after (dd739ebb both).
  Artifact dc65036e -> e5a76624 (rebuilt reproducibly after a mutation run);
  grep `boatTailWithinCap` 2, `isBoatTailCandidateA` 2, `A16` 7. Difftest 554 OK
  under Node 24 (394 bit-identical, 160 within tolerance); under Node 22 one
  line (`flight.offaxis.split.canted`) differs, identically on the pre-cap
  artifact. Every cap scorecard row (908 per model, 4 models) equals A's where
  the fixture tail is inside the cap and off's where outside. Gates of 178:
  A8 and A10 79 (Supersonic) / 80 (Hybrid), A16 88 / 89; the RASAero parity
  row that A turns inside -> outside does so under A16 only. Flight ledger
  (Node 22, 955 runs per cap, holdouts not flown): every run is bit-identical
  to the off or A ledger as pre-registered, except MESOS (sustainer 0.4 deg tail
  in, booster 25.6 deg tail out): +0.32 to +0.34 % under every cap (A +0.54 to
  +0.56). Qu8k and Proteus 6 do not move; WM Mach 2 moves +1.6 % under A10/A16
  only.

## Per-part equivalent sand roughness (PRFL-2, 2026-12-14)

- `ExternalComponent` stores an optional roughness in metres. The preset enum,
  its values, and the Regular paint fallback are unchanged. The factory reads
  `surfaceRoughness` from a component tree after attaching the part. Custom
  external roughness is limited to 0-500 um, the existing Finish envelope.
  Launch lugs and tube fins with an open bore also use the Swamee-Jain
  relative-roughness ceiling of 0.05 times the bore diameter. Rejected values
  leave the preset active, with the requested and flown roughness reported in
  static and flight warnings. Component copies retain the accepted field.
- `BarrowmanCalculator` passes the typed value through the existing roughness
  limit in every model, including Classic. The per-preset cache stays on the
  legacy path, so custom values on parts with the same preset remain independent.
  `TubeCalc` uses the same input for pressure loss through open tubes, as it
  already did for preset roughness. Existing drag overrides still take priority.
- Two appended `goldenJvm` rows cover Kbf and Classic preset and custom drag.
  The engine test also compares in-process drag and apogee for Classic, Kbf,
  Hybrid and Supersonic. The lane's Gradle wrapper could not create its lock
  directory. The before/after golden comparison, generated artifact and
  JVM/TeaVM differential result are pending the integration build.
- **Dec21:KL1-4 closure (2026-12-14):** e4df54cc preserved all 548 baseline
  golden rows byte for byte and appended two roughness rows. The merged
  artifact in 035da9f7 passed the 554-row JVM/TeaVM differential. Its
  hasCustomSurfaceRoughness, SurfaceRoughness and surfaceRoughness counts
  are 5, 24 and 4 respectively.

## Round 2 row 11: thrust-curve knots use the simulation clock

- **Why:** `BasicEventSimulationEngine` used relative curve timestamps as
  absolute event times. For an airstart, past knots were processed immediately,
  leaving RK4 without the intended step boundaries through the burn.
- **Change:** queue each knot at the motor's recorded ignition time plus the
  curve time. Store the sum in a local at the queue boundary, as for burnout.
  RK4 can step past the ignition event before handling it, so skip knots whose
  absolute timestamps have already elapsed.
- **Scope and who moves:** all models, including Classic. A motor ignited at
  t = 0 queues the same timestamps. Later launch ignition and staged ignition
  can move the flight. The scoped engine tests cover both launch delays at
  both steps and a 0.32 s staged sustainer. The JVM event test uses a 0.001 s
  sustainer ignition delay at a 0.1 s step and checks queued and handled times
  against the motor clock when the minimum step overruns ignition.
- **Golden JVM and artifact:** baseline wrapper failed before Java compilation
  when creating the Gradle distribution lock directory. No before/after row
  counts, changed values or rebuilt artifact were verified in this lane.
  This also leaves the follow-up recorded-ignition change awaiting a golden and
  rebuilt-artifact comparison. The previous ledger entry records 548 baseline
  rows from Claude's build.
- **Dec21:KL1-2 closure (2026-12-14):** 04e40eaf rebuilt the kernel. Only
  flight.staging.auto.b0 and flight.staging.timed.b0 changed among the 548
  baseline golden rows, both in the last digits. The merged rebuild in
  035da9f7 passed difftest (554 rows, exit 0).

## Round 2 row 14 and decision 11: independent nozzle terms and flight impulse

- **Why:** pressure thrust and power-on base relief need independently
  reproducible flights. The reduction in base drag has no component anchor.
- **Change:** `BarrowmanCalculator` carries separate default-on flags and
  forwards base relief to both Hybrid endpoints. RK4 reads the pressure flag
  on the same path used by acceleration and event-time thrust. The relief
  coefficient comes from the area actually removed, including allocated pod
  credit, the axial projection and base-dependent body-ratio overrides.
  Accepted RK4 steps integrate both terms with the same quadrature as the
  flight. Branch totals count the shared ascent once. The signed pressure
  total reflects the thrust floor and is divided by the full curve impulse
  of ignited motors on nozzle-equipped stages, counting each motor copy.
  The flight summary also records whether either term was evaluated for a
  thrusting motor in an accepted RK4 step. The launch report uses that signal
  so an ignited curve that has yet to produce thrust does not print an impulse line.
- **Scope and who moves:** research callers can disable either term
  independently per rocket or flight. Classic ignores both terms. Default
  forces are intended to stay bit-identical except for the separate knot fix.
  The launch report displays the two impulses and labels relief unanchored.
- **Golden JVM and artifact:** four new impulse rows are appended in
  `GoldenMain`. Neither after count nor numerical parity was verified since
  Gradle could not create its lock directory. Artifact grep returned no hits
  for `setPressureThrustEnabled` or `setNozzleBaseReliefEnabled` in the
  retained build. The regenerated artifact and mutation checks are pending.
- **Dec21:KL1-2 and Dec21:KL1-3 closure (2026-12-14):** 04e40eaf rebuilt
  the artifact with 11 setPressureThrustEnabled and 16
  setNozzleBaseReliefEnabled matches. Four flight.nozzleImpulse rows were
  appended. Existing rows were byte-identical except for the two staged rows
  from the knot fix above. The merged 035da9f7 rebuild retained the symbols and
  passed difftest (exit 0). Final mutations of the shipped switches are unrecorded.

## In-line pod base exposure (Tier 0 row 193(a), 2026-12-13)

- **Why:** the topological next-component search can miss a pod's aft
  continuation and charge a covered end face on the host or pod. With a
  100 mm body and an 80 mm aft transition at Mach 0.3, the previous Classic
  artifact charged the same transition 0.084288 in either form and charged
  the host 0.131700 only when the transition was in an in-line pod.
- **Change:** `BarrowmanCalculator` indexes fore/aft stations of serial stage
  bodies and their in-line pod bodies. At the affected bases it uses the largest
  active cover from a body beginning, spanning or ending at that station. The
  station tolerance is 1 µm. A stage's aftmost centerline base owns its nozzle
  credit when its line includes an in-line pod. A mount inside an in-line pod
  resolves through that pod, and nozzle capacity uses the same base-cover helper.
- **Round 2 review fixes:** a part beginning at the base station covers it only
  if it extends aft of that station. Co-terminating parts, including zero-length
  disks, use the larger effective aft radius and then traversal order to pick
  one exposed base. A disk's effective radius is the larger of its fore and aft
  radii for both cover and nozzle-credit ownership. The pods-only credit walk
  passes through indexed pods only. The base pass refreshes the station index
  on aerodynamic modification without invalidating the calculator map.
- **Scope, structurally:** one copy, with the COAXIAL radius method or FREE
  with a zero radius offset under `MathUtil.equals`. Only pod members, their
  direct hosts and bases at an active pod member's station interval use
  geometric cover. Parallel stages and off-axis pod lines are outside the
  centerline index. The empty index keeps the original next-component
  calculation. Activity is read on each evaluation so separation can expose
  the same cached geometry. The counter records geometric evaluations only.
- **Who moves:** models including Classic can change base CD for in-line pod
  bodies such as a boat tail or a fin can. The powered models can also move
  where that stage's single nozzle credit lands. Covered wetted area, pressure
  drag, body lift, pitch damping and the fin afterbody walk are outside this fix.
- **Round 1 oracle and artifact (Claude, laptop):** carve passed (1 copied,
  258 verified unchanged, 40 patched). `goldenJvm` went from 526 to 547 rows,
  with the first 526 byte-identical. `difftest.mjs` passed on all 547 lines
  (388 bit-identical, 159 within the stated JS ULP tolerance). Engine tests
  passed 427/427. The rebuilt artifact contained six `inlinePodBaseCovers`
  matches. In the upstream reproduction at Classic Mach 0.3, design B matched
  design A after the fix (base CD 0.084288, host body-tube base CD 0).
- **Round 2 oracle and artifact (Claude after rebuild):** carve ok (1 copied, 258 verified,
  40 patched); goldenJvm 526 rows before -> 548 after, the first 526 byte-identical and the
  21 round 1 rows unchanged; the new reused-calculator row reads 0.0 before the pod move and
  0.1317 after it; difftest.mjs ok on 548 lines (389 bit-identical, 159 within the stated JS
  ULP tolerance); engine tests 430/430; artifact grep 6; upstream repro unchanged (B = A).

## Supersonic shared base coefficient C1 — SHIPPED v0.235, on by default (fix/aero235)

- **v0.235 (Eric, 2026-12-11: "ship all three", Tier 0 row 181's gate):** on by
  default in BOTH places that hold the default — the BarrowmanCalculator field
  AND OrkEngine's RocketCtx (the bridge's own per-rocket copy; flipping only the
  calculator left the app on the old law, caught by GoldenMain's new
  default-equals-on assertion). The setter stays so `score.mjs --no-supersonic-base`
  and tests can reach the pre-v0.235 law. Engine tests pin the old law with the
  switch off and the default against it (`supersonicBaseFriction.test.ts`).
- Per-rocket `setExperimentalSupersonicBase` switch for Kbf,
  Supersonic and both Hybrid endpoints. Calculator clones carry the setting.
- At Mach 1.3–4.0 inclusive, take the greater of the existing effective base
  coefficient and the linearly interpolated NASA TR R-100 Fig. 3 3-D
  turbulent base-pressure magnitude. Other Mach numbers and Classic keep
  the original law.
- The table ends at M4.00 (0.0638), above the 0.25/M branch there (0.0625), so the
  coefficient steps down 0.0013 (2 %) just above M4.0; kept as measured (v0.235 review).
- This changes the coefficient at its shared source for body bases, annular
  and short contracting steps, blunt fin trailing edges, and base-scaled Kbf
  boattails, plus the existing tube-fin and launch-lug pressure terms that
  share it. The Supersonic endpoint's Prandtl–Meyer boattail law stays intact.
  Measurements: `docs/research/datcom-comparison-2026-12-11/` (local-only) and
  register *11 December 2026 (c)*.

## Two-edge fin thickness-wave sweep relief — SHIPPED v0.235, on by default (fix/aero235)

- **Dec21:KL1-1:** v0.234 (64efc80c, 2026-12-10) and v0.235 (186df605,
  2026-12-11) both ended at physics revision v10. The v0.244 revision
  body-base-law-a-v14 also makes earlier non-Classic saved runs with design
  provenance stale, covering the v0.235 base and fin-sweep changes.

- **v0.235:** both switches below on by default (BarrowmanCalculator's fields, which
  it copies into each FinSetCalc it creates, FinSetCalc's own fields, and OrkEngine's
  RocketCtx), setters kept for `score.mjs --no-sweep-wave --no-kbf-section-sweep`;
  Classic never reaches either call site. `finThicknessWave.test.ts` pins the legacy
  single-cosine law with the switch off and the default against it.
- Same release, comments only: BarrowmanCalculator's M3.5+ friction fade no longer
  calls the 1/(1+0.144 M^2)^0.65 curve Van Driest II (row 181: no physics change);
  SymmetricComponentCalc's slope Javadoc says the slopes are an empirical fit (SUP-2,
  parked). `validation/fixtures/hb2.json` now uses the AEDC drawing contour.

- `setExperimentalSweepWave` replaces the legacy multiplier at its existing
  unnamed AIRFOIL and Supersonic named-section call sites. It weights the
  forward and aft face families separately using the Fable verifier's Ward
  slender-body slope and the thickness-corrected beta at Mach 1.05 or above.
  Both sweep cosines come from the sampled chord edges. Section weights and
  face lengths use the existing MAC and clamped/defaulted section fractions.
- `setExperimentalKbfSectionSweep` independently opts named Kbf sections
  into the same geometry law with free-stream beta floored at Mach 1.2.
  Both switches are per rocket and survive calculator cloning,
  including both Hybrid endpoints. Classic and non-airfoil legacy branches
  retain their original paths. Base drag and LE-radius drag use their existing
  laws. An unknown named section still raises the existing exception.
- Golden: GoldenMain's A53D02 factors match the Python reference to 12 digits
  (0.260822296179 / 0.403802229604 / 0.609555885213 / 0.882251050352 at
  M1.5 / 1.95 / 2.5 / 3.0); JVM and TeaVM agree (difftest).

## Burning nozzle shares and radius-ring instances (KS2, 2026-11-29)

- **S7b-2:** the bridge accepts flight-only `nozzleExitWeight` on motor mounts.
  RocketComponent stores the primitive without firing events; cloning preserves
  it. AbstractSimulationStepper computes one weighted burning share per active
  stage when it sets thrusting state. The denominator includes installed motors
  before ignition and after burnout, with physical mount multiplicity; pressure
  thrust and both Barrowman nozzle-relief paths consume that same share. Event
  thrust now populates that state too. Any absent/invalid weight retains legacy
  whole-stage behavior. An exactly all-burning stage returns exactly one and
  skips every new multiplication in both force halves. Preview calls without
  weights retain their previous full-stage power-on treatment.
- The app emits squared published exit diameters per motor copy for automatic
  known exits (including typed totals), equal weights when any exit is unknown, and explicit
  zero for known-unlit motors excluded from an automatic magnitude. Zero is
  distinct from missing: otherwise a deliberately excluded motor would trigger
  the legacy fallback for its entire stage. Symbols keep these weights out of
  saved JSON and share links; engineTree alone emits bridge string keys and
  ignores file-supplied string weights. Batch handle keys include the weight
  vector as well as the stage diameter. The API's shared headless runner uses
  the same projection. Exported stage diameters are unchanged.
- **J5-S3:** ComponentFactory applies bounded line instances to CenteringRing
  and Bulkhead, using the existing 1..64 count and signed separation
  reader. RingComponent's existing desktop aggregate mass/CG calculation and
  MassCalculation's once-only total overrides then handle N copies. Couplers
  and engine blocks remain single-instance thickness rings. Catalogue masses
  are per copy; new ring/bulkhead My parts use version 4, while older rows retain
  their saved totals. No Java mass formula or carved source was edited.
- **Limits:** tail-off still credits the full geometric exit of a burning motor (the C25 research switch, default
  off, fades both terms; see "Round 2 row 25 and Tier 0 row 199").
  Pods-only relief is a stage budget allocated geometrically, not one plume
  located over its own motor. The ring drawing still shows one copy; the import
  caution and guide distinguish that from the N-copy flight calculation.
- **Verification pending:** no carve, Gradle, TeaVM build, goldenJvm diff,
  difftest or post-build corpus flight was run in this delegate lane. The
  shipped vendor artifact is unchanged. New engine regressions reproduce both
  defects against it; app projection/catalogue regressions pass. JVM tests in
  BurningNozzleShareTest and RadiusRingInstancesTest, exact mutation recipes,
  corpus candidates and build steps are in `.lane/REPORT.md`. This entry does
  not certify the kernel build or a release gate.
- **Dec21:KL1-5 closure (2026-11-29, f71697ab):** the rebuilt KS2 r2 artifact
  passed the 470-row differential with zero existing golden rows changed.
  All 11 recorded r2 kernel mutations were killed and restored.

- **Round 2:** revision provenance counts two accepted loaded mounts rather
  than motor copies (one mount's copies burn together). Typed totals use
  published exit-squared weights whenever every installed copy has a known
  exit, including known-unlit copies. Coincident repeated rings with a total
  mass override do not receive the ring revision stamp. Raw bridge weights
  above 1e6 are refused; the stepper also bounds weighted physical copies and
  their stage sum at 1e6, falling back to legacy whole-stage forces if exceeded.
  This prevents overflow/NaN shares even for direct primitive-setter callers.
  JVM guards cover individual, multiplicity and summed bounds. The ring JVM
  fixture calls OrkEngine.buildRocket and getStaticInfo to check whole-rocket
  mass: three total-overridden copies weigh exactly what one does. Whole-
  rocket mass/CG and both flight base-drag paths pass against the orchestrator's
  r1 artifact. Rebuilding these new Java guards remains the orchestrator's task.

## Live-body shroud normalization and summary airspeed (KS1, 2026-11-28)

- **Why:** J7-K2 camera-shroud ratios used the full stack's body Cd at M0.3
  after separation; their live-body curve was consequently scaled by the wrong
  reference. Rogers protuberance ratios are pure area ratios and need no change.
- **Change:** bridge-only, event-free `overrideCDBodyNormalized` defaults false
  and survives primitive cloning. Only engineTree's measured shroud ratio sets
  it. Barrowman's ratio branch scales it by full/live body Cd at M0.3, zero AoA,
  288.15 K and 101325 Pa, then retains J7-K1's area correction. A separate
  calculator calls only the three drag buckets, with scratch warnings; it never
  enters calculateOverrideCD or mutates the caller's scratch/calculator map.
  The full reference is lazy and each live active-stage bit string is cached.
  Aerodynamic/tree invalidation drops both caches. Fully active stage sets return
  exactly one without probing, and multiplication by one is explicitly skipped.
  Designs with empty stages probe once, then cache exactly one when the body
  references match. The key uses the configuration's own stage numbers.
  The full-reference clone explicitly invalidates bounds/reference caches after
  activating all stages. The all-active return precedes checkCache so a fresh
  getForceAnalysis cannot void its in-progress calcMap on that path.
  Both Hybrid endpoints share one scale/cache, from the band's blended body
  curve evaluated at fixed M0.3; the current-Mach blend remains unchanged.
- **Degenerate reference:** a nonfinite or nonpositive full/live body reference
  uses the carrier's scalar overrideCD, followed by J7-K1's area correction.
  A ratio times zero cannot preserve a shroud's drag area. Typed/.ork overrides never
  receive the flag. Attached flights, single-stage flights and static outputs
  retain their existing arithmetic. This supersedes the shroud residual stated
  in the J7-K1 entry below. The remaining model limit is the live body's Mach
  curve: on a clean sustainer shroud drag can fall above Mach 1 to about half
  its Mach-0.3 size at Mach 2; the guide now states this explicitly.
- **A25:4-1:** OrkEngine's summary whitelist includes TYPE_SPEED_OF_SOUND (Vs).
  The shared app/API report already uses Mach times Vs for the first opening;
  older results retain the existing ground-speed fallback. tc remains excluded.
- **Verification status:** the orchestrator rebuilt the r2 kernel: golden
  468 -> 470 lines, 0 existing rows changed; difftest OK 470, 317 bit-identical,
  153 within tolerance. These are supplied orchestrator results, not a delegate
  rerun. The r3 scalar fallback/cache hardening needs another rebuild and its
  mutation checks. See .lane/REPORT.md for outstanding gates and measurements.
- **Dec21:KL1-5 closure (2026-11-29, 78507ea5 and 25062965):** the KS1 r3
  rebuild recorded 470 golden rows with zero existing rows changed. The
  differential passed with 317 bit-identical and 153 within tolerance. The
  register records four r3 kernel mutations after the rebuild.

## Generated override reference area after separation (J7-K1, 2026-11-26)

- **Why:** engineTree normalizes bump and camera-shroud scalar/ratio overrides
  against the full design. A separated branch with half that reference diameter
  previously delivered only one quarter of its intended override drag area.
- **Change:** `RocketComponent.overrideCDReferenceRadius` defaults to NaN and has
  bridge-only, event-free accessors (clones copy the primitive). ComponentFactory
  accepts only finite positive radii. engineTree emits the whole design radius on
  every generated protuberance and camera-shroud carrier. After either override
  branch, `BarrowmanCalculator.calculateOverrideCD` multiplies by the
  squared carried/live radius ratio. The diameter fallback matches
  ReferenceType.MAXIMUM. Equal radii skip the multiplication entirely: TeaVM
  reassociated the original cd * (A0 / Ar) into cd * PI * r0^2 / Ar, introducing
  rounding even when both areas matched. The explicit radius comparison keeps
  attached/static/own-radius runs bit-identical without relying on grouping.
- **Divergence:** MMRocket-original correctness fix, inert unless the new key is
  present. Typed/.ork and assembly overrides retain desktop live-area semantics.
  Sustainer, booster and separated pod configurations use the same calculation;
  Hybrid's two inner calculators receive the same conditions and scale.
- **Oracle (round 2 rebuild PENDING):** the orchestrator's round 1 evidence has
  464 unchanged existing goldenJvm rows plus four appended rows; difftest passed
  468 rows. Round 2 changes the scaling arithmetic and needs another rebuild.
  Append-only `cdreference.*` golden rows exercise absent, own-radius and
  doubled-radius scalar and ratio cases.
  Compare goldenJvm before/after: existing rows must remain unchanged; only
  appended rows are new. Then compare JVM/TeaVM with difftest. Engine force-sample
  tests require a fourfold override at doubled radius and exact sweep identity
  at own radius; full-series engine/app tests check both sides of separation,
  the narrower booster, Hybrid/Kbf and desktop controls. No round 2 build/golden,
  kernel mutation or corpus result is claimed here; see `.lane/REPORT.md`.
- **Dec21:KL1-5 follow-up:** J7-K1 r2 (6446d57c, 2026-11-27) was rebuilt
  and passed its 468-row differential. The release register records the same
  result for the shipped artifact.
- **Notes consequence:** post-separation flight numbers change when a generated
  carrier remains on a branch whose reference diameter changes. No static/panel
  or export formula changes. Corpus populations and before/after apogees must be
  measured through engineTree after rebuilding. Camera shrouds retain the known
  limit that their Mach-0.3 normalization uses the full stack's body Cd while
  post-separation drag tracks the remaining branch's body Cd. No per-stage probe
  or Mach-flat fallback is introduced by this fix.

Every file in `patches/` REPLACES the same-relative-path upstream file during carve
(`scripts/carve.mjs`). Patches must be minimal, documented here, and re-audited when
upgrading the upstream OpenRocket version. Diff a patch against upstream with:

```
git diff --no-index <openrocket-src>/<path> patches/<path>
```

## Active patches (all: TeaVM classlib gaps — not behavior changes)

### aerodynamics/BarrowmanCalculator.java - experimental Hybrid (2026-10-02 sandbox)
- **Why:** retain the Kbf force law below an experimental Mach band and the
  Supersonic force law above it, without changing flags on cached calculators.
- **Change:** `hybrid(low, high)` creates a Barrowman subclass with two permanent
  endpoint calculators: Kbf `(true,false)` and Supersonic `(true,true)`. It returns
  endpoint objects directly outside the band and smoothstep-blends complete forces
  inside. CP uses blended CNalpha first moments in all three coordinates; zero
  weight follows `AerodynamicForces`' `MathUtil.equals(0, weight)` convention.
  Final Cm/Cyaw are already damped; reported damping is blended separately, never
  subtracted twice. Each endpoint finishes its own drag/override scratch calculation.
- **Integration:** preserves `newInstance`, stall margin, CP/worst-CP and force
  analysis. The subtype and its Kbf flag retain RK4's pressure-thrust admission.
  The bridge selects it for static info, drag sweeps and simulations, opt-in only;
  defaults are Mach 0.8-1.2, with finite `0 <= low < high` bridge validation.
  Existing endpoint code and default/Auto selection are unchanged.
- **Evidence:** `packages/engine/src/hybridAero.test.ts` checks all 19 numeric
  force/CP fields, exact endpoints, the smoothstep law, reverse crossings, bounded
  0.005-Mach steps, preview/component sums and zero normal-force weight.
  `pressureThrust.test.ts` exercises Hybrid with the same pressure-thrust formula
  and staging/pod cases as the existing models. Review regressions use the bridge's
  `getAeroDiagnostics` to exercise getCP/getWorstCP at Mach 0.3 inside a custom
  band, asymmetric rounded freeform fins, newInstance band retention, and signed
  stall margins. The diagnostic clone switch calls the actual newInstance method.
  Sandbox build, golden comparison,
  differential checks and mutation results are recorded in `CODEX-REPORT.md`.
- **Limit:** the band and blend are an experiment, not a measured aerodynamic
  improvement or permission to change the default. No endpoint equations changed.

### simulation/BasicEventSimulationEngine.java
- **Why:** TeaVM 0.15's `java.util.Formatter` does not implement the `%g`
  conversion; the STAGE_SEPARATION handler logs `String.format("==>> @ %g; ...")`
  and threw `UnknownFormatConversionException` on EVERY staged flight under JS.
- **Change:** that one log line: `%g` → `%s` with `Double.toString(...)`.
  Log-only (stderr); zero physics/goldens impact. Found by the staging golden
  scenarios (2026-07-03, Phase 3 Release B).

### rocketcomponent/FreeformFinSet.java (audit 2026-09-22)
- **Why:** the same TeaVM `%g` gap, in the one place it could still be reached.
  `setPoints` refuses an outline that crosses or touches itself (a repeated point does it)
  and rolls back to the previous outline — on a fin set the bridge has just built, the
  constructor's DEFAULT fin — and reports the refusal through two `log.warn(String.format(
  "... (%g, %g) ..."))` lines in `intersects(int)`. On the JVM that logged and the build
  "succeeded" with a fin the design does not draw; under TeaVM the log line itself threw
  `UnknownFormatConversionException: Unknown format conversion: g` out of `buildTree`, which
  refused the build but named nothing. The two runtimes DISAGREED outright, and difftest never
  saw it because no golden ran the path. Audit 2026-09-22, "Degenerate values fail the whole
  build" (the kernel half; the app-side sanitize is separate).
- **Change (three lines changed in place, one block appended):** the two log lines `%g` →
  `%s` with `Double.toString(...)`, exactly as in BasicEventSimulationEngine; `if
  (intersects())` in `setPoints(ArrayList, boolean)` → `if (outlineRefused = intersects())`
  (the same single call); and a `private boolean outlineRefused` + `public boolean
  isOutlineRefused()` appended after upstream's last line. Nothing is inserted above line 609,
  so every line number upstream has — and the app's comments cite (`tree/finOutline.ts`,
  `position.ts`, `solidMesh.ts`, `FinPointsEditor.tsx`) — still holds in the carved copy.
- **The bridge half (not a patch — `api/ComponentFactory.java`):** the freeformfinset case
  now calls `setOutline(fins, pts, node)`, which runs `setPoints` and throws
  `Fin set "<name>": its outline crosses or touches itself, so it cannot be simulated.
  Redraw it in the fin editor.` when `isOutlineRefused()`. Deliberately NOT "roll back like
  the desktop": a design that silently flies the default fin while drawing its own is the
  worse outcome, and it is what the plain `%g` → `%s` alone would have produced in the
  browser — the app's kernel-agreement test (`finOutline.test.ts`, "rejects what buildTree
  dies on") pins the refusal. A DIVERGENCE from desktop's silent substitution, in the bridge,
  in all three aero models.
- **Oracle:** new goldens `freeform.outline.valid/crossing/repeated`
  (`freeformRefusalScenarios()`, appended at the end). **Before the fix difftest FAILED on
  exactly the two refused lines** — JVM `freeform.outline.crossing.info|0.575|...` (the
  default fin: its tip runs 25 mm aft of its root, so the rocket reads 0.575 m against the
  valid outline's 0.55 m) against TeaVM `freeform.outline.crossing.refused|Unknown format
  conversion: g`. After: both runtimes print the same named refusal; differential 377 → 380
  lines, clean (252 bit-identical, 128 within tolerance), and all 377 existing lines — the
  freeform and fillet goldens included — are bit-identical to before.
- **Behavioural guard:** `packages/engine/src/freeformOutline.test.ts` (the named message for
  a crossing and a repeated-point outline, the id fallback, and a valid outline still
  building at its own length). The first two fail against the pre-fix artifact.
- **Artifact:** md5 `dafd535038530da83eacef3083d33f19` → `ee941192e22db85624dd5ed9fd0a03fb`;
  `isOutlineRefused` 0 → 4 occurrences and the `between (%s` format string present.
- **Other `%g` left in the kernel, recorded not changed:** `FinSet.getPointDescr` (`%6.4g`;
  upstream marks it "for debugging", and only `toDebugDetail` calls it) and
  `BoundingBox.toString` (`%g`) — debug and `toString` output only; a grep of the carved
  sources, the patches and the bridge found no build or simulate path calling either. Same fix
  if one ever becomes reachable.

### rocketcomponent/FlightConfigurationId.java + motor/MotorConfigurationId.java
- **Why:** TeaVM 0.15's `java.util.UUID` is string-backed; it lacks `UUID(long, long)`,
  `getMostSignificantBits()`, and `compareTo` — all used by these two key classes.
- **Change:** `java.util.UUID` → `info.openrocket.core.util.LongUUID` (shim), a faithful
  reimplementation of the JDK UUID surface used (identical toString/hashCode/equals/
  compareTo semantics). Pure type swap; no logic changed.
- **Note:** `LongUUID.randomUUID()` is counter-based, so the JVM and TeaVM sides of the
  differential harness, running the same sequence of builds, hand out the same configuration
  ids. **Corrected 2026-11-25 (KD1):** this note used to say the counter was "for reproducible
  differential runs", which read as "runs are reproducible". They were not across rebuilds: the
  counter is process-wide (every build in one app session gets new configuration ids) and
  component ids are `java.util.UUID.randomUUID()` (crypto.randomUUID under TeaVM), so anything
  iterated in an order those ids hash to changed with every build. See Determinism fixes, KD1.

### rocketcomponent/FlightConfiguration.java
- **Why:** TeaVM 0.15 has no `java.util.concurrent.ConcurrentLinkedQueue`.
- **Change:** `ConcurrentLinkedQueue` → `java.util.LinkedList` (2 tokens: import +
  instantiation). Same FIFO iteration order; the engine is single-threaded in the
  browser and in the harness, so the concurrency property was unused.
- **J7-K2 r3:** `invalidateStageBounds()` explicitly drops bounds/reference-length
  caches on the full-design probe clone after setAllStages. It fires no events
  and changes no stage flags; ordinary flight configurations do not call it.

### rocketcomponent/ComponentAssembly.java
- **Why:** `getComponentBounds()` returns `Collections.emptyList()`, and
  `Transformation.transform(Collection)` calls `clear()`/`addAll()` on it. On the JDK,
  `AbstractCollection.clear()` on an *empty* immutable list is a silent no-op; TeaVM's
  immutable-list template throws `UnsupportedOperationException` unconditionally. Upstream
  survives on unspecified JDK behavior.
- **Change:** return `new java.util.ArrayList<>()` (empty, mutable). Behavior-identical.
- **Upstreamable:** yes — this is arguably an upstream latent bug worth a PR.

### aerodynamics/BarrowmanCalculator.java
- **Why:** `buildCalcMap` constructs per-component calculators via
  `Reflection.construct(...)` — walks the component class hierarchy calling
  `Class.forName(<SimpleName> + "Calc")`. No reflection metadata exists under TeaVM
  ("BUG: Suitable constructor for component ... not found" at runtime).
- **Change:** replaced the reflective call with an explicit `createCalcObject()`
  instanceof chain that reproduces the hierarchy-walk resolution exactly
  (FinSet→FinSetCalc, TubeFinSet→TubeFinSetCalc, LaunchLug→LaunchLugCalc,
  RailButton→RailButtonCalc, SymmetricComponent→SymmetricComponentCalc,
  ComponentAssembly→ComponentAssemblyCalc; TubeCalc is abstract and was never
  directly instantiable via reflection either).
- **Note:** must be revisited if upstream adds new `*Calc` classes.

## Simulation correctness fixes

### simulation/SimulationStatus.java + simulation/BasicEventSimulationEngine.java (K9, 2026-09-30)
- **Why:** upstream 24.12 computes an effective launch rod length from launch lugs
  in SimulationStatus, but never uses it at the clearance check: BasicEventSimulationEngine
  compares travel with the full rod length. A lug above the rocket's aft end therefore
  gets excess guided travel and an overstated rod-exit speed. Rail buttons are ignored,
  and the lug search checks only instance [0], the forward instance of a line of guides.
  Register: `docs/open-items.md`, K9 - Rod clearance ignores the effective lug-aware length.
- **Change:** the clearance check uses `getEffectiveLaunchRodLength()`.
  SimulationStatus searches every absolute instance of every active launch lug and rail
  button for the aft-most guide point: lug origin + length, or button centre + outer
  radius. Effective travel is the rod length less the gap from that point to the
  rocket's aft bound, clamped at zero, following the existing length calculation.
- **Protuberance marker:** `engineTree` emits `launchGuide: false` on every
  synthetic RailButton carrier. `api.ComponentFactory` translates that key into
  the component comment `SimulationStatus.NOT_A_LAUNCH_GUIDE`
  (`mmrsim:not-a-launch-guide`); SimulationStatus skips marked buttons in its
  guide search. A comment is otherwise non-functional: it changes no mass, drag
  or geometry and needs no new component field. The marker is core-typed and
  defined in the core SimulationStatus class, so the API bridge references core;
  core never imports an API type across the api/core boundary. An absent flag
  leaves a real button eligible for guidance, including zero-mass/Cd overrides.
- **Why a patch, not a shim:** these are kernel geometry and flight-event decisions,
  not missing Java class-library methods. Correcting a displayed velocity alone would
  leave the rocket mechanically constrained for too long in the simulated flight.
- **Unchanged:** with no lug or button, the full rod length is used (tower semantics).
  Protuberance carriers do not count as guides and preserve that tower behaviour.
  A guide whose aft edge reaches the rocket's aft end also uses the full length.
  Guide mass and drag still apply; the tests override both to isolate clearance.
- **Behavioural guard:** `packages/engine/src/orkEngine.rodClearance.test.ts` flies the
  reference C6 curve on a tilted 1 m rod: no guide, aft lug, raised lug, and a forward-first
  pair of buttons against a lug at the aft button's aft edge. Distances allow one
  integration step of travel; comparisons do not store kernel float goldens.
  The same suite requires a lone `launchGuide: false` button to match the tower's
  exit exactly, while the same unmarked button shortens guided travel.
  `packages/app/src/tree/treeModel.test.ts` pins the flag on every protuberance
  class and its absence on real rail buttons and launch lugs.
  `packages/app/src/services/simReport.kernel.test.ts` pins that the report reads the
  departure at the kernel-reported effective length, at or before the kernel's
  end-of-step LAUNCHROD event.
- **One function, reported to the app:** upstream's inline constructor block is lifted
  into `public static double effectiveLaunchRodLength(FlightConfiguration, double)` on
  SimulationStatus; the constructor calls it, and `api.OrkEngine.simulate` calls it on
  the configuration it is about to fly and prepends `effectiveLaunchRodLength` to the
  result JSON. The app's launch report interpolates the rod-exit speed at that length
  (v0.097's crossing interpolation); without it the report could interpolate only at the
  full rod length, past the true departure whenever a guide sits above the aft end.
- **Impact:** measured: see the corpus comparison.

### simulation/SimulationStatus.java - rail lines and stations (K9-A1, 2026-09-30)
- **Ruling:** Eric's two-button rule, amended after Gemini's independent physics
  review accepted by the orchestrator (CODEX-AMEND-1.md). Rail buttons group by
  absolute atan2(z,y) azimuth with a 1 degree tolerance, wrapping at +/-180.
  On-axis (y=z=0) instances form their own line and never supplement other lines.
  **K9-A2 (same day, review finding):** candidate lines are WINDOWS, not a
  partition — for every button, the buttons within 1 degree above its azimuth (with
  wrap) form one candidate, and the best candidate's second station guides. The
  first cut (sort, cut at the largest angular gap, group greedily from each line's
  first angle) could hand one button of the only usable pair to a neighbour's group:
  buttons at 0 deg (forward) and 0.9 deg (aft) plus a third at -0.5 deg beside the
  forward station flew ZERO guided distance. Any set within 1 degree lies inside the
  window anchored at its lowest angle, so no usable line can be missed. Regression:
  orkEngine.rodClearance.test.ts "a neighbour below the pair cannot split it" and its
  rotated twin — both fail on the greedy code, pass on the windows (37/37).
- **Stations:** within a line, edges within 0.5 mm of its aft-most station edge
  are one station, not independent guides. Sort aft-first; the second distinct
  station's most-aft edge controls. Choose the most-aft such point over usable
  lines. Absolute coordinates include all parent/pod/strap-on instances. Keep K9's
  lug +length and button +outerRadius edges and ignore marked carrier buttons.
- **Alternative launchers:** lugs alone use the aft-most lug. Buttons alone use
  the best usable line, or zero distance if none has two stations. With both a
  lug and usable rail, use the SHORTER clamped guided travel. With lugs and only
  unusable button lines, the lug controls and ignoredButtons explains that choice.
- **Shared result:** launchGuide(configuration, length, allowance) returns length,
  reason (none, lug, buttons, single-button, mixed-lug, mixed-buttons, off), and
  ignoredButtons. Ties between viable launchers choose mixed-lug. The constructor
  and API use this one calculation; an AbstractSimulationListener.startSimulation
  applies it before flight, and stage status copies retain the flown length.
  guideAllowance defaults true; off uses full entered length. The bridge reports
  effectiveLaunchRodLength, launchGuideReason, and launchGuideIgnoredButtons.
- **Zero distance:** the first-pass t=0 LAUNCHROD insertion was REMOVED after the
  review. The existing clearance check runs at/after LIFTOFF (the 2 cm threshold).
  The report reads speed, time, AoA and thrust:weight at that kernel event, with
  no synthetic zero speed. Ground handling has not been changed.
- **Rail slides:** a long angle-holding guide/slide is modelled as a launch lug;
  no button-size heuristic. The UI and guide explain this distinction.
- **Verification:** expanded rodClearance guards cover line/station tolerances,
  wraps, pods, axis-line isolation, mixed launchers and liftoff ordering. App tests
  pin the event-state metrics and every reason/note. Delegate cannot build TeaVM;
  Claude must rebuild, verify shipped symbols, run engine mutations and difftest.
- **KL1-4 closure.** Rebuilt in `b0399319` and `64fa771a` and shipped in v0.144.
  The current vendor artifact contains `effectiveLaunchRodLength` 12 times and
  `launchGuideReason`, `launchGuideIgnoredButtons` and `guideAllowance` once each.
  `64fa771a` records 37/37 rod-clearance tests and two regressions failing on
  the greedy implementation. No difftest result specific to the two-station
  rebuild was found in the feature commits or the v0.144 release record.
  The later integrated v0.148 rebuild (`78d3015d`) records a 421-line difftest pass.

## Determinism fixes (documented behavior change — within upstream's own envelope)

### rocketcomponent/InstanceMap.java
- **Why:** upstream `InstanceMap extends ConcurrentHashMap<RocketComponent, ...>`.
  Two problems: (a) TeaVM's classlib needs a plain `java.util` map here; (b)
  `RocketComponent` has no `hashCode()` override, so hash-map iteration order
  follows *identity hash codes*, which vary per JVM process (HotSpot's
  identity-hash PRNG is time-seeded).
  `BarrowmanCalculator` iterates this map when accumulating per-component forces
  every simulation step; a run-to-run change in FP summation order produces
  ULP-level differences that chaos-amplify over a flight. Observed 2026-07-03: the
  same golden harness produced different `flight.*` lines (different sample counts,
  e.g. 866 vs 867 rows in the windy scenario) across two fresh JVM runs — making
  the bit-identical JVM↔TeaVM differential intermittently impossible to pass.
  Reproduced under `-Xint`, so not JIT-related.
- **Change:** `extends ConcurrentHashMap` → `extends LinkedHashMap` (import +
  extends, 2 tokens). Iteration becomes insertion order — the deterministic
  configuration tree-walk order — identical on JVM and TeaVM. LinkedHashMap is
  plain classlib, so it also satisfies the TeaVM constraint.
- **INCIDENT (2026-08-04 audit):** the LinkedHashMap version had been sitting at
  the dead path `patches/rocketcomponent/InstanceMap.java` since it was written
  (carve.mjs resolves patches at the full manifest-relative path
  `patches/info/openrocket/core/...`), while the active path carried an
  undocumented interim `ConcurrentHashMap → HashMap` classlib-only patch — so
  the shipped kernel had identity-hash iteration order the whole time (the
  differential passed on tolerances + the JS side's deterministic object ids).
  Restored 2026-08-04; carve.mjs now FAILS on any patch file that doesn't match
  a manifest entry, so a mis-pathed patch can't go silent again.
- **Physics note:** this *selects one* FP summation order from the set upstream
  randomly wanders across runs; every result stays inside upstream's own
  run-to-run envelope (ULP-level). Aligned with this project's "deterministic
  simulations by choice" rule (seeded wind, LongUUID).
- **Upstreamable:** arguably — upstream simulations are nondeterministic at the
  ULP level run-to-run because of this.
- **Correction (KD1, 2026-11-25):** the Why above says `RocketComponent` has no `hashCode()`
  override. It has one, upstream too: `hashCode()` returns `id.hashCode()`, and the id is a
  random UUID (SecureRandom on the JVM, crypto.randomUUID under TeaVM). The order still varied
  from run to run, so the fix and its effect stand; but it varied with every BUILD, not only
  with every JVM process, and that is how the same mechanism survived in two other containers
  until KD1 (next entry).

### rocketcomponent/FlightConfiguration.java + util/MonitorableSet.java (NEW patch) - motors and deployed recovery devices iterate in design order, not UUID-hash order (KD1, 2026-11-25)
- **Why:** the same design, built afresh and flown again, did not always give the same
  flight; reusing one built handle did. Probe-backed review 2026-11-25 (fix lane KD1;
  probes `.claude/fix-2026-11-25d/probes/__probe_det_*`). Two containers iterated in an
  order that changed with every build:
  1. `FlightConfiguration.motors` was a `HashMap<MotorConfigurationId, MotorConfiguration>`.
     `MotorConfigurationId`'s key is the mount's UUID `hashCode()` (random per build) shifted
     into the high word, folded with the `FlightConfigurationId` (LongUUID's process-wide
     counter, new for every build). `getAllMotors()` is that map's `values()`, so
     `SimulationStatus.populateMotors` built the motor-state list in hash order;
     `RK4SimulationStepper.calculateThrust` sums thrust over it (float addition is
     order-dependent) and `BasicEventSimulationEngine.handleEvents` queues IGNITION per motor
     in that order (same-time ties in the `EventQueue` then follow insertion history, so
     BURNOUT and EJECTION_CHARGE follow too). With three or more mounts thrusting at once on
     motors that are not all bit-identical the sum's last bit moved and adaptive stepping
     amplified it: measured on synthetic rings (v0.217, rebuilt 8-24 times in one process)
     up to **1.1 cm apogee and 0.025-0.044 s time to apogee** on a 6-tube ring with mixed
     thrust, length and delay (recorded series 807-833 samples long), 1e-11 to 1e-6 m on
     most others. With two or more mounts, same-time motor events changed order even when
     every number held. Two mounts cannot move a number: a two-term sum is commutative.
  2. `SimulationStatus.deployedRecoveryDevices` is a `MonitorableSet`, which extends
     `HashSet`; `RecoveryDevice` hashes by its random UUID. `BasicLandingStepper.computeCD`
     sums `count * CD * area / refArea` over it. With three or more devices out at once whose
     CdA terms round differently by order, the descent moved: ten such three-chute sets each
     gave 2-3 different descents in 8 rebuilds (the ground-hit time in its 14th significant
     digit, or the summed altitude series).
- **Change (one token each):** `motors = new HashMap<>()` → `new java.util.LinkedHashMap<>()`
  (the map is final and built only there; `clone(Rocket)` and `copy()` build a new
  configuration through the constructor; `updateMotors()` clears it and re-puts in
  `getActiveComponents()` order, a breadth-first walk from the Integer-keyed active stages,
  so iteration order is a function of the design alone). `MonitorableSet extends HashSet` →
  `extends LinkedHashSet` (a new whole-file patch; its only user is the deployed-device set,
  filled in deployment-event order and copied with `clear()` + `addAll()`; `clone()` has no
  caller). Both are plain classlib, so the TeaVM constraint holds.
- **Artifact:** the motors change alone produced a ONE-line artifact diff against v0.217's
  committed kernel (`$this.$motors0 = ju_HashMap__init_()` → `ju_LinkedHashMap__init_()`),
  so the rest of the rebuild is byte-identical to the shipped one. With MonitorableSet:
  `iocu_MonitorableSet` now extends `ju_LinkedHashSet` (LinkedHashSet 0 → 9 occurrences;
  the remaining diff is HashSet constructor renumbering and metadata batching from linking
  one more class). md5 `36ec42bc...` (v0.217) → `6b2a4b82066b88842f5947cc61978347`.
- **Evidence:** `goldenJvm` 464/464 lines and the TeaVM golden output 464/464 lines
  identical before and after (no golden has three or more distinct motors thrusting at once
  or three devices out at once); difftest clean (464 lines, 312 bit-identical, 152 within
  tolerance, unchanged). App guard `packages/app/src/services/rebuildDeterminism.test.ts`:
  a 6-tube ring of six distinct motors, a 4-tube mixed ring on a 5 degree rod in 4 m/s wind,
  and one motor with three chutes deployed together, each rebuilt 5-6 times through
  `simulateDesign`; apogee, time to apogee, max velocity, the event list and the time and
  altitude series must be bit-identical. On the v0.217 kernel all three fail (twice
  running); on a build with only the motors change the chute case fails; with both, all
  pass. `batchSweep.test.ts` "Round 4 synchronous reversed loaded pairs" (its batch apogee
  against an ordinary Launch, `toBeCloseTo(.., 6)` on a 4-tube ring): v0.217 differed in
  5 of 10 runs by up to 1.5e-12 m, KD1 bit-identical 10 of 10.
- **What moves for users:** only designs with two or more motor-carrying mounts, or three
  or more recovery devices deployed together. Each such flight now gives ONE answer instead
  of one of a spread; the answer is one of the summation orders upstream wanders across, so
  it stays inside upstream's own run-to-run envelope. Tester corpus (every `User files` design,
  app default aero, each case rebuilt 3 times on each kernel): 402 file/configuration cases, 74
  with two or more motor-carrying mounts or three or more devices, 71 flown (the same 3 refused
  on both: unresolved motors, no motor). KD1 rebuild-identical 71/71; apogee, time to apogee, max
  velocity, flight time and the altitude series bit-identical to EVERY v0.217 rebuild 71/71;
  warnings identical 71/71. Only one design ignites more than two separate mounts at once
  (`8 in Goblin 4 x 75mm v2`, .ork and .rkt, 3 configurations each, four mounts whose motors are
  identical or two identical pairs); re-flown 12 times per kernel, v0.217 gave 4-10 different
  same-time event orders and never a different number, and KD1 matches its numbers exactly.
  Every other case ignites its mounts one at a time (multi-stage) or two at once
  (`complexj.ork`), and none deploys more than two devices at once, so no corpus number
  moved: what users see change is the order of same-time events on designs like the Goblin.
- **Upstreamable:** yes, both (same reasoning as InstanceMap). Not changed and recorded:
  `MotorConfigurationId` keeps only the mount UUID's 32-bit hash, so two mounts whose hashes
  collide would share a key and one motor would drop out (about n^2 / 2^33 per build).

## Feature patches (documented physics extension — RASAero gap features)

These add capability OpenRocket lacks. Each is designed to be **default-off**: with
its new input at its zero default, every drag value is bit-identical to upstream, so
all pre-existing goldens/differential lines are unaffected. New behavior appears only
when a design opts in.

### RASAero feature #2 — power-on vs power-off base drag (nozzle-exit plume model)

RASAero computes a distinct power-on drag coefficient: during motor burn the exhaust
plume pressurizes the base area over the nozzle-exit footprint, recovering that area's
base pressure and lowering base drag (nozzle exit dia = 0 → power-on CD = power-off CD).
OpenRocket's `calculateBaseCD` is Mach-only with no thrust/nozzle term. Model chosen
(no published formula exists): **power-on base area = max(0, baseArea − nozzleExitArea)**
while the owning stage's motor thrusts — the literal geometric mechanism the RASAero
Manual and Rogers & Cooper (2011) describe. Reproduces the exact ARCAS power-off↔power-on
CD split (constant ~0.017 at low Mach). Supersonic large-nozzle *augmentation* (beyond
neutralizing base drag) is deferred to feature #1. Four files:

- **rocketcomponent/AxialStage.java** — add `double nozzleExitDiameter` (metres, default
  0) + getter/setter. Primitive, so `copyWithOriginalID`'s clone copies it; no other change.
- **aerodynamics/FlightConditions.java** — add `Set<Integer> thrustingStages` (empty =
  coast) + getter/setter/`isStageThrusting(int)`; deep-copied in `clone()`. Excluded from
  `equals()/hashCode()` (transient force-model input, not a defining condition).
- **simulation/AbstractSimulationStepper.java** — in `calculateFlightConditions`, populate
  `thrustingStages` from `status.getActiveMotors()` (thrust > 0 → add mount's stage number),
  mirroring `RK4SimulationStepper.calculateThrust`. Applied on all exit paths.
- **aerodynamics/BarrowmanCalculator.java** — in the instance `calculateBaseCD` aft-base
  block, subtract the owning stage's nozzle-exit area from the base area when that stage
  `isStageThrusting`. (This file already carried a TeaVM reflection patch — see below.)
  **Since 2026-09-22 only from the stage's AFT-MOST base** (`isStageAftBase`): until then
  every base in the stage took an area of its own, pods and step-downs included — see
  "Correctness fixes", *the power-on nozzle credit lands on the stage's aft-most base*.
- Bridge (not a patch): `api/OrkEngine.applySeparationConfig` reads `nozzleExitDiameter`
  off the stage node and calls the setter. App side: `<nozzleexitdiameter>` in `.ork`
  (metres) + a per-stage schema field.
- **Guard:** default 0 keeps all goldens bit-identical; the `nozzle.basecd.*` golden
  scenario exercises the power-on path (power-off must equal the no-nozzle base CD, power-on
  must be strictly lower). Run difftest AND engine vitest after rebuild.
- **Engine vitest guard, flight half (2026-10-11):** `packages/engine/src/powerOnBaseDragFlight.test.ts` -
  every recorded powered-ascent row's `Cdb` equals the subsonic base law at that row's own Mach times
  the nozzle annulus while the motor burns, and the full base when it does not (Kbf, and the supersonic
  flag alone); Classic and a nozzle-less stage keep the full base. Every older guard reads
  `getDragSweep`, which marks every stage thrusting itself, so none of them could see
  `applyThrustState`. Mutation (artifact edited, `setThrustingStages` handed an empty set): fails.

### RASAero feature #3 — opt-in Rogers Modified Barrowman body-fin interference (Kbf)

Classic Barrowman (and OpenRocket) applies only the "fins in presence of body" factor
`Kfb = 1 + τ` (τ = r/(s+r)) to the fins and DROPS the reciprocal body carryover `Kbf`
(NACA 1307 `K_B(W)`). RASAero's "Rogers Modified Barrowman" adds it back. Opt-in: default
OFF ⇒ CP/CNα bit-identical to classic Barrowman. Model: slender-body theory gives total
fin+carryover load `(1+τ)² · (fin-alone)`; OpenRocket already credits `(1+τ)`, so the body
carryover that completes it is `τ(1+τ)·(fin-alone) = τ·cna`, placed at the fin ROOT
quarter-chord (NACA 1307 puts the carryover near the root; forward of the swept-fin MAC).
Net effect: CP moves slightly AFT, which **RAISES the static margin the app shows** — static
margin is `(xCP − xCG)/d` with x increasing aft, so "aft" is not "conservative", and this line
said *"more conservative margin"* until **2026-09-21**. It is the closer answer for the
geometries it was validated against, not automatically the safer one; on an erroneous aft
prediction it overstates how much margin the rocket has. *(Correction prompted by Ken Karbon,
Apogee Peak of Flight 687, which measures the base's own contribution to CP at 0.0015 caliber.)*
Two files + bridge:

- **aerodynamics/BarrowmanCalculator.java** (extends the existing TeaVM-reflection patch):
  add `boolean rogersKbf` + `setRogersKbf`/`isRogersKbf`; `newInstance()` preserves it;
  `createCalcObject` becomes an instance method and binds the flag onto each `FinSetCalc`.
- **aerodynamics/barrowman/FinSetCalc.java** (NEW patch): add `boolean rogersKbf` +
  `setRogersKbf`; in `calculateNonaxialForces`, when enabled and τ>0, average a
  `Coordinate(rootQuarterChord, 0, 0, τ·cna)` carryover into the emitted fin CP (and use
  the combined weight for CN/Cm). Flag off ⇒ the original `Coordinate(x,0,0,cna)`.
- Bridge (not a patch): `api/OrkEngine` — a per-design `RocketCtx.rogersKbf` set by the
  `setRogersModifiedBarrowman(handle, bool)` @JSExport; `getStaticInfo` and `simulateJson`
  build the `BarrowmanCalculator` with the flag so the displayed CP AND the flight sim agree.
- **Guard:** default off keeps all goldens bit-identical; the `rogerskbf.*` golden scenario
  asserts on≠off (CP shifts aft) and JVM↔JS parity. Deferred (per the research, mixed
  foundation): the low-α nose→body carryover (unpublished Rogers formula) and upgrading the
  existing Galejs body-lift term to full Jorgensen η·Cd_c (proprietary DATCOM Cd_c). See the
  session's #3 research (wcs25co8u) — OpenRocket's Galejs term is ALREADY a ∝sin²α crossflow.
- **Engine vitest guard (2026-10-11):** `packages/engine/src/kbfCarryover.test.ts` - fin CNa Kbf/Classic
  = 1 + tau and the added load at the root quarter chord (1e-9 m), three geometries, M0.3/0.6, Kbf and
  Hybrid; under Supersonic the fin CNa is exactly the NACA 1307 split with no Kbf term on top, at the
  classic fin CP. Mutations (artifact edited: term removed, placed at half chord, leaking into
  Supersonic): each fails.

### RASAero feature #1 Phase 1 — opt-in supersonic aerodynamics (CP/CNα vs Mach)

The classic kernel freezes body CNα/CP at the slender-body value for ALL Mach and uses
the single-surface Busemann coefficient (K1 = 2/β) as the whole supersonic fin slope —
HALF of 2D linear theory. Result (measured by validation/score.mjs): combined CP races
forward ~2× too far (ARCAS model 27 %L vs tunnel 57 %L at M4.63) and CNα is ~half of
free-flight data. Opt-in flag `supersonicAero`, default OFF ⇒ bit-identical. Model
calibrated against NASA TN D-4013/D-4014 (ARCAS), DREV-TM-9703 (Basic Finner) — see
docs/research/validation-anchors-2026-08-03.md and the spec doc areas 6/7. Files:

- **aerodynamics/BarrowmanCalculator.java** (extends existing patch): `boolean
  supersonicAero` + setter/getter, preserved in `newInstance()`, bound onto each
  `FinSetCalc` AND `SymmetricComponentCalc` in `createCalcObject`.
- **aerodynamics/barrowman/FinSetCalc.java** (extends existing patch), flag-on only:
  (1) supersonic branch scaled by `2·(1 − 1/(2·AR·β))` (2D 4/β level with the standard
  finite-span tip correction, floored at 0.25), evaluated ANALYTICALLY (no grid ⇒ no
  M4.9 clamp); the transonic bridge endpoint scales identically so the 0.9–1.5 quintic
  stays continuous. (2) Body-fin interference `(1+τ)` replaced by the exact NACA Report
  1307 Eq. 14 split `K_W(B) + fa·K_B(W)` at all Mach, with afterbody carryover factor
  `fa = min(1, 0.5 + afterbody/rootChord)` (computed in the constructor by walking the
  parent body + aft symmetric siblings; fins flush with the base get half carryover; since
  2026-10-08 the walk follows stations and an overhanging fin's overhang uses up the following parts -
  see the row 75 entry below).
  The `rogersKbf` term is suppressed while this flag is on (1307 already contains the
  full carryover — double counting otherwise).
- **aerodynamics/barrowman/SymmetricComponentCalc.java** (NEW patch — first SCC patch):
  flag-on, for NOSE components only (foreRadius ≈ 0): `CNα(M) = CNα_slender · (1 +
  g·(min(M,5) − 1))` above M1, g = 0.10 conical / 0.07 ogive-class — a calibrated
  surrogate bracketed by exact Taylor–Maccoll values (Sims SP-3004 class results reach
  ~1.2–1.4× slender by M4–5), pending full SOSE. Transitions/boattails stay slender
  (Phase-2+ work; HB-2's flare physics is documented as out of Phase-1 scope).
- Bridge (not a patch): `RocketCtx.supersonicAero`, `setSupersonicAero(handle, bool)`
  @JSExport, applied in `getStaticInfo`, `simulateJson` AND `getDragSweep`.
- **Guard:** default off keeps all goldens bit-identical; the `ssaero.*` golden
  scenarios lock CP/CNα at M1.2/2/4/8 for both flag states JVM↔JS. Scored result:
  validation harness gate points 8/137 (classic) → see the Phase-1 scorecard.
- **Engine vitest guards (2026-10-11):** `packages/engine/src/supersonicNose.test.ts` (nose CNa
  x (1 + g (min(M,5) - 1)), g 0.10 cone / 0.07 other shapes; a transition stays slender) and
  `supersonicFinSlope.test.ts` (Supersonic/Classic fin CNa = 2 max(1 - 1/(2 AR beta), 0.25) x the 1307
  split / (1 + tau), on the K1 table's own Mach steps, AR 2 / 1.04 / 0.24). Mutations (g, the M5 cap,
  the growth, the 2D factor, the floor, the tip correction, the 1307 split): each fails.

**Phase 2 additions (drag fidelity, same `supersonicAero` flag, same files):**

- **FinSetCalc.calculatePressureCD**: AIRFOIL (sharp streamlined) sections no longer
  get the swept-cylinder blunt-LE drag plateau (~1.2 on LE frontal area, Mach-flat,
  with a (1−M²)^−0.417 subsonic form that blows up at M0.9). Flag on: subsonic
  pressure ≈ 0 (profile drag lives in the friction form factor), supersonic
  thin-airfoil wave drag K·4(t/c)²/β (K=4/3 biconvex) × cos²(LE sweep) on planform
  area, blended M0.9–1.2. ROUNDED/SQUARE unchanged (their bluntness is real).
- **FinSetCalc.calculateFrictionCD**: flag on ×1.8 — fin-body junction interference
  drag, calibrated to the D-4013 fins-on/off tunnel increment (fin set adds ~2× bare
  fin friction) and consistent with RASAero's printed "Fin Interference" component.
- **SymmetricComponentCalc.calculatePressureCD**: (a) boattails/reducers get
  supersonic wave drag (linearized strip Cp = −2θ/β on the expansion surface),
  blended M0.8→1.5 from the classic subsonic estimate (the 1/β form diverges near
  M1, so the bridge skips the divergent region); classic flag-off path returns the
  identical old values. (b) Nose interpolators no longer clamp flat past their last
  data point: conical/ogive continue on their analytic branch (2.1 sinφ² + 0.5 sinφ/β,
  physical 1/β decay, any Mach); TR R-100 table shapes decay with the Fleeman/Bonney
  Mach shape (1.59 + 1.83/M²).
- **BarrowmanCalculator.effectiveBaseCD**: flag on caps 0.25/M at 1.2/M² (≈0.85 of
  the vacuum base limit 2/(γM²)) — crossover ≈ M4.8, matches HB-2 base data trend.
- **Bridge getDragSweep**: optional `machAlt` [[M, alt_m], …] table pins the ISA
  atmosphere (hence Re) per Mach point — the harness matches wind-tunnel Re/ft with
  it (same mechanism as RASAero's Mach-Alt input). Not a physics change.
- **Goldens:** `ssaerocd.*` lines lock the flag-on CD decomposition at M1.2/2/4/8
  (differential 252 → 256 lines).
- **Engine vitest guards (2026-10-11):** past a nose table's last Mach, `supersonicNose.test.ts` asserts
  the cone's analytic branch and the stored-table decay `(1.59 + 1.83/M^2)` against the flag-off flat
  clamp; `supersonicBaseFriction.test.ts` the 1.2/M^2 base cap (0.25/M with the flag off);
  `finInterferenceFriction.test.ts` the x1.8 (its own entry below). Both baselines above run Kbf with
  the flag off, not Classic, which shares that code but is not flown there. The Phase-2 boat-tail blend was
  replaced in Phase 5 and is guarded there. Mutations (decay to a flat clamp, cap removed): each fails.
- **Scored result:** 52/137 → **68/137**; ARCAS-Short supersonic CD 7/7, Long 5/6,
  subsonic green with polished fixtures + Re-matching. Documented limitations: the
  transonic peak band M0.95–1.2 underpredicts against the tunnel by up to ~0.2–0.3
  CD (fin transonic drag rise ≈4× subsonic in the tunnel data; RASAero underpredicts
  the same anchors by 0.10–0.22) — the transonic-refinement backlog item; Basic
  Finner Cx0 low ~0.05–0.13 pending its wedge fins' blunt-TE base drag (feature #4
  airfoils); HB-2 flare/bluntness unchanged (hypersonic phase).

### RASAero feature #4 (build Phase 3) — fin airfoil cross-sections + LE radius

RASAero's 8 fin sections vs the kernel's 3 (square/rounded/airfoil). Input-gated like
feature #2 (no flag): absent inputs ⇒ bit-identical classic behavior. Files:

- **rocketcomponent/FinSet.java** (NEW patch — additive only): properties
  `airfoilSection` (null | "hexagonal" | "naca" | "doublewedge" | "biconvex" |
  "hexbluntbase" | "singlewedge"), `airfoilLeDiamond` / `airfoilTeDiamond` (m,
  chordwise chamfer lengths at mid-span), `finLeRadius` (m); accessors fire
  AERODYNAMIC_CHANGE. RASAero's "Rounded"/"Square" sections stay the classic
  CrossSection values.
- **aerodynamics/barrowman/FinSetCalc.java** (extends existing patch):
  `sectionPressureCD` — per-shape linearized thickness wave drag (DATCOM 4.1.5.1 /
  Hoerner): hexagonal τ²/β(1/a1+1/a2); naca & biconvex (16/3)τ²/β (naca adds the
  implicit nose radius 1.1019·τ²·c as LE bluntness); doublewedge τ²/(β·m(1−m));
  hexbluntbase τ²/(β·a1) + base; singlewedge τ²/β + base. Wave blends in over
  M0.9–1.2, swept by cos²Γ_LE, referenced to planform. Blunt-base sections carry
  fin base drag baseCD·τ at all Mach (RASAero's "Fin Base" component). Optional LE
  radius adds the kernel's swept-cylinder Mach fit on its 2r frontal height.
  Sections do not alter CNα/CP (thickness is drag-only in linear theory).
- Bridge: ComponentFactory parses the four inputs on any FinSet type.
- **Goldens:** `finsection.wedge` / `finsection.hexle` lines (differential 256 → 258).
- **Scored result:** 68 → 65/137 — an HONEST decrease: Basic Finner's fixture now
  uses its true `singlewedge` section, and the correct wedge thickness term (τ²/β)
  is smaller than the biconvex placeholder (16/3·τ²/β) that had been accidentally
  masking a remaining systematic deficit. Finner Cx0 now reads −0.04 (M4) to −0.13
  (M1.8) below free-flight across the board — suspected free-flight base-drag
  environment (base pressure behind a FINNED body runs below the clean-cylinder
  Hoerner law) + the transonic band; flagged for the refinement phase (candidates:
  McCoy/BRL base-pressure correlation, NACA RM A53D02 digitization). ARCAS keeps
  its biconvex-class 'airfoil' (its rounded-LE double wedge is well-approximated
  and all its CD/CP series stay green).

### RASAero feature #1 Phase 4 — hypersonic corrections (same `supersonicAero` flag)

- **BarrowmanCalculator.calculateFrictionCD**: the turbulent compressibility fit
  `1/(1+0.15M²)^0.58` tracks Van Driest II only to M≈4; flag on fades to the VD-II
  adiabatic-wall engineering fit `1/(1+0.144M²)^0.65` (Hopkins & Inouye, NASA TN
  D-6945) over M3.5–4.5.
- **SymmetricComponentCalc**: the analytic cone/ogive extension's `2.1·sinφ²`
  asymptote is a transonic-range calibration; exact cone solutions and modified-
  Newtonian theory sit lower hypersonically. Flag on fades the coefficient from 2.1
  to `Cp_max(M)` (Rayleigh-pitot stagnation Cp, NACA Rep. 1135 Eq. 100, → 1.839)
  over M4–8. New helper `stagnationCpMax`.
- **Scored:** score unchanged at 65/137, but the physics moved the right way where
  it matters: HB-2 CA0 excess at M8–10 fell ~45% (+0.25 → +0.14) and ARCAS M4.65
  tightened to −0.003. Remaining HB-2 gaps are DOCUMENTED limitations, deliberately
  unmodeled: (a) spherical-cap nose bluntness (HB-2's 0.300 d cap — needs a tip-
  radius input + MNT cap/Jackson matching); (b) flare-effectiveness decay with Mach
  (HB-2 CNα measured 4.6→3.1 /rad over M2→10 while slender flare theory is
  Mach-flat — flare-specific physics with no hobby-rocket relevance and only one
  dataset to calibrate on). Both parked as the "blunt/flare body" refinement item.
- **Engine vitest guards (2026-10-11):** `supersonicBaseFriction.test.ts` - on a mirror finish (turbulent
  Cf above the roughness limit at every Mach) the Supersonic/flag-off (Kbf) friction ratio is the blend of the
  two compressibility factors over M3.5-4.5 and exactly 1 through M3.5; `supersonicNose.test.ts` - the
  cone's coefficient fades 2.1 -> Cp_max(M) over M4-8. On the default paint finish the roughness limit
  binds over about M4-6.5 and hides the friction fade there. Mutations (either fade off): each fails.

### RASAero feature #1 Phase 5 — boat-tail transonic shape + ogive nose wave drag + LE-sonic fin sweep (same `supersonicAero` flag)

Three shape-selective corrections, each aimed at a defect that the 2026-08-25 anchor
revision made harness-visible. Full before/after accounting:
`validation/scorecard-phase5-2026-08-25.md`.

- **SymmetricComponentCalc — boat-tail wave drag rebuilt (the "M1.5 kink").**
  Phase 2 blended LINEARLY from the subsonic base-scaled estimate at M0.8 to the
  linearized strip value `2θ/β` at M1.5, which put the boat-tail's MAXIMUM at
  exactly M1.500. Measured on the re-fixtured ARCAS Long (flag on, Re-matched):
  the Transition row climbed to 0.3768 at M1.500 and the total-CD curve carried
  **two** transonic peaks — M1.150 (0.6552) and M1.500 (0.6601) — with the false
  one as the global maximum. Two testers saw it. Phase 5 replaces the branch with
  `M ≤ 0.90` classic estimate → smoothstep to M1.05 → plateau M1.05–1.20 → **exact
  Prandtl–Meyer** expansion Cp above M1.20 (new `prandtlMeyerNu` / `pmExpansionCp`;
  θ clamped at 20° where a boat tail separates and goes base-like, Hoerner FDD).
  The linearized `2θ/β` also ran OVER exact PM by a Mach-dependent factor —
  measured for the ARCAS 15° turn: exact/linear 0.66 (M1.2), 0.73 (M1.8), 0.50
  (M4.65) — so the level moved too, not only the shape. **Measured result:** the
  boat-tail row now has a single maximum at **M1.050 = 0.4376** and decays
  monotonically to M10 (0.29390 at M1.500, where the false peak used to be).
  `pmExpansionCp` inverts ν(M₂)=ν₂ by a **fixed-count bisection** (exactly 48
  halvings of [M, 60], no epsilon test) so the JVM and TeaVM run an identical
  operation sequence — the kWB1307/stagnationCpMax determinism discipline; the new
  `ssphase5.boattail` goldens are bit-identical across both backends.
- **SymmetricComponentCalc — Fleeman ogive NOSE wave drag.** The classic OGIVE
  branch derives its whole supersonic curve from `sinphi`, the surface slope over
  the aft 1 % of the shape — which for a *tangent* ogive is zero by construction.
  Measured: sinphi 0.00105 (ARCAS nose) / 0.00123 (RM A53D02 nose), nose pressure
  CD **0.00031 at M2** on a nose-plus-tube isolation run. The only supersonic nose
  pressure left was a **spurious transonic bump** (0.058/0.075 at M1.05/1.10
  collapsing to 0.0006 at M1.3) that the fixed sonic slope `4/(γ+1)` drives through
  the M1–1.3 cubic between two near-zero endpoints. Flag on, and only for NOSE
  ogives with shape parameter ≥ 0.35 (cone-like secants and every CONICAL nose keep
  the classic branch, so Basic Finner and HB-2 are untouched — verified byte-equal):
  rebuild the same M1–1.3 bridge around `CD = (1.59 + 1.83/M²)·(atan(0.5/(l_N/d)))^1.69`
  (Fleeman, *Tactical Missile Design*, base-area referenced — the Fleeman/Bonney
  lineage Phase 2 already uses for table-end decay) and continue on it above M1.3.
  The 1.59 floor IS the hypersonic asymptote, so no Phase-4 style fade is needed.
  New `CAL_BRIDGE_SLOPE_CAP` (2.0) bounds the sonic drag-rise slope; **measured**
  over its declared range [1.5, 3.0] the largest gate-row movement is 0.0093 CD
  (ARCAS-long M1.1) and **no gate flips**, so it is a weak knob and 2.0 is simply
  the middle. Measured nose CD on the ARCAS nose: 0.0180 (M1.0), 0.0570 (M1.2),
  0.0600 (M1.3), 0.0459 (M2), 0.0361 (M10).
- **FinSetCalc — `sweepWaveFactor`, LE-sonic fade of the cos²Γ sweep relief.**
  Phases 2/3 apply simple-sweep cos²Γ relief on fin thickness wave drag at every
  Mach. That is valid only while the LE is subsonic-normal (Mn = M·cosΓ < 1); once
  the LE goes sonic the independence principle fails and the section behaves 2D at
  the streamwise Mach (Puckett–Stewart; DATCOM 4.1.5.1 sweep charts). Measured on
  RM A53D02 (tanΓ_LE = 3 exactly ⇒ cos²Γ = 0.100): fin wave drag 0.00053 at M5
  where ≈0.005 is right. The factor now fades cos²Γ → 1 over Mn 0.90–1.05 and then
  follows the sheared-wing form `β·cosΓ/βn`, capped at 1 (sweep never *increases*
  thickness drag here). **Unswept fins return exactly 1 at every Mach**, so Basic
  Finner is bit-identical — verified, all 69 of its gate rows byte-equal.
  Applied at the flag-on AIRFOIL path and, **wrapped in `supersonicAero`**, at the
  feature-#4 `sectionPressureCD` path. That second gate is deliberate and is the
  one place this patch departs from its spec: feature #4 is input-gated rather than
  flag-gated, so the un-gated version would have moved CLASSIC numbers for any
  design with a section AND swept fins. Classic is desktop parity and is not this
  session's to move. **Open for Eric** (docs handoff §6a step 2): if sections are
  ruled a flag-free physics extension, deleting the ternary is the whole change.
- **Goldens:** `ssphase5.boattail.*` (five samples across all four bands of the new
  boat-tail curve — the bisection's fidelity canary), `ssphase5.finsweep.*` and
  `ssphase5.finstraight.*` (a 60°-swept and an unswept hexagonal-blunt-base fin
  either side of the LE-sonic band). Differential 271 → **286 lines**, all 15 new
  lines bit-identical JVM↔TeaVM.
- **Engine vitest guards (2026-10-11):** `packages/engine/src/boattailWaveDrag.test.ts` (the flag-off
  estimate, run under Kbf, to M0.90, the smoothstep, the M1.05-1.20 plateau, exact Prandtl-Meyer above it against an independent
  Newton inverse, the 0.349 rad clamp; one maximum, on the plateau), `supersonicNose.test.ts` (Fleeman
  above M1.3; a cone-like secant ogive keeps the flag-off curve) and `finThicknessWave.test.ts`
  (sweepWaveFactor on a tan Gamma = 3 fin). Mutations (plateau dropped, linear blend, clamp lifted,
  Fleeman frozen at M1.3, cos^2 at every Mach): each fails.
- **Scored:** supersonic **52/164 → 69/164**; classic **10/164, every one of the
  164 rows byte-identical** (flag-off untouched, as required). Movement is confined
  to the two cells that carry the defects: rma53d02 `cd0-freeflight` **1/29 → 12/29**
  (M2–5, Eric's primary band, from −25…−33 % to −18.6…+1.1 % against the measured
  free-flight anchors; M10 from −62 % to −16 %), arcas-long `cd-transonic` **4/10 → 8/10**, arcas-long `cd-supersonic`
  **2/5 → 3/5**, arcas-short `cd-transonic` **4/10 → 5/10**. HB-2 (all three series)
  and Basic Finner (all three series) moved **zero rows, byte-identical** — the
  shape-selectivity claim is verified, not asserted.
- **Known-still-wrong, measured (do not oversell this):** (a) the ARCAS *total*
  curve now has a single transonic peak but it sits at **M1.200**, not M1.05–1.10 —
  the fin-wave bridge (linear M0.9→1.2) and the nose bridge (M1.0→1.3) still top
  out at their band ends, so M1.15/M1.2 overshoot the tunnel by +0.071/+0.120.
  That is the §6a **step 3** transonic-rise item, deliberately not attempted here.
  (b) ARCAS supersonic still reads high (+0.017…+0.033 at M1.8–2.95, +0.070 at
  M1.49); the Mach-flat ×1.8 fin-junction factor is worth **+0.0222 (M1.8),
  +0.0172 (M2.95), +0.0112 (M4.65)** and removing it alone would flip six of those
  gates — but it would push rma53d02 and Basic Finner further LOW, so it stays
  bundled and stays Eric's §6a step-2 decision. (c) rma53d02 subsonic still reads
  +26 %/+38 % HIGH at M0.60/M0.91; measured attribution in the scorecard (fully-
  turbulent friction and the `0.12+0.13M²` base law, both carved classic physics).

### RASAero feature #1 Phase 6 — fin thickness-wave transonic shape (same `supersonicAero` flag)

One change, finishing the transonic defect class Phase 5 opened. Full before/after
accounting, the printed curves, and the two measured-and-rejected variants:
`validation/scorecard-phase6-2026-08-25.md`.

- **FinSetCalc — `thicknessWave` / `betaEffThickness`.** Phases 2/3 blended the
  linearized thickness wave drag LINEARLY from zero at M0.9 up to the branch
  value at M1.2 and only then followed `factor·τ²/β`. That branch *decreases*
  with Mach (2.07× larger at M1.05 than at M1.20 for the ARCAS fin), so the
  ramp put the term's maximum at exactly **M1.200 — the top of its own bridge**
  — while the physics it bridged onto was already falling. Measured on the
  re-fixtured ARCAS Long (flag on, Re-matched, fin-only isolation): fin-set
  pressure CD climbed 0.0254 (M1.05) → 0.0673 (M1.20) where the tunnel total
  FALLS 0.085 across the same interval, and the total-CD curve peaked at
  M1.200 instead of the physical M1.05–1.10.
  Phase 6 gives it the Phase-5 boat tail's construction:
  `M ≤ 0.90` zero → smoothstep to M1.05 → `factor·τ²/β_eff` above, with
  `β_eff = max(√(M²−1), √K·[(γ+1)M²τ]^(1/3))`, K = 1.
  The band edges are **RASAero's own regime boundaries** (RASAero II Users
  Manual p.90: Subsonic M0.01–0.90, Transonic M0.91–1.04, Supersonic-Hypersonic
  M1.05–25) — the same pair Phase 5 chose for the boat tail. The peak HEIGHT is
  set by the **transonic-similarity floor**, not by the band edge:
  K = (M²−1)/[(γ+1)M²τ]^(2/3) is the similarity parameter and linearized
  (Ackeret) thin-section theory is valid for K ≳ 1 (Liepmann & Roshko,
  *Elements of Gasdynamics* ch. 12; Ashley & Landahl, *Aerodynamics of Wings
  and Bodies* ch. 12). Freezing β at the K = 1 crossover freezes the branch at
  its last trustworthy value instead of chasing the 1/β singularity to M1; the
  frozen value is `factor·τ²/[(γ+1)τ]^(1/3) ∝ τ^(5/3)`, so the classic
  transonic-similarity scaling of peak section wave drag falls out of the floor
  rather than being asserted. **Measured result:** the fin term now peaks at
  M1.05 and decays; every value at and above M1.20 is bit-identical to Phase 5
  (the floor stops binding at M ≈ 1.13 for a 4.4 % section), so no supersonic
  gate moves. Applied at BOTH flag-on call sites — the `AIRFOIL` cross-section
  path and the feature-#4 `sectionPressureCD` path. The second is
  **flag-gated deliberately**, exactly like the Phase-5 sweep fade: feature #4
  is input-gated, so an ungated change would move CLASSIC numbers for any
  design naming an airfoil section, and classic is desktop parity. Same open
  Eric decision (docs handoff §6a step 2).
- **Deliberately NOT changed: the nose wave bridge.** The task for this pass
  called for the same treatment there. Measuring first killed the premise: put
  through the kernel's own fineness extrapolation at the ARCAS nose's fineness
  4.711, the kernel's own measured TR R-100 streamlined-nose tables ALSO rise
  through M1.05→1.20 (von Kármán +0.0146 CD; the Phase-5 bridge +0.0260 CD), so
  the nose is not a term whose maximum belongs at M1.05. The bridge's literal
  "maximum at the top of its ramp" is worth **0.0001 CD** (0.0601 at M1.275 vs
  0.0600 at M1.3). The literal fix was built and scored anyway — Fleeman
  trusted from M1.05 — and measured **70/164 → 64/164**, making the two rows the
  acceptance test wanted reduced *worse* (Fleeman over-predicts near M1: 0.155
  at M1.05 against the measured von Kármán f=3 table's 0.055). Not shipped;
  nose rows are byte-identical.
- **Also measured and rejected:** dropping the Phase-5 boat-tail plateau and
  trusting exact Prandtl–Meyer from M1.05 — **70/164 → 67/164**, exact PM over-
  predicts the boat tail by **+0.12 CD at M1.05**. The plateau is a working
  transonic limiter, not an artifact.
- **Goldens:** `ssphase6.finwave.*` and `ssphase6.airfoilwave.*` — five samples
  each at M0.85/0.95/1.05/1.10/1.30 (below onset, mid-smoothstep, the peak,
  inside the floored band, plain 1/β branch), unswept so `sweepWaveFactor ≡ 1`
  and the samples isolate the thickness term. They exist because the similarity
  floor introduces the kernel's only cube root and nothing else exercises it —
  every Phase-5 fin golden samples M ≥ 1.5, where the floor never binds.
  Differential 286 → **296 lines, all 10 new lines bit-identical JVM ↔ TeaVM**.
- **Engine vitest guard (2026-10-11):** `packages/engine/src/finThicknessWave.test.ts` - fin pressure CD
  = (16/3) tc^2 / beta_eff x sweepWaveFactor x N S / A_ref at every 0.05 Mach from 0.5 to 5 (1e-9
  rel), its maximum at M1.05, in Kbf, the supersonic flag alone and Supersonic; a named biconvex
  section under Supersonic equals it. Mutations (no similarity floor; peak back at M1.2): each fails.
- **Scored:** supersonic **66/164 → 70/164** (the 66 baseline is against the
  ARCAS fixtures as revised at 11:15 on 2026-08-25, after the Phase-5 scorecard
  was written against the earlier boat-tail rear diameter); classic **10/164,
  all 164 rows byte-identical**. Movement is confined to arcas-long
  `cd-transonic` 5/10 → **8/10** and arcas-short `cd-transonic` 5/10 → **6/10**;
  HB-2 moved zero rows, Basic Finner and rma53d02 moved four transonic rows
  between them and no gates, and every CP/CNα row and every gated row above
  M1.20 is byte-identical.
- **Known-still-wrong, measured (do not oversell this):** the acceptance test's
  other half is NOT met. M1.15 got **worse** (+0.0571 → +0.0780 Long,
  +0.0412 → +0.0621 Short) and M1.20 is byte-identical (+0.1055 / +0.0991).
  That is not a shape error and cannot be reached from these bridges: at M1.20
  all three wave terms already sit ON their monotone-decreasing supersonic
  branches. The measured M1.20 budget on ARCAS Long is friction 0.2766
  (including +0.0252 of Mach-flat ×1.8 fin junction) + boat tail 0.3396 + nose
  0.0570 + fin 0.0673 = 0.7405 against a tunnel 0.635 — i.e. the residual is a
  **level** error dominated by the exact-PM boat-tail term in the low supersonic
  band (~40 % over at M1.20, ~17 % at M1.49, right to a few percent at M1.8+).
  Fixing that means real afterbody physics (pressure recovery along the boat
  tail toward the base, Eggers-class second-order shock expansion), and it is
  the next item.

### The ×1.8 fin interference factor — measured, provenance corrected, NUMBER UNCHANGED

Handoff §6a **step 2**. The owner's instruction was "remove the ×1.8 junction factor and
see what happens". It was removed, built, and scored — **and the measurement says do not
remove it.** No physics changed in this pass; both scorecards are byte-identical to the
pass before it (all 328 rows across the two models). Full accounting:
`validation/scorecard-junction-2026-08-25.md`.

- **What actually changed in the tree:** the comment above the factor in
  `FinSetCalc.calculateFrictionCD` (its stated provenance was wrong and had been
  mis-read three times), this entry, and three new golden lines. Artifact md5
  `8456e660a9284f3fcfe2f93131f77188` → `bc0c742d0343d36a83e0a213f3159da7`; the md5
  moved because the harness grew, not because a number did.
- **Provenance, corrected.** The factor is a port of **RASAero II's own "Fin
  Interference" drag component**, not an ARCAS calibration. RASAero's Run Test output
  prints it at **0.84 × the fin friction term at both ends of its Mach range** — *RASAero
  II Users Manual* p.90 (M0.50: Fin Frict&Press 0.050, Fin Interference 0.042; the eight
  printed components sum to the printed CD 0.481 exactly) and p.92 (M2.00: Fin Frict
  0.037, Fin Wave 0.067, Fin Interference 0.031). Our 0.8 reproduces that to 5 %.
  The old comment's anchor — the ARCAS fins-on/fins-off increment — is **not** a valid
  calibration target: it also contains the tunnel model's fin-anchor brackets, which
  RASAero books in a **separate Protuberance column** (manual p.92 note; its ARCAS deck
  slide 2 says the anchors were entered as a rail guide), and fin LE bluntness this
  kernel charges only when `finLeRadius` is given. Read literally it asks for
  **2.08–2.28×**, not 1.8×.
- **It is not junction interference in the Hoerner sense.** A junction is a corner effect
  whose drag area scales with t²; this scales with fin wetted area × Cf. Implied
  per-junction coefficient across the three finned cells: **0.92** (ARCAS, t/c 0.044),
  **0.47** (Basic Finner, t/c 0.080), **0.52** (RM A53D02, t/c 0.039) — a factor of two
  apart and not tracking thickness. A correctly-scaled junction term would be ≈0 for the
  2–5 % sections rockets use, i.e. indistinguishable from deleting it.
- **Removal measured (flag-on, factor 1.0):** gate score 70/164 → **71/164**, but that
  +1 is tolerance-edge luck. Row-level, **65 of the 83 gated CD rows move AWAY** from the
  data and 18 move closer, and the scale-free aggregate (RMS of |delta|/tol over all 164
  gated rows) goes **2.455 → 2.595**. Both tester flights over-predict further:
  Buckeye's Mach 2 Buster 19,623 → 20,905 ft against 18,006 ft GPS, LEM-IV 12,155 →
  12,765 ft against a three-altimeter 11,755 ft.
- **Intermediates measured too:** 1.2 → 73/164 (RMS 2.548), 1.4 → **76/164** (RMS 2.509).
  1.4 wins the gate count and loses the accuracy aggregate and both flights; it has no
  source, and picking it would be fitting to the anchors. Shipped value stays 1.8.
- **The six ARCAS supersonic gates removal would flip cannot be attributed to this term**:
  TN D-4013's fins-off data stops at M1.2. The historical 25 August comparison found
  the fin increment **14–39 % short** and the *body* **+10…+19 % over**. The v0.180
  re-read (`validation/scorecard-finson-reread-2026-10-11.md`, §5, checked against
  `validation/anchors.json`) finds **14–62 % short for Short ARCAS** and
  **39–68 % short for Long ARCAS at the sampled M0.60–0.90 points**. These are the
  fins-on minus fins-off axial-drag increments, not isolated fin pressure drag.
  Those ranges must not be extended to every point below M1.2: the transonic
  deficits reach **75 % for Short at M0.95** and **79 % for Long at M1.0**.
  Long includes the faired-over fins-off anchors used by that scorecard. The term
  still under-charges fins at these measured points.
- **Measured for the owner, deliberately NOT enabled:** applying the term in BOTH models
  (§6a step 2's "baseline for everyone at all speeds"). Classic 10/164 → **12/164**, RMS
  5.279 → **4.970**, **80 of 83 gated CD rows closer** and 3 worse; LEM-IV +7.3 % →
  **+2.2 %**, Buckeye +19.4 % → **+11.9 %**. It is the option the data supports and it
  **breaks desktop-OpenRocket parity**, so it is the owner's call, not this pass's.
- **Goldens:** new `ssjunction.0.3 / 0.6 / 0.85` lines pin flag-off AND flag-on total CD
  and friction CD on the reference rocket at three subsonic Mach numbers — the regime the
  factor actually changes for most users and the one nothing pinned (every `ssaerocd`
  sample sits at M1.2 or above). Square-section fins, so the Phase-2 AIRFOIL pressure
  change cannot contaminate the off→on ratio. Differential **296 → 299 lines, all 3 new
  lines bit-identical JVM ↔ TeaVM**. They also print the user-visible size of the term:
  at M0.30 the reference rocket's CD goes 0.998023 → 1.077198 (**+7.9 %**) on the flag
  alone, friction 0.426869 → 0.507707 (+18.9 %).
- **Engine vitest guard (2026-10-11):** `packages/engine/src/finInterferenceFriction.test.ts` - the fin
  set's friction (finned minus bare) is exactly 1.8x Classic's in Kbf, Supersonic, the supersonic flag
  alone and Hybrid; square, rounded and airfoil; M0.3-2.5; body friction model-independent. Mutations
  (factor 1.0; Kbf-only gate; ungated into Classic): each fails.

#### Follow-on the same day: Mach-dependence tested and REFUTED; still ×1.8, still flat

The recommended follow-on to the entry above was to make the factor Mach-dependent —
full strength subsonically, fading to ~1.0 by M1.5–2
(`docs/research/trf-aero-research-2026-08-25.md` §1.3). **It was tested against the only
Mach-resolved data that exists for the quantity and it does not survive.** No kernel
change; the comment in `FinSetCalc.calculateFrictionCD` is the only edit, and the
artifact rebuilt **byte-identical** (`bc0c742d0343d36a83e0a213f3159da7`, confirmed
through a forced full TeaVM regeneration). Full accounting:
`validation/scorecard-finsoff-2026-08-25.md`.

- **The data says flat, to 0.26 %.** RASAero's printed Fin Interference component is
  **0.042 / 0.050 = 0.840** at M0.50 (Users Manual p.90) and **0.031 / 0.037 = 0.838** at
  M2.00 (p.92). Both rows were re-extracted from the PDF and their columns verified by
  sum against the printed CD (0.481 exactly; 0.630 vs 0.631). From 3-decimal rounding
  alone the ratios span [0.822, 0.859] and [0.813, 0.863] — **overlapping over 100 % of
  the subsonic band**, so a constant ratio fits both rows. A fade to ×1.0 needs Fin
  Interference ≈ 0 at M2.00; the manual prints 0.031 there, **4.9 % of that run's total
  CD**. There is no third point: the transonic regime prints no component breakdown at
  all, in either manual.
- **The physical premise was already void.** The fade's argument is that junction /
  horseshoe-vortex interference is a subsonic boundary-layer effect — but the entry above
  established this is **not** a junction term. The reasoning does not attach to it.
- **The supersonic "we run long" half is now attributed to the BODY.** New fins-off gates
  (below) measure our body at **+8.3 % / +17.9 %** at M0.60; carried forward at that rate
  it accounts for **53–139 %** of the ARCAS-Short supersonic overshoot and **194 %+** of
  ARCAS-Long's — all of it, before the fins are touched. Fading the factor would take
  drag off a fin set that is already **10–38 % short** where it can be measured, to pay
  for a body error. That is a compensating-error trade, not a fix.
- **New gates that make this checkable instead of arguable** (`validation/`, not a kernel
  change): `arcas-short-finsoff` / `arcas-long-finsoff` gate TN D-4013's fins-off (body
  only) CD at M0.60, 164 → **166 gates**. Both **FAIL HIGH in both models**; classic
  10/164 → 10/166, supersonic 70/164 → 70/166, with every pre-existing row byte-identical.
  The pair also measures, for the first time, that our skin friction on 12.55 in of added
  body length is **2.05× the tunnel's** and 100 % friction — a direct reading on the
  fully-turbulent-only defect, and the reason the body error grows with length.

### Boundary-layer transition exposed, and the PARITY BOUNDARY enforced (2026-08-25)

Three edits, one ruling. Eric's standing ruling of 2026-08-25 (`docs/working-notes.md`)
says only **"OpenRocket — Extended Barrowman"** is a parity commitment; Rogers Kbf and
Supersonic are decided on accuracy alone, and *"anything that currently moves CLASSIC
numbers away from desktop must move OUT of classic"*. Full measurement:
`validation/scorecard-transition-2026-08-25.md`.

- **aerodynamics/BarrowmanCalculator.java — `partialLaminar()` (NEW).** OpenRocket carries
  a partial-laminar friction branch gated on `Rocket.isPerfectFinish()`: fully laminar
  (Blasius) below Re 5.39e5, turbulent minus a `1700/Re` laminar-run credit above, a
  weaker compressibility correction, and roughness limiting only above Re 1e6. **In
  OpenRocket 24.12 it is dead code** — `perfectFinish` defaults false (Rocket.java:83),
  the .ork format does not store it, no UI writes it, and the only call anywhere in the
  release passes `false` (TestRockets.java:768, :962). So the long-standing claim that
  "desktop users can set it and ours cannot" was wrong: *nobody* could set it. It is now
  reachable (`OrkEngine.setPerfectFinish`) and gated to the non-parity models, so no
  bridge call can move a classic number. **Default OFF in every model, including Kbf** —
  the evidence for that is in the scorecard, and it is the honest answer, not a
  cautious one:
  - The one cell that could arbitrate it, ARCAS fins-off, was **boundary-layer tripped**
    (TN D-4013 p.4). Fully turbulent is the correct model there.
  - The `1700/Re` credit is analytically independent of body length
    (`ΔCD = 1700·ν·π·d /(V·S_ref)` for a cylinder) and measures as such: it moves the
    Short→Long friction increment by 2.1e-4 and the over-scaling ratio from **1.85× to
    1.84×**. It cannot be the cause of the friction-vs-length defect it was suspected of.
  - Above M1.1 the branch ADDS friction (+19 % at M2, +43 % at M3, +67…+73 % at M4) —
    a laminar compressibility law (1+0.045M²)^-0.25 in place of the turbulent
    (1+0.15M²)^-0.58, at Re 1e7 where the layer is turbulent (Van Driest II wants ≈0.46
    at M4, this gives 0.87). Forcing it on wins Kbf **+10 gates** — and every one of them
    comes from that error, while the fins-off cell it was meant to fix goes **1/11 → 0/11**
    and the ARCAS transonic cells lose two. It also bypasses the Phase-4 VD-II fit.
- **barrowman/FinSetCalc.java — the sharp-AIRFOIL pressure model now runs in Kbf**
  (`(supersonicAero || rogersKbf) && crossSection == AIRFOIL`), 2026-08-27, v0.075.
  The owner's ruling, after the "subsonic only" middle path was measured and rejected:
  the classic transonic branch starts at `cd = 1.0` and is only meaningful as the
  continuation of the subsonic `(1−M²)^−0.417` rise it follows, so gating this branch at
  M0.90 leaves the top floating and puts a **step of +1.21 in fin pressure CD between
  M0.90 and M0.91** — a discontinuity in CD at the transonic onset, worse for an adaptive
  RK4 than the error it removes. All-Mach is the coherent form.
  **CONTAINMENT, measured artifact-vs-artifact over M0.1–3.0 on four cross-sections ×
  three models:** the ONLY case that moved is Kbf + AIRFOIL + no named `airfoilSection`.
  Classic (parity) bit-identical, Supersonic bit-identical, SQUARE (the FinSet default)
  and ROUNDED bit-identical in all three models, and a fin naming an `airfoilSection`
  bit-identical (it short-circuits above). Differential **309 lines** clean.
  **THE HARNESS CANNOT SEE THIS CHANGE** — all four finned validation fixtures name an
  `airfoilSection`, so they short-circuit before the branch; classic 10/175, Kbf 17/175,
  supersonic 71/175 are unchanged. That is a fact to record, not a pass to claim.
  **Magnitude on real files** (total CD, Kbf): `Mach2.trf.ork` −0.4 % at M0.3 → −8.2 % at
  M0.9 → −12.0 % at M2; `LEM-IV.ork` −0.6 / −11.5 / −15.7 %; `CT-Concep98` −0.3 / −6.2 /
  −9.1 %; `LEM-M2B.ork` unchanged (no airfoil fins). At flight level, a Mach 1.9 airfoil
  probe went **apogee 2226.6 → 2701.5 m (+21.3 %)**, maxV +13.4 %, maxMach +13.5 %; the
  same probe with SQUARE fins is bit-identical. **The DEFAULT model's numbers moved, a
  lot** — say so in the changelog.
  **UNRESOLVED, and worth keeping in view:** this moves Kbf AWAY from Buckeye's measured
  apogee (already +11.9 % over GPS; less drag makes that worse) and TOWARD the same
  flight's GPS-derived Cd trace (which said Kbf reads Cd high, +22/+28/+42 % supersonic).
  The two anchors have pointed opposite ways since Phase 2 and still do.
- **barrowman/FinSetCalc.java — the ×1.8 fin interference factor now runs in Kbf**
  (`rogersKbf || supersonicAero`). `scorecard-junction-2026-08-25.md` had measured this
  as "the option the data supports … not a change to make without Eric"; Eric ruled.
  Re-measured on the 175-gate anchors: Kbf **15 → 17 gates**, aggregate RMS |Δ|/tol
  **4.928 → 4.617**, **80 of 102 gated CD rows closer / 3 worse / 19 unchanged**, and on
  the tester flights LEM-IV **+7.3 % → +2.2 %** and Buckeye **+19.4 % → +11.9 %**.
  Classic and Supersonic byte-identical. **The DEFAULT model's numbers moved** — say so
  in the changelog.
- **barrowman/FinSetCalc.java — `airfoilSection` is no longer honoured in classic**
  (feature #4 was input-gated, so naming a section replaced desktop's pressure-drag model
  in the parity model too; desktop's FinSet knows only the three-valued CrossSection).
  Proven: with the gate in place, the classic sweep for all four finned fixtures is
  **bit-identical (worst |Δ| = 0 over 199/419 Machs, every drag component and CP)** to the
  same fixture with the section inputs deleted. Cost, stated plainly: classic
  **11 → 10 gates**, RMS **5.634 → 6.075**, 122 classic rows moved — because classic now
  charges the carved rounded-LE plateau on `crossSection: airfoil` fins, which is
  desktop's own known weakness and the reason feature #1 Phase 2 exists. Kbf and
  Supersonic byte-identical.
- **aerodynamics/BarrowmanCalculator.java — nozzle-exit power-on base drag (feature #2)
  gated the same way.** Same species, found while doing the above: the identifier
  `NozzleExitDiameter` appears in exactly two files in the 24.12 release, both under
  `file/rasaero`, and nothing in `core/aerodynamics` reads it — so our power-on base
  recovery was ours alone and was applying in the parity model. No validation row moves
  (all 175 gates are power-off, no fixture sets a nozzle); the engine test
  `flies a minimum-diameter rocket` moves 333.4645 → **329.6097 m** and the golden
  `flight.mindia` with it, which is the fix doing exactly what it says.
- **Goldens:** `transition.paint.*` / `transition.polished.*` (4 Mach × 2 surfaces × 3
  models × 2 settings — they RECORD the gate as an equality, the laminar-run credit,
  and the supersonic compressibility swap; the *paint* rows also record that the setting
  is a **no-op subsonically for a normally-finished rocket**, because the roughness limit
  binds in both branches, which is why the LEM-IV flight moves by 0.002 m),
  `parity.airfoilsection` and `parity.nozzlebase` (both sides of both boundaries).
  Differential **299 → 309 lines**, all 10 new lines JVM↔TeaVM clean.
  Corrected 2026-08-25b: "record", not "pin". difftest compares a JVM run to a
  TeaVM run with **no stored baseline**, so a golden line cannot catch a change
  that moves both runtimes together — it catches a MISCOMPILE. The behavioural
  guards for these three gates are in `packages/engine/src/orkEngine.test.ts`
  ("fin airfoil sections", "nozzle-exit power-on base drag is gated to the
  non-parity models", "perfectFinish … inert in the parity model"), which run
  under `npm test`. `parity.airfoilsection` / `parity.nozzlebase` also gained a
  supersonicAero-only column that same day, because both gates are
  `(rogersKbf || supersonicAero)` and only the first disjunct was exercised.

### RASAero feature #5 — pressure thrust (thrust varies with ambient pressure), 2026-09-08

A published thrust curve is a **sea-level test-stand measurement**. As the rocket climbs
the atmosphere presses less on the nozzle's exit plane, so the motor gains exactly the
exit area times the pressure lost. RASAero has always modelled this; we did not, and the
register carried it as "motor thrust still does not vary with ambient pressure" (§3 item 1,
C1). Chuck Rogers's own formulation, from his MESOS comparison deck, slides 10-12
(Dropbox `/online_open_rocket_reference/RASAero II Comparison with MESOS 293K Flight Data -
Rev B.pdf`):

**F(h) = F_curve(t) + A_exit × (101,325 Pa − P(h))**

The slope is exact physics (Sutton, the rocket thrust equation); the **sea-level reference
is a convention**, and it is the only one the data supports — a RASP `.eng` file carries no
test-site field, so nothing else could be filled in. A curve really shot at altitude is
overstated by a CONSTANT offset which the app already carries today; this term neither adds
to that bias nor removes it, it supplies only the exact slope above the pad. Assessment and
the four readers' evidence: `docs/research/thrust-with-altitude-2026-09-08.md` (+ `-readers`).
Eric's ruling, chat 2026-09-08: *"build it as per your recommendation"* — option C.

**One file.** `simulation/RK4SimulationStepper.java` (NEW patch, +139 lines against upstream
and **zero deletions**): `calculateThrust` gains a four-line guarded add after the existing
curve loop (plus its comment), a private helper `calculatePressureThrust`
and a `PRESSURE_THRUST_REFERENCE_PRESSURE = 101325.0` constant. Four imports
(`AerodynamicCalculator`, `BarrowmanCalculator`, `AxialStage`, `RocketComponent`). Nothing
else changed: no new field, no `AxialStage`/`FlightConditions`/`SimulationConditions` edit,
no bridge export, no TypeScript method. The nozzle already reaches the stage
(`OrkEngine.applySeparationConfig`) and the model flags already sit on the calculator that
`simulateJson` hands the stepper, so the helper reads both off objects it is already given.

- **Gate — the same one as the drag half, deliberately.** `(rogersKbf || supersonicAero)`,
  read as `status.getSimulationConditions().getAerodynamicCalculator() instanceof
  BarrowmanCalculator` then `isRogersKbf() || isSupersonicAero()` — the exact disjunction at
  `BarrowmanCalculator.java:1113`. Desktop OpenRocket 24.12 has no nozzle-exit model of any
  kind (`NozzleExitDiameter` appears in exactly two files in the release, both under
  `file/rasaero`, and nothing in `core/aerodynamics` reads it), so an ungated term would
  break the v0.069 parity proof that "OpenRocket — Extended Barrowman" computes what it
  computes with the nozzle deleted. Eric's standing ruling, 2026-08-25. Ways back for a
  user: pick Classic EB, or clear the stage's nozzle (which drops the drag half too).
- **Once per THRUSTING STAGE (per stage INSTANCE since 2026-09-22 — see the next bullet),
  not once per motor.** `AxialStage.nozzleExitDiameter` is
  defined app-side as the cluster's single equivalent nozzle with the exit AREAS summed
  (the `FIELDS.stage` entry in `packages/app/src/tree/schema.ts` — NOT `model/schema.ts`,
  which has never existed; corrected 2026-09-08 in the patch javadoc, this bullet and
  `pressureThrust.test.ts` together), RASAero Manual p.50, so multiplying by
  `MotorClusterState.motorCount` would count a cluster twice against a field that already
  holds the sum. It also keeps the two halves consistent — the drag half subtracts one
  nozzle area per stage INSTANCE (true of a stage with pods or a step-down only since
  2026-09-22, when the drag half stopped crediting every base in the stage — see "Correctness
  fixes"). Two mounts on one stage are de-duplicated by stage number,
  the way `applyThrustState` builds its thrusting-stage set. (This overrules the kernel
  reader's per-motor recommendation; the physics and inputs readers were right.)
- **RESOLVED 2026-09-22 (code review E2) — the halves now agree per stage INSTANCE.** This
  half multiplies each credited stage's term by `stage.getComponentLocations().length`, so
  an N-instance `ParallelStage` gets N areas, as the drag half always charged it; on a
  parallel stage the field therefore means ONE strap-on's equivalent exit. The throw below
  is gone for a `parallelstage` and kept for a `podset` (which is not a stage and never
  receives the field). Entry, goldens and measurements: "Correctness fixes" at the end of
  this ledger. The history this bullet recorded until then, kept because it is why the
  throw existed: **⚠ THE TWO HALVES WILL DISAGREE BY THE INSTANCE COUNT ONCE PARALLEL STAGES
  REACH THE BRIDGE.** The drag half applies the subtraction inside its per-component loop and then
  scales: `total += instanceCount * cd` (`BarrowmanCalculator.java` patch :1121), so an
  N-instance `ParallelStage` removes N nozzle areas of base drag. This half de-duplicates by
  `stage.getStageNumber()`, which is ONE number for the whole `ParallelStage`, so it adds
  exactly one area however many instances burn — while `MotorClusterState.getThrust` already
  returned N × the curve. **CORRECTED 2026-09-21: "not reachable because the bridge cannot
  build one" was FALSE, and had been since v0.021 (`727e6e0`).** The bridge builds both
  assemblies (`ComponentFactory.buildAssembly`) and applies `nozzleExitDiameter` to them
  (`ComponentFactory.java:962` → `OrkEngine.java:221`); measured through the raw API at
  ~86 kPa, two instances of a 32 N motor with a 10 mm nozzle produce **65.203822 N** where
  per-instance accounting gives **66.407645 N**, exactly one nozzle term short. What makes it
  unreachable is the APP — no `FIELDS.parallelstage` nozzle entry, and `applyStageNozzles`
  writes top-level stages only — and that is now ENFORCED instead of assumed:
  `OrkRocket.buildTree` throws on an exit diameter set on a `podset`/`parallelstage`
  (`orkEngine.ts` `assertNoAssemblyNozzle`, covered in `pressureThrust.test.ts`). **Resolving
  it means ruling the DEFINITION first** — is the field the per-instance exit or the
  assembly's total? — then either multiplying by the instance count here or changing the drag
  half. Recorded 2026-09-08 (review), because the old wording of the bullet above ("exactly
  one nozzle area per stage") was what hid it; corrected 2026-09-21 after the 19 September
  review measured it.

  *(The Java comment this mirrors was corrected in the same sitting. Both are COMMENT-ONLY
  edits: `orkengine.mjs` is unchanged and stays byte-identical to its v0.119 build, because
  comments do not survive compilation — so no `engine:js`, no difftest, and the artifact is
  not stale against its source in any way that can affect behaviour.)*
- **Staggered ignition over-credits a cluster, and the drag half does too.** The whole summed
  equivalent area is charged from the moment the stage's FIRST motor lights: a central motor
  at launch with three outboards airstarted at burnout + 1 (expressible today, per mount, via
  `setMotorIgnitionById`) is credited the four-motor area for the whole of the central
  motor's burn. The drag half is gated on the same stage-thrusting flag and behaves
  identically, so the two stay consistent; correcting it means scaling by the burning
  fraction in BOTH halves at once, which is a bigger change than this release. Recorded
  2026-09-08 (review); the guide's "Once per stage" bullet says it in words.
- **The stage is the burning motor MOUNT's own stage** (`((RocketComponent)
  m.getMount()).getStage()`), so a booster's nozzle can never be credited to the sustainer,
  overlapping burn or not.
- **Only while the motor's CURVE thrust is above zero** — `m.getThrust(t) > 0.0`, the same
  predicate the drag half switches on, so both halves turn on and off at the same sub-step.

  **CORRECTED 2026-09-08 (evening), by measurement.** This bullet said RASAero adds its term
  before ignition and after burnout as well (citing Chuck confirming the artefact, TRF 194463
  #17/#19) and called our behaviour *"a deliberate, stated deviation"*. **It is not a
  deviation — we match RASAero.** Eric exported paired RASAero runs (same design, nozzle on
  and nozzle off, so the thrust curve cancels exactly): across **8,515 rows outside the burn**
  on two designs, the difference between the two runs is **0.00000000 N**.

  | design | pre-ignition | post-burnout |
  |---|---|---|
  | G record 2023, F10, 0.45 in | 1 row, 0.00000000 N | 4,424 rows, 0.00000000 N |
  | Wildman2Stage, both 0.688 in | 1 row, 0.00000000 N | 4,091 rows, 0.00000000 N |

  The exported `Thrust (lb)` column demonstrably CARRIES the term during the burn (that is how
  the term was measured at all), so it would show one outside the burn if RASAero applied one.
  No code change: our gate was already right. What was wrong was the record — this claim was
  written as established fact about RASAero's simulation and never checked. It may still be
  true of a different RASAero version, or Chuck may have been describing the plot rather than
  the integrator; neither is established here, and the citation is kept so the next reader can
  go and look. Measurement written up in
  `docs/research/rasaero-pressure-thrust-measured-2026-09-08.md`.

  The same paired runs confirmed the three properties this bullet and its neighbours assert:
  the term is `A_exit x (101325 - P(h))` to within **0.0035 N** over 704 in-burn rows, it is
  added **once per thrusting stage** (a booster burn on a two-stage design with both nozzles
  set gives ONE nozzle's worth, not two), and it uses **the burning stage's own nozzle** —
  booster 0.688/sustainer 0 gives exactly 0.0000 N through the sustainer burn, and the mirror
  gives exactly 0.0000 N through the booster burn.
- **P(h) is `store.flightConditions.getAtmosphericConditions().getPressure()`** — the very
  same `AtmosphericConditions` object the drag term reads at this RK4 sub-step. Zero extra
  atmosphere-model calls, no second firing of the pre/post atmospheric listeners, and thrust
  and drag can never disagree about the altitude. The pad's typed temperature and pressure
  flow through unchanged (`ExtendedISAModel(alt, T, P)`), which is what makes a pad term at a
  high site possible at all. The golden `flight.pthrust.kbf.pad.sample.*` is the example the
  kernel actually produces: a 1,400 m / 86,000 Pa pad, a bit-exact 0 at t = 0 (the curve has
  not lit) and ≈ 2.36 N once it has. On real files, SS_Wild_Bash +10.655 N and StratoSpear
  +7.478 N at t = 0 — both from `.CDX1` files whose author typed a real station pressure.
  ⚠ **CORRECTED 2026-09-08 (review): this bullet used to cite "MESOS's 3,910 ft pad gives its
  M787 sustainer +31.7 N at t = 0", which the kernel cannot produce.** The M787 is the
  SUSTAINER, lit at ~37,861 ft, so the curve-thrust gate returns exactly 0 for it at t = 0;
  and `MESOS_Last_Preflight_File` states no pressure, so `OrkEngine`'s
  `ExtendedISAModel(alt, T, STANDARD_PRESSURE)` branch puts 101,325 Pa at its pad and the term
  would be ≈ 0 there even for a stage that WAS burning. The assessment's +31.7 N was a
  magnitude illustration, not a t = 0 claim.
  `deficit` may be NEGATIVE (a pad above 101,325 Pa, or a below-sea-level site), which is
  physically right — hence the test is `!= 0.0`, not `> 0.0`.
- **⚠ A FILE THAT STATES NO PRESSURE IS FLOWN AT 101,325 Pa AT ITS OWN SITE**, so its pad term
  is ~0 however high the site. `OrkEngine.simulateJson` takes the
  `ExtendedISAModel(launchAltitude, T, P)` branch when EITHER field is typed and defaults the
  missing one, and a `.CDX1` always carries a `<Temperature>` while `rasaeroFile.ts` leaves
  `pressureHPa` null unless `<Pressure>` is above 0. Measured: 21 of the 23 flown corpus
  designs have a pad term at or below zero; G record 2023 gains −0.003 N on its 8,800 ft pad
  as imported, and +2.906 N once the station pressure is typed. Nothing here is wrong — the
  kernel does what it was asked — but the guide and the changelog must say it, and the
  pressure-field relabel is now the largest input-quality lever open on Eric.
- **The corrected TOTAL is floored at zero (2026-09-08, review), a third stated deviation.**
  The term is signed, and a large exit typed against an above-standard pad drove a burning
  32 N motor to −9.6 N and a 0.000 m apogee with no reason attached. `MathUtil` is not used:
  the clamp is an `if (thrust < 0.0) thrust = 0.0;` INSIDE the `pressureThrust != 0.0` guard,
  so the flags-off path still executes no arithmetic on `thrust`. RASAero does not clamp; a
  real over-expanded nozzle separates and thrust floors near zero, so the clamp is the
  physical answer as well as the safe one, and it can only bite where the total was already
  negative.
- **Tail-off:** the full geometric exit area assumes a full-flowing nozzle. As the flow separates,
  `A_e·ΔP` overstates the term. The C25 switch
  defaults to `sep-linear` since v0.265 (Tier 0 row 203), fading pressure thrust and base relief
  near burnout where the exit is wider than a published throat. The `off` research setting
  keeps the old step at ignition and burnout, as in RASAero.
- **Consequence for the UI, which the changelog must carry:** the stored `thrust` series
  (`TYPE_THRUST_FORCE`, and `TYPE_THRUST_WEIGHT_RATIO` with it, hence thrust:weight at rod
  departure) now sits ABOVE the catalogue curve by `A_e·ΔP` in every plot.
- **Guard — structural, not arithmetic.** With the flags off, or every stage's nozzle at 0,
  the helper returns `0.0` before any per-motor work and the caller's `if (pressureThrust !=
  0.0)` means **no floating-point operation touches `thrust` at all**; the existing loop's
  summation order is untouched. Proven, not asserted: `gradlew goldenJvm` before and after
  the patch, **all 324 pre-existing lines byte-identical**, only appended ones added, and
  `flight.pthrust.classic` (the mindia design, flags off, 14 mm nozzle) comes back
  `329.60970452899176|109.38572576554664|7.149247412564792` — the same three doubles as
  `flight.mindia`, digit for digit.
- **Goldens:** `pressureThrustScenarios()`, appended at the END of the roster (difftest
  compares BY LINE INDEX). 31 new lines: `flight.pthrust.{classic,kbf,ss,nonozzle,kbf.pad}`
  with five `…sample.<i>` rows each carrying (altitude, thrust) through the burn, plus
  `pthrust.term`, the formula worked by hand — `P(300 m) = 97806.50274834312`, deficit
  `3518.4972516568814`, `A_e = 1.539380400258999e-4`, term `0.5416305707565757` N (the area written with the KERNEL's own association, `PI * pow2(d/2)`; the row first shipped with `PI * d/2 * d/2`, one ulp away, so the documentation row and the code disagreed in their last digit — corrected 2026-09-08, review). `kbf`
  and `ss` are separate because the gate is a disjunction. Differential **324 → 355 lines**,
  JVM↔TeaVM clean (229 bit-identical, 126 within the existing tolerances).
- **Behavioural guards** (goldens cannot do this — difftest has no stored baseline, so a
  change that moves both runtimes together passes it; LEDGER 2026-08-25b):
  `packages/engine/src/pressureThrust.test.ts`, 8 tests — the formula asserted BIT-EXACTLY at
  every row of a burn (a 32 N dyadic plateau makes the curve reconstruction exact, so the
  stored total must equal `curve + A_e·(101325 − P)` under `toBe`), the vacuum limit at an
  80 km pad, exact zeros before ignition and through the coast on a 2,000 m pad where an
  ungated term would be 6.9 N, both gates (parity model, and nozzle 0 under each flag
  separately), a 3-ring cluster gaining ONE equivalent area and provably not three, a
  booster's 30 mm nozzle never reaching the sustainer's burn, and the mindia parity flight
  still at 329.6097045289919 m.
- **Artifact:** `packages/engine/vendor/orkengine.mjs` 2,736,841 → 2,743,381 bytes, md5
  `fdb06f286dcbab063983a3a77cf9098e` → `bef15ae395e45b0d271946d3234082fa` (the +57 bytes over the
  first build of this patch are the zero-floor clamp; `iocs_RK4SimulationStepper_calculateThrust`
  in the artifact reads `if (var$4 < 0.0) var$4 = 0.0;` inside the `$pressureThrust !== 0.0`
  guard). Post-build greps
  (TeaVM names a private method `<Class>_<method>`, not `$<method>`):
  `RK4SimulationStepper_calculatePressureThrust` **0 → 2**, `$isRogersKbf` **0 → 2**,
  `$isSupersonicAero` **0 → 2**, `$getNozzleExitDiameter` 3 → 4, `101325` 4 → 6. The two
  getters were dead-code-eliminated before this patch because nothing referenced them —
  that they are now linked is the proof the new code is really in the artifact.
- **Corpus A/B, measured 2026-09-08 (review) through the two artifacts.** Every RASAero corpus
  design that carries a nozzle, imported by the app's own `importCdx1`, motors resolved by
  `matchImportedMotor`, flown under Rogers Kbf at the file's own launch conditions, once against
  the committed v0.118 artifact and once against this one. 20 designs resolved (the rest are
  motor-database gaps). Apogee moves **+0.007 % to +29.655 %, median +0.274 %**; 12 under half a
  percent, 4 over five (G record 2023 +5.51, 38-54 2-stage +5.89, 2,4-D +9.59, OR vs RAS Test 1
  +29.65). **The no-op is proven, not asserted:** with the nozzle cleared, all 20 return the same
  apogee under BOTH artifacts to the last decimal printed — that is the "clear the nozzle" way
  back. The strip's own cost (nozzle on vs cleared, this kernel) is 0.084 % to 45.757 %, which is
  what the batch dialog's note and the guide now quote.
- **`validation/` cannot see this change at all:** `score.mjs` drives `getDragSweep`, which
  is static and never calls `calculateThrust`, and no fixture sets a nozzle. No tolerance
  question arises, and none may be invented — there is no published anchor for thrust versus
  altitude on disk.
- **Upstreamability: none, and that is intended.** Desktop OpenRocket has no nozzle exit
  diameter on a stage and no pressure term, so this is a MMRocket Sim extension living
  behind the same model gate as features #1-#4. On an upstream upgrade, re-diff
  `RK4SimulationStepper.java` against the new release and re-apply the helper plus the five
  lines in `calculateThrust`; the insertion touches nothing upstream is likely to move.

### models/wind/MultiLevelPinkNoiseWindModel.java — winds aloft through the engine API: a SEEDED `addWindLevel` (kernel pass 2, audit 2026-09-22)

Not a RASAero gap: this is desktop OpenRocket 24.12's OWN multi-level ("winds aloft") wind
model, made reachable. It sits here because it is default-off in the same sense as the
features above — absent its new input, every flight is bit-identical.

- **Why:** the class was carved with the rest of `models/wind` on day one, but nothing
  constructed it — `simulateJson` built the single-level `PinkNoiseWindModel` unconditionally —
  so TeaVM dead-code-eliminated it: **`MultiLevelPinkNoiseWindModel` 0 occurrences in the
  artifact at `3918947`**. Exposing it takes a bridge switch (below) and this patch, because
  upstream's `addWindLevel` builds each level's `PinkNoiseWindModel` with the no-arg
  constructor, which seeds from `new Random().nextInt()`: a different turbulence stream on
  every run, and a different one on the JVM and under TeaVM, so a multi-level flight with any
  standard deviation could be neither reproduced nor differentially tested. (Desktop does seed
  its single-level model from the simulation's `randomSeed` — `SimulationOptions` line 89 —
  and this bridge has done the same since Phase 0; only the multi-level levels are unseeded
  upstream.)
- **Change (appended below upstream's last method, so every upstream line keeps its
  number):** `addWindLevel(double altitude, double speed, double direction, double
  standardDeviation, int seed)` — upstream's four-argument body with `new
  PinkNoiseWindModel(seed)` for `new PinkNoiseWindModel()` and σ always applied. Same setter
  order — direction, average, THEN σ, which matters: `PinkNoiseWindModel.setAverage` rescales σ
  to hold the turbulence intensity, so σ must be set last to land as given — the same
  binary-search insertion, the same duplicate-altitude refusal.
- **Why a patch and not a shim:** the seed is a private final of `PinkNoiseWindModel`, set only
  by its constructor, and the level list is private to `MultiLevelPinkNoiseWindModel`. The only
  no-patch route is a same-package helper reaching into `LevelWindModel`'s protected `model`
  field to swap each level's model after upstream has built it — replacing upstream state behind
  its back. The appended overload is the smaller change, and the visible one.
- **The bridge half (not a patch — `api/OrkEngine.windModelFor`):** desktop's `WindModelType`
  switch, driven by the options JSON (the bridge builds `SimulationConditions` directly and never
  constructs a `SimulationOptions`). No `windLevels`, or an empty list → the single-level model,
  built by exactly the calls in exactly the order it always was. A non-empty `windLevels` →
  `MultiLevelPinkNoiseWindModel`: the constructor's default level (built from the preferences
  shim's unseeded average model) cleared; each level's altitude, speed and direction required
  finite (a NaN crosses JSON as null, so a missing number and a non-finite one both refuse,
  naming `windLevels[i]`, and neither can fly as a default); σ optional — ABSENT is a steady
  level, 0 — but a PRESENT σ must be a finite number too, so a null (a NaN or an Infinity on the
  wire) or a string refuses the same way. (As first committed σ was read with a fallback of 0,
  and `JsonLite.dbl` returns the fallback for anything not a number, so σ = null and σ = "0.6"
  both flew as a steady level with no error — 241.968 m on the C6 rocket, 3 s cut, seed 7 — while
  this entry said they refused. Found by the package's adversarial review; the σ read now takes
  a NaN fallback when the key is present.) A non-object entry refused; the levels sorted by
  altitude; level k seeded `randomSeed ^ (k * 0x9E3779B9)`; and
  `windAltitudeReference` `"MSL"` (the default, desktop's) or `"AGL"`, anything else refused.
  The lowest level takes `randomSeed` itself, so ONE level carrying the single-level speed, σ
  and direction π/2 IS the single-level flight, bit for bit; the golden-ratio multiplier keeps
  neighbouring levels off adjacent `java.util.Random` seeds, whose first draws are correlated.
  `windAverage` / `windStdDeviation` are ignored on that path, as desktop ignores its average
  model while the multi-level one is selected. TypeScript: `SimulationOptions.windLevels` /
  `windAltitudeReference` and the exported `WindLevel`; `assertWindLevels` refuses non-finite
  values, a negative speed or σ (the kernel would silently turn a negative speed into a wind
  from the opposite side), a repeated altitude and an unknown reference — naming the level —
  before anything crosses.
- **Direction convention, stated because it is easy to get backwards:** the direction the wind
  blows FROM, clockwise from north (desktop's table tooltip: 0 = from the north, 90° = from the
  east). `PinkNoiseWindModel`'s vector `speed × (sin d, cos d, 0)` points that way, and the
  stepper ADDS it to the rocket's velocity to get airspeed. The single-level model has only ever
  flown its default d = π/2.
- **Divergences from desktop:** (a) seeding — desktop's multi-level turbulence is random per
  run, ours is a function of `randomSeed`; (b) an EMPTY level list flies the single-level wind,
  where desktop's model with no levels would fly calm (`getWindVelocity` returns
  `Coordinate.ZERO`) — here absent and empty are the same request. Interpolation (the VECTOR,
  linear in altitude), holding the end levels' values outside the table, and the altitude
  reference are desktop's code, unchanged.
- **Scope: engine API only.** No app control sets `windLevels`, so every flight the app flies
  takes the unchanged single-level branch — **no user-visible number moves.** The `.ork` importer
  does not read desktop's multi-level wind block either; both are app work for whoever builds
  the UI.
- **Oracle:** the before/after `goldenJvm` diff, the before side rebuilt from `b4916b0`'s own
  source in a scratch export (and reproducing the recorded post-nozzle-fix baseline
  byte-for-byte). Goldens `windLevelScenarios()`, appended at the END (difftest compares by line
  index): the `conditionsScenarios` C6 rocket and 1,400 m / 303.15 K / 86 kPa pad, seed 7, cut
  at 8 s; columns maxAltitude, maxVelocity, timeToApogee and the horizontal drift at apogee.
  **All 395 pre-existing lines bit-identical; 395 → 400 lines, additions only.**
  `flight.conditions.windlevels.single` reprints the existing windy flight (365.4237143564062 m,
  as `flight.conditions.summary`), and `…one` — the same wind as one level at 0 m — equals it in
  EVERY column, drift 75.83418675209836 m included. `…shear` (three turbulent levels veering with
  height) 368.384 m, drift 55.620 m. `windlevels.steady.msl` / `.agl` — steady levels, calm at
  0 m and 4 m/s at 300 m: measured from sea level the whole flight sits above the top level in a
  steady 4 m/s (apogee 363.547 m, drift 77.763 m); measured from the pad it starts calm and builds
  (371.597 m, 43.661 m). Differential **395 → 400 lines**, JVM↔TeaVM clean (265 bit-identical,
  135 within tolerance — the five new lines all within it; `flight.conditions.*` take the
  turbulent tolerance, as the existing windy flight does, the steady pair the flight tolerance).
  Drift is taken AT APOGEE and as a distance on purpose: a scratch probe of the final per-axis
  position at the 8 s cut, after the chute-opening transient, FAILED the differential — `single`
  Px 74.00589 vs 74.00901 m, 4.2e-5 relative, over the 1e-5 turbulent budget, and Py 1.9e-4
  relative on a 0.018 m crosswind; the steady pair's Py 6.1e-9 (`msl`) and 1.3e-6 (`agl`)
  relative against the 1e-9 flight budget. (The probe's line names fell outside difftest's
  `flight.conditions` prefix, so its turbulent rows were re-judged against the 1e-5 budget by
  hand: `single` fails it, `shear` — 5e-7 and 7e-7 — would not.) The tolerances were not
  touched, and the probe was reverted before the artifact above was built.
- **Behavioural guards:** `packages/engine/src/windLevels.test.ts`, 7 tests — one level equal
  to the single-level flight bit for bit (at 0 m and at 5,000 m, with `windAverage` set to
  something else to prove it ignored) and an empty list equal to no list; the recorded `Vw`
  checked ROW BY ROW against the kernel's own vector interpolation over a whole sea-level flight
  whose wind swings from east to west between 100 and 250 m (and nearly vanishes at 175 m, where
  interpolating speed and direction separately would read 8 m/s), with `θw` held on each side;
  MSL by default, explicit `'MSL'` identical, AGL calm on the pad and building; seeds by altitude
  rank, so a reversed list is the same flight; each level its own stream (two identical levels
  bracketing the flight do NOT reproduce the single-level stream), reproducible per seed and
  moved by another; and the refusals, in the wrapper and in the raw kernel. Against the pre-change
  wrapper and artifact (`b4916b0`) **6 of the 7 fail**; the sort-order pin passes on both, by
  construction (the old kernel flew both lists calm). The raw-kernel refusal test carries
  σ = NaN (null on the wire) and σ = "0.6" since the review fix-up; against the first-committed
  artifact (`b60202a9…`) it fails — both flew — and it passes after.
- **Artifact:** `packages/engine/vendor/orkengine.mjs` 2,766,975 → 2,800,664 bytes, md5
  `e04d4a5aa19e3ee46bf4c8545cc4baae` → `b60202a9c44e4feeb8b2b0dc6f26d178`.
  `MultiLevelPinkNoiseWindModel` **0 → 139** occurrences, `LevelWindModel` 0 → 18,
  `OrkEngine_windModelFor` 0 → 2, both `addWindLevel` overloads linked
  (`…_addWindLevel` / `…_addWindLevel0`, 0 → 2 each) — the grep, not Gradle's `UP-TO-DATE`, is
  the evidence. Upstream's CSV import (`importLevelsFromCSV`, `FileReader`) stays unlinked: 0.
  **Review fix-up (the σ read):** → 2,800,745 bytes, md5 `11f2ebcdbfdffac4b0e58af928e43d4d`;
  the new `$row.$containsKey(…)` guard on σ is in `windModelFor`, 0 → 1 (a line diff of the two
  artifacts shows nothing else but the renumbered locals around it). `goldenJvm` 400 lines,
  byte-identical to the run before it — no golden sends a malformed σ — and the differential
  400 lines clean (265 bit-identical, 135 within tolerance).
- **Upstreamable:** arguably — desktop's multi-level runs are not reproducible run to run for
  exactly this reason, and passing the simulation's `randomSeed` through a seeded overload is
  the fix there too.

## Performance patches (behaviour-preserving — bit-identical goldens REQUIRED)

Added 2026-08-26 after a beta tester reported 40-second flights and repeated
"page not responding" dialogs (`docs/testing/issues-2026-08-26a.md`). None of
these changes physics: each was landed only after `gradlew goldenJvm` produced a
**zero-line diff against the pre-patch kernel across all 309 golden lines**, and
the JVM↔TeaVM differential stayed clean. That two-oracle rule is not optional
here — the differential alone CANNOT catch a change that moves both runtimes
together (see the harness note above), and every patch in this section is
exactly the kind of change that would move both.

**Why these are ours to make and not TeaVM's.** `fastGlobalAnalysis = true` in
`build.gradle` is required — dropping it still prunes reachable virtual methods
on TeaVM 0.15, verified 2026-08-26 (`$c.$getFinCount is not a function` at
AGGRESSIVE, `$component.$getRotationalUnitInertia is not a function` at NONE, so
it is the dependency ANALYZER, not the optimizer). And `TeaVMTool` forces
`optimizationLevel = SIMPLE` whenever fast analysis is on:

    vm.setOptimizationLevel((fastDependencyAnalysis || incremental)
        ? TeaVMOptimizationLevel.SIMPLE : optimizationLevel);

So the `optimization = NONE` line beside it has never had any effect — builds at
NONE, BALANCED and AGGRESSIVE are byte-identical, verified — and TeaVM performs
**no** inlining, scalar replacement or loop-invariant motion for us at all.
Measured JVM:TeaVM ratio on the same kernel and designs: **11–16×**. The
optimizations the compiler cannot do, we do by hand, in the places a CPU profile
points at.

### rocketcomponent/RocketComponent.java — memoize getComponentLocations()

- **Why:** the single hottest method in a flight (~45 % inclusive, recursion-safe
  measure, on a LEM-IV run of 2,336 RK4 steps / 634 stored samples; 2.38 M
  calls). It recurses to the rocket root allocating a
  `Coordinate[]` and a `Transformation` (`double[3][3]`) at every level, and
  recurses AGAIN into `getComponentAngles()`, so one call at depth d costs
  O(d²) allocations. The automatic ring-radius accessors reach it through
  `toRelative` twice per accessor, per ring, per RK4 sub-step, all flight — on
  geometry that cannot change while a simulation runs.
- **Change:** a `private Coordinate[] locationsCache` field, returned when set;
  cleared in `componentChanged(ComponentChangeEvent)` — the hook upstream's own
  javadoc nominates ("subclasses may override this method to e.g. invalidate
  cached data"), which every component receives on every event — and cleared in
  `clone()`, because `super.clone()` is a shallow field copy and
  `copyWithOriginalID` detaches the clone from the parent chain the memo was
  computed against.
- **Safety:** the array is never mutated by a caller (`toAbsolute`/`toRelative`
  both allocate their own results; `ParallelStage.getComponentBounds` only
  reads). No subclass overrides `getComponentLocations`. FIVE subclasses override
  `componentChanged` — FinSet, LaunchLug, RailButton, SymmetricComponent,
  Transition — and all five call `super` unconditionally (FinSet's call sits
  outside its `if`, so it fires for every event type). Nothing in `simulation/`
  fires a ComponentChangeEvent, so a flight never invalidates it and an editor
  edit always does.
- **Also:** `toRelative` had `this.getComponentLocations()[0].add(c)` INSIDE its
  loop though it is loop-invariant; hoisted. `destLocs.length` is 1 on every
  single-instance design, where the hoist saves nothing — but where `dest` is a
  clustered or multi-instance component it removes a full recursive walk per
  extra instance. Free, correct, and an upstreamable bug report.
- **Upstreamable:** yes, both halves.

**Hardening addendum (2026-08-26)** — invalidation-correctness only, for the memo
this repo added above; not an upstream behavior change.

- **Why:** the componentChanged() sweep was this memo's ONLY invalidation, and
  Rocket withholds that sweep in four windows: while frozen (freeze() queues
  events until thaw), while events are disabled (the .ork build window, healed
  only by enableEvents()'s single AEROMASS sweep — in pre-order by luck), for a
  subtree removeChild has detached (the fire goes to the remaining tree), and
  past a mid-sweep throw (later components never swept). Verified: no
  reachable-now caller reads a stale value through any of them — but the
  invariant held by accident, and the golden harness builds rockets the same way
  the app does, so it could not catch a regression here.
- **Change:** the memo is STAMPED with the root it was computed under plus that
  Rocket's modID, served only while both still match, and never populated under
  a non-Rocket root — a read under one instead CLEARS the stamp, so a detached
  subtree stops pinning the rocket it used to hang from; clone() resets the
  stamp with the memo. Rocket bumps modID
  BEFORE its freeze check, so a frozen-window mutation kills the stamp even
  though the sweep never ran (that bump is skipped only for undo/redo events,
  whose sole producer here is Rocket.loadFrom — which adopts the source modID
  and swaps in freshly-cloned, memo-empty components before firing); the same bump (made before the sweep starts)
  covers a mid-sweep throw, and enableEvents()'s AEROMASS bump kills every
  build-window memo whether or not its healing sweep completes or in what
  order. Serving policy only got STRICTER — a refused memo is recomputed from
  the live tree — so no currently-reachable value can change.
- **Note:** one residual, documented at the guard: mutate-then-read strictly
  inside the events-disabled build window moves no modID and stays invisible
  until enableEvents(). Closing it needs Rocket's private eventsEnabled/frozen
  state, and Rocket.java is carved, not patched; verified unreachable today
  (ComponentFactory's in-window 'absolute' reads do not interleave with
  geometry mutation on the same components). Cost on a memo hit is a
  parent-chain walk plus two reference compares — nothing in simulation/ fires
  events, so a flight still populates once and hits for the whole run.

### masscalc/MassCalculator.java + rocketcomponent/FlightConfiguration.java — memoize structure mass

- **Why:** `AbstractSimulationStepper.calculateStructureMass` runs four times per
  accepted RK4 step, and upstream recomputes the whole rocket's structure mass
  from scratch every time — `MassCalculator`'s own cache fields have been
  commented out since at least 24.12 and its `modID` is dead. Measured: 9,726
  full tree walks on a LEM-IV flight (2,336 RK4 steps x 4 derivative evaluations,
  plus the descent stepper's own calls), collapsing to 3 — one per distinct
  (configuration, mass-state) pair reached during the run.
  Structure mass excludes motors and propellant, so nothing about it can move
  during a flight.
- **Change:** `calculateStructure(config)` consults and populates a memo held on
  the FlightConfiguration, keyed on that configuration's modID AND the rocket's
  `massModID` — the same idiom upstream already uses for `cachedBounds`
  (`boundsModID`) and `cachedRefLength` (`refLengthModID`), invalidated in the
  same `fireChangeEvent()` and reset in the same `clone()`/`copy()`.
- **Why on FlightConfiguration and NOT on a component:** `clone()`/`copy()` there
  build a fresh object, so a stale memo cannot ride into a copy. A component-level
  radius memo was tried and measurably moved apogee, because `Object.clone()`
  (and TeaVM's `Platform.clone`) copy the field wholesale.
- **Deliberately BELOW the listener hooks:** `AbstractSimulationStepper` fires
  `firePreMassCalculation`/`firePostMassCalculation` around its call, so a
  simulation listener still sees every step.
- **`RigidBody` is immutable** (all fields final; `add`/`rebase` return new
  instances), so sharing the cached instance is safe.
- **NOT done, deliberately:** memoizing `CenteringRing.getInnerRadius` /
  `RadiusRingComponent.getOuterRadius`. Those accessors are ~100 % downstream of
  this cache — it removes essentially all of their calls — and a component-level
  memo there is the unsafe one described above. Do not re-file it.

**Hardening addendum (2026-08-26)** — invalidation-correctness only, for the memo
this repo added above; not an upstream behavior change.

- **Why:** the memo is invalidated only by fireChangeEvent(), but three
  stage-flag mutators bypass that by upstream design — `_setAllStages`,
  `copyStages` and `copyStageActiveness` flip stage-active flags (an input to
  structure mass, which sums active stages only) and run their own
  updateMotors/updateActiveInstances refresh without firing. Every reachable-now
  caller hands them a freshly-built, memo-empty configuration
  (BasicEventSimulationEngine:71, SimulationStatus:208, Rocket:497/552,
  FlightConfiguration.clone()/copy()), so there is no live bug — but any future
  stage-toggle API on the selected configuration, or ported upstream
  loader/swing code (which calls setAllStages() freely), would silently serve
  the previous stage set's structure mass to the RK4 stepper 4× per step.
- **Change:** the three mutators now clear the memo directly via a new
  `invalidateStructureMassMemo()` helper (fireChangeEvent() delegates to the
  same helper, so there is one definition of the clear). A direct clear and NOT
  fireChangeEvent(): that method has side effects beyond invalidation — it
  bumps the Monitorable modID and re-runs updateStages() — which the current
  callers do not expect from these mutators (clone()/copy() overwrite modID
  right after their copyStage* call). Clearing an already-empty memo is
  provably a no-op; firing an event is not.
- **Note:** no reachable behavior changes — every current caller operates on a
  memo-empty config, where the clear writes INVALID over INVALID and null over
  null. All 309 golden lines must stay bit-identical.
- **Engine vitest guard (2026-10-11):** `packages/engine/src/stagedStructureMass.test.ts` - after
  separation every recorded sustainer mass equals the sustainer stage built alone, and every booster
  mass its dry mass plus the spent motor (1e-12). Mutation: a memo held on the Rocket (shared by every
  configuration) fails it. Dropping the modID keys or never invalidating does NOT - every configuration
  that reaches the stepper is fresh, as the note above says - so those keys have no bridge-observable
  guard. Nor does removing the memo outright: a correct cache changes no number, so this test pins
  only that the memo is not shared across configurations.

### aerodynamics/BarrowmanCalculator.java — skip checkGeometry when its output is discarded

- **Why:** `calculateNonAxialForces` calls `checkGeometry` on every aerodynamic
  evaluation, i.e. four times per RK4 step. `checkGeometry` decides whether two
  radii are "discontinuous" by FORMATTING both as display strings and comparing
  the text — deliberate (that is the user-visible definition of a step in the
  airframe) but expensive: over a million number-to-string conversions per flight
  on one corpus file, producing five distinct answers, plus four `toAbsolute()`
  tree walks per symmetric pair.
- **Change:** one guard — `if (warnings != ignoreWarningSet) checkGeometry(...)`.
  `ignoreWarningSet` is the sentinel this method substitutes for a null
  WarningSet, and across the whole of OpenRocket 24.12 (core AND swing) that
  field is only ever assigned into a local and **never read back**. Work whose
  only sink is that set is discarded by construction.
  `RK4SimulationStepper` passes null whenever `SimulationStatus.recordWarnings()`
  is false — before launch-rod clearance, for 0.25 s after, and through the whole
  low-speed descent, which on a design with no recovery device is most of the
  flight.
- **Identity compare, NOT `warnings != null`:** `getAerodynamicForces` substitutes
  the sentinel at its own call site BEFORE invoking this method, so by the time
  the guard runs `warnings` is never null and a null test would skip nothing.
- **Divergence from upstream:** yes — 24.12 calls `checkGeometry` unconditionally.
  Every geometry warning the app consumes (`simWarnings.ts`: DISCONTINUITY,
  OPEN_AIRFRAME_FORWARD, AIRFRAME_GAP, AIRFRAME_OVERLAP, PODSET_FORWARD,
  PODSET_OVERLAP, ZERO_VOLUME_BODY) is still produced, because those runs pass a
  real WarningSet. Upstreamable.

### Measured effect of the three together

Same machine, same designs, cold node process per point, classic model, each
design's own time step. Physics bit-identical throughout (309/309 golden lines).

| design | v0.070 | patched | |
|---|---|---|---|
| LEM-IV (2).ork | 6921 ms | 1899 ms | 3.6× |
| Mach2.trf.ork (dt 0.01) | 36434 ms | 12161 ms | 3.0× |
| 38-54 2-stage.ork | 17120 ms | 4740 ms | 3.6× |
| SS Wild Bash v0.rkt | 16017 ms | 6312 ms | 2.5× |
| test01.ork (dt 0.01) | 3094 ms | 1728 ms | 1.8× |
| complexj.ork | 3408 ms | 2080 ms | 1.6× |

The designs that gain most are the ones with the most automatic-radius ring
components (centering rings, bulkheads, tube couplers) — which is exactly the
"some files were fine and some were super slow" pattern from the report.

### rocketcomponent/RocketComponent.java + api/OrkEngine.java (+ a counter in aerodynamics/BarrowmanCalculator.java) — the design build is linear in the parts under one parent (2026-10-11)

- **Why:** the board's Tier 2 row "the design build after every open grows roughly
  with the square of the parts under one parent (about 3 s at 8,000 parts)"
  (register, 1 October, v0.147). Profiled on the TeaVM artifact, three causes:
  1. `checkComponentStructure()` (upstream's own "TODO: Remove this after the
     inconsistent internal state bug has been corrected") runs on EVERY child
     accessor (`getChild`, `getChildCount`, `getChildren`, `getChildPosition`, ...)
     and scans the parent's whole child list (`containsExact`) plus this
     component's whole child list. One walk over N children under one parent is
     N²/2 steps, and a build walks the tree dozens of times (FlightConfiguration
     update, active instances, mass, aero).
  2. `getChildPosition()` is `children.indexOf(child)`, and every AFTER-placed
     child (`setAfter`, through `ComponentAssembly.update` and `setAxialOffset`)
     asks for its own index on every update: N body tubes in one stage, O(N²)
     per update.
  3. The bridge's static analysis handed `getWorstCP` a throwaway
     `new WarningSet()`, so `BarrowmanCalculator.checkGeometry` ran on all 360
     roll planes — formatting two lengths as display text per pair of airframe
     parts — for warnings nobody read (with cause 1's `getChildPosition` per
     flush pair inside it, O(N²) per plane).
- **Change (RocketComponent):** per component, an index hint (where it was last
  found in its parent's list, checked by IDENTITY before any scan, and one place
  either side), a "children verified" flag, and a record of the children's ids.
  `containsExact` tries the hint, then scans from the end (a build appends);
  the child loop is skipped once verified; `getChildPosition` answers from the
  hint while no two children share an id, else falls back to `indexOf`.
- **Why it is exact, not "almost":** `containsExact` returns the same boolean
  whatever order it looks in. The child loop can only change its answer if the
  child list or a child's `parent` field changes, and ONLY RocketComponent writes
  either (grep of every carved and api file, 2026-10-11): an append (addChild,
  whose component must have no parent) gives the new child this parent and
  leaves every other child alone, so it keeps the flag; removeChild, moveChild
  (both match by id through `ArrayList.remove`) and copyFrom clear it, on the old
  parent too; clone() clears it because `super.clone()` copies fields
  wholesale. `indexOf` returns the FIRST child EQUAL to the argument, equality
  being class plus id (`RocketComponent.equals`); while the ids are distinct the
  child found by identity is that one. The id record is extended by an append
  and dropped by every other list change, by `newID`, by `setID` and in
  clone(). Nothing changes what the structure check THROWS on a broken tree,
  only when it re-scans a tree it has already verified unchanged.
- **Change (OrkEngine.getStaticInfo):** `getWorstCP(config, worstCond, null)`.
  Null is the calculator's own discard (`calculateNonAxialForces` substitutes
  `ignoreWarningSet`, and the checkGeometry patch above skips `checkGeometry` for it);
  no force or CP reads a WarningSet. The design's geometry warnings still come
  from the theta = 0 `getCP` with the real set.
- **Counters:** `RocketComponent.structureScanSteps` (child-list entries scanned)
  and `BarrowmanCalculator.geometryCheckCalls`, `int` (TeaVM emulates long),
  read and zeroed by the bridge's `takeWorkCounters()` (engine:
  `takeKernelWorkCounters()`). Nothing in the kernel reads them.
  `packages/app/src/services/buildDesignScale.test.ts` holds a build of 2,000
  parts in one body tube and 2,000 body tubes in one stage to fewer than 25
  scanned entries a part (both measure 1.0) and the static analysis to ONE
  geometry check. Mutation-checked one cause at a time: no verified flag
  1,048 and 45,085 a part; no hint 24,025 and 25,061; no `getChildPosition`
  fast path 3,005 (tubes only); the throwaway set again 361 checks.
- **Oracle:** `goldenJvm` before/after zero-line diff (446 lines); difftest 446
  lines (294 bit-identical, 152 within tolerance); all 155 corpus designs
  (`docs/User files` and desktop's examples) build to byte-identical static info
  and warning text, and 18 of them fly to identical summaries, events and series
  over three runs each (one, "Pods--powered with recovery deployment", varies in
  the last digit between runs before and after alike).
- **Measured** (this machine, Node, kernel `buildTree` + `staticInfo`, cold
  process each):

  | design | before | after |
  |---|---|---|
  | 1,000 / 2,000 / 4,000 / 8,000 mass components in one tube | 0.24 / 0.39 / 0.85 / 2.34 s | 0.15 / 0.23 / 0.37 / 0.69 s |
  | 1,000 / 2,000 / 4,000 body tubes in one stage | 16.6 / 40.5 / 148 s | 0.50 / 0.95 / 2.1 s |
  | 8,000 body tubes in one stage | not run | 5.6 s |

  What is left on the tube rows is linear: the forward-CP search evaluates every
  airframe part on 361 planes (about 0.4-0.7 ms a part per analysis).
- **Divergence from upstream:** none in behaviour; upstreamable.

### aerodynamics/barrowman/FinSetCalc.java + BarrowmanCalculator.java + AbstractAerodynamicCalculator.java + barrowman/TubeFinSetCalc.java + rocketcomponent/RocketComponent.java + CenteringRing.java (NEW patch) + Rocket.java (NEW patch) + FlightConfiguration.java + logging/MessageSet.java (NEW patch, counter only) — the build stays linear for every kind of part, not only the two above (2026-10-11)

- **Why:** the entry above made the build linear for mass components and body
  tubes. A review of that lane re-measured other kinds of part under one parent
  and found more square-law steps, all in the static analysis or the build:
  1. `FinSetCalc.calculateInterferenceFinCount` places EVERY sibling fin set
     (two `toRelative` calls each) to count the fins beside it, and every fin set
     does that when its calculator is built: N² `toRelative` calls. About 1.1 s
     of 3.8 s (in a profile) at 2,000 trapezoidal fin sets in one tube.
  2. `ignoreWarningSet` was an ordinary `WarningSet` that nothing reads. Every
     warning poured into it was stored after a linear search of the others, so
     a design whose parts each raise their own warning (a camera shroud is
     lowered to a one-fin freeform set that does) paid N²/2 comparisons on each
     of the 360 planes of the worst-CP sweep, and on every flight step that
     records no warnings. 1,000 shrouds: 6.4 s.
  3. `TubeFinSetCalc.calculateNonaxialForces` built two debug strings on every
     call, the closing one formatting every force and the CP as decimal text,
     although the kernel's logger (`teavm-extras-slf4j`) never logs debug:
     about 0.3 ms a call, 361 calls a static analysis, about 100 ms per tube fin
     set. Linear, but 1,000 tube fin sets took 105 s.
  4. `CenteringRing.getInnerRadius` (automatic) walks a fresh copy of its
     parent's whole child list for inner tubes, and a mass calculation reads it
     several times per ring: N² per mass calculation.
  5. `Rocket.getNewStageNumber` searches for a free number from 0 for every new
     stage, and every structure change forgets and re-files every stage; and
     `FlightConfiguration.updateStages` looked each stage's flags up by a scan
     of all the old ones. N boosters: N² per structure change.
- **Change:**
  1. Inside `BarrowmanCalculator.buildCalcMap` (`FinSetCalc.beginSiblingFinScope`
     / `endSiblingFinScope`, closed in a `finally`), the fin sets under one
     parent are placed ONCE and every fin set's count is read from that. The
     counts for all of them come from one sort-and-sweep (Fenwick tree over the
     trailing edges, O(m log m)); below 64 fin sets, or with a NaN position, the
     double loop runs instead. A fin set uses the per-parent count only if its
     own leading and trailing x are bit for bit the ones the count was taken at;
     otherwise, and outside the scope, upstream's loop runs as before.
  2. `ignoreWarningSet` is a `WarningSet` whose `add(Warning)` keeps nothing.
     Every `add` path of `WarningSet` (`add(String)`, `add(m, sources)`,
     `add(m, String)`, `addAll`) ends in `add(Warning)`.
  3. Both debug lines in `TubeFinSetCalc.calculateNonaxialForces` are built only
     under `log.isDebugEnabled()`.
  4. `RocketComponent.getInnerTubeChildren()`: the InnerTube children in child
     order, kept until the child list changes (`childListVersion`, bumped by
     addChild, removeChild, moveChild, copyFrom and copyWithOriginalID, the only
     writers of `children`; clone() also drops the kept list). CenteringRing
     loops over that instead of `getChildren()`; its loop skipped every
     non-InnerTube anyway.
  5. `Rocket.stageNumberFloor`: every number below it is a stage number in use,
     so `getNewStageNumber` starts there. Lowered by every `forgetStage`, reset
     to 0 when `stageMap` is replaced (copyWithOriginalID, loadFrom), advanced
     after `trackStage` files a stage at it. It can only be too low, which costs
     time, never a different number. `FlightConfiguration.updateStages` builds a
     map from stage id to the FIRST flag with that id in `values()` order (what
     the scan found) and reads it; a null id, which made the scan throw, falls
     back to the scan.
- **Why it is exact:** the interference count is a sum of ints over the same set
  of fin sets, chosen by the same two comparisons on the same doubles; int
  addition does not depend on order, even past overflow. The sweep's two cuts
  (lead below a, trail above b) each fall between whole runs of numerically
  equal values, so Double.compare's ordering of -0.0 before 0.0 cannot move
  them. No force, CP or drag reads a warning set, and nothing reads
  `ignoreWarningSet` (grep of carved, api and patches). `toString` and
  `getRefArea` have no side effects. Max over the same inner tubes is the same
  max.
  One input does change: a tube fin set of ZERO length used to fail the whole
  build on TeaVM, because the skipped debug text formatted its NaN CP and
  TeaVM's formatter throws on NaN ("cannot be converted to a BigInt"). It now
  builds with a NaN CP, as it always did on the JVM (Java formats NaN as text).
  The app never sends it: the sanitiser raises the length to 0.1 mm
  (`sanitize.test.ts` now pins both halves). A free stage number found from a floor below which none is free is the
  one found from 0.
- **Tests:** `engine-java/src/test/.../barrowman/SiblingScanTest.java` (JUnit):
  the sweep against the double loop on 400 random sets with ties at the ±0.005
  limits, -0.0, infinities and overflowing counts; NaN falls back; 192 fin sets at
  random places give the same count in and out of the scope, in one pass over
  the tube's children; centering rings match upstream's loop, and the kept list
  matches the filtered child list, after insert, move, remove, append and a
  copy; stage numbers stay 0..n-1 in tree order through adds and removes.
  `buildDesignScale.test.ts` adds 2,000 trapezoidal fin sets, centering rings
  and boosters in one tube to the bounded-work cases, one sibling pass per
  parent for fin sets and rings, and fewer than n² warning comparisons for 500
  camera shrouds (one pass is n²/2).
- **Counters:** `RocketComponent.siblingScanSteps`, `MessageSet.messageScanSteps`
  and `Rocket.stageScanSteps`, `int`, read and zeroed by `takeWorkCounters()`.
  Nothing in the kernel reads them.
- **Mutation-checked:** no scope (2,000 sibling steps a part; 4,000,000 in all);
  kept ring list rebuilt every read (16,000 a part); CenteringRing back on
  `getChildren()` (the kept list unused: 0 steps); floor search from 0 again
  (3,021 stage steps a part); flag scan again (7,030 a part); the discard set
  storing again (45,755,387 comparisons for 500 shrouds, against a bound of
  250,000); the sweep's `>` as `>=`, and its `<` as `<=` (JUnit, both fail);
  no version bump on add, move or remove (JUnit fails). Without the clone()
  reset the copy still matches, because copyWithOriginalID bumps the version.
- **Oracle:** `goldenJvm` zero-line diff (446 lines); difftest OK (294
  bit-identical, 152 within tolerance); all 155 corpus designs build to
  byte-identical static info and warnings, and 18 of them fly identically over
  three runs; static info byte-identical to main's kernel on crafted designs:
  480 fin sets of four kinds at random places and lengths in one tube, 100
  inner tubes among 300 centering rings, 300 tube fin sets, lugs, rail buttons,
  pod sets and protuberances, 150 boosters each with a nose and a finned tube,
  1,000 camera shrouds (33 kB of warning text), 1,000 boosters.
- **Measured** (this machine, Node, kernel `buildTree` + `staticInfo`, cold
  process each, one at a time; main = before either entry):

  | parts in one body tube | main | after the entry above | after this one |
  |---|---|---|---|
  | 1,000 / 2,000 trapezoidal fin sets | 1.7 / 3.8 s | 1.5 / 3.8 s | 1.2 / 2.5 s |
  | 4,000 / 8,000 trapezoidal fin sets | | | 5.4 / 12.4 s |
  | 250 / 1,000 tube fin sets | 24.6 s / not run | 24.2 s / about 100 s | 0.5 / 2.0 s |
  | 4,000 / 8,000 tube fin sets | | | 8.8 / 18.2 s |
  | 1,000 / 2,000 camera shrouds | 6.4 / 26.1 s | 6.9 / 26.0 s | 0.66 / 1.3 s |
  | 8,000 camera shrouds | | | 9.6 s |
  | 2,000 / 8,000 centering rings | 0.87 s / not run | 0.64 s / not run | 0.24 / 0.71 s |
  | 2,000 / 8,000 boosters | 3.4 s / not run | 0.58 / 6.6 s | 0.29 / 0.88 s |

  The work counted is now linear for every kind measured (about 20 kinds).
  The time a part takes still rises about 1.5-2x from 1,000 to 8,000 parts; the
  profile puts that in constant-cost calls (transforms, allocation) getting
  slower as the working set grows, not in any repeated scan. Still square-law:
  filling the warning set the design shows, when every part raises a warning of
  its own (one pass of N²/2 comparisons in the set's duplicate check; about
  1.9 s of the 9.6 s at 8,000 camera shrouds). Left as it is: `Message.equals`
  differs by subclass, so a hashed index would need a proof per subclass.
- **Divergence from upstream:** none in behaviour; upstreamable.

### simulation/DataBranch.java + simulation/FlightDataBranch.java + api/OrkEngine.java - primitive sample columns (API S2, 2026-10-22)

- **Why:** boxed `Double` samples in `DataBranch.values` dominate the worst API
  flight's live heap. A primitive column retains the same double bits without a
  wrapper and reference slot per sample.
- **Change:** `DoubleColumn` stores `double[]` plus logical size, with amortised
  growth and boxed `List<Double>` access for existing readers. Branch writes and
  scalar reads use primitive accessors (`getByIndex` still boxes its return);
  `get` remains a live unmodifiable view,
  `getClone` an independent mutable list. `getValuesCopy` returns a detached
  primitive snapshot for `api/OrkEngine.java`'s `appendBranchSeries`/`appendSeries`
  JSON loops; finite samples still use
  `Double.toString`, nonfinite samples still emit `null`, in the same key order.
  `FlightDataBranch.clone` copies each primitive column; separation still replays
  every point through `addPoint`/`setValue` and retains its existing event filter
  and min/max bookkeeping. No physics, floating-point arithmetic or series set
  changes in these patches.
- **TeaVM:** `double[]` compiles to `Float64Array`; uses `Arrays.copyOf`,
  `AbstractList` and `RandomAccess`. Boxing remains in `get(i)` on list views,
  `getByIndex` (including every point of stage-separation replay). Those boxes
  are transient, not retained. `getClone` boxes into detached mutable snapshots;
  min/max maps retain boxed scalar extrema on a new extreme. Stored samples
  and bridge serialization are primitive.
- **Evidence (Claude, 2026-10-22):** clean pre-patch rebuild byte-identical to
  committed artifact, md5 `330f160351f40bdb7bd475fffd9a7754`; patched md5
  `d0699d79db49401cf09bb0c9aac53a27` (unchanged after Round 2). Artifact grep,
  baseline -> patched matching lines: `DoubleColumn` 0 -> 38,
  `getValuesCopy` 0 -> 16, `immuteTrace` 7 -> 0; occurrences:
  `DoubleColumn` 0 -> 52, `getValuesCopy` 0 -> 17, `immuteTrace` 7 -> 0.
  `gradlew goldenJvm`: 464 lines,
  ZERO-line diff pre/post. TeaVM GoldenMain, excluding kernel log lines: 474 lines,
  identical except two Node module-type warnings naming the worktree path.
  Difftest: `differential ok: 464 lines (312 bit-identical, 152 within tolerance)`.
  Claude's post-Round-2 re-run: JUnit 104 tests, 0 failures, including
  DataBranchStorageTest 9, unchanged DataBranchViewTest 6 and MutableTest 3;
  goldenJvm still ZERO-line diff and difftest clean. The initial mutation run
  killed 10/11 after passing baselines; the surviving `(float)` narrowing in
  `addDouble` is now KILLED by `columnGrowsAndSupportsBoxedAndPrimitiveAccess`
  and `fullCapacityCopiesAndCloneOfCloneAreIndependentBothWays`.
  Corpus: 129 unique designs, SHA-256 deduped from 142 occurrences under
  `docs/User files`, `docs/Flight Data` and `docs/testing`. All request-parsed
  kernel JSON payloads (component UUIDs masked), old vs patched, raw-byte-identical
  for 128/129 designs in both full and summary modes. The remaining
  `8 in Goblin 4 x 75mm v2.rkt` also varies on the UNPATCHED kernel due to
  same-time multi-mount event ordering (the KPERF case below); identical with
  canonical event order, and raw-identical on a re-run. API responses excluding
  timing: 129/129 identical, old kernel/full vs patched kernel/summary.
- **Historical pre-minification measurement (Claude; both kernel patches together):** smallest V8
  old-space cap in MiB (`--max-old-space-size`, workerd 2026-09-21 `v8Flags`,
  binary search in 4 MiB steps before and 2 MiB after) at which the API flies:

  | Design | Old/full | Old/summary | New/full | New/summary |
  |---|---:|---:|---:|---:|
  | SS Wild Bash 20260623v0.ork | 88 | 68 | 70 | 52 |
  | SS Wild Bash 20260623v0.rkt | 84 | 72 | 66 | 44 |
  | SS_Wild_Bash_20260623v1BM.CDX1 | 84 | 64 | 66 | 44 |
  | 2,4-D.rkt | 76 | 60 | 60 | 42 |
  | 38-54 2-stage.CDX1 | 76 | 52 | 62 | 42 |
  | 38-54 2-stage.ork | 68 | 52 | 58 | 42 |
  | ThreeCarbYen-2018.CDX1 | 72 | 52 | 56 | 40 |
  | boattail.ork (app example; Worker start floor) | 32 | 32 | 30 | 30 |

  The boattail 32/30 MiB difference is within the old search's 4 MiB resolution
  and does not establish a saving. These caps exclude typed-array backing stores above 64 bytes, which live
  outside V8 old space; they do not measure total isolate memory. Node heap
  snapshot of the worst .rkt at its old-space limit, patched kernel/summary:
  14.7 MiB ArrayBuffer backing stores in 325 buffers, including 7.48 MiB TeaVM
  `char[]` for the serialized result and about 7.2 MiB primitive columns/small
  buffers. At the same moment the result also occupies a 7.48 MiB two-byte JS
  string (non-ASCII symbol keys), and Worker source a 14.9 MiB two-byte string.
  Mid-flight boxed `jl_Double`: 1,654, formerly about 850,000. No FlightData is
  reachable through a Throwable's captured stack. These measurements predate
  the Round 2 ASCII/minification change and are superseded for the shipped
  Worker by the production-bundle measurements below.
- **Shipped-Worker measured effect (Claude, after Round 2):** real Wrangler
  `deploy --dry-run` bundles, old = origin/main `c9e3b9b4`, unminified, old
  kernel/full series; new = this lane, minified ASCII, patched kernel/summary
  series. Smallest workerd V8 old-space caps in MiB, searched in 2 MiB steps
  for BOTH bundles:

  | Design | Old Worker | New Worker |
  |---|---:|---:|
  | SS Wild Bash 20260623v0.ork | 88 | 44 |
  | SS Wild Bash 20260623v0.rkt | 86 | 34 |
  | 2,4-D.rkt | 76 | 32 |
  | Wildman Mach 2 this one.ork (4.2 MB zip, 15.2 MB XML; import-bound) | 72 | 60 |
  | boattail.ork (Worker start floor) | 38 | 22 |

  The worst cap across these designs is 88 -> 60 MiB; the flight-bound worst
  is 88 -> 44 MiB. The ASCII start floor 38 -> 22 MiB includes the old/full
  versus patched/summary kernel and bundle changes above, at the same 2 MiB
  resolution; it is not an isolated ASCII or Mutable saving. Typed-array
  storage is outside these caps, which are not total isolate memory.
  API responses are identical between the two Workers on all five designs.
  Node CPU per request on these same two bundles, sequential, two runs each:
  SS Wild Bash .rkt 28.3/26.8 s old vs 27.1/23.3 s new; 2,4-D.rkt 7.1/7.9 vs
  6.1/5.9 s; 38-54 2-stage.ork 6.0/6.4 vs 5.0/5.5 s;
  ThreeCarbYen-2018.CDX1 5.9/6.5 vs 4.5/4.8 s. These are Node CPU timings,
  not workerd CPU billing.
- **Divergence from upstream:** yes, from 24.12 and `unstable`; protected
  `values` has primitive-column type, with new public `DoubleColumn` and
  `getValuesCopy` members. Ported subclasses manipulating `values` must adapt.

### simulation/DataBranch.java - read-only column views instead of a clone per read (OR #2909 / PR #2909, KPERF, 2026-10-11)

- **Why:** `DataBranch.get(type)` cloned the whole column on every call. The bridge's
  `appendBranchSeries` reads every emitted column of every branch through it (branch 0
  twice on a staged flight), and `FlightData.calculateInterestingValues` reads five
  columns plus one velocity column per LAUNCHROD / deployment / ground-hit event, so a
  flight copies `columns x samples` references it only reads. Board row "OR batch 7 -
  #2909"; `BUG-PLAN.md` section 30.
- **Change (the DataBranch hunk of upstream PR #2909, merged to `unstable`):** the old
  body is renamed `getClone(type)` (an independent mutable snapshot, null for a missing
  type), and `get(type)` returns `Collections.unmodifiableList(list)` - a live, read-only
  view backed by the column, still null for a missing type. One import added. No other
  file changes: every caller in the carved kernel (`FlightData`, `FlightDataBranch.
  getDataIndexOfTime`), the bridge (`OrkEngine.appendBranchSeries`) and the harness
  (`GoldenMain`) only reads, and reads after the branch has stopped growing, so neither
  the view's refusal to write nor its liveness is observable. Upstream's other hunks
  (CSVExport, OpenRocketSaver, OpenRocketLoader, custom expressions, CADataBranch, Swing
  plots, `final` on LinearInterpolator parameters) touch files this kernel does not carve
  or change nothing; not ported.
- **TeaVM:** `Collections.unmodifiableList` is linked (artifact grep: `iocs_DataBranch_get`
  now returns `ju_Collections_unmodifiableList`; `unmodifiableList` 2 -> 3 occurrences).
  `getClone` has no caller and is dead-code-eliminated (0 occurrences) - by design: it
  exists for a future ported caller that needs a snapshot.
- **Evidence:** `gradlew goldenJvm` ZERO-line diff against the pre-patch kernel (446/446
  lines), and the TeaVM golden output likewise identical; difftest clean (446 lines, 294
  bit-identical, 152 within the ULP tolerance - unchanged). The pre-patch rebuild was
  byte-identical to the committed artifact (md5 606ce0cf...), so the only difference
  between the two kernels is this patch. Corpus: 49 designs (every docs/User files and
  fixture .ork/.rkt whose motors resolve from the catalogue), each flown Kbf full, Kbf
  summary and Classic full = 147 flights: 147/147 identical once same-time events are put
  in a canonical order, 144/147 raw-byte identical. The 3 raw differences are PRE-EXISTING
  run-to-run nondeterminism, present between two runs of the UNPATCHED kernel too: on
  `8 in Goblin 4 x 75mm v2.rkt` (four separate motor mounts) the order of the four
  same-time IGNITION / BURNOUT / EJECTION_CHARGE events changes from run to run, because
  `FlightConfiguration.motors` is a HashMap keyed by MotorConfigurationId, whose hash
  comes from the mount's random UUID. Series and summary were identical in every case.
  (Fixed 2026-11-25 by KD1, under Determinism fixes. With four bit-identical motors only
  the event order can move; with motors that differ, the numbers can move too.)
  JUnit `DataBranchViewTest` (6 tests: live view, every write refused, missing type null
  on both accessors, clone independence both ways, view on an immuted branch and through
  getDataIndexOfTime, branch-copy independence). Mutations: `get` back to `list.clone()`
  fails 2 of them; `getClone` returning the view fails 1.
- **Measured effect: none detectable in wall time.** Declared workload: 6 designs
  (`2,4-D.rkt` 4,468 samples / 2 branches, `SS Wild Bash 20260623v0.ork` 3 branches,
  `OR vs RAS Test 1.ork`, `LEM-IV.ork`, fixture `reference.ork`, `38mm Min.ork`), Kbf,
  `series` full and summary, both kernels loaded in ONE node process, 20 paired flights
  per design per mode alternating A/B and B/A. The patched kernel was faster in 59/120
  full-series pairs and 51/120 summary pairs; per-design median paired ratios ran from
  -2.1 % to +4.1 %, inside the noise. Separate-process runs on the shared machine swung
  -27 % to +240 % and are not evidence either way. What the patch does remove is
  allocation: 635,292 element copies per `2,4-D.rkt` full-series flight (224,892 in
  summary), 43,956 on `reference.ork` - a few MB of short-lived arrays per flight, too
  small against the RK4 loop's own allocation to move the GC count measurably.
- **Divergence from upstream 24.12:** yes for this class; it matches upstream `unstable`
  after PR #2909 for the view change. The 2026-10-22 primitive-column entry
  above supersedes this entry's storage and bridge-read description:
  DataBranch.java now also diverges from `unstable`, and the bridge reads
  primitive snapshots through `getValuesCopy`, rather than `get` views.

- **B10 reapplication (2026-10-13):** patch and six tests restored byte-for-byte from
  `24812cdb`. The six scoped JVM tests pass; clone-on-get and view-on-getClone
  mutations fail two and one tests respectively. A source-JVM comparison of all
  464 current golden rows with/without this allocation patch found zero differences.
  The TeaVM, corpus and timing evidence above belongs to the original KPERF pass;
  it was not rerun for this reapplication because Gradle is sandbox-blocked.

## TeaVM diagnostic fixes (documented exception change; no physics change)

### util/Mutable.java - immutable state without retained Throwable (API S2, 2026-10-22)

- **Why:** TeaVM's captured JS Error stack retains frame receivers, keeping the
  completed coast engine and its flight samples alive through `immuteTrace`.
  Java stack decoding is absent in the measured build, so that retained JS stack
  provides no Java-side debugging information. This is a TeaVM-specific retention
  fix, outside Performance because Rule 1 requires no observable changes there.
- **Change:** retain a boolean instead of a Throwable. `check` still throws
  `IllegalStateException("Object has been made immutable at null")`, now without
  a cause. The null cause is the one observable change. Repeated `immute` remains
  a no-op; `isMutable` and cloned state retain their meaning.
- **TeaVM:** no Error is constructed or retained by `immute`; ordinary exceptions
  are still created when an illegal mutation actually calls `check`.
- **Evidence (Claude, 2026-10-22, after Round 2):** rebuilt artifact md5
  `d0699d79db49401cf09bb0c9aac53a27`, unchanged after Round 2, compared with
  the byte-identical clean baseline `330f160351f40bdb7bd475fffd9a7754`.
  Artifact grep, baseline -> patched: `immuteTrace` 7 -> 0 matching lines
  and 7 -> 0 occurrences. Shared gates for both patches are detailed in the
  primitive-column entry above: goldenJvm 464 lines, ZERO-line diff; TeaVM
  golden 474 lines identical except two worktree-path module-type warnings;
  difftest 464 lines (312 bit-identical, 152 within tolerance). Post-Round-2
  JUnit 104/104 passed, including DataBranchStorageTest 9, unchanged
  DataBranchViewTest 6 and all 3 MutableTest cases (message, null cause, cloned
  state, repeated immute). The original 10/11 mutation kills are now joined by
  the `addDouble` narrowing kill in `columnGrowsAndSupportsBoxedAndPrimitiveAccess`
  and `fullCapacityCopiesAndCloneOfCloneAreIndependentBothWays`.
  Corpus 128/129 raw-identical in each series mode, 129/129 with canonical
  event ordering (known KPERF case); API responses excluding timing 129/129
  identical, old/full vs new/summary.
- **Measured effect:** no FlightData reachable through a Throwable's captured
  stack in the patched/summary worst-.rkt snapshot. The shipped-Worker table in
  the primitive-column entry measures all changes together, not Mutable alone:
  worst across measured designs 88 -> 60 MiB, flight-bound worst 88 -> 44 MiB,
  Worker start floor 38 -> 22 MiB, all old-space caps searched at 2 MiB steps
  for both production bundles. External typed-array storage is outside these
  caps. The earlier pre-minification snapshot has 14.7 MiB backing stores /
  325 buffers (7.48 MiB result `char[]`, about 7.2 MiB columns/small buffers),
  plus a 7.48 MiB two-byte result string and a 14.9 MiB two-byte Worker source
  string. These are not total-isolate limits or a separate saving for Mutable.
- **Divergence from upstream:** yes; boolean immutable state replaces the
  retained Throwable and the illegal-mutation exception has no cause.
  The original JVM message is preserved. NOT upstreamable as is: upstream JVM
  users would lose the documented immute-site trace without TeaVM's retention
  problem; an upstream version would need to preserve that trace outside TeaVM.

## Correctness fixes (documented physics change — a kernel defect, fixed deliberately)

### models/atmosphere/ExtendedISAModel.java + api/OrkEngine.java (K10, OR #2731, 2026-10-13)

- **Why:** [OR #2731](https://github.com/openrocket/openrocket/issues/2731) /
  [PR #2997](https://github.com/openrocket/openrocket/pull/2997): the ISA layer
  heights are geopotential, while flight altitude is geometric. Eric's 11 October
  ruling preserves desktop atmosphere in Classic and corrects Kbf, Supersonic and
  Hybrid. Auto follows the flags of the flight actually selected.
- **Change:** an immutable per-instance gate converts external height once with
  `h = R*z/(R+z)`, `R = 6,356,766 m`, the effective radius in US Standard Atmosphere
  1976 ([NASA-TM-X-74335](https://ntrs.nasa.gov/citations/19770009539)). This is the
  ISA radius, not a rocket-position geodetic radius. Both flight atmosphere and
  Mach/altitude drag sweeps use the independent Kbf/Supersonic/Hybrid disjunction.
  Custom-site layer construction converts the site before forming its lapse;
  internal layer pressure calculations already use geopotential height.
- **Corrected layer continuity:** non-Classic pressures are chained at the exact
  layer boundary; retaining desktop's one-metre-short base calculation would leave
  browser/kernel disagreement after the coordinate correction. Classic retains
  the original arithmetic. The corrected cache includes one extra 500 m terminal
  cell, because the parent interpolator otherwise omits the final point and clamps
  below the model top. No upper-atmosphere extension is introduced: the analytic
  profile clamps at 84,852 geopotential m (about 85,999.95 geometric m).
- **Browser:** model-selected ISA, pad air, density altitude and its inverse use
  the same coordinate. Launch/weather/recovery, simulation/replay/batch and stored
  report density altitude receive the actual or stored model. Omitted selection
  preserves the existing Classic API. Import/export destination-format ISA
  conventions remain Classic; altitude-only weather queries are model-independent.
  Auto also replaces partial-weather defaults when its flight upgrades to
  Supersonic, including an upgrade triggered by the final flight.
- **Source verification:** 14 scoped JVM tests pass (5 atmosphere, 2 bridge,
  6 DataBranch, 1 transition). Four published layer temperatures and pressure
  equations are checked with OR's existing rounded gas constant, without widening
  tolerances. Classic matches the pre-change class bit-for-bit at 2,002 sampled
  standard/custom-site altitudes. At 22 standard-profile samples, Java exact and
  browser temperature differ by 0 K, pressure by at most 2.00e-15 relative;
  the existing 500 m Java interpolation differs by at most 0.03724 % pressure.
  Fourteen additive JVM golden rows cover standard and custom-site corrected ISA.
- **Measured atmosphere effect:** at geometric 11/20/32/47/80 km, the old browser
  analytic profile's density is 0.2423/0.9843/2.4356/4.6099/14.9392 % below the
  corrected profile. These are atmosphere samples, not flight/apogee measurements.
  At a 1,219.2 m pad, 35 C, pressure blank, density altitude changes from
  2,170.8101 m Classic to 2,171.2691 m corrected.
- **Mutation evidence:** removing conversion or applying it to Classic each fails
  two JVM tests; removing any independent bridge disjunct fails two. Browser
  conversion/gate mutations fail six/five tests. Independent transition disjuncts
  each fail their own assertion. Omitting the terminal cell fails the top-clamp
  regression. All mutations restored; the six DataBranch tests have their own
  mutation evidence in the allocation entry above.
- **Build status:** SOURCE IMPLEMENTED, COMPILED KERNEL VERIFICATION BLOCKED.
  Gradle could not acquire its wrapper distribution lock in the sandboxed user
  profile. No `engine:js` output, artifact symbol check/MD5, JVM-to-TeaVM differential
  or rebuilt high-flight comparison is claimed. The earlier KTODO flight deltas
  are historical prototype measurements, not evidence for this exact source.
  The orchestrator must rebuild and run those integration gates before use.
- **Dec21:KL1-5 closure (2026-10-13, 5361abec):** the rebuilt K10 artifact
  passed the 464-row differential, with 312 bit-identical and 152 within
  tolerance. The register records a scored 10-flight comparison.
- **Divergence from upstream 24.12:** intentional for corrected-model instances;
  Classic's public interpolated conditions remain bit-identical in the sampled
  standard and custom profiles. See `.b10/REPORT.md` for exact commands and limits.

This section exists because Rule 1 below did not have a home for it. A performance
patch must prove a zero-line `goldenJvm` diff; a feature patch adds an opt-in model.
This is neither: it is a bug in upstream's own arithmetic that made the kernel
compute a body whose mass, centre of gravity and inertia tensor described three
different objects. Fixing it MOVES USERS' FLIGHT NUMBERS, on purpose, in every
aerodynamic model.

### masscalc/MassCalculation.java — a subtree mass override must scale the subtree's INERTIA too

- **Why:** when a component carries a mass override that covers its subcomponents
  (`<overridemass>` + `<overridesubcomponentsmass>` — what the UI calls a measured
  mass on a stage, and what every RASAero `.CDX1` import writes), upstream zeroes
  the children's centre-of-mass WEIGHT at `MassCalculation.calculateStructure()`
  and stops. `children.setCM(getCM().setWeight(0))` writes the `centerOfMass` field
  only; it does not touch `children.bodies`, so at `this.merge(children)` every
  descendant's `RigidBody` crosses over still carrying its GEOMETRIC mass. The mass
  is the user's, the CG is the user's, and the inertia is the un-overridden
  rocket's.
- **The measured symptom, from the golden this patch added:** with the booster
  stage pinned at 1.816x, 3.633x and 9.082x its geometric mass, the roll inertia
  came out `1.2522450621924655E-5` in all three cases and in the un-overridden case
  — BIT-IDENTICAL, i.e. low by exactly the override factor k. Pitch did move, but
  only through a transport term charged at the override mass ON TOP of the
  children's own rebases, which already carry that distance to the rocket CG
  (`RigidBody.rebase`, the `cm.weight * (x2 + z2)` term) — so the pitch error could
  go the other way. The sign of the error varied by design, which is why no single
  sentence could describe the old behaviour.
- **Change:** inside the `isMassOverridden() && isSubcomponentsOverriddenMass()`
  branch only — take the subtree's own tensor about its own CM
  (`children.calculateMomentOfInertia()`), fold in the parent's geometric body when
  the parent is itself massive (a no-op on a `ComponentAssembly`, whose unit
  inertias are zero), scale the whole tensor by `k = overrideMass / geometricMass`,
  clear `children.bodies`, and attach the one scaled body at `compCM` in place of
  the usual per-component term. `rebase()` then transports it exactly once.
- **The modelling ruling, stated because it is a ruling and not a derivation:**
  k is applied UNIFORMLY to Ixx, Iyy and Izz. The user has said the SHAPE is right
  and the MASS was wrong — "I put the stage on a scale" — so the geometry is kept
  and the tensor scaled with the mass it belongs to. Modelling the delta mass some
  other way (a uniform shell, a point mass at the CG) gives different pitch numbers
  and would need a reason this does not.
- **Attachment point:** `compCM`, which is the geometric subtree CM under an
  assembly override and the user's value under an active CG override. That reads as
  "keep the shape, put it where the user says the CG is", and keeps the body
  carrying the mass and the body carrying the inertia in the same place.
- **Safety:** `k` is guarded by the existing `MIN_MASS` sentinel. Unguarded, a
  subtree whose children are all massless gives Infinity or NaN, and NaN passes
  `RigidBody`'s negative-value check straight into the RK4 angular-acceleration
  divisor (`RK4SimulationStepper`).
- **Scope, and how it is proven:** `overrideMass` WITHOUT the subcomponents flag is
  a different, self-consistent behaviour (a coherent point mass at the subtree CG)
  that upstream and two shipped JS tests depend on. Golden
  `mass.override.unflagged` is the leak detector, and it did not move.
- **Divergence from upstream:** YES, deliberate, and in ALL THREE aerodynamic
  models. There is no flag and no carrier: `masscalc` contains no reference to
  `rogersKbf` or `supersonicAero` (they live on the JS bridge's per-handle context),
  so an ungated fix reaches every model by construction. Gating it on the aero
  pulldown was considered and rejected — see `docs/testing/response-2026-08-29b.md`
  §1 for the measurements behind that.
- **Oracle:** the before/after `goldenJvm` diff, NOT `difftest`. The differential
  compares JVM against TeaVM with no stored baseline, so a wrong formula moves both
  runtimes together and still reports "differential ok". Result: 310 of 314 lines
  bit-identical, movement confined to `mass.override.k1/k2/k5/offaxis`. The fix was
  then checked as arithmetic rather than as "the number changed": on the centreline
  roll carries no transport term, so `Ixx` must be exactly `A + k*B`; solving A and
  B from k1/k2 predicts k5 to 1.8e-16, and `A + B` reproduces the pre-fix constant
  to 4.1e-16.
- **Upstreamable:** yes. This is an upstream bug, not a MMRocket-specific model
  choice, and the patch is confined to one branch of one method.

### rocketcomponent/RocketComponent.java + aerodynamics/BarrowmanCalculator.java — a CD override may be a FRACTION OF THE BODY CD, re-evaluated at every Mach

- **Why:** the app has no protuberance calculator. A protuberance is lowered at the
  engine boundary to a `railbutton` carrying a scalar `overrideCD`, and
  `calculateOverrideCD` added that scalar unchanged at every Mach
  (`double cd = instanceCount * c.getOverrideCD();` — that one line was the whole
  defect). For the two STREAMLINED protuberance classes the scalar is meaningless as a
  constant: they implement Chuck Rogers' Streamlined Protuberance Method, which states
  the drag per unit frontal area of a streamlined bump as **equal to the rocket body's
  own, "for all Mach Numbers"** (TRF 197641 #1) — no-base class against body CD
  excluding base drag, with-base class including it. The app measured that body CD ONCE,
  at Mach 0.3, and froze it. The app's own user guide and property panel already claimed
  the method "at all Mach numbers".
- **The measured symptom** (ARCAS-Long fixture, app-default 20x10 mm `streamlinedbase`
  protuberance, area ratio 0.0779664, sea level, aoa 0, flags off, M0.10-2.00 step 0.05):
  delivered increment **0.0274806940522049 at all 39 points, max/min = 1.0000000000000020
  — exactly flat**. The method's own answer over the same range runs **0.0184820 (M2.00)
  to 0.0333464 (M1.10)**, a span ratio of 1.804, because the body CD it is a fraction of
  moves 80 % across the range these designs fly. Ours was 12.2 % LOW at M0.10, exact at
  M0.30, 2.8 % high at M0.50, **17.6 % LOW at the M1.10 transonic peak** — where a fast
  rocket spends its max-Q — 21.7 % high at M1.50 and **48.7 % HIGH at M2.00**.
- **Why it could not be fixed on the app side**, which is the finding that settles the
  design: `getAerodynamicForces` is the FLIGHT hot path and passes `null` for the force
  maps, so no per-component decomposition exists during a simulation, and the app hands
  the kernel one static tree per flight. A per-Mach protuberance drag is impossible
  without a kernel change.
- **Change, `RocketComponent`:** two new fields beside `overrideCD` —
  `double overrideCDBodyRatio` (default **NaN** = plain scalar, upstream behaviour) and
  `boolean overrideCDBodyIncludesBase` (default true) — plus four plain accessors. The
  setters deliberately fire no `ComponentChangeEvent` and forward to no config listener:
  the only writer is `api.ComponentFactory.applyOverrides`, which sets them once while
  the tree is built from JSON, the same treatment `AxialStage.setNozzleExitDiameter`
  gets. `setOverrideCD` / `setCDOverridden` are UNTOUCHED, so such a carrier still reports
  `isCDOverridden() == true` and the friction/pressure/base loops keep skipping it —
  the override remains the component's entire drag. `clone()` is `super.clone()`, a
  shallow field copy, so both primitives ride along.
- **Change, `BarrowmanCalculator`:** three private per-call scratch fields
  (`lastBodyFrictionCD`, `lastBodyPressureCD`, `lastBodyBaseCD`, all initialised 0)
  accumulating the **SymmetricComponent-only** half of each computed drag bucket, written
  at the end of the three methods that already run first at BOTH call sites. Then
  `calculateOverrideCD` charges `instanceCount * ratio * (friction + pressure [+ base])`
  when the ratio is non-NaN, and the untouched `instanceCount * getOverrideCD()`
  otherwise.
  - `calculateFrictionCD`: `correction * bodyFrictionCD` — fineness-corrected exactly as
    the return value is; `otherFrictionCD` (fins, lugs, buttons) is excluded, which is
    Rogers' own instruction to OpenRocket users ("removing the Fins from the rocket and
    running the rocket with No Fins").
  - `calculatePressureCD`: the component pressure term is taken INSIDE the
    `instanceof SymmetricComponent` block but **before** `cd` is reassigned to the
    stagnation-step term, and the step term is added after it. Reading `cd` once, after
    the reassignment, would charge the step twice and lose the component term.
  - `calculateBaseCD`: the loop already visits SymmetricComponents only, so its running
    total IS the body base drag.
- **The semantics-preserving carry-forward, and why it is in `calculatePressureCD`:** the
  app's stripped-rocket probe reads the whole `total` (= friction + pressure + base +
  overrideCD), so a user's own `<overridecd>` on a nose cone, tube, transition or boat
  tail has always been INSIDE the body CD it quotes. The three loops skip such a
  component, so it would have vanished from the new in-place reference. It is carried
  forward **before** the `continue`, guarded on `SymmetricComponent`,
  `!isCDOverriddenByAncestor()` and `Double.isNaN(getOverrideCDBodyRatio())` — that last
  guard is what stops a ratio component entering its own reference.
- **The oracle, and the load-bearing measurement:** summing the three fields reproduces
  the app's stripped-rocket probe — a *separate rocket* built with every appendage
  deleted — to at worst **5.551115123125783e-17 absolute (0 to 1 ulp) at all 20 Mach
  points 0.10-2.00** on ARCAS-Long, most points exactly 0. So the kernel's in-place body
  reference and the app's probe are the same quantity, and switching to it moves this
  fixture's Mach-0.3 number not at all. On a design whose fin tips overhang the airframe
  the two differ by ~0.1 %, because stripping the fins shortens
  `getLengthAerodynamic()` and moves Re; the in-place sum is the more faithful of the two,
  being the body drag of the rocket that is actually flying.
- **Divergence from upstream:** MMRocket-Sim-original. Desktop OpenRocket 24.12 has no
  such field and its file format has no way to express one. **INERT unless
  `overrideCDBodyRatio` is present**, and it is synthesized only by the app's
  `engineTree`, only for `dragClass` `streamlined` / `streamlinedbase`, and only when the
  user has typed no `cdFrontal` of their own. Everything else — every `.ork`
  `<overridecd>`, every stage/assembly override, every `plate`-class protuberance, every
  user-typed Cd — takes the identical old branch with unchanged arithmetic and is
  bit-identical by construction. `plate` is `1.17*sin^2(theta)`, modified-Newtonian, and
  a typed Cd is the user's own constant: neither carries a Mach term, correctly, and
  neither may gain a ratio.
- **What it does NOT touch:** no normal force, no CP, no CG, no mass — the override
  contributes drag only, and the carrier's geometry is unchanged. The camera shroud
  (`fairing`) path is deliberately left flat: its `cdFrontal` is a Hoerner constant with
  no Mach model of any kind and no Rogers mandate behind it, and giving it a body-CD
  shape is a modelling choice the owner has to rule on.
- **Consequence to state in the release note:** the drag now tracks the body CD of the
  aero model the user is actually flying, including the opt-in supersonic flag. The app's
  probe was always flags-OFF; measured on arcas-long-finsoff, `setSupersonicAero(true)`
  alone moves body CD -0.30 % at M0.30 but **+54.3 % at M1.00, +75.4 % at M1.50 and
  +59.8 % at M2.00**. That is the method behaving correctly, and it means the body's own
  known subsonic drag bias now propagates into the protuberance instead of being masked
  at one point — one fix to the body will fix both.


### masscalc/RigidBody.java + MassCalculation.java + RingComponent.java - true-CG-axis ROLL inertia (2026-09-30)

- **Ruling:** CODEX-GO.md approves centroidal roll composition only. Pitch/yaw keep
  their previous scalar approximation, explicitly, including its old radial reference
  and motor traversal. No aerodynamic model gate: this applies to all three models.
- **Defect:** E1's single-ring and motor-cluster centroids did not describe their
  actual radial mass placement. Transporting those bodies therefore centred roll on
  an incorrect whole-rocket centroid and missed nested offset cross terms. Already
  correct off-axis ballast must not receive another whole-rocket subtraction.
- **Composition:** for component/instance masses mi at radial centroids (yi, zi),
  c = sum(mi*ci)/M and Ixx(c) = sum(Ixx_i + mi*|ci-c|^2). Each Ixx_i is centroidal.
  `RingComponent` supplies the actual radial centroid for one instance as well as
  several, and its annulus inertia plus spread about that centroid. The radial mean
  comes from geometry even at zero material mass; a later component override can
  supply positive mass. `getLegacyTransverseCG` retains the former reference exactly. Axial line-pattern
  behaviour is unchanged. Motors use the mean of their instance offsets and their
  centroidal spread. The motor traversal now carries parent instance rotations for
  roll geometry, so both nested offsets and their cross terms are included.
- **Separate references:** the new `RigidBody` patch carries `cm` for roll and
  `transverseCM` for the legacy pitch/yaw approximation. Ordinary constructors set
  both to the supplied coordinate. `add` averages and rebases the two independently;
  `translateInertia` carries both and `rebase` preserves the body's mass (the old
  method adopted the target coordinate's weight). `MassCalculation` carries both
  references through merge, reset, overrides and aggregation, plus a separate legacy
  motor transform that retains the previous omission of instance rotation. This
  omission is intentionally preserved ONLY for the transverse model.
- **Overrides:** a covering mass override scales centroidal roll and mass by the
  same factor and retains the scaled geometry's radial centroid, including a massive
  parent's own geometry. Child bodies are consumed once; the finite geometric-mass
  guard remains. The previous axial CG override and unflagged assembly point-mass
  semantics remain. Motors still compose separately with the scaled dry structure.
- **Routing:** structure, launch, burnout and current-time motor wrappers remain the
  shared entry points. RK4 and flight-data Ir get the same corrected composition via
  `RigidBody.add`; no getter or stepper performs another subtraction. Active-stage
  selection still belongs to FlightConfiguration; the new harness checks recomputation
  after changing the active stage, including its cached structure mass.
- **Analytical evidence (SI, synthetic fixtures, not tester flights):** the historical
  `inertia.offaxis.single` was reproduced on the OLD shipped artifact with Node
  v24.19.0: M = 0.8637187376489845 kg, tube mass = 0.009581857593448866 kg,
  motor mass = 0.35 kg, offset = 0.03 m. True radial CG = 0.01248954695271123 m;
  correction M*c^2 = 0.00013473043481269508 kg*m^2. Old roll
  0.0018421849153740075 predicts corrected 0.0017074544805613123 kg*m^2;
  the old figure is 7.890718982353397% high. This is an analytical prediction,
  NOT a measurement of a rebuilt artifact in this sandbox.
- **Guards:** `rollInertia.test.ts` replaces the single-tube body-axis expectation;
  `rollInertiaCG.test.ts` adds complete cylinder arithmetic, dry/loaded/spent motors,
  unequal opposing loads, translated clusters, one/two levels of clocked pods,
  explicit legacy transverse arithmetic, covering and unflagged overrides, zero
  mass, already-correct ballast, and delayed-ignition Ir(t) with rounded/airfoil
  freeform fins. The golden roster appends `inertia.truecg.*` assertions for wrappers,
  composition, rebasing, translation, overrides, nested rotations, active stages and
  single fins. `flight.truecg.zerotorque.*` provides a controlled free-flight pair
  with an aerodynamic listener suppressing normal forces and all moments, including
  the stepper's pitch/yaw noise. Existing golden ordering/tolerances are unchanged.
- **Verification status:** carving succeeded. Gradle could not create its wrapper
  lock under C:/.gradle; per GO, no retry or alternate build was attempted. The
  committed vendor artifact is unchanged and has no `transverseCM` symbol. Against
  that OLD artifact, the two roll suites give 15 expected regression failures and
  10 passing controls (25 tests); this is not a post-fix pass. Java assertions,
  differential comparison, new-artifact tests and kernel mutations MUST run after
  rebuilding. Exact mutations and commands are in CODEX-REPORT.md. App eligibility
  tests pass (16); nine predicate mutations fail as intended and were restored.
- **Historical residuals:** this implementation targets E1 residuals (a), nested
  roll cross terms/rotation, and (d), the single-mount false centroid. The old E1
  measurements below remain historical evidence. Closure awaits the rebuilt gate;
  no runtime verification is claimed here.
- **Dec21:KL1-5 closure (2026-09-30, df5ea60f):** the rebuilt true-CG roll
  inertia artifact passed 25 engine tests and the 413-row differential.
  Kernel mutation results are unrecorded.
- **Limits/decision for Eric:** the transverse scalar is still an approximation.
  Choosing an azimuthal average (Iyy+Izz)/2 versus a full tensor/dynamics treatment
  is a separate, explicit decision. RadiusRingComponent axial-line transverse
  spread remains outside this change. Off-centre thrust moments and general
  off-centre force application/tensor coupling are still absent. Roll motion can
  change with applied roll torque or existing roll; zero initial roll and zero
  roll torque preserve the trajectory while the reported inertia can change.
  Uncanted fins alone do not establish those conditions.
- **Saved runs and guide:** `revisionInertia.ts` exports the conservative
  `affectsRollInertia(tree)` predicate for Claude's revision-history integration.
  It intentionally includes symmetric and already-correct off-axis layouts and
  ignores neither overrides nor motorless/uncanted designs. The editable guide
  source is updated; its generated module must be regenerated by Claude.

### masscalc/MassCalculation.java + rocketcomponent/RingComponent.java — an OFF-AXIS mount carries its parallel-axis ROLL inertia (code review E1, 2026-09-22)

- **Why:** an inner tube placed off the centreline on its own (`radialPosition` ≠ 0 — the
  desktop "split cluster", one tube per motor, is the everyday case) contributed NO
  transport term to roll inertia, neither for the motor in it nor for the tube itself.
  Two holes, one per half:
  - **Motor** — `MassCalculation.calculateMountData` puts the motor's CM on the mount's
    PARENT axis (`clusterLocalCM` has y = z = 0) and adds `eachMass * d²` per instance,
    but only inside `if( 1 < instanceCount )` ("more than 1 motor => motors are not at
    the centerline"). `InnerTube.getInstanceOffsets()` carries the radial shift for every
    cluster count, so a single off-axis mount's offset was right there and was skipped.
  - **Tube** — `RingComponent.getRotationalUnitInertia` is the ring's own
    `(ro² + ri²)/2` and nothing else, while `getComponentCG` puts a single tube's mass on
    the parent axis and a cluster's at the MEAN of its offsets. So a single off-axis tube
    missed `m·r²` and a cluster's tubes missed their spread about the mean — the second
    one in EVERY cluster, including the ones built with the cluster dropdown.
  Upstream 24.12 has both holes byte for byte; this is an inherited defect, not a
  regression. Found by the 19 September code review
  (`docs/testing/review-2026-09-19-engine-app-physics.md` E1), verified and measured in
  `docs/testing/response-2026-09-21a.md` §1 (roll inertia 52.7 % low, peak roll rate
  6.2 % over, apogee 1.3 % on that sitting's motor-dominated split cluster). Ruled by Eric
  in `docs/testing/issues-2026-09-22a.md`: *"fix all the issues found in the code-review"*
  — that review's E1, whose own measured omission is `2 × (m_tube + m_motor) × 0.03²`, i.e.
  both halves.
- **The measured symptom, from the goldens this entry added** (`inertia.offaxis.*`, before
  the fix): `split` (two tubes at ±30 mm) printed the SAME seven numbers as `centre` (the
  same two tubes on the axis), bit for bit, while `double` — the identical geometry built
  as one 'double' cluster — carried its motors' `2 × 0.35 × 0.03²` = 6.3e-4 kg·m². And
  `ring3`'s DRY roll inertia equalled `ring3zero`'s (the same cluster at clusterScale 0)
  to the last digit: the tubes' spread was never charged.
- **Change, `MassCalculation` (the motor half, extends the v0.088 patch):** the guard is
  gone; every instance gets `eachMass * hypot(y, z)²`. The N > 1 path runs exactly the
  expression it always ran, and a centreline mount's single offset is (0, 0, 0), so the
  added term is `eachMass * 0² = +0.0` and `clusterIr` is bit-identical by construction.
- **Change, `RingComponent` (the tube half, NEW patch — promoted from carved):**
  `getRotationalUnitInertia` returns `own + instanceSpreadUnitInertia()` — the per-unit-mass
  `Σ|d_i − ref|² / N` of the instance offsets' lateral components — and returns `own`
  UNTOUCHED when the spread is exactly 0.0 (a structural guard, not `own + 0.0`). The
  spread is 0.0 for every centering ring, bulkhead, coupler and engine block (their
  offsets are the inherited single ZERO, or a RadiusRingComponent line pattern along x
  only) and for every centreline tube.
- **The modelling choice, stated because it is one:** `ref` is the lateral point
  `getComponentCG()` ALREADY reports — (0, 0) for one instance, the mean of the offsets for
  several — and the motor half's reference is the mount's parent axis, where
  `clusterLocalCM` already sits. So both halves add ROLL inertia and nothing else: no CG
  moves, and no pitch/yaw term appears through `rebase()`. Rejected: moving a single
  tube's CG out to its offset (the `MassObject` convention). That is exact inside a pod
  set, but it also adds `m·z²` to Iyy and `m·y²` to Izz through `rebase()` — and the
  stepper uses Iyy for BOTH pitch and yaw, so a tube's pitch/yaw inertia would depend on
  which way round the body it was clocked. Outside the ruling, and not an improvement.
- **Known residuals, recorded rather than modelled:** (a) the terms are about the mount's
  PARENT axis, so a tube that is off the axis INSIDE an off-axis pod set is charged
  `m(D² + d²)` for pod offset D and tube offset d, missing the `2m·D·d` cross term —
  shared with upstream's own cluster motors in pods, and `calculateMotors` applies no
  instance ROTATION to a pod's children, so the motor half could not be exact there
  without a wider rewrite; (b) an off-axis motor's thrust still makes no moment
  (upstream's own `TODO: HIGH` on `RK4SimulationStepper.calculateThrust`); (c) the pitch
  spread of a RadiusRingComponent LINE pattern (rings strung along x) is still missing
  from Iyy — the same species on the other axis, upstream, untouched here; (d) for a
  layout whose mass centre is itself OFF the axis — a single off-axis mount is the case —
  roll inertia is taken about the BODY axis, not the axis through the true CG, so it
  overstates by `M·ȳ²` for the CG's lateral offset ȳ. It follows from the choice above to
  keep the CG on the axis, and it is zero for every symmetric layout (a split pair, every
  dropdown cluster), whose CG IS on the axis. Measured on the golden
  `inertia.offaxis.single` (M = 0.8637187376489845 kg; tube + motor 0.3595818575934489 kg
  at 30 mm, so ȳ = 12.49 mm and `M·ȳ²` = 1.3473e-4 kg·m², 7.3 % of the reported figure):
  Ixx 1.8421849153740075e-3 kg·m² against 1.70745e-3 about the CG axis, **7.9 % high** —
  where the pre-fix 1.5185612435399036e-3 was **11.1 % low**, so this entry shrank that
  design's error and flipped its sign. Not listed until the seam review of the audit's
  wave A (2026-09-22) measured it; documentation only, no code change.
- **Divergence from upstream:** YES, deliberate, in ALL THREE aerodynamic models — masscalc
  has no carrier for the model flags, exactly as the v0.088 entry above records. It makes
  the app's mass model disagree with desktop OpenRocket 24.12 on purpose for any design
  with an off-axis tube — and a cluster's tubes ARE off-axis tubes, so that is EVERY
  cluster with a non-zero spacing, the ones built with the cluster dropdown included (the
  tube half; their motors already had the term). Roll inertia is printed in All stats, so
  under Classic Extended Barrowman too those designs now show a figure desktop 24.12 does
  not. **Copy that must say so:** the user guide's "If you want the 24.12 model's own
  answers" list (How It Works: Physics & Math) names what Classic Extended Barrowman does
  NOT switch off — the fixed turbulence seed, the v0.088 override inertia, the streamlined
  protuberance — and this belongs beside the v0.088 item. The guide is release copy, not a
  kernel file, so the wording rides in this package's return (audit 2026-09-22); until it
  lands, that paragraph overstates parity for every clustered design.
- **Oracle:** the before/after `goldenJvm` diff (difftest compares JVM with TeaVM and has no
  baseline). **All 355 pre-existing lines are bit-identical** — including
  `cluster.ring3.*` and `flight.cluster.ring3`: no pre-existing golden prints a cluster's
  Ixx, and that one cluster flight is vertical, windless and uncanted, so its roll moment
  is exactly 0 and `momZ / Ixx` is 0 whatever Ixx is. The prediction in the 21 September
  verification that the tube half "moves existing cluster goldens" did not hold. Movement
  is confined to the new `inertia.offaxis.split/double/single/ring3` and
  `flight.offaxis.split.canted`; `centre` and `ring3zero` did not move. **Checked as
  arithmetic, not as "the number changed":** `split − centre` Ixx = 6.472473436682075e-4
  against `2 × (0.009581857593448866 + 0.35) × 0.03²` = 6.47247343668208e-4; the dry
  difference 1.72473436682077e-5 against `2 × 0.009581857593448866 × 0.03²`;
  `single − centre-of-one` likewise at one mount; `ring3 − ring3zero` = 3.4555816514730e-4
  against `3 (m_t + m_m) r²` with `r = 2·ro/√3`; and `split` equals `double` in Ixx
  (0.0022048313168307873) and dry Ixx to the last printed digit.
- **User-visible, measured** on the golden fixture (98 mm airframe, two 31 mm mounts at
  ±30 mm, 0.35 kg motors), through the shipped wrapper and the TeaVM artifact: loaded roll
  inertia **1.5575839731625798e-3 → 2.2048313168307873e-3 kg·m²** (the old value 29.4 %
  low), dry **1.4839964731625797e-3 → 1.5012438168307874e-3** (1.1 % low). Mass, CG and
  pitch inertia unchanged bit for bit. With 0.5° of fin cant the roll is quasi-steady (a
  steady roll rate does not depend on inertia) and max roll rate moves 7.98266 → 7.98173
  rad/s, apogee +0.0001 m; with a 0.4 s, 800 N burn per motor and 2° of cant, max roll
  rate **166.534 → 164.595 rad/s** (the old value 1.2 % over) and apogee 867.222 →
  867.203 m. The verification's own motor-dominated case is the one quoted above (52.7 %).
  **A cluster built with the dropdown moves too, by the tube half alone** (the goldens,
  before → after, same airframe): `ring3` — three 31 mm tubes touching, 3-ring, 0.35 kg
  motors — loaded roll inertia 1.9329567027852556e-3 → 1.94216486793256e-3 kg·m²
  (+0.48 %), dry 1.4862254527852556e-3 → 1.49543361793256e-3 (+0.62 %); `double` at
  ±30 mm, loaded 2.1875839731625795e-3 → 2.2048313168307873e-3 (+0.79 %), dry +1.16 %.
  Small, because a paper tube is light against its motor, but no longer bit-identical to
  desktop for any spaced cluster.
- **Goldens:** `offAxisInertiaScenarios()`, appended at the END of the roster (difftest
  compares by line index). Differential **355 → 362 lines**, JVM↔TeaVM clean (235
  bit-identical, 127 within the existing tolerances).
- **Behavioural guards:** `packages/engine/src/rollInertia.test.ts`, 6 tests — the split's
  loaded and dry increments as parallel-axis arithmetic on masses the kernel reports, the
  split equal to the double cluster, the single asymmetric mount, the 3-ring cluster's
  tube spread, a centreline design pinned to its pre-fix values with `toBe`, and the split
  and double FLYING identically with canted fins. Five of the six fail against the pre-fix
  artifact; the centreline pin passes on both, which is its job.
- **Artifact:** `packages/engine/vendor/orkengine.mjs` 2,743,381 → 2,751,636 bytes, md5
  `bef15ae395e45b0d271946d3234082fa` → `dec183bb5dd8d3cae8a0e857e97377a1`.
  `instanceSpreadUnitInertia` 0 → 2 in the artifact (TeaVM links it only if something calls
  it, so the count is the proof the tube half is really in). The Gradle log said
  `teavmClasses UP-TO-DATE` while `compileJava` recompiled — the grep, not the log, is the
  evidence.
- **Upstreamable:** yes, both halves — an upstream arithmetic bug, confined to one guard and
  one accessor.

### simulation/RK4SimulationStepper.java — pressure thrust is charged once per stage INSTANCE, as the drag half does (on a one-base stage always; on every stage since kernel pass 2) (code review E2, 2026-09-22)

- **Why:** `calculatePressureThrust` (feature #5 above) de-duplicated its term by
  `stage.getStageNumber()` and stopped there. That is ONE number for a whole
  `ParallelStage`, so N strap-ons collected one nozzle's worth of pressure thrust while
  `MotorClusterState` flew N curves (`motorCount = mount.getComponentLocations().length`) and
  the power-on base-drag half removed N nozzle areas (`BarrowmanCalculator.calculateBaseCD`,
  `total += instanceCount * cd`). Found by the 19 September code review
  (`docs/testing/review-2026-09-19-engine-app-physics.md` E2): through the raw API at ~86 kPa,
  two instances of a 32 N motor behind a 10 mm exit flew 65.203822 N where per-instance
  accounting gives 66.407645 N. v0.136 made that input THROW in `OrkRocket.buildTree`
  (`assertNoAssemblyNozzle`) rather than fly it short; this entry is the arithmetic that lets
  the throw go. Ruled in `docs/testing/issues-2026-09-22a.md` with the rest of the review.
- **The definition, stated because the feature #5 bullet said it had to be ruled first:**
  per INSTANCE — on a parallel stage the field is ONE strap-on's equivalent exit. That is what
  it already meant to the drag half, so choosing it changes one half, not both; the other
  reading (the assembly's total) would have meant rewriting the drag half's per-component
  subtraction. The app has no nozzle field on a parallel stage yet (`FIELDS.parallelstage`
  carries none; `applyStageNozzles` writes top-level stages), so no user file carries either
  reading today.
- **Change:** after the stage-number de-dup, the credited stage's term is multiplied by
  `stage.getComponentLocations().length` — the accessor `MotorClusterState` reads on the
  MOUNT for `motorCount`, here read on the stage, so an enclosing assembly's multiplicity
  counts the way the motors' curve thrust counts it. The multiply is STRUCTURAL: skipped when
  the count is 1, which it always is for a serial stage (its parent is the `Rocket`), so every
  path the app can reach runs exactly the arithmetic it ran before. `orkEngine.ts`: the guard
  is now `assertNoPodSetNozzle` — a `podset` is still refused (it is not an `AxialStage`,
  `ComponentFactory` never hands it the field, and its pods burn as part of the enclosing
  stage, so the value would be dropped without a word); a `parallelstage` is accepted.
- **Divergence from upstream:** none new — pressure thrust is a feature patch that upstream
  does not have; gated, as before, to Rogers Kbf / Supersonic.
- **Oracle:** the before/after `goldenJvm` diff. Goldens `flight.pthrust.para1..3`
  (`parallelPressureThrustScenarios()`, appended at the end: a motorless core with N = 1, 2, 3
  strap-ons, each a 32 N plateau motor behind a 10 mm exit, Kbf, the 1,400 m / 303.15 K /
  86,000 Pa pad, cut at 3 s). **367 of 377 lines bit-identical** — every pre-existing line and
  all five `para1` lines (the N = 1 path takes no multiply). Movement is confined to `para2` and
  `para3`, and it checks as arithmetic: `para2.sample.5` reads P = 86015.92597998893 Pa and
  thrust 66.40474372372645 N, which is `2 × 32 + 2 × (π × 0.005²) × (101325 − P)` to the last
  digit; before the fix the same row read 65.20237145593025 N, `64 +` ONE term. Altitude at the
  3 s cut: `para2` 234.335 → 237.920 m, `para3` 264.015 → 278.388 m. Differential 362 → 377
  lines, JVM↔TeaVM clean (250 bit-identical, 127 within tolerance).
- **User-visible:** none today. No app path puts a nozzle exit on a parallel stage (above), so
  the only way to reach the old or the new arithmetic is the raw engine API, where the old one
  now cannot be reached at all. When the queued parallel-stage nozzle field lands, it gets the
  per-instance reading both halves share.
- **Residual found while doing this — FIXED the same day (kernel pass 2, audit 2026-09-22):**
  the drag half subtracted the nozzle area from EVERY base in the stage, pods included (a
  pod's `getStage()` is the enclosing stage), so a stage with more than one base per instance
  recovered more than one area while this half charged exactly one — measured at M0.3 (a 58 mm
  airframe, radius 29 mm, 20 mm exit, two 24 mm pods) as 0.046980 against one area's 0.015660,
  exactly three. The credit now lands on the stage's aft-most base only; entry, goldens and
  measurements under "Correctness fixes", *the power-on nozzle credit lands on the stage's
  aft-most base*, the next entry. (This bullet was the only record of the defect until then —
  it had reached neither the board nor `open-items.md`, which the fixing package could not
  write either; its return hands the closure over for filing.)
- **Behavioural guard:** `packages/engine/src/pressureThrust.test.ts`, *"credits a parallel
  stage one nozzle area per strap-on"* — for N = 1, 2, 3, every plateau row bit-exact against
  `N × 32 + N × term` and, for N > 1, NOT equal to the pre-fix `N × 32 + term`. It fails
  against the pre-fix artifact (65.20240478887837 read where 66.40480957775674 is due) and
  passes after. *"still refuses a nozzle exit diameter on a pod set"* keeps the other half of
  the v0.136 guard pinned.
- **Artifact:** `packages/engine/vendor/orkengine.mjs` 2,751,636 → 2,755,268 bytes (the harness
  scenario is most of it), md5 `dec183bb5dd8d3cae8a0e857e97377a1` →
  `dafd535038530da83eacef3083d33f19`. `getComponentLocations` 13 → 14 occurrences — the new
  call site in `calculatePressureThrust`, which is the proof the change is in the build.
- **Upstreamable:** n/a — upstream has no pressure-thrust term.

### aerodynamics/BarrowmanCalculator.java — the power-on nozzle credit lands on the stage's aft-most base, once per stage INSTANCE (kernel pass 2, audit 2026-09-22)

- **Why:** feature #2's `calculateBaseCD` subtracted the stage's equivalent nozzle-exit area
  from EVERY `SymmetricComponent` base whose `getStage()` was the thrusting stage. Two kinds
  of base were over-credited: a POD's tube (a pod's components are children of their
  `PodSet`, but their stage is the enclosing one) and a STEP-DOWN part way along the stage's
  own line (a wide tube straight onto a narrower one, no transition). So a stage with k bases
  per instance recovered k nozzle areas — clamped at each base's own area — while the
  pressure-thrust half charged exactly one per stage instance (E2, the entry above). Found
  while doing E2, recorded there as a residual, verified twice on 2026-09-22 and confirmed at
  `3918947` by a failing test before this change: through the shipped wrapper at M0.3, Rogers
  Kbf, a 29 mm airframe (radius 14.5 mm) with a 20 mm exit, the reduction was
  **0.18791914387633768 with two 24 mm pods against 0.06263971462544587 without — 3.000
  areas** — and a 40 mm tube stepping onto a 29 mm one recovered **0.06585, two areas**. The
  field is defined app-side as the stage's single equivalent exit (areas summed), so one area
  per stage instance is the accounting both halves are meant to share.
- **Change:** one more conjunct on the credit — `&& isStageAftBase(s, stage)`, evaluated LAST,
  after the model gate, the nozzle and the thrusting flag — and a private static
  `isStageAftBase` appended after `calculateBaseCD`: true only for the LAST `SymmetricComponent`
  child of the stage itself. A pod's parts are children of their `PodSet`, so they never
  qualify; an earlier part of the stage's line never qualifies, so a step keeps its whole
  base. The stage's children are its body line in axial order (`AxialStage` and
  `ParallelStage` accept `BodyComponent`s only, and in this kernel every `BodyComponent` is a
  `SymmetricComponent`) — the same child order `getNextSymmetricComponent` reads to decide that
  a base exists at all. `total += instanceCount * cd` is untouched, so the one credited base
  still scales by the stage's instance count and an N-strap-on `ParallelStage` recovers N
  areas, exactly as E2 made the pressure-thrust half charge them. If the stage's last
  component is not a base (a sustainer onto an equally wide interstage, or flush on the stage
  below), the stage gets no credit anywhere, a step earlier in its line included — correct, the
  exhaust has no base of that stage to pressurize.
- **Scope, structurally:** the new conjunct runs only when the old credit would have been
  taken, so Classic Extended Barrowman (the gate), every design without a nozzle and every
  coasting step execute nothing new, and a stage whose one base IS its last component — the
  whole corpus bar the three shapes below — takes the identical branch with identical
  arithmetic.
- **Who moves — the wording a CHANGELOG needs (corrected in review, 2026-09-23; "pods or a
  step" alone understated it):** under Rogers Kbf / Supersonic / Auto, a stage with a nozzle
  exit set AND a base anywhere other than its aft-most component. (a) **Pods** on the stage:
  each pod's base had taken an area of its own. (b) **A step-down** part way along the stage's
  own line, no transition: the step had taken one. (c) **A step on a stage that sits flush on
  the stage below:** that stage's ONE base is the step, and it now takes NOTHING — its motors
  fire into the stage below, not through the step. (a) and (b) lose the credit they had on top
  of the aft base's; (c) loses its whole credit. (c) shows only while the stage below is
  attached: always in the Drag panel's power-on curve (`getDragSweep` marks every stage
  thrusting with every stage active), in flight only when a stage burns before the stage below
  separates. Measured through the raw bridge at M0.3, Kbf — a sustainer of nose, 40 mm tube and
  29 mm tube with a 20 mm exit, on a flush 29 mm finned booster: power-on base CD 0.098775 →
  0.1317 (one area → none), found by the fix's adversarial review. Every mover gains base drag;
  none loses any.
- **Divergence from upstream:** none new — feature #2 is ours, gated to Rogers Kbf /
  Supersonic / Auto as before. The comment in `RK4SimulationStepper.calculatePressureThrust`'s
  javadoc that said the drag half subtracts "from each aft base" is corrected in the same
  commit (comment only: the stepper's bytecode, and its part of the artifact, are unchanged).
- **Oracle:** the before/after `goldenJvm` diff. Goldens `podNozzleBaseDragScenarios()`,
  appended at the END (difftest compares by line index): `podnozzle.{bare,pods,step,pods.ss}.*`
  (mach, offBase, onBase, offTotal, onTotal at M0.3/0.9/1.5 through `getDragSweep`) and
  `flight.podnozzle.{pods.kbf,pods.classic,podmotors.kbf}`. The scenario was added FIRST and
  run on the unfixed kernel, then the fix: **all 380 pre-existing lines bit-identical, and 384
  of 395 overall** — `podnozzle.bare.*` (one base: must not move) and
  `flight.podnozzle.pods.classic` (the model-gate leak detector) are among the unmoved.
  Movement is confined to the 11 `pods`/`step`/`pods.ss`/`pods.kbf`/`podmotors.kbf` lines.
- **Checked as arithmetic, not as "the number changed":** `pods` at M0.3 now reduces base CD by
  0.31210237812128416 − 0.24946266349583826 = 0.0626397146254459, against `bare`'s
  0.06263971462544587 and `0.1317 × (10/14.5)²` = 0.06263971462544589 (last-place rounding);
  before, the same row read 0.12418323424494648 on, a reduction of 0.18791914387633768 =
  3.000000000000001 × `bare`'s. The pods' power-OFF base drag is untouched: `pods` − `bare`
  power-off = 0.18040237812128418 = `2 × 0.1317 × (12/14.5)²`. `step` at M0.3: 0.1317 −
  0.098775 = 0.032925 = `0.1317 × (10/20)²` on its 40 mm reference (before: 0.06585, two
  areas); at M1.5, 0.16666666666666669 − 0.125 = one area of `0.25/1.5`. Differential **380 →
  395 lines**, JVM↔TeaVM clean (265 bit-identical, 130 within tolerance).
- **User-visible, measured** through the app's own importer, motor matcher, nozzle database
  and tree translator on both artifacts (`vite-node`, scratch driver): **LEM-IV** (Eric's own
  design, `docs/User files/LEM-IV.ork` — two 25.4 mm pods on the fin can, whose 5.07 cm² bases
  are each smaller than the exit and so were zeroed outright), with the M1500G its flown
  configuration names and that motor's published 1.875 in exit applied to its stage as the
  nozzle-follow rule applies it: **Rogers Kbf apogee 3924.038 → 3894.020 m (−30.0 m,
  −0.76 %)**, max velocity 453.730 → 450.231 m/s; **Supersonic 3783.646 → 3760.178 m
  (−23.5 m, −0.62 %)**. The file's default configuration (HP-K535W, 1.25 in exit): −0.38 %
  under both. The same flights with no nozzle are bit-identical on both artifacts (3823.480 /
  3704.954 m) — the way back is unchanged. The whole nozzle model's effect on LEM-IV's M1500G
  flight falls from +2.63 % to +1.84 % of apogee (Kbf). Golden fixture: `pods.kbf` 359.368 →
  354.145 m (−1.45 %), `podmotors.kbf` 541.833 → 537.388 m (−0.82 %). Every mover LOSES
  apogee: the old kernel shed base drag the pods never lost.
- **Every tester file, scanned (review fix-up, 2026-09-23):** all 31 `.ork` files under
  `docs/User files`, a 20 mm exit put on each stage in turn, power-on base CD at M0.3 under Kbf
  through the app's importer on both artifacts. Four files move: the three LEM-IV copies (pods)
  and **`TRF RASAero Files/Wildman Mach 2 this one.ork`** — shape (b): a single-stage minimum-
  diameter design whose 56.5 mm airframe meets a boattail the file gives an explicit 55.4 mm
  fore diameter, a 0.96 cm² step the old kernel credited a whole exit against and so zeroed.
  Measured the LEM-IV way, with each motor's published 1.25 in exit: the file's default
  configuration **K805G, Kbf 5024.910 → 5016.904 m (−0.16 %), Supersonic 4824.915 → 4817.597 m
  (−0.15 %)**; L1000 −0.26 % under both; K250W, a long low-thrust burn and the largest mover
  of the three configurations measured (of 41), **Kbf 8756.892 → 8699.200 m (−0.66 %),
  Supersonic 8265.735 → 8215.166 m (−0.61 %)**.
  No-nozzle flights bit-identical on both artifacts. **No tester file has shape (c):** every
  upper stage in the seven multi-stage files sits flush with no step and is credited nothing,
  before and after.
- **Known residual, recorded rather than modelled:** the clamp `max(0, area − nozzleArea)` now
  applies to one base, so a stage whose motors sit ONLY in pods, on a core whose own aft base
  is smaller than the summed equivalent exit (a core tapering to a point, say), is credited
  less than one area in the drag half while the pressure-thrust half still charges the full
  one. Crediting the remainder onto the pods' bases would mean knowing which mounts burn
  through which base — the kernel's thrusting flag is per stage, not per mount. Before this
  fix the same design was over-credited by up to one area per pod, so the error shrank and
  changed sign; no tester file has the shape (LEM-IV's motor is in the core).
- **Behavioural guards:** `packages/engine/src/nozzleBaseDrag.test.ts`, 5 tests — the pod
  design's reduction equals the podless design's and one area, under Kbf and Supersonic, at
  M0.3 and M0.9, with the pods' power-off base drag pinned; the stepped airframe credited once;
  a stepped sustainer flush on its booster credited NOTHING for its own nozzle (`on === off`)
  and exactly one area when the booster carries one; a parallel stage still credited N areas
  for N strap-ons; and Classic inert (`on === off`) on all three single-stage designs, plus the
  pod design with no nozzle under Kbf. The first three fail against the pre-fix artifact
  (0.18791914387633768, 0.06585 and 0.098775 read where one area, one area and none are due);
  the last two pass on both, which is their job.
- **Artifact:** `packages/engine/vendor/orkengine.mjs` 2,759,604 → 2,766,975 bytes (the golden
  scenario is most of it), md5 `5f8d53e985b754d457b1710343f8a300` →
  `e04d4a5aa19e3ee46bf4c8545cc4baae`. `isStageAftBase` 0 → 2 occurrences (the definition and
  the call inside the nozzle branch) — the grep, not Gradle's `UP-TO-DATE`, is the evidence.
  The HEAD artifact was first rebuilt from HEAD source and reproduced byte-for-byte, so the
  before side of every measurement above is the kernel users have.
- **Upstreamable:** n/a — upstream has no nozzle-exit model.

### aerodynamics/BarrowmanCalculator.java — pods-only nozzle budget on motor-carrying pod bases (2026-09-30; build verification pending)

- **Ruling/scope:** CODEX-GO.md approves the pods-only aggregate model. One stage-instance
  equivalent exit budget is distributed over the terminal exposed bases of the pod lines
  carrying that stage's motors. This closes the small/pointed-core residual recorded in
  the 2026-09-22 entry above; it does not introduce per-mount plume physics.
- **Implementation:** `podsOnlyNozzleCredits` runs lazily after the existing non-Classic,
  positive-nozzle and stage-thrusting gates. Loaded mounts from the selected flight
  configuration decide ownership; an empty core mount is ignored when pod motors are
  loaded. If this stage has no installed motors, the static power-on preview uses its
  declared active mounts. With no mount layout, or a core/mixed loadout, the existing
  `isStageAftBase` path remains. A mount's nearest PodSet identifies its body line;
  ownership never crosses an AxialStage/ParallelStage. Decorative and unloaded pod
  lines, intermediate steps and the motorless core cannot spend a pods-only budget.
- **Geometry/accounting:** `B_j = pi (r_aft^2 - r_next^2)` when positive, using the same
  active-next and zero-length-disk rules as the base loop. Let `n_j` be the base's active
  instance count divided by the owning stage's structural instance count, and
  `S = sum(n_j B_j)`. Each base gets `B_j min(1, Ae/S)` for positive S, zero otherwise.
  The original final instance multiplication yields `min(Ae,S)` per stage instance.
  Allocation includes overridden bases geometrically, before the original CD-override
  suppression; an overridden base's unused share cannot spill onto another body.
  Force-map reporting and `lastBodyBaseCD` remain in the existing loop.
- **Unchanged:** pressure-thrust arithmetic, boattail/wave formulas, Classic and coast
  gates, zero-nozzle paths, and ordinary core/mixed allocation. The stepper's javadoc
  alone now explains the pods-only destination and that the base-area cap does not cap
  pressure thrust. New Java lines/comments are ASCII; carved copies were generated
  only with `node engine-java/scripts/carve.mjs`, not hand-edited.
- **Who can move after rebuilding:** pods-only stages under Rogers Kbf, Auto or
  Supersonic with a positive nozzle while thrusting. Small-core designs can recover
  missing drag credit, but the boundary is not confined to pointed cores: moving the
  destination/cap from the core to eligible pod bases can also reduce available credit.
  No flight/apogee direction or percentage is claimed. No corpus was run.
- **Tests/oracles:** `packages/engine/src/nozzleBaseDrag.test.ts` adds nine tests for
  pointed/small cores, unequal bases, aggregate cap, decorative pods/steps, overridden
  shares, per-instance normalization on repeated strap-ons, loaded versus declared
  mount selection, mixed/core fallback, nested stages, zero-length disks, Classic/OFF,
  and no-layout fallback. Expectations derive from geometry and `0.12 + 0.13 M^2`,
  with 1e-12 decimal-place CD comparisons (Vitest absolute threshold 5e-13).
  Freeform fins use rounded and airfoil cross-sections. `pressureThrust.test.ts` adds
  clustered strap-on and pods-only-over-cap flights, deriving thrust from the plateau
  curve and each row's measured pressure, tolerance 5e-10 N. GoldenMain appends four
  `podsonly.*` rows (pointed, finite core, capped unequal pods, installed pod motor)
  after all prior scenario calls; these new rows have NOT been compiled/run.
- **Actual verification, Node v24.19.0:** carve exit 0; patch/carved byte equality
  confirmed. The authorized `JAVA_HOME=C:/Users/peltz/.online-openrocket/jdk-17.0.20+8
  npm run engine:js` attempt exited 1 before compilation: Gradle could not create
  `C:\.gradle\wrapper\dists\gradle-8.12.1-bin\...\gradle-8.12.1-bin.zip.lck`.
  No retry/workaround was attempted, per GO. The vendor artifact is unchanged.
  Against that OLD artifact, the final two-file engine run exits 1: 18 passed,
  eight new pods-only drag tests failed at the expected old allocation; all 12
  pressure-thrust tests pass. This is regression sensitivity, NOT validation of
  the new Java implementation. No successful rebuilt-artifact test, before/after
  golden measurement, JVM/TeaVM differential, or Java mutation run is claimed.
- **Remaining gate/mutations:** Claude must rebuild/copy, clear the app Vite cache,
  verify `podsOnlyNozzleCredits` in the shipped artifact, run both engine test files
  and `node engine-java/scripts/difftest.mjs`, and compare before/after JVM goldens.
  Rebuild for each mutation: restore core-only allocation; give every pod a full exit;
  remove the aggregate cap/nonnegative clamp; include decorative or intermediate bases;
  remove per-stage-instance normalization; include overridden bases' shares in other
  bodies; use declared mounts despite loaded motors; treat an empty core mount as
  loaded; cross stage ownership; remove the no-layout fallback; remove model/thrusting/
  positive-exit gates; change disk/active-next geometry; cap or double-count pressure
  thrust. Restore and rebuild the fixed artifact afterward. See CODEX-REPORT.md for
  the exact command list, mutation-to-test mapping and remaining coverage limits.
- **Limits:** a scalar stage exit cannot recover separate exit areas for unequal pod
  motors. Stage-level thrusting still spends the whole budget when the first owned
  motor lights; staggered ignition/per-mount plume allocation remain outside this fix.
  A separate inactive-following-component scenario still needs a harness with stage
  activation control; the helper deliberately mirrors the existing active-next rule.

### aerodynamics/BarrowmanCalculator.java - Fix 1: stage-less active components (2026-09-30)

- **Supersedes the artifact status above:** the orchestrator rebuilt the initial
  pods-only implementation before this follow-up. That artifact throws in 13 of
  14 nozzle-base-drag tests; all 12 pressure-thrust tests pass. This is a real
  regression in the new allocation, not an old-artifact numerical mismatch.
- **Cause:** the declared-mount fallback called `c.getStage()` before checking
  `c instanceof MotorMount`. The active instance map includes Rocket: its stage
  number is -1, which FlightConfiguration considers active, but its ancestry has
  no AxialStage and `getStage()` throws. The same throwing API was used for
  installed mounts and the base's nozzle owner.
- **Fix:** the private `nozzleStage` parent walk returns the nearest AxialStage
  (including ParallelStage), or null for a root/unowned component. All three
  nozzle ownership lookups use it; the fallback filters declared motor mounts
  first. No exception is swallowed, no stage is guessed, and no allocation,
  pressure-thrust, core/mixed fallback or exposed-base arithmetic was changed.
  Patches were applied through carve; no carved source was hand-edited.
- **Actual Fix 1 checks:** carve exit 0. With the approved worktree-local
  GRADLE_USER_HOME and portable JDK 17, Java compilation completed, but
  `npm run engine:js` exited 1 with `java.nio.file.AccessDeniedException` at
  `C:\git\oor-wt\nozzle\engine-java\build\reports\problems\problems-report.html`.
  No retry/workaround was attempted. The vendor artifact still contains the
  throwing lookup and lacks `BarrowmanCalculator_nozzleStage`. The two-file
  engine run exits 1: 13 failed / 13 passed, all failures the reported exception.
  This confirms the pre-fix regression only; the fixed runtime is unverified.
  `gradlew.bat -p engine-java --stop` with the same environment exited 0 and
  reported `1 Daemon stopped`.
- **Remaining gate:** rebuild and verify both helper symbols, clear the app Vite
  cache, rerun the two engine files and difftest without changing tolerances.
  Rebuild a mutation restoring the unsafe fallback condition and require the
  core/pod/step/flush/parallel tests to fail. Also exercise the ownership helper
  on a Rocket, detached mount, null, attached mount and nested ParallelStage;
  mutate its null result/nearest-stage stop. Run the preceding entry's allocation
  and pressure mutations on rebuilt artifacts. No Java mutation or differential
  pass was possible in this sandbox; CODEX-REPORT.md's Fix 1 section details it.

### aerodynamics/BarrowmanCalculator.java - Fix 2: installed motors in static sweeps (2026-09-30)

- **Cause:** buildRocket selects the same fcid that applyMotor stores on mounts,
  and getDragSweep uses that selected FlightConfiguration. The IDs were correct.
  BodyTube/InnerTube.setMotorConfig stores the new MotorConfiguration without a
  component-change event; FlightConfiguration.getActiveMotors returns its cached
  list. A static sweep directly after setMotorById could therefore see no cached
  motors and incorrectly use every declared mount, including empty core/pod mounts.
- **Fix:** inside the existing lazy nozzle allocation, walk the active instance
  map, filter declared MotorMounts by nearest owning stage, and read each mount's
  getMotorConfig(configuration.getFlightConfigurationID()). Nonempty records form
  the installed list; only an empty installed list uses the declared layout.
  This works without mutating configuration state or refreshing global caches in
  an aerodynamic calculation. Area/override/instance arithmetic, API setters,
  pressure thrust, model gates and all existing test expectations are unchanged.
- **Verification:** with the approved local Gradle home and portable JDK 17,
  carve and the kernel build/copy succeeded. The shipped helper contains the
  direct per-fcid lookup. All 26 tests in nozzleBaseDrag.test.ts and
  pressureThrust.test.ts pass, including both previously failing installed-motor
  cases and all four legacy regressions. Existing tolerances were not changed.
  Differential summary: `differential ok: 404 lines (269 bit-identical, 135 within
  tolerance - JS Math ULP noise; flight.* lines 1e-9 rel/1e-12 abs, others 1e-13 rel)`.
  This supersedes the preceding build-blocked status, not its historical results.
- **Mutation evidence:** rebuilt artifacts restoring the cached lookup, using
  the default instead of selected fcid, or accepting empty records each reproduce
  both installed-motor failures. In total, 18 mutations were rejected by the
  unchanged base-drag tests, including the unsafe-root lookup, stage ownership,
  preview/legacy fallbacks, area sharing/cap, instance divisor, override shares,
  intermediate bases, disk geometry, Classic/thrusting gates and core-only path.
  All 36 mutation/restoration builds exited 0; every mutation was restored and
  rebuilt. The final two-file engine run exits 0, all 26 tests pass. The daemon
  was stopped (exit 0, one daemon). Patch/carved and generated/vendor byte equality
  passed. Exact mutation counts, commands and remaining limits are recorded in
  CODEX-REPORT.md, Fix 2. These checks do not replace an accepted-baseline JVM
  golden comparison, corpus validation or the orchestrator's integration gate.

### aerodynamics/barrowman/RocketComponentCalc.java (NEW patch) + FinSetCalc.java + TubeFinSetCalc.java (NEW patch) - bounded fin CP at low aspect ratio (OpenRocket #3196 / PR #3262, superseding #3235; 2026-10-08)

- **Ruling:** Eric, 2026-10-08, decision 70 - apply the upstream aerodynamic fixes in ALL models,
  Classic included. No flag and no Classic-parity exception. `calculateCPPos` was never model-gated, so
  Classic, Kbf, Supersonic and Hybrid (through its two endpoint calculators) all take the change.
  Plan: `docs/research/or-issues-sweep-2026-10-07/BUG-PLAN.md` sections 12 and 24; worktree plan
  `.claude/aero-plan.md`.
- **Defects:** (1) above Mach 2 the fin CP fraction along the MAC is `(AR*beta - 0.67)/(2*AR*beta - 1)`,
  which has a POLE at AR*beta = 0.5 (NACA 1307 eq. 63 holds only for AR*beta > 1). A fin with
  AR < 0.289 crosses it above Mach 2: measured on a 3-fin AR 0.2 rectangle on a 25 mm body, whole-rocket
  CP read 4,078 mm on a 400 mm rocket at M2.69 (Classic). (2) Between Mach 0.5 and 2 a fifth-order
  polynomial with Mathematica coefficients rounded to six figures and the common denominator
  `(1 - 3.4641*AR)^2` - singular at AR 0.2887 (AR 0.29: CP fraction -2.0 at M0.51) and forward-moving
  for low/intermediate AR (AR 0.6). (3) #3235: TubeFinSetCalc in 24.12 allocates the same polynomial
  but never fills it, so a tube fin's CP between M0.5 and M2 sat at the tube's LEADING EDGE (fraction 0).
- **Change:** upstream PR #3262 ported, merged onto OUR files. RocketComponentCalc gains upstream's
  block verbatim (`SUBSONIC_CP_POS`, `supersonicCPPos` - quarter chord below AR*beta 0.84, a cubic Hermite
  bridge to the source formula at AR*beta = 1, the source formula above; `transonicCPPos` - the same
  quintic computed from exact endpoint constraints, and above slope ratio 5/3 a monotone continuation
  `0.25 + delta * B(t)^(k/(5/3))`). FinSetCalc (our feature patch) loses `poly`, the constructor's
  `calculatePoly()` call and `calculatePoly()` itself; its `calculateCPPos` calls the two helpers.
  Nothing else in FinSetCalc moved - the Kbf root-quarter-chord carryover, the NACA-1307 split, the
  ssaero scale, cross-section/airfoil drag and `calculateAfterbodyFactor` are untouched (the last is a
  separate known defect, docs/research/supersonic-cp-2026-10-08/REPORT.md, deliberately out of scope).
  TubeFinSetCalc (new patch, upstream 24.12 + #3262's hunks) does the same; #3235's `calculatePoly()`
  call is NOT taken - #3262 deletes the polynomial it would fill.
- **Limit (upstream's own, kept):** the low-AR quarter-chord fallback and bridge are a bounded continuity
  device, not a measured low-aspect-ratio CP; they remove the singularity, not the model gap.
- **Behavioural guard:** `packages/engine/src/lowArFinCP.test.ts` (9 tests, through the shipped bridge,
  fin CP isolated exactly by subtracting the same rocket without fins): AR 0.2 through the old pole
  (finite, aft-moving, < 1 % chord per 0.01 Mach, quarter chord at M4, source branch at M5.2); AR 0.29 and
  AR 0.6 transonic; Classic equals the regularised curve at AR 0.2/0.35/0.6/2.5 (1e-9, a TS transcription,
  no kernel float literals); continuity at M0.5 and M2; tube fins AR 0.2 and AR 1 in all four models;
  rounded and airfoil low-AR freeform fins in all four models.
  **Fail-on-old:** against the pre-change artifact all 9 fail (vitest exit 1). **Mutations** (each a rebuilt
  artifact, exit 1): tube-fin patch removed -> the 2 tube tests fail, the 7 others pass; low-AR bridge
  bypassed (`supersonicCPPos` returns the source formula) -> 7 fail; monotone continuation bypassed (always
  the quintic) -> the AR 0.6 test fails. Restored artifact md5 identical to the pre-mutation build.
- **Artifact:** md5 `270fc0d6e7cd46afc4ec5e7e24e13f9d` -> `c72255847906eaecc4cefe08e5ad2316`;
  `transonicCPPos` 0 -> 3, `supersonicCPPos` 0 -> 4, `sourceSupersonicCPGradient` 0 -> 4,
  `calculatePoly` 2 -> 0 occurrences.
- **Goldens (JVM before/after `goldenJvm`, 421 lines):** 32 lines move, all fin-CP consumers on ordinary-AR
  fins: 16 `aero.cp` + 12 `aero.forces` (M0.8-1.5, CP x by at most 4.9e-8 m - the six-figure coefficient
  rounding, nothing else), `rogerskbf.0.8`, `ssaero.1.2`, and two flights by ULP-chaos
  (`flight.offaxis.split.canted` max speed 323.576 -> 323.617 m/s, 1.3e-4 rel, apogee +1.3e-5 m;
  `flight.podnozzle.podmotors.kbf` apogee 1.2e-11 m). Lines at M <= 0.5 and at M >= 2 with AR*beta >= 1 are
  bit-identical. Differential: `differential ok: 421 lines (283 bit-identical, 138 within tolerance)`.
- **Validation harness (`validation/score.mjs`, all four models, old vs new artifact):** gate points
  unchanged - Classic 13/191, Kbf 21/191, Supersonic 77/191, Hybrid 73/191; 4-5 rows per model move in the
  fourth decimal of %L (e.g. 70.9611 -> 70.9612).
- **Measured design-level change (whole-rocket CP x, 400 mm rocket, 25 mm body, Classic):** 6 tube fins
  AR 1: M0.8 344.9 -> 358.9 mm, M1.0 344.9 -> 360.7, M1.5 344.9 -> 364.3 (+14 to +19 mm, 0.6-0.8 cal, aft);
  6 tube fins AR 0.4: M0.8-1.99 327.1 -> 338.6 mm (+11.6 mm); 3 rectangular fins AR 0.2: M2.69
  4,077.6 -> 177.5 mm, M2.5 245.2 -> 184.0, M1.5 253.3 -> 238.5; an ordinary trapezoid (50/30/20/30 mm):
  unchanged to 1 um at every Mach sampled. Aft CP = more displayed margin for tube-fin designs between
  M0.5 and M2, where the old kernel UNDERSTATED it.

### aerodynamics/barrowman/FinSetCalc.java + aerodynamics/BarrowmanCalculator.java - transonic CNa lower-endpoint slope (OpenRocket PR #3236) and body-friction fineness on the DIAMETER (OpenRocket PR #3237; 2026-10-08)

- **Ruling:** Eric, 2026-10-08, decision 70 (as the #3262 entry above): ALL models, Classic included, no
  flag. Neither line was model-gated, so Classic, Kbf, Supersonic and Hybrid (both endpoint calculators)
  take both changes. Plan: `BUG-PLAN.md` sections 22 and 23.
- **#3236 defect:** `calculateFinCNa1` bridges M0.9-1.5 with a quartic `PolyInterpolator` (value and
  slope at both ends, zero curvature at 0.9). The lower slope `subD` - d(CNa)/dM of the subsonic formula
  at M0.9 - was written with the QUERIED `mach` in place of `CNA_SUBSONIC`, so the endpoint data moved
  with every query and the curve was not the interpolant (its value/slope at 0.9 and 1.5 happened to
  survive, because the slope's basis function vanishes at both ends; only the interior was wrong).
  **Change:** `2 * mach * Math.PI` -> `2 * CNA_SUBSONIC * Math.PI` (TeaVM folds it to
  `5.654866776461628`). Nothing else in FinSetCalc moved.
- **#3237 defect:** the body skin-friction wetted-area correction `1 + 1/(2 fB)` (technical documentation
  eq. 3.85) took fB = length / max RADIUS; the equation's fB is length / max DIAMETER, so the correction
  term was halved (L/D 10: 1.025 where 1.05 is right; body friction +2.4 %, NOT total CD). **Change:**
  upstream's `static calculateBodyFrictionCorrection(bodyLength, maxRadius)` added to our monolithic
  BarrowmanCalculator (upstream has split it into BarrowmanDragCalculator); `calculateFrictionCD` calls it
  with the same `maxX - minX + 0.0001` length. `maxR = 0` still gives correction 1. The per-component
  forceMap correction, `lastBodyFrictionCD` (the body-ratio override reference) and the return value all
  use the one `correction`, so every drag breakdown still sums; fins and appendages stay outside it.
- **Known defect left in place (BUG-PLAN 23, its own item):** with `supersonicAero` the bridge's upper
  slope is `sscale * dK1/dM`; it omits `d(ssaeroScale)/dM * K1` (ssaeroScale depends on Mach through beta
  above its 0.25 floor). Measured on the new kernel (fin CNa slope at M1.5 from the supersonic side vs the
  coded `superD`): rectangle AR 1.6 -38.8 %, a 3FNC-like trapezoid -28.8 %, AR 0.8 -127 % (sign flips),
  AR 3.2 -16.2 %; refitting the quartic with the true slope would move the Supersonic/Hybrid fin CNa in
  the bridge by up to 2.7 % (AR 1.6), 1.9 %, 9.4 % (AR 0.8) and 1.0 % around M1.35. Classic/Kbf's upper
  slope is the analytic `-2M/beta^3` of K1 while their supersonic side is the 0.1-Mach K1 grid's secant
  (upstream behaviour, not touched). Not fixed here: it needs its own ruling, change and test.
- **Behavioural guards:** `packages/engine/src/transonicFinCNa.test.ts` (8 tests): the M0.9 slope equals
  the analytic `0.9 k^2/(sq(1+sq))` ratio for three rectangles (finite-difference check of the endpoint);
  every interior Mach 0.92-1.48 lies on the ONE quartic the endpoint data define (rect at three spans in
  Classic/Kbf/Supersonic; rounded and airfoil freeform fins in Classic/Kbf/Supersonic; Hybrid = the
  smoothstep mix of the Kbf and Supersonic quartics), 1e-7 relative; values and one-sided slopes at both
  endpoints (guard; passes on both kernels). `packages/engine/src/bodyFrictionFineness.test.ts` (2 tests,
  all four models, flight path AND drag sweep): two lone tubes of one length and two radii scale by exactly
  corr(R1)/corr(R2) with corr = 1 + R/(L + 1e-4) (Cf cancels); the fin increment divided by the bare
  tube's implied Cf is the same at L 0.3/0.6/1.2 (fins uncorrected), and in Classic equals
  `n (1 + 2t/c) 2S / Aref`. The body-ratio override's decomposition is guarded by the existing
  `orkEngine.test.ts` "a body-proportional CD override" tests.
  **Fail-on-old:** pre-change artifact - transonicFinCNa exit 1 (6 of 8 fail; the 2 endpoint guards pass),
  bodyFrictionFineness exit 1 (2 of 2 fail). **Mutations** (each a rebuilt artifact): `subD` back to
  `mach` -> transonicFinCNa exit 1 (6 fail), bodyFrictionFineness exit 0; `bodyDiameter = maxRadius` ->
  bodyFrictionFineness exit 1 (2 fail), transonicFinCNa exit 0; `lastBodyFrictionCD` on the old radius
  correction -> orkEngine body-ratio exit 1 (both method tests fail, including the unpinned no-base one).
  Restored artifact md5 identical to the pre-mutation build.
- **Artifact:** md5 `c72255847906eaecc4cefe08e5ad2316` -> `d9bb4cdc6f87644c152d00ad4c563e44`;
  `calculateBodyFrictionCorrection` 0 -> 2, `$fB` 3 -> 0, `2.0 * $mach * 3.141592653589793` 1 -> 0,
  `5.654866776461628` 0 -> 1 occurrences.
- **Goldens (JVM before/after `goldenJvm`, 421 lines):** 218 move. CP/CNa: only `aero.cp` at M0.95 and
  M1.05 (8 of 32) and `ssaero.1.2` (1 of 4) - nothing at M <= 0.8 or M >= 1.5, `rogerskbf.*` unchanged.
  Drag: every friction consumer (all 32 `aero.forces`, `dragsweep`, `cdratio`, `finish.*`, `ssaerocd`,
  `ssphase5/6`, `transition.*`, `fins.crosssection.*`, `finsection.*`, `ssjunction`, `nozzle.basecd`,
  `podnozzle.*`) and every flight. Mass,
  inertia, geometry, ISA, tree and event-structure lines unchanged. C6 reference flight 331.7669 ->
  330.7504 m (-0.31 %), mindia 329.6097 -> 328.6945 m.
- **Differential: `DIFFERENTIAL FAILURE: 5 mismatched line(s) of 421`** - all 416 non-flight lines (every
  aero/drag line) agree; the five are flights: `flight.geodetic.absent/spherical/flat` (flightTime 7.3e-7
  rel), `flight.offaxis.split.canted` (1.5e-9 rel vs 1e-9) and the turbulent `flight.conditions.summaryext`
  (1.1e-4 rel vs 1e-5). Same five with #3237 alone (mutation build, #3236 reverted); #3236 alone passes
  (`421 lines (284 bit-identical, 137 within tolerance)`). Diagnosed as a step-count knife edge, not a
  fidelity break: in the JVM run itself `geodetic.absent` and `geodetic.wgs84` (same dynamics, ULP-different
  coordinates) now land 7.5e-5 s apart (were 4.8e-11 s), and JS `absent` equals JVM `wgs84` to 2e-13;
  in JS alone, 6 of 48 single-input perturbations of 1-4 ulp (rodAngle, launchAltitude, pressure,
  rodLength, temperature) reproduce the JVM's 103.600745357 s exactly - one extra integration row
  (743 vs 742). The tolerance was NOT widened.
- **Resolved 2026-10-08 (Stage A4): three golden SCENARIOS moved off their knife edges; no kernel, tolerance
  or difftest change.** Re-diagnosed independently by dumping every integration row of each failing flight
  on both runtimes (`api.OrkEngine.simulateJson`, series `full`) and on the kernel before #3236/#3237:
  - *Not a #3237 runtime divergence.* `calculateBodyFrictionCorrection` is `2*R`, `L/D`, `1 + 1/(2 fB)`:
    IEEE-exact `+ - * /` on both runtimes, no transcendental; every aero/drag line through it agrees.
    In the geodetic and off-axis flights the first rows agree to 1e-16..1e-13 relative and the state stays
    within ~1e-11 (near-zero crosswind components aside) until one discrete step decision; the turbulent
    flight grows chaotically instead (1e-5 in step size by t = 2.4 s).
  - *Geodetic (absent/spherical/flat): a last-bit coin flip.* C6-5 ejected at 7.0 s, before apogee (~7.17
    s), so the 3DOF Euler recovery stepper landed apogee itself (`AbstractEulerStepper`, t = |v/a|).
    Rows 0-242 agree (v at row 242: 0.49213449572114 JVM vs 0.49213449570823 JS); row 243 leaves
    v + a t = 5.55e-17 (2^-54) on the JVM and exactly 0 on TeaVM. The JVM's positive residual is a
    second "apogee", a 1 ms MIN_TIME_STEP step (row 244 at 7.1678 s against JS 7.2381 s), and the
    descent is resampled: flightTime 7.3e-7 apart, 743 vs 742 rows. Across 12 rod angles
    0.0864-0.0875 x {absent, flat, wgs84}: **9 of 36 fail with delay 5, 0 of 36 with delay 7** (worst
    6.3e-11). The kernel before #3237 already failed 1 of 12 (absent). **Change:** `geodeticScenarios`
    ejection delay 5 -> 7 s (C6-7): ejection follows apogee, so the Euler stepper never lands one.
  - *Off-axis canted: a lottery draw.* A windless vertical flight whose only pitch/yaw motion is the
    stepper's seeded random moment (`RK4SimulationStepper` PITCH_YAW_RANDOM). At t = 1.73 s (row 326),
    where the pitch rate crosses zero, the JVM/JS pitch-rate difference jumps from 1e-11 to 5e-7 relative
    and step sizes then differ by up to 1e-4 relative: timeToApogee ends 1.47e-9 apart (budget 1e-9).
    The same amplification is intrinsic to the flight: on the JVM alone a 1-ulp rodLength change moves
    timeToApogee 4.2e-8. Rods 1.495-1.505 m: 2 of 11 fail on the #3237 kernel, 5 of 11 on the one
    before; launch altitudes 0-70 m: 3 of 11 and 2 of 11. No structural setting was found (timeStep
    0.02/0.01, flat geodetics, a 0.087 rod angle, later ejection, 100 N thrust all still fail 1-11 of 11).
    **Change:** `offAxisInertiaScenarios` canted flight rod 1.5 -> 1.497 m, which agrees to ~3e-15 with
    equal row counts on BOTH kernels. A re-drawn ticket, stated as one in the code.
  - *Turbulent conditions: a lottery per seed.* The 8 s windy flight's drift past the 1e-5 budget sits
    near apogee (deploymentVelocity, optimumDelay - small speeds). Seeds 1-16 fail 11 of 16 on the
    kernel before #3237 and 11 of 16 on the #3237 kernel (not the same eleven); seed 7 drew 2.0e-6 before and 1.1e-4 after.
    Earlier ejection (delay 3 or 4) fails 10 and 9 of 16. Seed 4 drew 2.1e-7 before and 7.3e-9 after,
    and failed 2 of 11 rod angles 0.0865-0.0870 where seed 7 failed 8 of 11 and seed 5 failed 5.
    **Change:** `conditionsScenarios` randomSeed 7 -> 4, and `windLevelScenarios`' pad with it (its
    `single` row reprints this flight; seed 7's `single` driftAtApogee sat at 8.2e-6 of the 1e-5 budget).
  - **Goldens (JVM before/after `goldenJvm`, 421 lines): 13 move, all in the three changed scenarios**
    (difftest keeps no stored baseline, so nothing else is regenerated): `flight.conditions.summary`,
    `.summaryext`, `.serieslens` (372 -> 364 rows), the five `windlevels` rows (seed 4; the two steady
    rows move too, because the stepper's random pitch/yaw moment is seeded by randomSeed - their wind
    does not move: steady.msl reads exactly 4 m/s throughout on seeds 7, 4 and 1), `flight.offaxis.split.canted`, and the four `flight.geodetic.*`
    rows (C6-7: apogee 365.0989 -> 365.2777 m, flightTime 103.60 -> 101.33 s, landing 215.46 -> 195.27 m
    from the pad). The geodetic harness checks (absent == spherical bit for bit; flat lands elsewhere;
    wgs84 reports another longitude) hold on both runtimes. Worst JVM/JS difference now, line by line:
    conditions 2.3e-10 / 7.3e-9 / 0 rows, windlevels 5.5e-9 / 5.5e-9 / 1.7e-10 (turbulent budget 1e-5)
    and 2.5e-11 / 5.4e-11 (steady, 1e-9), offaxis 2.9e-15, geodetic 7.2e-12 / 7.2e-12 / 4.0e-12 /
    1.9e-12. Artifact: harness strings only (8 lines of `orkengine.mjs`), md5
    `d9bb4cdc6f87644c152d00ad4c563e44` -> `108eb93c223a23e74c0175f7a2bfa0c9`.
  - **Differential:** `differential ok: 421 lines (278 bit-identical, 143 within tolerance)`, exit 0.
  - The off-axis and turbulent lines remain lotteries by construction (a vertical windless flight; a
    chaotic one); a later kernel change may re-draw them. Re-pick the same way: sweep one input on both
    runtimes, take a value that agrees with margin on the old and the new kernel, and record it here.

### aerodynamics/barrowman/FinSetCalc.java - Supersonic afterbody: count only the body behind the fin (board Tier 0 row 75, option (a); 2026-10-08)

- **Ruling:** Eric, 2026-10-08, board Tier 0 row 75, option (a): fix the Supersonic model's afterbody
  bookkeeping AT EVERY MACH (subsonic Supersonic and Hybrid's blend may move; Classic and Kbf must not).
  Investigation: `docs/research/supersonic-cp-2026-10-08/REPORT.md` (section "Body-fin interference:
  confirmed geometry defect"); results: `docs/research/supersonic-cp-2026-10-08/FIX-RESULTS.md`.
- **Defect (our feature #1 Phase 1 patch, not upstream):** `calculateAfterbodyFactor` set the afterbody
  to `max(0, parentLength - (finTop + rootChord))` and then added the FULL length of every later
  `SymmetricComponent` sibling. A fin overhanging the aft end of its tube has a negative remainder; the
  `max(0, ...)` threw the overhang away and the boattail behind it was counted whole. ARCAS (fins 39.1161 mm
  past the tube onto a 45.974 mm boattail): afterbody 45.974 mm where 6.8579 mm lies behind the root
  trailing edge, `fa = min(1, 0.5 + afterbody/rootChord)` saturated at 1 instead of
  0.5 + 6.8579/85.852 = 0.579880, fin+carryover CNa x1.1364 (K_W(B) + fa K_B(W): 1.818487 vs 1.600229,
  tau 0.348513) - the CP aft at every Mach. Kbf and Classic never read `afterbodyFactor`.
- **Change:** the remainder is kept SIGNED and the walk follows stations in the grand's frame
  (`getPosition().x`): a following symmetric body counts while contiguous with the body before it
  (`|fore - bodyEnd| <= 1e-6 m`: its full `getLength()`, the old arithmetic in the old order); a gap
  (`fore > bodyEnd + 1e-6`) ends the afterbody; an overlap adds only `max(0, aft - bodyEnd)`. The total is
  clamped at zero AFTER the walk, so an overhang uses up as many following parts as it covers and a fin
  overhanging the whole body gets the flush-base 0.5. A remainder within 1e-6 m of zero is flush (0), as the
  old `max(0, ...)` had it. A non-overhanging fin on a contiguous body is unchanged bit for bit. The overlap
  term is written `Math.max(0.0, aft - bodyEnd)` because the first build emitted `afterLen + aft - bodyEnd`
  (TeaVM printed `a + (b - c)` without its parentheses, i.e. `(a + b) - c` in JS - a JVM/JS rounding
  difference on that branch); the call keeps the grouping. Out of scope, unchanged: the walk stays inside
  the fin's own (pod/)stage; the `fa` heuristic itself, and where the carryover acts (fin CP), are the
  REPORT's open steps 2-4.
- **Artifact:** md5 `108eb93c223a23e74c0175f7a2bfa0c9` -> `81a8c799a7aa6cc131a5104ef53639b4`; grep:
  `$bodyEnd` 0 -> 5 lines, `1.0E-6` in the afterbody walk 3, `jl_Math_max(0.0, $aft - $bodyEnd)` 1. Vite
  cache cleared. Build via `npm run engine:js` (JAVA_HOME = jdk-17.0.19+10) after `carve.mjs`.
- **Differential:** `differential ok: 421 lines (278 bit-identical, 143 within tolerance)`, exit 0.
  **Goldens:** `goldenJvm` before/after byte-identical (421/421 lines) - no golden scenario has a fin
  overhanging its tube (the ARCAS fixtures live in `validation/`, not the harness), which is why the
  vitest guard below carries the behaviour.
- **Behavioural guard:** `packages/engine/src/finAfterbody.test.ts` (8 tests, M0.3/0.8/1.2/2/3, fin load
  isolated by subtracting the finless rocket): the ARCAS fin overhanging onto its boattail loads exactly
  like the same fin with 6.8579 mm of plain tube behind it (Supersonic and Hybrid, CNa 1e-9 rel, CP 1e-9 m -
  station-arithmetic rounding only); its CNa against a long-afterbody copy is K(fa)/K(1) = 0.880 from a TS
  transcription of NACA 1307 eq. 14; an overhang through two following parts; an overhang past the whole
  body = flush; a rounded freeform fin with PK-68's planform overhanging onto a tail cone; gap and overlap
  stations; control (no overhang, fa < 1, unchanged rule); Classic/Kbf independent of the afterbody and
  Hybrid below its band identical to Kbf. **Fail-on-old:** pre-change artifact `108eb93c...` -> exit 1,
  6 of 8 fail (the control and the Classic/Kbf guard pass on both). **Mutations** (each a rebuilt artifact,
  exit 1): final clamp removed -> the past-the-whole-body test fails; gap `break` removed -> the station
  test fails; overlap counted whole -> the station test fails. Restored build md5 identical
  (`81a8c799...`).
- **Measured, every design in `docs/User files` (113) + 22 repo fixtures + LEM-IV + the two ARCAS fixtures,
  19 Machs 0.1-4.63 x AoA 0 and 0.1 rad, all four models, old vs new artifact:** Classic and Kbf
  byte-identical on every design. Changed: ARCAS (both fixtures and Chuck Rogers' `ARCAS-Long - 2.CDX1`)
  and one tester design, `Buckeye Files/PK-68 Minie-Magg_UPDATED-MylesAZ.ork` (rounded freeform fins
  6.35 mm past the tube onto a 75 mm tail part: fa 0.751 -> 0.730, Supersonic CP -0.3 to -0.5 mm,
  -0.03 to -0.05 %L, CNa -0.25 to -0.46 %). Everything else, LEM-IV and WM 4 Extreme included, identical.
  **ARCAS Short, Supersonic, whole-rocket CP:** M0.3 832.8 -> 814.1 mm (-1.802 %L), M0.8 -1.701 %L,
  M1.0 -1.627 %L, M1.5 -1.586 %L, M2 -2.099 %L, M3 -2.975 %L; whole-rocket CNa -11.3 % subsonic, -9.5 %
  at M4.63; Long -1.880 %L at M0.3. Forward CP = LESS displayed margin (Short -0.33 cal subsonic).
  **Hybrid:** identical to Kbf below M0.8 (its band), then blends in: M0.9 -0.241 %L, M1.0 -0.782 %L,
  equal to Supersonic from M1.2. C6 reference flight (fins flush on the last tube): identical in all models.
- **Validation (`validation/score.mjs`, old vs new):** Classic 13/191 and Kbf 22/191 output byte-identical;
  **Supersonic 78 -> 83, Hybrid 74 -> 79** (Hybrid is Supersonic above M1.2, so the same rows). ARCAS CP
  gates **2/9 -> 7/9**: Short M2 +3.502 -> +1.403, M2.5 +2.243 -> -0.319, M3 +2.274 -> -0.701 %L and Long
  M2 +3.822 -> +1.634, M2.5 +2.362 -> -0.308, M3 +2.405 -> -0.696 FAIL -> PASS; Short M3.5 +1.410 -> -1.929
  stays PASS; **Long M3.5 +1.360 -> -2.120 PASS -> FAIL; Short M1.5 +4.900 -> +3.314 stays FAIL.**
  Informational rows: Short M4.5/M4.63 and Long M4.5/M4.63 ok -> off (-2.7 to -3.6 %L), Long M4 off -> ok.
  No drag row moved. No tolerance changed. This is a bookkeeping fix inside a provisional model, not CP
  validation complete (REPORT section 8).
- **A5b (review fix, 2026-10-08): station order, not child order.** The first version walked the siblings in
  CHILD order and stopped at the first gap, so a part listed later that bridges that gap was lost (Codex
  review: tube ending 5 mm behind the fin TE, two following tubes positioned explicitly and listed far-first
  -> afterbody 5 mm instead of the continuous length; Supersonic fin CNa off 10-11 %). **Rule now:** the
  chain is the parent plus every `SymmetricComponent` sibling in the parent's own container (the fin's stage
  or pod - other stages, pods and inner assemblies never count, as before), as intervals
  `[getPosition().x, + getLength()]`, stable-sorted by fore station (ties keep child order); from the
  parent's aft end, contiguous (within 1e-6 m) adds the full length, a part starting inside the body adds
  only its length past the end, a part wholly inside (parts ahead of the parent, zero-length parts) adds
  nothing, and the first part starting past the body end is a gap that nothing later can bridge. A
  station-ordered contiguous body is summed in the old order, so the arithmetic is unchanged there.
  **Artifact:** md5 `81a8c799a7aa6cc131a5104ef53639b4` -> `13a9104e2275ac9eb47ea07c6c0adf84` (three
  `$rt_createDoubleArray` arrays and the insertion sort in `calculateAfterbodyFactor`). **Differential** exit 0
  (`421 lines (278 bit-identical, 143 within tolerance)`); `goldenJvm` byte-identical. **Guard:** new
  `finAfterbody.test.ts` case "stations, not child order" (both list orders == plain tube, Supersonic; both
  orders equal in Hybrid/Classic/Kbf; a zero-length part in a gap does not bridge it) - on the A5 artifact
  `81a8c799...` exit 1 (that test only, reversed order CNa off 10.3 %), on `108eb93c...` exit 1 (7 of 9),
  new exit 0 9/9, Node 22 9/9. **Measured vs A5:** all 113 docs/User files designs + 22 repo fixtures +
  LEM-IV + ARCAS fixtures byte-identical in all four models; score.mjs output identical (13/22/83/79);
  C6 flight identical. Engine vitest 260/260.

### rocketcomponent/SymmetricComponent.java - a zero-material slice keeps a finite centroid (OR #3161 / PR #3202, tumble release T1, 2026-10-08)

- **Defect (upstream 24.12):** `calculateProperties` integrates 128 slices and divides
  each slice's first moment by its material volume `dV`. A slice with NO material
  (`dV` exactly 0) gave `0/0 = NaN`, and `dV * (x1 + dCG)` / `dV * pow2(x1 + dCG)` then
  made the whole component's CG and longitudinal inertia NaN while its volume stayed
  right. Reproducer (upstream Banshee Mk2): a flipped POWER tail, parameter 0, length
  1 mm, radius 11 mm, wall 2 mm - POWER with parameter 0 has radius 0 for x <= 1e-5 m,
  so its last slice is empty. The flight threw `BugException: Simulation resulted in
  not-a-number (NaN) value for structureMass.getCenterOfMass()`.
- **Change (one expression):** `dCG = dV == 0.0 ? l / 2.0 : (...) / dV`. Exactly zero,
  NOT an EPSILON test: a very thin but nonzero slice keeps its true centroid. Slices with
  `dV == 0` contribute zero moment either way; every other slice is bit-identical.
- **Scope:** shared mass behaviour, every aerodynamic model. Moves numbers only where a
  component has an empty slice and nonzero total volume (it previously produced NaN).
- **Evidence:** `engine-java/src/test/java/info/openrocket/core/rocketcomponent/ZeroSliceCentroidTest.java`
  (JUnit 5.10.0, `gradlew test`): tail volume/CG against the analytic profile (126 hollow
  cylinders, one solid cone slice, one empty slice), assembled structure finite, flight
  reaches apogee; analytic controls (filled conical frustum: volume, CG and Simpson-
  quadrature inertias at rel 1e-9; thin 10 um frustum shell: true CG at rel 1e-9; zero-
  thickness shell; ogive finite-only). Old kernel: 3 of 7 fail (NaN CG, NaN assembled CM,
  the BugException). Mutations: unconditional division -> those 3 fail; `dV < EPSILON`
  branch -> the thin-shell true-centroid test fails. GoldenMain `mass.zeroslice.*` and
  `flight.zeroslice.summary` rows carry it through the JVM/TeaVM differential.
- **Engine vitest guard (2026-10-11):** `packages/engine/src/zeroSliceCentroid.test.ts` - the same Banshee
  tail through the shipped bridge (volume, a CG inside the tail within the cone's quarter slice of the
  true first moment, finite assembled CG and inertia, a flight to apogee). The JUnit file above runs
  under neither `npm test` nor the deploy gate. Fails on T1's parent artifact (`ce747683`) and with the
  division restored in the artifact.

### rocketcomponent/RocketComponent.java + MotorMount.java + DeploymentConfiguration.java + simulation/BasicEventSimulationEngine.java - ejection charges deploy only their own assembly's devices, and a device deploys once (OR #2092 / PR #3204, tumble release T1, 2026-10-08)

- **Defects (upstream 24.12):** (a) `RocketComponent.getAssembly()` never advanced its
  walk, so any non-assembly caller looped forever (it had no callers, which is why it
  never showed). (b) An EJECTION-deployed recovery device fired on ANY ejection charge
  in the same stage NUMBER: a pod motor's charge deployed the core airframe's chute and
  vice versa. (c) An already-deployed device was deployed again by a later or a
  simultaneous second charge: a duplicate RECOVERY_DEVICE_DEPLOYMENT event, the landing
  stepper re-initialised, optimum coast recomputed, and FlightData's deployment velocity
  overwritten by the LAST deployment event.
- **Change (five hunks, applied together - the ownership call without the walk fix
  hangs):** `getAssembly()` uses `instanceof` and steps to the parent (patch on the
  existing RocketComponent replacement; its memoization/stamps untouched). `MotorMount`
  declares `getAssembly()` (Coordinate[] kept, not upstream's CoordinateIF[]).
  `DeployEvent.EJECTION`: when the event data is a `MotorClusterState`, deploy iff the
  motor mount's innermost assembly equals the device's; otherwise the old stage-number
  fallback. The event engine skips already-deployed devices when SCHEDULING and when
  EXECUTING a deployment (the `%g` log fix and K9 rail code untouched). The 1 ms minimum
  deployment delay is kept.
- **Not changed, on purpose:** the listener callbacks (`handleFlightEvent`,
  `recoveryDeviceDeployment`) run before the execution guard, so two duplicates queued
  at the same instant both still reach listeners; only one is recorded. Two physical
  instances of one PodSet are still one device; separating parallel boosters unchanged.
- **Evidence:** `engine-java/src/test/java/info/openrocket/core/simulation/AssemblyRecoveryTest.java`
  (14 tests; flights and walks under `assertTimeoutPreemptively` so a hang FAILS). Old
  kernel: 9 of 14 fail (walks time out; pod/core 4 deployments instead of 2; nested pods 6
  instead of 2; duplicate charges recorded twice); the 5 controls pass on both. Mutations,
  each restored: no ownership -> 2 ownership tests fail; no ancestor step -> 11 fail (all
  walks and flights time out); no scheduling guard -> the delayed-charge test fails on the
  listener count; no execution guard -> the simultaneous-charge test fails. GoldenMain
  `flight.assembly.*` rows: PodChute 2.501 s then CoreChute 5.001 s; simultaneous charges
  record 1 deployment.
- **Engine vitest guard (2026-10-11):** `packages/engine/src/ejectionOwnership.test.ts` - pod/core and
  nested-pod ownership, and one deployment for two charges (simultaneous and 2 s apart), through the
  bridge. All 3 fail on `ce747683`; removing the ownership test or the EXECUTION guard in the artifact
  fails it. The SCHEDULING guard alone is not bridge-observable (the execution guard still drops the
  duplicate; only listener counts see it), so it stays JUnit-only.
- **Before/after `goldenJvm` (Rule 1):** with both fixes the first 421 golden lines are
  byte-identical to the pre-change kernel; only the 6 appended rows are new. No existing
  golden scenario had an empty slice, a motorised pod or two charges per device.

### simulation/RK4SimulationStepper.java + BasicEventSimulationEngine.java - TUMBLE judges thrust at the event, not from the last recorded sample (OR #3375 / PR #3382, NARROW port, tumble release T2, 2026-10-08)

- **Defect (upstream 24.12):** the TUMBLE handler decided "tumble" vs abort
  `TUMBLE_UNDER_THRUST` from `getFlightDataBranch().getLast(TYPE_THRUST_FORCE)`, the
  thrust recorded at the START of the last accepted step. That sample can predate
  burnout (a coasting rocket aborted under a thrust it no longer has) or ignition (a
  burning rocket entered the tumble stepper). Worst case: a separated booster branch
  copies its parent's rows, so a finless booster's geometry TUMBLE at separation read
  the parent's powered sample (measured in the CHAD fixture: 1.5 N copied, 0 N actual).
- **Change:** new package-private `RK4SimulationStepper.calculateEventThrust(status)`: a
  fresh local DataStore holding only the atmosphere at position.z + launch-site
  altitude (atmosphere listeners fire; the wind model is never sampled), then the
  existing `calculateThrust` - active motors at the status time, pre/post thrust
  listeners, the model-gated signed pressure term once per thrusting stage INSTANCE, its
  zero floor - plus a NaN/non-finite guard. The TUMBLE handler calls it on the engine's
  `flightStepper` (explicit cast; no step/initialize, so valid whichever stepper is
  current) with the unchanged strict `> 0.01 N` threshold, landed/deployed inhibition,
  abort cause and stepper transition.
- **Deliberately NOT ported:** upstream also changed RECOVERY_DEVICE_DEPLOYMENT's
  under-thrust policy (any motor's curve thrust > `MathUtil.EPSILON` -> summed corrected
  thrust > 0.01 N, non-RK steppers exempt). That is a separate policy change, not the
  stale-sample fix; the deployment check is UNCHANGED and pinned by a control test
  (0.005 N curve thrust still aborts DEPLOY_UNDER_THRUST). This is therefore not a
  byte-for-byte port of PR #3382.
- **Evidence:** `engine-java/src/test/java/info/openrocket/core/simulation/EventThrustTest.java`
  (8 tests): seeded stale-high after burnout -> tumbles (two steps); seeded stale-low
  mid-burn -> TUMBLE_UNDER_THRUST; the same either side of burnout on a linear tail;
  unseeded finless separated booster (CHAD) tumbles, sustainer ignites at separation;
  helper arithmetic for Classic/Kbf/Supersonic/Hybrid at site 0 and 1500 m (0.005 N
  curve + pressure term > 0.01 N under the gated models), zero exit, zero floor at
  105000 Pa, two-instance ParallelStage, inactive stage, no wind sample, motor state and
  time untouched; pre/post thrust listener overrides; recovery-policy control. Mutation
  (`.claude/t2-mutate.py`, each restored byte-exact): event expression back to `getLast`
  -> 5 fail (all staleness tests incl. CHAD); no atmosphere in the event store -> the
  arithmetic test fails; no per-instance multiplication -> the arithmetic test fails.
  GoldenMain `flight.eventthrust.stalehigh|stalelow` rows.
- **Engine vitest guard (2026-10-11):** `packages/engine/src/tumbleEventThrust.test.ts` - the CHAD fixture
  through the bridge: one booster TUMBLE at separation and no abort, the copied parent rows powered (the
  precondition), the sustainer lit at separation. Fails on T2's parent artifact (`08fe72bc`: the
  booster aborts).
- **Integration 2026-10-08 (v0.165 merge with aerofix): golden SCENARIO re-drawn; no kernel, tolerance or
  difftest.mjs change.** On the merged kernel `flight.eventthrust.stalehigh` failed difftest (ground hit JVM
  31.75875431920723 vs TeaVM 31.758721583985132 s, 1.0e-6 rel). Row dump: rows 0-223 bit-identical; at row 224
  (the tumble stepper landing apogee) residual vz +5.55e-17 (2^-54) on the JVM, -5.55e-17 on TeaVM, so the JVM
  alone takes one 1 ms step - the knife edge of Stage A4's geodetic case. Twelve triggers 2.2-3.0 s all agree
  within the flight tolerance; injecting after apogee is impossible (the #3183 detector's own TUMBLE ~1 s after
  apogee pre-empts it). GoldenMain trigger 2.5 -> 2.45 s, a re-drawn ticket, said so in the harness comment.

### aerodynamics/AerodynamicCalculator.java + AbstractAerodynamicCalculator.java + BarrowmanCalculator.java + simulation/BasicEventSimulationEngine.java + api/OrkEngine.java - stall is judged from the recorded AOA against a fixed stall angle (OR #3093, tumble release T2, 2026-10-08)

- **Defect (upstream 24.12):** `getStallMargin()` returned `17.5 deg - AOA` of the
  calculator's LAST `getAerodynamicForces` call - RK4's k4 sub-step, or any diagnostic
  or listener call made after the step - while the event engine compared it with the
  RECORDED k1 row's CP/CG. A stall warning or stall TUMBLE could follow an AOA that was
  never recorded, and miss one that was.
- **Change (upstream's contract, mapped onto our monolithic calculator):**
  `getStallMargin()` -> `getStallAngle()` (radians, constant, independent of evaluation)
  in the interface and abstract class (new replacement files, copied from carved ==
  reference). BarrowmanCalculator keeps `stallAngle = 17.5*PI/180`, drops the mutable
  `stallMargin` field and its assignment; HybridCalculator drops its `margin` field and
  its three assignments and inherits the constant (endpoints, flags, smoothstep and
  newInstance band untouched). The event engine computes `margin = getStallAngle() -
  aoa` with `aoa` = the branch's recorded TYPE_AOA (strict `< 0` kept; this block is
  replaced wholesale by #3183 later in this release). API `getAeroDiagnostics` keeps its
  JSON `stallMargin` field (radians) as `getStallAngle() - queried AOA` and no longer
  runs a force evaluation just to populate it.
- **Not changed:** the 17.5 deg warning angle and the 20 deg fin-force saturation remain
  distinct; no force arithmetic moves.
- **Evidence:** `engine-java/src/test/java/info/openrocket/core/simulation/RecordedStallAngleTest.java`
  (6 tests): getStallAngle 17.5 deg before/after getCP, getWorstCP, forces at 30 and 0
  deg, at Mach 0.3/1/1.5, and on newInstance, all four models; calculator poisoned at 30
  deg after every step with recorded AOA below stall -> no LargeAOA/TUMBLE; recorded 30
  deg with calculator reset to 0 -> LargeAOA at that row (or TUMBLE when recorded CG >
  CP); boundaries stall-1e-9 and stall (no) and stall+1e-9 (yes). Mutation: reinstating
  last-evaluation semantics (a static last-AOA set in getAerodynamicForces, read by the
  event engine) -> all 5 event-level tests fail. `packages/engine/src/hybridAero.test.ts`
  pins the bridge field after a different-AOA forceSamples call and with clone=true
  (a contract pin only: the old bridge re-evaluated at the queried AOA, so it was
  already right there). GoldenMain `aero.stallangle`, `flight.stallangle.poisoned`.
- **Before/after `goldenJvm` (Rule 1), both T2 fixes together:** the first 427 lines are
  byte-identical to the T1 kernel's; only the 4 appended rows are new. difftest: 431
  lines (290 bit-identical, 141 within tolerance).

### aerodynamics/AerodynamicForces.java + AbstractAerodynamicCalculator.java + BarrowmanCalculator.java - above 20 deg AOA the REPORTED CP is force-consistent, x = d*Cm/CN; the force law is unchanged (decision 66(b), Eric 2026-10-08, tumble release T3)

- **Defect (upstream 24.12, ours too):** the reported CP is always the CNa-weighted
  (derivative) CP, sum(CNa_i x_i)/sum(CNa_i). Above the fin-force saturation the
  component normal forces stop scaling with CNa (body lift ~ sin^2(AOA), saturated fin
  CN), so the point where the SAME force model's normal force actually acts,
  x = d*Cm/CN, moves forward of it: at Mach 0.3, Kbf, 45 deg, ARCAS short reads
  12.0031 cal derivative vs 10.4317 cal force-consistent, Basic Finner 7.3501 vs 6.4962
  (`docs/open-items.md` CP register block). The flight already flies the force-consistent
  moment (RK4 shifts the coefficient Cm to the CG); only the CP and stability REPORTED
  from it were inconsistent with it.
- **Change (DESIGN section 8):**
  - `AerodynamicForces` (new replacement, copied from carved == reference 24.12): an
    output-only `reportedCP` override. `getCP()` returns it when set, otherwise
    `getDerivativeCP()` (the complete, unchanged 24.12 getCP body). `setReportedCP`
    sets it; `setCP` (so `zero()`) and `merge` clear it, and `setCP` still renews the
    modID when it clears an override over an equal derivative CP; `setCm` does NOT clear
    it (later damping, RK4 noise and listener torques do not move it). The cpCNa
    first-moment accumulator, CNa and every merge are untouched; `reset()->setCP(null)`
    is left as it was.
  - `AbstractAerodynamicCalculator`: `FORCE_CONSISTENT_CP_AOA = 20 deg` (strictly above;
    not the 17.5 deg warning angle), `FORCE_CONSISTENT_CN_CUTOFF = 1e-8`,
    `aboveForceConsistentAOA`, `forceConsistentCP` (x = refLength*Cm/CN; NaN x when
    |CN| <= 1e-8 or anything is nonfinite or refLength <= 0 - never an infinite lever
    arm, a tip CP or a silent derivative fallback; y, z and the derivative weight kept),
    `zeroRates` (a clone with pitch/yaw/roll rates 0; the caller's conditions untouched).
    `getWorstCP` skips planes with nonfinite x, and a HIGH-AOA query in which no plane
    has a defined CP returns (NaN, 0, 0, NaN) instead of the Double.MAX_VALUE sentinel;
    low-angle queries keep the sentinel (OrkEngine.getStaticInfo relies on it).
  - `BarrowmanCalculator`: at and below 20 deg every public method runs its 24.12 path
    with no extra work. Above 20 deg: `getCP` returns the force-consistent CP of a
    zero-rate `calculateNonAxialForces`; `getAerodynamicForces` keeps the actual-condition
    CN/Cm/drag/damping and sets the reported CP from a separate zero-rate normal-force
    evaluation (warnings to the discarded sink), computed before the drag block (the
    body-reference ORDER note is untouched) and set after damping; `getForceAnalysis`
    is a wrapper over the unchanged body (`getRawForceAnalysis`) that, after the NaN
    sanitation, sets each completed entry's reported CP from the matching entry of a
    zero-rate NON-AXIAL-ONLY map (`zeroRateNormalForceMap`, `ignoreWarningSet`, assembly
    and leaf keys as getForceAnalysis keys them). Hybrid: endpoints (w = 0/1) return the
    endpoint result; `mixForces` blends DERIVATIVE CPs; midband above 20 deg the
    reported CP (getCP, total forces, every force-analysis entry) is
    d*mix(Cm0_kbf, Cm0_sup)/mix(CN0_kbf, CN0_sup) from the endpoints' zero-rate raw
    normal forces - never a CNa-weighted blend of corrected positions; all force and
    damping fields stay the plain blend.
  - Outside patches: `packages/engine/src/orkEngine.ts` types (`AeroForceSample.cpX`,
    the AeroDiagnostics CP tuple's x and cna, `DragSweep.cp` nullable; the bridge's
    `nums` already writes nonfinite values as null); `packages/app/src/services/dragTable.ts`
    `sweepCp` requires a usable CNa AND a finite x.
- **Not changed:** CN, Cm, CD and every drag field, damping, CNa, the flight's moments
  and kinematics; static info (Mach 0.3, AOA 0), the design canvas and static stability.
  Consumers that now read the corrected value above 20 deg: recorded TYPE_CP_LOCATION
  and TYPE_STABILITY, the interim `cg > cp` stall-TUMBLE check (removed by #3183 later in
  this release), RK4's OPEN_AIRFRAME_FORWARD warning filter, forceSamples /
  aeroDiagnostics / dragSweep CP. Nothing here validates the high-AOA force model.
- **Evidence:** `engine-java/src/test/java/info/openrocket/core/aerodynamics/ForceConsistentCPTest.java`
  (12 tests): register values (ARCAS 45 deg 10.4317407349 cal, Basic Finner
  6.4961848984, derivative 12.0030834497 / 7.3501185135 still readable, CNa unchanged);
  at 0..19.99 deg and EXACTLY 20 deg no override and getCP bitwise == derivative, all
  four models; just above 20 an override; x*CN == Cm*d at 25-90 deg (classic, Kbf,
  Supersonic); rates change Cm (damping) but not the reported CP or the caller's
  conditions; ratio guard (+/-1e-8, nonfinite, d <= 0, overflow, signed, weight kept);
  representation (setCP/merge/zero clear, setCm and clone keep, modID); per-entry force
  analysis, including after a geometry edit (CN/Cm and reported CP from one cache state); Hybrid midband blend identity, its derivative CP, endpoints, low-angle mixCP,
  single damping; worst CP (all-undefined -> NaN, low-angle sentinel, -Inf/NaN skipped,
  real fixture = min over planes); newInstance; a real crosswind flight whose recorded
  TYPE_CP_LOCATION/TYPE_STABILITY above 20.5 deg equal the corrected law and below
  19.5 deg the derivative CP. Nineteen mutations (`.claude/t3-mut-specs.py`,
  `.claude/t3-mutate.py`) each fail it: every correction site reverted singly and all
  together, CNa-weighted Hybrid corrected positions, mixForces blending reported CPs,
  recorded CP/stability reading the derivative CP, damped Cm in the CP, weight = CN, no
  |CN| guard, threshold at 17.5 deg, worst-CP sentinel/NaN-acceptance, setCP/merge not
  clearing, setCm clearing, a zero-rate map that calls checkCache (review finding). TS: `packages/engine/src/forceConsistentCp.test.ts`, a new
  Hybrid test in `hybridAero.test.ts` (fail on the T2 artifact), `dragTable.test.ts`.
  Old-vs-new artifact sweep (9 fixtures incl. freeform rounded/airfoil and a 2-fin
  asymmetric variant, 4 models, 12 Mach, 3 rate sets, forceSamples / aeroDiagnostics /
  dragSweep / staticInfo): every output at <= 20 deg byte-identical, every non-CP output
  above 20 deg byte-identical. GoldenMain `aero.forcecp.*` rows.
- **Before/after `goldenJvm` (Rule 1):** 439 lines; of the first 431 (the T2 kernel's) one
  row moves - `staging.auto.b1.events` gains `TUMBLE` - and nothing else. Mechanism: the
  separated booster flies backward; at t = 9.735 s, AOA 157.8 deg, its force-consistent
  CP (0.4581490 m) sits 0.2 um forward of its CG (0.4581491 m) where the derivative CP
  was 3.5 mm aft, so the INTERIM `cg > cp` stall check fires (ground hit 23.285 s ->
  22.418 s). That comparator is deleted by #3183 later in this release. 8 appended rows.
  difftest: 439 lines (295 bit-identical, 144 within tolerance).

## Rules

1. A patch NEVER changes physics or observable behavior (except documented quirks-ledger
   bug fixes, the documented FEATURE patches above, the PERFORMANCE patches above —
   which change nothing observable BY CONSTRUCTION and must prove it with a zero-line
   `goldenJvm` diff against the pre-patch kernel, not just a clean differential — and
   the CORRECTNESS FIXES above, which change observable numbers ON PURPOSE and must
   prove the change is confined to the intended case with a before/after `goldenJvm`
   diff, plus an arithmetic check that the new values are RIGHT and not merely
   different; plus the TeaVM diagnostic fix above, whose sole observable change
   is Mutable.check's null exception cause; it must retain zero-line physics
   goldens and test the exact message and null cause explicitly).
2. Prefer shims over patches; patch only when the carved file itself must change.
3. On upstream upgrade: re-diff every patched file against its new upstream version and
   re-apply the minimal change.

### simulation/FlightDataType.java + AbstractSimulationStepper.java - recorded pitch natural frequency, rad/s (OR #3002 prerequisite ONLY, tumble release T4, 2026-10-08)

- **Why:** #3183's sustained-AOA detector (next entry) takes its time constant from the
  rocket's pitch natural frequency, which upstream added in PR #3002 together with five
  damping/corrective diagnostics. Only the frequency is a dependency.
- **Change:** new replacement `FlightDataType.java` (copied from carved == reference):
  `TYPE_NATURAL_FREQUENCY`, symbol `"ωn"`, `UnitGroup.UNITS_ROLL` (rad/s - NOT
  UNITS_FREQUENCY/Hz), group STABILITY, priority 4, in `ALL_TYPES` right after
  TYPE_STABILITY. `AbstractSimulationStepper.DataStore.storeData` records it on every
  row from that store's OWN k1 conditions/mass/forces (the same row as the recorded AOA,
  CP and density - never the calculator's last k4 state) via a private
  `computeNaturalFrequency`: `sqrt(0.5 rho v^2 A_ref CNa (xCP - xCG) / I_long)`, CNa =
  the reported CP's weight (per rad, unchanged by 66(b)), xCP = the REPORTED CP (so
  above 20 deg AOA the force-consistent CP of decision 66(b)), I_long =
  `getLongitudinalInertia()` (pitch/yaw, kg m^2; not roll). 0 on the launch guide and
  for neutral stiffness; NaN for negative stiffness or any missing/non-finite/invalid
  input (our hardening: upstream checks NaN only).
- **Deliberately NOT ported:** the corrective-moment, damping-ratio and three damping
  moment types, the jet-damping diagnostic (signed motor-mass derivative and mount-X
  "nozzle" proxy), UnitGroup moment groups, the Hz alias, localisation resources and the
  extension deprecation. The shim's DebugTranslator names the type
  `[FlightDataType.TYPE_NATURAL_FREQUENCY]`; no resource bundle is introduced. Physical
  pitch/yaw/roll damping in Barrowman/RK4 is untouched.
- **Limit (stated, not hidden):** above 20 deg AOA this is upstream's stiffness PROXY fed
  with the force-consistent CP, not the tangent stiffness of the nonlinear moment law;
  a corrected CP forward of the CG gives NaN and the detector's 0.05 s fallback.
- **Bridge/app:** no new friendly field or API method. Full-series payloads carry the new
  symbol key (summary mode does not); `packages/app/src/services/flightDataCsv.ts`
  labels it "Natural frequency (rad/s)".
- **Evidence:** see the #3183 entry below (shared test run and mutations).

### simulation/FlightDataType.java + AbstractSimulationStepper.java - recorded normal-force slope CNα and SIGNED corrective moment coefficient Ccm (N052 part 2, Tier 0 row 97, OR #3002's TYPE_CORRECTIVE_MOMENT_COEFF, 2026-11-16)

- **Why:** board row 97 (Eric, 2026-11-15: diagnostics only, no verdicts; 2026-11-16 *"go"*):
  N052 part 2 charts CNα and the signed corrective moment beside part 1's ωn. Both were
  computed inside `computeNaturalFrequency` and thrown away; ωn alone hides the sign
  (NaN when the moment is negative).
- **Change:** two new types in the replacement `FlightDataType.java`, group STABILITY,
  in `ALL_TYPES` right after TYPE_NATURAL_FREQUENCY:
  `TYPE_NORMAL_FORCE_SLOPE`, symbol `"CNα"` (Java source `"CNα"` - ASCII escape,
  the javac here is cp1252), UNITS_COEFFICIENT, priority 5; `TYPE_CORRECTIVE_MOMENT_COEFF`,
  symbol `"Ccm"` (upstream's symbol), UNITS_NONE (upstream uses UNITS_MOMENT, a group the
  carve does not hold; series values are SI either way), priority 6.
  `DataStore.storeData` records CNα = the reported CP's weight (per rad; the same CNa ωn
  uses) inside the existing launch-rod-cleared + CP-present block, beside CP location, so it
  is absent on the guide exactly as Cn/Cp are; and records Ccm on every row through a new
  private `computeCorrectiveMomentCoefficient` = `0.5 rho v^2 A_ref CNa (xCP - xCG)` (N m per
  rad of AOA): 0 on the launch guide (upstream's convention, as for ωn), NaN for any
  missing/non-finite input (the same guards as ωn minus the inertia ones; upstream checks
  nulls and AOA only), otherwise the SIGNED value - negative when the reported CP is ahead
  of the CG, where ωn is NaN. A separate copy, NOT a refactor of `computeNaturalFrequency`,
  so ωn's arithmetic is untouched.
- **Deliberately NOT ported (still):** damping moment coefficient (total/aero/propulsive),
  damping ratio, UNITS_MOMENT / UNITS_ANGULAR_MOMENTUM, localisation resources (ruled
  "ζ/C2 not now", register 16 Nov (c)).
- **No flight number moves (measured, not argued):** goldenJvm output byte-identical before
  and after (39,847 bytes, `cmp`); difftest `differential ok: 464 lines`; 40 corpus .ork files
  sampled across `User files` (36 flown with their own matched motors, 4 had no matchable
  motor) flown with `series: 'full'` through the built artifact before and after: every
  pre-existing series key byte-identical in all 36, and each gains exactly the two new keys.
  The one events difference (`8 in Goblin 4 x 75mm v2.ork`, four motors lit at t=0) is the
  KNOWN same-time event order, which differs between two runs of the SAME patched kernel too.
  Consistency: on every row where ωn > 0, `Ccm / Il == ωn^2` to <= 2.22e-16 relative
  (36 files, 16,295 rows). Ccm < 0 on 24 rows in 16 of the 36 flights, every one at
  Mach < 0.02 within 0.6 s of apogee (before deployment): the low-speed, high-AOA arc
  over the top, never in powered or coasting ascent in this sample.
- **Bridge/app:** no new friendly field or API method; full-series payloads carry `CNα` and
  `Ccm` (summary mode does not); the app's labels, charts and display gate are the app
  lane's (`flightChartModel.ts`, `flightDataCsv.ts`).

### simulation/SimulationStatus.java + BasicEventSimulationEngine.java + logging/Warning.java - tumbling is decided by a SUSTAINED-AOA detector; the instantaneous cg > cp comparator is removed (OR #3183 / PR #3190, tumble release T4, 2026-10-08)

- **Defect (upstream 24.12, and our T2/T3 interim):** after every accepted step the engine
  queued TUMBLE when the recorded AOA exceeded the 17.5 deg stall angle AND the recorded
  CG lay aft of the recorded CP. One step was enough, so a gust or the rail-exit
  transient of a STABLE rocket in a steady crosswind tumbled it (under thrust: abort
  TUMBLE_UNDER_THRUST), and the CP it compared is produced by a model outside its
  envelope at exactly those angles.
- **Change:** upstream's `TumbleDetector`, nested as `SimulationStatus.TumbleDetector`
  (carve.mjs refuses orphan patch files, so no new `TumbleDetector.java`). It low-pass
  filters the recorded AOA (rad) with `tau = 2 periods * 2 pi / omega_n` clamped to
  [0.05, 2] s (0.05 s when omega_n is NaN/zero/negative/non-finite), and the branch is
  tumbling while the filtered AOA exceeds 60 deg. Samples on the guide, below 1 Pa
  dynamic pressure, with a non-finite input or with no time advance HOLD the value (no
  reset) and still advance the last time, so an unobservable gap is never integrated
  later; the first sample only establishes time. Our adaptation: finite-input guards.
  SimulationStatus carries the detector and a `separatedStage` flag, deep-copied by the
  copy constructor and by `clone()` (RK trial states never share it), NOT by
  `copyProperties` (a kinematics-only copy). The engine block after the apogee check:
  detector updated with the status time, `isLaunchRodCleared`, the recorded TYPE_AOA,
  airspeed = recorded Mach x recorded speed of sound, recorded density and recorded
  TYPE_NATURAL_FREQUENCY; tumbling -> TUMBLE at the status time; otherwise a LargeAOA
  warning when the recorded AOA > `getStallAngle()` (OR #3093 kept), the branch is not a
  separated stage and `recordWarnings()`. The `cg`, `cp`, `margin`, `cg > cp` lines are
  gone. Booster branches get `setSeparatedStage(true)` at STAGE_SEPARATION (the sustainer
  never). New replacement `Warning.java`: LargeAOA priority NORMAL -> LOW (type, text and
  value unchanged; the app only distinguishes HIGH, so nothing it shows moves).
- **Kept as upstream, stated:** the detector's time is the END-of-step status time while
  its data is the branch's last (k1, start-of-step) row - a bounded one-step sample lag,
  not the stale-k4 bug #3093 fixed. No ascent-only gate; the detector is not latched (the
  engine's switch to the tumble stepper is the latch). CP still enters, INDIRECTLY,
  through omega_n's lever arm (see the previous entry): the detector is not independent of
  aerodynamics, whatever upstream's class comment says.
- **Evidence:** `engine-java/src/test/java/info/openrocket/core/simulation/`
  `NaturalFrequencyTest.java` (6: type contract - symbol, UNITS_ROLL, STABILITY, ALL_TYPES
  order; storeData synthetic oracle sqrt(0.5*1.2*50^2*0.01*4*0.3/0.02) = 30 rad/s, v x2 ->
  x2, I_long x4 -> /2; rail 0, neutral 0, negative NaN; every non-finite/negative input
  NaN, including forward-CP cases where only the sign guard can say NaN; reported vs
  derivative CP decides NaN vs finite and so the 0.05 s fallback; a real ballasted flight
  where EVERY powered-ascent row matches an independent recomputation from its recorded
  fields, NaN where the predicted stiffness is negative), `TumbleDetectorTest.java` (9:
  tau = 4 pi/10 at omega 10 and the clamps/fallbacks; the exact exponential recurrence at
  0.005/0.01/0.05 s and alternating 0.01/0.04 s with the crossing strictly after
  tau ln 2 and within one step; first sample; brief 150 deg gust of 0.1 pitch period and a
  one-step 179 deg spike never tumble; 120/95 deg sustained do; rail, q 0.999/1/1.001 Pa,
  hold without reset, a 10 s low-q gap not integrated, invalid inputs, repeated/backward/
  non-finite time; copy independence), `TumbleReleaseIntegrationTest.java` (8, real
  BasicEventSimulationEngine: brief forced 150 deg gust with recorded CG > CP (the OLD
  comparator's trigger, asserted as a precondition) -> no TUMBLE, LOW LargeAOA, flight
  completes, two steps; sustained forced 120 deg with CP held AFT of CG -> powered abort
  TUMBLE_UNDER_THRUST, coast and descent TUMBLE, each after the minimum dwell and within the
  analytic bound, and at exactly the step a fresh detector replaying the recorded inputs
  crosses; detection dwell converges with step (0.11672 / 0.11552 / 0.11454 s at 0.005 /
  0.0025 / 0.00125 s, each within one step) and the k1-row lag is one accepted step;
  ballasted stable rocket, 0.5 m rod, steady 8 m/s crosswind: the old comparator fires at
  rail exit (0.119 s, AOA 29.8 deg, force-consistent CP 3.8 mm forward of CG) and the new
  kernel flies to 414.3 m (calm 434.3 m; 6 m/s control 420.6 m, old comparator silent);
  finless rocket still departs via the NaN fallback; separated flag suppresses only the
  warning; booster flagged, sustainer never; copy/clone inherit but never share,
  copyProperties excludes), `RecordedStallAngleTest.java` updated to the #3183 contract (a
  single forced row warns from its recorded AOA, LOW, never tumbles). JUnit: 70/70.
  Mutations (`.claude/t4-mutate.py`, specs `.claude/t4-mut-specs.py`, 24, each exit 1 and
  restored byte-exact): old behaviour combined (11 fail), instantaneous comparator (6), no
  rail gate, no q gate, reset on low q, Hz, always-minimum tau, clone shares, copy
  constructor shares, no booster flag, warning ignores flag, no producer, roll inertia,
  no sqrt, /2 pi, derivative CP, NORMAL priority, copyProperties copies, hold without
  time advance, first sample integrates, no rho/inertia/area sign guard, negative
  stiffness -> 0. TS: `packages/engine/src/tumbleRelease.test.ts` (full-series omega_n
  oracle, summary omits it, LOW LargeAOA through the bridge; 2 of 3 fail on the T3
  artifact, the summary test is a pin), `flightDataCsv.test.ts` (+1, fails without the
  metadata), `warningUnits.kernel.test.ts` priority pin NORMAL -> LOW. GoldenMain
  `tumbleReleaseScenarios` (7 rows, appended last; the forced sustained-coast row carries
  discrete outcomes, not event times, because JVM/TeaVM step-size drift in that violent
  flight measured 1.2e-9 / 2.4e-9 relative, over the unchanged 1e-9 budget).
- **Engine vitest guard (2026-10-11):** `packages/engine/src/tumbleDetector.test.ts` - the ballasted rocket
  off a 0.5 m rail in a steady 8 m/s: no abort, with the old comparator's trigger (AOA > stall, CG > CP)
  on the recorded ascent; calm with no recovery: TUMBLE after apogee with no old-comparator row before
  it. Both fail on T4's parent artifact (`8abf73e0`: TUMBLE_UNDER_THRUST at 0.119 s; the calm tumble
  taken at the first comparator row, 9.40 s).
- **Measured number changes (old = T3 artifact):** no existing golden row moved (439/439
  byte-identical). Ballasted stable rocket in a steady 8 m/s crosswind off a 0.5 m rod:
  previously aborted TUMBLE_UNDER_THRUST at rail exit; now completes to 414.3 m. Same
  rocket, calm, no recovery device: previously no TUMBLE, ground 19.858 s; now TUMBLE
  1.03 s after apogee (falls tail-first), ground 44.246 s (3 m/s wind: unchanged, it arcs
  over). Two-stage staging fixture's booster: TUMBLE 9.735 s (T3's interim comparator;
  T2: none, ground 23.285 s) -> 5.971 s, ground 22.418 -> 22.661 s. NOT corpus-measured
  in this stage.

### aerodynamics/barrowman/SymmetricComponentCalc.java - Rogers Kbf takes the Fleeman tangent-ogive nose wave drag above M0.8 (board row 87, "M3+ deficit on the shipped default"; approved by Eric 2026-10-11)

- **Status: SHIPPED** (fix/b5-kern, ported onto v0.178 from exp/b4-aero-ss `4ffcf7e3` + the row-1 parts of
  `b47baf1a`; the branch's research dumps under `validation/research-b4-aero-ss/` stay on the branch). Eric,
  2026-10-11: *"i approve your recommendations for 82-89, build it"*; the recommendation was Fable 5.1's "ship
  it as the default's nose drag, not behind a switch" (`docs/research/batch4-wave3-2026-10-11/fable-aero-ss.md`).
- **Defect (default model):** the shipped default (Rogers Kbf; the app flies it at every Mach unless the user picks
  Auto/Supersonic/Hybrid) runs the desktop OGIVE nose branch, whose supersonic wave drag is built from `sinphi`
  (slope over the aft 1 % of the nose) and collapses for a TANGENT ogive: nose pressure CD 0.00022 at M3 on the
  RM A53D02 nose against 0.053 on the Fleeman branch, which is the dominant term of the registered M3+ deficit
  (`open-items.md` section 3 item 7: all 17 `rma53d02 cd0-freeflight` gates above M2.9 red, recorded there as
  -23 % to -44 %; re-measured at v0.177 and again at v0.178, -16.9 % (M5.32) to -43.5 % (M7.19)).
  Supersonic has carried the fix since Phase 5 (entry above). No published Rogers method exists to port: the
  "version" Chuck Rogers published is RASAero II's own CD curve (`cd-rasaero-reference`, informational) and his
  measured "31 % low at Mach 3" figures; RASAero's equations are not public (Rogers & Cooper 2011 is the 1.0.2.0
  Users Manual and carries none).
- **The correlation, as printed.** Fleeman prints `(CD0)Body,Wave = (1.59 + 1.83/M^2) {tan^-1[0.5/(lN/d)]}^1.69,
  for M > 1. Based on Bonney reference, tan^-1 in rad` (E. L. Fleeman, *Maximizing Missile Flight Performance*,
  Georgia Tech short course, 9/10/2009, slide 5 - his own summary of *Tactical Missile Design*; the book itself
  was not opened in this sitting). The four-digit 1.586 / 1.834 that Fable recalled are the degree form
  (0.083 + 0.096/M^2)(theta_c/10 deg)^1.69 converted to radians (`docs/research/rasaero-supersonic-spec-2026-08-03.md`
  section 3b) and turn up in later papers that cite Fleeman; they differ from the printed pair by < 0.3 %. The
  kernel keeps the printed 1.59 / 1.83, unchanged since Phase 5. The degree form's stated validity is M ~1.2-4
  and theta_c < ~30 deg, i.e. l_N/d > ~0.87: a stubbier tangent ogive is outside it - under Supersonic since
  Phase 5 and now under Kbf too, where it charges MORE drag than the desktop curve (see the stubby-ogive entry,
  board row 89).
- **Change:** the OGIVE case takes `calculateFleemanNoseInterpolator` under `supersonicAero || rogersKbf`
  (nose, shape parameter >= 0.35, exactly Phase 5's scope); the above-table continuation runs under
  `supersonicAero || fleemanNose`, so conical/table-shape decays stay Supersonic-only. For Kbf without
  `supersonicAero` the desktop curve is also built (`kbfSubsonicNose`, via `forceClassicNose`) and Kbf charges
  it bit for bit at and below `KBF_NOSE_ONSET_MACH` = 0.8; over M0.8-1.0 the Fleeman drag-divergence tail's
  excess over it is smoothstepped in, whole at M1 where the curve meets the Fleeman bridge. Reason: subsonic body
  drag is parked (Eric, 2026-09-04) and the stubby-ogive subsonic floor is its own board row (89). A first build
  without that floor moved subsonic Kbf apogees by up to +0.4 % (removing the desktop flat clamp) and was
  withdrawn. Classic is untouched; Supersonic is untouched (its curve was already this one).
- **Tests:** `packages/engine/src/kbfOgiveWaveDrag.test.ts` (5): Kbf = Supersonic on tangent ogives L/D 3/4/6 at
  M2/3/5 and within 5 % of the correlation; Classic stays collapsed (< 0.005) and Kbf >= 10x it; Mach decay to
  the 1.59 asymptote; Kbf bit-identical to Classic at M0.1-0.8 for L/D 1/2/4 and equal to Supersonic at M1;
  conical and param-0.2 secant ogive stay classic. **Mutation:** on the v0.178 kernel (the fix absent, md5
  `2f71b37b`) 4 of 5 fail - the M0.8-floor test too, because base Kbf equals Classic at M0.95; only the scope
  test passes, by design.
- **Artifact:** md5 `2f71b37b38b20972dc4d31988e7f7ef5` (v0.178) -> `2356b2aa6d827b984ac579ca73d64d68`.
  difftest: 446 lines (294 bit-identical, 152 within tolerance). JUnit (`gradlew test`, JAVA_HOME set): 75/75.
- **Goldens (TeaVM GoldenMain before/after, 446 lines):** 7 move, all Kbf columns at M0.9/M1.5 or supersonic:
  `parity.airfoilsection` (Kbf column 0.65322 -> 0.76028, the Supersonic value), `podnozzle.{bare,pods,step}.{1,2}`.
  No Classic or Supersonic value and no flight line moves.
- **Scorecard (`validation/score.mjs`, 191 gates, v0.178 -> this):** Kbf **22 -> 41** (+19, none lost); Classic 13
  and Supersonic 83 byte-identical; Hybrid 79 -> 79 (16 gates closer, 9 away, no flip). Kbf gains: rma53d02
  M1.32/1.44/1.46/1.53/1.57 and M4.04/4.56/4.57/4.64/4.73/5.49/7.17/10.0; ARCAS supersonic CD Short M3.95/4.65,
  Short-nosection M2.95/3.95/4.65, Long M4.65. rma53d02 above M2.9: Kbf 0/17 -> 8/17 (Supersonic 7/17), error
  -16.9..-43.5 % -> -14.5..+15.0 %: M5.32 and M5.45 now read HIGH (+15.0 %, +11.3 %; FAIL before and after;
  RASAero II's own curve reads about +22 % on the M5.32 shot, and the cluster spreads 10 %), M10.01 +10.2 % (FAIL
  before and after). **Still low:** M1.95-4.0 sits 8-18 % low in Kbf, Supersonic and Hybrid alike (Kbf -9.5 to
  -18.1 %, Supersonic and Hybrid -8.2 to -18.1 %; Classic -31 to -38 %). Against Rogers' published curve
  (`cd-rasaero-reference`, informational, M2-M10) Kbf is now within +-0.02 at 7 of 9 points (M3 -0.028, M4
  -0.024); before, -0.036 to -0.081 at every point. Above M5 Kbf now reads ABOVE Supersonic (M10 0.110 vs 0.092)
  because Kbf's fin pressure drag clamps flat past the table while Supersonic's decays - its better M7-10 score is
  accidental, not validation. **Worse, measured:** Kbf transonic M1.05-1.15 on the three ARCAS cells moves
  0.01-0.033 further low (M1.05 Short 0.408 -> 0.381 against 0.685; the desktop's spurious bump at M1.05-1.10 was
  adding drag there; all already FAIL by 7-10 tolerances) - the one band where the default becomes LESS
  conservative on apogee; M0.9 rows +0.0013-0.0029 higher.
- **Flights (frozen 2026-10-04 inputs + real-inputs, v0.178 -> this):** Kbf LEM-IV 12,302 -> 11,934 ft (error
  +4.56 % -> +1.43 %), Blue Iguana Muskegon 18,507 -> 17,716 ft (+17.18 % -> +12.17 %), Blue Iguana URRG
  20,390 -> 19,475 ft (-4.49 %; no measured apogee in the set); Half Fast -0.04 % (-18.11 % -> -18.14 %, worse);
  Hybrid LEM-IV -0.23 % (better), Blue Iguana Muskegon +0.03 % (11.93 % -> 11.96 %, worse), Half Fast -0.04 %;
  WM Mach 2 and MESOS (Von Karman noses), Mamba and WM4 (subsonic) unchanged. Classic, Supersonic and Auto: every
  flight bit-identical.
- **Corpus (`docs/User files`, 138 files, 116 fly with the bundled motors; app import path, default launch
  conditions; Classic, Kbf, Auto, Supersonic and Hybrid):** Kbf - 43 of 110 completed flights move (6 aborted
  excluded), every one with peak Mach >= 0.844, none below. Peak M0.84-1.0: -0.003 % to -0.35 % (5 files).
  Peak M1.0-1.25: -1.25 % to +0.70 % (14; LOC2P1-1 +0.70 %, test01 +0.49 %, WM_4_Extreme.CDX1 +0.23 %,
  sssinglestageE063024 -1.25 %) - the desktop's spurious M1.05-1.10 nose bump is gone, so a flight peaking there
  can gain. Peak M1.25-3.3: -0.85 % to -8.31 % (24; OR vs RAS Test 1 -8.31 %, two stage L2 -8.25 %, Project Y
  -6.47 %, 50k -4.79 %, 4in WM Extreme.rkt -4.62 %). Two RASAero name-test files that tumble and abort (14/15
  CTI) read +8.17 %; their "apogee" is the abort altitude. Hybrid: 45 move, -0.53 % to +0.13 %. Auto: one file
  that stays below M0.9 and so flies Kbf (ninja_4in_75mm-MMT.ork, peak M0.84) -0.003 %. Classic and Supersonic:
  every corpus flight bit-identical. Static CP and CNa: unchanged on all 138 designs in every model (drag only).

### aerodynamics/barrowman/FinSetCalc.java - Supersonic transonic fin-CNa bridge ends at the fin's own linear-theory Mach, with the exact join slope (board row 88, "Supersonic transonic bridge under-predicts fin CNa, M1.05-1.38"; folds in the held superD fix; approved by Eric 2026-10-11)

- **Status: SHIPPED** (fix/b5-kern, ported onto v0.178 from exp/b4-aero-ss `b028c4ae` + the row-2 parts of
  `b47baf1a`; the research dumps stay on the branch). Eric, 2026-10-11: *"i approve your recommendations for
  82-89, build it"*; Fable 5.1: "approve Row 2 as a correction, not a safety regression"
  (`docs/research/batch4-wave3-2026-10-11/fable-aero-ss.md`). superD on its own stays HELD (Eric, 2026-10-09);
  this is the bridge rebuild that ruling asked for. Moves Supersonic/Hybrid (and Auto's supersonic re-fly) CNa and
  CP over M0.9-1.5; Classic and Kbf are bit-identical.
- **Defect:** with `supersonicAero` the quartic bridge from M0.9 always ran to M1.5, so every fin whose
  tip-corrected linear result is already valid lower down rode the bridge through the band where linear theory
  peaks. Army-Navy Basic Finner (A = 2): free-flight CNa 1.3-3.9 /rad (8-21 %) low over M1.056-1.377, 4 of 6 gates
  FAIL; CP up to 2.7 %L forward. And the bridge's top slope omitted the scale's own slope (superD, wt/superd) and
  the alpha terms' slopes while its top VALUE carried them.
- **Change (Supersonic only):** the analytic branch `ssaeroScale(M) * (K1 + K2 a + K3 a^2)` now starts at
  `ssBridgeTopMach() = clamp(sqrt(1 + 1/A^2), 1.2, 1.5)` (A = 2 span^2 / area): sqrt(1 + 1/A^2) is where
  A*beta = 1, from which 4/beta*(1 - 1/(2 A beta)) is exact for a rectangular wing (Jones and Cohen); the M1.2
  floor is the Mach this kernel already trusts linearised supersonic theory from, below which K2/K3 grow as
  beta^-4/beta^-7; the M1.5 cap keeps A <= 0.894 fins on the old top. The bridge is the same quartic
  (`PolyInterpolator`, cached per calc object) on [0.9, top] with the branch's value and its ANALYTIC Mach slope
  (`ssSupersonicCNaSlope`: product rule over the scale, `2M/(A beta^4)`-type term from superD, plus dK1, dK2, dK3).
  Above the top the branch expression is written exactly as Phase 1 wrote it, so M >= 1.5 is bit-identical.
  The classic/Kbf bridge is untouched (the dead `sscale` factor removed; the multiply by 1.0 was exact).
- **Limit (Fable, recorded with the ship decision):** the sqrt(1 + 1/A^2) validity Mach never decides for the
  validated fin - A = 2 gives 1.118, floored to 1.2 - so the anchors confirm "top 1.2 beats top 1.5 at A = 2" and
  the formula branch (A < 1.51) rests on the construction argument only. The Jones and Cohen criterion is a
  rectangular, supersonic-leading-edge result: a 45-degree-swept fin has a subsonic leading edge up to M1.41, where
  4/beta theory does not apply at all. That is a pre-existing limitation of the analytic branch, now reached at
  M1.2 instead of M1.5.
- **Not moved with the top, in any model:** CP-along-MAC (`calculateCPPos`) keeps the desktop/PR #3262
  interpolation over M0.5-2 (its band was never tied to the CNa bridge; it decides where on the MAC the fin's
  force acts, not how big it is), and roll damping (`calculateDampingMoment`) keeps its linear M0.9-1.5
  interpolation (roll only, no CP or CNa effect, no anchor to check it against). Both bands are FIXED - neither
  follows the per-fin top. (The batch-5 brief called both "the fixed M0.9-1.5 band"; the code has M0.5-2 for
  CP-along-MAC, as `b47baf1a` corrected.) Fable: after the change the band's only CP data sits 0.17 %L aft of the
  model's mean, so no CP-along-MAC change is indicated.
- **Tests:** `packages/engine/src/transonicFinCNa.test.ts` generalised to the per-fin top (12 tests): interior
  points on the quartic the endpoint data define, with the Supersonic top slope derived independently in the test;
  above the top CNa*beta/scale constant (A 0.4/0.8/1.0/1.6/3.2); value and slope continuous at the join at AoA 0
  and 2 deg; Classic/Kbf still end at M1.5. **Mutations** (rebuild each, on v0.178): the fix absent (the board
  row 87 kernel) -> 7 fail; drop the scale slope (superD defect) -> 6 fail; fixed M1.5 top -> 5 fail. (exp branch,
  not re-run here: drop the alpha-term slopes -> 1 fails, the AoA 2 join.)
- **Artifact:** md5 `2356b2aa6d827b984ac579ca73d64d68` (row 87) -> `18fef99ebe90d0186249a8e8de7e85b4`. difftest
  446 lines (294 bit-identical, 152 within tolerance). JUnit 75/75.
- **Goldens (TeaVM GoldenMain before/after):** 2 of 446 move: `ssaero.1.2` Supersonic CNa 17.5871 -> 21.5577
  (+22.6 %), CP 0.303170 -> 0.310916 m; `aero.forcecp.hybrid` 0.226941 -> 0.244285 m.
- **Scorecard:** Supersonic **83 -> 86**, Hybrid **79 -> 82**, Classic 13 and Kbf 41 byte-identical. Only
  basic-finner rows move (12 per model: 10 closer, 2 away). CNa M1.058/1.116/1.254 FAIL -> PASS (M1.056 still
  FAIL, -3.92 -> -2.17 against +-1.87); CP M1.116 FAIL -> PASS; **CP M1.056 PASS -> FAIL** (+0.54 -> +1.72 %L
  against +-1.5), CP M1.254 PASS stays PASS (-0.03 -> +1.23 %L). The one lost gate is data scatter, not a
  regression: the shots at M1.056 and M1.058 read 82.0 and 83.6 %L - 1.6 %L apart, more than the +-1.5 tolerance
  - and the model reads 83.72 / 83.76 %L for both. Over the six M1.05-1.38 CP points the Supersonic mean error goes
  from **-0.89 %L (forward of the data) to +0.17 %L (aft)**, RMS 1.41 -> 1.26 %L: a residual non-conservative bias
  of 0.017 cal on that L = 10 cal body.
- **Static CP, corpus (`docs/User files`, 138 designs, Supersonic and Hybrid, M0.95-1.5; Classic and Kbf CP and
  CNa unchanged on all 138):** 135 of 138 designs move in each model. Largest shift per design (Supersonic): aft
  > 0.25 cal on 16, aft 0.05-0.25 cal on 80, within 0.05 on 11, forward > 0.05 cal on 28 (low-AR fins whose top
  stays M1.5, where the superD slope lowers the bridge). **Median +0.13 cal aft** (AFT = the app shows MORE
  margin), range -0.30 to **+0.95 cal** (`TRF RASAero Files/38mm_thought experiment.CDX1` at M1.15, CNa +13.9 %);
  next `38-54 2-stage.ork` +0.66, the two `StratoSpear_3Dprint 2-stage` CDX1s +0.55, `SS Wild Bash` +0.53 (three
  files). A design with about 1 cal of margin at M1.15 can now show about 2. Hybrid: the same counts, maximum
  +0.91 cal on the same file.
- **Flights (frozen inputs):** apogee within 0.006 % on every tester flight (LEM-IV, Blue Iguana x2, WM Mach 2,
  Half Fast, MESOS; Auto, Supersonic and Hybrid); Classic and Kbf bit-identical.
- **Corpus apogees (116 flown; 3 aborted excluded; against the row-87 kernel):** Supersonic = Auto 74 move,
  -0.18 % (two stage L2, peak M3.2) to +0.10 % (50k), every other within 0.04 %; Hybrid 74 move, -0.15 % to
  +0.12 % (the two `38-54 2-stage` files). Classic and Kbf: no CP, CNa or CD change on any of the 138 designs.

### aerodynamics/barrowman/SymmetricComponentCalc.java - the C7 stubby-nose floor reaches OGIVE noses, held at every tabulated Mach (board row 89, "the stubby-nose remainder"; gated `rogersKbf || supersonicAero`; approved by Eric 2026-10-11)

- **Status: SHIPPED** (fix/b5-kern; ported by hand onto v0.178 + board rows 87/88 from exp/b4-aero-wave
  `e51c9aeb` ONLY - that commit sat on `b79e013e` (boat-tail TR R-100 eq. (1)), which does NOT ship, nor do
  `c55f3b2d` (cube-law base), `0cb9fb33` (stubby cone, PARKED) or the cone/secant/Hybrid text of `0a450a97`).
  Eric, 2026-10-11: *"i approve your recommendations for 82-89, build it"*; Fable 5.1: "approve as a stated scope
  extension of C7" (`docs/research/batch4-wave3-2026-10-11/fable-aero-wave.md`).
- **Defect:** the C7 floor (v0.103, Eric's ruling 2026-09-04: a third of the file's own conical value
  0.8/(1+4f^2), tapering to zero by L/D 1.8) was scoped to the four stored-table shapes. A stubby TANGENT ogive
  read 0.005 at L/D 0.5 under Kbf and Supersonic: its curve is built from `sinphi` over the aft 1 %, ~0 for any
  tangent shape. A tangent ogive at L/D 0.5 is geometrically a hemisphere (ogive radius (R^2+L^2)/2R = R when
  L = R), the shape TIR-100 measures at +0.10 / +0.02 and DeMar at +0.07 / +0.03 / 0.00 - the bracket the floor
  was set into.
- **Change:** `applyStubbyNoseFloor(..., ogiveShape)` - OGIVE noses take the same floor, same constants; a
  secant ogive's steeper aft slope already charges more wherever it is cone-like, so max() leaves it alone. For an
  ogive the floor is held at EVERY tabulated Mach of the curve it is applied to, not only below the first
  tabulated point, so the classic branch's ~0 values cannot drop it near M1. Classic never reaches the floor
  (gate `rogersKbf || supersonicAero`).
- **How it combines with board row 87 (measured here, not on the exp branch):** since row 87 a tangent or
  near-tangent ogive (shape parameter >= 0.35) takes the Fleeman branch above M1 under Kbf as well as Supersonic,
  and that branch is far above the floor (L/D 0.5: 0.53 at M1, 1.60 at M1.5), so above M1 max() changes nothing
  in any model. What the floor moves is: Kbf's kept desktop curve (`kbfSubsonicNose`) at and below M0.8 and the
  M0.8-1.0 blend built on it; Supersonic's subsonic Fleeman fit where it sits under the floor; Hybrid through
  both. The every-Mach hold therefore bites on no ogive in the shipped combination - the curves it holds above
  M1 are either the unused part of `kbfSubsonicNose` or a secant ogive (< 0.35) already above the floor - and no
  test can see it; it stays as built, harmless. Fable's caveat "under Kbf the hemisphere is 0.123 flat at M1.5
  where Supersonic charges 1.60, ~10x low" was measured without row 87 and no longer holds: Kbf now charges the
  same 1.60. That value is the Fleeman correlation outside its published range (l_N/d > ~0.87); a modified-
  Newtonian hemisphere at M1.5 is about Cp_max/2 = 0.77, so it errs high (more drag, lower apogee).
- **Measured, isolated nose pressure CD (nose + 0.6 m body, base-area referenced), tangent ogive, row 88 ->
  this:** Kbf M0.3: L/D 0.5 0.0050 -> **0.1230**; 1.0 0.0040 -> 0.0369; 1.5 0.0030 -> 0.0081; 2.0 unchanged.
  Kbf M0.8 the same; Kbf M0.9 (blend) L/D 0.5 0.1847 -> 0.2437, 1.0 0.0515 -> 0.0679, 1.5 0.0162 -> 0.0188.
  Supersonic M0.3: 0.0069 / 0.0000 / 0.0000 -> 0.1230 / 0.0369 / 0.0081 (M0.8 and up unchanged except L/D 1.5
  at M0.8, 0.0062 -> 0.0081). Hybrid follows Kbf below M0.8 and blends above. M1.0 and up: unchanged in every
  model. Secant ogives with shape parameter 0, 0.2, 0.3 and 0.5 at L/D 0.5-2.0: unchanged in every model.
  Classic: unchanged everywhere.
- **Tests:** `packages/engine/src/orkEngine.test.ts`, *stubby tangent ogives carry the stubby-nose floor* (4):
  the floor subsonically at L/D 0.5/1.0/1.5 under Kbf and Supersonic; at or above the floor through the M0.8-1.0
  blend and above M1 under Kbf (M0.8/0.85 are the guard - re-pointed from the exp branch's M0.95-2.5, which row 87
  now satisfies on its own); zero effect above L/D 1.8 and in Classic; a cone-like secant ogive keeps its own
  larger value. **Mutation:** on the row-88 kernel (the floor absent) 2 of 4 fail (the first two); the last two
  hold by design. Row 87's `kbfOgiveWaveDrag.test.ts` M0.8 test now expects the floor at L/D 1 (Kbf =
  max(Classic, floor) there) and Classic bit for bit at L/D 2 and 4; it failed on this kernel until updated.
- **Harness:** new GoldenMain sweep `stubby.ogive` (Kbf, L/D 0.5, M0.3/0.9/1.1/1.5): 0.1230 / 0.2437 / 0.9345 /
  1.5978 pressure. Goldens 446 -> 450 lines, no existing line moves. difftest 450 lines (298 bit-identical, 152
  within tolerance). JUnit 75/75.
- **Artifact:** md5 `18fef99ebe90d0186249a8e8de7e85b4` (row 88) -> `85016ffe3016655be78fc32d0e0480b5`.
- **Scorecards (191 gates):** all four models byte-identical (no harness nose is below L/D 1.8).
- **Flights (frozen inputs):** only LEM-IV moves (pod-set noses at L/D 1.0): Kbf 11,934 -> 11,910 ft (+1.43 % ->
  +1.23 % against the 4 Oct reference), Auto = Supersonic 11,938 -> 11,923 ft (+1.47 % -> +1.34 %), Hybrid
  11,932 -> 11,909 ft (+1.42 % -> +1.22 %); research-input LEM-IV (measured 11,755 ft) Kbf +3.22 % -> +3.02 %,
  Supersonic +3.13 % -> +2.99 %, Hybrid +3.21 % -> +3.01 %. Classic and every other flight bit-identical.
- **Corpus (`docs/User files`, 116 flown with the bundled motors, app import path, default launch conditions;
  against the row-88 kernel):** 6 files move in Kbf, Auto, Supersonic and Hybrid, all DOWN (more drag): `pringles
  2 - baseconehack.ork` (tangent ogive L/D 1.33, peak M0.20) Kbf -1.29 %, Supersonic -1.66 %; `LEM-IV.ork` and its
  two copies (pod-set ogives at L/D 1.0, peak M0.53 on its own motor) -0.26 % / -0.29 %; `ninja_4in_75mm-MMT.ork`
  (L/D 0.5, peak M0.84) -0.15 % / -0.07 %; `ninja_4in_54mm-MMT.ork` (L/D 0.5, peak M1.26) -0.09 % / -0.06 %.
  Classic: every flight bit-identical. Static CP and CNa: unchanged on all 138 designs in every model.

### aerodynamics/barrowman/SymmetricComponentCalc.java - Kbf's M0.8-1.0 ogive-nose blend is the SIGNED one, so a secant ogive no longer steps down at M1 (exp/b6-aero item 1, board Tier 2 "Supersonic tangent-ogive nose pressure drag below M1"; EXP, not shipped - SHIPPED v0.180 - Eric, 2026-10-11: "Ship it")

- **Status: SHIPPED v0.180** (built on `exp/b6-aero` `98f796d0` from v0.179 `39581274`; Fable-verified; Eric's yes 2026-10-11). Repairs a step row 87 (v0.179) introduced.
- **What the board row described, re-measured on v0.179** (isolated nose + 0.6 m tube, base-area referenced,
  `noseprobe2.mjs`): a TANGENT ogive (shape parameter 1) under Supersonic reads ~0 below M0.7 (L/D 3: 0.00000 at
  M0.5, 0.00017 at M0.7) where Classic and Kbf keep the desktop flat clamp (0.00162), and 0.0176 at M0.95 where
  Kbf now reads 0.0151 (row 87 blends the same tail in from M0.8). Mechanism: below M1 the Fleeman bridge's
  interpolator gets the DESKTOP subsonic construction - `calculateNoseInterpolator`'s `Cd = a*M^b + Cd(M=0)`, a and
  b "computed to fit the drag coefficient and its derivative at the lower bound of the transonic method", with
  `Cd(M=0) = 0.8 sin^2(phi)` (OpenRocket technical documentation, *Nose cone pressure drag*, citing the Handbook of
  Supersonic Aerodynamics p. 237) - applied to the Phase-5 bridge's M1 point (0.30 x its M1.3 value) and its capped
  sonic slope. That is the curve the Phase 5 entry did not describe. It is desktop's own method on Fleeman's
  endpoint; its ~0 below M0.7 is what that document says the method intends ("a zero pressure drag for all nose cone
  shapes that have a smooth transition to the body"), and what the TR R-100 streamlined tables in this file show (0
  below M0.9 for von Karman and LV-Haack, below M0.95 for parabolic). Kbf's 0.00162 is the desktop clamp: the
  classic tangent-ogive curve skips that fit (desktop fits only when the M1 value exceeds Cd(M=0) by 0.01, and a
  tangent ogive's sinphi-driven M1 value is ~0.001-0.002) and holds its M1 value flat. The Supersonic curve rises earlier than those tables (0.20 x its M1 value at M0.9 against their 0).
  Subsonic body drag is parked (Eric, 2026-09-04), so the Supersonic curve is LEFT AS IS and recorded here.
- **The defect found re-measuring it (default model, shipped v0.179):** on a SECANT ogive the desktop curve is not
  collapsed - its aft slope is real - so just below M1 it can sit far ABOVE the Fleeman tail (shape parameter 0.5,
  L/D 3: 0.0902 against 0.0313 at M1). Row 87 blended in only the tail's EXCESS, `max(0, tail - desktop)`, so Kbf
  stayed on the desktop curve right up to M1 and dropped onto the Fleeman bridge there: a STEP in nose pressure CD
  at M1 of -0.059 (parameter 0.5, L/D 3), up to **-0.111** (parameter 0.35, L/D 1) - at every L/D 1-6 for shape
  parameter 0.35-0.6, at L/D 2-6 for 0.7-0.8, at L/D 6 for 0.9 (-0.0035); none on a tangent ogive (`stepprobe.mjs`).
  Hybrid has half the step (it blends the Kbf endpoint).
  Supersonic is continuous (its curve is the tail itself). Row 87's own text said the curve "meets the Fleeman
  bridge continuously"; that holds only where desktop <= tail, i.e. tangent and near-tangent ogives.
- **Change:** the blend is `desktop + s * (tail - desktop)`, s the same smoothstep over M0.8-1.0 - signed. It is
  whole at M1 either way, so Kbf meets the bridge continuously for every ogive. No new constant (M0.8 and the
  smoothstep are row 87's). Classic: `kbfSubsonicNose` exists only under `rogersKbf && !supersonicAero`, untouched.
  Supersonic: untouched. Kbf at and below M0.8: bit for bit as before.
- **Residual, measured (`dipprobe.mjs`, M0.8-1.1, 0.005 steps):** largest single-step fall 0.106 -> 0.0017. Where the
  desktop curve rises steeply and the tail sits well under it (parameter 0.35-0.5, L/D 1-2), the blend has a shallow
  dip before M1: at most 0.019 below its running peak in Kbf (parameter 0.35, L/D 1.5) and 0.022 in Hybrid (parameter 0.35, L/D 1); none at parameter >= 0.6 below
  L/D 6. Kbf on such a nose now charges LESS transonic drag over M0.85-1.0 than v0.179 (parameter 0.5, L/D 3, M0.95:
  0.0491 -> 0.0218) - drag v0.179 then dropped at M1 anyway.
- **Tests:** `packages/engine/src/kbfOgiveWaveDrag.test.ts`, *Kbf and Hybrid nose drag is continuous at M1 on secant
  ogives, between the desktop and Fleeman tails below it*: |CD(M1.0) - CD(M0.9999)| < 0.002 in Kbf and Hybrid,
  shape parameter 0.35/0.5/0.7/0.8 x L/D 1/2/3/6, and over M0.85-0.975 Kbf between the desktop and Supersonic
  values. **Mutation:** on the v0.179 kernel (md5 `85016ffe`, the `max(0, ...)` blend) it fails (step 0.111 at
  parameter 0.35, L/D 1); the five row-87 tests pass on both.
- **Artifact:** md5 `85016ffe3016655be78fc32d0e0480b5` (v0.179) -> `a3dc46bb6922c2d17d9e7e018849318e`. difftest 450 lines
  (298 bit-identical, 152 within tolerance). TeaVM GoldenMain: all 450 lines identical before and after (no golden
  carries a secant ogive in Kbf).
- **Scorecards (191 gates):** Classic 13, Kbf 41, Supersonic 86, Hybrid 82 - all four byte-identical (no harness nose
  is a secant ogive).
- **Flights (frozen inputs):** every scored flight within 0.002 % in every model (largest: Half Fast Hybrid -0.00107 %; tangent ogives do move, by integration-level amounts, from the sliver at
  M0.80-0.82 where the tail sits a hair under the clamp); Classic, Supersonic and Auto bit-identical.
- **Corpus (`docs/User files`, 138 designs, 116 flown with the bundled motors):** no corpus nose is a secant ogive
  in the affected range (71 files carry tangent ogives, 5 the default parameter; none 0.35-0.99). Static CD, CP and
  CNa at M0.3-2.0 (0.05 grid): unchanged on all 138 in every model. Flights: Classic, Supersonic and Auto 0 move;
  Kbf 42 of 113 move (116 flown; three abort at 0 ft), -0.014 % to +0.005 %; Hybrid 42 move, -0.003 % to +0.117 %. The largest, `50k.CDX1` (Hybrid
  +0.117 %, Kbf -0.014 %), comes from a nose-CD change of 2.6e-6 at M0.82 and nothing else: its peak Mach moves
  2.7896 -> 2.7921, i.e. the adaptive step sequence of that two-stage flight changed, which is integration noise of
  that size, not physics.
