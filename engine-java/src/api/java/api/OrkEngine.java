package api;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.teavm.jso.JSExport;

import info.openrocket.core.aerodynamics.AerodynamicForces;
import info.openrocket.core.aerodynamics.BarrowmanCalculator;
import info.openrocket.core.aerodynamics.BarrowmanCalculator.BodyBaseCandidate;
import info.openrocket.core.aerodynamics.BarrowmanCalculator.PitchDampingCandidate;
import info.openrocket.core.aerodynamics.BarrowmanCalculator.BoatTailCandidate;
import info.openrocket.core.aerodynamics.BarrowmanCalculator.PressureThrustTailoff;
import info.openrocket.core.aerodynamics.FlightConditions;
import info.openrocket.core.document.Simulation;
import info.openrocket.core.logging.SimulationAbort;
import info.openrocket.core.logging.WarningSet;
import info.openrocket.core.masscalc.MassCalculator;
import info.openrocket.core.masscalc.RigidBody;
import info.openrocket.core.models.atmosphere.ExtendedISAModel;
import info.openrocket.core.models.gravity.WGSGravityModel;
import info.openrocket.core.models.wind.MultiLevelPinkNoiseWindModel;
import info.openrocket.core.models.wind.PinkNoiseWindModel;
import info.openrocket.core.models.wind.WindModel;
import info.openrocket.core.motor.IgnitionEvent;
import info.openrocket.core.motor.Manufacturer;
import info.openrocket.core.motor.Motor;
import info.openrocket.core.motor.MotorConfiguration;
import info.openrocket.core.motor.ThrustCurveMotor;
import info.openrocket.core.rocketcomponent.AxialStage;
import info.openrocket.core.rocketcomponent.BodyTube;
import info.openrocket.core.rocketcomponent.ComponentAssembly;
import info.openrocket.core.rocketcomponent.FlightConfiguration;
import info.openrocket.core.rocketcomponent.FlightConfigurationId;
import info.openrocket.core.rocketcomponent.InnerTube;
import info.openrocket.core.rocketcomponent.InstanceMap;
import info.openrocket.core.rocketcomponent.MotorMount;
import info.openrocket.core.rocketcomponent.NoseCone;
import info.openrocket.core.rocketcomponent.Parachute;
import info.openrocket.core.rocketcomponent.Rocket;
import info.openrocket.core.rocketcomponent.RocketComponent;
import info.openrocket.core.rocketcomponent.StageSeparationConfiguration;
import info.openrocket.core.rocketcomponent.Transition;
import info.openrocket.core.rocketcomponent.TrapezoidFinSet;
import info.openrocket.core.simulation.BasicEventSimulationEngine;
import info.openrocket.core.simulation.FlightData;
import info.openrocket.core.simulation.FlightDataBranch;
import info.openrocket.core.simulation.FlightDataType;
import info.openrocket.core.simulation.FlightEvent;
import info.openrocket.core.simulation.SimulationConditions;
import info.openrocket.core.simulation.exception.SimulationException;
import info.openrocket.core.material.Material;
import info.openrocket.core.util.Coordinate;
import info.openrocket.core.util.GeodeticComputationStrategy;
import info.openrocket.core.util.WorldCoordinate;

/**
 * JS-facing engine facade (@JSExport). Handle-based API: components live in
 * a registry and are addressed by integer handles; parameters are primitives
 * or arrays; results are JSON strings (built by hand — no JSON library in
 * the kernel). All values SI (meters, kilograms, seconds, newtons), angles
 * in radians — conversions belong to the caller. Documented exceptions:
 * launchLatitude/launchLongitude are DEGREES (WorldCoordinate's own unit)
 * and getDragSweep's aoaDeg is degrees (converted here).
 */
public final class OrkEngine {

    private static final Map<Integer, Object> HANDLES = new HashMap<>();
    private static final Map<Integer, List<Integer>> DERIVED_HANDLES = new HashMap<>();
    private static int nextHandle = 1; // MONOTONIC: reset() never rewinds it - see unknownOrStale()

    private OrkEngine() {}

    /**
     * Entry point: delegates to the golden harness (differential testing).
     * Having OrkEngine as mainClass makes it reachable so the @JSExport
     * statics survive TeaVM's dead-code elimination.
     */
    public static void main(String[] args) {
        harness.GoldenMain.main(args);
    }

    private static int register(Object o) {
        int h = nextHandle++;
        HANDLES.put(h, o);
        return h;
    }

    private static int register(Object o, int parentHandle) {
        int h = register(o);
        DERIVED_HANDLES.computeIfAbsent(parentHandle, k -> new java.util.ArrayList<>()).add(h);
        return h;
    }

    /** Frees only this rocket and every handle derived from it. Idempotent after reset. */
    @JSExport
    public static void releaseRocket(int rocketHandle) {
        Object o = HANDLES.get(rocketHandle);
        if (o == null) return;
        if (!(o instanceof RocketCtx)) {
            throw new IllegalArgumentException("Expected a rocket handle: " + rocketHandle);
        }
        List<Integer> pending = new java.util.ArrayList<>();
        pending.add(rocketHandle);
        for (int i = 0; i < pending.size(); i++) {
            int handle = pending.get(i);
            List<Integer> children = DERIVED_HANDLES.remove(handle);
            if (children != null) pending.addAll(children);
            HANDLES.remove(handle);
        }
        // nextHandle remains monotonic, so stale handles can never alias a new object.
    }

    private static Object get(int handle) {
        Object o = HANDLES.get(handle);
        if (o == null) {
            throw unknownOrStale(handle);
        }
        return o;
    }

    /** Testing hook: the underlying Rocket for a rocket handle (harness use). */
    public static Rocket getRocketForTesting(int rocketHandle) {
        return ((RocketCtx) get(rocketHandle)).rocket;
    }

    /** Frees every handle (rockets, components, motors); the numbering carries on. */
    @JSExport
    public static void reset() {
        HANDLES.clear();
        DERIVED_HANDLES.clear();
        // nextHandle is deliberately NOT rewound (audit 2026-09-22) - see unknownOrStale().
    }

    /**
     * The length unit the user works in ("mm", "cm", "m", "in", "ft"). The kernel
     * decides an airframe diameter step, and a gap or overlap between airframe
     * parts, by comparing the two values as display strings in this unit
     * (BarrowmanCalculator's DISCONTINUITY / GAP / OVERLAP checks), as desktop
     * does in its own unit. Left at the kernel's startup default, cm, an inch user
     * on a 4 in airframe was warned only at a 0.5 mm step where desktop in inches
     * warns at 0.019 mm (openrocket/openrocket#3285). Only string formatting
     * reads this; no number the kernel computes depends on it. An unknown symbol
     * leaves the unit unchanged.
     */
    @JSExport
    public static void setLengthUnit(String symbol) {
        try {
            info.openrocket.core.unit.UnitGroup.UNITS_LENGTH.setDefaultUnit(symbol);
        } catch (IllegalArgumentException e) {
            // keep the current unit
        }
    }

    /**
     * Work counters since the last call, which this call zeroes, as JSON:
     * {"structureScanSteps":n,"geometryChecks":m,"siblingScanSteps":s,
     * "messageScanSteps":w,"stageScanSteps":t}. structureScanSteps is how
     * many child-list entries RocketComponent's structure check and
     * getChildPosition scanned; geometryChecks is how many times
     * BarrowmanCalculator.checkGeometry ran; inlinePodBaseCovers counts
     * geometric base-cover evaluations; siblingScanSteps is how many
     * siblings the fin-interference count and a centering ring's automatic
     * inner radius visited; messageScanSteps is how many stored warnings a new
     * one was compared against; stageScanSteps is how many stage numbers and
     * stage flags the stage bookkeeping (Rocket, FlightConfiguration) probed.
     * Counts, not timings, so a test can hold a build to work linear in its
     * parts on any machine (2026-10-11, patches/LEDGER.md). Nothing in the
     * kernel reads them.
     */
    @JSExport
    public static String takeWorkCounters() {
        String json = "{\"structureScanSteps\":" + RocketComponent.structureScanSteps
                + ",\"geometryChecks\":" + BarrowmanCalculator.geometryCheckCalls
                + ",\"inlinePodBaseCovers\":" + BarrowmanCalculator.inlinePodBaseCovers
                + ",\"siblingScanSteps\":" + RocketComponent.siblingScanSteps
                + ",\"messageScanSteps\":" + info.openrocket.core.logging.MessageSet.messageScanSteps
                + ",\"stageScanSteps\":" + info.openrocket.core.rocketcomponent.Rocket.stageScanSteps + "}";
        RocketComponent.structureScanSteps = 0;
        BarrowmanCalculator.geometryCheckCalls = 0;
        BarrowmanCalculator.inlinePodBaseCovers = 0;
        RocketComponent.siblingScanSteps = 0;
        info.openrocket.core.logging.MessageSet.messageScanSteps = 0;
        info.openrocket.core.rocketcomponent.Rocket.stageScanSteps = 0;
        return json;
    }

    // ---------- Rocket construction ----------

    /** Creates a rocket with one stage and a dedicated flight configuration. Returns rocket handle. */
    @JSExport
    public static int newRocket() {
        Rocket rocket = new Rocket();
        AxialStage stage = new AxialStage();
        rocket.addChild(stage);
        FlightConfigurationId fcid = new FlightConfigurationId();
        rocket.createFlightConfiguration(fcid);
        rocket.setSelectedConfiguration(fcid);
        rocket.enableEvents();
        return register(new RocketCtx(rocket, stage, fcid));
    }

    /**
     * Builds a complete rocket from a JSON component tree (P2.1 API):
     * { "name": "...", "components": [ {"type": "nosecone", "id": "n1", ...,
     *   "children": [...]}, ... ] }
     *
     * Multi-stage (P3): the top level may instead be STAGE nodes —
     * { "components": [ {"type":"stage", "name":"Sustainer", "children":[...]},
     *   {"type":"stage", "name":"Booster", "separationEvent":"ejection",
     *    "separationDelay":0, "children":[...]} ] }
     * Stage 0 is the top (sustainer); order matches the desktop. A top level
     * WITHOUT stage nodes keeps the legacy meaning: children of one implicit
     * stage. Mixing stage and component nodes at the top level is an error.
     * separationEvent: launch|ignition|burnout|ejection|upperignition|
     * altitudeascending|apogee|altitudedescending|never (desktop default:
     * ejection).
     *
     * Components with an "id" can be addressed later (setMotorById).
     * Returns rocket handle; throws with a descriptive message on bad input.
     */
    @JSExport
    public static int buildRocket(String treeJson) {
        Map<String, Object> tree = JsonLite.parseObject(treeJson);
        Rocket rocket = new Rocket();
        String name = JsonLite.str(tree, "name", null);
        if (name != null) {
            rocket.setName(name);
        }

        Object comps = tree.get("components");
        List<?> topLevel = comps instanceof List ? (List<?>) comps : java.util.Collections.emptyList();
        boolean staged = false;
        for (Object o : topLevel) {
            if (o instanceof Map && "stage".equals(((Map<?, ?>) o).get("type"))) {
                staged = true;
                break;
            }
        }

        Map<String, RocketComponent> ids = new HashMap<>();
        java.util.List<Runnable> settle = new java.util.ArrayList<>();
        WarningSet buildWarnings = new WarningSet();
        AxialStage firstStage = null;
        if (staged) {
            for (Object o : topLevel) {
                if (!(o instanceof Map) || !"stage".equals(((Map<?, ?>) o).get("type"))) {
                    throw new IllegalArgumentException(
                            "Top level mixes stage and component nodes — with stages, EVERY top-level node must be a stage");
                }
                @SuppressWarnings("unchecked")
                Map<String, Object> stageNode = (Map<String, Object>) o;
                AxialStage stage = new AxialStage();
                String stageName = JsonLite.str(stageNode, "name", null);
                if (stageName != null) {
                    stage.setName(stageName);
                }
                rocket.addChild(stage);
                if (firstStage == null) {
                    firstStage = stage;
                }
                String stageId = JsonLite.str(stageNode, "id", null);
                if (stageId != null) {
                    ids.put(stageId, stage);
                }
                applySeparationConfig(stage, stageNode);
                // A stage carries mass/CG/Cd overrides like any other
                // component — desktop OpenRocket's "override for the whole
                // stage". The factory applies these for components it
                // builds; the stage is built here, so it needs the call too.
                ComponentFactory.applyOverrides(stage, stageNode);
                buildWarnings.addAll(ComponentFactory.attachChildren(stage, stageNode, ids, settle));
            }
            if (firstStage == null) {
                throw new IllegalArgumentException("Staged rocket has no stages");
            }
        } else {
            firstStage = new AxialStage();
            rocket.addChild(firstStage);
        }

        FlightConfigurationId fcid = new FlightConfigurationId();
        rocket.createFlightConfiguration(fcid);
        rocket.setSelectedConfiguration(fcid);

        RocketCtx ctx = new RocketCtx(rocket, firstStage, fcid);
        ctx.ids.putAll(ids);
        ctx.buildWarnings.addAll(buildWarnings);
        if (!staged) {
            // The root node's "components" behave like children of the stage.
            Map<String, Object> stageNode = new java.util.LinkedHashMap<>();
            stageNode.put("children", tree.get("components"));
            ctx.buildWarnings.addAll(ComponentFactory.attachChildren(firstStage, stageNode, ctx.ids, settle));
        }

        // The first event puts every part at its real station. Then the dimensions that
        // depend on stations and neighbours are set, silently, parents first, and a second
        // event tells the configurations. One event per setter would be quadratic in parts.
        // The placing itself can take two rounds: a clipped transition keeps the profile that
        // it worked out in the first one, when a pod behind it had not reached its place yet.
        rocket.enableEvents();
        if (!settle.isEmpty()) {
            rocket.fireComponentChangeEvent(info.openrocket.core.rocketcomponent.ComponentChangeEvent.AEROMASS_CHANGE);
            rocket.enableEvents(false);
            for (Runnable dimension : settle) {
                dimension.run();
            }
            rocket.enableEvents();
        }
        return register(ctx);
    }

