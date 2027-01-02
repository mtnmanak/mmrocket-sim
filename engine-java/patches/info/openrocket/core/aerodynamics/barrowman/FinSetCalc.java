package info.openrocket.core.aerodynamics.barrowman;

import static java.lang.Math.pow;
import static info.openrocket.core.util.MathUtil.pow2;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.IdentityHashMap;
import java.util.List;

import info.openrocket.core.aerodynamics.AerodynamicForces;
import info.openrocket.core.aerodynamics.FlightConditions;
import info.openrocket.core.logging.Warning;
import info.openrocket.core.logging.WarningSet;
import info.openrocket.core.rocketcomponent.FinSet;
import info.openrocket.core.rocketcomponent.RocketComponent;
import info.openrocket.core.util.BugException;
import info.openrocket.core.util.Coordinate;
import info.openrocket.core.util.LinearInterpolator;
import info.openrocket.core.util.MathUtil;
import info.openrocket.core.util.PolyInterpolator;
import info.openrocket.core.util.Transformation;

public class FinSetCalc extends RocketComponentCalc {
	
	/** considers the stall angle as 20 degrees*/
	private static final double STALL_ANGLE = (20 * Math.PI / 180);
	
	/** Number of divisions in the fin chords. */
	protected static final int DIVISIONS = 48;
	
	protected double macLength = Double.NaN; // MAC length
	protected double macLead = Double.NaN; // MAC leading edge position
	protected double macSpan = Double.NaN; // MAC spanwise position
	protected double finArea = Double.NaN; // Fin area
	protected double ar = Double.NaN; // Fin aspect ratio
	protected double span = Double.NaN; // Fin span
	protected double cosGamma = Double.NaN; // Cosine of midchord sweep angle
	protected double cosGammaLead = Double.NaN; // Cosine of leading edge sweep angle
	private double cosGammaTrail = Double.NaN; // Cosine of trailing edge sweep angle
	protected double rollSum = Double.NaN; // Roll damping sum term
	
	protected int interferenceFinCount = -1; // No. of fins in interference
	
	protected double[] chordLead = new double[DIVISIONS];
	protected double[] chordTrail = new double[DIVISIONS];
	protected double[] chordLength = new double[DIVISIONS];
	
	protected final WarningSet geometryWarnings = new WarningSet();
	

	private final double thickness;
	private final double bodyRadius;
	private final int finCount;
	private final double cantAngle;
	private final FinSet.CrossSection crossSection;

	/**
	 * PATCH (RASAero feature #4, see engine-java/patches/LEDGER.md): fin airfoil
	 * cross-sections. Non-null overrides the classic 3-value CrossSection for
	 * pressure drag with per-shape linearized/Busemann thickness wave drag,
	 * blunt-base terms, and optional LE-radius bluntness drag. Input-gated:
	 * absent (null) ⇒ bit-identical classic behavior, no flag needed.
	 */
	private final String airfoilSection;
	private final double airfoilLeDiamond;
	private final double airfoilTeDiamond;
	private final double finLeRadius;

	/**
	 * PATCH (RASAero feature #3, see engine-java/patches/LEDGER.md): opt-in
	 * "Rogers Modified Barrowman" body-in-presence-of-fins interference (Kbf).
	 * Default false ⇒ CP/CNα bit-identical to classic Barrowman.
	 */
	private boolean rogersKbf = false;

	/** PATCH (feature #3): enable the opt-in Rogers Kbf body-fin carryover. */
	public void setRogersKbf(boolean enabled) {
		this.rogersKbf = enabled;
	}

	/**
	 * PATCH (RASAero feature #1 Phase 1, see engine-java/patches/LEDGER.md):
	 * opt-in supersonic aerodynamics. Three fin-side corrections, all
	 * calibrated against the ARCAS (NASA TN D-4013/D-4014) and Basic Finner
	 * (DREV-TM-9703) wind-tunnel/free-flight anchors (validation/score.mjs):
	 *
	 * 1. Supersonic panel normal force: classic kernel uses the single-surface
	 *    Busemann coefficient K1 = 2/beta as if it were the whole slope —
	 *    HALF of 2D linear theory (4/beta). Flag on: scale the Busemann triple
	 *    by 2*(1 - 1/(2*AR*beta)) — the 2D value with the standard finite-span
	 *    tip correction (valid AR*beta > 1, floored at 0.25).
	 * 2. Body-fin interference: replace Barrowman's truncated (1+tau) with the
	 *    exact NACA Report 1307 (Eq. 14) slender-body split K_W(B) + K_B(W),
	 *    the body-carryover part weighted by an afterbody factor
	 *    min(1, 0.5 + afterbody/rootChord) (carryover needs body behind the
	 *    fin to act on; fins flush with the base get half). Applied at ALL
	 *    Mach — this IS the "Rogers Modified Barrowman" Kbf physics, so the
	 *    separate rogersKbf term is suppressed while this flag is on.
	 * 3. The K1/K2/K3 interpolation grid stops at Mach 4.9 (clamped flat
	 *    above); flag on evaluates the Busemann terms analytically at any M.
	 *
	 * Default false ⇒ bit-identical to classic Barrowman.
	 */
	private boolean supersonicAero = false;
	private double afterbodyFactor = 1.0;

	/** PATCH (feature #1 Phase 1): enable the opt-in supersonic aero model. */
	public void setSupersonicAero(boolean enabled) {
		this.supersonicAero = enabled;
	}

	private boolean experimentalSweepWave = true;
	private boolean experimentalKbfSectionSweep = true;

	public void setExperimentalSweepWave(boolean enabled) {
		this.experimentalSweepWave = enabled;
	}

	public void setExperimentalKbfSectionSweep(boolean enabled) {
		this.experimentalKbfSectionSweep = enabled;
	}
	
	/**
	 * PATCH (round 2 row 24, see LEDGER.md): roll from fin cant, forcing and
	 * damping corrected TOGETHER. BarrowmanCalculator sets it in every model except
	 * Classic Extended Barrowman. Off: bit-identical to 24.12. On: (1) the forcing takes the wing-incidence factor of NACA Report 1307,
	 * equation 19, for (1 + tau), which is the factor for a body at an angle of
	 * attack; (2) the damping strip takes the finite-span slope of the same fin
	 * (calculateFinCNa1 at zero angle) at every Mach number, where 24.12 takes the
	 * two-dimensional 2 pi / beta below Mach 0.9, blends linearly to Mach 1.5 and
	 * takes one surface of the section above; each strip is limited at 15 degrees.
	 * Never use one of the two alone: the forcing is 2 to 2.7 times and the damping
	 * 4 to 14 times too large below Mach 1, and the roll rate is their ratio.
	 * Each coefficient alone still stays too high below Mach 1.4 (LEDGER.md).
	 */
	private boolean rollPair = false;

	public void setRollPair(boolean enabled) {
		this.rollPair = enabled;
	}

	/**
	 * builds a calculator of aerodynamic forces a specified fin
	 * @param component		The fin in consideration
	 */
	///why is this accepting RocketComponent when it rejects?
	///why not put FinSet in the parameter instead?
	public FinSetCalc(FinSet component) {
		super(component);

		this.thickness = component.getThickness();
		this.bodyRadius = component.getBodyRadius();
		this.finCount = component.getFinCount();

		this.cantAngle = component.getCantAngle();
		this.span = component.getSpan();
		this.finArea = component.getPlanformArea();
		this.crossSection = component.getCrossSection();
		this.airfoilSection = component.getAirfoilSection(); // PATCH (feature #4)
		this.airfoilLeDiamond = component.getAirfoilLeDiamond();
		this.airfoilTeDiamond = component.getAirfoilTeDiamond();
		this.finLeRadius = component.getFinLeRadius();
		
		calculateFinGeometry(component);
		calculateInterferenceFinCount(component);
		calculateAfterbodyFactor(component);
	}

	/**
	 * PATCH (feature #1 Phase 1): how much body extends behind the fin
	 * trailing edge, in root chords — drives the NACA-1307 carryover weight
	 * min(1, 0.5 + afterbody/rootChord). Walks the parent body and any
	 * symmetric siblings aft of it inside the same (pod/)stage.
	 *
	 * Row 75 fix (Eric, 2026-10-08, all Mach): the afterbody is the PHYSICAL
	 * body length behind the fin root trailing edge. A fin that overhangs the
	 * aft end of its mounting tube leaves a NEGATIVE remainder, and that
	 * overhang now uses up the following components' length instead of being
	 * discarded (before: max(0, ...) on the parent alone, then the full length
	 * of every later sibling, so ARCAS counted its whole 45.974 mm boattail
	 * where 6.858 mm lies behind the fin and fa saturated at 1).
	 *
	 * The walk follows STATIONS, not child order (A5b): the body chain is the
	 * parent plus every SymmetricComponent sibling in the parent's own
	 * container (the fin's stage, or its pod), taken as intervals
	 * [getPosition().x, + getLength()] in that container's frame and sorted
	 * by fore station (stable, so ties keep child order). Starting from the
	 * parent's aft end, a part whose fore end is within the tolerance of the
	 * body end so far is contiguous and adds its full length; a part that
	 * starts inside the body so far adds only its length past that end
	 * (overlap); a part wholly inside adds nothing (this also skips the parts
	 * ahead of the parent, and zero-length parts, which cannot bridge a gap);
	 * the first part starting beyond the body end is a gap, and since the
	 * parts are station-ordered nothing later can bridge it. Parts in other
	 * stages, pods or inner assemblies are not in the chain (unchanged). The
	 * total is clamped at zero, so a fin overhanging the whole body - or more
	 * than one following part - gets the flush-base half. A remainder within
	 * the tolerance of zero is flush, as before. A fin that does not overhang,
	 * on a contiguous body listed in station order, takes the same arithmetic
	 * in the same order as before.
	 */
	private void calculateAfterbodyFactor(FinSet component) {
		double rootChord = component.getLength();
		double afterLen = 0;
		RocketComponent parent = component.getParent();
		if (parent != null && rootChord > MathUtil.EPSILON) {
			double finTopInParent = component.getAxialOffset(
					info.openrocket.core.rocketcomponent.position.AxialMethod.TOP);
			// Signed: negative when the fin root overhangs the parent's aft end.
			afterLen = parent.getLength() - (finTopInParent + rootChord);
			if (afterLen < 0 && afterLen > -AFTERBODY_STATION_TOL) {
				afterLen = 0; // flush with the parent's aft end
			}
			RocketComponent grand = parent.getParent();
			if (grand != null) {
				int n = grand.getChildCount();
				double[] fore = new double[n];
				double[] aft = new double[n];
				double[] len = new double[n];
				int m = 0;
				for (int i = 0; i < n; i++) {
					RocketComponent c = grand.getChild(i);
					if (c == parent || !(c instanceof info.openrocket.core.rocketcomponent.SymmetricComponent)) {
						continue;
					}
					double f = c.getPosition().x;
					double l = c.getLength();
					// Stable insertion by fore station.
					int j = m;
					while (j > 0 && fore[j - 1] > f) {
						fore[j] = fore[j - 1];
						aft[j] = aft[j - 1];
						len[j] = len[j - 1];
						j--;
					}
					fore[j] = f;
					aft[j] = f + l;
					len[j] = l;
					m++;
				}
				// Aft end of the contiguous body so far, in the container's frame.
				double bodyEnd = parent.getPosition().x + parent.getLength();
				for (int k = 0; k < m; k++) {
					if (fore[k] > bodyEnd + AFTERBODY_STATION_TOL) {
						break; // gap: station-ordered, so nothing later can bridge it
					}
					if (fore[k] >= bodyEnd - AFTERBODY_STATION_TOL) {
						afterLen += len[k]; // contiguous: the normal case
						bodyEnd = Math.max(bodyEnd, aft[k]);
					} else if (aft[k] > bodyEnd) {
						// Overlap: only the length past the previous end. Math.max
						// keeps TeaVM from re-associating a + (b - c) as (a + b) - c.
						afterLen += Math.max(0.0, aft[k] - bodyEnd);
						bodyEnd = aft[k];
					}
					// else wholly inside the body so far: nothing to add
				}
			}
			afterLen = Math.max(0, afterLen);
			afterbodyFactor = Math.min(1.0, 0.5 + afterLen / rootChord);
		} else {
			afterbodyFactor = 1.0;
		}
	}

