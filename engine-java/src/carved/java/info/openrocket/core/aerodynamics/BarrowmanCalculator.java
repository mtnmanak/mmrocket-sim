package info.openrocket.core.aerodynamics;

import static info.openrocket.core.util.MathUtil.pow2;

import info.openrocket.core.logging.Warning;
import info.openrocket.core.logging.WarningSet;
import info.openrocket.core.rocketcomponent.AxialStage;
import info.openrocket.core.rocketcomponent.MotorMount;
import info.openrocket.core.motor.MotorConfiguration;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import info.openrocket.core.aerodynamics.barrowman.ComponentAssemblyCalc;
import info.openrocket.core.aerodynamics.barrowman.FinSetCalc;
import info.openrocket.core.aerodynamics.barrowman.LaunchLugCalc;
import info.openrocket.core.aerodynamics.barrowman.RailButtonCalc;
import info.openrocket.core.aerodynamics.barrowman.SymmetricComponentCalc;
import info.openrocket.core.aerodynamics.barrowman.TubeFinSetCalc;
import info.openrocket.core.aerodynamics.barrowman.RocketComponentCalc;
import info.openrocket.core.rocketcomponent.position.AxialMethod;
import info.openrocket.core.rocketcomponent.position.RadiusMethod;
import info.openrocket.core.rocketcomponent.ComponentAssembly;
import info.openrocket.core.rocketcomponent.ExternalComponent;
import info.openrocket.core.rocketcomponent.ExternalComponent.Finish;
import info.openrocket.core.rocketcomponent.FinSet;
import info.openrocket.core.rocketcomponent.LaunchLug;
import info.openrocket.core.rocketcomponent.RailButton;
import info.openrocket.core.rocketcomponent.TubeFinSet;
import info.openrocket.core.rocketcomponent.FlightConfiguration;
import info.openrocket.core.rocketcomponent.InstanceContext;
import info.openrocket.core.rocketcomponent.InstanceMap;
import info.openrocket.core.rocketcomponent.ParallelStage;
import info.openrocket.core.rocketcomponent.PodSet;
import info.openrocket.core.rocketcomponent.Rocket;
import info.openrocket.core.rocketcomponent.RocketComponent;
import info.openrocket.core.rocketcomponent.SymmetricComponent;
import info.openrocket.core.unit.UnitGroup;
import info.openrocket.core.util.Coordinate;
import info.openrocket.core.util.MathUtil;
import info.openrocket.core.util.ModID;
import info.openrocket.core.util.PolyInterpolator;
import info.openrocket.core.util.Reflection;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedList;
import java.util.List;
import java.util.Map;
import java.util.Queue;
import java.util.Set;

/**
 * An aerodynamic calculator that uses the extended Barrowman method to
 * calculate the CP of a rocket.
 * 
 * @author Sampo Niskanen <sampo.niskanen@iki.fi>
 */
public class BarrowmanCalculator extends AbstractAerodynamicCalculator {
	public static final double M_LOW = 0.8;
	public static final double M_HIGH = 1.2;
	private static final Logger log = LoggerFactory.getLogger(BarrowmanCalculator.class);

	private static final String BARROWMAN_PACKAGE = "info.openrocket.core.aerodynamics.barrowman";
	private static final String BARROWMAN_SUFFIX = "Calc";
	
	private Map<RocketComponent, RocketComponentCalc> calcMap = null;
	private InlinePodBaseIndex inlinePodBaseIndex = null;
	private ModID inlinePodBaseModID = null;
	// The index holds component objects, so it belongs to one copy of the rocket.
	// A copy made with copyWithOriginalID() keeps the modification IDs (KL2-1).
	private Rocket inlinePodBaseRocket = null;

	private double cacheDiameter = -1;
	private double cacheLength = -1;

	/**
	 * PATCH (RASAero feature #3, see engine-java/patches/LEDGER.md): opt-in
	 * "Rogers Modified Barrowman" body-in-presence-of-fins interference (Kbf).
	 * Default false ⇒ bit-identical to classic Barrowman. Threaded into each
	 * FinSetCalc at construction (createCalcObject).
	 */
	private boolean rogersKbf = false;

	/**
	 * PATCH (RASAero feature #1 Phase 1, see engine-java/patches/LEDGER.md):
	 * opt-in supersonic aerodynamics — corrected supersonic fin normal force
	 * (2D Busemann level + finite-span correction), exact NACA-1307 body-fin
	 * interference, and Mach-dependent nose CNa growth. Threaded into
	 * FinSetCalc and SymmetricComponentCalc at calcMap build. Default false
	 * ⇒ bit-identical to classic Extended Barrowman.
	 */
	private boolean supersonicAero = false;

	/**
	 * PATCH (MMRocket Sim, body-proportional CD override — see
	 * engine-java/patches/LEDGER.md and RocketComponent.overrideCDBodyRatio).
	 *
	 * The ROCKET BODY'S OWN drag, split the way Chuck Rogers tells OpenRocket users to
	 * split it by hand ("You can add up the Cds of the body components and subtract the
	 * base drag of the aft body", TRF 197641 #2, endorsed by him in #4): the
	 * SymmetricComponent-only part of each of the three computed drag buckets. A
	 * component carrying a body-RATIO override is charged `ratio * (friction + pressure
	 * [+ base])` from these instead of a frozen scalar.
	 *
	 * PER-CALL SCRATCH, and the ordering is load-bearing. Both callers of
	 * {@link #calculateOverrideCD} — getForceAnalysis and getAerodynamicForces — compute
	 * friction, then pressure, then base, then the override, in that order and with
	 * nothing between; these three are written at the end of those three methods and read
	 * only by the fourth. The calculator is single-threaded (the whole kernel is: `core`
	 * has no threading), which is the same assumption `calcMap` already
	 * make. Initialised to 0 so a hypothetical future caller that skipped the three would
	 * charge zero rather than a stale number or a NaN.
	 *
	 * MEASURED, and this is why the reference is computed HERE rather than handed in from
	 * the app: summing these three over the ARCAS-Long fixture reproduces the app's
	 * stripped-rocket probe (a separate rocket built with every appendage deleted) to at
	 * worst 5.6e-17 absolute — 0 to 1 ulp — at all 20 Mach points from 0.10 to 2.00. The
	 * app cannot do it per-Mach in flight: getAerodynamicForces passes a null force map,
	 * so no per-component decomposition exists during a simulation, and the app hands the
	 * kernel one static tree per flight.
	 */
	private double lastBodyFrictionCD = 0;
	/** PATCH (MMRocket Sim): see {@link #lastBodyFrictionCD}. Body PRESSURE drag. */
	private double lastBodyPressureCD = 0;
	/** PATCH (MMRocket Sim): see {@link #lastBodyFrictionCD}. Body BASE drag. */
	private double lastBodyBaseCD = 0;
	private double lastNozzleBaseReliefCD;
	private double lastNozzleOverrideReliefCD;
	private boolean pressureThrustEnabled = true;
	private boolean nozzleBaseReliefEnabled = true;

	public enum BodyBaseCandidate { OFF, A, B, D4821 }

	// C17 (Eric, 2026-12-14: "go on C17 A"): A is the shipped default for Rogers Kbf,
	// Supersonic, Hybrid and Auto. OFF, B and D4821 stay as research values; Classic never reads it.
	private BodyBaseCandidate bodyBaseCandidate = BodyBaseCandidate.A;

	public void setBodyBaseCandidate(BodyBaseCandidate candidate) {
		if (bodyBaseCandidate != candidate) {
			bodyBaseCandidate = candidate;
			bodyReferenceProbe = null;
			fullBodyReference = Double.NaN;
			normalizedBodyScales.clear();
		}
	}

	public void setPressureThrustEnabled(boolean enabled) {
		pressureThrustEnabled = enabled;
	}

	public boolean isPressureThrustEnabled() {
		return pressureThrustEnabled;
	}

	public void setNozzleBaseReliefEnabled(boolean enabled) {
		nozzleBaseReliefEnabled = enabled;
	}

	/**
	 * PATCH (round 2 row 12, decision 4; see engine-java/patches/LEDGER.md):
	 * pitch and yaw damping about the CG. C12 (Eric, 2026-12-15: "go on C12
	 * (a)"): ARM_LINEAR1 is the shipped default for Rogers Kbf, Supersonic,
	 * Hybrid and Auto; OFF, ARM and ARM_LINEAR3 stay as research values.
	 * OFF is the 24.12 damping (nose-tip arms, x3, no yaw damping).
	 * ARM: the 24.12 quadratic damping about the CG (body extents of the
	 * active stages, cap against the moment about the CG, yaw sign fixed),
	 * x3 kept. ARM_LINEAR1 and ARM_LINEAR3 add linear rotary damping
	 * sum CNa_i (x_i - x_cg)^2 q / (V d) (Barrowman 3-108 to 3-114) to that
	 * quadratic term taken x1 or x3. Classic never reads it.
	 */
	public enum PitchDampingCandidate {
		OFF(false, 3), ARM(false, 3), ARM_LINEAR1(true, 1), ARM_LINEAR3(true, 3);

		final boolean linear;
		final double quadraticFactor;

		PitchDampingCandidate(boolean linear, double quadraticFactor) {
			this.linear = linear;
			this.quadraticFactor = quadraticFactor;
		}
	}

	// C12 (Eric, 2026-12-15): ARM_LINEAR1 is the default; Classic never reads it.
	private PitchDampingCandidate pitchDampingCandidate = PitchDampingCandidate.ARM_LINEAR1;
	// Per-instance CNa moments of the last calculateNonAxialForces pass (row 12 only).
	private double dampingCNa0;
	private double dampingCNa1;
	private double dampingCNa2;
	// Row 12: body extents of the active stages, cached per configuration state.
	private ModID dampingExtentModID = null;
	private double dampingDiameter;
	private double dampingBodyLength;
	private double dampingForeX;
	private double dampingAftX;

	public void setPitchDampingCandidate(PitchDampingCandidate candidate) {
		pitchDampingCandidate = candidate;
	}

	public PitchDampingCandidate getPitchDampingCandidate() {
		return pitchDampingCandidate;
	}

	/** Row 12: true when the damping is taken about the flight conditions' pitch centre (the CG). */
	public boolean usesCgPitchCenter() {
		return pitchDampingCandidate != PitchDampingCandidate.OFF && (rogersKbf || supersonicAero);
	}

	/**
	 * Round 2 row 18, decision 12 (Eric, 14 Dec 2026): two boat-tail candidates, each built
	 * and scored alone. C18 (Eric, 2026-12-15: "go on ... C18 (b)"): A16 is the shipped
	 * default; it acts in Supersonic, Hybrid's supersonic endpoint and Auto when it re-flies
	 * Supersonic. OFF (pre-C18, bit-identical), A, B, A8 and A10 stay as research values.
	 * A: Supersonic model (so Hybrid's supersonic endpoint): the base behind a boat tail
	 *    follows the cube law above Mach 1.2, blending linearly from the shipped square law
	 *    over Mach 1.05-1.2.
	 * B: Rogers Kbf only: the same base law, plus the Prandtl-Meyer expansion boat-tail term
	 *    from Mach 1.2 (linear ramp over 1.05-1.2, no transonic plateau).
	 * Classic ignores both.
	 * A8, A10, A16 (C18-cap, research): A applied only where the boat tail is at or below
	 *    8, 10 or 16 deg (see boatTailWithinCap); above the cap the shipped square law stays.
	 */
	public enum BoatTailCandidate { OFF, A, B, A8, A10, A16 }

	// C18 (Eric, 2026-12-15): A16 is the default; Rogers Kbf and Classic never take it (boatTailCubeBase).
	private BoatTailCandidate boatTailCandidate = BoatTailCandidate.A16;

	public void setBoatTailCandidate(BoatTailCandidate candidate) {
		if (boatTailCandidate != candidate) {
			boatTailCandidate = candidate;
			calcMap = null;
		}
	}

	/**
	 * PATCH (round 2 row 25, C25; see engine-java/patches/LEDGER.md): how the nozzle terms
	 * (pressure thrust and base relief) fade in tail-off. SEP_LINEAR is the default and what
	 * the app flies (Tier 0 row 203, Eric, 25 Dec 2026); the others are research arms.
	 * OFF is the binary gate shipped until v0.264, bit-identical to it. SP8039 is the NASA SP-8039 fade
	 * at gamma 1.20 and eta_F 0.96; the _G118/_G125/_E092/_E098 values are its gamma and
	 * eta_F sensitivity arms; SP8039_R95 is the relief-share upper bound (the jet credited
	 * out to the 0.95-ambient point, eps_0.95/eps, instead of the separation point,
	 * eps_i/eps; the thrust half is SP8039's); CUT is the sourced-onset hard cut (the
	 * bracket, not a candidate). Read by AbstractSimulationStepper.applyThrustState from
	 * the outer calculator; Classic never takes it (the same model gate as both nozzle terms).
	 * <p>
	 * Round 2 of the lane (Eric, Tier 0 row 202 (a), 15 Dec 2026: "give the relief its own
	 * flight-state factor"): the pressure-thrust term takes the stage factor g (flight minus
	 * stand), the base relief its own factor from the FLIGHT state only (whole while the
	 * flight nozzle flows full; the jet-filled share of the exit once it separates; the same
	 * linear ramp to zero below the stand choke thrust). See AbstractSimulationStepper.NozzleTailoff.
	 * <p>
	 * Round 3 (C25 candidate B, PREREG2 section 1, 15 Dec 2026): SEP_LINEAR is the one-parameter
	 * fade, thrust half x min(1, F / F_sep,stand) and relief x min(1, F / F_sep,flight), F_sep the
	 * stand thrust (SP8039's own stand inversion, gamma 1.20, eta_F 0.96) at the chamber pressure
	 * whose isentropic exit pressure is psi P_ref (stand) or psi P_h (flight); psi = 0.40 (the
	 * Summerfield criterion, a literature value, not fitted). SEP_LINEAR_P30 and SEP_LINEAR_P50 are
	 * its psi sensitivity arms (0.30, 0.50), reported, never chosen by fit.
	 */
	public enum PressureThrustTailoff {
		OFF(0, 0), SP8039(1.20, 0.96), SP8039_G118(1.18, 0.96), SP8039_G125(1.25, 0.96),
		SP8039_E092(1.20, 0.92), SP8039_E098(1.20, 0.98), SP8039_R95(1.20, 0.96), CUT(1.20, 0.96),
		SEP_LINEAR(1.20, 0.96, 0.40), SEP_LINEAR_P30(1.20, 0.96, 0.30), SEP_LINEAR_P50(1.20, 0.96, 0.50);

		public final double gamma;
		public final double eta;
		/** Round 3: the separation pressure ratio psi of the SEP_LINEAR arms; NaN for every other value. */
		public final double psi;

		PressureThrustTailoff(double gamma, double eta) {
			this(gamma, eta, Double.NaN);
		}

		PressureThrustTailoff(double gamma, double eta, double psi) {
			this.gamma = gamma;
			this.eta = eta;
			this.psi = psi;
		}

		public boolean isCut() {
			return this == CUT;
		}

		/** The relief-share upper-bound arm: the jet credited out to eps_0.95, not eps_i. */
		public boolean isReliefUpperBound() {
			return this == SP8039_R95;
		}
	}