    /**
     * Per-stage separation trigger/delay (defaults preserved when absent).
     * Package-private so ComponentFactory can reuse it for a parallelstage
     * (ParallelStage IS an AxialStage) — no duplication.
     */
    static void applySeparationConfig(AxialStage stage, Map<String, Object> stageNode) {
        // RASAero power-on base-drag: per-stage nozzle exit diameter (metres).
        // Applies to every stage (incl. the sustainer), so read it before the
        // separation-only early return below. Absent/0 => power-off (no effect).
        double nozzleExitDiameter = JsonLite.dbl(stageNode, "nozzleExitDiameter", Double.NaN);
        if (!Double.isNaN(nozzleExitDiameter)) {
            stage.setNozzleExitDiameter(nozzleExitDiameter);
        }

        String event = JsonLite.str(stageNode, "separationEvent", null);
        double delay = JsonLite.dbl(stageNode, "separationDelay", Double.NaN);
        double altitude = JsonLite.dbl(stageNode, "separationAltitude", Double.NaN);
        if (event == null && Double.isNaN(delay) && Double.isNaN(altitude)) {
            return;
        }
        StageSeparationConfiguration sep = new StageSeparationConfiguration();
        if (event != null) {
            sep.setSeparationEvent(separationEventOf(event));
        }
        if (!Double.isNaN(delay)) {
            sep.setSeparationDelay(delay);
        }
        if (!Double.isNaN(altitude)) {
            sep.setSeparationAltitude(altitude);
        }
        // Default (not per-fcid): applies to the flight configuration created
        // right after the stages, and to any future one.
        stage.getSeparationConfigurations().setDefault(sep);
    }

    private static StageSeparationConfiguration.SeparationEvent separationEventOf(String name) {
        switch (name.toLowerCase().replace("_", "")) {
            case "launch": return StageSeparationConfiguration.SeparationEvent.LAUNCH;
            case "ignition": return StageSeparationConfiguration.SeparationEvent.IGNITION;
            case "burnout": return StageSeparationConfiguration.SeparationEvent.BURNOUT;
            case "ejection": return StageSeparationConfiguration.SeparationEvent.EJECTION;
            case "upperignition": return StageSeparationConfiguration.SeparationEvent.UPPER_IGNITION;
            case "altitudeascending": return StageSeparationConfiguration.SeparationEvent.ALTITUDE_ASCENDING;
            case "apogee": return StageSeparationConfiguration.SeparationEvent.APOGEE;
            case "altitudedescending": return StageSeparationConfiguration.SeparationEvent.ALTITUDE_DESCENDING;
            case "never": return StageSeparationConfiguration.SeparationEvent.NEVER;
            default:
                throw new IllegalArgumentException("Unknown separation event: " + name);
        }
    }

    /** Attaches a motor to the identified mount component (see buildRocket ids). */
    @JSExport
    public static void setMotorById(int rocketHandle, String componentId, String designation,
            double diameter, double length, double[] times, double[] thrusts,
            double[] masses, double cgX, double ejectionDelay) {
        RocketCtx ctx = (RocketCtx) get(rocketHandle);
        RocketComponent comp = ctx.ids.get(componentId);
        // Inner tube OR a body tube flagged as a mount (min-diameter rockets) —
        // the kernel treats both through the MotorMount interface.
        if (!(comp instanceof MotorMount)) {
            throw new IllegalArgumentException(
                    "Component id '" + componentId + "' is not a motor mount");
        }
        applyMotor(ctx, (MotorMount) comp, designation, diameter, length,
                times, thrusts, masses, cgX, ejectionDelay);
    }

    /** shape: "ogive" | "conical" | "ellipsoid" | "power" | "parabolic" | "haack". Returns component handle. */
    @JSExport
    public static int addNoseCone(int rocketHandle, double length, double aftRadius,
            double thickness, String shape, double materialDensity) {
        RocketCtx ctx = (RocketCtx) get(rocketHandle);
        NoseCone nose = new NoseCone(shapeOf(shape), length, aftRadius);
        nose.setThickness(thickness);
        setBulkMaterial(nose, materialDensity);
        ctx.stage.addChild(nose);
        return register(nose, rocketHandle);
    }

    /** Returns component handle (children like fins/mounts attach to it). */
    @JSExport
    public static int addBodyTube(int rocketHandle, double length, double outerRadius,
            double thickness, double materialDensity) {
        RocketCtx ctx = (RocketCtx) get(rocketHandle);
        BodyTube tube = new BodyTube(length, outerRadius, thickness);
        setBulkMaterial(tube, materialDensity);
        ctx.stage.addChild(tube);
        return register(tube, rocketHandle);
    }

    @JSExport
    public static int addTrapezoidFins(int parentHandle, int finCount, double rootChord,
            double tipChord, double sweep, double height, double thickness, double materialDensity) {
        RocketComponent parent = (RocketComponent) get(parentHandle);
        TrapezoidFinSet fins = new TrapezoidFinSet(finCount, rootChord, tipChord, sweep, height);
        fins.setThickness(thickness);
        setBulkMaterial(fins, materialDensity);
        parent.addChild(fins);
        return register(fins, parentHandle);
    }

    /** Motor mount tube. Returns mount handle for setMotor(). */
    @JSExport
    public static int addInnerTube(int parentHandle, double length, double outerRadius,
            double thickness, double materialDensity) {
        RocketComponent parent = (RocketComponent) get(parentHandle);
        InnerTube tube = new InnerTube();
        tube.setLength(length);
        tube.setOuterRadius(outerRadius);
        tube.setThickness(thickness);
        setBulkMaterial(tube, materialDensity);
        parent.addChild(tube);
        tube.setMotorMount(true);
        return register(tube, parentHandle);
    }

    @JSExport
    public static int addParachute(int parentHandle, double diameter, double dragCoefficient) {
        RocketComponent parent = (RocketComponent) get(parentHandle);
        Parachute chute = new Parachute();
        chute.setDiameter(diameter);
        if (dragCoefficient > 0) {
            chute.setCD(dragCoefficient);
        }
        parent.addChild(chute);
        return register(chute, parentHandle);
    }

    // ---------- Motor ----------

    /**
     * Defines a motor from raw thrust-curve data and attaches it to a mount.
     * masses[] pairs with times[] (motor mass at each time point); cgX is the
     * (constant) CG position from the motor's nose.
     */
    @JSExport
    public static void setMotor(int rocketHandle, int mountHandle, String designation,
            double diameter, double length, double[] times, double[] thrusts,
            double[] masses, double cgX, double ejectionDelay) {
        RocketCtx ctx = (RocketCtx) get(rocketHandle);
        MotorMount mount = (MotorMount) get(mountHandle);
        applyMotor(ctx, mount, designation, diameter, length,
                times, thrusts, masses, cgX, ejectionDelay);
    }

    private static void applyMotor(RocketCtx ctx, MotorMount mount, String designation,
            double diameter, double length, double[] times, double[] thrusts,
            double[] masses, double cgX, double ejectionDelay) {
        Coordinate[] cgPoints = new Coordinate[times.length];
        for (int i = 0; i < times.length; i++) {
            cgPoints[i] = new Coordinate(cgX, 0, 0, masses[i]);
        }
        ThrustCurveMotor motor = new ThrustCurveMotor.Builder()
                .setManufacturer(Manufacturer.getManufacturer("custom"))
                .setDesignation(designation)
                .setCommonName(designation)
                .setMotorType(Motor.Type.SINGLE)
                .setStandardDelays(new double[] { ejectionDelay })
                .setDiameter(diameter)
                .setLength(length)
                .setTimePoints(times)
                .setThrustPoints(thrusts)
                .setCGPoints(cgPoints)
                .setDigest("api-" + designation)
                .build();

        MotorConfiguration mc = new MotorConfiguration(mount, ctx.fcid);
        mc.setMotor(motor);
        mc.setEjectionDelay(ejectionDelay);
        mount.setMotorConfig(mc, ctx.fcid);
    }

    /**
     * Overrides WHEN the identified mount's motor ignites (call after
     * setMotorById). Default is "automatic": launch-stage motors light at
     * launch, upper-stage motors on the ejection charge of the stage below —
     * the low/mid-power pattern. High-power sustainers use electronics:
     * "burnout" or "launch" plus a timer delay.
     * ignitionEvent: automatic|launch|ejectioncharge|burnout|never.
     */
    @JSExport
    public static void setMotorIgnitionById(int rocketHandle, String componentId,
            String ignitionEvent, double ignitionDelay) {
        RocketCtx ctx = (RocketCtx) get(rocketHandle);
        RocketComponent comp = ctx.ids.get(componentId);
        if (!(comp instanceof MotorMount)) {
            throw new IllegalArgumentException(
                    "Component id '" + componentId + "' is not a motor mount");
        }
        MotorConfiguration mc = ((MotorMount) comp).getMotorConfig(ctx.fcid);
        if (mc == null || mc.getMotor() == null) {
            throw new IllegalArgumentException(
                    "No motor loaded on mount '" + componentId + "' — call setMotorById first");
        }
        mc.setIgnitionEvent(ignitionEventOf(ignitionEvent));
        mc.setIgnitionDelay(ignitionDelay);
    }

    private static IgnitionEvent ignitionEventOf(String name) {
        switch (name.toLowerCase().replace("_", "")) {
            case "automatic": return IgnitionEvent.AUTOMATIC;
            case "launch": return IgnitionEvent.LAUNCH;
            case "ejectioncharge": return IgnitionEvent.EJECTION_CHARGE;
            case "burnout": return IgnitionEvent.BURNOUT;
            case "never": return IgnitionEvent.NEVER;
            default:
                throw new IllegalArgumentException("Unknown ignition event: " + name);
        }
    }

    // ---------- Analysis ----------

    /**
     * Static design info: length, mass, CG, CP (at Mach 0.3, AoA 0), stability
     * margin in calibers. "mass"/"cg" are launch values (motors loaded when
     * set); "massEmpty"/"cgEmpty" are the dry structure.
     */
    /**
     * Opt-in "Rogers Modified Barrowman" body-in-presence-of-fins interference
     * (Kbf), feature #3. When enabled, the displayed CP/stability and the flight
     * sim both include the body carryover load classic Barrowman drops (a more
     * slightly more aft CP, which RAISES the displayed static margin - aft is not
     * "conservative", see the note in the FinSetCalc patch). Off by default; a
     * per-design setting.
     */
    @JSExport
    public static void setRogersModifiedBarrowman(int rocketHandle, boolean enabled) {
        ((RocketCtx) get(rocketHandle)).rogersKbf = enabled;
    }

    /**
     * RASAero feature #1 (Phase 1): opt-in supersonic aerodynamics — corrected
     * supersonic fin normal force, NACA-1307 body-fin interference, and
     * Mach-dependent nose CNa. Applies to staticInfo, simulate and getDragSweep.
     */
    @JSExport
    public static void setSupersonicAero(int rocketHandle, boolean enabled) {
        ((RocketCtx) get(rocketHandle)).supersonicAero = enabled;
    }

