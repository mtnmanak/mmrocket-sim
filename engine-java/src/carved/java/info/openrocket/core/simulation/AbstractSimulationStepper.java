package info.openrocket.core.simulation;

import java.util.Collection;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import info.openrocket.core.aerodynamics.AerodynamicForces;
import info.openrocket.core.aerodynamics.FlightConditions;
import info.openrocket.core.masscalc.MassCalculator;
import info.openrocket.core.masscalc.RigidBody;
import info.openrocket.core.models.atmosphere.AtmosphericConditions;
import info.openrocket.core.simulation.exception.SimulationException;
import info.openrocket.core.simulation.listeners.SimulationListenerHelper;
import info.openrocket.core.util.BugException;
import info.openrocket.core.util.Coordinate;
import info.openrocket.core.util.GeodeticComputationStrategy;
import info.openrocket.core.util.MathUtil;
import info.openrocket.core.util.Quaternion;
import info.openrocket.core.util.Rotation2D;

public abstract class AbstractSimulationStepper implements SimulationStepper {
	private static final Logger log = LoggerFactory.getLogger(AbstractSimulationStepper.class);

	protected static final double MIN_TIME_STEP = 0.001;
	
	/*
	 * calculate acceleration at a given point in time
	 *
	 */
	abstract void calculateAcceleration(SimulationStatus status, DataStore store) throws SimulationException;
	
	/**
	 * Calculate the flight conditions for the current rocket status.
	 * Listeners can override these if necessary.
	 * <p>
	 * Additionally the fields thetaRotation and lateralPitchRate are defined in
	 * the data store, and can be used after calling this method.
	 */
	protected void calculateFlightConditions(SimulationStatus status, DataStore store)
			throws SimulationException {
		
		// PATCH (RATE-FLIP-1, see engine-java/patches/LEDGER.md): the rates about the
		// rocket's own axes, for recording. They come from the status alone, so a
		// listener that replaces the flight conditions leaves them right.
		final Coordinate bodyRotation = status.getRocketOrientationQuaternion()
				.invRotate(status.getRocketRotationVelocity());
		store.bodyPitchRate = bodyRotation.y;
		store.bodyYawRate = bodyRotation.x;

		// Call pre listeners, allow complete override
		store.flightConditions = SimulationListenerHelper.firePreFlightConditions(
				status);
		if (store.flightConditions != null) {
			// Compute the store values
			store.thetaRotation = new Rotation2D(store.flightConditions.getTheta());
			store.lateralPitchRate = Math.hypot(store.flightConditions.getPitchRate(), store.flightConditions.getYawRate());
			applyThrustState(status, store.flightConditions);
			return;
		}

		//// Atmospheric conditions
		AtmosphericConditions atmosphere = modelAtmosphericConditions(status);
		store.flightConditions = new FlightConditions(status.getConfiguration());
		store.flightConditions.setAtmosphericConditions(atmosphere);
		

		//// Local wind speed and direction
		store.windVelocity = modelWindVelocity(status);
		Coordinate airSpeed = status.getRocketVelocity().add(store.windVelocity);
		airSpeed = status.getRocketOrientationQuaternion().invRotate(airSpeed);

		// Lateral direction:
		double len = MathUtil.hypot(airSpeed.x, airSpeed.y);
		if (len > 0.0001) {
			store.thetaRotation = new Rotation2D(airSpeed.y / len, airSpeed.x / len);
			store.flightConditions.setTheta(Math.atan2(airSpeed.y, airSpeed.x));
		} else {
			store.thetaRotation = Rotation2D.ID;
			store.flightConditions.setTheta(0);
		}
		
		double velocity = airSpeed.length();
		store.flightConditions.setVelocity(velocity);
		if (velocity > 0.01) {
			// aoa must be calculated from the monotonous cosine
			// sine can be calculated by a simple division
			store.flightConditions.setAOA(Math.acos(airSpeed.z / velocity), len / velocity);
		} else {
			store.flightConditions.setAOA(0);
		}

		// Roll, pitch and yaw rate
		Coordinate rot = store.thetaRotation.invRotateZ(bodyRotation);
		
		store.flightConditions.setRollRate(rot.z);
		if (len < 0.001) {
			store.flightConditions.setPitchRate(0);
			store.flightConditions.setYawRate(0);
			store.lateralPitchRate = 0;
		} else {
			store.flightConditions.setPitchRate(rot.y);
			store.flightConditions.setYawRate(rot.x);
			// TODO: LOW: set this as power of two?
			store.lateralPitchRate = MathUtil.hypot(rot.x, rot.y);
		}

		// Call post listeners
		FlightConditions c = SimulationListenerHelper.firePostFlightConditions(
				status, store.flightConditions);
		if (c != store.flightConditions) {
			// Listeners changed the values, recalculate data store
			store.flightConditions = c;
			store.thetaRotation = new Rotation2D(store.flightConditions.getTheta());
			store.lateralPitchRate = Math.hypot(store.flightConditions.getPitchRate(), store.flightConditions.getYawRate());
		}

		// PATCH (see engine-java/patches/LEDGER.md): record which stages are
		// power-on this step, for the RASAero base-drag reduction. Applied after
		// the post-listener swap so it reflects the final conditions object.
		applyThrustState(status, store.flightConditions);
	}

	/**
	 * PATCH (see engine-java/patches/LEDGER.md): record which stages' motors are
	 * currently producing thrust, so the aerodynamic base-drag model can apply
	 * the RASAero power-on base-drag reduction (motor exhaust pressurizes the
	 * base during burn). An empty set means fully power-off (coast). Mirrors the
	 * active-motor / thrust loop used by RK4SimulationStepper.calculateThrust.
	 */
	protected static void applyThrustState(SimulationStatus status, FlightConditions conditions) {
		if (conditions == null) {
			return;
		}
		java.util.Set<Integer> thrusting = new java.util.HashSet<>();
		// [total weighted copies, burning weighted copies, any idle, missing weight].
		java.util.Map<Integer, double[]> areas = new java.util.HashMap<>();
		for (MotorClusterState m : status.getActiveMotors()) {
			info.openrocket.core.rocketcomponent.RocketComponent mount =
					(info.openrocket.core.rocketcomponent.RocketComponent) m.getMount();
			int stage = mount.getStageNumber();
			boolean burning = m.getThrust(status.getSimulationTime()) > 0.0;
			if (burning) thrusting.add(stage);
			double[] area = areas.computeIfAbsent(stage, key -> new double[4]);
			double weight = mount.getNozzleExitWeight();
			if (!Double.isFinite(weight) || weight < 0.0 || weight > 1e6) {
				area[3] = 1.0; // A legacy/mixed caller retains the complete stage's old behavior.
			} else {
				double copies = weight * mount.getComponentLocations().length;
				// Bound both physical multiplicity and the stage sum for raw callers.
				if (!Double.isFinite(copies) || copies > 1e6 || area[0] + copies > 1e6) {
					area[3] = 1.0;
				} else {
					area[0] += copies;
					if (burning) area[1] += copies;
				}
			}
			if (!burning) area[2] = 1.0;
		}
		conditions.setThrustingStages(thrusting);
		java.util.Map<Integer, Double> shares = new java.util.HashMap<>();
		for (java.util.Map.Entry<Integer, double[]> entry : areas.entrySet()) {
			double[] area = entry.getValue();
			// Skip division entirely when all burn: exact identity, independent of summation rounding.
			if (area[3] == 0.0 && area[2] != 0.0 && area[0] > 0.0) {
				shares.put(entry.getKey(), area[1] / area[0]);
			}
		}
		conditions.setStageBurningShares(shares);
		applyNozzleTailoff(status, conditions, thrusting);
	}