	// Tier 0 row 203 (Eric, 25 Dec 2026): the gradual fade ships. OFF, the step at burnout, is a research arm now.
	private PressureThrustTailoff pressureThrustTailoff = PressureThrustTailoff.SEP_LINEAR;

	public void setPressureThrustTailoff(PressureThrustTailoff tailoff) {
		pressureThrustTailoff = tailoff == null ? PressureThrustTailoff.SEP_LINEAR : tailoff;
	}

	public PressureThrustTailoff getPressureThrustTailoff() {
		return pressureThrustTailoff;
	}

	// C25: per-flight scratch for AbstractSimulationStepper.applyThrustState (the SP-8039 model
	// for the current switch value and its per-mount constants). Never copied by newInstance:
	// a clone starts empty and rebuilds it, so no state crosses flights.
	private Object pressureThrustTailoffState;

	public Object getPressureThrustTailoffState() {
		return pressureThrustTailoffState;
	}

	public void setPressureThrustTailoffState(Object state) {
		pressureThrustTailoffState = state;
	}

	public BoatTailCandidate getBoatTailCandidate() {
		return boatTailCandidate;
	}

	/** Mach at which both candidates start to act, and Mach at which they are whole. */
	private static final double BT_CANDIDATE_ONSET_MACH = 1.05;
	private static final double BT_CANDIDATE_FULL_MACH = 1.2;

	/** True when this calculator's model takes the candidate's cube-law base. */
	private boolean boatTailCubeBase() {
		return (isBoatTailCandidateA(boatTailCandidate) && supersonicAero)
				|| (boatTailCandidate == BoatTailCandidate.B && rogersKbf && !supersonicAero);
	}

	/** A and its angle-capped variants A8, A10, A16 (the same law, the same models). */
	private static boolean isBoatTailCandidateA(BoatTailCandidate candidate) {
		return candidate == BoatTailCandidate.A || candidate == BoatTailCandidate.A8
				|| candidate == BoatTailCandidate.A10 || candidate == BoatTailCandidate.A16;
	}

	/** Cap tolerance (deg): absorbs inch/metric rounding of nominal tunnel angles (8.000007, 16.00006). */
	private static final double BT_CAP_TOLERANCE_DEG = 1e-3;

	/**
	 * C18-cap: whether the narrowing component that owns this base is gentle enough for the
	 * candidate. The angle is the chord half-angle atan((r_fore - r_aft) / length) of that
	 * component: the cone half-angle for a conical tail, the mean angle for an ogive, arc,
	 * parabolic or power tail (the mean angle NASA TN D-7192's circular arcs are quoted at).
	 * A has no cap; B never reaches here with a cap. Inclusive, within BT_CAP_TOLERANCE_DEG.
	 */
	private static boolean boatTailWithinCap(BoatTailCandidate candidate, double foreRadius,
			double aftRadius, double length) {
		double capDeg;
		if (candidate == BoatTailCandidate.A8) {
			capDeg = 8.0;
		} else if (candidate == BoatTailCandidate.A10) {
			capDeg = 10.0;
		} else if (candidate == BoatTailCandidate.A16) {
			capDeg = 16.0;
		} else {
			return true;
		}
		double thetaDeg = Math.toDegrees(Math.atan2(foreRadius - aftRadius, length));
		return thetaDeg <= capDeg + BT_CAP_TOLERANCE_DEG;
	}

	/**
	 * Cube-law multiplier on the base coefficient behind a boat tail (NSWC TR 81-156 eq. 18,
	 * C_AB = -C_PAB(M,1) (R_B/R_ref)^3 with R_ref the afterbody radius ahead of the boat tail;
	 * R-100 p. 11; Hoerner eq. 35): per unit base area the coefficient is scaled by
	 * R_B/R_ref, which is what turns the kernel's square law into the cube law. Weight 0 at
	 * and below Mach 1.05, 1 at and above Mach 1.2, linear between.
	 */
	private static double boatTailBaseFactor(double mach, double foreRadius, double aftRadius) {
		if (!(mach > BT_CANDIDATE_ONSET_MACH) || !(aftRadius < foreRadius) || !(foreRadius > 0)) {
			return 1.0;
		}
		double w = Math.min(1.0, (mach - BT_CANDIDATE_ONSET_MACH)
				/ (BT_CANDIDATE_FULL_MACH - BT_CANDIDATE_ONSET_MACH));
		return 1.0 + w * (aftRadius / foreRadius - 1.0);
	}

	// J7-K2: independent scratch calculator; never runs the override calculation.
	// Keep the reference cache across live configurations, until the design changes.
	private BarrowmanCalculator bodyReferenceProbe;
	private BarrowmanCalculator bodyNormalizationOwner;
	private final Map<String, Double> normalizedBodyScales = new HashMap<>();
	private double fullBodyReference = Double.NaN;

	protected double bodyReferenceCD(FlightConfiguration configuration) {
		if (bodyReferenceProbe == null) {
			bodyReferenceProbe = new BarrowmanCalculator();
			bodyReferenceProbe.setRogersKbf(rogersKbf);
			bodyReferenceProbe.setSupersonicAero(supersonicAero);
			bodyReferenceProbe.setBodyBaseCandidate(bodyBaseCandidate);
		}
		BarrowmanCalculator probe = bodyReferenceProbe;
		probe.checkCache(configuration);
		FlightConditions reference = new FlightConditions(configuration);
		reference.setMach(0.3);
		reference.setAOA(0);
		reference.setAtmosphericConditions(
				new info.openrocket.core.models.atmosphere.AtmosphericConditions(288.15, 101325));
		WarningSet scratch = new WarningSet();
		probe.calculateFrictionCD(configuration, reference, null, scratch);
		probe.calculatePressureCD(configuration, reference, null, scratch);
		probe.calculateBaseCD(configuration, reference, null, scratch);
		return probe.lastBodyFrictionCD + probe.lastBodyPressureCD + probe.lastBodyBaseCD;
	}

	private double normalizedBodyScale(FlightConfiguration configuration) {
		if (bodyNormalizationOwner != null) return bodyNormalizationOwner.normalizedBodyScale(configuration);
		// Do not use modID alone: batched stage mutators can leave it unchanged.
		List<AxialStage> stages = configuration.getAllStages();
		boolean all = true;
		for (AxialStage stage : stages) {
			if (!configuration.isStageActive(stage.getStageNumber())) { all = false; break; }
		}
		if (all) return 1.0;
		// getRawForceAnalysis builds calcMap without checkCache. Do not void it
		// from the all-active override path on a fresh calculator's first call.
		checkCache(configuration);
		StringBuilder active = new StringBuilder();
		for (AxialStage stage : stages) {
			int number = stage.getStageNumber();
			active.append(number).append(':').append(configuration.isStageActive(number) ? '1' : '0').append(';');
		}
		String key = active.toString();
		Double cached = normalizedBodyScales.get(key);
		if (cached != null) return cached;
		if (Double.isNaN(fullBodyReference)) {
			FlightConfiguration full = configuration.clone();
			full.setAllStages();
			full.invalidateStageBounds();
			fullBodyReference = bodyReferenceCD(full);
		}
		double live = bodyReferenceCD(configuration);
		// NaN signals that the caller must use the carrier's scalar fallback:
		// a ratio times a zero live reference would otherwise lose all drag.
		double scale = Double.isFinite(fullBodyReference) && fullBodyReference > 0
				&& Double.isFinite(live) && live > 0 ? fullBodyReference / live : Double.NaN;
		normalizedBodyScales.put(key, scale);
		return scale;
	}

	// v0.235 (Eric, 2026-12-11: "ship all three"): on by default. The setters stay so the
	// research A/B harness and score.mjs can turn each one off; Classic never reads them.
	private boolean experimentalSupersonicBase = true;
	private boolean experimentalSweepWave = true;
	private boolean experimentalKbfSectionSweep = true;
	// Round 2 row 24 (Eric, 2027-01-01): on by default. usesRollPair() keeps it out of
	// Classic, so nothing has to be switched when the model changes. See FinSetCalc.
	private boolean experimentalRollPair = true;

	private final double stallAngle = 17.5 * Math.PI / 180;
	// PATCH (OR #3093): no mutable stallMargin; see getStallAngle().
	
	public BarrowmanCalculator() {
		
	}

	/** Experimental, memoryless Kbf/Supersonic blend. Endpoints never change flags. */
	public static BarrowmanCalculator hybrid(double low, double high) {
		if (!Double.isFinite(low) || !Double.isFinite(high) || low < 0 || high <= low) {
			throw new IllegalArgumentException("Hybrid band requires finite 0 <= low < high");
		}
		return new HybridCalculator(low, high);
	}

	// Must remain a BarrowmanCalculator: RK4 uses instanceof to admit pressure thrust.
	private static final class HybridCalculator extends BarrowmanCalculator {
		private final BarrowmanCalculator kbf = new BarrowmanCalculator();
		private final BarrowmanCalculator supersonic = new BarrowmanCalculator();
		private final double low;
		private final double high;

		HybridCalculator(double low, double high) {
			this.low = low;
			this.high = high;
			setRogersKbf(true);
			kbf.setRogersKbf(true);
			supersonic.setRogersKbf(true);
			supersonic.setSupersonicAero(true);
			// Both endpoints use ONE reference curve and cache, evaluated with
			// this Hybrid band's fixed-M0.3 weight, never the current Mach.
			kbf.bodyNormalizationOwner = this;
			supersonic.bodyNormalizationOwner = this;
		}

		@Override
		protected double bodyReferenceCD(FlightConfiguration configuration) {
			FlightConditions reference = new FlightConditions(configuration);
			reference.setMach(0.3);
			double w = weight(reference);
			if (w == 0) return kbf.bodyReferenceCD(configuration);
			if (w == 1) return supersonic.bodyReferenceCD(configuration);
			return mix(kbf.bodyReferenceCD(configuration), supersonic.bodyReferenceCD(configuration), w);
		}

		@Override
		public BarrowmanCalculator newInstance() {
			BarrowmanCalculator copy = hybrid(low, high);
			copy.setExperimentalSupersonicBase(kbf.experimentalSupersonicBase);
			copy.setExperimentalSweepWave(kbf.experimentalSweepWave);
			copy.setExperimentalKbfSectionSweep(kbf.experimentalKbfSectionSweep);
			copy.setExperimentalRollPair(kbf.experimentalRollPair);
			copy.setPressureThrustEnabled(isPressureThrustEnabled());
			copy.setNozzleBaseReliefEnabled(kbf.nozzleBaseReliefEnabled);
			copy.setBodyBaseCandidate(kbf.bodyBaseCandidate);
			copy.setPitchDampingCandidate(kbf.getPitchDampingCandidate());
			copy.setBoatTailCandidate(getBoatTailCandidate());
			copy.setPressureThrustTailoff(getPressureThrustTailoff());
			return copy;
		}

		// Row 18: B is a Kbf-model candidate, so Hybrid's Kbf endpoint never takes it;
		// A reaches the supersonic endpoint (and the Kbf endpoint ignores A by its gate).
		@Override
		public void setBoatTailCandidate(BoatTailCandidate candidate) {
			super.setBoatTailCandidate(candidate);
			kbf.setBoatTailCandidate(candidate == BoatTailCandidate.B ? BoatTailCandidate.OFF : candidate);
			supersonic.setBoatTailCandidate(candidate);
		}

		@Override
		public void setPitchDampingCandidate(PitchDampingCandidate candidate) {
			super.setPitchDampingCandidate(candidate);
			kbf.setPitchDampingCandidate(candidate);
			supersonic.setPitchDampingCandidate(candidate);
		}

		@Override
		public void setExperimentalSupersonicBase(boolean enabled) {
			kbf.setExperimentalSupersonicBase(enabled);
			supersonic.setExperimentalSupersonicBase(enabled);
		}

		@Override
		public void setExperimentalSweepWave(boolean enabled) {
			kbf.setExperimentalSweepWave(enabled);
			supersonic.setExperimentalSweepWave(enabled);
		}

		@Override
		public void setExperimentalKbfSectionSweep(boolean enabled) {
			kbf.setExperimentalKbfSectionSweep(enabled);
			supersonic.setExperimentalKbfSectionSweep(enabled);
		}

		@Override
		public void setExperimentalRollPair(boolean enabled) {
			kbf.setExperimentalRollPair(enabled);
			supersonic.setExperimentalRollPair(enabled);
		}

		@Override
		public void setNozzleBaseReliefEnabled(boolean enabled) {
			kbf.setNozzleBaseReliefEnabled(enabled);
			supersonic.setNozzleBaseReliefEnabled(enabled);
		}

		@Override
		public void setBodyBaseCandidate(BodyBaseCandidate candidate) {
			super.setBodyBaseCandidate(candidate);
			kbf.setBodyBaseCandidate(candidate);
			supersonic.setBodyBaseCandidate(candidate);
		}

		private double weight(FlightConditions conditions) {
			double t = MathUtil.clamp((conditions.getMach() - low) / (high - low), 0, 1);
			return t * t * (3 - 2 * t);
		}

		private static double mix(double a, double b, double w) {
			return (1 - w) * a + w * b;
		}

		private static Coordinate mixCP(Coordinate a, Coordinate b, double w) {
			double cna = mix(a.weight, b.weight, w);
			// Match AerodynamicForces' explicit zero-weight convention.
			if (MathUtil.equals(0, cna)) return Coordinate.ZERO;
			return new Coordinate(mix(a.x * a.weight, b.x * b.weight, w) / cna,
					mix(a.y * a.weight, b.y * b.weight, w) / cna,
					mix(a.z * a.weight, b.z * b.weight, w) / cna, cna);
		}

		private static AerodynamicForces mixForces(AerodynamicForces a, AerodynamicForces b, double w) {
			AerodynamicForces f = new AerodynamicForces();
			f.setComponent(a.getComponent());
			f.setAxisymmetric(a.isAxisymmetric() && b.isAxisymmetric());
			// PATCH (decision 66(b)): blend DERIVATIVE CPs (first moments) only; a
			// reported force-consistent CP is set afterwards from blended CN/Cm.
			f.setCP(mixCP(a.getDerivativeCP(), b.getDerivativeCP(), w));
			f.setCN(mix(a.getCN(), b.getCN(), w));
			f.setCside(mix(a.getCside(), b.getCside(), w));
			// Endpoint moments already include damping. Do not subtract it again.
			f.setCm(mix(a.getCm(), b.getCm(), w));
			f.setCyaw(mix(a.getCyaw(), b.getCyaw(), w));
			f.setCroll(mix(a.getCroll(), b.getCroll(), w));
			f.setCrollForce(mix(a.getCrollForce(), b.getCrollForce(), w));
			f.setCrollDamp(mix(a.getCrollDamp(), b.getCrollDamp(), w));
			f.setCD(mix(a.getCD(), b.getCD(), w));
			f.setCDaxial(mix(a.getCDaxial(), b.getCDaxial(), w));
			f.setNozzleBaseReliefAxialCD(mix(a.getNozzleBaseReliefAxialCD(), b.getNozzleBaseReliefAxialCD(), w));
			f.setNozzleBaseReliefEvaluated(a.hasEvaluatedNozzleBaseRelief() || b.hasEvaluatedNozzleBaseRelief());
			f.setFrictionCD(mix(a.getFrictionCD(), b.getFrictionCD(), w));
			f.setPressureCD(mix(a.getPressureCD(), b.getPressureCD(), w));
			f.setBaseCD(mix(a.getBaseCD(), b.getBaseCD(), w));
			f.setOverrideCD(mix(a.getOverrideCD(), b.getOverrideCD(), w));
			f.setPitchDampingMoment(mix(a.getPitchDampingMoment(), b.getPitchDampingMoment(), w));
			f.setYawDampingMoment(mix(a.getYawDampingMoment(), b.getYawDampingMoment(), w));
			return f;
		}