	/** Row 75: station tolerance (m) for "flush" and "contiguous" in the afterbody walk. */
	private static final double AFTERBODY_STATION_TOL = 1e-6;
	
	/*
	 * Calculates the non-axial forces produced by each set of fins.
	 * (normal and side forces, pitch, yaw and roll moments, CP position, CNa).
	 */
	@Override
	public void calculateNonaxialForces(FlightConditions conditions, Transformation transform,
			AerodynamicForces forces, WarningSet warnings) {
		
		warnings.addAll(geometryWarnings);
		
		if (finArea < MathUtil.EPSILON || macSpan < MathUtil.EPSILON) {
			forces.setCm(0);
			forces.setCN(0);
			forces.setCP(Coordinate.ZERO);
			forces.setCroll(0);
			forces.setCrollDamp(0);
			forces.setCrollForce(0);
			forces.setCside(0);
			forces.setCyaw(0);
			return;
		}
		
		//////// Calculate CNa.  /////////
		
		// One fin without interference (both sub- and supersonic):
		double cna1 = calculateFinCNa1(conditions);
			
		// Multiple fins with fin-fin interference
		double cna;
		double theta = conditions.getTheta();
		double angle = transform.getXrotation();

		// Compute basic CNa without interference effects
		cna = cna1 * MathUtil.pow2(Math.sin(theta - angle));
//		final double cna_x = cna1 * MathUtil.pow2(Math.sin(theta - angle));
//		final double cna_y = cna1 * MathUtil.pow2(Math.sin(theta - angle));
		
		//		logger.debug("Component cna = {}", cna);
		
		// Take into account fin-fin interference effects
		switch (interferenceFinCount) {
		case 1:
		case 2:
		case 3:
		case 4:
			// No interference effect
			break;
		
		case 5:
			cna *= 0.948;
			break;
		
		case 6:
			cna *= 0.913;
			break;
		
		case 7:
			cna *= 0.854;
			break;
		
		case 8:
			cna *= 0.81;
			break;
		
		default:
			// Assume 75% efficiency
			cna *= 0.75;
			warnings.add(Warning.PARALLEL_FINS);
			break;
		}
				
		// Body-fin interference effect
		double r = bodyRadius;
		double tau = r / (span + r);
		if (Double.isNaN(tau) || Double.isInfinite(tau))
			tau = 0;
		if (supersonicAero) {
			// PATCH (feature #1 Phase 1): exact NACA 1307 slender-body split.
			// K_W(B) multiplies the fin panels; K_B(W) is the body carryover,
			// weighted by the afterbody factor. Total <= (1+tau)^2.
			double kwb = kWB1307(tau);
			double kbw = pow2(1 + tau) - kwb;
			cna *= kwb + afterbodyFactor * kbw;
		} else {
			cna *= 1 + tau; // Classical Barrowman
		}
		//		cna *= pow2(1 + tau);	// Barrowman thesis (too optimistic??)
		//		logger.debug("Component cna = {}", cna);
		
		// TODO: LOW: check for fin tip mach cone interference
		// (Barrowman thesis pdf-page 40)
		
		// TODO: LOW: fin-fin mach cone effect, MIL-HDBK page 5-25
		// Calculate CP position
		double x = macLead + calculateCPPos(conditions) * macLength;
		
		
		// Calculate roll forces, reduce forcing above stall angle
		
		// Without body-fin interference effect:
		//		forces.CrollForce = fins * (macSpan+r) * cna1 * component.getCantAngle() / 
		//			conditions.getRefLength();
		// With body-fin interference effect:
		double rollFactor = rollPair ? kWIncidence1307(tau) : 1 + tau;
		forces.setCrollForce((macSpan + r) * cna1 * rollFactor * cantAngle / conditions.getRefLength());
		
		if (conditions.getAOA() > STALL_ANGLE) {
			forces.setCrollForce(forces.getCrollForce() * MathUtil.clamp(
					1 - (conditions.getAOA() - STALL_ANGLE) / (STALL_ANGLE / 2), 0, 1));
		}
		forces.setCrollDamp(calculateDampingMoment(conditions));
		forces.setCroll(forces.getCrollForce() - forces.getCrollDamp());
		
		// PATCH (RASAero feature #3, see engine-java/patches/LEDGER.md): opt-in
		// Rogers Modified Barrowman body-in-presence-of-fins carryover (Kbf) that
		// classic Barrowman drops. Slender-body theory (NACA 1307) says the total
		// fin+body-carryover load is (1+tau)^2 * (fin-alone); OpenRocket already
		// credits Kfb=(1+tau) to the fins (line above), so the body carryover that
		// completes the (1+tau)^2 total is tau*(1+tau)*(fin-alone) = tau*cna. It
		// acts on the body near the fin root; placed at the root quarter-chord
		// (forward of the swept-fin MAC) it nudges the total CP aft, which RAISES
		// the static margin ((xCP-xCG)/d with x aft). Aft is not "conservative" —
		// this comment said so until 2026-09-21 — it is closer to the CFD for the
		// geometries it was validated against, and it shows MORE margin, not less
		// (Karbon, Apogee Peak of Flight 687). Flag off ⇒ identical to before.
		// (feature #1 Phase 1: the NACA-1307 interference above already contains
		// the full body carryover, so the separate Kbf term is suppressed while
		// supersonicAero is on — it would double-count.)
		Coordinate cp = new Coordinate(x, 0, 0, cna);
		if (rogersKbf && !supersonicAero && tau > 0) {
			double rootLead = chordLead[0];
			double rootTrail = chordTrail[0];
			double xCarry = x;
			if (!Double.isNaN(rootLead) && !Double.isInfinite(rootLead) &&
					!Double.isNaN(rootTrail) && !Double.isInfinite(rootTrail)) {
				xCarry = rootLead + 0.25 * (rootTrail - rootLead);
			}
			cp = cp.average(new Coordinate(xCarry, 0, 0, tau * cna));
		}
		forces.setCN(cp.weight * MathUtil.min(conditions.getAOA(), STALL_ANGLE));
		forces.setCP(cp);
		forces.setCm(forces.getCN() * cp.x / conditions.getRefLength());
		
		/*
		 * TODO: HIGH:  Compute actual side force and yaw moment.
		 * This is not currently performed because it produces strange results for
		 * stable rockets that have two fins in the front part of the fuselage,
		 * where the rocket flies at an ever-increasing angle of attack.  This may
		 * be due to incorrect computation of pitch/yaw damping moments.
		 */
		//		if (fins == 1 || fins == 2) {
		//			forces.Cside = fins * cna1 * Math.cos(theta-angle) * Math.sin(theta-angle);
		//			forces.Cyaw = fins * forces.Cside * x / conditions.getRefLength();
		//		} else {
		//			forces.Cside = 0;
		//			forces.Cyaw = 0;
		//		}
		forces.setCside(0);
		forces.setCyaw(0);
		
	}
	
	/**
	 * Returns the MAC length of the fin.  This is required in the friction drag
	 * computation.
	 * 
	 * @return  the MAC length of the fin.
	 */
	public double getMACLength() {
		return macLength;
	}
	
	public double getMidchordPos() {
		return macLead + 0.5 * macLength;
	}
	