	/**
	 * PATCH (round 2 row 25, C25, research switch; see engine-java/patches/LEDGER.md and
	 * BarrowmanCalculator.PressureThrustTailoff). Sets each thrusting stage's two tail-off
	 * factors: g, which RK4SimulationStepper.calculatePressureThrust multiplies into the
	 * stage's burning share, and (round 2, Tier 0 row 202 (a)) the relief's own flight-state
	 * factor R, which both base-relief paths in BarrowmanCalculator.calculateBaseCD multiply
	 * into it. With the switch OFF (the default), under Classic, or with no thrusting stage,
	 * this returns before any arithmetic and the conditions carry no factor at all (both
	 * read 1.0 everywhere).
	 * <p>
	 * Per burning motor copy with a published throat and copy exit (set by the app from the
	 * nozzle database and the stage's flown exit), f and r come from {@link NozzleTailoff#fade} (r is
	 * {@link NozzleTailoff#lastRelief}); the stage's g and R are the exit-area-weighted means
	 * over its burning motors, sum(copies d_e^2 f) / sum(copies d_e^2) and likewise for r, so
	 * the term is the shipped A_e dP x share x g and the credited exit A_e x share x R. A
	 * motor without a throat (imported ones: no chamber pressure, no fade) enters with
	 * f = r = 1, so the others fade beside it and nothing jumps when it burns out (v0.265).
	 * Without its copy exit there is no area to weigh it by: the stage then keeps g = R = 1.
	 * A stage whose every motor returns exactly 1 gets no entry, so the main burn is
	 * bit-identical with the step ("off").
	 */
	private static void applyNozzleTailoff(SimulationStatus status, FlightConditions conditions,
			java.util.Set<Integer> thrusting) {
		if (thrusting.isEmpty()) {
			return;
		}
		info.openrocket.core.aerodynamics.AerodynamicCalculator aero =
				status.getSimulationConditions().getAerodynamicCalculator();
		if (!(aero instanceof info.openrocket.core.aerodynamics.BarrowmanCalculator)) {
			return;
		}
		info.openrocket.core.aerodynamics.BarrowmanCalculator barrowman =
				(info.openrocket.core.aerodynamics.BarrowmanCalculator) aero;
		info.openrocket.core.aerodynamics.BarrowmanCalculator.PressureThrustTailoff mode =
				barrowman.getPressureThrustTailoff();
		if (mode == info.openrocket.core.aerodynamics.BarrowmanCalculator.PressureThrustTailoff.OFF
				|| !(barrowman.isRogersKbf() || barrowman.isSupersonicAero())) {
			return;
		}
		AtmosphericConditions atmosphere = conditions.getAtmosphericConditions();
		if (atmosphere == null) {
			return;
		}
		double ambient = atmosphere.getPressure();
		TailoffState state = TailoffState.of(barrowman, mode);
		NozzleTailoff model = state.model;
		FlightDataBranch branch = status.getFlightDataBranch();
		double time = status.getSimulationTime();
		// [sum copies*d_e^2, sum copies*d_e^2*f, missing copy exit, any f != 1,
		//  sum copies*d_e^2*r, any r != 1, missing throat]
		java.util.Map<Integer, double[]> stages = null;
		for (MotorClusterState m : status.getActiveMotors()) {
			double thrust = m.getThrust(time);
			if (!(thrust > 0.0)) {
				continue;
			}
			info.openrocket.core.rocketcomponent.RocketComponent mount =
					(info.openrocket.core.rocketcomponent.RocketComponent) m.getMount();
			info.openrocket.core.rocketcomponent.AxialStage stage = mount.getStage();
			if (stage == null || !(stage.getNozzleExitDiameter() > 0.0)) {
				continue;
			}
			if (stages == null) {
				stages = new java.util.HashMap<>();
			}
			double[] sums = stages.get(stage.getStageNumber());
			if (sums == null) {
				sums = new double[7];
				stages.put(stage.getStageNumber(), sums);
			}
			if (sums[2] != 0.0) {
				continue;
			}
			double throat = mount.getNozzleThroatDiameter();
			double exit = mount.getNozzleCopyExitDiameter();
			if (!(exit > 0.0 && Double.isFinite(exit))) {
				sums[2] = 1.0;
				continue;
			}
			int copies = mount.getComponentLocations().length;
			if (!(throat > 0.0 && Double.isFinite(throat))) {
				double full = copies * (exit * exit);
				sums[0] += full;
				sums[1] += full;
				sums[4] += full;
				sums[6] = 1.0;
				continue;
			}
			double[] constants = state.constants(mount, throat, exit);
			double f = model.fade(constants, thrust / copies, ambient);
			double r = model.lastRelief;
			if (branch != null) {
				if (model.lastReason == NozzleTailoff.EPS_AT_MOST_ONE) branch.addTailoffCount(5);
				if (model.lastReason == NozzleTailoff.CLOSING) branch.addTailoffCount(3);
				if (model.lastReason == NozzleTailoff.FLIGHT_SEPARATED) branch.addTailoffCount(6);
				if (model.lastClamped) branch.addTailoffCount(2);
				if (f != 1.0) branch.addTailoffCount(1);
				if (r != 1.0) branch.addTailoffCount(7);
			}
			double w = copies * (exit * exit);
			sums[0] += w;
			sums[1] += w * f;
			if (f != 1.0) sums[3] = 1.0;
			sums[4] += w * r;
			if (r != 1.0) sums[5] = 1.0;
		}
		if (stages == null) {
			return;
		}
		java.util.Map<Integer, Double> fades = null;
		java.util.Map<Integer, Double> reliefs = null;
		for (java.util.Map.Entry<Integer, double[]> entry : stages.entrySet()) {
			double[] sums = entry.getValue();
			if (branch != null) {
				branch.addTailoffCount(0);
				if (sums[2] != 0.0 || sums[6] != 0.0) branch.addTailoffCount(4);
			}
			if (sums[2] != 0.0 || !(sums[0] > 0.0)) {
				continue;
			}
			if (sums[3] != 0.0) {
				if (fades == null) {
					fades = new java.util.HashMap<>();
				}
				fades.put(entry.getKey(), sums[1] / sums[0]);
			}
			if (sums[5] != 0.0) {
				if (reliefs == null) {
					reliefs = new java.util.HashMap<>();
				}
				reliefs.put(entry.getKey(), sums[4] / sums[0]);
			}
		}
		if (fades != null) {
			conditions.setStageNozzleFades(fades);
		}
		if (reliefs != null) {
			conditions.setStageReliefFades(reliefs);
		}
	}

	/** C25: the SP-8039 model for one switch value and its per-mount constants, kept per flight. */
	private static final class TailoffState {
		final info.openrocket.core.aerodynamics.BarrowmanCalculator.PressureThrustTailoff mode;
		final NozzleTailoff model;
		// Mount identity -> constants, scanned by ==; a stage has a handful of mounts (no reliance on
		// RocketComponent.equals, and no IdentityHashMap in the TeaVM classlib path).
		final java.util.ArrayList<Object> mountKeys = new java.util.ArrayList<>();
		final java.util.ArrayList<double[]> mountConstants = new java.util.ArrayList<>();

		private TailoffState(info.openrocket.core.aerodynamics.BarrowmanCalculator.PressureThrustTailoff mode) {
			this.mode = mode;
			this.model = new NozzleTailoff(mode.gamma, mode.eta, mode.isCut(), mode.isReliefUpperBound(), mode.psi);
		}