		@Override
		public Coordinate getCP(FlightConfiguration configuration, FlightConditions conditions, WarningSet warnings) {
			double w = weight(conditions);
			if (w == 0) return kbf.getCP(configuration, conditions, warnings);
			if (w == 1) return supersonic.getCP(configuration, conditions, warnings);
			if (!aboveForceConsistentAOA(conditions)) {
				return mixCP(kbf.getCP(configuration, conditions, warnings),
						supersonic.getCP(configuration, conditions, warnings), w);
			}
			// PATCH (decision 66(b)): blend the endpoints' zero-rate CN and undamped
			// normal Cm, then divide. Never a CNa-weighted blend of corrected positions.
			kbf.checkCache(configuration);
			supersonic.checkCache(configuration);
			FlightConditions zero = zeroRates(conditions);
			AerodynamicForces a = kbf.calculateNonAxialForces(configuration, zero, warnings);
			AerodynamicForces b = supersonic.calculateNonAxialForces(configuration, zero, warnings);
			return forceConsistentCP(mixCP(a.getDerivativeCP(), b.getDerivativeCP(), w),
					mix(a.getCN(), b.getCN(), w), mix(a.getCm(), b.getCm(), w), conditions.getRefLength());
		}

		// Inherited getWorstCP searches this getCP, so it searches the blended law.
		@Override
		public Map<RocketComponent, AerodynamicForces> getForceAnalysis(FlightConfiguration configuration,
				FlightConditions conditions, WarningSet warnings) {
			double w = weight(conditions);
			kbf.checkCache(configuration);
			supersonic.checkCache(configuration);
			if (w == 0) return kbf.getForceAnalysis(configuration, conditions, warnings);
			if (w == 1) return supersonic.getForceAnalysis(configuration, conditions, warnings);
			Map<RocketComponent, AerodynamicForces> a = kbf.getForceAnalysis(configuration, conditions, warnings);
			Map<RocketComponent, AerodynamicForces> b = supersonic.getForceAnalysis(configuration, conditions, warnings);
			Map<RocketComponent, AerodynamicForces> result = new LinkedHashMap<>();
			for (RocketComponent component : a.keySet()) {
				result.put(component, mixForces(a.get(component), b.get(component), w));
			}
			// PATCH (decision 66(b)): each final entry's reported CP from the blended
			// zero-rate CN and normal Cm of the two endpoints' matching entries.
			if (aboveForceConsistentAOA(conditions)) {
				Map<RocketComponent, AerodynamicForces> a0 = kbf.zeroRateNormalForceMap(configuration, conditions);
				Map<RocketComponent, AerodynamicForces> b0 = supersonic.zeroRateNormalForceMap(configuration, conditions);
				double refLength = conditions.getRefLength();
				for (Map.Entry<RocketComponent, AerodynamicForces> e : result.entrySet()) {
					AerodynamicForces na = a0.get(e.getKey());
					AerodynamicForces nb = b0.get(e.getKey());
					AerodynamicForces f = e.getValue();
					f.setReportedCP((na == null || nb == null)
							? forceConsistentCP(f.getDerivativeCP(), Double.NaN, Double.NaN, refLength)
							: forceConsistentCP(f.getDerivativeCP(), mix(na.getCN(), nb.getCN(), w),
									mix(na.getCm(), nb.getCm(), w), refLength));
				}
			}
			return result;
		}

		@Override
		public AerodynamicForces getAerodynamicForces(FlightConfiguration configuration,
				FlightConditions conditions, WarningSet warnings) {
			double w = weight(conditions);
			AerodynamicForces f;
			if (w == 0) {
				f = kbf.getAerodynamicForces(configuration, conditions, warnings);
			} else if (w == 1) {
				f = supersonic.getAerodynamicForces(configuration, conditions, warnings);
			} else {
				f = mixForces(kbf.getAerodynamicForces(configuration, conditions, warnings),
						supersonic.getAerodynamicForces(configuration, conditions, warnings), w);
				// PATCH (decision 66(b)): reported CP from the blended zero-rate normal
				// force; every force coefficient and damping field stays the plain blend.
				if (aboveForceConsistentAOA(conditions)) {
					AerodynamicForces a = kbf.zeroRateNormalForces(configuration, conditions);
					AerodynamicForces b = supersonic.zeroRateNormalForces(configuration, conditions);
					f.setReportedCP(forceConsistentCP(f.getDerivativeCP(), mix(a.getCN(), b.getCN(), w),
							mix(a.getCm(), b.getCm(), w), conditions.getRefLength()));
				}
			}
			return f;
		}
		// PATCH (OR #3093): inherits getStallAngle(); both endpoints share the constant.
	}
	
	
	@Override
	public BarrowmanCalculator newInstance() {
		BarrowmanCalculator c = new BarrowmanCalculator();
		c.rogersKbf = this.rogersKbf; // PATCH: preserve the opt-in flag on clone
		c.supersonicAero = this.supersonicAero; // PATCH (feature #1 Phase 1)
		c.experimentalSupersonicBase = this.experimentalSupersonicBase;
		c.experimentalSweepWave = this.experimentalSweepWave;
		c.experimentalKbfSectionSweep = this.experimentalKbfSectionSweep;
		c.experimentalRollPair = this.experimentalRollPair;
		c.pressureThrustEnabled = this.pressureThrustEnabled;
		c.nozzleBaseReliefEnabled = this.nozzleBaseReliefEnabled;
		c.bodyBaseCandidate = this.bodyBaseCandidate;
		c.pitchDampingCandidate = this.pitchDampingCandidate;
		c.boatTailCandidate = this.boatTailCandidate;
		c.pressureThrustTailoff = this.pressureThrustTailoff;
		return c;
	}

	/** C1: the R-100 base coefficient floor in non-Classic models; on by default since v0.235. */
	public void setExperimentalSupersonicBase(boolean enabled) {
		this.experimentalSupersonicBase = enabled;
	}

	/** Research switch for the two-edge multiplier in existing wave-sweep paths. */
	public void setExperimentalSweepWave(boolean enabled) {
		if (experimentalSweepWave != enabled) {
			experimentalSweepWave = enabled;
			calcMap = null;
		}
	}

	/** Independent research switch for named-section wave sweep in Kbf. */
	public void setExperimentalKbfSectionSweep(boolean enabled) {
		if (experimentalKbfSectionSweep != enabled) {
			experimentalKbfSectionSweep = enabled;
			calcMap = null;
		}
	}

	/**
	 * Round 2 row 24: roll forcing and roll damping of canted fins corrected
	 * together, in FinSetCalc. On by default (Eric, 2027-01-01); false flies the
	 * 24.12 pair, for A/B research. Classic never reads it. Hybrid forwards it to
	 * both endpoints.
	 */
	public void setExperimentalRollPair(boolean enabled) {
		if (experimentalRollPair != enabled) {
			experimentalRollPair = enabled;
			calcMap = null;
		}
	}

	/** Row 24: true when the fins take the corrected roll pair. Never in Classic. */
	private boolean usesRollPair() {
		return experimentalRollPair && (rogersKbf || supersonicAero);
	}

	/**
	 * PATCH (RASAero feature #3): enable the opt-in Rogers Modified Barrowman
	 * body-fin interference (Kbf). Must be set before the first CP/force call
	 * (the per-component calculators bind the flag when calcMap is built).
	 */
	public void setRogersKbf(boolean enabled) {
		if (rogersKbf != enabled) {
			rogersKbf = enabled;
			calcMap = null; // usesRollPair() and the fin calculators depend on it
		}
	}

	public boolean isRogersKbf() {
		return rogersKbf;
	}

	/**
	 * PATCH (RASAero feature #1 Phase 1): enable the opt-in supersonic aero
	 * model. Must be set before the first CP/force call (the per-component
	 * calculators bind the flag when calcMap is built).
	 */
	public void setSupersonicAero(boolean enabled) {
		if (supersonicAero != enabled) {
			supersonicAero = enabled;
			calcMap = null; // usesRollPair() and the fin calculators depend on it
		}
	}

	public boolean isSupersonicAero() {
		return supersonicAero;
	}

	/**
	 * PATCH (boundary-layer transition, 2026-08-25 — see
	 * engine-java/patches/LEDGER.md and
	 * validation/scorecard-transition-2026-08-25.md).
	 * <p>
	 * OpenRocket carries a partial-laminar skin-friction branch gated on
	 * {@code Rocket.isPerfectFinish()}: below Re 5.39e5 fully laminar
	 * (Blasius 1.328/sqrt(Re)), above it the turbulent flat-plate value minus
	 * a 1700/Re laminar-run credit, plus a much weaker compressibility
	 * correction, plus roughness limiting only above Re 1e6. It is a
	 * WHOLE-ROCKET model: one Reynolds number built from
	 * {@code FlightConfiguration.getLengthAerodynamic()} feeds one Cf that
	 * every component — body tubes and fins alike — is charged with.
	 * <p>
	 * <b>In OpenRocket 24.12 that branch is dead code.</b> {@code perfectFinish}
	 * defaults false (Rocket.java:83), is never written by the Swing UI, the
	 * .ork loader/saver, the RockSim loader or preferences, and the only call to
	 * {@code setPerfectFinish} anywhere in the release sets it to {@code false}
	 * (TestRockets.java:768, :962). Desktop OpenRocket is therefore
	 * unconditionally fully turbulent, and the property is not stored in .ork
	 * files. So "desktop users can set this and ours cannot" was never true:
	 * nobody could set it.
	 * <p>
	 * We expose it (OrkEngine.setPerfectFinish), because for a genuinely smooth
	 * article at low Reynolds number a laminar run is real physics, and because
	 * an unreachable knob cannot be evaluated. But honouring it in the
	 * <b>parity</b> model would break the one commitment this project makes:
	 * with rogersKbf and supersonicAero both off the kernel must be
	 * bit-identical to desktop, and desktop is always turbulent. Hence the
	 * gate below — the setting is honoured in Rogers Kbf and Supersonic and
	 * IGNORED in "OpenRocket — Extended Barrowman". Structural, not a
	 * convention: no bridge call and no .ork import can move a classic number
	 * with it.
	 * <p>
	 * Default remains OFF in every model. It is NOT turned on for Kbf, and the
	 * measurement is why: the only cell in the anchor set that could arbitrate
	 * it (ARCAS fins-off, NASA TN D-4013) was boundary-layer TRIPPED — report
	 * p.4, a 0.10-in strip of No. 120 carborundum 1.25 in aft of the nose — so
	 * fully turbulent is the correct modelling choice there, and the branch
	 * cannot be validated against it. See the scorecard for the numbers,
	 * including the proof that the 1700/Re credit is analytically INDEPENDENT
	 * of body length and therefore cannot be the cause of our friction
	 * over-scaling on added length.
	 * <p>
	 * <b>Two gotchas to know before turning it on.</b> (1) The branch is not
	 * only a laminar run: its compressibility correction is
	 * (1+0.045 M²)^-0.25 where the turbulent branch uses (1+0.15 M²)^-0.58, so
	 * above M1.1 it ADDS friction — measured +19 % at M2, +43 % at M3, +67…+73 %
	 * at M4 on three validation fixtures. That is a laminar law applied at
	 * Reynolds numbers where the layer is turbulent (Van Driest II wants ≈0.46
	 * at M4; this branch gives 0.87), and it is where most of the gates it
	 * "wins" come from. (2) Because it is a separate branch, it bypasses the
	 * Phase-4 Van Driest II high-Mach fit below entirely — turning it on in the
	 * Supersonic model silently discards that correction.
	 */
	private boolean partialLaminar(FlightConfiguration configuration) {
		return (rogersKbf || supersonicAero) && configuration.getRocket().isPerfectFinish();
	}

	/**
	 * PATCH (OR #3093, MMRocket Sim 2026-10-08; see patches/LEDGER.md): the angle of
	 * attack at which the fins are considered stalled, in RADIANS. A property of the
	 * calculator, independent of whatever it last evaluated: callers compare it with
	 * the AOA they actually hold (e.g. the recorded TYPE_AOA), never with the AOA of
	 * the calculator's most recent - possibly RK4 sub-step or diagnostic - call.
	 * Replaces 24.12's getStallMargin(), which returned (stall angle - last AOA).
	 *
	 * @return the stall angle in radians
	 */
	@Override
	public double getStallAngle() {
		return stallAngle;
	}
	
	/**
	 * Calculate the CP according to the extended Barrowman method.
	 */
	@Override
	public Coordinate getCP(FlightConfiguration configuration, FlightConditions conditions,
			WarningSet warnings) {
		checkCache(configuration);
		// PATCH (decision 66(b)): at and below 20 deg the 24.12 path, untouched.
		if (!aboveForceConsistentAOA(conditions)) {
			AerodynamicForces forces = calculateNonAxialForces(configuration, conditions, warnings);
			return forces.getCP();
		}
		// Above 20 deg: the force-consistent CP of the zero-rate normal force.
		AerodynamicForces normal = calculateNonAxialForces(configuration, zeroRates(conditions), warnings);
		return forceConsistentCP(normal.getDerivativeCP(), normal.getCN(), normal.getCm(),
				conditions.getRefLength());
	}

	/**
	 * PATCH (decision 66(b), MMRocket Sim 2026-10-08; see patches/LEDGER.md): the raw,
	 * UNCORRECTED, zero-rate normal-force aggregate (CN and Cm about the reference
	 * origin, derivative CP). Never calls the public getCP. Warnings go to the
	 * discarded sink: the caller's own evaluation has already reported them.
	 */
	private AerodynamicForces zeroRateNormalForces(FlightConfiguration configuration,
			FlightConditions conditions) {
		return calculateNonAxialForces(configuration, zeroRates(conditions), ignoreWarningSet);
	}

	/**
	 * PATCH (decision 66(b)): the raw, zero-rate, NON-AXIAL-ONLY force-analysis map
	 * (no drag loop, no sanitation): assemblies from assemblyMap, aerodynamic
	 * leaves from eachMap, keyed exactly as getForceAnalysis keys its result.
	 */
	private Map<RocketComponent, AerodynamicForces> zeroRateNormalForceMap(FlightConfiguration configuration,
			FlightConditions conditions) {
		// No checkCache here, deliberately: this must see exactly the calcMap that the
		// raw force analysis it annotates just used (24.12's getForceAnalysis does not
		// call checkCache either), so CN/Cm and the reported CP never mix two cache states.
		if (calcMap == null) {
			buildCalcMap(configuration);
		}
		InstanceMap instMap = configuration.getActiveInstances();
		Map<RocketComponent, AerodynamicForces> eachMap = new LinkedHashMap<>();
		Map<RocketComponent, AerodynamicForces> assemblyMap = new LinkedHashMap<>();
		calculateForceAnalysis(configuration, zeroRates(conditions), configuration.getRocket(), instMap,
				eachMap, assemblyMap, ignoreWarningSet);
		Map<RocketComponent, AerodynamicForces> result = new LinkedHashMap<>();
		for (final RocketComponent comp : instMap.keySet()) {
			if (comp instanceof ComponentAssembly) {
				result.put(comp, assemblyMap.get(comp));
			} else if (comp.isAerodynamic()) {
				result.put(comp, eachMap.get(comp));
			}
		}
		return result;
	}

	
	