	/**
	 * Pre-calculates the fin geometry values.
	 */
	protected void calculateFinGeometry(FinSet component) {
		
		span = component.getSpan();
		finArea = component.getPlanformArea();
		if (finArea < MathUtil.EPSILON) {
			geometryWarnings.add(Warning.ZERO_AREA_FIN, component);
			ar = 0;
		} else {
			ar = 2 * pow2(span) / finArea;
		}
		
		// Check geometry; don't consider points along fin root for this
		// (doing so will cause spurious jagged fin warnings)
		Coordinate[] points = component.getFinPoints();
		geometryWarnings.clear();
		boolean down = false;
		for (int i = 1; i < points.length; i++) {
			if ((points[i].y > points[i - 1].y + 0.001) && down) {
				geometryWarnings.add(Warning.JAGGED_EDGED_FIN, component);
				break;
			}
			if (points[i].y < points[i - 1].y - 0.001) {
				down = true;
			}
		}

		if ((bodyRadius > 0) && (thickness > bodyRadius / 2)){
			// Add warnings  (radius/2 == diameter/4)
			geometryWarnings.add(Warning.THICK_FIN, component);
		}
		
		// Calculate the chord lead and trail positions and length.  We do need the points
		// along the root for this
		points = component.getFinPointsWithRoot();
		Arrays.fill(chordLead, Double.POSITIVE_INFINITY);
		Arrays.fill(chordTrail, Double.NEGATIVE_INFINITY);
		Arrays.fill(chordLength, 0);
		
		for (int point = 1; point < points.length; point++) {
			double x1 = points[point - 1].x;
			double y1 = points[point - 1].y;
			double x2 = points[point].x;
			double y2 = points[point].y;
			
			// Don't use the default EPSILON since it is too small
			// and causes too much numerical instability in the computation of x below
			if (MathUtil.equals(y1, y2, 0.001))
				continue;
			
			int i1 = (int) (y1 * 1.0001 / span * (DIVISIONS - 1));
			int i2 = (int) (y2 * 1.0001 / span * (DIVISIONS - 1));
			i1 = MathUtil.clamp(i1, 0, DIVISIONS - 1);
			i2 = MathUtil.clamp(i2, 0, DIVISIONS - 1);
			if (i1 > i2) {
				int tmp = i2;
				i2 = i1;
				i1 = tmp;
			}
			
			for (int i = i1; i <= i2; i++) {
				// Intersection point (x,y)
				// Note that y can be outside the bounds of the line
				// defined by (x1, y1) (x2 y2) so x can similarly be outside
				// the bounds.  If the line is nearly horizontal, it can be
				// 'way outside.  We want to get the whole "strip", so we
				// don't clamp y; however, we do clamp x to avoid numerical
				// instabilities
				double y = i * span / (DIVISIONS - 1);
				double x = MathUtil.clamp((y - y2) / (y1 - y2) * x1 + (y1 - y) / (y1 - y2) * x2,
										  Math.min(x1, x2), Math.max(x1, x2));
				if (x < chordLead[i])
					chordLead[i] = x;
				if (x > chordTrail[i])
					chordTrail[i] = x;
				
				// TODO: LOW:  If fin point exactly on chord line, might be counted twice:
				if (y1 < y2) {
					chordLength[i] -= x;
				} else {
					chordLength[i] += x;
				}
			}
		}
		
		// Check and correct any inconsistencies
		for (int i = 0; i < DIVISIONS; i++) {
			if (Double.isInfinite(chordLead[i]) || Double.isInfinite(chordTrail[i]) ||
					Double.isNaN(chordLead[i]) || Double.isNaN(chordTrail[i])) {
				chordLead[i] = 0;
				chordTrail[i] = 0;
			}
			if (chordLength[i] < 0 || Double.isNaN(chordLength[i])) {
				chordLength[i] = 0;
			}
			if (chordLength[i] > chordTrail[i] - chordLead[i]) {
				chordLength[i] = chordTrail[i] - chordLead[i];
			}
		}
		
		/* Calculate fin properties:
		 * 
		 * macLength // MAC length
		 * macLead   // MAC leading edge position
		 * macSpan   // MAC spanwise position
		 * ar        // Fin aspect ratio (already set)
		 * span      // Fin span (already set)
		 */
		macLength = 0;
		macLead = 0;
		macSpan = 0;
		cosGamma = 0;
		cosGammaLead = 0;
		cosGammaTrail = 0;
		rollSum = 0;
		double area = 0;
		double radius = component.getFinFront().y;
		
		final double dy = span / (DIVISIONS - 1);
		for (int i = 0; i < DIVISIONS; i++) {
			double length = chordTrail[i] - chordLead[i];
			double y = i * dy;
			
			macLength += length * length;
			macSpan += y * length;
			macLead += chordLead[i] * length;
			area += length;
			rollSum += chordLength[i] * pow2(radius + y);
			
			if (i > 0) {
				double dx = (chordTrail[i] + chordLead[i]) / 2 - (chordTrail[i - 1] + chordLead[i - 1]) / 2;
				double hypot = MathUtil.hypot(dx, dy);
				if (hypot != 0) {
					cosGamma += dy / hypot;
				}

				dx = chordLead[i] - chordLead[i - 1];
				hypot = MathUtil.hypot(dx, dy);
				if (hypot != 0) {
					cosGammaLead += dy / hypot;
				}

				dx = chordTrail[i] - chordTrail[i - 1];
				hypot = MathUtil.hypot(dx, dy);
				if (hypot != 0) {
					cosGammaTrail += dy / hypot;
				}
			}
		}
		
		macLength *= dy;
		//logger.debug("macLength = {}", macLength);
		macSpan *= dy;
		macLead *= dy;
		area *= dy;
		rollSum *= dy;
		if (area > MathUtil.EPSILON) {
			macLength /= area;
			macSpan /= area;
			macLead /= area;
		} else {
			macLength = 0;
			macSpan = 0;
			macLead = 0;
		}
		cosGamma /= (DIVISIONS - 1);
		cosGammaLead /= (DIVISIONS - 1);
		cosGammaTrail /= (DIVISIONS - 1);
	}
	
	///////////////  CNa1 calculation  ////////////////
	
	private static final double CNA_SUBSONIC = 0.9;
	private static final double CNA_SUPERSONIC = 1.5;
	private static final double CNA_SUPERSONIC_B = pow(pow2(CNA_SUPERSONIC) - 1, 1.5);
	private static final double GAMMA = 1.4;
	private static final LinearInterpolator K1, K2, K3;
	private static final PolyInterpolator cnaInterpolator = new PolyInterpolator(
			new double[] { CNA_SUBSONIC, CNA_SUPERSONIC },
			new double[] { CNA_SUBSONIC, CNA_SUPERSONIC },
			new double[] { CNA_SUBSONIC });
	/* Pre-calculate the values for K1, K2 and K3 */
	static {
		// Up to Mach 5
		int n = (int) ((5.0 - CNA_SUPERSONIC) * 10);
		double[] x = new double[n];
		double[] k1 = new double[n];
		double[] k2 = new double[n];
		double[] k3 = new double[n];
		for (int i = 0; i < n; i++) {
			double M = CNA_SUPERSONIC + i * 0.1;
			double beta = MathUtil.safeSqrt(M * M - 1);
			x[i] = M;
			k1[i] = 2.0 / beta;
			k2[i] = ((GAMMA + 1) * pow(M, 4) - 4 * pow2(beta)) / (4 * pow(beta, 4));
			k3[i] = ((GAMMA + 1) * pow(M, 8) + (2 * pow2(GAMMA) - 7 * GAMMA - 5) * pow(M, 6) +
					10 * (GAMMA + 1) * pow(M, 4) + 8) / (6 * pow(beta, 7));
		}
		K1 = new LinearInterpolator(x, k1);
		K2 = new LinearInterpolator(x, k2);
		K3 = new LinearInterpolator(x, k3);
	}
	
	protected double calculateFinCNa1(FlightConditions conditions) {
		double mach = conditions.getMach();
		double ref = conditions.getRefArea();
		double alpha = MathUtil.min(conditions.getAOA(),
				Math.PI - conditions.getAOA(), STALL_ANGLE);

		if (finArea < MathUtil.EPSILON || span < MathUtil.EPSILON || cosGamma < MathUtil.EPSILON) {
			return 0;
		}

		// Subsonic case
		if (mach <= CNA_SUBSONIC) {
			return 2 * Math.PI * pow2(span) / (1 + MathUtil.safeSqrt(1 + (1 - pow2(mach)) *
					pow2(pow2(span) / (finArea * cosGamma)))) / ref;
		}

		// PATCH (board row 88, "Supersonic transonic bridge under-predicts fin
		// CNa, M1.05-1.38"; approved by Eric 2026-10-11; folds in the held
		// superD fix of wt/superd). Supersonic model only: the
		// analytic supersonic branch starts at ssBridgeTopMach() instead of a
		// fixed M1.5, and the quartic bridge from M0.9 ends there with the
		// branch's own value and its exact Mach slope. See LEDGER.md.
		if (supersonicAero) {
			double mTop = ssBridgeTopMach();
			if (mach >= mTop) {
				// Written exactly as Phase 1 wrote it, so every Mach the old
				// branch covered (M >= 1.5) stays bit-identical.
				return finArea * ssaeroScale(mach) * (k1Analytic(mach) + k2Analytic(mach) * alpha +
						k3Analytic(mach) * pow2(alpha)) / ref;
			}
			double sqS = MathUtil.safeSqrt(1 + (1 - pow2(CNA_SUBSONIC)) * pow2(span * span / (finArea * cosGamma)));
			double subVS = 2 * Math.PI * pow2(span) / ref / (1 + sqS);
			double subDS = 2 * CNA_SUBSONIC * Math.PI * pow(span, 6) / (pow2(finArea * cosGamma) * ref *
					sqS * pow2(1 + sqS));
			double superVS = finArea * ssaeroScale(mTop) * (k1Analytic(mTop) + k2Analytic(mTop) * alpha +
					k3Analytic(mTop) * pow2(alpha)) / ref;
			double superDS = finArea * ssSupersonicCNaSlope(mTop, alpha) / ref;
			return ssBridge(mTop).interpolate(mach, subVS, superVS, subDS, superDS, 0);
		}

		// Supersonic case
		// (feature #1 Phase 1's analytic Busemann branch for supersonicAero - no
		// grid, no M4.9 clamp, scaled to the 2D 4/beta level with the standard
		// finite-span tip correction - now returns from the supersonicAero block
		// above.)
		if (mach >= CNA_SUPERSONIC) {
			return finArea * (K1.getValue(mach) + K2.getValue(mach) * alpha +
					K3.getValue(mach) * pow2(alpha)) / ref;
		}

		// Transonic case, interpolate
		double subV, superV;
		double subD, superD;

		double sq = MathUtil.safeSqrt(1 + (1 - pow2(CNA_SUBSONIC)) * pow2(span * span / (finArea * cosGamma)));
		subV = 2 * Math.PI * pow2(span) / ref / (1 + sq);
		// PATCH (OpenRocket PR #3236, decision 70): d(CNa)/dM at the FIXED endpoint CNA_SUBSONIC, not at the queried Mach; see LEDGER.md.
		subD = 2 * CNA_SUBSONIC * Math.PI * pow(span, 6) / (pow2(finArea * cosGamma) * ref *
				sq * pow2(1 + sq));

		superV = finArea * (K1.getValue(CNA_SUPERSONIC) + K2.getValue(CNA_SUPERSONIC) * alpha +
				K3.getValue(CNA_SUPERSONIC) * pow2(alpha)) / ref;
		superD = -finArea / ref * 2 * CNA_SUPERSONIC / CNA_SUPERSONIC_B;

		return cnaInterpolator.interpolate(mach, subV, superV, subD, superD, 0);
	}