		static TailoffState of(info.openrocket.core.aerodynamics.BarrowmanCalculator barrowman,
				info.openrocket.core.aerodynamics.BarrowmanCalculator.PressureThrustTailoff mode) {
			Object held = barrowman.getPressureThrustTailoffState();
			if (held instanceof TailoffState && ((TailoffState) held).mode == mode) {
				return (TailoffState) held;
			}
			TailoffState state = new TailoffState(mode);
			barrowman.setPressureThrustTailoffState(state);
			return state;
		}

		double[] constants(Object mount, double throat, double exit) {
			for (int i = 0; i < mountKeys.size(); i++) {
				if (mountKeys.get(i) == mount) {
					double[] c = mountConstants.get(i);
					if (c[NozzleTailoff.THROAT] != throat || c[NozzleTailoff.EXIT] != exit) {
						c = model.mountConstants(throat, exit);
						mountConstants.set(i, c);
					}
					return c;
				}
			}
			double[] c = model.mountConstants(throat, exit);
			mountKeys.add(mount);
			mountConstants.add(c);
			return c;
		}
	}

	/**
	 * PATCH (round 2 row 25, C25): NASA SP-8039 (1971), "Solid Rocket Motor Performance
	 * Analysis and Prediction", for the tail-off fade of the pressure-thrust term. Ideal
	 * thrust coefficient eq. (22); separation onset eq. (32), Kalt and Badal,
	 * P_i/P_a = (2/3)(P_a/P_c)^0.2, read in the PHYSICAL sense (separated when the full-flow
	 * exit pressure P_e falls below P_i; the inequality printed under eq. (32) reads
	 * inverted); separated-flow thrust coefficient eqs. (66), (66a), (66b) and (67), p. 70
	 * (PDF 78), transcribed as in the round's reader script calc-k480.mjs:cfTotal (both read
	 * twice from the rendered page). gamma and eta_F are fixed by the switch value.
	 * <p>
	 * Per motor copy: eps = (d_e/d_t)^2, A_t = pi d_t^2 / 4, F = the copy's curve thrust.
	 * <ol>
	 * <li><b>Stand inversion</b> at the stand reference P_ref = 101,325 Pa (the term's own
	 * reference): the closed full-flow form P_c = (F/(eta A_t) + eps P_ref) / C_F,vac first;
	 * only if eq. (32) says that P_c is separated at the stand, a 64-step bisection of
	 * eta P_c A_t C_F,total(P_c/P_ref) = F (monotone in P_c over all 293 shipped nozzles).</li>
	 * <li><b>Exact fall-through:</b> neither stand nor flight separated returns 1.0 with no
	 * further arithmetic, so the main burn is bit-identical to the shipped term.</li>
	 * <li><b>Fraction:</b> f = P_c [C_F,total(P_c/P_h) - C_F,total(P_c/P_ref)] / (eps (P_ref - P_h)),
	 * clamped to [0, 1]. Within 1 Pa of P_ref (a sea-level pad at ignition, where the term
	 * itself is ~0) P_h is taken as P_ref - 1 Pa so the relief's fade stays finite.</li>
	 * <li><b>Closing rule (Eric, Tier 0 row 199 "option a", 15 Dec 2026).</b> Below the stand
	 * choke point, P_c &lt;= P_star = ((gamma+1)/2)^(gamma/(gamma-1)) max(P_ref, P_h) (1.771 P_ref
	 * at gamma 1.2), the nozzle is not choked ON THE STAND: the curve thrust no longer
	 * determines a supersonic chamber state through eqs. (32)-(67), so the stand inversion
	 * has no meaning there. Below the choke thrust F_star = eta P_star A_t C_F,total(P_star / P_ref)
	 * both factors keep the ratio to the curve thrust they had at F_star: f(F) = f(F_star) F / F_star
	 * (and r likewise). WHY ZERO: row 199 requires both plots to be continuous at ignition
	 * and burnout, so both terms must reach zero with the curve; the ramp is the simplest
	 * form that is continuous at F_star and exactly 0 at F = 0. It is NOT physics of the flight
	 * nozzle: in flight at altitude the same chamber is still choked (at 25 kPa the
	 * chamber-to-ambient ratio at F_star is about 7) and would still give some thrust above
	 * the stand's (about 10 to 28 N on a K550W, K250W, K480W or M1500G) when the stand curve
	 * reads zero, so the ramp under-credits that tail (Fable verification, 15 Dec 2026: about
	 * 3 to 4 N s on BALLS-25's K250W). F_star is fixed by gamma, the throat, eps, eta_F and
	 * P_ref; nothing is fitted. SP-8039 alone leaves f ~ 0.2 at the end of a K480W curve,
	 * and a bare f = 0 floor at the choke would leave a step of that size.</li>
	 * <li><b>Base relief, its own flight-state factor r (round 2; Eric, Tier 0 row 202 (a),
	 * 15 Dec 2026: "give the relief its own flight-state factor").</b> The relief credits the
	 * exit area the jet occupies; the curve's stand history does not enter it. r = 1 while
	 * the FLIGHT nozzle flows full at the inverted P_c and the flight ambient (including a
	 * motor separated on the sea-level stand but full at altitude). Once the flight nozzle
	 * separates, r = eps_i / eps, the share of the exit plane inside the separated jet:
	 * SP-8039 Fig. 15 (p. 33, PDF 41) draws the jet leaving the wall at the separation point
	 * eps_i behind an oblique shock and continuing as a core no wider than the wall section
	 * there, with separated, reverse flow and then a "region of negligible velocity" at
	 * about ambient pressure between it and the wall out to the exit; eps_i is where the
	 * isentropic wall pressure equals P_i of eq. (32) (p. 34, PDF 42; section 3.1.3.2.3,
	 * pp. 69-70, PDF 77-78: "the expansion ratio eps_i should then be determined from
	 * one-dimensional, isentropic, inviscid flow relationships"). In flight that annulus
	 * opens onto the base region, so it is charged as base. r is continuous at the flight
	 * onset (eps_i = eps there). Below F_star the same ramp: r(F) = r(F_star) F / F_star. The
	 * flight ambient is the free-stream static pressure, as for the thrust half; in
	 * supersonic flight the nozzle exhausts into the lower-pressure base region (Fable), which
	 * would keep it full longer, but SP-8039 is a static-test correlation and no source in
	 * the library gives a jet-on base pressure for this use, so static is kept and stated.
	 * The R95 arm credits the jet out to eps_0.95 (eq. 66a/66b), an upper bound.</li>
	 * <li><b>eta_F in the increment (round 2, decided, not changed).</b> f is the ratio of the
	 * flight-minus-stand increment to the full-flow increment A_e (P_ref - P_h), both from the
	 * same C_F model at the same P_c. If eta_F multiplies the whole thrust (the model the stand
	 * inversion uses), it multiplies numerator and denominator and cancels; the shipped term
	 * carries no eta, and f = 1 exactly under full flow keeps the main burn bit-identical.
	 * Applying eta_F to the separation benefit only (Fable's form, f' = 1 - eta_F (1 - f))
	 * would remove eta_F times as much (about 4 % less at 0.96); it mixes an eta-free
	 * full-flow increment with an eta-scaled benefit, which neither the lumped nor a
	 * momentum-only efficiency model gives, so it is reported as a size, not built.</li>
	 * <li><b>eps &lt;= 1 + 1e-9</b> (no diverging section: AeroTech G69N): f = r = 1.</li>
	 * <li><b>CUT</b> (the bracket): f = r = 0 below F_star or whenever the flight is separated at
	 * the inverted P_c, else 1.</li>
	 * <li><b>SEP_LINEAR (round 3, candidate B of PREREG2, 15 Dec 2026; psi finite).</b> No eq. (32)
	 * onset, no separated-flow correlation for the factors, no closing ramp: f = min(1, F / F_sep,stand)
	 * and r = min(1, F / F_sep,flight), F the copy's curve thrust. F_sep,stand is the stand thrust
	 * eta P_c A_t C_F,total(P_c / P_ref) (this class's own stand model, the one fade() inverts) at the
	 * chamber pressure where the isentropic full-flow exit pressure q P_c equals psi P_ref;
	 * F_sep,flight the same stand thrust at q P_c = psi P_h, so the flight nozzle is taken to
	 * separate when P_e &lt; psi P_h. psi is the Summerfield criterion (P_sep about 0.4 P_a, 0.40
	 * for SEP_LINEAR; 0.30 and 0.50 are sensitivity arms), a literature value, not fitted. Both
	 * factors are exactly 1 at F &gt;= F_sep (bit-identical main burn), continuous at F_sep, linear
	 * below it and exactly 0 at F = 0, so the closing is the factor itself. If F_sep is not
	 * positive and finite (the stand model gives no positive thrust at that chamber pressure, e.g.
	 * a near-vacuum flight ambient or an eps close to 1) the factor is 1: every burning F &gt; 0 is
	 * then above the separation chamber pressure. eps &lt;= 1 and missing throats as SP8039.
	 * F_sep,stand is a per-mount constant; F_sep,flight is evaluated per call. Where the
	 * separation chamber pressure lies below the stand choke point, the stand thrust there is the
	 * stand model extrapolated (stated, not corrected).</li>
	 * </ol>
	 * Mach from area ratio: Newton with a fixed 40 iterations from the large-Mach asymptote
	 * (eps is increasing and convex for M &gt; 1, so the iterates fall monotonically onto the
	 * root). Only Math.pow and Math.sqrt; no allocation per evaluation. Below P_c/P_a = 10 the
	 * correlation is extrapolated beyond SP-8039's plotted range (Fig. 14); the primary source
	 * (Kalt and Badal 1965, SP-8039 ref. 96) is not in the library, and hobby-nozzle validity
	 * is unmeasured.
	 */
	public static final class NozzleTailoff {
		/** The stand reference; equal to RK4SimulationStepper.PRESSURE_THRUST_REFERENCE_PRESSURE. */
		public static final double P_REF = 101325.0;
		public static final int FULL = 0;
		public static final int FLIGHT_SEPARATED = 1;
		public static final int STAND_SEPARATED = 2;
		public static final int CLOSING = 3;
		public static final int EPS_AT_MOST_ONE = 4;
		static final int THROAT = 0;
		static final int EXIT = 1;
		static final int EPS = 2;
		static final int AT = 3;
		static final int Q = 4;
		static final int CFVAC = 5;
		/** Round 3: the stand separation thrust F_sep,stand of SEP_LINEAR (NaN for the other arms). */
		static final int FSEP_STAND = 6;
		private static final int NEWTON_STEPS = 40;
		private static final int BISECTIONS = 64;