    /**
     * Boundary-layer transition: allow a LAMINAR RUN over the forward part of
     * the airframe instead of charging every rocket as fully turbulent from the
     * nose tip.
     *
     * <p>This is OpenRocket's own {@code Rocket.perfectFinish} property, and
     * until now it was unreachable through this bridge — every rocket the app
     * has ever flown was scored fully turbulent. Turning it on selects the
     * kernel's partial-laminar branch: fully laminar (Blasius) below
     * Re 5.39e5, turbulent-minus-a-laminar-run-credit (−1700/Re) above it, a
     * weaker compressibility correction, and roughness limiting only above
     * Re 1e6. The Reynolds number is built from the whole airframe's
     * aerodynamic length, so this is a whole-rocket setting, not per-component.
     *
     * <p><b>Ignored in the parity model.</b> It takes effect only when Rogers
     * Kbf or the supersonic model is on. Desktop OpenRocket 24.12 never sets
     * this property (it defaults false, no UI writes it, and .ork does not
     * store it), so honouring it with both flags off would break the one thing
     * the classic model promises. The gate lives in the kernel
     * (BarrowmanCalculator.partialLaminar), not here.
     *
     * <p><b>Off by default, in every model.</b> The one measured cell that
     * could arbitrate it (ARCAS fins-off, NASA TN D-4013) had its boundary
     * layer deliberately tripped, so it cannot; see
     * validation/scorecard-transition-2026-08-25.md.
     */
    @JSExport
    public static void setPerfectFinish(int rocketHandle, boolean enabled) {
        ((RocketCtx) get(rocketHandle)).rocket.setPerfectFinish(enabled);
    }

    /** Experimental Mach blend; the two endpoint calculators keep fixed flags. */
    @JSExport
    public static void setHybridAero(int rocketHandle, boolean enabled) {
        ((RocketCtx) get(rocketHandle)).hybridAero = enabled;
    }

    /** C1 supersonic base; on by default since v0.235 (RocketCtx), active only in Kbf, Supersonic and Hybrid. */
    @JSExport
    public static void setExperimentalSupersonicBase(int rocketHandle, boolean enabled) {
        ((RocketCtx) get(rocketHandle)).experimentalSupersonicBase = enabled;
    }

    /** Research switch for the two-edge multiplier in existing wave-sweep paths. */
    @JSExport
    public static void setExperimentalSweepWave(int rocketHandle, boolean enabled) {
        ((RocketCtx) get(rocketHandle)).experimentalSweepWave = enabled;
    }

    /** Independent research switch for named-section wave sweep in Kbf. */
    @JSExport
    public static void setExperimentalKbfSectionSweep(int rocketHandle, boolean enabled) {
        ((RocketCtx) get(rocketHandle)).experimentalKbfSectionSweep = enabled;
    }

    /**
     * Round 2 row 24: roll from fin cant with the forcing AND the damping corrected
     * together (FinSetCalc). On by default since 2027-01-01; false flies the 24.12
     * pair, for A/B research. Classic never reads it. No UI, no .ork field.
     */
    @JSExport
    public static void setExperimentalRollPair(int rocketHandle, boolean enabled) {
        ((RocketCtx) get(rocketHandle)).experimentalRollPair = enabled;
    }

    @JSExport
    public static void setHybridBand(int rocketHandle, double low, double high) {
        if (!Double.isFinite(low) || !Double.isFinite(high) || low < 0 || high <= low) {
            throw new IllegalArgumentException("Hybrid band requires finite 0 <= low < high");
        }
        RocketCtx ctx = (RocketCtx) get(rocketHandle);
        ctx.hybridLow = low;
        ctx.hybridHigh = high;
    }

    @JSExport
    public static void setPressureThrustEnabled(int rocketHandle, boolean enabled) {
        ((RocketCtx) get(rocketHandle)).pressureThrustEnabled = enabled;
    }

    @JSExport
    public static void setNozzleBaseReliefEnabled(int rocketHandle, boolean enabled) {
        ((RocketCtx) get(rocketHandle)).nozzleBaseReliefEnabled = enabled;
    }

    @JSExport
    public static void setBodyBaseCandidate(int rocketHandle, String candidate) {
        ((RocketCtx) get(rocketHandle)).bodyBaseCandidate = parseBodyBaseCandidate(candidate);
    }

    private static BodyBaseCandidate parseBodyBaseCandidate(String candidate) {
        return "off".equals(candidate) ? BodyBaseCandidate.OFF : BodyBaseCandidate.valueOf(candidate);
    }

    /** Round 2 row 12 damping: arm+linear1 (the default since C12, 2026-12-15) | off (pre-C12) | arm | arm+linear3. */
    @JSExport
    public static void setPitchDampingCandidate(int rocketHandle, String candidate) {
        ((RocketCtx) get(rocketHandle)).pitchDampingCandidate = parsePitchDampingCandidate(candidate);
    }

    private static PitchDampingCandidate parsePitchDampingCandidate(String candidate) {
        if ("off".equals(candidate)) return PitchDampingCandidate.OFF;
        if ("arm".equals(candidate)) return PitchDampingCandidate.ARM;
        if ("arm+linear1".equals(candidate)) return PitchDampingCandidate.ARM_LINEAR1;
        if ("arm+linear3".equals(candidate)) return PitchDampingCandidate.ARM_LINEAR3;
        throw new IllegalArgumentException("Unknown pitchDampingCandidate: " + candidate);
    }

    /** Round 2 row 18 boat tail: "A16" (the default since C18, 2026-12-15) | "off" (pre-C18) | "A" | "B" | "A8" | "A10". */
    @JSExport
    public static void setBoatTailCandidate(int rocketHandle, String candidate) {
        ((RocketCtx) get(rocketHandle)).boatTailCandidate = parseBoatTailCandidate(candidate);
    }

    private static BoatTailCandidate parseBoatTailCandidate(String candidate) {
        return "off".equals(candidate) ? BoatTailCandidate.OFF : BoatTailCandidate.valueOf(candidate);
    }

    /** How the nozzle terms fade in tail-off (C25). Default "sep-linear" (Tier 0 row 203). Research arms: "off" (the step until v0.264) | "sp8039" |
     * "sp8039-g118" | "sp8039-g125" | "sp8039-e092" | "sp8039-e098" | "sp8039-r95" (relief upper
     * bound) | "cut" (the bracket) and, of "sep-linear" (psi 0.40), the psi
     * sensitivity arms "sep-linear-p30", "sep-linear-p50". */
    @JSExport
    public static void setPressureThrustTailoff(int rocketHandle, String tailoff) {
        ((RocketCtx) get(rocketHandle)).pressureThrustTailoff = parsePressureThrustTailoff(tailoff);
    }

    private static PressureThrustTailoff parsePressureThrustTailoff(String tailoff) {
        if ("off".equals(tailoff)) return PressureThrustTailoff.OFF;
        if ("sp8039".equals(tailoff)) return PressureThrustTailoff.SP8039;
        if ("sp8039-g118".equals(tailoff)) return PressureThrustTailoff.SP8039_G118;
        if ("sp8039-g125".equals(tailoff)) return PressureThrustTailoff.SP8039_G125;
        if ("sp8039-e092".equals(tailoff)) return PressureThrustTailoff.SP8039_E092;
        if ("sp8039-e098".equals(tailoff)) return PressureThrustTailoff.SP8039_E098;
        if ("sp8039-r95".equals(tailoff)) return PressureThrustTailoff.SP8039_R95;
        if ("cut".equals(tailoff)) return PressureThrustTailoff.CUT;
        if ("sep-linear".equals(tailoff)) return PressureThrustTailoff.SEP_LINEAR;
        if ("sep-linear-p30".equals(tailoff)) return PressureThrustTailoff.SEP_LINEAR_P30;
        if ("sep-linear-p50".equals(tailoff)) return PressureThrustTailoff.SEP_LINEAR_P50;
        throw new IllegalArgumentException("Unknown pressureThrustTailoff: " + tailoff);
    }

    /**
     * C25 equation probe for the engine tests (E1-E3): the kernel's own SP-8039 arithmetic for
     * one motor copy, no flight. Returns JSON {eps, onsetExitToAmbient, chokeRatio, fade,
     * relief, reason, clamped, chamberPressure, sepThrustStand, sepThrustFlight}; the last two
     * (round 3, the SEP_LINEAR arms' F_sep,stand and F_sep,flight in N) are null for the other arms.
     */
    @JSExport
    public static String probePressureThrustTailoff(String tailoff, double throatDiameter,
            double exitDiameter, double copyThrust, double ambientPressure) {
        PressureThrustTailoff mode = parsePressureThrustTailoff(tailoff);
        if (mode == PressureThrustTailoff.OFF) {
            throw new IllegalArgumentException("probe needs a tail-off value other than off");
        }
        info.openrocket.core.simulation.AbstractSimulationStepper.NozzleTailoff model =
                new info.openrocket.core.simulation.AbstractSimulationStepper.NozzleTailoff(
                        mode.gamma, mode.eta, mode.isCut(), mode.isReliefUpperBound(), mode.psi);
        double[] c = model.mountConstants(throatDiameter, exitDiameter);
        double f = model.fade(c, copyThrust, ambientPressure);
        StringBuilder sb = new StringBuilder("{");
        num(sb, "eps", c[2]).append(',');
        num(sb, "onsetExitToAmbient", c[2] > 1.0 + 1e-9 ? model.onsetExitToAmbient(c) : Double.NaN).append(',');
        num(sb, "chokeRatio", model.chokeRatio()).append(',');
        num(sb, "fade", f).append(',');
        num(sb, "relief", model.lastRelief).append(',');
        num(sb, "reason", model.lastReason).append(',');
        sb.append("\"clamped\":").append(model.lastClamped).append(',');
        num(sb, "chamberPressure", model.lastChamberPressure).append(',');
        num(sb, "sepThrustStand", model.lastSepThrustStand).append(',');
        num(sb, "sepThrustFlight", model.lastSepThrustFlight);
        return sb.append('}').toString();
    }

    // OR #2731: both flight air and Mach-alt Reynolds matching follow the
    // same non-Classic boundary as the aerodynamic calculator.
    private static boolean geopotentialIsa(RocketCtx ctx) {
        return ctx.rogersKbf || ctx.supersonicAero || ctx.hybridAero;
    }

    private static BarrowmanCalculator aerodynamicCalculator(RocketCtx ctx) {
        BarrowmanCalculator calc;
        if (ctx.hybridAero) {
            calc = BarrowmanCalculator.hybrid(ctx.hybridLow, ctx.hybridHigh);
        } else {
            calc = new BarrowmanCalculator();
            calc.setRogersKbf(ctx.rogersKbf);
            calc.setSupersonicAero(ctx.supersonicAero);
        }
        calc.setExperimentalSupersonicBase(ctx.experimentalSupersonicBase);
        calc.setExperimentalSweepWave(ctx.experimentalSweepWave);
        calc.setExperimentalKbfSectionSweep(ctx.experimentalKbfSectionSweep);
        calc.setExperimentalRollPair(ctx.experimentalRollPair);
        calc.setPressureThrustEnabled(ctx.pressureThrustEnabled);
        calc.setNozzleBaseReliefEnabled(ctx.nozzleBaseReliefEnabled);
        calc.setBodyBaseCandidate(ctx.bodyBaseCandidate);
        calc.setPitchDampingCandidate(ctx.pitchDampingCandidate);
        calc.setBoatTailCandidate(ctx.boatTailCandidate);
        calc.setPressureThrustTailoff(ctx.pressureThrustTailoff);
        return calc;
    }

    /** Full force diagnostics at shared conditions, retaining caches across Mach samples.
     * Angles and rates are radians and radians/second; CP is metres and CNa per radian.
     */
    @JSExport
    public static String getForceSamples(int rocketHandle, double[] machs, double aoa,
            double pitchRate, double yawRate, double rollRate) {
        return forceSamples(rocketHandle, machs, aoa, pitchRate, yawRate, rollRate, Double.NaN, 0);
    }