	/**
	 * PATCH (feature #1 Phase 1): flag-on scale factor turning the kernel's
	 * single-surface Busemann level (K1 = 2/beta) into 2D linear theory
	 * (4/beta) with the finite-span tip correction (1 - 1/(2*AR*beta)),
	 * floored at 0.25 for very low AR*beta where the linear result degrades.
	 */
	private double ssaeroScale(double mach) {
		double beta = MathUtil.safeSqrt(mach * mach - 1);
		double corr = Math.max(1 - 1 / (2 * ar * beta), 0.25);
		return 2 * corr;
	}

	/**
	 * PATCH (transonic bridge rebuild, board row 88, 2026-10-11): lowest Mach at
	 * which the analytic supersonic fin branch is trusted, so the top of the
	 * M0.9 quartic bridge.
	 * <p>
	 * The tip-corrected linear result 4/beta*(1 - 1/(2*A*beta)) is exact for a
	 * rectangular wing once A*beta &gt;= 1 (Jones and Cohen, High Speed Wing
	 * Theory), i.e. from M = sqrt(1 + 1/A^2). A fixed M1.5 top made every fin
	 * whose own validity Mach sits lower ride the bridge through the band where
	 * linear theory peaks (2A per unit area at A*beta = 1); on the Army-Navy
	 * Basic Finner (A = 2) that left free-flight CNa 8-21 % low over
	 * M1.05-1.38. Floored at M1.2, the Mach this kernel already trusts
	 * linearised supersonic theory from (boattail Prandtl-Meyer, Fleeman nose,
	 * thickness wave), because the Busemann alpha terms K2, K3 grow as
	 * beta^-4 and beta^-7 below it; capped at the old M1.5 so low-AR fins
	 * (A &lt;= 0.894) keep the old top.
	 * <p>
	 * Limit, not new but now reached lower: the Jones and Cohen criterion is a
	 * rectangular, supersonic-leading-edge result. A swept fin's leading edge
	 * stays subsonic until M = 1/cos(sweep) (M1.41 at 45 deg), where 4/beta
	 * theory does not apply at all; such a fin now meets the analytic branch at
	 * M1.2 instead of M1.5. For the validated A = 2 fin sqrt(1 + 1/A^2) = 1.118,
	 * so the M1.2 floor decides there.
	 */
	private double ssBridgeTopMach() {
		if (!(ar > 0)) {
			return CNA_SUPERSONIC;
		}
		return MathUtil.clamp(Math.sqrt(1 + 1 / pow2(ar)), SS_BRIDGE_MIN_MACH, CNA_SUPERSONIC);
	}

	private static final double SS_BRIDGE_MIN_MACH = 1.2;
	private PolyInterpolator ssBridgeInterp = null;
	private double ssBridgeInterpTop = Double.NaN;

	/** The quartic on [0.9, mTop]: value and slope at both ends, zero curvature at 0.9. */
	private PolyInterpolator ssBridge(double mTop) {
		if (ssBridgeInterp == null || ssBridgeInterpTop != mTop) {
			ssBridgeInterp = new PolyInterpolator(
					new double[] { CNA_SUBSONIC, mTop },
					new double[] { CNA_SUBSONIC, mTop },
					new double[] { CNA_SUBSONIC });
			ssBridgeInterpTop = mTop;
		}
		return ssBridgeInterp;
	}

	/**
	 * d/dM of the Supersonic-model fin CNa per unit fin area,
	 * ssaeroScale * (K1 + K2 a + K3 a^2), analytic (no finite difference, so the JVM and
	 * TeaVM run the same operations). Product rule over the scale and all three
	 * Busemann terms: the held superD fix (wt/superd, 2026-10-09) added the
	 * scale's own slope 2M/(A beta^4) to the K1 term; the K2/K3 slopes are added
	 * here because the endpoint VALUE carries them.
	 */
	private double ssSupersonicCNaSlope(double mach, double alpha) {
		double b2 = mach * mach - 1;
		double beta = MathUtil.safeSqrt(b2);
		double corr = 1 - 1 / (2 * ar * beta);
		double scale = 2 * Math.max(corr, 0.25);
		double dScale = corr > 0.25 ? mach / (ar * beta * b2) : 0;
		double k = k1Analytic(mach) + k2Analytic(mach) * alpha + k3Analytic(mach) * pow2(alpha);
		double dk1 = -2 * mach / (beta * b2);
		double dk2 = -(GAMMA + 1) * pow(mach, 3) / (b2 * b2 * b2) + 2 * mach / (b2 * b2);
		double p = (GAMMA + 1) * pow(mach, 8) + (2 * pow2(GAMMA) - 7 * GAMMA - 5) * pow(mach, 6) +
				10 * (GAMMA + 1) * pow(mach, 4) + 8;
		double dp = 8 * (GAMMA + 1) * pow(mach, 7) + 6 * (2 * pow2(GAMMA) - 7 * GAMMA - 5) * pow(mach, 5) +
				40 * (GAMMA + 1) * pow(mach, 3);
		double beta7 = pow(beta, 7);
		double dk3 = dp / (6 * beta7) - 7 * mach * p / (6 * beta7 * b2);
		return dScale * k + scale * (dk1 + dk2 * alpha + dk3 * pow2(alpha));
	}

	/**
	 * PATCH (feature #1 Phase 5): sweep relief on fin THICKNESS wave drag.
	 * <p>
	 * Phase 2/3 apply the simple-sweep cos^2(Gamma_LE) relief at every Mach.
	 * That is only valid while the leading edge is subsonic-normal
	 * (Mn = M*cos Gamma &lt; 1); once the LE goes sonic the independence
	 * principle fails and the section behaves 2D at the streamwise Mach
	 * (Puckett-Stewart supersonic-LE wings approach the unswept 4 tau^2/beta
	 * level; DATCOM 4.1.5.1's sweep charts show the same collapse). Measured
	 * consequence on NACA RM A53D02, whose fins have tan Gamma_LE = 3 exactly
	 * (cos^2 = 0.100): fin wave drag 0.00053 at M5 where ~0.005 is right.
	 * <p>
	 * beta*cos Gamma / beta_n is the sheared-wing strip result
	 * K (tau/cos Gamma)^2/beta_n * cos^3 Gamma rewritten as a factor on the
	 * code's unswept K tau^2/beta; it tends to 1 as M grows and is capped at 1
	 * so sweep never INCREASES thickness drag in this model.
	 * Unswept fins (cos Gamma = 1) return 1 at every Mach, exactly as
	 * pow2(cosGammaLead) did.
	 */
	private double sweepWaveFactor(double mach) {
		double c2 = pow2(cosGammaLead);
		double mn = mach * cosGammaLead;
		if (mn <= 0.9) {
			return c2;
		}
		if (mn < 1.05) {
			double t = (mn - 0.9) / 0.15;
			double s = t * t * (3 - 2 * t);
			return c2 + (1 - c2) * s;
		}
		double beta = MathUtil.safeSqrt(mach * mach - 1);
		double betaN = MathUtil.safeSqrt(mn * mn - 1);
		return Math.min(1.0, Math.max(c2, beta * cosGammaLead / betaN));
	}

	/** Sweep multiplier shared by the named sections and the unnamed airfoil. */
	protected double thicknessWaveSweepFactor(double mach, double tau, boolean namedSection,
			double forwardWeight, double forwardFraction, double aftFraction) {
		double beta;
		if (namedSection && !supersonicAero) {
			if (!rogersKbf || !experimentalKbfSectionSweep) {
				return pow2(cosGammaLead);
			}
			beta = Math.sqrt(pow2(Math.max(mach, 1.2)) - 1);
		} else {
			if (!experimentalSweepWave) {
				return sweepWaveFactor(mach);
			}
			beta = betaEffThickness(Math.max(mach, WAVE_PEAK_MACH), tau);
		}
		return sectionSweepFactor(beta, forwardWeight, forwardFraction, aftFraction);
	}

	private double sectionSweepFactor(double beta, double forwardWeight, double forwardFraction, double aftFraction) {
		if (!(span > 0) || !Double.isFinite(span) || !(beta > 0) || !Double.isFinite(beta)) {
			return 1.0;
		}
		double forward = sweepFamily(beta, cosGammaLead, forwardFraction * macLength);
		if (forwardWeight == 1.0) {
			return forward;
		}
		double aft = sweepFamily(beta, cosGammaTrail, aftFraction * macLength);
		if (forward == 1.0 && aft == 1.0) {
			return 1.0;
		}
		return forwardWeight * forward + (1 - forwardWeight) * aft;
	}

	private double sweepFamily(double beta, double cosine, double faceLength) {
		if (cosine >= 1) {
			return 1.0;
		}
		if (!(cosine >= Double.MIN_NORMAL)) {
			return 0.0; // Limit of infinite sweep at finite beta.
		}
		double tangent = Math.sqrt(1 - pow2(cosine)) / cosine;
		if (tangent <= beta) {
			return 1.0;
		}
		double chi = beta / tangent;
		double p = slenderSweepSlope(faceLength / span / tangent);
		return Math.min(1.0, chi * (p + (1 - p) * pow2(pow2(chi))));
	}

	private static double slenderSweepSlope(double lambda) {
		if (!(lambda > 1e-9) || !Double.isFinite(lambda)) {
			return 0.0;
		}
		// p(lambda) = p(1/lambda). Use the reciprocal above one to avoid
		// cancellation between large logarithmic terms and overflow when squaring.
		double x = lambda > 1 ? 1 / lambda : lambda;
		double delta = 1 - x;
		double middle = delta > 1e-12 ? pow2(delta) * Math.log1p(-x) : 0.0;
		return (pow2(1 + x) * Math.log1p(x) + middle - 2 * pow2(x) * Math.log(x)) / (Math.PI * x);
	}