		private final double eta;
		private final boolean cut;
		private final boolean reliefUpperBound;
		private final double b;
		private final double a;
		private final double k;
		private final double gm1g;
		private final double pressureExponent;
		private final double momentumScale;
		private final double throatPressureRatio;
		private final double chokeRatio;
		/** Round 3: the SEP_LINEAR separation pressure ratio psi; NaN for the SP-8039 and CUT arms. */
		private final double sepPsi;

		/** Why the last {@link #fade} returned what it did: FULL ... EPS_AT_MOST_ONE. */
		public int lastReason;
		/** Whether the last {@link #fade} clamped f into [0, 1] (or replaced a non-finite f). */
		public boolean lastClamped;
		/** The last stand-inverted chamber pressure (Pa); NaN in the closing ramp and for eps &lt;= 1. */
		public double lastChamberPressure = Double.NaN;
		/**
		 * Round 2: the base relief's own flight-state factor r in [0, 1] from the last
		 * {@link #fade} (1 while the flight nozzle flows full; eps_i/eps once it separates; the
		 * closing ramp below F_star; f itself for CUT).
		 */
		public double lastRelief = 1.0;
		/** Round 3 (SEP_LINEAR): the last F_sep,stand and F_sep,flight (N); NaN for the other arms. */
		public double lastSepThrustStand = Double.NaN;
		public double lastSepThrustFlight = Double.NaN;

		public NozzleTailoff(double gamma, double eta, boolean cut) {
			this(gamma, eta, cut, false);
		}

		public NozzleTailoff(double gamma, double eta, boolean cut, boolean reliefUpperBound) {
			this(gamma, eta, cut, reliefUpperBound, Double.NaN);
		}

		public NozzleTailoff(double gamma, double eta, boolean cut, boolean reliefUpperBound, double sepPsi) {
			this.sepPsi = sepPsi;
			this.eta = eta;
			this.cut = cut;
			this.reliefUpperBound = reliefUpperBound;
			this.b = (gamma - 1.0) / 2.0;
			this.a = 2.0 / (gamma + 1.0);
			this.k = (gamma + 1.0) / (2.0 * (gamma - 1.0));
			this.gm1g = (gamma - 1.0) / gamma;
			this.pressureExponent = -gamma / (gamma - 1.0);
			this.momentumScale = Math.sqrt((2.0 * gamma * gamma / (gamma - 1.0))
					* Math.pow(a, (gamma + 1.0) / (gamma - 1.0)));
			this.throatPressureRatio = Math.pow(1.0 + b, pressureExponent);
			this.chokeRatio = Math.pow((gamma + 1.0) / 2.0, gamma / (gamma - 1.0));
		}

		/** ((gamma+1)/2)^(gamma/(gamma-1)): 1.771 at gamma 1.2. */
		public double chokeRatio() {
			return chokeRatio;
		}

		private double areaRatio(double mach) {
			return (1.0 / mach) * Math.pow(a * (1.0 + b * mach * mach), k);
		}

		/** Supersonic Mach for an area ratio eps &gt; 1 (fixed-count Newton). */
		public double machFromAreaRatio(double eps) {
			double mach = Math.pow(eps / Math.pow(a * b, k), 1.0 / (2.0 * k - 1.0));
			for (int i = 0; i < NEWTON_STEPS; i++) {
				double e = areaRatio(mach);
				double slope = e * (-1.0 / mach + 2.0 * k * b * mach / (1.0 + b * mach * mach));
				if (!(slope > 0.0)) {
					break;
				}
				mach -= (e - eps) / slope;
			}
			return mach;
		}

		private double momentum(double q) {
			return momentumScale * Math.sqrt(1.0 - Math.pow(q, gm1g));
		}

		/** {throat, exit, eps, A_t, P_e/P_c at full flow, C_F,vac}. */
		public double[] mountConstants(double throat, double exit) {
			double ratio = exit / throat;
			double eps = ratio * ratio;
			double[] c = new double[7];
			c[THROAT] = throat;
			c[EXIT] = exit;
			c[EPS] = eps;
			c[AT] = Math.PI * MathUtil.pow2(throat / 2.0);
			if (eps > 1.0 + 1e-9) {
				double mach = machFromAreaRatio(eps);
				double q = Math.pow(1.0 + b * mach * mach, pressureExponent);
				c[Q] = q;
				c[CFVAC] = momentum(q) + q * eps;
			} else {
				c[Q] = Double.NaN;
				c[CFVAC] = Double.NaN;
			}
			c[FSEP_STAND] = Double.isNaN(sepPsi) || !(eps > 1.0 + 1e-9) ? Double.NaN : separationThrust(c, P_REF);
			return c;
		}