	/**
	 * PATCH (decision 66(b)): the public force analysis. The unchanged 24.12 body is
	 * getRawForceAnalysis; above 20 deg each completed entry (after its NaN
	 * sanitation) gets the force-consistent reported CP of the matching zero-rate,
	 * non-axial-only entry. Nothing is corrected while recursion/merging runs.
	 */
	@Override
	public Map<RocketComponent, AerodynamicForces> getForceAnalysis(FlightConfiguration configuration,
			FlightConditions conditions,
			WarningSet warnings) {
		Map<RocketComponent, AerodynamicForces> map = getRawForceAnalysis(configuration, conditions, warnings);
		if (aboveForceConsistentAOA(conditions)) {
			Map<RocketComponent, AerodynamicForces> normal = zeroRateNormalForceMap(configuration, conditions);
			double refLength = conditions.getRefLength();
			for (Map.Entry<RocketComponent, AerodynamicForces> e : map.entrySet()) {
				AerodynamicForces n = normal.get(e.getKey());
				AerodynamicForces f = e.getValue();
				f.setReportedCP(n == null
						? forceConsistentCP(f.getDerivativeCP(), Double.NaN, Double.NaN, refLength)
						: forceConsistentCP(f.getDerivativeCP(), n.getCN(), n.getCm(), refLength));
			}
		}
		return map;
	}

	private Map<RocketComponent, AerodynamicForces> getRawForceAnalysis(FlightConfiguration configuration,
			FlightConditions conditions,
			WarningSet warnings) {
		if (calcMap == null) {
			buildCalcMap(configuration);
		}

		InstanceMap instMap = configuration.getActiveInstances();
		Map<RocketComponent, AerodynamicForces> eachMap = new LinkedHashMap<>();
		Map<RocketComponent, AerodynamicForces> assemblyMap = new LinkedHashMap<>();

		// Calculate non-axial force data
		calculateForceAnalysis(configuration, conditions, configuration.getRocket(), instMap, eachMap, assemblyMap, warnings);

		// Calculate drag coefficient data
		// ORDER IS LOAD-BEARING (MMRocket Sim patch): the first three calls write the body
		// reference (lastBodyFriction/Pressure/BaseCD) that calculateOverrideCD reads for
		// a body-proportional override. Do not reorder, and do not insert a call between.
		AerodynamicForces rocketForces = assemblyMap.get(configuration.getRocket());
		rocketForces.setFrictionCD(calculateFrictionCD(configuration, conditions, eachMap, warnings));
		rocketForces.setPressureCD(calculatePressureCD(configuration, conditions, eachMap, warnings));
		rocketForces.setBaseCD(calculateBaseCD(configuration, conditions, eachMap, warnings));
		rocketForces.setOverrideCD(calculateOverrideCD(configuration, conditions, eachMap, assemblyMap, warnings));

		Map<RocketComponent, AerodynamicForces> finalMap = new LinkedHashMap<>();
		for (final RocketComponent comp : instMap.keySet()) {

			AerodynamicForces f;
			if (comp instanceof ComponentAssembly) {
				f = assemblyMap.get(comp);
			} else if (comp.isAerodynamic()) {
				f = eachMap.get(comp);
			} else {
				continue;
			}

			if (f.getCP().isNaN()) {
				f.setCP(Coordinate.ZERO);
			}

			if (Double.isNaN(f.getBaseCD()))
				f.setBaseCD(0);

			if (Double.isNaN(f.getPressureCD()))
				f.setPressureCD(0);

			if (Double.isNaN(f.getFrictionCD()))
				f.setFrictionCD(0);

			if (Double.isNaN(f.getOverrideCD()))
				f.setOverrideCD(0);

			f.setCD(f.getBaseCD() + f.getPressureCD() + f.getFrictionCD() + f.getOverrideCD());
			f.setCDaxial(calculateAxialCD(conditions, f.getCD()));

			finalMap.put(comp, f);
		}

		return finalMap;
	}

	private AerodynamicForces calculateForceAnalysis(FlightConfiguration configuration,
			FlightConditions conds,
			RocketComponent comp,
			InstanceMap instances,
			Map<RocketComponent, AerodynamicForces> eachForces,
			Map<RocketComponent, AerodynamicForces> assemblyForces,
			WarningSet warnings) {
		// forces for this component, and all forces below it, in the rocket-tree
		AerodynamicForces aggregateForces = new AerodynamicForces().zero();
		aggregateForces.setComponent(comp);

		// forces for this component, _only_
		if (comp.isAerodynamic() || comp instanceof ComponentAssembly) {
			RocketComponentCalc calcObj = calcMap.get(comp);
			if (null == calcObj) {
				throw new NullPointerException(
						"Could not find a CalculationObject for aerodynamic Component!: " + comp.getComponentName());
			} else {
				List<InstanceContext> contextList = instances.get(comp);
				// across every instance of this component:
				AerodynamicForces compForces = calculateComponentNonAxialForces(conds, comp, calcObj, contextList,
						warnings);
				eachForces.put(comp, compForces);
				aggregateForces.merge(compForces);
			}
		}

		for (RocketComponent child : comp.getChildren()) {
			// Ignore inactive stages
			if (child instanceof AxialStage && !configuration.isStageActive(child.getStageNumber())) {
				// Check if there are child stages that are active and need to be calculated
				for (AxialStage childStage : child.getTopLevelChildStages()) {
					if (configuration.isStageActive(childStage.getStageNumber())) {
						// forces particular to each component
						AerodynamicForces childForces = calculateForceAnalysis(configuration, conds, childStage, instances,
								eachForces, assemblyForces, warnings);

						if (childForces != null) {
							aggregateForces.merge(childForces);
						}
					}
				}
				continue;
			}
			
			// forces particular to each component
			AerodynamicForces childForces = calculateForceAnalysis(configuration, conds, child, instances, eachForces,
					assemblyForces, warnings);

			if (null != childForces) {
				aggregateForces.merge(childForces);
			}
		}

		assemblyForces.put(comp, aggregateForces);

		return assemblyForces.get(comp);
	}

	@Override
	public AerodynamicForces getAerodynamicForces(FlightConfiguration configuration,
			FlightConditions conditions, WarningSet warnings) {
		checkCache(configuration);
		
		if (warnings == null)
			warnings = ignoreWarningSet;
		
		// Calculate non-axial force data
		AerodynamicForces total = calculateNonAxialForces(configuration, conditions, warnings);
		// PATCH (row 12): this pass's CNa moments, before any zero-rate re-evaluation below.
		double dampS0 = dampingCNa0;
		double dampS1 = dampingCNa1;
		double dampS2 = dampingCNa2;

		// PATCH (decision 66(b)): above 20 deg, the REPORTED CP is the force-consistent
		// CP of a separate zero-rate normal-force evaluation. The simulation's CN, Cm,
		// drag and damping below come from `total`, unchanged. At and below 20 deg no
		// extra work is done.
		Coordinate reportedCP = null;
		if (aboveForceConsistentAOA(conditions)) {
			AerodynamicForces normal = zeroRateNormalForces(configuration, conditions);
			reportedCP = forceConsistentCP(normal.getDerivativeCP(), normal.getCN(), normal.getCm(),
					conditions.getRefLength());
		}

		// Calculate friction data
		// ORDER IS LOAD-BEARING (MMRocket Sim patch): see the same note in
		// getForceAnalysis. This is the FLIGHT hot path, and it passes a null force map —
		// which is exactly why the body reference has to be accumulated inside the three
		// drag methods instead of read off a per-component decomposition.
		total.setFrictionCD(calculateFrictionCD(configuration, conditions, null, warnings));
		total.setPressureCD(calculatePressureCD(configuration, conditions, null, warnings));
		total.setBaseCD(calculateBaseCD(configuration, conditions, null, warnings));
		total.setOverrideCD(calculateOverrideCD(configuration, conditions, null, null, warnings));
		
		total.setCD(total.getFrictionCD() + total.getPressureCD() + total.getBaseCD() + total.getOverrideCD());
		
		total.setCDaxial(calculateAxialCD(conditions, total.getCD()));
		if (lastNozzleBaseReliefCD != 0.0) {
			total.setNozzleBaseReliefEvaluated(true);
			// Report the magnitude of axial drag removed, even at reversed flow.
			double relief = lastNozzleBaseReliefCD + lastNozzleOverrideReliefCD;
			total.setNozzleBaseReliefAxialCD(Math.abs(calculateAxialCD(conditions, relief)));
		}
		
		// Calculate pitch and yaw damping moments
		if (usesCgPitchCenter()) {
			calculateCandidateDampingMoments(configuration, conditions, total, dampS0, dampS1, dampS2);
		} else {
			calculateDampingMoments(configuration, conditions, total);
		}
		total.setCm(total.getCm() - total.getPitchDampingMoment());
		total.setCyaw(total.getCyaw() - total.getYawDampingMoment());

		// PATCH (decision 66(b)): set at the completed output boundary.
		if (reportedCP != null) {
			total.setReportedCP(reportedCP);
		}

		return total;
	}

	private AerodynamicForces calculateComponentNonAxialForces(FlightConditions conditions,
			RocketComponent comp,
			RocketComponentCalc calcObj,
			List<InstanceContext> contextList,
			WarningSet warnings) {
		// across every instance of this component:
		final AerodynamicForces componentForces = new AerodynamicForces().zero();

		// iterate across component instances
		for (InstanceContext context : contextList) {
			// specific to this _instance_ of this component:
			AerodynamicForces instanceForces = new AerodynamicForces().zero();
			calcObj.calculateNonaxialForces(conditions, context.transform, instanceForces, warnings);

			Coordinate cp_inst = instanceForces.getCP();
			Coordinate cp_abs = context.transform.transform(cp_inst);
			cp_abs = cp_abs.setY(0.0).setZ(0.0);

			instanceForces.setCP(cp_abs);
			if (pitchDampingCandidate.linear) {
				// PATCH (row 12): CNa moments about the nose tip for linear rotary damping.
				double w = cp_inst.weight;
				double x = cp_abs.x;
				dampingCNa0 += w;
				dampingCNa1 += w * x;
				dampingCNa2 += w * x * x;
			}
			double CN_instanced = instanceForces.getCN();
			instanceForces.setCm(CN_instanced * instanceForces.getCP().x / conditions.getRefLength());

			componentForces.merge(instanceForces);
		}
		componentForces.setComponent(comp);

		return componentForces;
	}

	/**
	 * Perform the actual CP calculation.
	 */
	private AerodynamicForces calculateNonAxialForces(FlightConfiguration configuration, FlightConditions conditions,
			WarningSet warnings) {

		checkCache(configuration);

		if (warnings == null)
			warnings = ignoreWarningSet;

		if (calcMap == null)
			buildCalcMap(configuration);

		// PERF PATCH — skip the geometry check when its findings are thrown away.
		//
		// `ignoreWarningSet` is the sink this method substitutes above for a null
		// WarningSet. In the whole of OpenRocket 24.12 — core and swing — that
		// field is only ever assigned INTO a local `warnings` variable and never
		// read back (AbstractAerodynamicCalculator:29, and the two substitutions
		// here). Warnings written to it are therefore discarded by construction,
		// so producing them is pure waste.
		//
		// It is a lot of waste. checkGeometry runs on every aerodynamic
		// evaluation, i.e. four times per RK4 step, and it decides whether two
		// radii are "discontinuous" by FORMATTING both as display strings and
		// comparing the text (see the comment on checkGeometry itself — that is
		// deliberate, it is the user-visible definition). On Mach2.trf.ork that
		// is over a million number-to-string conversions per flight producing
		// five distinct answers, plus four toAbsolute() tree walks per symmetric
		// pair. RK4SimulationStepper passes null whenever
		// SimulationStatus.recordWarnings() is false — before launch-rod
		// clearance, for 0.25 s after, and for the whole low-speed descent,
		// which on a design with no recovery device is most of the flight.
		//
		// Identity compare, not `warnings != null`: getAerodynamicForces has
		// already substituted the sentinel by the time it calls this method, so
		// a null test here never fires.
		if (warnings != ignoreWarningSet) {
			checkGeometry(configuration, configuration.getRocket(), warnings);
		}

		final InstanceMap imap = configuration.getActiveInstances();

		if (pitchDampingCandidate.linear) {
			dampingCNa0 = 0;
			dampingCNa1 = 0;
			dampingCNa2 = 0;
		}

		// across the _entire_ assembly -- like a rocket, or a stage
		final AerodynamicForces assemblyForces = new AerodynamicForces().zero();

		for (Map.Entry<RocketComponent, ArrayList<InstanceContext>> mapEntry : imap.entrySet()) {
			final RocketComponent comp = mapEntry.getKey();
			final List<InstanceContext> contextList = mapEntry.getValue();

			RocketComponentCalc calcObj = calcMap.get(comp);
			if (null != calcObj) {
				// calculated across all component instances
				final AerodynamicForces componentForces = calculateComponentNonAxialForces(conditions, comp, calcObj,
						contextList, warnings);

				assemblyForces.merge(componentForces);
			}
		}

		return assemblyForces;
	}

	/**
	 * PERF PATCH (2026-10-11, patches/LEDGER.md): calls to checkGeometry, read and
	 * zeroed by the bridge's takeWorkCounters(). The app's tests hold a static
	 * analysis to one geometry check, not one per roll angle of the worst-CP
	 * sweep. Counting only; nothing reads it inside the kernel.
	 */
	public static int geometryCheckCalls = 0;
	public static int inlinePodBaseCovers = 0;