	/** PATCH (feature #1 Phase 6): thickness-wave transonic band edges. */
	private static final double WAVE_ONSET_MACH = 0.90;
	private static final double WAVE_PEAK_MACH = 1.05;
	/**
	 * PATCH (feature #1 Phase 6): the transonic similarity parameter
	 * K = (M^2-1)/[(gamma+1) M^2 tau]^(2/3) at which the LINEARIZED thickness
	 * wave drag is taken to be trustworthy. K &gt;~ 1 is the textbook validity
	 * criterion for linearized (Ackeret) supersonic thin-section theory
	 * (transonic small-disturbance similarity: Liepmann &amp; Roshko
	 * "Elements of Gasdynamics" ch. 12; Ashley &amp; Landahl "Aerodynamics of
	 * Wings and Bodies" ch. 12). 1.0 is the criterion itself, not a fit — see
	 * the sensitivity sweep in validation/scorecard-phase6-2026-08-25.md.
	 */
	private static final double SS_TRANSONIC_K = 1.0;

	/**
	 * PATCH (feature #1 Phase 6): effective beta for linearized thickness wave
	 * drag, floored at the transonic-similarity limit.
	 * <p>
	 * beta_T = sqrt(K) * [(gamma+1) M^2 tau]^(1/3) is the free-stream beta at
	 * which the similarity parameter equals K, so flooring beta there freezes
	 * the branch at its last trustworthy value instead of letting the 1/beta
	 * singularity run away as M -&gt; 1+. The frozen value is
	 * factor*tau^2/[(gamma+1)tau]^(1/3) ~ tau^(5/3), which is the classic
	 * transonic-similarity scaling of the peak section wave drag — the law
	 * comes out of the floor rather than being asserted.
	 */
	private static double betaEffThickness(double mach, double tau) {
		double beta = MathUtil.safeSqrt(mach * mach - 1);
		double betaT = Math.sqrt(SS_TRANSONIC_K)
				* pow((GAMMA + 1) * mach * mach * tau, 1.0 / 3.0);
		return Math.max(beta, betaT);
	}

	/**
	 * PATCH (feature #1 Phase 6): transonic SHAPE of the linearized thickness
	 * wave drag — the same defect, and the same treatment, as the Phase-5
	 * boat tail.
	 * <p>
	 * Phases 2/3 blended LINEARLY from zero at M0.9 up to the branch value at
	 * M1.2 and only then followed factor*tau^2/beta. But that branch DECREASES
	 * with Mach (it is 2.07x larger at M1.05 than at M1.20 for this fin), so
	 * the ramp put the term's maximum at exactly M1.200 — the top of its own
	 * bridge — while the physics it bridges onto was already falling. Measured
	 * on the re-fixtured ARCAS Long (flag on, Re-matched): the fin-set wave row
	 * climbed 0.0254 (M1.05) -&gt; 0.0673 (M1.20) where the tunnel total FALLS
	 * 0.085 over the same interval.
	 * <p>
	 * Phase 6 replaces it with the boat tail's construction:
	 * <pre>
	 *   M &lt;= 0.90        zero (profile drag lives in the friction form factor)
	 *   0.90 -&gt; 1.05     smoothstep rise to the transonic peak
	 *   M &gt;= 1.05        factor*tau^2/beta_eff, monotone decreasing in M
	 * </pre>
	 * M0.90/M1.05 are RASAero's own regime boundaries (RASAero II Users Manual
	 * p.90: Subsonic M0.01-0.90, Transonic M0.91-1.04, Supersonic-Hypersonic
	 * from M1.05), and the peak height is set by the similarity floor in
	 * {@link #betaEffThickness} rather than by the band edge. Above the Mach
	 * where beta exceeds the floor (M ~ 1.13 for a 4.4 % section) the result is
	 * bit-identical to the old branch, so nothing supersonic moves.
	 */
	private double thicknessWave(double mach, double factor, double tau) {
		if (mach <= WAVE_ONSET_MACH || tau <= 0) {
			return 0;
		}
		double peak = factor * tau * tau / betaEffThickness(WAVE_PEAK_MACH, tau);
		if (mach >= WAVE_PEAK_MACH) {
			return factor * tau * tau / betaEffThickness(mach, tau);
		}
		double t = (mach - WAVE_ONSET_MACH) / (WAVE_PEAK_MACH - WAVE_ONSET_MACH);
		return peak * t * t * (3 - 2 * t);
	}

	private static double k1Analytic(double M) {
		return 2.0 / MathUtil.safeSqrt(M * M - 1);
	}

	private static double k2Analytic(double M) {
		double beta = MathUtil.safeSqrt(M * M - 1);
		return ((GAMMA + 1) * pow(M, 4) - 4 * pow2(beta)) / (4 * pow(beta, 4));
	}

	private static double k3Analytic(double M) {
		double beta = MathUtil.safeSqrt(M * M - 1);
		return ((GAMMA + 1) * pow(M, 8) + (2 * pow2(GAMMA) - 7 * GAMMA - 5) * pow(M, 6) +
				10 * (GAMMA + 1) * pow(M, 4) + 8) / (6 * pow(beta, 7));
	}

	/**
	 * PATCH (feature #1 Phase 1): NACA Report 1307 Eq. (14) — exact
	 * slender-body wing-in-presence-of-body factor K_W(B) for radius/span
	 * ratio lambda = r/(s+r). Limits: 1 as lambda→0, 2 as lambda→1.
	 */
	private static double kWB1307(double lam) {
		if (lam <= MathUtil.EPSILON) {
			return 1;
		}
		if (lam >= 1 - 1e-9) {
			return 2;
		}
		double num = (1 + pow(lam, 4)) * (0.5 * Math.atan(0.5 * (1 / lam - lam)) + Math.PI / 4)
				- pow2(lam) * ((1 / lam - lam) + 2 * Math.atan(lam));
		return (2 / Math.PI) * num / pow2(1 - lam);
	}
	
	/**
	 * PATCH (round 2 row 24): NACA Report 1307 equation 19, the lift of a wing at
	 * an incidence on a body at zero angle, over the lift of the wing alone. lam is
	 * r/(s+r). Limits: 1 as lam goes to 0 and to 1; lowest 0.935 near 0.35.
	 */
	private static double kWIncidence1307(double lam) {
		if (lam <= 1e-6 || lam >= 1 - 1e-6) {
			return 1;
		}
		double q = 1 / lam;
		double q2 = q * q;
		double as = Math.asin((q2 - 1) / (q2 + 1));
		double c = pow2(q2 + 1) / (q2 * pow2(q - 1));
		return (pow2(Math.PI) / 4 * pow2(q + 1) / q2 + Math.PI * c * as - 2 * Math.PI * (q + 1) / (q * (q - 1))
				+ c * pow2(as) - 4 * (q + 1) / (q * (q - 1)) * as
				+ 8 / pow2(q - 1) * Math.log((q2 + 1) / (2 * q))) / pow2(Math.PI);
	}

	/**
	 * PATCH (round 2 row 24): see rollPair. The strips run from the root to the tip,
	 * both ends included, so the two end strips count half (trapezoid rule). No
	 * airspeed or no finite roll rate gives no damping: with a fin root on the axis
	 * the strip angle there would be infinity times 0.
	 */
	private double finSlopeDampingMoment(FlightConditions conditions) {
		double velocity = conditions.getVelocity();
		double rollRate = conditions.getRollRate();
		if (!(velocity > 0) || Double.isNaN(rollRate) || Double.isInfinite(rollRate)) {
			return 0;
		}
		FlightConditions straight = conditions.clone();
		straight.setAOA(0);
		// Slope per unit of fin area: cna1 is referred to the reference area.
		double slope = calculateFinCNa1(straight) / finArea;
		double rate = rollRate / velocity;
		double limit = 15 * Math.PI / 180;
		double dy = span / (DIVISIONS - 1);
		double sum = 0;
		for (int i = 0; i < DIVISIONS; i++) {
			double arm = bodyRadius + i * dy;
			double weight = i == 0 || i == DIVISIONS - 1 ? 0.5 : 1;
			sum += weight * chordLength[i] * arm * MathUtil.clamp(rate * arm, -limit, limit);
		}
		return slope * sum * dy / conditions.getRefLength();
	}

	private double calculateDampingMoment(FlightConditions conditions) {
		double rollRate = conditions.getRollRate();
		
		if (Math.abs(rollRate) < 0.1)
			return 0;
		
		if (rollPair)
			return finSlopeDampingMoment(conditions);
		
		double mach = conditions.getMach();
		double absRate = Math.abs(rollRate);
		
		/*
		 * At low speeds and relatively large roll rates (i.e. near apogee) the
		 * fin tips rotate well above stall angle.  In this case sum the chords
		 * separately.
		 */
		if (absRate * (bodyRadius + span) / conditions.getVelocity() > 15 * Math.PI / 180) {
			double sum = 0;
			for (int i = 0; i < DIVISIONS; i++) {
				double dist = bodyRadius + span * i / DIVISIONS;
				double aoa = Math.min(absRate * dist / conditions.getVelocity(), 15 * Math.PI / 180);
				sum += chordLength[i] * dist * aoa;
			}
			sum = sum * (span / DIVISIONS) * 2 * Math.PI / conditions.getBeta() /
					(conditions.getRefArea() * conditions.getRefLength());

			return MathUtil.sign(rollRate) * sum;
		}
		
		if (mach <= CNA_SUBSONIC) {
			return 2 * Math.PI * rollRate * rollSum /
					(conditions.getRefArea() * conditions.getRefLength() *
							conditions.getVelocity() * conditions.getBeta());
		}
		if (mach >= CNA_SUPERSONIC) {
			double vel = conditions.getVelocity();
			double k1 = K1.getValue(mach);
			double k2 = K2.getValue(mach);
			double k3 = K3.getValue(mach);
			
			double sum = 0;
			
			for (int i = 0; i < DIVISIONS; i++) {
				double y = i * span / (DIVISIONS - 1);
				double angle = rollRate * (bodyRadius + y) / vel;
				
				sum += (k1 * angle + k2 * angle * angle + k3 * angle * angle * angle)
						* chordLength[i] * (bodyRadius + y);
			}
			
			return sum * span / (DIVISIONS - 1) /
					(conditions.getRefArea() * conditions.getRefLength());
		}
		
		// Transonic, do linear interpolation
		FlightConditions cond = conditions.clone();
		cond.setMach(CNA_SUBSONIC - 0.01);
		double subsonic = calculateDampingMoment(cond);
		cond.setMach(CNA_SUPERSONIC + 0.01);
		double supersonic = calculateDampingMoment(cond);
		
		return subsonic * (CNA_SUPERSONIC - mach) / (CNA_SUPERSONIC - CNA_SUBSONIC) +
				supersonic * (mach - CNA_SUBSONIC) / (CNA_SUPERSONIC - CNA_SUBSONIC);
	}
	