		/** Eq. (32), physical sense: separated when the full-flow exit pressure is below P_i. */
		public boolean separated(double[] c, double chamberToAmbient) {
			return c[Q] * chamberToAmbient < (2.0 / 3.0) * Math.pow(1.0 / chamberToAmbient, 0.2);
		}

		/** Onset P_e/P_a, where eq. (32) and full flow meet: q (2/(3q))^(1/1.2). */
		public double onsetExitToAmbient(double[] c) {
			return c[Q] * Math.pow(2.0 / (3.0 * c[Q]), 1.0 / 1.2);
		}

		/**
		 * Round 2: the share of the exit plane the jet fills at x = P_c / P_a (flight ambient):
		 * 1 at full flow (eq. 32 not met), else eps_i / eps, eps_i the isentropic area ratio at
		 * P_i (SP-8039 Fig. 15, eq. 32, section 3.1.3.2.3); 1/eps if P_i lies above the
		 * throat pressure. The R95 arm uses eps_0.95 / eps (eqs. 66a/66b), capped at 1.
		 */
		public double filledShare(double[] c, double x) {
			double piOverPa = (2.0 / 3.0) * Math.pow(1.0 / x, 0.2);
			double eps = c[EPS];
			if (!(c[Q] * x < piOverPa)) {
				return 1.0;
			}
			double qi = piOverPa / x;
			double ei;
			if (qi >= throatPressureRatio) {
				ei = 1.0;
			} else {
				double mi = Math.sqrt((Math.pow(qi, -gm1g) - 1.0) * 2.0 / (2.0 * b));
				ei = areaRatio(mi);
			}
			if (reliefUpperBound) {
				double d = ei <= eps / 1.604 + 0.377 ? (ei - 1.0) / 2.4 : (eps - ei) / 1.45;
				ei = Math.min(eps, ei + d);
			}
			return ei / eps;
		}

		/** Eq. (22) at full flow, or eqs. (66)-(67) when separated; x = P_c / P_a. */
		public double thrustCoefficient(double[] c, double x) {
			double piOverPa = (2.0 / 3.0) * Math.pow(1.0 / x, 0.2);
			double eps = c[EPS];
			if (!(c[Q] * x < piOverPa)) {
				return c[CFVAC] - eps / x;
			}
			double qi = piOverPa / x;
			double ei;
			double upstream;
			if (qi >= throatPressureRatio) {
				// Separation cannot sit upstream of the throat (reachable only below P_c/P_a 1.15,
				// under the closing point).
				ei = 1.0;
				upstream = momentum(throatPressureRatio) + throatPressureRatio;
			} else {
				double mi = Math.sqrt((Math.pow(qi, -gm1g) - 1.0) * 2.0 / (2.0 * b));
				ei = areaRatio(mi);
				upstream = momentum(qi) + qi * ei;
			}
			double d = ei <= eps / 1.604 + 0.377 ? (ei - 1.0) / 2.4 : (eps - ei) / 1.45;
			double e95 = ei + d;
			return upstream + 0.55 * ((piOverPa + 0.95) / x) * d + 0.975 * (1.0 / x) * (eps - e95) - eps / x;
		}

		private double standThrust(double[] c, double chamber) {
			return eta * chamber * c[AT] * thrustCoefficient(c, chamber / P_REF);
		}

		/**
		 * Round 3 (SEP_LINEAR): the stand thrust at the chamber pressure whose isentropic full-flow
		 * exit pressure is psi times the given ambient, P_c = psi P_a / q.
		 */
		public double separationThrust(double[] c, double ambient) {
			return standThrust(c, sepPsi * ambient / c[Q]);
		}

		/** Round 3 (SEP_LINEAR): min(1, F / F_sep); 1 when F_sep is not positive and finite. */
		private static double linearFactor(double thrust, double sepThrust) {
			if (!(sepThrust > 0.0 && sepThrust < Double.POSITIVE_INFINITY) || thrust >= sepThrust) {
				return 1.0;
			}
			return thrust > 0.0 ? thrust / sepThrust : 0.0;
		}

		/** f at a known chamber pressure (no clamp). */
		public double fraction(double[] c, double chamber, double ambient) {
			double flight = ambient;
			double deficit = P_REF - ambient;
			if (Math.abs(deficit) < 1.0) {
				flight = P_REF - 1.0;
				deficit = 1.0;
			}
			if (!separated(c, chamber / P_REF) && !separated(c, chamber / flight)) {
				return 1.0;
			}
			return chamber * (thrustCoefficient(c, chamber / flight) - thrustCoefficient(c, chamber / P_REF))
					/ (c[EPS] * deficit);
		}

		private double clamp(double f) {
			if (f >= 0.0 && f <= 1.0) {
				return f;
			}
			lastClamped = true;
			if (f > 1.0) return 1.0;
			if (f < 0.0) return 0.0;
			return 1.0;
		}

		/**
		 * The fade f in [0, 1] for one motor copy.
		 *
		 * @param c       {@link #mountConstants}
		 * @param thrust  the copy's curve (stand) thrust, N, &gt; 0
		 * @param ambient the flight ambient pressure, Pa
		 */
		public double fade(double[] c, double thrust, double ambient) {
			lastClamped = false;
			lastChamberPressure = Double.NaN;
			lastRelief = 1.0;
			lastSepThrustStand = Double.NaN;
			lastSepThrustFlight = Double.NaN;
			if (!(c[EPS] > 1.0 + 1e-9)) {
				lastReason = EPS_AT_MOST_ONE;
				return 1.0;
			}
			if (!Double.isNaN(sepPsi)) {
				return sepLinearFade(c, thrust, ambient);
			}
			if (!(ambient > 0.0) || !(thrust > 0.0)) {
				lastReason = FULL;
				return 1.0;
			}
			double full = (thrust / (eta * c[AT]) + c[EPS] * P_REF) / c[CFVAC];
			double chokePressure = chokeRatio * Math.max(P_REF, ambient);
			if (full > chokePressure && !separated(c, full / P_REF)) {
				lastChamberPressure = full;
				if (!separated(c, full / ambient)) {
					lastReason = FULL;
					return 1.0;
				}
				lastReason = FLIGHT_SEPARATED;
				if (cut) {
					lastRelief = 0.0;
					return 0.0;
				}
				lastRelief = filledShare(c, full / ambient);
				return clamp(fraction(c, full, ambient));
			}
			double chokeThrust = standThrust(c, chokePressure);
			if (thrust <= chokeThrust) {
				lastReason = CLOSING;
				if (cut) {
					lastRelief = 0.0;
					return 0.0;
				}
				double ramp = thrust / chokeThrust;
				lastRelief = filledShare(c, chokePressure / ambient) * ramp;
				return clamp(fraction(c, chokePressure, ambient)) * ramp;
			}
			double lo = chokePressure;
			double hi = Math.max(full, chokePressure);
			for (int i = 0; i < 60 && standThrust(c, hi) < thrust; i++) {
				hi *= 2.0;
			}
			for (int i = 0; i < BISECTIONS; i++) {
				double mid = 0.5 * (lo + hi);
				if (standThrust(c, mid) < thrust) {
					lo = mid;
				} else {
					hi = mid;
				}
			}
			double chamber = 0.5 * (lo + hi);
			lastChamberPressure = chamber;
			lastReason = STAND_SEPARATED;
			if (cut) {
				double hard = separated(c, chamber / ambient) ? 0.0 : 1.0;
				lastRelief = hard;
				return hard;
			}
			// Stand separated: f carries the stand's separation benefit; r reads the flight state
			// only (1 while the flight nozzle flows full at this P_c).
			lastRelief = filledShare(c, chamber / ambient);
			return clamp(fraction(c, chamber, ambient));
		}