    /** As getForceSamples, with the pitch centre (metres from the nose tip) a flight
     * would take from its CG. Only the row 12 damping (non-Classic, not "off") reads it;
     * "off" keeps the nose-tip arms it flies with. Without it (getForceSamples), the
     * damping arms run from the nose tip, the conditions' default pitch centre. A NaN
     * pitchCenterX keeps that default. theta is the roll angle of the angle-of-attack
     * plane (radians); the rates are taken in that plane's frame, as RK4 supplies them
     * (AbstractSimulationStepper rotates the body rates by -theta before the force pass). */
    @JSExport
    public static String getForceSamplesAbout(int rocketHandle, double[] machs, double aoa,
            double pitchRate, double yawRate, double rollRate, double pitchCenterX, double theta) {
        return forceSamples(rocketHandle, machs, aoa, pitchRate, yawRate, rollRate, pitchCenterX, theta);
    }

    private static String forceSamples(int rocketHandle, double[] machs, double aoa,
            double pitchRate, double yawRate, double rollRate, double pitchCenterX, double theta) {
        RocketCtx ctx = (RocketCtx) get(rocketHandle);
        FlightConfiguration config = ctx.rocket.getSelectedConfiguration();
        BarrowmanCalculator calc = aerodynamicCalculator(ctx);
        FlightConditions conditions = new FlightConditions(config);
        conditions.setAOA(aoa);
        conditions.setPitchRate(pitchRate);
        conditions.setYawRate(yawRate);
        conditions.setRollRate(rollRate);
        conditions.setTheta(theta);
        if (Double.isFinite(pitchCenterX) && calc.usesCgPitchCenter()) {
            conditions.setPitchCenter(new Coordinate(pitchCenterX, 0, 0));
        }
        StringBuilder sb = new StringBuilder("[");
        for (int i = 0; i < machs.length; i++) {
            if (i > 0) sb.append(',');
            conditions.setMach(machs[i]);
            AerodynamicForces f = calc.getAerodynamicForces(config, conditions, new WarningSet());
            Coordinate cp = f.getCP();
            nums(sb, new double[] {cp.x, cp.y, cp.z, cp.weight, f.getCN(), f.getCside(),
                    f.getCm(), f.getCyaw(), f.getCroll(), f.getCrollForce(), f.getCrollDamp(),
                    f.getCD(), f.getCDaxial(), f.getFrictionCD(), f.getPressureCD(), f.getBaseCD(),
                    f.getOverrideCD(), f.getPitchDampingMoment(), f.getYawDampingMoment()});
        }
        return sb.append(']').toString();
    }

    /** Calculator-contract diagnostics. CP coordinates are metres, weights per radian;
     * theta samples match the inherited worst-CP search, and stall margin is radians
     * (stall angle minus the queried AOA, OR #3093).
     * The clone switch calls the real newInstance(), not the bridge factory twice.
     */
    @JSExport
    public static String getAeroDiagnostics(int rocketHandle, double mach, double aoa, boolean clone) {
        RocketCtx ctx = (RocketCtx) get(rocketHandle);
        FlightConfiguration config = ctx.rocket.getSelectedConfiguration();
        BarrowmanCalculator calc = aerodynamicCalculator(ctx);
        if (clone) calc = calc.newInstance();
        FlightConditions conditions = new FlightConditions(config);
        conditions.setMach(mach);
        conditions.setAOA(aoa);
        Coordinate cp = calc.getCP(config, conditions, new WarningSet());
        StringBuilder sb = new StringBuilder("{\"cp\":");
        nums(sb, new double[] {cp.x, cp.y, cp.z, cp.weight});
        Coordinate worst = calc.getWorstCP(config, conditions, new WarningSet());
        sb.append(",\"worstCP\":");
        nums(sb, new double[] {worst.x, worst.y, worst.z, worst.weight});
        sb.append(",\"cpByTheta\":[");
        for (int i = 0; i < 360; i++) {
            if (i > 0) sb.append(',');
            conditions.setTheta(2 * Math.PI * i / 360);
            Coordinate c = calc.getCP(config, conditions, new WarningSet());
            nums(sb, new double[] {c.x, c.y, c.z, c.weight});
        }
        conditions.setTheta(0);
        // OR #3093: the margin is the calculator's fixed stall angle minus THIS query's
        // AOA (radians). No force evaluation is needed to populate it any more.
        return sb.append("],\"stallMargin\":").append(calc.getStallAngle() - conditions.getAOA())
                .append('}').toString();
    }

    @JSExport
    public static String getStaticInfo(int rocketHandle) {
        RocketCtx ctx = (RocketCtx) get(rocketHandle);
        RigidBody structure = MassCalculator.calculateLaunch(ctx.rocket.getSelectedConfiguration());
        RigidBody empty = MassCalculator.calculateStructure(ctx.rocket.getSelectedConfiguration());

        BarrowmanCalculator calc = aerodynamicCalculator(ctx);
        FlightConditions conditions = new FlightConditions(ctx.rocket.getSelectedConfiguration());
        conditions.setMach(0.3);
        conditions.setAOA(0);
        WarningSet warnings = ctx.buildWarnings.clone();
        Coordinate cp = calc.getCP(ctx.rocket.getSelectedConfiguration(), conditions, warnings);

        double refDiameter = conditions.getRefLength(); // refLength IS the reference diameter
        double cg = structure.getCM().x;
        double stabilityCal = (cp.x - cg) / conditions.getRefLength();

        // The FORWARD CP: the most-forward centre of pressure over a full sweep
        // of roll angles, which is the number desktop OpenRocket shows and the
        // one Chuck Rogers argues for ("a rocket with a shroud has two CPs; the
        // forward one is the one to watch", TRF June 2026).
        //
        // Why it matters: `cp` above is ONE plane, at theta = 0. For anything
        // with fewer than three fins, or a single asymmetric appendage, the
        // reported margin then depends on how the part happens to be CLOCKED —
        // measured on this kernel, a one-finned rocket reads -5.346 cal with
        // the fin at 0 degrees and +1.696 cal at 90, same rocket either way.
        // Three or more fins are immune, which is why it went unnoticed.
        //
        // A SEPARATE FlightConditions, deliberately: getWorstCP writes the
        // winning theta back into the object it is handed
        // (AbstractAerodynamicCalculator:82), and `conditions` is still read
        // below for the reference length. And NO WarningSet (null): the sweep
        // would otherwise pour 360 rounds of duplicates into the set the
        // caller sees. It was a throwaway `new WarningSet()` until 2026-10-11,
        // which still ran BarrowmanCalculator.checkGeometry on every one of the
        // 360 planes, formatting two lengths as text per pair of airframe
        // parts, for warnings nobody read: about 9 s on a design of 1,000 body
        // tubes. Null is the calculator's own "discard" (calculateNonAxialForces
        // substitutes ignoreWarningSet, and checkGeometry is skipped for it);
        // no force or CP reads the set, so every number is unchanged. The
        // design's geometry warnings come from the theta = 0 getCP above.
        FlightConditions worstCond = new FlightConditions(ctx.rocket.getSelectedConfiguration());
        worstCond.setMach(0.3);
        worstCond.setAOA(0);
        Coordinate cpWorst = calc.getWorstCP(ctx.rocket.getSelectedConfiguration(), worstCond, null);
        // No angle produced any normal force at all: getWorstCP never replaced
        // its sentinel, so cpWorst.x is Double.MAX_VALUE. Emit the same shape
        // getCP emits for a design with nothing to measure — zeros — rather
        // than a 1.8e308 that would sail through every downstream check.
        boolean anyForce = cpWorst.weight > 1e-8 && cpWorst.x < Double.MAX_VALUE / 2;
        double cpWorstX = anyForce ? cpWorst.x : 0;
        double cnaWorst = anyForce ? cpWorst.weight : 0;
        double stabilityCalWorst = anyForce
                ? (cpWorstX - cg) / conditions.getRefLength()
                : stabilityCal;

        StringBuilder sb = new StringBuilder("{");
        num(sb, "length", ctx.rocket.getLength()).append(',');
        // Denominator for stability expressed as a PERCENTAGE. Desktop
        // OpenRocket's PercentageOfLengthUnit divides by
        // FlightConfiguration.getLengthAerodynamic() — the bounding span of the
        // AERODYNAMIC components only — not the all-components length above.
        // The two differ whenever an internal or mass component pokes past the
        // airframe, so publishing both is what keeps our % equal to desktop's.
        num(sb, "lengthAerodynamic",
                ctx.rocket.getSelectedConfiguration().getLengthAerodynamic()).append(',');
        num(sb, "mass", structure.getMass()).append(',');
        num(sb, "massEmpty", empty.getMass()).append(',');
        num(sb, "cgEmpty", empty.getCM().x).append(',');
        // Moments of inertia, kg*m^2, about the CG. `rotational` is Ixx (roll),
        // `longitudinal` is Iyy (pitch/yaw) — RigidBody's own naming.
        //
        // These were computed on every call and thrown away: until v0.088 the
        // ONLY place inertia reached a user was the flight-data Il/Ir series in
        // the XLSX export. That is why a mass override could leave the inertia
        // describing a different object from the mass and the CG for two years
        // with nothing on screen disagreeing. Publishing them is step one of
        // the fix, deliberately landed BEFORE the physics changed.
        //
        // Naming trap above: `structure` is calculateLaunch (LOADED) and
        // `empty` is calculateStructure (DRY) — matching "mass"/"massEmpty".
        num(sb, "rotationalInertia", structure.getRotationalInertia()).append(',');
        num(sb, "longitudinalInertia", structure.getLongitudinalInertia()).append(',');
        num(sb, "rotationalInertiaEmpty", empty.getRotationalInertia()).append(',');
        num(sb, "longitudinalInertiaEmpty", empty.getLongitudinalInertia()).append(',');
        num(sb, "cg", cg).append(',');
        num(sb, "cp", cp.x).append(',');
        num(sb, "cna", cp.weight).append(',');
        num(sb, "stabilityCalibers", stabilityCal).append(',');
        // The swept trio, beside the single-plane one rather than replacing it:
        // the plane figures still say what THIS clocking does, which is real
        // information for a camera shroud even though it is noise for a fin
        // set. Which pair the app puts on screen is an app-side policy.
        //
        // NOT emitted, deliberately: the winning theta. For three or more fins
        // the 360 candidates agree only to ~6e-16 relative, so the argmin is
        // floating-point noise — measured at 239 degrees for a 3-fin rocket and
        // 114 for a 4-fin — and feeding that to a differential test comparing
        // JVM against TeaVM at 1e-13 would fail intermittently and mean nothing.
        num(sb, "cpWorst", cpWorstX).append(',');
        num(sb, "cnaWorst", cnaWorst).append(',');
        num(sb, "stabilityCalibersWorst", stabilityCalWorst).append(',');
        num(sb, "refDiameter", refDiameter).append(',');
        num(sb, "warnings", warnings.size()).append(',');
        sb.append("\"warningTexts\":[");
        boolean first = true;
        for (info.openrocket.core.logging.Warning w : warnings) {
            if (!first) sb.append(',');
            first = false;
            sb.append('"').append(escape(String.valueOf(w))).append('"');
        }
        sb.append(']');
        return sb.append('}').toString();
    }

    /**
     * Per-component info for a buildRocket() id: length, own mass (override-
     * aware; a fin set's mass covers ALL its fins), subtree mass including
     * children, CG from the component's own front, and the component's
     * absolute position from the rocket nose (first instance).
     */
    @JSExport
    public static String getComponentInfo(int rocketHandle, String componentId) {
        RocketCtx ctx = (RocketCtx) get(rocketHandle);
        RocketComponent c = ctx.ids.get(componentId);
        if (c == null) {
            throw new IllegalArgumentException("Unknown component id: '" + componentId + "'");
        }
        Coordinate[] locations = c.getComponentLocations();
        double absX = locations.length > 0 ? locations[0].x : Double.NaN;
        StringBuilder sb = new StringBuilder("{");
        num(sb, "length", c.getLength()).append(',');
        num(sb, "mass", c.getMass()).append(',');
        num(sb, "sectionMass", c.getSectionMass()).append(',');
        num(sb, "cgX", c.getCG().x).append(',');
        num(sb, "positionX", absX);
        return sb.append('}').toString();
    }