	/**
	 * Return the relative position of the CP along the mean aerodynamic chord.
	 * Below mach 0.5 it is at the quarter chord, above mach 2 calculated using an
	 * empirical formula, between these two using an interpolation polynomial.
	 * 
	 * @param cond   Mach speed used
	 * @return		 CP position along the MAC
	 */
	private double calculateCPPos(FlightConditions cond) {
		double m = cond.getMach();

		if (m <= 0.5) {
			// At subsonic speeds CP at quarter chord
			return SUBSONIC_CP_POS;
		}
		if (m >= 2) {
			// At supersonic speeds use empirical formula
			return supersonicCPPos(ar * cond.getBeta());
		}
		
		// PATCH (OpenRocket PR #3262): shared bounded interpolation; see LEDGER.md.
		return transonicCPPos(m, ar);
	}
	
	
	
	//	@SuppressWarnings("null")
	//	public static void main(String arg[]) {
	//		Rocket rocket = TestRocket.makeRocket();
	//		FinSet finset = null;
	//		
	//		Iterator<RocketComponent> iter = rocket.deepIterator();
	//		while (iter.hasNext()) {
	//			RocketComponent c = iter.next();
	//			if (c instanceof FinSet) {
	//				finset = (FinSet)c;
	//				break;
	//			}
	//		}
	//		
	//		((TrapezoidFinSet)finset).setHeight(0.10);
	//		((TrapezoidFinSet)finset).setRootChord(0.10);
	//		((TrapezoidFinSet)finset).setTipChord(0.10);
	//		((TrapezoidFinSet)finset).setSweep(0.0);
	//
	//		
	//		FinSetCalc calc = new FinSetCalc(finset);
	//		
	//		calc.calculateFinGeometry();
	//		FlightConditions cond = new FlightConditions(new Configuration(rocket));
	//		for (double m=0; m < 3; m+=0.05) {
	//			cond.setMach(m);
	//			cond.setAOA(0.0*Math.PI/180);
	//			double cna = calc.calculateFinCNa1(cond);
	//			System.out.printf("%5.2f "+cna+"\n", m);
	//		}
	//		
	//	}

	@Override
	public double calculateFrictionCD(FlightConditions conditions, double componentCf, WarningSet warnings) {
		// a fin with 0 area contributes no drag
		if (finArea < MathUtil.EPSILON || macLength < MathUtil.EPSILON) {
			return 0.0;
		}

		double cd = componentCf * (1 + 2 * thickness / macLength) * 2 * finArea / conditions.getRefArea();
		// PATCH (feature #1 Phase 2): fin-in-presence-of-body interference drag,
		// ported from RASAero II's "Fin Interference" drag component. RASAero's
		// own Run Test output prints that component at ~0.84x the fin friction
		// term at BOTH ends of its Mach range - RASAero II Users Manual p.90
		// (M0.50: Fin Frict&Press 0.050, Fin Interference 0.042) and p.92
		// (M2.00: Fin Frict 0.037, Fin Wave 0.067, Fin Interference 0.031).
		// Flag on: +80% of the fin friction drag. Mach-flat, as RASAero's is.
		//
		// PROVENANCE CORRECTED 2026-08-25, and the number RE-MEASURED rather
		// than re-asserted - full accounting in
		// validation/scorecard-junction-2026-08-25.md:
		//  - It is NOT anchored to the ARCAS fins-on/fins-off increment, as an
		//    earlier version of this comment claimed. That increment (TN D-4013
		//    CA,corr, Short: 0.073 / 0.078 / 0.080 at M0.60 / 0.70 / 0.80) also
		//    contains the tunnel model's fin-anchor brackets, which RASAero
		//    books in a SEPARATE Protuberance column (manual p.92 note; its
		//    ARCAS deck slide 2 enters those anchors as a rail guide), plus fin
		//    LE bluntness this kernel charges only when finLeRadius is given.
		//    It is an UPPER BOUND on fin+interference drag, not a calibration
		//    target - and taken literally it asks for 2.08x / 2.25x / 2.34x at
		//    M0.60 / 0.70 / 0.80, not 1.8x.
		//  - It is NOT junction interference in the Hoerner sense: a junction is
		//    a corner effect whose drag area scales with t^2, while this scales
		//    with fin wetted area x Cf. Implied per-junction coefficient across
		//    the three finned validation cells: 0.92 (ARCAS), 0.47 (Basic
		//    Finner), 0.52 (RM A53D02) - a factor of two apart, and not tracking
		//    fin thickness. Do not describe it as a junction term.
		//  - Removing it entirely was BUILT and SCORED: 65 of 83 gated CD rows
		//    move away from the data (18 move closer), the aggregate accuracy
		//    RMS of |delta|/tol goes 2.455 -> 2.595, and both tester flights
		//    over-predict further. Gate count alone reads +1 because the six
		//    ARCAS supersonic gates it flips sit on their tolerance edges.
		//  - Those six gates cannot be attributed to this term either way:
		//    there is no fins-off tunnel data above M1.2 anywhere in the anchor
		//    set. Below M1.2, where there IS such data, 1.8x still leaves our
		//    fin increment 14-39% SHORT of the measured one (0.0631 vs 0.073
		//    and 0.0616 vs 0.080 on ARCAS Short at M0.60/M0.80; 0.0605 vs 0.100
		//    on ARCAS Long at M0.60). At 1.0x it is 52-66% short.
		// Whether it should apply in BOTH models rather than only flag-on is
		// measured in the same scorecard and is the owner's call (it moves
		// desktop-OpenRocket parity, so it is not made here).
		//
		// MACH-FLAT IS THE MEASURED ANSWER, NOT A SIMPLIFICATION - checked
		// 2026-08-25, do not re-litigate without new data. It was proposed
		// (docs/research/trf-aero-research-2026-08-25.md 1.3) that this factor
		// should fade toward 1.0 by M1.5-2, on the reasoning that junction /
		// horseshoe-vortex interference is a subsonic boundary-layer effect.
		// Both halves of that were tested and both fail:
		//  - The premise is void. This is not a junction term (see above), so
		//    the physical argument for a fade does not attach to it.
		//  - The data says flat. The only Mach-resolved measurement of the
		//    quantity is RASAero's own printed Fin Interference component, and
		//    it barely moves across its whole printed range: 0.042/0.050 =
		//    0.840 at M0.50 (p.90) and 0.031/0.037 = 0.838 at M2.00 (p.92) -
		//    a 0.26% change. Both rows' components were re-verified to sum to
		//    the printed CD (0.481 exactly; 0.630 vs 0.631 printed), so the
		//    columns are read right. From 3-decimal rounding alone each ratio
		//    carries a band - [0.822, 0.859] and [0.813, 0.863] - and they
		//    overlap over 100% of the subsonic one, so a CONSTANT ratio fits
		//    both rows. A fade to 1.0x by M1.5-2 needs Fin Interference ~ 0 at
		//    M2.00; RASAero prints 0.031 there, 4.9% of that run's total CD.
		//    (The subsonic column is "Fin Frict&Press" vs the supersonic "Fin
		//    Frict" alone; if RASAero's subsonic fin pressure were non-zero the
		//    subsonic ratio would be HIGHER than 0.840, which argues for a
		//    subsonic rise, never a fade.)
		//  - The supersonic "we run long" evidence the fade was meant to fix is
		//    now attributed elsewhere. The 2026-08-25 fins-off gates measure
		//    our BODY at +8.3% (Short) and +17.9% (Long) at M0.60, and that
		//    body bias, carried forward at its measured rate, accounts for
		//    53-139% of the ARCAS-Short supersonic overshoot and 194%+ of
		//    ARCAS-Long's - i.e. all of it, before the fins are touched.
		//    Fading this term would take drag off the fin set (already 14-39%
		//    SHORT where it can be measured) to pay for a body error, which is
		//    the same compensating-error trade the fins-off gates were added to
		//    stop. Full accounting: validation/scorecard-finsoff-2026-08-25.md.
		//
		// 2026-08-25, OWNER'S RULING APPLIED — the term now runs in ROGERS KBF
		// as well as in Supersonic, and is still absent from the parity model.
		// scorecard-junction-2026-08-25.md left exactly this as "the option the
		// data supports ... not a change to make without Eric", because it moves
		// desktop-OpenRocket parity. Eric ruled (docs/working-notes.md, standing
		// ruling 2026-08-25) that only "OpenRocket - Extended Barrowman" is a
		// parity commitment and that Kbf/Supersonic are to be decided on
		// accuracy alone. The measurement, on the unchanged anchors:
		// 80 of the 83 gated CD rows move CLOSER to the data (3 move away, all
		// rma53d02 subsonic rows where we already read high), the aggregate
		// RMS of |delta|/tol over all gated rows falls 5.279 -> 4.970, and on
		// the two tester flights LEM-IV's over-prediction goes +7.3% -> +2.2%
		// and Buckeye's +19.4% -> +11.9%. Re-measured on the 175-gate anchors
		// in validation/scorecard-transition-2026-08-25.md.
		if (rogersKbf || supersonicAero) {
			cd *= 1.8;
		}
		return cd;
	}
	