		/**
		 * Round 3 (SEP_LINEAR, candidate B): f = min(1, F / F_sep,stand), r = min(1, F / F_sep,flight).
		 * Reason: STAND_SEPARATED when f &lt; 1, FLIGHT_SEPARATED when only r &lt; 1 (a pad above
		 * P_ref), FULL otherwise. A non-positive ambient gives F_sep,flight 0, so r = 1.
		 */
		private double sepLinearFade(double[] c, double thrust, double ambient) {
			double stand = c[FSEP_STAND];
			double flight = ambient > 0.0 ? separationThrust(c, ambient) : 0.0;
			lastSepThrustStand = stand;
			lastSepThrustFlight = flight;
			double f = linearFactor(thrust, stand);
			lastRelief = linearFactor(thrust, flight);
			lastReason = f != 1.0 ? STAND_SEPARATED : lastRelief != 1.0 ? FLIGHT_SEPARATED : FULL;
			return f;
		}
	}

	/**
	 * Compute the atmospheric conditions, allowing listeners to override.
	 * 
	 * @param status	the simulation status
	 * @return			the atmospheric conditions to use
	 * @throws SimulationException	if a listener throws SimulationException
	 */
	protected AtmosphericConditions modelAtmosphericConditions(SimulationStatus status) throws SimulationException {
		AtmosphericConditions conditions;

		// Call pre-listener
		conditions = SimulationListenerHelper.firePreAtmosphericModel(status);
		if (conditions != null) {
			return conditions;
		}

		// Compute conditions
		double altitude = status.getRocketPosition().z + status.getSimulationConditions().getLaunchSite().getAltitude();
		conditions = status.getSimulationConditions().getAtmosphericModel().getConditions(altitude);
		
		// Call post-listener
		conditions = SimulationListenerHelper.firePostAtmosphericModel(status, conditions);

		checkNaN(conditions.getPressure(), "conditions.getPressure()");
		checkNaN(conditions.getTemperature(), "conditions.getTemperature()");

		return conditions;
	}

	/**
	 * Compute the wind to use, allowing listeners to override.
	 * 
	 * @param status	the simulation status
	 * @return			the wind conditions to use
	 * @throws SimulationException	if a listener throws SimulationException
	 */
	protected Coordinate modelWindVelocity(SimulationStatus status) throws SimulationException {
		Coordinate wind;

		// Call pre-listener
		wind = SimulationListenerHelper.firePreWindModel(status);
		if (wind != null) {
			return wind;
		}

		// Compute conditions
		double altitudeAGL = status.getRocketPosition().z;
		double altitudeMSL = altitudeAGL + status.getSimulationConditions().getLaunchSite().getAltitude();
		wind = status.getSimulationConditions().getWindModel().getWindVelocity(status.getSimulationTime(), altitudeMSL, altitudeAGL);

		// Call post-listener
		wind = SimulationListenerHelper.firePostWindModel(status, wind);

		checkNaN(wind, "wind");

		return wind;
	}

	/**
	 * Compute the gravity to use, allowing listeners to override.
	 * 
	 * @param status	the simulation status
	 * @return			the gravitational acceleration to use
	 * @throws SimulationException	if a listener throws SimulationException
	 */
	protected double modelGravity(SimulationStatus status) throws SimulationException {
		double gravity;

		// Call pre-listener
		gravity = SimulationListenerHelper.firePreGravityModel(status);
		if (!Double.isNaN(gravity)) {
			return gravity;
		}

		// Compute conditions
		gravity = status.getSimulationConditions().getGravityModel().getGravity(status.getRocketWorldPosition());

		// Call post-listener
		gravity = SimulationListenerHelper.firePostGravityModel(status, gravity);

		checkNaN(gravity, "gravity");

		return gravity;
	}

	/**
	 * Compute the mass data to use, allowing listeners to override.
	 * 
	 * @param status	the simulation status
	 * @return			the mass data to use
	 * @throws SimulationException	if a listener throws SimulationException
	 */
	protected RigidBody calculateStructureMass(SimulationStatus status) throws SimulationException {
		RigidBody structureMass;

		// Call pre-listener
		structureMass = SimulationListenerHelper.firePreMassCalculation(status);
		if (structureMass != null) {
			return structureMass;
		}

		structureMass = MassCalculator.calculateStructure(status.getConfiguration());

		// Call post-listener
		structureMass = SimulationListenerHelper.firePostMassCalculation(status, structureMass);

		checkNaN(structureMass.getCenterOfMass(), "structureMass.getCenterOfMass()");
		checkNaN(structureMass.getLongitudinalInertia(), "structureMass.getLongitudinalInertia()");
		checkNaN(structureMass.getRotationalInertia(), "structureMass.getRotationalInertia()");

		return structureMass;
	}

	protected RigidBody calculateMotorMass(SimulationStatus status) throws SimulationException {
		RigidBody motorMass;

		// Call pre-listener
		motorMass = SimulationListenerHelper.firePreMassCalculation(status);
		if (motorMass != null) {
			return motorMass;
		}

		motorMass = MassCalculator.calculateMotor(status);

				
		// Call post-listener
		motorMass = SimulationListenerHelper.firePostMassCalculation(status, motorMass);

		checkNaN(motorMass.getCenterOfMass(), "motorMass.getCenterOfMass()");
		checkNaN(motorMass.getLongitudinalInertia(), "motorMass.getLongitudinalInertia()");
		checkNaN(motorMass.getRotationalInertia(), "motorMass.getRotationalInertia()");

		return motorMass;
	}

	/**
	 * Check that the provided value is not NaN.
	 * 
	 * @param d					the double value to check.
	 * @throws BugException		if the value is NaN.
	 */
	protected void checkNaN(double d, String var) {
		if (Double.isNaN(d)) {
			throw new BugException("Simulation resulted in not-a-number (NaN) value for " + var + ", please report a bug.");
		}
	}
	
	/**
	 * Check that the provided coordinate is not NaN.
	 * 
	 * @param c					the coordinate value to check.
	 * @throws BugException		if the value is NaN.
	 */
	protected void checkNaN(Coordinate c, String var) {
		if (c.isNaN()) {
			throw new BugException("Simulation resulted in not-a-number (NaN) value for " + var + ", please report a bug, c=" + c);
		}
	}
	
	
	/**
	 * Check that the provided quaternion is not NaN.
	 * 
	 * @param q					the quaternion value to check.
	 * @throws BugException		if the value is NaN.
	 */
	protected void checkNaN(Quaternion q, String var) {
		if (q.isNaN()) {
			throw new BugException("Simulation resulted in not-a-number (NaN) value for " + var + ", please report a bug, q=" + q);
		}
	}