	@Override
	public void checkGeometry(FlightConfiguration configuration, final RocketComponent treeRoot, WarningSet warnings) {
		geometryCheckCalls++;
		Queue<RocketComponent> queue = new LinkedList<>();

		// Add the (active) child stages
		addDirectChildStagesToQueue(configuration, queue, treeRoot);

		SymmetricComponent prevComp = null;
		if ((treeRoot instanceof ComponentAssembly) &&
				(!(treeRoot instanceof Rocket)) &&
				(treeRoot.getChildCount() > 0)) {
			prevComp = ((SymmetricComponent) (treeRoot.getChild(0))).getPreviousSymmetricComponent();
		}

		while (null != queue.peek()) {
			RocketComponent comp = queue.poll();
			if ((comp instanceof SymmetricComponent) ||
					((comp instanceof AxialStage) &&
							!(comp instanceof ParallelStage))) {
				// Add the (active) child stages
				addDirectChildStagesToQueue(configuration, queue, comp);

				if (comp instanceof SymmetricComponent) {
					SymmetricComponent sym = (SymmetricComponent) comp;
					if (null == prevComp) {
						if (sym.getForeRadius() - sym.getThickness() > MathUtil.EPSILON) {
							warnings.add(Warning.OPEN_AIRFRAME_FORWARD, sym);
						}
					} else {
						// Check for radius discontinuity
						// We're going to say it's discontinuous if it is presented to the user as
						// having two different
						// string representations. Hopefully there are enough digits in the string that
						// it will
						// present as different if the discontinuity is big enough to matter.
						if (!UnitGroup.UNITS_LENGTH.getDefaultUnit().toStringUnit(2.0 * sym.getForeRadius())
								.equals(UnitGroup.UNITS_LENGTH.getDefaultUnit()
										.toStringUnit(2.0 * prevComp.getAftRadius()))) {
							warnings.add(Warning.DIAMETER_DISCONTINUITY, prevComp, sym);
						}

						// Check for phantom tube
						if ((sym.getLength() < MathUtil.EPSILON) ||
							(sym.getAftRadius() < MathUtil.EPSILON && sym.getForeRadius() < MathUtil.EPSILON)) {
							warnings.add(Warning.ZERO_VOLUME_BODY, sym);
						}

						// check for gap or overlap in airframe. We'll use a textual comparison to see
						// if there is a
						// gap or overlap, then use arithmetic comparison to see which it is. This won't
						// be quite as reliable
						// as the case for radius, since we never actually display the absolute X
						// position

						double symXfore = sym.toAbsolute(Coordinate.NUL)[0].x;
						double prevXfore = prevComp.toAbsolute(Coordinate.NUL)[0].x;

						double symXaft = sym.toAbsolute(new Coordinate(comp.getLength(), 0, 0, 0))[0].x;
						double prevXaft = prevComp.toAbsolute(new Coordinate(prevComp.getLength(), 0, 0, 0))[0].x;

						if (!UnitGroup.UNITS_LENGTH.getDefaultUnit().toStringUnit(symXfore)
								.equals(UnitGroup.UNITS_LENGTH.getDefaultUnit().toStringUnit(prevXaft))) {
							if (symXfore > prevXaft) {
								warnings.add(Warning.AIRFRAME_GAP, prevComp, sym);
							} else {
								// If we only have the component with a single forward compartment bring up
								// a body component overlap message
								if ((symXfore >= prevXfore) &&
										((symXaft >= prevXaft) || (null == sym.getNextSymmetricComponent()))) {
									warnings.add(Warning.AIRFRAME_OVERLAP, prevComp, sym);
								} else {
									// We have a PodSet that is either overlapping or completely forward of its
									// parent component.
									// We'll find the forward-most and aft-most components and figure out which
									SymmetricComponent firstComp = prevComp;
									SymmetricComponent scout = prevComp;
									while (null != scout) {
										firstComp = scout;
										scout = scout.getPreviousSymmetricComponent();
									}
									double firstCompXfore = firstComp.toAbsolute(Coordinate.NUL)[0].x;
									
									SymmetricComponent lastComp = sym;
									scout = sym;
									while (null != scout) {
										lastComp = scout;
										scout = scout.getNextSymmetricComponent();
									}
									double lastCompXaft = lastComp
											.toAbsolute(new Coordinate(lastComp.getLength(), 0, 0, 0))[0].x;

									// completely forward vs. overlap
									if (lastCompXaft <= firstCompXfore) {
										warnings.add(Warning.PODSET_FORWARD, comp.getParent());
									} else {
										warnings.add(Warning.PODSET_OVERLAP, comp.getParent());
									}
								}
								
							}
						} else {
							/*
							 * It could be that the component is a child of a PodSet or ParallelStage, and
							 * it is flush with
							 * the previous component. In this case, the component is overlapping.
							 */
							RocketComponent prevCompParent = prevComp.getParent();
							RocketComponent compParent = comp.getParent();
							int prevCompPos = prevCompParent.getChildPosition(prevComp);
							RocketComponent nextComp = prevCompPos + 1 >= prevCompParent.getChildCount() ? null
									: prevCompParent.getChild(prevCompPos + 1);
							if ((compParent instanceof PodSet || compParent instanceof ParallelStage) &&
									MathUtil.equals(symXfore, prevXaft) && (compParent.getParent() == nextComp)) {
								warnings.add(Warning.PODSET_OVERLAP, comp.getParent());
							}
						}
					}
					prevComp = sym;
				}
			} else if ((comp instanceof PodSet) ||
					(comp instanceof ParallelStage)) {
				checkGeometry(configuration, comp, warnings);
			}
		}
	}

	/**
	 * Add child stages to the queue. Only active stages are added. If a child stages is inactive, but it does have
	 * active child stages, these are added to the queue.
	 * @param configuration Rocket configuration
	 * @param queue Queue to add stages to
	 * @param comp Component to add stages from
	 */
	private void addDirectChildStagesToQueue(FlightConfiguration configuration, Queue<RocketComponent> queue, RocketComponent comp) {
		for (RocketComponent child : comp.getChildren()) {
			// Ignore inactive stages
			if (child instanceof AxialStage && !configuration.isStageActive(child.getStageNumber())) {
				// Check if there are child stages that are active and need to be calculated
				for (AxialStage childStage : child.getTopLevelChildStages()) {
					if (configuration.isStageActive(childStage.getStageNumber())) {
						queue.add(childStage);
					}
				}
				continue;
			}
			queue.add(child);
		}
	}

	//////////////// DRAG CALCULATIONS ////////////////
	/**
	 * Calculation of drag coefficient due to air friction
	 * 
	 * @param configuration Rocket configuration
	 * @param conditions    Flight conditions taken into account
	 * @param map           ?
	 * @param warningSet    Set to handle warnings
	 * @return friction drag for entire rocket
	 */
	private static double roughnessLimit(double roughness, double length, double correction) {
		return 0.032 * Math.pow(roughness / length, 0.2) * correction;
	}

	private double calculateFrictionCD(FlightConfiguration configuration, FlightConditions conditions,
			Map<RocketComponent, AerodynamicForces> forceMap, WarningSet warningSet) {
		
		double mach = conditions.getMach();
		double Re = calculateReynoldsNumber(configuration, conditions);
		double Cf = calculateFrictionCoefficient(configuration, mach, Re);
		double roughnessCorrection = calculateRoughnessCorrection(mach);
		
		if (calcMap == null)
			buildCalcMap(configuration);
		
		/*
		 * Calculate the friction drag coefficient.
		 * 
		 * The body wetted area is summed up and finally corrected with the rocket
		 * fineness ratio (calculated in the same iteration).  The fins are corrected
		 * for thickness as we go on.
		 */
		
		double otherFrictionCD = 0;
		double bodyFrictionCD = 0;
		double maxR = 0, minX = Double.MAX_VALUE, maxX = 0;
		
		double[] roughnessLimited = new double[Finish.values().length];
		Arrays.fill(roughnessLimited, Double.NaN);

		final InstanceMap imap = configuration.getActiveInstances();
		for (Map.Entry<RocketComponent, ArrayList<InstanceContext>> entry : imap.entrySet()) {
			final RocketComponent c = entry.getKey();

			if (!c.isAerodynamic()) {
				continue;
			}
			
			if (c.isCDOverridden() ||
					c.isCDOverriddenByAncestor()) {
				continue;
			}

			// Calculate the roughness-limited friction coefficient
			ExternalComponent external = (ExternalComponent) c;
			double componentRoughnessLimit;
			if (external.hasCustomSurfaceRoughness()) {
				componentRoughnessLimit = roughnessLimit(external.getSurfaceRoughness(),
						configuration.getLengthAerodynamic(), roughnessCorrection);
			} else {
				Finish finish = external.getFinish();
				if (Double.isNaN(roughnessLimited[finish.ordinal()])) {
					roughnessLimited[finish.ordinal()] = roughnessLimit(finish.getRoughnessSize(),
							configuration.getLengthAerodynamic(), roughnessCorrection);
				}
				componentRoughnessLimit = roughnessLimited[finish.ordinal()];
			}
			
			/*
			 * Actual Cf is maximum of Cf and the roughness-limited value.
			 * For perfect finish require additionally that Re > 1e6
			 */
			double componentCf;
			// PATCH (boundary-layer transition): partialLaminar() is
			// isPerfectFinish() gated to the non-parity models — see its javadoc.
			if (partialLaminar(configuration)) {

				// For perfect finish require Re > 1e6
				if ((Re > 1.0e6) && (componentRoughnessLimit > Cf)) {
					componentCf = componentRoughnessLimit;
				} else {
					componentCf = Cf;
				}
				
			} else {
				
				// For fully turbulent use simple max
				componentCf = Math.max(Cf, componentRoughnessLimit);
				
			}

			double componentFrictionCD = calcMap.get(c).calculateFrictionCD(conditions, componentCf, warningSet);
			int instanceCount = entry.getValue().size();
			
			if (c instanceof SymmetricComponent) {
				SymmetricComponent s = (SymmetricComponent) c;

				bodyFrictionCD += instanceCount * componentFrictionCD;
				
				final double componentMinX = c.getAxialOffset(AxialMethod.ABSOLUTE);
				minX = Math.min(minX, componentMinX);

				final double componentMaxX = componentMinX + c.getLength();
				maxX = Math.max(maxX, componentMaxX);

				final double componentMaxR = Math.max(s.getForeRadius(), s.getAftRadius());
				maxR = Math.max(maxR, componentMaxR);

			} else {
				otherFrictionCD += instanceCount * componentFrictionCD;
			}

			if (forceMap != null) {
				if (forceMap.get(c) == null) {
					System.out.println("No forces for " + c);
				}
				forceMap.get(c).setFrictionCD(componentFrictionCD);
			}
		}
		
		// PATCH (OpenRocket PR #3237, decision 70): the body fineness ratio is length / max DIAMETER,
		// not length / max radius; see calculateBodyFrictionCorrection and LEDGER.md.
		// The fineness ratio may be POSITIVE_INFINITY (maxR = 0); the correction is then 1, as before.
		double bodyLength = maxX - minX + 0.0001;
		double correction = calculateBodyFrictionCorrection(bodyLength, maxR);
		
		// Correct body data in map
		if (forceMap != null) {
			for (Map.Entry<RocketComponent, AerodynamicForces> entry : forceMap.entrySet()) {
				if (entry.getKey() instanceof SymmetricComponent) {
					entry.getValue().setFrictionCD(entry.getValue().getFrictionCD() * correction);
				}
			}
		}

		// PATCH (MMRocket Sim, body-proportional CD override): the BODY half of the
		// friction total, fineness-corrected exactly as the return value is. Fins, lugs,
		// rail buttons and every other appendage sit in otherFrictionCD and are excluded
		// — Rogers' method is a fraction of the ROCKET BODY's drag, and his own
		// instruction to OpenRocket users is literally "removing the Fins from the rocket
		// and running the rocket with No Fins (Rocket Body Only)" (TRF 197641 #1).
		lastBodyFrictionCD = correction * bodyFrictionCD;

		return otherFrictionCD + correction * bodyFrictionCD;
	}

	/**
	 * PATCH (OpenRocket PR #3237, decision 70; see engine-java/patches/LEDGER.md).
	 * Cylindrical-body wetted-area correction, OpenRocket technical documentation
	 * equation (3.85). The body fineness ratio is the body length divided by its
	 * maximum DIAMETER, not its maximum radius (24.12 used the radius, which halved
	 * the correction term).
	 *
	 * @param bodyLength aerodynamic body length
	 * @param maxRadius maximum body radius
	 * @return body skin-friction correction multiplier
	 */
	static double calculateBodyFrictionCorrection(double bodyLength, double maxRadius) {
		double bodyDiameter = 2 * maxRadius;
		double finenessRatio = bodyLength / bodyDiameter;
		return 1 + 1.0 / (2 * finenessRatio);
	}


	/**
	 * Calculation of Reynolds Number
	 * 
	 * @param configuration Rocket configuration
	 * @param conditions    Flight conditions taken into account
	 * @return Reynolds Number
	 */
	private double calculateReynoldsNumber(FlightConfiguration configuration, FlightConditions conditions) {
		return conditions.getVelocity() * configuration.getLengthAerodynamic() /
				conditions.getAtmosphericConditions().getKinematicViscosity();
	}
	
	/**
	 * Calculation of skin friction coefficient
	 *
	 *
	 * return skin friction coefficient
	 */
	private double calculateFrictionCoefficient(FlightConfiguration configuration, double mach, double Re) {
		double Cf;
		double c1 = 1.0, c2 = 1.0;
		
		// Calculate the skin friction coefficient (assume non-roughness limited)
		// PATCH (boundary-layer transition): partialLaminar() is
		// isPerfectFinish() gated to the non-parity models — see its javadoc.
		if (partialLaminar(configuration)) {

			// Assume partial laminar layer. Roughness-limitation is checked later.
			if (Re < 1.0e4) {
				// Too low, constant
				Cf = 1.33e-2;
			} else if (Re < 5.39e5) {
				// Fully laminar
				Cf = 1.328 / MathUtil.safeSqrt(Re);
			} else {
				// Transitional
				Cf = 1.0 / pow2(1.50 * Math.log(Re) - 5.6) - 1700 / Re;
			}
			
			// Compressibility correction
			
			if (mach < 1.1) {
				// Below Re=1e6 no correction
				if (Re > 1.0e6) {
					if (Re < 3.0e6) {
						c1 = 1 - 0.1 * pow2(mach) * (Re - 1.0e6) / 2.0e6; // transition to turbulent
					} else {
						c1 = 1 - 0.1 * pow2(mach);
					}
				}
			}
			if (mach > 0.9) {
				if (Re > 1.0e6) {
					if (Re < 3.0e6) {
						c2 = 1 + (1.0 / Math.pow(1 + 0.045 * pow2(mach), 0.25) - 1) * (Re - 1.0e6) / 2.0e6;
					} else {
						c2 = 1.0 / Math.pow(1 + 0.045 * pow2(mach), 0.25);
					}
				}
			}
			
			// Applying continuously around Mach 1
			if (mach < 0.9) {
				Cf *= c1;
			} else if (mach < 1.1) {
				Cf *= (c2 * (mach - 0.9) / 0.2 + c1 * (1.1 - mach) / 0.2);
			} else {
				Cf *= c2;
			}
			
			
		} else {

			// Assume fully turbulent. Roughness-limitation is checked later.
			if (Re < 1.0e4) {
				// Too low, constant
				Cf = 1.48e-2;
			} else {
				// Turbulent
				Cf = 1.0 / pow2(1.50 * Math.log(Re) - 5.6);
			}
			
			// Compressibility correction

			if (mach < 1.1) {
				c1 = 1 - 0.1 * pow2(mach);
			}
			if (mach > 0.9) {
				c2 = 1 / Math.pow(1 + 0.15 * pow2(mach), 0.58);
				// PATCH (feature #1 Phase 4): Supersonic only, from M3.5, fade the
				// ^0.58 fit linearly into 1/(1+0.144 M^2)^0.65, fully in by M4.5.
				// That second fit is an engineering curve, NOT Van Driest II
				// (validation/supersonic-model.md E34; the DATCOM comparison of
				// 2026-12-11 re-derived VD-II and it differs). Whether friction above
				// M3.5 is right is open research (Tier 0 row 181, ruled: no change).
				if (supersonicAero && mach > 3.5) {
					double cVD = 1 / Math.pow(1 + 0.144 * pow2(mach), 0.65);
					double t = MathUtil.clamp((mach - 3.5) / 1.0, 0, 1);
					c2 = c2 * (1 - t) + cVD * t;
				}
			}
			// Applying continuously around Mach 1
			if (mach < 0.9) {
				Cf *= c1;
			} else if (mach < 1.1) {
				Cf *= c2 * (mach - 0.9) / 0.2 + c1 * (1.1 - mach) / 0.2;
			} else {
				Cf *= c2;
			}
			
		}

		return Cf;
	}