	@Override
	public double calculatePressureCD(FlightConditions conditions,
									  double stagnationCD, double baseCD, WarningSet warnings) {
		
		// a fin with 0 area contributes no drag
		if (finArea < MathUtil.EPSILON) {
			return 0.0;
		}

		double mach = conditions.getMach();
		double cd = 0;

		// PATCH (feature #4): RASAero-class airfoil sections — per-shape
		// linearized/Busemann thickness wave drag + blunt-base + LE bluntness.
		//
		// PARITY FIX 2026-08-25 — this used to be INPUT-gated only, i.e. naming
		// an airfoil section replaced desktop OpenRocket's pressure-drag model
		// in EVERY aero model, including "OpenRocket - Extended Barrowman",
		// whose entire claim is bit-identical desktop physics. Desktop has no
		// airfoilSection concept at all (its FinSet knows only the three-valued
		// CrossSection), so for a classic run the honest answer is the one
		// desktop would give from the same design: the crossSection branch
		// below. Measured size of the violation on a square-vs-doublewedge fin
		// at M1.8: CD 0.585 vs 0.303 - a factor of ~1.9 on total CD, in the
		// model that promises no difference at all. Named as a BUG in the
		// owner's standing ruling (docs/working-notes.md, 2026-08-25: "anything
		// that currently moves CLASSIC numbers away from desktop must move OUT
		// of classic"). Effect on the harness, both directions reported, in
		// validation/scorecard-transition-2026-08-25.md.
		//
		// Kbf and Supersonic keep the section model unchanged - this gate is
		// true for both - so no non-parity user's numbers move by this edit.
		if (airfoilSection != null && (rogersKbf || supersonicAero)) {
			return sectionPressureCD(conditions, baseCD);
		}

		// PATCH (feature #1 Phase 2): a sharp streamlined (AIRFOIL) section has
		// no blunt leading edge — the classic model charges it the swept-cylinder
		// LE drag plateau (~1.2 on the LE frontal area), which neither decays
		// with Mach nor belongs on a sharp section, and whose subsonic form
		// (1-M^2)^-0.417 blows up approaching M0.9 (a spurious early transonic
		// rise). Flag on: subsonic thickness/profile drag stays in the friction
		// form factor (1 + 2t/c); supersonic wave drag is thin-airfoil
		// K*4*(t/c)^2/beta (K = 4/3, biconvex), swept by cos^2(GammaLead),
		// referenced to fin planform area. Sharp TE ⇒ no base term. Scored
		// against the ARCAS/Finner CD anchors.
		//
		// PATCH (feature #1 Phase 6): the M0.9->1.2 LINEAR blend this used to
		// carry peaked at the top of its own ramp while the branch it bridged
		// onto was already falling; thicknessWave() replaces it with
		// rise -> peak at M1.05 -> decay along the branch.
		//
		// PATCH (2026-08-27, the owner's ruling): rogersKbf takes this branch
		// too. It is a DELIBERATE, MEASURED move of the DEFAULT model's
		// numbers on airfoil-cross-section fins that name no airfoilSection —
		// which is essentially every imported airfoil design, since
		// <airfoilsection> is our own extension tag and no desktop-authored
		// .ork carries one.
		//
		// Why all-Mach and not "subsonic only", which is what was first
		// proposed: the classic transonic branch below starts at cd = 1.0 and
		// only makes sense as the continuation of the subsonic rise it follows.
		// Gating this branch at M0.90 leaves that top floating, and measured on
		// a 4-fin sport geometry it puts a STEP of +1.21 in fin pressure CD
		// between M0.90 (0.0006) and M0.91 (1.2082) — a discontinuity in CD at
		// the transonic onset, which is worse for an adaptive-step RK4 than the
		// error it removes. The two halves are not separable, so this is the
		// coherent form of the change.
		//
		// PARITY IS UNAFFECTED: classic-without-Kbf still takes the block
		// below, bit-for-bit. So does every SQUARE and ROUNDED fin in every
		// model — the gate is AIRFOIL-only, and FinSet defaults to SQUARE.
		if ((supersonicAero || rogersKbf) && crossSection == FinSet.CrossSection.AIRFOIL) {
			double tc = (macLength > MathUtil.EPSILON) ? thickness / macLength : 0;
			double wave = thicknessWave(mach, 16.0 / 3.0, tc);
			// PATCH (feature #1 Phase 5; v0.235): sweep relief. thicknessWaveSweepFactor
			// applies the two-edge law when experimentalSweepWave is on (the default
			// since v0.235) and the legacy sweepWaveFactor fade when it is off.
			return wave * thicknessWaveSweepFactor(mach, tc, false, 0.5, 0.5, 0.5)
					* finArea / conditions.getRefArea();
		}

		// Pressure fore-drag
		if (crossSection == FinSet.CrossSection.AIRFOIL ||
				crossSection == FinSet.CrossSection.ROUNDED) {
			
			// Round leading edge
			if (mach < 0.9) {
				cd = Math.pow(1 - pow2(mach), -0.417) - 1;
			} else if (mach < 1) {
				cd = 1 - 1.785 * (mach - 0.9);
			} else {
				cd = 1.214 - 0.502 / pow2(mach) + 0.1095 / pow2(pow2(mach));
			}
			
		} else if (crossSection == FinSet.CrossSection.SQUARE) {
			cd = stagnationCD;
		} else {
			throw new UnsupportedOperationException("Unsupported fin profile: " + crossSection);
		}
		
		// Slanted leading edge
		cd *= pow2(cosGammaLead);
		
		// Trailing edge drag
		if (crossSection == FinSet.CrossSection.SQUARE) {
			cd += baseCD;
		} else if (crossSection == FinSet.CrossSection.ROUNDED) {
			cd += baseCD / 2;
		}
		// Airfoil assumed to have zero base drag
		
		// Scale to correct reference area
		cd *= span * thickness / conditions.getRefArea();
		
		return cd;
	}
	
	/**
	 * PATCH (RASAero feature #4): pressure drag for the RASAero airfoil
	 * sections. Linearized supersonic thin-airfoil thickness terms (DATCOM
	 * 4.1.5.1 / Hoerner lineage), referenced to fin planform area:
	 *
	 *   hexagonal:     tau^2/beta * (1/a1 + 1/a2)     (chamfer fractions a1, a2)
	 *   naca:          (16/3) tau^2/beta  + implicit LE radius 1.1019 tau^2 c
	 *   doublewedge:   tau^2 / (beta * m (1-m)),  m = LE diamond fraction
	 *   biconvex:      (16/3) tau^2/beta
	 *   hexbluntbase:  tau^2/beta * (1/a1)  + base
	 *   singlewedge:   tau^2/beta           + base
	 *
	 * Reached only in Kbf and Supersonic (Classic never calls it). Under Kbf the
	 * wave terms blend in over M0.9-1.2 (zero subsonic — profile drag lives in
	 * the friction form factor); under Supersonic they follow thicknessWave().
	 * Both are swept by thicknessWaveSweepFactor(): the two-edge law (Kbf behind
	 * experimentalKbfSectionSweep, Supersonic behind experimentalSweepWave, both
	 * on since v0.235), cos^2(GammaLead) / the legacy fade with them off. Blunt-base
	 * sections carry fin base drag baseCD*tau at ALL Mach (RASAero's "Fin
	 * Base" component). An explicit LE radius adds swept-cylinder bluntness
	 * drag on its 2r frontal height (the kernel's rounded-LE Mach fit).
	 */
	private double sectionPressureCD(FlightConditions conditions, double baseCD) {
		double mach = conditions.getMach();
		double tau = (macLength > MathUtil.EPSILON) ? thickness / macLength : 0;

		// chamfer/diamond fractions of chord; RASAero-style defaults when the
		// user leaves the lengths unset: symmetric (0.5) diamond, 1/3 chamfers.
		double a1 = (airfoilLeDiamond > 0 && macLength > MathUtil.EPSILON)
				? MathUtil.clamp(airfoilLeDiamond / macLength, 0.05, 0.95) : Double.NaN;
		double a2 = (airfoilTeDiamond > 0 && macLength > MathUtil.EPSILON)
				? MathUtil.clamp(airfoilTeDiamond / macLength, 0.05, 0.95) : Double.NaN;

		double thicknessFactor; // cd_wave = thicknessFactor * tau^2 / beta
		double baseFrac = 0;    // blunt-base height as a fraction of thickness
		double leR = finLeRadius;
		double forwardWeight = 0.5;
		double forwardFraction = 0.5;
		double aftFraction = 0.5;

		switch (airfoilSection) {
			case "hexagonal": {
				double f1 = Double.isNaN(a1) ? 1.0 / 3.0 : a1;
				double f2 = Double.isNaN(a2) ? 1.0 / 3.0 : a2;
				thicknessFactor = 1 / f1 + 1 / f2;
				forwardWeight = f2 / (f1 + f2);
				forwardFraction = f1;
				aftFraction = f2;
				break;
			}
			case "naca":
				thicknessFactor = 16.0 / 3.0;
				leR = 1.1019 * tau * tau * macLength; // implicit NACA nose radius
				break;
			case "doublewedge": {
				double m = Double.isNaN(a1) ? 0.5 : MathUtil.clamp(a1, 0.1, 0.9);
				thicknessFactor = 1 / (m * (1 - m));
				forwardWeight = 1 - m;
				forwardFraction = m;
				aftFraction = 1 - m;
				break;
			}
			case "biconvex":
				thicknessFactor = 16.0 / 3.0;
				break;
			case "hexbluntbase": {
				double f1 = Double.isNaN(a1) ? 1.0 / 3.0 : a1;
				thicknessFactor = 1 / f1;
				baseFrac = 1;
				forwardWeight = 1;
				forwardFraction = f1;
				aftFraction = 0;
				break;
			}
			case "singlewedge":
				thicknessFactor = 1;
				baseFrac = 1;
				forwardWeight = 1;
				forwardFraction = 1;
				aftFraction = 0;
				break;
			default:
				throw new UnsupportedOperationException(
						"Unknown fin airfoil section: " + airfoilSection);
		}

		// Supersonic thickness wave drag.
		// PATCH (feature #1 Phase 6): flag on, the M0.9->1.2 linear blend is
		// replaced by the physically-shaped rise/peak/decay of thicknessWave()
		// (see its javadoc for the defect and the measurement). Flag OFF keeps
		// the old ramp verbatim: the section model is INPUT-gated rather than
		// flag-gated, so an ungated change here would move CLASSIC numbers for
		// every design that names an airfoil section, and classic is
		// desktop-OpenRocket parity. Under Kbf the ramp stays; only its sweep
		// factor moves, behind experimentalKbfSectionSweep (on since v0.235).
		double wave = 0;
		if (supersonicAero) {
			wave = thicknessWave(mach, thicknessFactor, tau);
		} else if (mach > 0.9 && tau > 0) {
			double beta12 = MathUtil.safeSqrt(1.2 * 1.2 - 1);
			double wave12 = thicknessFactor * tau * tau / beta12;
			if (mach >= 1.2) {
				double beta = MathUtil.safeSqrt(mach * mach - 1);
				wave = thicknessFactor * tau * tau / beta;
			} else {
				wave = wave12 * (mach - 0.9) / 0.3;
			}
		}
		wave *= thicknessWaveSweepFactor(mach, tau, true, forwardWeight, forwardFraction, aftFraction);

		// Blunt trailing edge: fin base drag on the base frontal height.
		double base = baseFrac * baseCD * tau;

		// Blunt leading edge: swept-cylinder drag on the 2r frontal height
		// (kernel rounded-LE Mach fit), force reduced by sweep.
		double le = 0;
		if (leR > 0 && macLength > MathUtil.EPSILON) {
			double cdLE;
			if (mach < 0.9) {
				cdLE = Math.pow(1 - pow2(mach), -0.417) - 1;
			} else if (mach < 1) {
				cdLE = 1 - 1.785 * (mach - 0.9);
			} else {
				cdLE = 1.214 - 0.502 / pow2(mach) + 0.1095 / pow2(pow2(mach));
			}
			le = cdLE * pow2(cosGammaLead) * (2 * leR / macLength);
		}

		return (wave + base + le) * finArea / conditions.getRefArea();
	}