	/**
	 * Set status and store to values consistent with sitting on the ground
	 *
	 */
	protected void landedValues(SimulationStatus status, DataStore store) throws SimulationException {
		store.timeStep = Double.NaN;

		// get flight conditions
		calculateFlightConditions(status, store);
		FlightConditions flightConditions = store.flightConditions;
		flightConditions.setAOA(Double.NaN);
		flightConditions.setRollRate(0);
		flightConditions.setPitchRate(0);
		flightConditions.setYawRate(0);
		store.bodyPitchRate = 0;
		store.bodyYawRate = 0;
		
		// note most of our forces don't end up getting set, so they're all NaN.
		AerodynamicForces forces = new AerodynamicForces();
		forces.setCD(Double.NaN);
		forces.setCDaxial(Double.NaN);
		forces.setFrictionCD(Double.NaN);
		forces.setPressureCD(Double.NaN);
		forces.setBaseCD(Double.NaN);
		store.forces = forces;

		RigidBody structureMassData = calculateStructureMass(status);
		store.motorMass = calculateMotorMass(status);
		store.rocketMass = structureMassData.add( store.motorMass );
		store.gravity = modelGravity(status);
		store.thrustForce = 0.0;
		store.dragForce = 0.0;
		store.coriolisAcceleration = Coordinate.ZERO;
		
		store.accelerationData = new AccelerationData(Coordinate.ZERO, Coordinate.ZERO, null, null,
													  new Quaternion());

		status.setRocketPosition(new Coordinate(status.getRocketPosition().x, status.getRocketPosition().y, 0));
		status.setRocketVelocity(Coordinate.ZERO);
	}
		
	/*
	 * The DataStore holds calculated data to be used in computing a simulation step.
	 * It is saved to the FlightDataBranch at the beginning of the time step, and one
	 * extra time following the final simulation step so we have a full set of data for
	 * the final step.

	 * Note that it's a little shady to save this data only at the start of an RK4SimulationStepper
	 * step, since the contents change over the course of a step.
	 */
	protected static class DataStore {
		double pressureThrust;
		double baseReliefDrag;
		boolean nozzleTermsEvaluated;
	
		public double timeStep = Double.NaN;
		
		public AccelerationData accelerationData;
		
		public FlightConditions flightConditions;
		
		public RigidBody rocketMass;
		
		public RigidBody motorMass;
		
		public Coordinate coriolisAcceleration;

		public Coordinate launchRodDirection = null;
		
		// set by calculateFlightConditions and calculateAcceleration:
		public AerodynamicForces forces;
		public Coordinate windVelocity = new Coordinate(Double.NaN, Double.NaN, Double.NaN);
		public double gravity = Double.NaN;
		public double thrustForce = Double.NaN;
		public double dragForce = Double.NaN;
		public double lateralPitchRate = Double.NaN;
		// PATCH (RATE-FLIP-1): recorded only; no force or time step reads them.
		public double bodyPitchRate = Double.NaN;
		public double bodyYawRate = Double.NaN;
		
		public Rotation2D thetaRotation;

		void storeData(SimulationStatus status) {
		
			FlightDataBranch dataBranch = status.getFlightDataBranch();

			dataBranch.setValue(FlightDataType.TYPE_THRUST_FORCE, thrustForce);
			dataBranch.setValue(FlightDataType.TYPE_GRAVITY, gravity);
			dataBranch.setValue(FlightDataType.TYPE_DRAG_FORCE, dragForce);
		
			dataBranch.setValue(FlightDataType.TYPE_WIND_VELOCITY, windVelocity.length());
			dataBranch.setValue(FlightDataType.TYPE_WIND_DIRECTION, getWindDirection(windVelocity));
			dataBranch.setValue(FlightDataType.TYPE_TIME_STEP, timeStep);
			
			if (null != coriolisAcceleration) {
				dataBranch.setValue(FlightDataType.TYPE_CORIOLIS_ACCELERATION, coriolisAcceleration.length());
			}
			
			if (null != accelerationData) {
				dataBranch.setValue(FlightDataType.TYPE_ACCELERATION_XY,
									MathUtil.hypot(accelerationData.getLinearAccelerationWC().x, accelerationData.getLinearAccelerationWC().y));
				
				dataBranch.setValue(FlightDataType.TYPE_ACCELERATION_TOTAL, accelerationData.getLinearAccelerationWC().length());
				dataBranch.setValue(FlightDataType.TYPE_ACCELERATION_Z, accelerationData.getLinearAccelerationWC().z);
			}
			
			if (null != rocketMass) {
				double weight = rocketMass.getMass() * gravity;
				dataBranch.setValue(FlightDataType.TYPE_THRUST_WEIGHT_RATIO, thrustForce / weight);
				dataBranch.setValue(FlightDataType.TYPE_CG_LOCATION, rocketMass.getCM().x);
				dataBranch.setValue(FlightDataType.TYPE_MASS, rocketMass.getMass());
				dataBranch.setValue(FlightDataType.TYPE_LONGITUDINAL_INERTIA, rocketMass.getLongitudinalInertia());
				dataBranch.setValue(FlightDataType.TYPE_ROTATIONAL_INERTIA, rocketMass.getRotationalInertia());
			}
			
			if (null != motorMass) {
				dataBranch.setValue(FlightDataType.TYPE_MOTOR_MASS, motorMass.getMass());
			}
			
			if (null != flightConditions) {
				double Re = (flightConditions.getVelocity() *
							 status.getConfiguration().getLengthAerodynamic() /
							 flightConditions.getAtmosphericConditions().getKinematicViscosity());
				dataBranch.setValue(FlightDataType.TYPE_REYNOLDS_NUMBER, Re);
				dataBranch.setValue(FlightDataType.TYPE_MACH_NUMBER, flightConditions.getMach());
				dataBranch.setValue(FlightDataType.TYPE_REFERENCE_LENGTH, flightConditions.getRefLength());
				dataBranch.setValue(FlightDataType.TYPE_REFERENCE_AREA, flightConditions.getRefArea());
				
				// PATCH (RATE-FLIP-1, see patches/LEDGER.md): 24.12 records the rates in the
				// airflow plane, whose axes turn over whenever the lateral airflow reverses.
				// Record the body-frame rates. The descent steppers blank the conditions'
				// rates with NaN after computing them; keep those rows blank.
				dataBranch.setValue(FlightDataType.TYPE_PITCH_RATE,
						Double.isNaN(flightConditions.getPitchRate()) ? Double.NaN : bodyPitchRate);
				dataBranch.setValue(FlightDataType.TYPE_YAW_RATE,
						Double.isNaN(flightConditions.getYawRate()) ? Double.NaN : bodyYawRate);
				dataBranch.setValue(FlightDataType.TYPE_ROLL_RATE, flightConditions.getRollRate());
				
				dataBranch.setValue(FlightDataType.TYPE_AOA, flightConditions.getAOA());
				dataBranch.setValue(FlightDataType.TYPE_AIR_TEMPERATURE,
									flightConditions.getAtmosphericConditions().getTemperature());
				dataBranch.setValue(FlightDataType.TYPE_AIR_PRESSURE,
									flightConditions.getAtmosphericConditions().getPressure());
				dataBranch.setValue(FlightDataType.TYPE_AIR_DENSITY,
						flightConditions.getAtmosphericConditions().getDensity());
				dataBranch.setValue(FlightDataType.TYPE_SPEED_OF_SOUND,
									flightConditions.getAtmosphericConditions().getMachSpeed());
			}

			// PATCH (OR #3002 prerequisite for #3183, see patches/LEDGER.md): record
			// the pitch natural frequency from THIS store's own k1 conditions, mass
			// and forces (the same row as the recorded AOA, CP and density).
			dataBranch.setValue(FlightDataType.TYPE_NATURAL_FREQUENCY,
					computeNaturalFrequency(status));
			// PATCH (N052 part 2, OR #3002, see patches/LEDGER.md): the SIGNED
			// corrective moment coefficient from the same row's inputs.
			dataBranch.setValue(FlightDataType.TYPE_CORRECTIVE_MOMENT_COEFF,
					computeCorrectiveMomentCoefficient(status));

			if (null != forces) {
				dataBranch.setValue(FlightDataType.TYPE_DRAG_COEFF, forces.getCD());
				dataBranch.setValue(FlightDataType.TYPE_AXIAL_DRAG_COEFF, forces.getCDaxial());
				dataBranch.setValue(FlightDataType.TYPE_FRICTION_DRAG_COEFF, forces.getFrictionCD());
				dataBranch.setValue(FlightDataType.TYPE_PRESSURE_DRAG_COEFF, forces.getPressureCD());
				dataBranch.setValue(FlightDataType.TYPE_BASE_DRAG_COEFF, forces.getBaseCD());
			}
			
			if (status.isLaunchRodCleared() && null != forces) {
				if (null != forces.getCP()) {
					dataBranch.setValue(FlightDataType.TYPE_CP_LOCATION, forces.getCP().x);
					// PATCH (N052 part 2, see patches/LEDGER.md): the normal-force
					// slope CNa (per rad) is the reported CP's weight.
					dataBranch.setValue(FlightDataType.TYPE_NORMAL_FORCE_SLOPE, forces.getCP().weight);
				}
				dataBranch.setValue(FlightDataType.TYPE_NORMAL_FORCE_COEFF, forces.getCN());
				dataBranch.setValue(FlightDataType.TYPE_SIDE_FORCE_COEFF, forces.getCside());
				dataBranch.setValue(FlightDataType.TYPE_ROLL_MOMENT_COEFF, forces.getCroll());
				dataBranch.setValue(FlightDataType.TYPE_ROLL_FORCING_COEFF, forces.getCrollForce());
				dataBranch.setValue(FlightDataType.TYPE_ROLL_DAMPING_COEFF, forces.getCrollDamp());
				dataBranch.setValue(FlightDataType.TYPE_PITCH_DAMPING_MOMENT_COEFF,	forces.getPitchDampingMoment());
				
				if (null != rocketMass && null != flightConditions) {
					if (null != forces.getCP()) {
						dataBranch.setValue(FlightDataType.TYPE_STABILITY,
											(forces.getCP().x - rocketMass.getCM().x) / flightConditions.getRefLength());
					}
					dataBranch.setValue(FlightDataType.TYPE_PITCH_MOMENT_COEFF,
										forces.getCm() - forces.getCN() * rocketMass.getCM().x / flightConditions.getRefLength());
					dataBranch.setValue(FlightDataType.TYPE_YAW_MOMENT_COEFF,
										forces.getCyaw() - forces.getCside() * rocketMass.getCM().x / flightConditions.getRefLength());
				}
			}
		}