	/**
	 * Calculation of correction for roughness
	 *
	 * @param mach
	 * @return roughness correction
	 **/

	private double calculateRoughnessCorrection(double mach) {
		double c1, c2;
		
		// Roughness-limited value correction term
		double roughnessCorrection;
		if (mach < 0.9) {
			roughnessCorrection = 1 - 0.1 * pow2(mach);
		} else if (mach > 1.1) {
			roughnessCorrection = 1 / (1 + 0.18 * pow2(mach));
		} else {
			c1 = 1 - 0.1 * pow2(0.9);
			c2 = 1.0 / (1 + 0.18 * pow2(1.1));
			roughnessCorrection = c2 * (mach - 0.9) / 0.2 + c1 * (1.1 - mach) / 0.2;
		}

		return roughnessCorrection;
	}
	
	/**
	 * Calculation of drag coefficient due to pressure
	 * 
	 * @param configuration Rocket configuration
	 * @param conditions    Flight conditions taken into account
	 * @param forceMap
	 * @param warningSet    all current warnings
	 * @return
	 */
	private double calculatePressureCD(FlightConfiguration configuration, FlightConditions conditions,
			Map<RocketComponent, AerodynamicForces> forceMap, WarningSet warningSet) {

		double total, stagnation, base;
		if (calcMap == null)
			buildCalcMap(configuration);
		
		stagnation = calculateStagnationCD(conditions.getMach());
		base = effectiveBaseCD(conditions.getMach());

		total = 0;
		// PATCH (MMRocket Sim, body-proportional CD override): the SymmetricComponent-only
		// half of `total`, accumulated alongside it. See lastBodyFrictionCD.
		double bodyPressureCD = 0;
		final InstanceMap imap = configuration.getActiveInstances();
		for (Map.Entry<RocketComponent, ArrayList<InstanceContext>> entry : imap.entrySet()) {
			final RocketComponent c = entry.getKey();

			if (!c.isAerodynamic()) {
				continue;
			}
				
			// PATCH (MMRocket Sim, body-proportional CD override): a user's own
			// `<overridecd>` on a nose cone, tube, transition or boat tail is skipped by
			// all three computed loops, so without this it would VANISH from the body
			// reference — and the app's stripped-rocket probe, which reads the whole
			// `total` (= friction + pressure + base + overrideCD), has always included
			// it. Carrying it forward here is what keeps the kernel's in-place reference
			// equal to the number this app has been quoting since v0.069. The NaN guard
			// is what stops a body-RATIO component entering its own reference (it would
			// be circular, and the ratio components are appendages, not body).
			// RESIDUAL, stated and not chased: an override on a STAGE or other
			// ComponentAssembly is not a SymmetricComponent and cannot enter this sum,
			// while the app's strip left it in the probe. Such a design's protuberance
			// drag moves.
			if (c.isCDOverridden() && !c.isCDOverriddenByAncestor()
					&& c instanceof SymmetricComponent
					&& Double.isNaN(c.getOverrideCDBodyRatio())) {
				bodyPressureCD += entry.getValue().size() * c.getOverrideCD();
			}

			if (c.isCDOverridden() ||
				c.isCDOverriddenByAncestor()) {
				continue;
			}
			
			int instanceCount = entry.getValue().size();

			// Pressure drag of this component
			double cd = calcMap.get(c).calculatePressureCD(conditions, stagnation, base,
					warningSet);

			if (forceMap != null) {
				forceMap.get(c).setPressureCD(cd);
			}
				
			total += cd * instanceCount;
			
			// Stagnation drag caused by difference in radius between this component
			// and previous component (increasing radii. Decreasing radii handled in
			// base drag calculation
			if (c instanceof SymmetricComponent) {
				// PATCH (MMRocket Sim, body-proportional CD override): the component's own
				// pressure term, taken HERE because `cd` is REASSIGNED below to the
				// stagnation-step term. Reading it after that line would charge the step
				// twice and lose the component term entirely.
				bodyPressureCD += instanceCount * cd;

				SymmetricComponent s = (SymmetricComponent) c;
				double foreRadius = s.getForeRadius();
				double aftRadius = s.getAftRadius();
				// If length is zero, the component is a disk, i.e. a zero-length tube, so match
				// the fore and aft diameter
				if (s.getLength() == 0) {
					foreRadius = Math.max(foreRadius, aftRadius);
				}
				double radius = 0;
				final SymmetricComponent prevComponent = s.getPreviousSymmetricComponent();
				if (prevComponent != null && configuration.isComponentActive(prevComponent))
					radius = prevComponent.getAftRadius();
					
				if (radius < foreRadius) {
					double area = Math.PI * (pow2(foreRadius) - pow2(radius));
					cd = stagnation * area / conditions.getRefArea();
					total += instanceCount * cd;
						
					// PATCH (MMRocket Sim): the stagnation-step term is body drag too —
					// it is charged only to SymmetricComponents and it is a real part of
					// what the app's stripped-body probe reads back.
					bodyPressureCD += instanceCount * cd;

					if (forceMap != null) {
						forceMap.get(c).setPressureCD(forceMap.get(c).getPressureCD() + cd);
					}
				}
			}
		}

		lastBodyPressureCD = bodyPressureCD; // PATCH (MMRocket Sim): see lastBodyFrictionCD

		return total;
	}
	

	/**
	 * Calculation of drag coefficient due to base
	 * 
	 * @param configuration Rocket configuration
	 * @param conditions    Flight conditions taken into account
	 * @param map           ?
	 * @param warnings      all current warnings
	 * @return
	 */
	private double calculateBaseCD(FlightConfiguration configuration, FlightConditions conditions,
			Map<RocketComponent, AerodynamicForces> forceMap, WarningSet warnings) {

		double base, total;
		
		if (calcMap == null)
			buildCalcMap(configuration);

		// Force analysis can reuse calcMap across an edit without calling checkCache.
		Rocket rocket = configuration.getRocket();
		if (inlinePodBaseRocket != rocket || inlinePodBaseModID != rocket.getAerodynamicModID()) {
			rebuildInlinePodBaseIndex(rocket);
		}
		
		base = exposedBodyBaseCD(conditions.getMach());
		total = 0;
		lastNozzleBaseReliefCD = 0;
		final boolean cubeBase = boatTailCubeBase();

		final InstanceMap imap = configuration.getActiveInstances();
		// Lazy per-call allocation: null retains the legacy core/mixed destination.
		Map<AxialStage, Map<SymmetricComponent, Double>> podCredits = null;
		for (Map.Entry<RocketComponent, ArrayList<InstanceContext>> entry : imap.entrySet()) {
			final RocketComponent c = entry.getKey();

			if (!(c instanceof SymmetricComponent)) {
				continue;
			}

			
			if (c.isCDOverridden() ||
					c.isCDOverriddenByAncestor()) {
				continue;
			}
			
			SymmetricComponent s = (SymmetricComponent) c;
			double foreRadius = s.getForeRadius();
			double aftRadius = s.getAftRadius();
			// If length is zero, the component is a disk, i.e. a zero-length tube, so match
			// the fore and aft diameter
			if (s.getLength() == 0) {
				final double componentMaxR = Math.max(foreRadius, aftRadius);
				foreRadius = aftRadius = componentMaxR;
			}

			int instanceCount = entry.getValue().size();

			double nextRadius = baseCoverRadius(s, aftRadius, configuration, inlinePodBaseIndex);

			// if fore radius of next component is less than my aft radius, set my
			// base CD
			if (nextRadius < aftRadius) {
				double area = Math.PI * (pow2(aftRadius) - pow2(nextRadius));
				// Row 18: A16 by default (C18, 2026-12-15); OFF gives baseHere == base exactly.
				// The cube law scales the coefficient per unit base area behind a boat tail.
				double baseHere = base;
				if (cubeBase && boatTailWithinCap(boatTailCandidate, foreRadius, aftRadius, s.getLength())) {
					baseHere = base * boatTailBaseFactor(conditions.getMach(), foreRadius, aftRadius);
				}

				// PATCH (RASAero power-on base drag, see engine-java/patches/LEDGER.md):
				// while this component's stage motor is thrusting, the exhaust plume
				// pressurizes the base over the nozzle-exit footprint, removing that
				// area's base drag (base-pressure recovery). nozzleExitDiameter
				// defaults to 0 (no effect), so power-off flight and every existing
				// golden stay bit-identical. The supersonic large-nozzle extension
				// (thrust augmentation beyond the base area) is deferred to feature #1.
				//
				// PARITY FIX 2026-08-25, same species as the airfoilSection one in
				// FinSetCalc.calculatePressureCD and the same ruling
				// (docs/working-notes.md, 2026-08-25). This was INPUT-gated only,
				// so a design carrying a nozzle exit diameter — every RASAero
				// import that names one — got non-desktop power-ON base drag in
				// "OpenRocket — Extended Barrowman" too. Desktop OpenRocket 24.12
				// has no aerodynamic model for a nozzle exit at all: the identifier
				// appears in exactly two files in the release, both under
				// file/rasaero (the export DTO and its constants table), and
				// nothing in core/aerodynamics reads it. Now gated to the
				// non-parity models like every other extension. No validation row
				// moves (all 175 gates are power-OFF and no fixture sets a nozzle),
				// and no Kbf/Supersonic user's numbers move either.
				//
				// LEGACY CORE/MIXED PATH (kernel pass 2, audit 2026-09-22): the
				// area comes off the stage's AFT-MOST base only - see isStageAftBase.
				// Until then it came off every base whose getStage() was the thrusting
				// stage, so a pod's tube (a pod's stage is the enclosing one) and a
				// step-down in the stage's own line each recovered an area of their
				// own: measured at M0.3, Kbf, 29 mm airframe, 20 mm exit, two 24 mm
				// pods took 0.187919 off the base CD where one area is 0.062640.
				// `total += instanceCount * cd` below still scales the one credited
				// base by the stage's instance count, so an N-strap-on ParallelStage
				// recovers N areas - the per-instance accounting
				// RK4SimulationStepper.calculatePressureThrust charges its term with.
				// Pods-only loadouts instead share one budget over their motor-carrying
				// pod bases (2026-09-30), via podsOnlyNozzleCredits below.
				AxialStage stage = nozzleStage(s);
				double nozzleDia = nozzleBaseReliefEnabled && (rogersKbf || supersonicAero) && stage != null
						? stage.getNozzleExitDiameter() : 0.0;
				if (nozzleDia > 0.0 && stage != null && conditions.isStageThrusting(stage.getStageNumber())) {
					double exposedArea = area;
					if (podCredits == null) podCredits = new HashMap<>();
					if (!podCredits.containsKey(stage)) {
						// C25: the relief's own flight-state factor scales the credited area with the
						// burning share; exactly 1.0 (no arithmetic) with the switch off.
						double podShare = conditions.getStageBurningShare(stage.getStageNumber());
						double podFade = conditions.getStageReliefFade(stage.getStageNumber());
						if (podFade != 1.0) podShare *= podFade;
						podCredits.put(stage, podsOnlyNozzleCredits(configuration, stage, imap,
								podShare, inlinePodBaseIndex));
					}
					Map<SymmetricComponent, Double> credits = podCredits.get(stage);
					if (credits != null) {
						area = Math.max(0.0, area - credits.getOrDefault(s, 0.0));
					} else if (isStageAftBase(s, stage, inlinePodBaseIndex)) {
						double nozzleArea = Math.PI * pow2(nozzleDia / 2.0);
						double share = conditions.getStageBurningShare(stage.getStageNumber());
						double fade = conditions.getStageReliefFade(stage.getStageNumber());
						if (fade != 1.0) share *= fade;
						if (share != 1.0) nozzleArea *= share;
						area = Math.max(0.0, area - nozzleArea);
					}
					lastNozzleBaseReliefCD += instanceCount * (baseHere * (exposedArea - area) / conditions.getRefArea());
				}

				double cd = baseHere * area / conditions.getRefArea();
				total += instanceCount * cd;
				if (forceMap != null) {
					forceMap.get(s).setBaseCD(cd);
				}
			}
		}

		// PATCH (MMRocket Sim, body-proportional CD override): this loop already visits
		// SymmetricComponents and nothing else, so the running total IS the body base
		// drag — no separate accumulator needed. See lastBodyFrictionCD. NOTE that this
		// carries the RASAero nozzle-plume reduction above, so a "streamlined with base
		// drag" protuberance correctly sheds drag during boost on a design that names a
		// nozzle exit diameter and flies a non-parity aero model.
		lastBodyBaseCD = total;

		return total;
	}

	// Same station tolerance as FinSetCalc's afterbody walk (metres).
	private static final double BASE_STATION_TOL = 1e-6;

	private static final class BaseStation {
		final SymmetricComponent component;
		final AxialStage stage;
		final double xFore;
		final double xAft;
		final boolean inPod;
		final boolean hostsPod;
		final int order;

		BaseStation(SymmetricComponent component, AxialStage stage, boolean inPod, boolean hostsPod, int order) {
			this.component = component;
			this.stage = stage;
			this.xFore = component.getComponentLocations()[0].x;
			this.xAft = xFore + component.getLength();
			this.inPod = inPod;
			this.hostsPod = hostsPod;
			this.order = order;
		}
	}

	private static final class InlinePodBaseIndex {
		static final InlinePodBaseIndex EMPTY = new InlinePodBaseIndex();

		final List<BaseStation> stations = new ArrayList<>();
		final Map<SymmetricComponent, BaseStation> byComponent = new HashMap<>();
		final Set<AxialStage> podStages = new HashSet<>();
		final Set<PodSet> inlinePods = new HashSet<>();

		void addLine(RocketComponent line, AxialStage stage, boolean inPod) {
			for (RocketComponent child : line.getChildren()) {
				if (!(child instanceof SymmetricComponent component)) continue;
				boolean hostsPod = hostsInlinePod(component);
				BaseStation station = new BaseStation(component, stage, inPod, hostsPod, stations.size());
				stations.add(station);
				byComponent.put(component, station);
				if (inPod) podStages.add(stage);
				if (hostsPod) {
					for (RocketComponent attachment : component.getChildren()) {
						if (isInlinePod(attachment)) {
							inlinePods.add((PodSet) attachment);
							addLine(attachment, stage, true);
						}
					}
				}
			}
		}

		boolean usesGeometricCover(BaseStation station, FlightConfiguration configuration) {
			if (station == null) return false;
			if (station.inPod || station.hostsPod) return true;
			for (BaseStation pod : stations) {
				if (pod.inPod && station.xAft >= pod.xFore - BASE_STATION_TOL
						&& station.xAft <= pod.xAft + BASE_STATION_TOL
						&& configuration.isComponentActive(pod.component)) return true;
			}
			return false;
		}
	}

	private static boolean isInlinePod(RocketComponent component) {
		if (!(component instanceof PodSet pod) || pod.getInstanceCount() != 1) return false;
		// RELATIVE and SURFACE add the body's radius. Resolving it here can
		// also recurse through the body's automatic radii.
		RadiusMethod method = pod.getRadiusMethod();
		return method == RadiusMethod.COAXIAL
				|| (method == RadiusMethod.FREE && MathUtil.equals(pod.getRadiusOffset(), 0));
	}