    /**
     * Drag polar sweep (RASAero-style Aero Plots). For each Mach across the
     * requested range it returns total CD plus the friction / pressure / base
     * split, for BOTH power-off (coast) and power-on (all stages thrusting —
     * the nozzle-exit base-drag reduction from feature #2), and a per-component
     * power-off CD breakdown. Zero-alpha by default. This is a static design
     * property (no flight needed).
     *
     * Options JSON: { machMin=0.05, machMax=3.0, machStep=0.05, aoaDeg=0 }.
     * Returns: { machs:[], hasNozzle:bool,
     *            powerOff:{total[],friction[],pressure[],base[]},
     *            powerOn:{...}, components:[{name,cd[]}...] }.
     * Component rows include every active instance (a 4-fin set books 4x its
     * per-fin CD) so they sum to powerOff.total; a stage/booster/pod-set
     * carrying its own CD override books that override as its own row (its
     * parts' rows go to zero when the override covers subcomponents).
     * Duplicate display names come out disambiguated ("Body tube",
     * "Body tube (2)"), skipping any suffix a user already authored.
     * NOTE: the underlying method is Extended Barrowman — accurate subsonic/
     * transonic, degrading above ~Mach 1.5-2 (full supersonic fidelity is
     * feature #1). The UI labels the supersonic region accordingly.
     */
    @JSExport
    public static String getDragSweep(int rocketHandle, String optionsJson) {
        RocketCtx ctx = (RocketCtx) get(rocketHandle);
        FlightConfiguration config = ctx.rocket.getSelectedConfiguration();
        Map<String, Object> o = JsonLite.parseObject(optionsJson);
        double machMin = JsonLite.dbl(o, "machMin", 0.05);
        double machMax = JsonLite.dbl(o, "machMax", 3.0);
        double machStep = JsonLite.dbl(o, "machStep", 0.05);
        double aoa = Math.toRadians(JsonLite.dbl(o, "aoaDeg", 0));
        // C25 round 2 research/test hook: the base relief's own tail-off factor applied to every
        // power-on stage (BarrowmanCalculator reads it on both relief paths). Absent: no factor.
        double reliefFade = JsonLite.dbl(o, "nozzleReliefFade", Double.NaN);
        if (machStep <= 0) {
            machStep = 0.05;
        }

        java.util.List<Double> machList = new java.util.ArrayList<>();
        for (double m = machMin; m <= machMax + 1e-9; m += machStep) {
            machList.add(m);
        }
        int n = machList.size();

        // Optional Reynolds matching: "machAlt": [[mach, altitude_m], ...] pins
        // the atmosphere (hence Re) per Mach point, linearly interpolated — the
        // validation harness uses it to match wind-tunnel Re/ft, the same
        // mechanism as RASAero's Mach-Alt table. Absent ⇒ FlightConditions' default air, 293.15 K (20 °C) and
        // 101,325 Pa, which is not ISA's 288.15 K (AtmosphericConditions; DragPanel says so).
        double[] maMach = null;
        double[] maAlt = null;
        Object maRaw = o.get("machAlt");
        if (maRaw instanceof java.util.List && !((java.util.List<?>) maRaw).isEmpty()) {
            java.util.List<?> rows = (java.util.List<?>) maRaw;
            maMach = new double[rows.size()];
            maAlt = new double[rows.size()];
            for (int i = 0; i < rows.size(); i++) {
                java.util.List<?> row = (java.util.List<?>) rows.get(i);
                maMach[i] = ((Number) row.get(0)).doubleValue();
                maAlt[i] = ((Number) row.get(1)).doubleValue();
            }
        }
        ExtendedISAModel isa = (maMach != null) ? new ExtendedISAModel(geopotentialIsa(ctx)) : null;

        // Every stage number -> the power-on thrusting set; note if any nozzle set.
        java.util.Set<Integer> allStages = new java.util.HashSet<>();
        boolean hasNozzle = false;
        for (RocketComponent c : ctx.rocket) {
            if (c instanceof AxialStage) {
                allStages.add(((AxialStage) c).getStageNumber());
                if (((AxialStage) c).getNozzleExitDiameter() > 0) {
                    hasNozzle = true;
                }
            }
        }

        BarrowmanCalculator calc = aerodynamicCalculator(ctx);
        WarningSet warnings = new WarningSet();

        double[] offTotal = new double[n], offFric = new double[n], offPress = new double[n], offBase = new double[n];
        double[] onTotal = new double[n], onFric = new double[n], onPress = new double[n], onBase = new double[n];
        // CP location (m from nose) and CNa (per rad) per Mach — power state does
        // not affect them (thrust only changes base drag), so one set from fOff.
        // Feeds the validation harness (ARCAS/HB-2/Finner anchors) and a future
        // CP-vs-Mach panel.
        double[] cp = new double[n], cna = new double[n];
        // Keyed by component (identity), not name — same-name parts must stay
        // separate rows; display names are disambiguated at JSON-emit time.
        java.util.LinkedHashMap<RocketComponent, double[]> byComp = new java.util.LinkedHashMap<>();
        // Same instance source the rocket-total loops use (carved
        // BarrowmanCalculator sums instanceCount * per-instance CD).
        InstanceMap instMap = config.getActiveInstances();

        for (int i = 0; i < n; i++) {
            double mach = machList.get(i);

            info.openrocket.core.models.atmosphere.AtmosphericConditions atm = null;
            if (isa != null) {
                double alt;
                if (mach <= maMach[0]) {
                    alt = maAlt[0];
                } else if (mach >= maMach[maMach.length - 1]) {
                    alt = maAlt[maAlt.length - 1];
                } else {
                    int j = 1;
                    while (maMach[j] < mach) {
                        j++;
                    }
                    double t = (mach - maMach[j - 1]) / (maMach[j] - maMach[j - 1]);
                    alt = maAlt[j - 1] + t * (maAlt[j] - maAlt[j - 1]);
                }
                atm = isa.getConditions(alt);
            }

            FlightConditions off = new FlightConditions(config);
            if (atm != null) {
                off.setAtmosphericConditions(atm);
            }
            off.setMach(mach);
            off.setAOA(aoa);
            AerodynamicForces fOff = calc.getAerodynamicForces(config, off, warnings);
            offTotal[i] = fOff.getCD();
            offFric[i] = fOff.getFrictionCD();
            offPress[i] = fOff.getPressureCD();
            offBase[i] = fOff.getBaseCD();
            Coordinate cpc = fOff.getCP();
            cp[i] = cpc.x;
            cna[i] = cpc.weight;

            FlightConditions on = new FlightConditions(config);
            if (atm != null) {
                on.setAtmosphericConditions(atm);
            }
            on.setMach(mach);
            on.setAOA(aoa);
            on.setThrustingStages(new java.util.HashSet<>(allStages));
            if (Double.isFinite(reliefFade)) {
                java.util.Map<Integer, Double> reliefs = new java.util.HashMap<>();
                for (Integer stageNumber : allStages) reliefs.put(stageNumber, reliefFade);
                on.setStageReliefFades(reliefs);
            }
            AerodynamicForces fOn = calc.getAerodynamicForces(config, on, warnings);
            onTotal[i] = fOn.getCD();
            onFric[i] = fOn.getFrictionCD();
            onPress[i] = fOn.getPressureCD();
            onBase[i] = fOn.getBaseCD();

            // Per-component power-off breakdown.
            // getForceAnalysis reports SINGLE-INSTANCE friction/pressure/base
            // (the totals multiply by active instance count — fins, pods),
            // except overrideCD, which calculateOverrideCD stores already
            // multiplied. Mirror the totals so the rows sum to powerOff.total.
            // A ComponentAssembly (stage/booster/pod set) contributes a row
            // ONLY for a CD override carried by the assembly itself — its
            // friction/pressure/base are never added (on the Rocket root they
            // hold the whole-rocket totals, and the subtree parts already have
            // their own rows). The Rocket root is skipped outright because
            // getForceAnalysis books the SUM of every override into it.
            Map<RocketComponent, AerodynamicForces> offMap = calc.getForceAnalysis(config, off, warnings);
            for (Map.Entry<RocketComponent, AerodynamicForces> e : offMap.entrySet()) {
                RocketComponent c = e.getKey();
                AerodynamicForces f = e.getValue();
                double cd;
                if (c instanceof ComponentAssembly) {
                    if (c instanceof Rocket) {
                        continue;
                    }
                    cd = f.getOverrideCD(); // already instance-multiplied
                    if (Double.isNaN(cd) || cd == 0) {
                        continue;
                    }
                } else if (!c.isAerodynamic()) {
                    continue;
                } else {
                    int count = instMap.count(c);
                    if (count < 1) {
                        count = 1;
                    }
                    cd = (f.getFrictionCD() + f.getPressureCD() + f.getBaseCD()) * count
                            + f.getOverrideCD();
                }
                if (Double.isNaN(cd)) {
                    cd = 0;
                }
                double[] row = byComp.get(c);
                if (row == null) {
                    row = new double[n];
                    byComp.put(c, row);
                }
                row[i] = cd;
            }
        }

        double[] machArr = new double[n];
        for (int i = 0; i < n; i++) {
            machArr[i] = machList.get(i);
        }

        StringBuilder sb = new StringBuilder("{\"machs\":");
        nums(sb, machArr);
        sb.append(",\"hasNozzle\":").append(hasNozzle);
        sb.append(",\"cp\":");
        nums(sb, cp);
        sb.append(",\"cna\":");
        nums(sb, cna);
        sb.append(",\"powerOff\":");
        dragBlock(sb, offTotal, offFric, offPress, offBase);
        sb.append(",\"powerOn\":");
        dragBlock(sb, onTotal, onFric, onPress, onBase);
        sb.append(",\"components\":[");
        boolean first = true;
        // Collision-aware uniquing: a user can AUTHOR a name like
        // "Body tube (2)", so a plain occurrence counter would collide with
        // it. Try the base name, then " (2)", " (3)"... until unused.
        java.util.HashSet<String> usedNames = new java.util.HashSet<>();
        for (Map.Entry<RocketComponent, double[]> e : byComp.entrySet()) {
            if (!first) sb.append(',');
            first = false;
            String base = e.getKey().getName();
            String name = base;
            for (int k = 2; !usedNames.add(name); k++) {
                name = base + " (" + k + ")";
            }
            sb.append("{\"name\":\"").append(escape(name)).append("\",\"cd\":");
            nums(sb, e.getValue());
            sb.append('}');
        }
        sb.append("]}");
        return sb.toString();
    }

    private static void dragBlock(StringBuilder sb, double[] total, double[] fric, double[] press, double[] base) {
        sb.append("{\"total\":");
        nums(sb, total);
        sb.append(",\"friction\":");
        nums(sb, fric);
        sb.append(",\"pressure\":");
        nums(sb, press);
        sb.append(",\"base\":");
        nums(sb, base);
        sb.append('}');
    }

    private static StringBuilder nums(StringBuilder sb, double[] values) {
        sb.append('[');
        for (int i = 0; i < values.length; i++) {
            if (i > 0) sb.append(',');
            double v = values[i];
            sb.append((Double.isNaN(v) || Double.isInfinite(v)) ? "null" : Double.toString(v));
        }
        return sb.append(']');
    }

    // ---------- Simulation ----------

    /**
     * Runs a full flight simulation. Returns JSON:
     * { summary:{...}, events:[{type,time}...], series:{time[],altitude[],velocity[],acceleration[]} }
     */
    @JSExport
    public static String simulate(int rocketHandle, double launchRodLength, double launchRodAngle,
            double windAverage, double windStdDeviation, double launchAltitude, double timeStep) {
        return simulateJson(rocketHandle, "{"
                + "\"rodLength\":" + launchRodLength + ",\"rodAngle\":" + launchRodAngle
                + ",\"windAverage\":" + windAverage + ",\"windStdDeviation\":" + windStdDeviation
                + ",\"launchAltitude\":" + launchAltitude + ",\"timeStep\":" + timeStep + "}");
    }