		/**
		 * PATCH (OR #3002 prerequisite for #3183, see patches/LEDGER.md).
		 * Pitch natural frequency, ANGULAR, in rad/s:
		 * omega_n = sqrt(q * A_ref * CNa * (xCP - xCG) / I_long), q = rho v^2 / 2.
		 * CNa is the reported CP's weight (per radian); I_long is the
		 * longitudinal (pitch/yaw) inertia in kg m^2, NOT the roll inertia.
		 * Above the force-consistent CP threshold this is upstream's stiffness
		 * PROXY fed with the force-consistent CP, not a tangent stiffness.
		 * Upstream's damping diagnostics are deliberately not ported.
		 *
		 * @return 0 on the launch guide (and for neutral stiffness); NaN for
		 *         negative stiffness, missing data, or any non-finite input.
		 */
		private double computeNaturalFrequency(SimulationStatus status) {
			if (!status.isLaunchRodCleared())
				return 0.0;
			if (flightConditions == null || rocketMass == null || forces == null)
				return Double.NaN;
			Coordinate cp = forces.getCP();
			if (cp == null || !Double.isFinite(flightConditions.getAOA()))
				return Double.NaN;
			double rho = flightConditions.getAtmosphericConditions().getDensity();
			double v = flightConditions.getVelocity();
			double area = flightConditions.getRefArea();
			double cg = rocketMass.getCM().x;
			double inertia = rocketMass.getLongitudinalInertia();
			if (!Double.isFinite(rho) || rho < 0 || !Double.isFinite(v) || v < 0
					|| !Double.isFinite(area) || area <= 0 || !Double.isFinite(cg)
					|| !Double.isFinite(cp.x) || !Double.isFinite(cp.weight)
					|| !Double.isFinite(inertia) || inertia <= 0)
				return Double.NaN;
			double stiffness = 0.5 * rho * MathUtil.pow2(v) * area * cp.weight * (cp.x - cg);
			double ratio = stiffness / inertia;
			return (Double.isFinite(ratio) && ratio >= 0) ? Math.sqrt(ratio) : Double.NaN;
		}

		/**
		 * PATCH (N052 part 2, OR #3002's computeCorrectiveMomentCoefficient, see
		 * patches/LEDGER.md). The SIGNED corrective moment coefficient, a moment per
		 * radian of angle of attack (N m / rad):
		 * Ccm = q * A_ref * CNa * (xCP - xCG), q = rho v^2 / 2 - the same stiffness,
		 * from the same inputs and guards, that computeNaturalFrequency divides by the
		 * longitudinal inertia. Positive when the reported CP is aft of the CG.
		 * Deliberately a separate copy so the recorded natural frequency's arithmetic
		 * is untouched.
		 *
		 * @return 0 on the launch guide (upstream's convention, as for the natural
		 *         frequency); NaN for missing data or any non-finite input; otherwise
		 *         the signed value, negative when the CP is ahead of the CG.
		 */
		private double computeCorrectiveMomentCoefficient(SimulationStatus status) {
			if (!status.isLaunchRodCleared())
				return 0.0;
			if (flightConditions == null || rocketMass == null || forces == null)
				return Double.NaN;
			Coordinate cp = forces.getCP();
			if (cp == null || !Double.isFinite(flightConditions.getAOA()))
				return Double.NaN;
			double rho = flightConditions.getAtmosphericConditions().getDensity();
			double v = flightConditions.getVelocity();
			double area = flightConditions.getRefArea();
			double cg = rocketMass.getCM().x;
			if (!Double.isFinite(rho) || rho < 0 || !Double.isFinite(v) || v < 0
					|| !Double.isFinite(area) || area <= 0 || !Double.isFinite(cg)
					|| !Double.isFinite(cp.x) || !Double.isFinite(cp.weight))
				return Double.NaN;
			double moment = 0.5 * rho * MathUtil.pow2(v) * area * cp.weight * (cp.x - cg);
			return Double.isFinite(moment) ? moment : Double.NaN;
		}

		/**
		 * Calculate the wind direction in the horizontal (X-Y) plane
		 * @param windVector The wind vector as a Coordinate object
		 * @return The angle in radians, where 0 is North, Pi/2 is East, etc.
		 */
		private static double getWindDirection(Coordinate windVector) {
			// Math.atan2(y, x) returns the angle in radians measured counterclockwise from the positive x-axis
			// But we want the angle clockwise from North (positive y-axis)
			double angle = Math.atan2(windVector.x, windVector.y);
			return MathUtil.reduce2Pi(angle);
		}
	}
}