	private static boolean hostsInlinePod(SymmetricComponent component) {
		for (RocketComponent attachment : component.getChildren()) {
			if (!isInlinePod(attachment)) continue;
			for (RocketComponent child : attachment.getChildren()) {
				if (child instanceof SymmetricComponent) return true;
			}
		}
		return false;
	}

	private static InlinePodBaseIndex buildInlinePodBaseIndex(Rocket rocket) {
		for (RocketComponent child : rocket.getChildren()) {
			if (!(child instanceof AxialStage) || child instanceof ParallelStage) continue;
			for (RocketComponent body : child.getChildren()) {
				if (body instanceof SymmetricComponent component && hostsInlinePod(component)) {
					InlinePodBaseIndex index = new InlinePodBaseIndex();
					for (RocketComponent line : rocket.getChildren()) {
						if (line instanceof AxialStage stage && !(stage instanceof ParallelStage)) {
							index.addLine(stage, stage, false);
						}
					}
					return index;
				}
			}
		}
		return InlinePodBaseIndex.EMPTY;
	}

	private void rebuildInlinePodBaseIndex(Rocket rocket) {
		inlinePodBaseIndex = buildInlinePodBaseIndex(rocket);
		inlinePodBaseModID = rocket.getAerodynamicModID();
		inlinePodBaseRocket = rocket;
	}

	private static double effectiveAftRadius(SymmetricComponent component) {
		return component.getLength() == 0 ? Math.max(component.getForeRadius(), component.getAftRadius())
				: component.getAftRadius();
	}

	/** Base exposure for an in-line pod airframe, shared by drag and nozzle capacity. */
	private static double baseCoverRadius(SymmetricComponent s, double aftRadius,
			FlightConfiguration configuration, InlinePodBaseIndex index) {
		BaseStation station = index == InlinePodBaseIndex.EMPTY ? null : index.byComponent.get(s);
		if (!index.usesGeometricCover(station, configuration)) {
			// get forward radius of next component
			final SymmetricComponent nextComponent = s.getNextSymmetricComponent();
			double nextRadius;
			if ((nextComponent != null) && configuration.isComponentActive(nextComponent)) {
				nextRadius = nextComponent.getForeRadius();
			} else {
				nextRadius = 0.0;
			}
			return nextRadius;
		}

		inlinePodBaseCovers++;
		double cover = 0.0;
		double before = station.xAft - BASE_STATION_TOL;
		double after = station.xAft + BASE_STATION_TOL;
		for (BaseStation other : index.stations) {
			if (other == station || !configuration.isComponentActive(other.component)) continue;
			if (Math.abs(other.xFore - station.xAft) <= BASE_STATION_TOL && other.xAft > after) {
				cover = Math.max(cover, other.component.getForeRadius());
			} else if (other.xFore < before && other.xAft > after) {
				cover = Math.max(cover, other.component.getRadius(station.xAft - other.xFore));
			} else if (Math.abs(other.xAft - station.xAft) <= BASE_STATION_TOL) {
				// Co-terminating bodies, including disks, have one winner.
				double radius = effectiveAftRadius(other.component);
				if (radius > aftRadius || (radius == aftRadius && other.order < station.order)) {
					cover = Math.max(cover, radius);
				}
			}
		}
		return cover;
	}

	/**
	 * PATCH (2026-09-30): one exit budget per stage instance on pods-only loadouts.
	 * Loaded mounts decide ownership. With none loaded in this stage, the static
	 * power-on preview uses declared mounts; with no layout it retains the core
	 * fallback. A core motor (or hypothetical core mount) retains legacy mixed
	 * behavior. Nearest pod lines only: decorative pods and nested stages cannot
	 * spend the budget. Allocation is geometric, BEFORE CD override suppression,
	 * so an overridden base's share is lost rather than moved onto another body.
	 * For S = sum(n_j B_j), credit on each base is B_j min(1, Ae/S). The existing
	 * instance multiply gives min(Ae,S) per stage instance, not per pod.
	 */
	private static Map<SymmetricComponent, Double> podsOnlyNozzleCredits(
			FlightConfiguration configuration, AxialStage stage, InstanceMap imap, double burningShare,
			InlinePodBaseIndex index) {
		List<RocketComponent> mounts = new ArrayList<>();
		List<RocketComponent> declaredMounts = new ArrayList<>();
		for (RocketComponent c : imap.keySet()) {
			if (c instanceof MotorMount && ((MotorMount) c).isMotorMount() && nozzleStage(c) == stage) {
				declaredMounts.add(c);
				// setMotorConfig does not refresh FlightConfiguration's active-motor
				// cache. Read this configuration's actual mount data, also in previews.
				MotorConfiguration motor = ((MotorMount) c).getMotorConfig(configuration.getFlightConfigurationID());
				if (!motor.isEmpty()) mounts.add(c);
			}
		}
		if (mounts.isEmpty()) mounts = declaredMounts;
		if (mounts.isEmpty()) return null;
		Map<SymmetricComponent, Double> bases = new LinkedHashMap<>();
		for (RocketComponent mount : mounts) {
			RocketComponent line = mount.getParent();
			while (line != null && line != stage && (!(line instanceof PodSet) || index.inlinePods.contains(line))
					&& !(line instanceof AxialStage)) {
				line = line.getParent();
			}
			if (!(line instanceof PodSet)) return null;
			for (int i = line.getChildCount() - 1; i >= 0; i--) {
				RocketComponent child = line.getChild(i);
				if (child instanceof SymmetricComponent) {
					SymmetricComponent base = (SymmetricComponent) child;
					if (imap.containsKey(base)) bases.put(base, exposedNozzleBaseArea(base, configuration, index));
					break;
				}
			}
		}
		double stageInstances = stage.getComponentLocations().length;
		double capacity = 0.0;
		for (Map.Entry<SymmetricComponent, Double> base : bases.entrySet()) {
			capacity += base.getValue() * imap.get(base.getKey()).size() / stageInstances;
		}
		double exitArea = Math.PI * pow2(stage.getNozzleExitDiameter() / 2.0);
		if (burningShare != 1.0) exitArea *= burningShare;
		double fraction = capacity > 0.0 ? Math.min(1.0, exitArea / capacity) : 0.0;
		for (Map.Entry<SymmetricComponent, Double> base : bases.entrySet()) {
			base.setValue(base.getValue() * fraction);
		}
		return bases;
	}

	/** Null-safe ownership for the active map's Rocket root and unowned mounts. */
	private static AxialStage nozzleStage(RocketComponent component) {
		for (RocketComponent current = component; current != null; current = current.getParent()) {
			if (current instanceof AxialStage) return (AxialStage) current;
		}
		return null;
	}

	/** Same cover and zero-length rules as calculateBaseCD's exposed base. */
	private static double exposedNozzleBaseArea(SymmetricComponent s, FlightConfiguration configuration,
			InlinePodBaseIndex index) {
		double aft = effectiveAftRadius(s);
		double fore = baseCoverRadius(s, aft, configuration, index);
		return aft > fore ? Math.PI * (pow2(aft) - pow2(fore)) : 0.0;
	}

	/**
	 * PATCH (kernel pass 2, audit 2026-09-22 - see engine-java/patches/LEDGER.md,
	 * "Correctness fixes"): whether {@code s} is the base a thrusting stage's
	 * motors exhaust through, i.e. the one base that may take the power-on
	 * nozzle-exit credit in {@link #calculateBaseCD}.
	 * <p>
	 * For a stage with in-line pods, this is the member of the centerline
	 * with the aftmost station, using aft radius and traversal order for ties.
	 * Otherwise it is the last symmetric child of the stage. If the selected
	 * member has no exposed base, the stage gets no credit anywhere.
	 * <p>
	 * Called only once the model gate, the nozzle and the thrusting flag have all
	 * passed, so the flags-off path and every design without a nozzle execute
	 * nothing new.
	 */
	private static boolean isStageAftBase(SymmetricComponent s, AxialStage stage, InlinePodBaseIndex index) {
		if (index != InlinePodBaseIndex.EMPTY && index.podStages.contains(stage)) {
			double aftmost = Double.NEGATIVE_INFINITY;
			for (BaseStation station : index.stations) {
				if (station.stage == stage) aftmost = Math.max(aftmost, station.xAft);
			}
			BaseStation base = null;
			double largestRadius = Double.NEGATIVE_INFINITY;
			double first = aftmost - BASE_STATION_TOL;
			for (BaseStation station : index.stations) {
				if (station.stage != stage || station.xAft < first) continue;
				double radius = effectiveAftRadius(station.component);
				if (radius > largestRadius) {
					base = station;
					largestRadius = radius;
				}
			}
			return base != null && base.component == s;
		}
		if (s.getParent() != stage) {
			return false;
		}
		for (int i = stage.getChildCount() - 1; i >= 0; i--) {
			RocketComponent child = stage.getChild(i);
			if (child instanceof SymmetricComponent) {
				return child == s;
			}
		}
		return false;
	}
	
	/**
	 * gets CD by the speed
	 *
	 * @param m Mach number for calculation
	 * @return Stagnation CD
	 */
	public static double calculateStagnationCD(double m) {
		double pressure;
		if (m <= 1) {
			pressure = 1 + pow2(m) / 4 + pow2(pow2(m)) / 40;
		} else {
			pressure = 1.84 - 0.76 / pow2(m) + 0.166 / pow2(pow2(m)) + 0.035 / pow2(m * m * m);
		}
		return 0.85 * pressure;
	}
	
	
	/**
	 * Calculates base CD
	 *
	 * @param m Mach number for calculation
	 * @return Base CD
	 */
	public static double calculateBaseCD(double m) {
		if (m <= 1) {
			return 0.12 + 0.13 * m * m;
		} else {
			return 0.25 / m;
		}
	}

	/**
	 * PATCH (feature #1 Phase 2): flag-aware base drag. The Hoerner 0.25/M law
	 * crosses the physical vacuum-base limit region around M≈5; flag on caps it
	 * at 1.2/M² (≈0.85 of the vacuum limit 2/(γM²), per Hoerner Ch. 16
	 * supersonic base-pressure recovery data). Flag off ⇒ classic values.
	 */
	private double effectiveBaseCD(double m) {
		double cd = calculateBaseCD(m);
		if (supersonicAero && m > 1) {
			cd = Math.min(cd, 1.2 / (m * m));
		}
		// The R-100 table ends at M4.00 (0.0638), above the 0.25/M branch there (0.0625), so the
		// base coefficient steps down by 0.0013 (2 %) just above M4.0. Kept as measured (v0.235
		// review, LOW): a taper above M4 would be a new law with no data behind it.
		if (experimentalSupersonicBase && (rogersKbf || supersonicAero) && m >= 1.3 && m <= 4.0) {
			int upper = 1;
			while (upper < R100_MACH.length - 1 && m > R100_MACH[upper]) {
				upper++;
			}
			int lower = upper - 1;
			double fraction = (m - R100_MACH[lower]) / (R100_MACH[upper] - R100_MACH[lower]);
			double r100 = R100_BASE_CD[lower] + fraction * (R100_BASE_CD[upper] - R100_BASE_CD[lower]);
			return Math.max(cd, r100);
		}
		return cd;
	}

	// NASA TN D-4821 Fig. 15(b), adopted increasing-Mach cylinder points (2026-12-14),
	// followed by the shared join. The 0.88 fairing and flagged repeat points are omitted.
	private static final double[] D4821_MACH = { 0.30, 0.40, 0.50, 0.60, 0.80, 0.85, 0.90, 0.95, 1.05 };
	private static final double[] D4821_BASE_CD = {
			0.1312, 0.1348, 0.1313, 0.1348, 0.1444, 0.1499, 0.1552, 0.1651, 0.25 / 1.05
	};

	/** Round 2 step 5 (C17, default A since 2026-12-14). Apply only to exposed body bases in the base pass. */
	private double exposedBodyBaseCD(double mach) {
		double shipped = effectiveBaseCD(mach);
		if (bodyBaseCandidate == BodyBaseCandidate.OFF || !(rogersKbf || supersonicAero) || !(mach < 1.05)) {
			return shipped;
		}
		double candidate;
		if (bodyBaseCandidate == BodyBaseCandidate.D4821) {
			double sample = Math.max(mach, D4821_MACH[0]);
			int upper = 1;
			while (sample > D4821_MACH[upper]) {
				upper++;
			}
			int lower = upper - 1;
			double fraction = (sample - D4821_MACH[lower]) / (D4821_MACH[upper] - D4821_MACH[lower]);
			candidate = D4821_BASE_CD[lower] + fraction * (D4821_BASE_CD[upper] - D4821_BASE_CD[lower]);
		} else {
			double level = bodyBaseCandidate == BodyBaseCandidate.B ? 0.12 : 0.136;
			candidate = mach <= 0.9 ? level : level + (0.25 / 1.05 - level) * (mach - 0.9) / 0.15;
		}
		return Math.min(shipped, candidate);
	}

	// NASA TR R-100 Fig. 3, 3-D base-pressure magnitude with turbulent flow ahead of the base.
	private static final double[] R100_MACH = {
			1.30, 1.50, 1.70, 1.95, 2.00, 2.30, 2.36, 2.55, 3.00, 3.50, 3.90, 4.00
	};
	private static final double[] R100_BASE_CD = {
			0.189, 0.178, 0.165, 0.1514, 0.1475, 0.1287, 0.1255, 0.1153, 0.0953, 0.0779, 0.0662, 0.0638
	};
	
	
	
	private static final double[] axialDragPoly1, axialDragPoly2;
	static {
		PolyInterpolator interpolator;
		interpolator = new PolyInterpolator(
				new double[] { 0, 17 * Math.PI / 180 },
				new double[] { 0, 17 * Math.PI / 180 });
		axialDragPoly1 = interpolator.interpolator(1, 1.3, 0, 0);
		
		interpolator = new PolyInterpolator(
				new double[] { 17 * Math.PI / 180, Math.PI / 2 },
				new double[] { 17 * Math.PI / 180, Math.PI / 2 },
				new double[] { Math.PI / 2 });
		axialDragPoly2 = interpolator.interpolator(1.3, 0, 0, 0, 0);
	}
	
	
	/**
	 * Calculate the axial drag coefficient from the total drag coefficient.
	 * 
	 * @param conditions
	 * @param cd
	 * @return
	 */
	private double calculateAxialCD(FlightConditions conditions, double cd) {
		double aoa = MathUtil.clamp(conditions.getAOA(), 0, Math.PI);
		double mul;

		// double sinaoa = conditions.getSinAOA();
		// return cd * (1 + Math.min(sinaoa, 0.25));

		if (aoa > Math.PI / 2)
			aoa = Math.PI - aoa;
		if (aoa < 17 * Math.PI / 180)
			mul = PolyInterpolator.eval(aoa, axialDragPoly1);
		else
			mul = PolyInterpolator.eval(aoa, axialDragPoly2);
		
		if (conditions.getAOA() < Math.PI / 2)
			return mul * cd;
		else
			return -mul * cd;
	}