    /**
     * Full-featured simulation entry point. Options JSON (all optional):
     * { rodLength, rodAngle, rodDirection, guideAllowance (default true), windAverage, windStdDeviation,
     *   windLevels: [{altitude, speed, direction, standardDeviation}...],
     *   windAltitudeReference: "MSL" (default) | "AGL",
     *   launchAltitude, launchLatitude, launchLongitude,
     *   geodeticMethod: "spherical" (default) | "flat" | "wgs84",
     *   temperature (K, launch-site), pressure (Pa, launch-site),
     *   timeStep, maxTime, randomSeed,
     *   series: "summary" (default) | "full" — see appendBranchSeries }
     * Custom temperature/pressure switch the atmosphere to an ISA model based
     * at the launch site; otherwise standard ISA is used. A non-empty
     * windLevels switches the wind from the single-level model to desktop's
     * multi-level one - see windModelFor. geodeticMethod is desktop's
     * "Geodetic calculations" option - see geodeticFor.
     */
    @JSExport
    public static String simulateJson(int rocketHandle, String optionsJson) {
        RocketCtx ctx = (RocketCtx) get(rocketHandle);
        Map<String, Object> o = JsonLite.parseObject(optionsJson);

        double launchAltitude = JsonLite.dbl(o, "launchAltitude", 0);
        double temperature = JsonLite.dbl(o, "temperature", Double.NaN);
        double pressure = JsonLite.dbl(o, "pressure", Double.NaN);
        double timeStep = JsonLite.dbl(o, "timeStep", 0.05);
        // Series payload mode. "summary" (default) emits the friendly dozen
        // plus only the symbol series the app's flight report reads on every
        // run; "full" adds the branch's whole recording. Serializing all ~60
        // series unconditionally cost ~45% extra single-sim wall clock, so
        // full is strictly opt-in.
        String seriesMode = JsonLite.str(o, "series", "summary");
        if (!"summary".equals(seriesMode) && !"full".equals(seriesMode)) {
            throw new IllegalArgumentException("Unknown series mode: " + seriesMode);
        }
        boolean fullSeries = "full".equals(seriesMode);

        SimulationConditions conditions = new SimulationConditions();
        conditions.setSimulation(new Simulation(ctx.rocket, ctx.fcid));
        conditions.setLaunchRodLength(JsonLite.dbl(o, "rodLength", 1.0));
        conditions.setLaunchRodAngle(JsonLite.dbl(o, "rodAngle", 0));
        conditions.setLaunchRodDirection(JsonLite.dbl(o, "rodDirection", Math.PI / 2));
        conditions.setLaunchSite(new WorldCoordinate(
                JsonLite.dbl(o, "launchLatitude", 28.61),
                JsonLite.dbl(o, "launchLongitude", -80.60),
                launchAltitude));
        conditions.setGeodeticComputation(geodeticFor(o));
        if (!Double.isNaN(temperature) || !Double.isNaN(pressure)) {
            conditions.setAtmosphericModel(new ExtendedISAModel(
                    launchAltitude,
                    Double.isNaN(temperature) ? ExtendedISAModel.STANDARD_TEMPERATURE : temperature,
                    Double.isNaN(pressure) ? ExtendedISAModel.STANDARD_PRESSURE : pressure, geopotentialIsa(ctx)));
        } else {
            conditions.setAtmosphericModel(new ExtendedISAModel(geopotentialIsa(ctx)));
        }
        conditions.setGravityModel(new WGSGravityModel());
        BarrowmanCalculator aeroCalc = aerodynamicCalculator(ctx);
        aeroCalc.setPressureThrustEnabled(JsonLite.bool(o, "pressureThrustEnabled", ctx.pressureThrustEnabled));
        aeroCalc.setNozzleBaseReliefEnabled(JsonLite.bool(o, "nozzleBaseReliefEnabled", ctx.nozzleBaseReliefEnabled));
        String bodyBaseCandidate = JsonLite.str(o, "bodyBaseCandidate", null);
        if (bodyBaseCandidate != null) {
            aeroCalc.setBodyBaseCandidate(parseBodyBaseCandidate(bodyBaseCandidate));
        }
        String pitchDampingCandidate = JsonLite.str(o, "pitchDampingCandidate", null);
        if (pitchDampingCandidate != null) {
            aeroCalc.setPitchDampingCandidate(parsePitchDampingCandidate(pitchDampingCandidate));
        }
        String boatTailCandidate = JsonLite.str(o, "boatTailCandidate", null);
        if (boatTailCandidate != null) {
            aeroCalc.setBoatTailCandidate(parseBoatTailCandidate(boatTailCandidate));
        }
        String pressureThrustTailoff = JsonLite.str(o, "pressureThrustTailoff", null);
        if (pressureThrustTailoff != null) {
            aeroCalc.setPressureThrustTailoff(parsePressureThrustTailoff(pressureThrustTailoff));
        }
        aeroCalc.setExperimentalRollPair(JsonLite.bool(o, "experimentalRollPair",
                ctx.experimentalRollPair));
        int randomSeed = (int) JsonLite.dbl(o, "randomSeed", 42);
        conditions.setWindModel(windModelFor(o, randomSeed));
        conditions.setAerodynamicCalculator(aeroCalc);
        conditions.setMassCalculator(new MassCalculator());
        conditions.setTimeStep(timeStep > 0 ? timeStep : 0.05);
        conditions.setMaxSimulationTime(JsonLite.dbl(o, "maxTime", 1200));
        conditions.setRandomSeed(randomSeed);
        conditions.getSimulationListenerList().add(new ActiveLengthListener());
        DelayProbeListener delayProbe = Boolean.TRUE.equals(o.get("delayProbe"))
                ? new DelayProbeListener() : null;
        if (delayProbe != null) conditions.getSimulationListenerList().add(delayProbe);

        try {
            // MMRocket Sim patch (K9-A1, 2026-09-30; LEDGER.md): one launcher decision
            // supplies both the flown constraint and the report.
            final info.openrocket.core.simulation.SimulationStatus.LaunchGuide guide =
                    info.openrocket.core.simulation.SimulationStatus.launchGuide(
                        conditions.getRocket().getFlightConfiguration(conditions.getFlightConfigurationID()),
                        conditions.getLaunchRodLength(), JsonLite.bool(o, "guideAllowance", true));
            conditions.getSimulationListenerList().add(new info.openrocket.core.simulation.listeners.AbstractSimulationListener() {
                @Override
                public boolean isSystemListener() { return true; }
                @Override
                public void startSimulation(info.openrocket.core.simulation.SimulationStatus status) {
                    status.setEffectiveLaunchRodLength(guide.length);
                }
            });
            BasicEventSimulationEngine engine = new BasicEventSimulationEngine();
            engine.simulate(conditions);
            FlightData data = engine.getFlightData();
            String json = flightDataToJson(data, fullSeries, ctx, delayProbe);
            return "{\"effectiveLaunchRodLength\":" + guide.length + ",\"launchGuideReason\":\"" + guide.reason + "\",\"launchGuideIgnoredButtons\":" + guide.ignoredButtons + "," + json.substring(1);
        } catch (SimulationException e) {
            return "{\"error\":\"" + escape(String.valueOf(e.getMessage())) + "\"}";
        }
    }

    // ---------- helpers ----------

    /**
     * The flight's geodetic model - desktop's "Geodetic calculations" option
     * (SimulationOptions.getGeodeticComputation), read from the options JSON
     * because this bridge builds the SimulationConditions directly.
     * <p>
     * The values are desktop's own spellings on disk (OpenRocketSaver writes
     * name().toLowerCase()): "spherical" adds the Coriolis acceleration and
     * places the flight on a sphere; "flat" leaves Coriolis out and places it
     * with a fixed meters-per-degree scaling; "wgs84" is the spherical Coriolis
     * term with positions on the WGS84 ellipsoid (Vincenty). Both steppers read
     * the strategy from the conditions, so this one call governs the whole
     * flight, recovery descent included.
     * <p>
     * ABSENT is SPHERICAL - the strategy this bridge forced on every flight
     * before the option existed, and desktop's default for a new simulation -
     * reached by the same setter call with the same constant, so every caller
     * that sends no method flies bit-identically to before. A PRESENT value
     * must be one of the three: anything else (a null, a number, another word)
     * is refused rather than flown as the default, as windAltitudeReference is.
     */
    private static GeodeticComputationStrategy geodeticFor(Map<String, Object> o) {
        if (!o.containsKey("geodeticMethod")) return GeodeticComputationStrategy.SPHERICAL;
        Object method = o.get("geodeticMethod");
        if ("spherical".equals(method)) return GeodeticComputationStrategy.SPHERICAL;
        if ("flat".equals(method)) return GeodeticComputationStrategy.FLAT;
        if ("wgs84".equals(method)) return GeodeticComputationStrategy.WGS84;
        throw new IllegalArgumentException("geodeticMethod must be \"flat\", \"spherical\" or \"wgs84\", not "
                + (method instanceof String ? "\"" + method + "\"" : String.valueOf(method)));
    }

    /**
     * The flight's wind model - desktop's WindModelType switch, driven by the
     * options JSON instead of a SimulationOptions (this bridge builds the
     * SimulationConditions directly, so it never constructs one).
     * <p>
     * AVERAGE (no "windLevels", or an empty list): the single-level
     * PinkNoiseWindModel every flight has always had, built by exactly the calls
     * in exactly the order it always was, so every existing flight is
     * bit-identical by construction. Seeded explicitly: the no-arg
     * PinkNoiseWindModel constructor seeds from new Random().nextInt(), which is
     * nondeterministic across runs.
     * <p>
     * MULTI_LEVEL (a non-empty "windLevels"): desktop OpenRocket 24.12's own
     * MultiLevelPinkNoiseWindModel - winds aloft. Each level is {altitude (m),
     * speed (m/s), direction (rad), standardDeviation (m/s; absent = 0, steady;
     * present, it must be a finite number like the other three)}, in
     * PinkNoiseWindModel's units and convention: d is the direction the wind
     * blows FROM, clockwise from north (desktop's table: 0 = from the north,
     * PI/2 = from the east), and the model's vector is speed * (sin d, cos d, 0),
     * which the stepper ADDS to the rocket's velocity to get its airspeed. The
     * single-level model has only ever flown its default d = PI/2.
     * Between two levels the velocity VECTOR is interpolated linearly in
     * altitude; below the lowest and above the highest it is held at that level's
     * value (desktop's getWindVelocity, unchanged). "windAltitudeReference" says
     * which altitude the levels are: "MSL" (desktop's default) or "AGL" (above
     * the pad). windAverage / windStdDeviation are ignored on this path, as
     * desktop ignores its average model while the multi-level one is selected.
     * <p>
     * SEEDS - OURS, NOT DESKTOP'S. Desktop seeds every level from
     * new Random().nextInt(), so its multi-level turbulence differs run to run.
     * Here the levels are sorted by altitude and level k gets
     * randomSeed ^ (k * 0x9E3779B9): the lowest level carries randomSeed itself,
     * so ONE level is the single-level model's own noise stream - the same
     * flight, bit for bit, which the engine tests pin - and the multiplier keeps
     * neighbouring levels off adjacent java.util.Random seeds, whose first draws
     * are correlated. Needs the seeded addWindLevel overload (patches/, LEDGER).
     */
    private static WindModel windModelFor(Map<String, Object> o, int randomSeed) {
        Object raw = o.get("windLevels");
        if (!(raw instanceof List) || ((List<?>) raw).isEmpty()) {
            PinkNoiseWindModel wind = new PinkNoiseWindModel(randomSeed);
            wind.setAverage(JsonLite.dbl(o, "windAverage", 0));
            wind.setStandardDeviation(JsonLite.dbl(o, "windStdDeviation", 0));
            return wind;
        }
        List<Map<String, Object>> rows = JsonLite.objList(o, "windLevels");
        if (rows.size() != ((List<?>) raw).size()) {
            throw new IllegalArgumentException(
                    "windLevels: every level must be an object {altitude, speed, direction, standardDeviation}");
        }
        double[][] levels = new double[rows.size()][];
        for (int i = 0; i < rows.size(); i++) {
            Map<String, Object> row = rows.get(i);
            double[] level = {
                    JsonLite.dbl(row, "altitude", Double.NaN),
                    JsonLite.dbl(row, "speed", Double.NaN),
                    JsonLite.dbl(row, "direction", Double.NaN),
                    // Optional: an ABSENT sigma is a steady level (0). A PRESENT one
                    // must be a number - JsonLite.dbl hands back the fallback for a
                    // null or a string, so a fallback of 0 would fly either as a
                    // steady level with no error.
                    row.containsKey("standardDeviation")
                            ? JsonLite.dbl(row, "standardDeviation", Double.NaN) : 0,
            };
            for (double v : level) {
                // A NaN/Infinity crosses JSON as null, so a missing number and a
                // non-finite one both land here - and neither may fly as a default.
                if (Double.isNaN(v) || Double.isInfinite(v)) {
                    throw new IllegalArgumentException("windLevels[" + i
                            + "]: altitude, speed and direction must be finite numbers"
                            + " (standardDeviation too, when given)");
                }
            }
            levels[i] = level;
        }
        java.util.Arrays.sort(levels, (a, b) -> Double.compare(a[0], b[0]));

        String reference = JsonLite.str(o, "windAltitudeReference", "MSL");
        WindModel.AltitudeReference ref;
        if ("MSL".equals(reference)) {
            ref = WindModel.AltitudeReference.MSL;
        } else if ("AGL".equals(reference)) {
            ref = WindModel.AltitudeReference.AGL;
        } else {
            throw new IllegalArgumentException("windAltitudeReference must be \"MSL\" or \"AGL\", not \"" + reference + "\"");
        }

        MultiLevelPinkNoiseWindModel wind = new MultiLevelPinkNoiseWindModel();
        // The constructor seeds one level at 0 m from the preferences' average
        // model (unseeded, and calm in this build's preferences shim); desktop's
        // own dialog replaces it the same way.
        wind.clearLevels();
        for (int k = 0; k < levels.length; k++) {
            // Throws on a repeated altitude, naming it - upstream's own check.
            wind.addWindLevel(levels[k][0], levels[k][1], levels[k][2], levels[k][3],
                    randomSeed ^ (k * 0x9E3779B9));
        }
        wind.setAltitudeReference(ref);
        return wind;
    }