	private void calculateInterferenceFinCount(FinSet component) {
		RocketComponent parent = component.getParent();
		if (parent == null) {
			throw new IllegalStateException("fin set without parent component");
		}
		
		double lead = component.toRelative(Coordinate.NUL, parent)[0].x;
		double trail = component.toRelative(new Coordinate(component.getLength()),
				parent)[0].x;
		
		/*
		 * The counting fails if the fin root chord is very small, in that case assume
		 * no other fin interference than this fin set.
		 */
		if (trail - lead < 0.007) {
			interferenceFinCount = finCount;
		} else if (siblingFinMemo != null && memoInterferenceFinCount(component, parent, lead, trail)) {
			// PERF PATCH (2026-10-11): set from the per-parent count; see siblingFinMemo.
		} else {
			interferenceFinCount = 0;
			for (RocketComponent c : parent.getChildren()) {
				RocketComponent.siblingScanSteps++;
				if (c instanceof FinSet) {
					double finLead = c.toRelative(Coordinate.NUL, parent)[0].x;
					double finTrail = c.toRelative(new Coordinate(c.getLength()), parent)[0].x;
					
					// Compute overlap of the fins
					
					if ((finLead < trail - 0.005) && (finTrail > lead + 0.005)) {
						interferenceFinCount += ((FinSet) c).getFinCount();
					}
				}
			}
		}
		if (interferenceFinCount < component.getFinCount()) {
			throw new BugException("Counted " + interferenceFinCount + " parallel fins, " +
					"when component itself has " + component.getFinCount() +
					", fin points=" + Arrays.toString(component.getFinPoints()));
		}
	}

	// ---------- PERF PATCH (2026-10-11, patches/LEDGER.md) ----------
	//
	// calculateInterferenceFinCount, upstream, walks every child of the fin
	// set's parent and places each fin set among them with two toRelative()
	// calls. Each of N fin sets under one parent does that, so building the
	// calculators cost N^2 toRelative calls: about 1.1 s of a 3.8 s static
	// analysis at 2,000 fin sets in one body tube, and four times that at
	// double the count. Inside BarrowmanCalculator.buildCalcMap, which builds
	// every calculator at once and changes no geometry while it does, the
	// siblings are placed ONCE per parent and every fin set's count is read
	// from that. The count is a sum of ints over the same set of fin sets,
	// picked by the same two comparisons on the same numbers, so it is the
	// same int (int addition does not depend on order, even past overflow).
	// Outside that scope the upstream loop runs as before.

	/**
	 * Fin set -> {its interference fin count, the leading x and the trailing x
	 * the count was taken at}; null outside buildCalcMap.
	 */
	private static IdentityHashMap<RocketComponent, double[]> siblingFinMemo = null;
	/** Parents whose fin sets siblingFinMemo already holds. */
	private static IdentityHashMap<RocketComponent, Boolean> siblingFinParents = null;

	/** Opens the scope in which the fin sets under one parent are placed once (BarrowmanCalculator.buildCalcMap). */
	public static void beginSiblingFinScope() {
		siblingFinMemo = new IdentityHashMap<>();
		siblingFinParents = new IdentityHashMap<>();
	}

	/** Closes it; called in a finally, so a throw never leaves stale positions behind. */
	public static void endSiblingFinScope() {
		siblingFinMemo = null;
		siblingFinParents = null;
	}

	/**
	 * Sets interferenceFinCount from the per-parent count and returns true, or
	 * returns false (the caller then runs the upstream loop) if this fin set's
	 * own leading or trailing x is not bit for bit the one the count was taken
	 * at. toRelative is a pure function of the geometry, so that never
	 * happens; the check makes a different answer impossible rather than
	 * merely unlikely.
	 */
	private boolean memoInterferenceFinCount(FinSet component, RocketComponent parent, double lead, double trail) {
		if (!siblingFinParents.containsKey(parent)) {
			siblingFinParents.put(parent, Boolean.TRUE);
			List<RocketComponent> fins = new ArrayList<>();
			for (RocketComponent c : parent.getChildren()) {
				RocketComponent.siblingScanSteps++;
				if (c instanceof FinSet) {
					fins.add(c);
				}
			}
			int m = fins.size();
			double[] leads = new double[m];
			double[] trails = new double[m];
			int[] counts = new int[m];
			for (int i = 0; i < m; i++) {
				RocketComponent c = fins.get(i);
				leads[i] = c.toRelative(Coordinate.NUL, parent)[0].x;
				trails[i] = c.toRelative(new Coordinate(c.getLength()), parent)[0].x;
				counts[i] = ((FinSet) c).getFinCount();
			}
			int[] overlapping = countOverlappingFins(leads, trails, counts);
			for (int i = 0; i < m; i++) {
				siblingFinMemo.put(fins.get(i), new double[] { overlapping[i], leads[i], trails[i] });
			}
		}
		double[] memo = siblingFinMemo.get(component);
		if (memo == null
				|| Double.doubleToRawLongBits(memo[1]) != Double.doubleToRawLongBits(lead)
				|| Double.doubleToRawLongBits(memo[2]) != Double.doubleToRawLongBits(trail)) {
			return false;
		}
		interferenceFinCount = (int) memo[0];
		return true;
	}

	/** Below this many fin sets under one parent the direct double loop is used; it is cheap there. */
	static final int OVERLAP_SWEEP_MIN = 64;

	/**
	 * For each fin set j, the sum of counts[i] over every fin set i with
	 * {@code leads[i] < trails[j] - 0.005 && trails[i] > leads[j] + 0.005}:
	 * upstream's overlap test, with j's own leading and trailing x. Exactly
	 * what upstream's loop sums for j, for every j at once.
	 */
	static int[] countOverlappingFins(double[] leads, double[] trails, int[] counts) {
		if (leads.length < OVERLAP_SWEEP_MIN || hasNaN(leads) || hasNaN(trails)) {
			return countOverlappingFinsDirect(leads, trails, counts);
		}
		return countOverlappingFinsSweep(leads, trails, counts);
	}

	private static boolean hasNaN(double[] values) {
		for (double v : values) {
			if (Double.isNaN(v)) {
				return true;
			}
		}
		return false;
	}

	/** Upstream's double loop over the same numbers: O(m^2), any input. */
	static int[] countOverlappingFinsDirect(double[] leads, double[] trails, int[] counts) {
		int m = leads.length;
		int[] result = new int[m];
		for (int j = 0; j < m; j++) {
			double lead = leads[j];
			double trail = trails[j];
			int sum = 0;
			for (int i = 0; i < m; i++) {
				if ((leads[i] < trail - 0.005) && (trails[i] > lead + 0.005)) {
					sum += counts[i];
				}
			}
			result[j] = sum;
		}
		return result;
	}

	/**
	 * The same sums in O(m log m), for input with no NaN. The fin sets with
	 * {@code leads[i] < a} are a prefix of the fin sets sorted by lead, and
	 * the prefix only grows as a grows; those with {@code trails[i] > b} are a
	 * suffix of the fin sets sorted by trail. So the queries are taken in
	 * increasing a, each fin set's count goes into a Fenwick tree at its rank
	 * by trail once its lead falls below a, and each answer is the tree's sum
	 * over the suffix. Double.compare orders -0.0 before 0.0, which the
	 * {@code <} and {@code >} tests treat as equal; each cut still falls
	 * between whole runs of numerically equal values, so neither depends on
	 * that order.
	 */
	static int[] countOverlappingFinsSweep(double[] leads, double[] trails, int[] counts) {
		final int m = leads.length;
		final double[] limitA = new double[m]; // fin set i overlaps j only if leads[i] < limitA[j]
		final double[] limitB = new double[m]; // ... and trails[i] > limitB[j]
		for (int j = 0; j < m; j++) {
			limitA[j] = trails[j] - 0.005;
			limitB[j] = leads[j] + 0.005;
		}
		Integer[] byLead = indices(m);
		Arrays.sort(byLead, (x, y) -> Double.compare(leads[x], leads[y]));
		Integer[] byTrail = indices(m);
		Arrays.sort(byTrail, (x, y) -> Double.compare(trails[x], trails[y]));
		Integer[] byLimitA = indices(m);
		Arrays.sort(byLimitA, (x, y) -> Double.compare(limitA[x], limitA[y]));
		double[] sortedTrails = new double[m];
		int[] trailRank = new int[m];
		for (int r = 0; r < m; r++) {
			sortedTrails[r] = trails[byTrail[r]];
			trailRank[byTrail[r]] = r;
		}
		int[] tree = new int[m + 1]; // Fenwick tree over trail ranks, 1-based
		int[] result = new int[m];
		int added = 0;
		for (int q = 0; q < m; q++) {
			int j = byLimitA[q];
			while (added < m && leads[byLead[added]] < limitA[j]) {
				int i = byLead[added++];
				for (int k = trailRank[i] + 1; k <= m; k += k & -k) {
					tree[k] += counts[i];
				}
			}
			// The first rank whose trail is > limitB[j]; every rank after it is too.
			int lo = 0;
			int hi = m;
			while (lo < hi) {
				int mid = (lo + hi) >>> 1;
				if (sortedTrails[mid] > limitB[j]) {
					hi = mid;
				} else {
					lo = mid + 1;
				}
			}
			result[j] = fenwickPrefix(tree, m) - fenwickPrefix(tree, lo);
		}
		return result;
	}

	private static Integer[] indices(int m) {
		Integer[] out = new Integer[m];
		for (int i = 0; i < m; i++) {
			out[i] = i;
		}
		return out;
	}

	/** Sum over the first n ranks. */
	private static int fenwickPrefix(int[] tree, int n) {
		int sum = 0;
		for (int k = n; k > 0; k -= k & -k) {
			sum += tree[k];
		}
		return sum;
	}

}