	/**
	 * add together CD overrides for active components
	 * 
	 * @param configuration Rocket configuration
	 * @param conditions    Flight conditions taken into account
	 * @param forceMap
	 * @param warningSet    all current warnings
	 * @return
	 */
	private double calculateOverrideCD(FlightConfiguration configuration, FlightConditions conditions,
			Map<RocketComponent, AerodynamicForces> eachMap,
			Map<RocketComponent, AerodynamicForces> assemblyMap,
			WarningSet warningSet) {

		if (calcMap == null)
			buildCalcMap(configuration);

		double total = 0;
		lastNozzleOverrideReliefCD = 0;
		final InstanceMap imap = configuration.getActiveInstances();
		for (Map.Entry<RocketComponent, ArrayList<InstanceContext>> entry : imap.entrySet()) {
			final RocketComponent c = entry.getKey();
			int instanceCount = entry.getValue().size();

			if (!c.isAerodynamic() &&
					!(c instanceof ComponentAssembly)) {
				continue;
			}

			if (c.isCDOverridden() &&
					!c.isCDOverriddenByAncestor()) {
				// PATCH (MMRocket Sim, body-proportional CD override — see
				// engine-java/patches/LEDGER.md and RocketComponent.overrideCDBodyRatio).
				// The `ratio` branch is Chuck Rogers' Streamlined Protuberance Method:
				// "if the Streamlined Protuberance Frontal Area is 10% of the Rocket Body
				// Frontal Area, then the Drag Coefficient (CD) of the Rocket Body will go
				// up by 10%", "for all Mach Numbers" (TRF 197641 #1) — against body CD
				// EXCLUDING base drag for his no-base class and INCLUDING it for his
				// with-base class. Upstream has only the scalar branch, and so did this
				// kernel until now: the app measured the body CD once at Mach 0.3 and
				// froze it, which on the ARCAS-Long fixture charged 0.0274807 at every
				// speed where the method's own answer runs 0.0184820 (M2.00) to 0.0333464
				// (M1.10).
				//
				// THE THREE REFERENCE FIELDS ARE WRITTEN BY THE THREE DRAG METHODS THAT
				// RUN IMMEDIATELY ABOVE THIS ONE, at both call sites. Do not move this
				// call, and do not add a third caller that skips them.
				//
				// NaN is the default and the whole guard: every `.ork` <overridecd>, every
				// user-typed Cd override takes the `else` and stays bit-identical to
				// upstream and desktop 24.12. Generated scalars also take that branch,
				// then receive their reference-area correction below.
				double cd;
				double relief = 0;
				final double ratio = c.getOverrideCDBodyRatio();
				if (!Double.isNaN(ratio)) {
					double ref = lastBodyFrictionCD + lastBodyPressureCD
							+ (c.isOverrideCDBodyIncludesBase() ? lastBodyBaseCD : 0.0);
					cd = instanceCount * ratio * ref;
					if (lastNozzleBaseReliefCD != 0.0 && c.isOverrideCDBodyIncludesBase()) {
						relief = instanceCount * ratio * lastNozzleBaseReliefCD;
					}
					if (c.isOverrideCDBodyNormalized()) {
						double scale = normalizedBodyScale(configuration);
						if (!Double.isFinite(scale)) {
							cd = instanceCount * c.getOverrideCD();
							relief = 0;
						} else if (scale != 1.0) {
							relief *= scale;
							// Skip the multiply on the whole design, exactly as J7-K1
							// skips equal radii. No probe runs on this path either.
							cd *= scale;
						}
					}
				} else {
					cd = instanceCount * c.getOverrideCD();
				}
				// PATCH (MMRocket Sim, J7-K1): generated carriers were normalized on
				// the full design. Preserve their area after stage/pod separation,
				// for BOTH scalar and body-ratio overrides. Desktop overrides have NaN.
				final double r0 = c.getOverrideCDReferenceRadius();
				if (!Double.isNaN(r0)) {
					double L0 = r0 * 2;
					// ReferenceType.MAXIMUM's fallback (Rocket.DEFAULT_REFERENCE_LENGTH).
					if (L0 < 0.001) L0 = 0.01;
					final double rDesign = L0 / 2;
					final double rLive = conditions.getRefLength() / 2;
					// Skip equal radii exactly: TeaVM can reassociate cd * A0 / Ar.
					if (rDesign != rLive) {
						cd *= MathUtil.pow2(rDesign / rLive);
						relief *= MathUtil.pow2(rDesign / rLive);
					}
				}
				Map<RocketComponent, AerodynamicForces> forceMap = (c instanceof ComponentAssembly) ? assemblyMap
						: eachMap;
				if (forceMap != null) {
					forceMap.get(c).setOverrideCD(cd);
				}
				total += cd;
				lastNozzleOverrideReliefCD += relief;
			}
		}

		return total;
	}
	
    /**
	 * get damping moments from a rocket in a flight
	 *
	 * @param configuration Rocket configuration
	 * @param conditions    flight conditions in consideration
	 * @param total         acting aerodynamic forces
	 */
	private void calculateDampingMoments(FlightConfiguration configuration, FlightConditions conditions,
			AerodynamicForces total) {
		
		// Calculate pitch and yaw damping moments
		double mul = getDampingMultiplier(configuration, conditions,
				conditions.getPitchCenter().x);
		double pitchRate = conditions.getPitchRate();
		double yawRate = conditions.getYawRate();
		double velocity = conditions.getVelocity();
		
		mul *= 3; // TODO: Higher damping yields much more realistic apogee turn
		
		// find magnitude of damping moments, and clamp so they can't
		// exceed magnitude of pitch and yaw moments
		double pitchDampingMomentMagnitude = MathUtil.min(mul * pow2(pitchRate / velocity), total.getCm());
		double yawDampingMomentMagnitude = MathUtil.min(mul * pow2(yawRate / velocity), total.getCyaw());

		// multiply by sign of pitch and yaw rates
		total.setPitchDampingMoment(MathUtil.sign(pitchRate) * pitchDampingMomentMagnitude);
		total.setYawDampingMoment(MathUtil.sign(yawRate) * yawDampingMomentMagnitude);
	}

	/**
	 * PATCH (round 2 row 12, research switch): damping about the pitch centre,
	 * which RK4SimulationStepper sets to the CG when usesCgPitchCenter().
	 * The quadratic term is the 24.12 multiplier with CG arms, as in
	 * OpenRocket pull 3410; s0, s1, s2 are this pass's sums of CNa_i,
	 * CNa_i x_i and CNa_i x_i^2 (x from the nose tip, metres).
	 */
	private void calculateCandidateDampingMoments(FlightConfiguration configuration, FlightConditions conditions,
			AerodynamicForces total, double s0, double s1, double s2) {
		double pitchRate = conditions.getPitchRate();
		// Cyaw is applied as -x in RK4SimulationStepper, so its damping takes the opposite sign.
		double yawRate = -conditions.getYawRate();
		double lateralRate = MathUtil.hypot(pitchRate, yawRate);
		double velocity = conditions.getVelocity();
		if (lateralRate < MathUtil.EPSILON || velocity < MathUtil.EPSILON) {
			total.setPitchDampingMoment(0);
			total.setYawDampingMoment(0);
			return;
		}
		double cgx = conditions.getPitchCenter().x;
		double refLength = conditions.getRefLength();
		double mul = pitchDampingCandidate.quadraticFactor * getCgDampingMultiplier(configuration, conditions, cgx);
		// Cap the quadratic term at the moment about the CG, as 24.12 capped it about the nose tip.
		double cgMoment = Math.abs(total.getCm() - total.getCN() * cgx / refLength);
		double magnitude = MathUtil.min(mul * pow2(lateralRate / velocity), cgMoment);
		if (pitchDampingCandidate.linear) {
			// sum CNa_i (x_i - x_cg)^2, m^2; a net negative sum adds nothing.
			double arm2 = s2 - 2 * cgx * s1 + cgx * cgx * s0;
			if (arm2 > 0) {
				magnitude += arm2 * lateralRate / (velocity * refLength);
			}
		}
		total.setPitchDampingMoment(magnitude * pitchRate / lateralRate);
		total.setYawDampingMoment(magnitude * yawRate / lateralRate);
	}

	/** Row 12: the 24.12 damping multiplier with arms from the CG over the active stages' body. */
	private double getCgDampingMultiplier(FlightConfiguration configuration, FlightConditions conditions,
			double cgx) {
		if (dampingExtentModID != configuration.getModID()) {
			double area = 0;
			double length = 0;
			double fore = Double.MAX_VALUE;
			double aft = -Double.MAX_VALUE;
			for (RocketComponent c : configuration.getActiveComponents()) {
				if (c instanceof SymmetricComponent) {
					SymmetricComponent s = (SymmetricComponent) c;
					area += s.getComponentPlanformArea();
					length += s.getLength();
					double x = s.toAbsolute(Coordinate.NUL)[0].x;
					fore = Math.min(fore, x);
					aft = Math.max(aft, x + s.getLength());
				}
			}
			dampingBodyLength = length;
			dampingDiameter = length > 0 ? area / length : 0;
			dampingForeX = fore;
			dampingAftX = aft;
			dampingExtentModID = configuration.getModID();
		}

		double mul = 0;
		if (dampingBodyLength > 0) {
			mul = 0.275 * dampingDiameter / (conditions.getRefArea() * conditions.getRefLength());
			mul *= (MathUtil.pow4(cgx - dampingForeX) + MathUtil.pow4(dampingAftX - cgx));
		}
		for (RocketComponent c : configuration.getActiveComponents()) {
			if (c instanceof FinSet) {
				FinSet f = (FinSet) c;
				mul += 0.6 * Math.min(f.getFinCount(), 4) * f.getPlanformArea() *
						MathUtil.pow3(Math.abs(f.toAbsolute(new Coordinate(
								((FinSetCalc) calcMap.get(f)).getMidchordPos()))[0].x
								- cgx)) /
						(conditions.getRefArea() * conditions.getRefLength());
			}
		}
		return mul;
	}

	private double getDampingMultiplier(FlightConfiguration configuration, FlightConditions conditions,
			double cgx) {
		if (cacheDiameter < 0) {
			double area = 0;
			cacheLength = 0;
			cacheDiameter = 0;
			
			for (RocketComponent c : configuration.getActiveComponents()) {
				if (c instanceof SymmetricComponent) {
					SymmetricComponent s = (SymmetricComponent) c;
					area += s.getComponentPlanformArea();
					cacheLength += s.getLength();
				}
			}
			if (cacheLength > 0)
				cacheDiameter = area / cacheLength;
		}
		
		double mul;
		
		// Body
		mul = 0.275 * cacheDiameter / (conditions.getRefArea() * conditions.getRefLength());
		mul *= (MathUtil.pow4(cgx) + MathUtil.pow4(cacheLength - cgx));
		
		// Fins
		// TODO: LOW: This could be optimized a lot...
		for (RocketComponent c : configuration.getActiveComponents()) {
			if (c instanceof FinSet) {
				FinSet f = (FinSet) c;
				mul += 0.6 * Math.min(f.getFinCount(), 4) * f.getPlanformArea() *
						MathUtil.pow3(Math.abs(f.toAbsolute(new Coordinate(
								((FinSetCalc) calcMap.get(f)).getMidchordPos()))[0].x
								- cgx)) /
						(conditions.getRefArea() * conditions.getRefLength());
			}
		}
		
		return mul;
	}
	
	
	
	////////  The calculator map
	
	@Override
	protected void voidAerodynamicCache() {
		super.voidAerodynamicCache();
		
		calcMap = null;
		inlinePodBaseIndex = null;
		inlinePodBaseModID = null;
		inlinePodBaseRocket = null;
		bodyReferenceProbe = null;
		fullBodyReference = Double.NaN;
		normalizedBodyScales.clear();
		cacheDiameter = -1;
		cacheLength = -1;
		dampingExtentModID = null;
	}
	
	
	private void buildCalcMap(FlightConfiguration configuration) {
		calcMap = new HashMap<>();
		rebuildInlinePodBaseIndex(configuration.getRocket());

		// PERF PATCH (2026-10-11, patches/LEDGER.md): the fin sets under one
		// parent are placed once for all of them, not once per fin set
		// (FinSetCalc.beginSiblingFinScope). Nothing here changes geometry.
		FinSetCalc.beginSiblingFinScope();
		try {
			for (RocketComponent comp : configuration.getAllComponents()) {
				if (!comp.isAerodynamic() && !(comp instanceof ComponentAssembly)) {
					continue;
				}

				RocketComponentCalc calcObj = createCalcObject(comp);

				calcMap.put(comp, calcObj);
			}
		} finally {
			FinSetCalc.endSiblingFinScope();
		}
	}

	/**
	 * PATCH (see engine-java/patches/LEDGER.md): explicit replacement for
	 * Reflection.construct(BARROWMAN_PACKAGE, comp, BARROWMAN_SUFFIX, comp),
	 * which walks the component's class hierarchy looking for a
	 * <SimpleName>Calc class. Class.forName is unavailable under TeaVM.
	 * The instanceof chain reproduces the hierarchy-walk order exactly
	 * (most-derived class first; TubeFinSet/LaunchLug before Tube).
	 */
	private RocketComponentCalc createCalcObject(RocketComponent comp) {
		if (comp instanceof FinSet) {
			// PATCH (feature #3): bind the opt-in Rogers Kbf flag onto the fin calc.
			FinSetCalc finCalc = new FinSetCalc((FinSet) comp);
			finCalc.setRogersKbf(rogersKbf);
			finCalc.setSupersonicAero(supersonicAero); // PATCH (feature #1 Phase 1)
			finCalc.setExperimentalSweepWave(experimentalSweepWave);
			finCalc.setExperimentalKbfSectionSweep(experimentalKbfSectionSweep);
			finCalc.setRollPair(usesRollPair());
			return finCalc;
		}
		if (comp instanceof TubeFinSet)
			return new TubeFinSetCalc(comp);
		if (comp instanceof LaunchLug)
			return new LaunchLugCalc(comp);
		if (comp instanceof RailButton)
			return new RailButtonCalc(comp);
		if (comp instanceof SymmetricComponent) {
			// PATCH (feature #1 Phase 1): bind the supersonic-aero flag.
			SymmetricComponentCalc scc = new SymmetricComponentCalc(comp);
			scc.setSupersonicAero(supersonicAero);
			// PATCH (C7): and the Rogers Kbf flag, which until now was bound onto
			// FinSetCalc ONLY. The subsonic nose-pressure floor is gated
			// rogersKbf || supersonicAero - the same 2026-08-27 ruling FinSetCalc
			// records - so without this line the floor could never reach the model
			// the app actually ships, which defaults Rogers Kbf ON while leaving
			// supersonic aero off.
			scc.setRogersKbf(rogersKbf);
			// Row 18 candidate B: the Kbf model only (Hybrid's Kbf endpoint is never given B).
			scc.setBoatTailExpansion(boatTailCandidate == BoatTailCandidate.B && rogersKbf && !supersonicAero);
			return scc;
		}
		if (comp instanceof ComponentAssembly)
			return new ComponentAssemblyCalc(comp);
		throw new info.openrocket.core.util.BugException(
				"Suitable constructor for component " + comp + " not found");
	}
	
	@Override
	public ModID getModID() {
		// Only cached data is stored, return constant mod ID
		return ModID.ZERO;
	}
	
}