    private static final class RocketCtx {
        final Rocket rocket;
        final AxialStage stage;
        final FlightConfigurationId fcid;
        final Map<String, RocketComponent> ids = new HashMap<>();
        final WarningSet buildWarnings = new WarningSet();
        /** Opt-in Rogers Modified Barrowman body-fin interference (feature #3). */
        boolean rogersKbf = false;
        /** Opt-in supersonic aerodynamics (feature #1 Phase 1). */
        boolean supersonicAero = false;
        boolean hybridAero = false;
        // v0.235 (Eric, 2026-12-11): on by default, as in BarrowmanCalculator; Classic never reads them.
        boolean experimentalSupersonicBase = true;
        boolean experimentalSweepWave = true;
        boolean experimentalKbfSectionSweep = true;
        // Row 24 (Eric, 2027-01-01): the corrected roll pair is the default; Classic never reads it.
        boolean experimentalRollPair = true;
        boolean pressureThrustEnabled = true;
        boolean nozzleBaseReliefEnabled = true;
        // C17 (Eric, 2026-12-14): candidate A is the default; "off" flies the pre-C17 law.
        BodyBaseCandidate bodyBaseCandidate = BodyBaseCandidate.A;
        // C12 (Eric, 2026-12-15): arm+linear1 is the default; "off" flies the pre-C12 damping.
        PitchDampingCandidate pitchDampingCandidate = PitchDampingCandidate.ARM_LINEAR1;
        // C18 (Eric, 2026-12-15): A16 is the default; "off" flies the pre-C18 base law.
        BoatTailCandidate boatTailCandidate = BoatTailCandidate.A16;
        // C25: the tail-off fade, SEP_LINEAR by default since v0.265 (Tier 0 row 203).
        PressureThrustTailoff pressureThrustTailoff = PressureThrustTailoff.SEP_LINEAR;
        double hybridLow = BarrowmanCalculator.M_LOW;
        double hybridHigh = BarrowmanCalculator.M_HIGH;

        RocketCtx(Rocket rocket, AxialStage stage, FlightConfigurationId fcid) {
            this.rocket = rocket;
            this.stage = stage;
            this.fcid = fcid;
        }
    }

    private static Transition.Shape shapeOf(String name) {
        switch (name.toLowerCase()) {
            case "conical": return Transition.Shape.CONICAL;
            case "ellipsoid": return Transition.Shape.ELLIPSOID;
            case "power": return Transition.Shape.POWER;
            case "parabolic": return Transition.Shape.PARABOLIC;
            case "haack": return Transition.Shape.HAACK;
            case "ogive":
            default: return Transition.Shape.OGIVE;
        }
    }

    private static void setBulkMaterial(RocketComponent c, double density) {
        if (density <= 0) {
            return; // keep the component's default material
        }
        Material m = Material.newMaterial(Material.Type.BULK, "custom", density, true);
        if (c instanceof info.openrocket.core.rocketcomponent.ExternalComponent) {
            ((info.openrocket.core.rocketcomponent.ExternalComponent) c).setMaterial(m);
        } else if (c instanceof info.openrocket.core.rocketcomponent.StructuralComponent) {
            ((info.openrocket.core.rocketcomponent.StructuralComponent) c).setMaterial(m);
        }
    }

    private static String flightDataToJson(FlightData data, boolean fullSeries,
            RocketCtx ctx, DelayProbeListener delayProbe) {
        StringBuilder sb = new StringBuilder("{\"summary\":{");
        num(sb, "maxAltitude", data.getMaxAltitude()).append(',');
        num(sb, "maxVelocity", data.getMaxVelocity()).append(',');
        num(sb, "maxAcceleration", data.getMaxAcceleration()).append(',');
        num(sb, "maxMachNumber", data.getMaxMachNumber()).append(',');
        num(sb, "timeToApogee", data.getTimeToApogee()).append(',');
        num(sb, "flightTime", data.getFlightTime()).append(',');
        num(sb, "groundHitVelocity", data.getGroundHitVelocity()).append(',');
        num(sb, "launchRodVelocity", data.getLaunchRodVelocity()).append(',');
        num(sb, "deploymentVelocity", data.getDeploymentVelocity()).append(',');
        num(sb, "optimumDelay", data.getOptimumDelay());
        WarningSet warnings = data.getWarningSet();
        if (!ctx.buildWarnings.isEmpty()) {
            warnings = new WarningSet();
            warnings.addAll(data.getWarningSet());
            warnings.addAll(ctx.buildWarnings);
        }
        double pressureImpulse = 0;
        double reliefImpulse = 0;
        double curveImpulse = 0;
        boolean nozzleTermsEvaluated = false;
        for (int i = 0; i < data.getBranchCount(); i++) {
            FlightDataBranch branch = data.getBranch(i);
            pressureImpulse += branch.getPressureThrustImpulse();
            reliefImpulse += branch.getBaseReliefImpulse();
            curveImpulse += branch.getNozzledCurveImpulse();
            nozzleTermsEvaluated |= branch.hasEvaluatedNozzleTerms();
        }
        sb.append(",\"nozzleTermsEvaluated\":").append(nozzleTermsEvaluated);
        sb.append(",\"nozzleImpulses\":{");
        num(sb, "pressureThrustNs", pressureImpulse).append(',');
        num(sb, "pressureThrustPercent", curveImpulse > 0 ? 100 * pressureImpulse / curveImpulse : 0).append(',');
        num(sb, "baseReliefNs", reliefImpulse).append(',');
        num(sb, "curveImpulseNs", curveImpulse).append('}');
        // C25: tail-off diagnostics, summed over branches. Emit them when at least
        // one counter was recorded. OFF mode records none.
        long[] tailoff = new long[FlightDataBranch.TAILOFF_COUNT_NAMES.length];
        boolean anyTailoff = false;
        for (int i = 0; i < data.getBranchCount(); i++) {
            for (int j = 0; j < tailoff.length; j++) {
                tailoff[j] += data.getBranch(i).getTailoffCount(j);
                anyTailoff |= tailoff[j] != 0;
            }
        }
        if (anyTailoff) {
            sb.append(",\"pressureThrustTailoff\":{");
            for (int j = 0; j < tailoff.length; j++) {
                if (j > 0) sb.append(',');
                sb.append('"').append(FlightDataBranch.TAILOFF_COUNT_NAMES[j]).append("\":").append(tailoff[j]);
            }
            sb.append('}');
        }
        sb.append("},\"warnings\":");
        appendWarnings(sb, warnings, ctx);
        sb.append(",\"warningTexts\":");
        appendWarningTexts(sb, warnings);
        sb.append(",\"events\":");
        appendEvents(sb, data.getBranch(0), ctx);
        sb.append(",\"series\":");
        appendBranchSeries(sb, data.getBranch(0), fullSeries);
        // Staged flights: EVERY branch (sustainer = branch 0, then each
        // separated booster's own descent), each with name, events, series.
        // Omitted for single-branch flights — no payload change.
        if (data.getBranchCount() > 1) {
            sb.append(",\"branches\":[");
            for (int i = 0; i < data.getBranchCount(); i++) {
                if (i > 0) sb.append(',');
                FlightDataBranch b = data.getBranch(i);
                sb.append("{\"name\":\"").append(escape(String.valueOf(b.getName())))
                        .append("\",\"events\":");
                appendEvents(sb, b, ctx);
                sb.append(",\"series\":");
                appendBranchSeries(sb, b, fullSeries);
                sb.append('}');
            }
            sb.append(']');
        }
        if (delayProbe != null) {
            sb.append(",\"delayProbe\":{\"version\":1,\"branches\":[");
            for (int i = 0; i < data.getBranchCount(); i++) {
                if (i > 0) sb.append(',');
                FlightDataBranch b = data.getBranch(i);
                sb.append("{\"id\":\"branch-").append(i).append("\",\"name\":\"")
                        .append(escape(b.getName())).append("\",\"mountIds\":[");
                FlightConfiguration config = delayProbe.configurations.get(b);
                boolean first = true;
                if (config != null) {
                    for (RocketComponent c : config.getActiveComponents()) {
                        if (!(c instanceof MotorMount)) continue;
                        String id = componentId(ctx, c);
                        if (id == null) continue;
                        if (!first) sb.append(',');
                        first = false;
                        sb.append('"').append(escape(id)).append('"');
                    }
                }
                sb.append(']');
                // The same separation event object is recorded in both branches.
                // Compare identity, not names or stage numbers (parallel stages).
                if (i > 0) {
                    FlightEvent split = b.getFirstEvent(FlightEvent.Type.STAGE_SEPARATION);
                    for (int j = 0; j < i; j++) {
                        boolean found = false;
                        for (FlightEvent ev : data.getBranch(j).getEvents()) {
                            if (ev == split) { found = true; break; }
                        }
                        if (found) {
                            sb.append(",\"parentId\":\"branch-").append(j).append('"');
                            num(sb.append(','), "separationTime", split.getTime());
                            break;
                        }
                    }
                }
                sb.append(",\"events\":");
                appendEvents(sb, b, ctx);
                sb.append(",\"series\":");
                appendBranchSeries(sb, b, false);
                sb.append('}');
            }
            sb.append("]}");
        }
        return sb.append('}').toString();
    }

    /**
     * Simulation warnings (FlightData.getWarningSet()) as structured entries:
     * "key" — stable machine identity (see warningKey), "message" — the human
     * text (Warning.toString(), source component names included), "priority" —
     * LOW|NORMAL|HIGH (MessagePriority's own export labels).
     * Typed numeric warnings also carry a raw SI quantity and source snapshots.
     */
    private static void appendWarnings(StringBuilder sb, WarningSet warnings, RocketCtx ctx) {
        sb.append('[');
        boolean first = true;
        for (info.openrocket.core.logging.Warning w : warnings) {
            if (!first) sb.append(',');
            first = false;
            sb.append("{\"key\":\"").append(escape(warningKey(w)))
                    .append("\",\"message\":\"").append(escape(String.valueOf(w)))
                    .append("\",\"priority\":\"")
                    .append(w.getPriority().getExportLabel()).append('"');
            appendWarningQuantity(sb, w);
            appendWarningSources(sb, w, ctx);
            sb.append('}');
        }
        sb.append(']');
    }

    /** Raw SI only: never recover quantities by parsing the translated text. */
    private static void appendWarningQuantity(StringBuilder sb, info.openrocket.core.logging.Warning w) {
        String kind;
        double value;
        if (w instanceof info.openrocket.core.logging.Warning.HighSpeedDeployment) {
            kind = "velocity";
            value = ((info.openrocket.core.logging.Warning.HighSpeedDeployment) w).getSpeed();
        } else if (w instanceof info.openrocket.core.logging.Warning.LargeAOA) {
            kind = "angle";
            value = ((info.openrocket.core.logging.Warning.LargeAOA) w).getAOA();
        } else {
            return;
        }
        if (Double.isFinite(value)) {
            sb.append(",\"quantity\":{\"kind\":\"").append(kind)
                    .append("\",\"value\":").append(value).append('}');
        }
    }

    /** Snapshot names and app IDs; removed sources remain explicit nulls. */
    private static void appendWarningSources(StringBuilder sb, info.openrocket.core.logging.Warning w, RocketCtx ctx) {
        sb.append(",\"sources\":[");
        RocketComponent[] sources = w.getSources();
        if (sources != null) {
            boolean first = true;
            for (RocketComponent source : sources) {
                if (!first) sb.append(',');
                first = false;
                if (source == null) {
                    sb.append("null");
                    continue;
                }
                sb.append("{\"name\":\"").append(escape(source.getName())).append('"');
                String id = componentId(ctx, source);
                if (id != null) sb.append(",\"id\":\"").append(escape(id)).append('"');
                sb.append('}');
            }
        }
        sb.append(']');
    }

    /**
     * Plain warning messages, same "warningTexts" shape and naming as
     * getStaticInfo() — the app treats static and flight warnings alike.
     */
    private static void appendWarningTexts(StringBuilder sb, WarningSet warnings) {
        sb.append('[');
        boolean first = true;
        for (info.openrocket.core.logging.Warning w : warnings) {
            if (!first) sb.append(',');
            first = false;
            sb.append('"').append(escape(String.valueOf(w))).append('"');
        }
        sb.append(']');
    }

    /**
     * Stable machine identity for a Warning. No reflection — TeaVM's class
     * metadata must never leak into difftest-compared output — so the typed
     * Warning subclasses are enumerated by hand. Every other warning is a
     * Warning.Other; the shim translator is a DebugTranslator, so those texts
     * start with the bracketed l10n key ("[Warning.NO_RECOVERY_DEVICE]…"),
     * and that key IS the identity. Anything else falls back to "Other".
     */
    private static String warningKey(info.openrocket.core.logging.Warning w) {
        if (w instanceof info.openrocket.core.logging.Warning.LargeAOA) {
            return "LargeAOA";
        }
        if (w instanceof info.openrocket.core.logging.Warning.HighSpeedDeployment) {
            return "HighSpeedDeployment";
        }
        if (w instanceof info.openrocket.core.logging.Warning.EventAfterLanding) {
            return "EventAfterLanding";
        }
        if (w instanceof info.openrocket.core.logging.Warning.MissingMotor) {
            return "MissingMotor";
        }
        String text = w.getMessageDescription();
        final String prefix = "[Warning.";
        if (text != null && text.startsWith(prefix)) {
            int end = text.indexOf(']');
            if (end > prefix.length()) {
                return text.substring(prefix.length(), end);
            }
        }
        return "Other";
    }

    private static String componentId(RocketCtx ctx, RocketComponent component) {
        if (component == null) return null;
        for (Map.Entry<String, RocketComponent> entry : ctx.ids.entrySet()) {
            if (entry.getValue().getID().equals(component.getID())) return entry.getKey();
        }
        return null;
    }

    private static void appendEvents(StringBuilder sb, FlightDataBranch branch, RocketCtx ctx) {
        sb.append('[');
        boolean first = true;
        for (FlightEvent ev : branch.getEvents()) {
            if (!first) sb.append(',');
            first = false;
            sb.append("{\"type\":\"").append(ev.getType().name()).append("\",\"time\":")
                    .append(ev.getTime());
            String sourceId = componentId(ctx, ev.getSource());
            if (sourceId != null) sb.append(",\"sourceId\":\"").append(escape(sourceId)).append('"');
            if (ev.getData() instanceof info.openrocket.core.simulation.MotorClusterState) {
                String mountId = componentId(ctx, (RocketComponent)
                        ((info.openrocket.core.simulation.MotorClusterState) ev.getData()).getMount());
                if (mountId != null) sb.append(",\"motorMountId\":\"").append(escape(mountId)).append('"');
            }
            // Source component name — tells dual-deployment rockets apart
            // (WHICH recovery device deployed: drogue vs main).
            RocketComponent src = ev.getSource();
            if (src != null && src.getName() != null) {
                sb.append(",\"source\":\"").append(escape(src.getName())).append('"');
            }
            // WHY a SIM_ABORT happened. The kernel hangs a SimulationAbort off
            // the event carrying one of ten causes; dropping it left the app
            // with a flight that simply stopped and nothing to say about it.
            //
            // The enum NAME only, never Cause.toString(): that goes through the
            // kernel's Translator, and this build ships no resource bundle, so
            // it returns the bracketed l10n key ("[SimulationAbort.tumble-
            // UnderThrust]"). The app words these itself — simReport.ts
            // ABORT_CAUSES, following desktop's messages.properties.
            if (ev.getData() instanceof SimulationAbort) {
                SimulationAbort abort = (SimulationAbort) ev.getData();
                sb.append(",\"cause\":\"").append(abort.getCause().name()).append('"');
            }
            sb.append('}');
        }
        sb.append(']');
    }

    /**
     * The 12 types serialized under friendly names in appendBranchSeries —
     * re-emitting them under their symbols ("t", "h"…) would be pure byte
     * duplication (~17% of the payload), so the symbol-keyed section always
     * skips them.
     */
    private static final java.util.Set<FlightDataType> FRIENDLY_NAMED_TYPES =
            new java.util.HashSet<>(java.util.Arrays.asList(
                    FlightDataType.TYPE_TIME, FlightDataType.TYPE_ALTITUDE,
                    FlightDataType.TYPE_VELOCITY_TOTAL, FlightDataType.TYPE_ACCELERATION_TOTAL,
                    FlightDataType.TYPE_MASS, FlightDataType.TYPE_THRUST_FORCE,
                    FlightDataType.TYPE_DRAG_FORCE, FlightDataType.TYPE_MACH_NUMBER,
                    FlightDataType.TYPE_STABILITY, FlightDataType.TYPE_CP_LOCATION,
                    FlightDataType.TYPE_CG_LOCATION, FlightDataType.TYPE_AOA));

    /**
     * The symbol series the app's flight report consumes on EVERY run —
     * lateral drift (Pl, thetal, Px, Py), roll rate (dPhi) and VERTICAL
     * VELOCITY (Vz), and local speed of sound (Vs) for Mach-based opening
     * airspeed -- the only symbol keys "summary" mode emits.
     *
     * Vz is here because the landing and drogue verdicts are judged on the
     * VERTICAL rate, while the friendly "velocity" series is
     * TYPE_VELOCITY_TOTAL — speed over the ground, which under canopy carries
     * the whole of the wind drift. v0.100 differenced the altitude series as a
     * stand-in; measured, that is 0.012 % off on a settled descent but reads
     * tens of percent fast when the last device opens inside the 1.5 s
     * differencing window (18 % measured with 1.45 s under the main). Measured
     * price of carrying it: about 1 % of a 120 ms run, and +6.9 % of the
     * series payload.
     *
     * TYPE_COMPUTATION_TIME (tc) is NOT here and must never be: it is
     * wall-clock measurement noise and it breaks same-seed determinism.
     */
    private static final java.util.Set<FlightDataType> SUMMARY_SYMBOL_TYPES =
            new java.util.HashSet<>(java.util.Arrays.asList(
                    FlightDataType.TYPE_POSITION_XY, FlightDataType.TYPE_POSITION_DIRECTION,
                    FlightDataType.TYPE_POSITION_X, FlightDataType.TYPE_POSITION_Y,
                    FlightDataType.TYPE_ROLL_RATE, FlightDataType.TYPE_VELOCITY_Z,
                    FlightDataType.TYPE_SPEED_OF_SOUND));

    private static void appendBranchSeries(StringBuilder sb, FlightDataBranch branch, boolean fullSeries) {
        // Primitive snapshots avoid boxing every sample on the JSON path.
        sb.append('{');
        appendSeries(sb, "time", branch.getValuesCopy(FlightDataType.TYPE_TIME)).append(',');
        appendSeries(sb, "altitude", branch.getValuesCopy(FlightDataType.TYPE_ALTITUDE)).append(',');
        appendSeries(sb, "velocity", branch.getValuesCopy(FlightDataType.TYPE_VELOCITY_TOTAL)).append(',');
        appendSeries(sb, "acceleration", branch.getValuesCopy(FlightDataType.TYPE_ACCELERATION_TOTAL)).append(',');
        appendSeries(sb, "mass", branch.getValuesCopy(FlightDataType.TYPE_MASS)).append(',');
        appendSeries(sb, "thrust", branch.getValuesCopy(FlightDataType.TYPE_THRUST_FORCE)).append(',');
        appendSeries(sb, "drag", branch.getValuesCopy(FlightDataType.TYPE_DRAG_FORCE)).append(',');
        appendSeries(sb, "mach", branch.getValuesCopy(FlightDataType.TYPE_MACH_NUMBER)).append(',');
        appendSeries(sb, "stability", branch.getValuesCopy(FlightDataType.TYPE_STABILITY)).append(',');
        appendSeries(sb, "cpLocation", branch.getValuesCopy(FlightDataType.TYPE_CP_LOCATION)).append(',');
        appendSeries(sb, "cgLocation", branch.getValuesCopy(FlightDataType.TYPE_CG_LOCATION)).append(',');
        appendSeries(sb, "aoa", branch.getValuesCopy(FlightDataType.TYPE_AOA));
        sb.append(',');
        appendSeries(sb, "activeLength", branch.getValuesCopy(ActiveLengthListener.LENGTH));
        // Symbol-keyed series ("Pl", "Cdf", "mp"…) beyond the friendly
        // dozen, in getTypes()' natural sort order — only the types this
        // branch actually carries. Key ORDER is deterministic; with
        // TYPE_COMPUTATION_TIME (tc, wall-clock measurement noise) excluded
        // the VALUES now are too, so difftest can compare the whole payload.
        // Summary mode emits only SUMMARY_SYMBOL_TYPES; full mode emits
        // everything except tc and the friendly-named duplicates.
        for (FlightDataType type : branch.getTypes()) {
            if (type.equals(ActiveLengthListener.LENGTH)) continue;
            if (fullSeries
                    ? (type.equals(FlightDataType.TYPE_COMPUTATION_TIME)
                            || FRIENDLY_NAMED_TYPES.contains(type))
                    : !SUMMARY_SYMBOL_TYPES.contains(type)) {
                continue;
            }
            double[] values = branch.getValuesCopy(type);
            if (values == null) {
                continue;
            }
            sb.append(',');
            appendSeries(sb, escape(type.getSymbol()), values);
        }
        sb.append('}');
    }

    private static StringBuilder appendSeries(StringBuilder sb, String name, double[] values) {
        sb.append('"').append(name).append("\":[");
        if (values != null) {
            for (int i = 0; i < values.length; i++) {
                if (i > 0) sb.append(',');
                double v = values[i];
                // isInfinite too: Java Double.toString(Infinity) is a bare
                // 'Infinity', which JSON.parse rejects — one such sample
                // would kill the whole result (num() already guards this).
                sb.append(Double.isNaN(v) || Double.isInfinite(v) ? "null" : Double.toString(v));
            }
        }
        return sb.append(']');
    }

    private static StringBuilder num(StringBuilder sb, String key, double value) {
        sb.append('"').append(key).append("\":");
        if (Double.isNaN(value) || Double.isInfinite(value)) {
            return sb.append("null");
        }
        return sb.append(value);
    }

    private static String escape(String s) {
        // Control characters must be escaped too: component names arrive through
        // buildRocket JSON (JsonLite decodes \n etc. into real chars) and are
        // re-emitted inside JSON string literals — a raw newline there makes the
        // whole payload unparseable by JSON.parse on the JS side.
        StringBuilder sb = new StringBuilder(s.length() + 8);
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '\\': sb.append("\\\\"); break;
                case '"': sb.append("\\\""); break;
                case '\n': sb.append("\\n"); break;
                case '\r': sb.append("\\r"); break;
                case '\t': sb.append("\\t"); break;
                default:
                    if (c < 0x20) {
                        // Hand-rolled backslash-u00XX (avoid String.format —
                        // TeaVM's Formatter is incomplete, see the %g ledger note).
                        sb.append("\\u00");
                        sb.append(Character.forDigit((c >> 4) & 0xF, 16));
                        sb.append(Character.forDigit(c & 0xF, 16));
                    } else {
                        sb.append(c);
                    }
            }
        }
        return sb.toString();
    }

    /**
     * The error for a handle that is not registered (audit 2026-09-22).
     * <p>
     * reset() frees every handle and the app calls it on every rebuild. It used to
     * rewind nextHandle to 1 as well, so a handle held across a reset - a Batch
     * sweep's pooled candidate when Ctrl+Z rebuilt the design mid-sweep, a rocket
     * kept by a stale closure - silently addressed whatever was built next under
     * the same number (measured: a stale handle reported the NEW design's length).
     * The counter is now monotonic for the life of the module, so every number
     * below it was issued, and a missing issued handle was released or reset.
     * Release also frees the rocket's derived handles. 2^31 handles
     * would wrap; a session builds thousands.
     * <p>
     * Placed at the end of the file, with the edits above kept line-for-line, so
     * the line numbers the app's comments cite into this file stay true.
     */
    private static IllegalArgumentException unknownOrStale(int handle) {
        if (0 < handle && handle < nextHandle) {
            return new IllegalArgumentException("stale engine handle " + handle
                    + ": released or reset after it was built - rebuild the rocket");
        }
        return new IllegalArgumentException("Unknown handle: " + handle);
    }
}
