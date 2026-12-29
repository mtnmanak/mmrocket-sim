package info.openrocket.core.simulation;

import java.util.ArrayDeque;
import java.util.Deque;

import info.openrocket.core.logging.SimulationAbort;
import info.openrocket.core.motor.ThrustCurveMotor;
import info.openrocket.core.simulation.exception.SimulationCalculationException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import info.openrocket.core.aerodynamics.FlightConditions;
import info.openrocket.core.logging.Warning;
import info.openrocket.core.logging.WarningSet;
import info.openrocket.core.l10n.Translator;
import info.openrocket.core.motor.MotorConfiguration;
import info.openrocket.core.motor.MotorConfigurationId;
import info.openrocket.core.rocketcomponent.AxialStage;
import info.openrocket.core.rocketcomponent.DeploymentConfiguration;
import info.openrocket.core.rocketcomponent.FlightConfiguration;
import info.openrocket.core.rocketcomponent.FlightConfigurationId;
import info.openrocket.core.rocketcomponent.MotorMount;
import info.openrocket.core.rocketcomponent.RecoveryDevice;
import info.openrocket.core.rocketcomponent.RocketComponent;
import info.openrocket.core.rocketcomponent.StageSeparationConfiguration;
import info.openrocket.core.simulation.exception.SimulationException;
import info.openrocket.core.simulation.listeners.SimulationListenerHelper;
import info.openrocket.core.simulation.listeners.system.OptimumCoastListener;
import info.openrocket.core.startup.Application;
import info.openrocket.core.util.Coordinate;
import info.openrocket.core.util.MathUtil;
import info.openrocket.core.util.Pair;

public class BasicEventSimulationEngine implements SimulationEngine {
	
	private static final Translator trans = Application.getTranslator();
	private static final Logger log = LoggerFactory.getLogger(BasicEventSimulationEngine.class);
	
	// TODO: MEDIUM: Allow selecting steppers
	private final SimulationStepper flightStepper = new RK4SimulationStepper();
	private final SimulationStepper landingStepper = new BasicLandingStepper();
	private final SimulationStepper tumbleStepper = new BasicTumbleStepper();
	private final SimulationStepper groundStepper = new GroundStepper();

	// The thrust must be below this value for the transition to tumbling.
	// TODO HIGH: this is an arbitrary value
	private final static double THRUST_TUMBLE_CONDITION = 0.01;

	// PATCH (TUMBLE-GATE-1, see patches/LEDGER.md): the two angles of attack at which
	// staysNoseFirst() asks for the CP, the lowest Mach number it asks at broadside, how far
	// behind the CG the broadside CP of a separated stage must lie (in reference lengths), and
	// the roll planes.
	private static final double GATE_SMALL_AOA = 1e-4;
	private static final double GATE_BROADSIDE_AOA = Math.PI / 2;
	private static final double GATE_MIN_MACH = 0.05;
	private static final double GATE_STAGE_BROADSIDE_ARM = 0.5;
	private static final int GATE_ROLL_PLANES = 8;

	/**
	 * PATCH (TUMBLE-GATE-1, see patches/LEDGER.md): true for an airframe that the air turns
	 * nose first nearly head-on and broadside: its CP is behind its CG at a small angle of
	 * attack and at 90 deg, whichever side faces the wind. Such a branch does not settle into
	 * a tumble; it comes down nose first. The CP at 90 deg is an estimate. With a nose cone it
	 * lies too far forward (the kernel keeps the nose's lift there), so 0 is a careful limit;
	 * a separated stage, mostly without a nose, must pass by half a caliber. False whenever a
	 * number is missing, so the detector's verdict then stands. Mass and Mach are the recorded row's,
	 * the CP is worked out for the present configuration.
	 */
	private boolean staysNoseFirst(FlightDataBranch branch) {
		return cpBehindCG(branch, GATE_SMALL_AOA, 0, 0)
				&& cpBehindCG(branch, GATE_BROADSIDE_AOA, GATE_MIN_MACH,
						currentStatus.isSeparatedStage() ? GATE_STAGE_BROADSIDE_ARM : 0);
	}

	/** SymmetricComponentCalc scales body lift down below Mach 0.05 past 45 deg, hence minMach. */
	private boolean cpBehindCG(FlightDataBranch branch, double aoa, double minMach, double minArm) {
		final double mach = branch.getLast(FlightDataType.TYPE_MACH_NUMBER);
		final double cg = branch.getLast(FlightDataType.TYPE_CG_LOCATION);
		if (!(mach > 0) || Double.isNaN(cg))
			return false;
		final FlightConfiguration configuration = currentStatus.getConfiguration();
		final FlightConditions conditions = new FlightConditions(configuration);
		conditions.setMach(Math.max(mach, minMach));
		conditions.setAOA(aoa);
		final double least = cg + minArm * conditions.getRefLength();
		// One or two fins, or one or two finned pods, move the CP with the side that faces the
		// wind. Lift repeats after half a turn. Three or more equal fins give the same CP throughout.
		for (int i = 0; i < GATE_ROLL_PLANES; i++) {
			conditions.setTheta(i * Math.PI / GATE_ROLL_PLANES);
			// A WarningSet of its own: this is a question about the shape, not a moment of the flight.
			final Coordinate cp = currentStatus.getSimulationConditions().getAerodynamicCalculator()
					.getCP(configuration, conditions, new WarningSet());
			if (!(cp.weight > 0) || !(cp.x > least))
				return false;
		}
		return true;
	}
	
	private SimulationStepper currentStepper;
	
	private SimulationStatus currentStatus;
	
	private FlightConfigurationId fcid;

	// this is just a list of simulation branches to
	Deque<SimulationStatus> toSimulate = new ArrayDeque<>();

	FlightData flightData;
	
	@Override
	public void simulate(SimulationConditions simulationConditions) throws SimulationException {

		// Set up flight data
		flightData = new FlightData();
			
		try {
			// Set up rocket configuration
			this.fcid = simulationConditions.getFlightConfigurationID();
			FlightConfiguration origConfig = simulationConditions.getRocket().getFlightConfiguration(this.fcid);
			FlightConfiguration simulationConfig = origConfig.clone(simulationConditions.getRocket().copyWithOriginalID());
			simulationConfig.copyStages(origConfig); // Clone the stage activation configuration
			
			currentStatus = new SimulationStatus(simulationConfig, simulationConditions);
			// main simulation branch. Need to watch for pathological case with no stages defined
			final AxialStage topStage = simulationConfig.getRocket().getTopmostStage(currentStatus.getConfiguration());
			final String branchName;
			if (topStage != null) {
				branchName = topStage.getName();
			} else {
				branchName = trans.get("BasicEventSimulationEngine.nullBranchName");
			}
			FlightDataBranch initialBranch = new FlightDataBranch( branchName, FlightDataType.TYPE_TIME);
			currentStatus.setWarnings(flightData.getWarningSet());
			currentStatus.setFlightDataBranch(initialBranch);
			
			// Sanity checks on design and configuration
			
			// Problems that keep us from simulating at all
			
			// No active stages
			if (topStage == null) {
				currentStatus.abortSimulation(SimulationAbort.Cause.NO_ACTIVE_STAGES);
			}
			
			// No motors in configuration
			if (!simulationConfig.hasMotors() ) {
				currentStatus.abortSimulation(SimulationAbort.Cause.NO_MOTORS_DEFINED);
			}
			
			// Problems that let us simulate, but result is likely bad
			
			// No recovery device
			if (!simulationConfig.hasRecoveryDevice()) {
				currentStatus.addWarning(Warning.NO_RECOVERY_DEVICE);
			}
			
			currentStatus.addEvent(new FlightEvent(FlightEvent.Type.LAUNCH, 0, simulationConditions.getRocket()));
			toSimulate.push(currentStatus);
		
			SimulationListenerHelper.fireStartSimulation(currentStatus);
			do {
				if (toSimulate.peek() == null) {
					break;
				}
				currentStatus = toSimulate.pop();
				currentStatus.setWarnings(flightData.getWarningSet());
				FlightDataBranch dataBranch = currentStatus.getFlightDataBranch();
				flightData.addBranch(dataBranch);

				log.info(">>Starting simulation of branch: " + currentStatus.getFlightDataBranch().getName());
				simulateLoop(simulationConditions);
				
				dataBranch.immute();
				log.info(String.format("<<Finished simulating branch: %s    curTime:%s    finTime:%s",
									   dataBranch.getName(),
									   currentStatus.getSimulationTime(),
									   dataBranch.getLast(FlightDataType.TYPE_TIME)));
				
				
				// Did the branch generate any data?
				if (dataBranch.getLength() == 0) {
					flightData.getWarningSet().add(Warning.EMPTY_BRANCH, dataBranch.getName());
				}
			} while (!toSimulate.isEmpty());
			
			SimulationListenerHelper.fireEndSimulation(currentStatus, null);
			
			if (!flightData.getWarningSet().isEmpty()) {
				log.info("Warnings at the end of simulation:  " + flightData.getWarningSet());
			}
			
		} catch (SimulationException e) {
			throw e;
		} finally {
			flightData.calculateInterestingValues();
		}
	}
	
	private void simulateLoop(SimulationConditions simulationConditions) throws SimulationException {
		// Initialize the simulation.

		// Select the appropriate stepper:
		//     On the ground: ground stepper
		//     Tumbling: tumble stepper
		//     At least one recovery device deployed: landing stepper
		//     Otherwise: flight stepper

		if (currentStatus.isLanded()) {
			currentStepper = groundStepper;
		} else if (currentStatus.isTumbling()) {
			currentStepper = tumbleStepper;
		} else if (!currentStatus.getDeployedRecoveryDevices().isEmpty()) {
			currentStepper = landingStepper;
		} else {
			currentStepper = flightStepper;
		}

		currentStatus = currentStepper.initialize(currentStatus);
		double previousSimulationTime = currentStatus.getSimulationTime();
		
		// Get originating position (in case listener has modified launch position)
		Coordinate origin = currentStatus.getRocketPosition();
		Coordinate originVelocity = currentStatus.getRocketVelocity();
		
		try {

			checkGeometry(currentStatus);
			
			// Start the simulation
			while (handleEvents(simulationConditions)) {
				// Take the step
				double oldAlt = currentStatus.getRocketPosition().z;
				
				if (SimulationListenerHelper.firePreStep(currentStatus)) {
					// Step at most to the next event
					double maxStepTime = Double.MAX_VALUE;
					FlightEvent nextEvent = currentStatus.getEventQueue().peek();

					if (nextEvent != null) {
						maxStepTime = MathUtil.max(nextEvent.getTime() - currentStatus.getSimulationTime(), 0.001);
					} else if (currentStatus.isLanded()) {
						maxStepTime = 0.0;
					}

					if (maxStepTime > MathUtil.EPSILON) {
						log.trace(
								  "Taking simulation step at t=" + currentStatus.getSimulationTime() + " altitude " + oldAlt);
						currentStepper.step(currentStatus, maxStepTime);
					}
				}
				SimulationListenerHelper.firePostStep(currentStatus);
				
				
				// Check for NaN values in the simulation status
				checkNaN();
				
				// If we haven't hit the ground, add altitude event
				if (!currentStatus.isLanded())
					currentStatus.addEvent(new FlightEvent(FlightEvent.Type.ALTITUDE, currentStatus.getSimulationTime(),
											 currentStatus.getConfiguration().getRocket(),
							new Pair<>(oldAlt, currentStatus.getRocketPosition().z)));
				
				if (currentStatus.getRocketPosition().z > currentStatus.getMaxAlt()) {
					currentStatus.setMaxAlt(currentStatus.getRocketPosition().z);
				}
				
				// Position relative to start location
				Coordinate relativePosition = currentStatus.getRocketPosition().sub(origin);
				
				// Add appropriate events
				if (!currentStatus.isLiftoff()) {
					
					// Avoid sinking into ground before liftoff
					if (relativePosition.z < 0) {
						currentStatus.setRocketPosition(origin);
						relativePosition = Coordinate.ZERO;
						currentStatus.setRocketVelocity(originVelocity);
					}
					// Detect lift-off
					if (relativePosition.z > 0.02) {
						currentStatus.addEvent(new FlightEvent(FlightEvent.Type.LIFTOFF, currentStatus.getSimulationTime()));
					}
					
				} else {
					
					// Check ground hit after liftoff
					if ((currentStatus.getRocketPosition().z < MathUtil.EPSILON) && !currentStatus.isLanded()) {
						currentStatus.addEvent(new FlightEvent(FlightEvent.Type.GROUND_HIT, currentStatus.getSimulationTime()));

						// currentStatus.addEvent(new FlightEvent(FlightEvent.Type.SIMULATION_END, currentStatus.getSimulationTime()));
					}
					
				}
				
				// Check for launch guide clearance
				// MMRocket Sim patch (K9, 2026-09-30; LEDGER.md): compare against the
				// EFFECTIVE, guide-aware length SimulationStatus already computes, not
				// the full rod length. Upstream computes it and never uses it here, so a
				// lug or rail button well above the aft end got guided travel it does
				// not have and the rod-exit speed read high. No lug or button: the
				// effective length IS the full length (a tower), so those flights do
				// not move.
				if (currentStatus.isLiftoff() &&
						!currentStatus.isLaunchRodCleared() &&
						relativePosition.length() > currentStatus.getEffectiveLaunchRodLength()) {
					currentStatus.addEvent(new FlightEvent(FlightEvent.Type.LAUNCHROD, currentStatus.getSimulationTime(), null));
				}
				
				
				// Check for apogee
				if (!currentStatus.isApogeeReached() && currentStatus.getRocketPosition().z < currentStatus.getMaxAlt() - 0.01) {
					currentStatus.setMaxAltTime(previousSimulationTime);
					currentStatus.addEvent(new FlightEvent(FlightEvent.Type.APOGEE, previousSimulationTime,
							currentStatus.getConfiguration().getRocket()));
				}
				
//				//@Obsolete
//				//@Redundant
//				// Check for burnt out motors
//				for( MotorClusterState state : currentStatus.getActiveMotors()){
//					if ( state.isSpent()){
//						currentStatus.addEvent(new FlightEvent(FlightEvent.Type.BURNOUT, currentStatus.getSimulationTime(),
//								(RocketComponent) state.getMount(), state));
//					}
//				}
				
				// PATCH (OR #3183 / PR #3190, see patches/LEDGER.md): check for
				// tumbling, and otherwise for fin stall.
				// Tumbling is decided by the branch's sustained-AOA detector (how long a
				// high AOA has persisted against the rocket's own pitch period), not by
				// one step's AOA and the instantaneous cg > cp comparison, which is
				// removed. CP still enters INDIRECTLY: the recorded natural frequency
				// (CNa * (xCP - xCG)) sets the detector's time constant.
				// A large instantaneous AOA (recorded, OR #3093; fixed stall angle) is
				// still reported, at LOW priority, but not for a separated stage, whose
				// fall at large AOA is expected. The detector's time is the status time
				// after the step, its data the branch's last (k1) row, as upstream.
				// Inhibited if already tumbling, parachutes deployed, or on the ground
				if (!currentStatus.isTumbling() &&
					(currentStatus.getDeployedRecoveryDevices().size() == 0) &&
					!currentStatus.isLanded()) {
					final FlightDataBranch branch = currentStatus.getFlightDataBranch();
					final double aoa = branch.getLast(FlightDataType.TYPE_AOA);
					final double stallAngle =
						currentStatus.getSimulationConditions().getAerodynamicCalculator().getStallAngle();
					// Air-relative speed, recovered from the recorded Mach number and
					// speed of sound of the same row.
					final double airSpeed = branch.getLast(FlightDataType.TYPE_MACH_NUMBER)
							* branch.getLast(FlightDataType.TYPE_SPEED_OF_SOUND);

					final boolean tumbling = currentStatus.getTumbleDetector().update(
							currentStatus.getSimulationTime(),
							currentStatus.isLaunchRodCleared(),
							aoa,
							airSpeed,
							branch.getLast(FlightDataType.TYPE_AIR_DENSITY),
							branch.getLast(FlightDataType.TYPE_NATURAL_FREQUENCY));

					// PATCH (TUMBLE-GATE-1): under thrust the detector's verdict always stands, so
					// a rocket that turns over while its motor burns is stopped as before.
					// The thrust is asked last: the question adds to the nozzle fade's step counters.
					if (tumbling && (!staysNoseFirst(branch) || ((RK4SimulationStepper) flightStepper)
							.calculateEventThrust(currentStatus) > THRUST_TUMBLE_CONDITION)) {
						currentStatus.addEvent(new FlightEvent(FlightEvent.Type.TUMBLE, currentStatus.getSimulationTime()));
					} else if (aoa > stallAngle
							&& !currentStatus.isSeparatedStage()
							&& currentStatus.recordWarnings()) {
						currentStatus.addWarning(new Warning.LargeAOA(aoa));
					}
				}

				// If I'm on the ground and have no events in the queue, I'm done
				if (currentStatus.isLanded() && currentStatus.getEventQueue().isEmpty())
					currentStatus.addEvent(new FlightEvent(FlightEvent.Type.SIMULATION_END, currentStatus.getSimulationTime()));

				previousSimulationTime = currentStatus.getSimulationTime();
			}
		} catch (SimulationException e) {
			
			SimulationListenerHelper.fireEndSimulation(currentStatus, e);

			// Add FlightEvent for exception.
			currentStatus.getFlightDataBranch().addEvent(new FlightEvent(FlightEvent.Type.EXCEPTION, currentStatus.getSimulationTime(), currentStatus.getConfiguration().getRocket(), e.getLocalizedMessage()));

			flightData.getWarningSet().addAll(currentStatus.getWarnings());
			
			throw e;
		}
	}	
	
	/**
	 * Handles events occurring during the flight from the event queue.
	 * Each event that has occurred before or at the current simulation time is
	 * processed.  Suitable events are also added to the flight data.
	 */
	private boolean handleEvents(SimulationConditions simulationConditions) throws SimulationException {
		boolean ret = true;
		FlightEvent event;

		log.trace("HandleEvents: current branch = " + currentStatus.getFlightDataBranch().getName());
		for (event = nextEvent(); event != null; event = nextEvent()) {
			log.trace("Obtained event from queue:  " + event.toString());
			// PERF PATCH (2026-12-25, patches/LEDGER.md): upstream traces the whole
			// remaining queue here. The text was built for every event even though
			// nothing prints it, so its cost grew with the square of the queue.

			// Check for motor ignition events, add ignition events to queue
			for (MotorClusterState state : currentStatus.getActiveMotors() ){
				if (state.testForIgnition(currentStatus.getConfiguration(), event)) {

					MotorMount mount = state.getMount();
					MotorConfiguration motorInstance = mount.getMotorConfig(this.fcid);

					final double ignitionTime = currentStatus.getSimulationTime() + motorInstance.getIgnitionDelay();

					// TODO:  this event seems to get enqueue'd multiple times ...
					log.info("Queueing Ignition Event for: "+state.toDescription()+" @: "+ignitionTime);
					//log.info("     Because of "+event.getShapeType().name()+" @"+event.getTime()+" from: "+event.getSource().getName());

					currentStatus.addEvent(new FlightEvent(FlightEvent.Type.IGNITION, ignitionTime, (RocketComponent) mount, state ));
				}
			}
			
			// Call simulation listeners, allow aborting event handling
			if (!SimulationListenerHelper.fireHandleFlightEvent(currentStatus, event)) {
				continue;
			}
			
			if (event.getType() == FlightEvent.Type.RECOVERY_DEVICE_DEPLOYMENT) {
				RecoveryDevice device = (RecoveryDevice) event.getSource();
				if (!SimulationListenerHelper.fireRecoveryDeviceDeployment(currentStatus, device)) {
					continue;
				}
			}
			
			
			// Check for stage separation event
			for (AxialStage stage : currentStatus.getConfiguration().getActiveStages()) {
				int stageNo = stage.getStageNumber();
				if (stageNo == 0)
					continue;

				StageSeparationConfiguration separationConfig = stage.getSeparationConfigurations().get(this.fcid);
				if (separationConfig.getSeparationEvent().isSeparationEvent(separationConfig, event, stage)) {
					currentStatus.addEvent(new FlightEvent(FlightEvent.Type.STAGE_SEPARATION,
							event.getTime() + separationConfig.getSeparationDelay(), stage));
				}
			}
			
			
			// Check for recovery device deployment, add events to queue
			// TODO: LOW: check if deprecated function getActiveComponents needs to be replaced
			for (RocketComponent c : currentStatus.getConfiguration().getActiveComponents()) {
				if (!(c instanceof RecoveryDevice))
					continue;
				// OR #2092 / PR #3204 (patch): a recovery device can only deploy once, so ignore
				// any further triggers (for example a second motor's ejection charge in the same
				// airframe).
				if (currentStatus.getDeployedRecoveryDevices().contains(c))
					continue;
				DeploymentConfiguration deployConfig = ((RecoveryDevice) c).getDeploymentConfigurations().get(this.fcid);
				if (deployConfig.isActivationEvent(event, c)) {
					// Delay event by at least 1ms to allow stage separation to occur first
					currentStatus.addEvent(new FlightEvent(FlightEvent.Type.RECOVERY_DEVICE_DEPLOYMENT,
							event.getTime() + Math.max(0.001, deployConfig.getDeployDelay()), c));
				}
			}
			
			// Handle event
			log.trace("Handling event " + event);
			switch (event.getType()) {

				case LAUNCH: {
					currentStatus.getFlightDataBranch().addEvent(event);
					break;
				}

				case IGNITION: {
					MotorClusterState motorState = (MotorClusterState) event.getData();

					// If there are multiple ignition events (as is the case if the preceding stage
					// has several burnout events, for instance)
					// We get multiple ignition events for the upper stage motor. Ignore are all
					// after the first.
					if (motorState.getIgnitionTime() < currentStatus.getSimulationTime()) {
						log.info("Ignoring motor " + motorState.toDescription() + " ignition event @"
								+ currentStatus.getSimulationTime());
						continue;
					}
					log.info("  Igniting motor: " + motorState.toDescription() + " @"
							+ currentStatus.getSimulationTime());
					// reset() sets the ignition time to +Infinity, a fresh state to NaN: either means not yet lit.
					double priorIgnition = motorState.getIgnitionTime();
					boolean firstIgnition = Double.isNaN(priorIgnition) || Double.isInfinite(priorIgnition);
					motorState.ignite(event.getTime());
					AxialStage motorStage = ((RocketComponent) motorState.getMount()).getStage();
					if (firstIgnition && motorStage != null && motorStage.getNozzleExitDiameter() > 0.0) {
						currentStatus.getFlightDataBranch().addNozzledCurveImpulse(
								motorState.motorCount * motorState.getMotor().getTotalImpulseEstimate());
					}

					// Ignite the motor
					currentStatus.setMotorIgnited(true);
					currentStatus.getFlightDataBranch().addEvent(event);

					// ... ignite ...uhh, again?
					// TBH, I'm not sure what this call is for. It seems to be mostly a bunch of
					// event distribution.
					MotorConfigurationId motorId = motorState.getID();
					MotorMount mount = (MotorMount) event.getSource();
					if (!SimulationListenerHelper.fireMotorIgnition(currentStatus, motorId, mount, motorState)) {
						continue;
					}

				// Queue an altitude event for every point in the thrust curve to set the RK4 simulation time
				// steps
				ThrustCurveMotor motor = (ThrustCurveMotor) motorState.getMotor();
				double[] timePoints = motor.getTimePoints();
				for (double point : timePoints) {
					// The motor curve uses the recorded ignition time, even if RK4 stepped past it.
					double knotTime = motorState.getIgnitionTime() + point;
					if (knotTime >= currentStatus.getSimulationTime()) {
						currentStatus.addEvent(new FlightEvent(FlightEvent.Type.ALTITUDE, knotTime, event.getSource(), null));
					}
				}

				// and queue up the burnout for this motor, as well.
				double duration = motorState.getBurnTime();
				double burnout = currentStatus.getSimulationTime() + duration;
				currentStatus.addEvent(new FlightEvent(FlightEvent.Type.BURNOUT, burnout,
							event.getSource(), motorState ));
				break;
			}

			case LIFTOFF: {
				// Mark lift-off as occurred
				currentStatus.setLiftoff(true);
				currentStatus.getFlightDataBranch().addEvent(event);
				break;
			}

			case LAUNCHROD: {
				// Mark launch rod as cleared
				currentStatus.setLaunchRodCleared(true);
				currentStatus.getFlightDataBranch().addEvent(event);
				break;
			}

			case BURNOUT: {
				// If motor burnout occurs without lift-off, abort
				if (!currentStatus.isLiftoff()) {
					currentStatus.abortSimulation(SimulationAbort.Cause.NO_LIFTOFF);
				}

				// Add ejection charge event
				MotorClusterState motorState = (MotorClusterState) event.getData();
				motorState.burnOut( event.getTime() );

				AxialStage stage = motorState.getMount().getStage();
				//log.debug( " adding EJECTION_CHARGE event for motor "+motorState.getMotor().getDesignation()+" on stage "+stage.getStageNumber()+": "+stage.getName());
				log.debug( " detected Motor Burnout for motor "+motorState.getMotor().getDesignation()+"@ "+event.getTime()+"  on stage "+stage.getStageNumber()+": "+stage.getName());

				double delay = motorState.getEjectionDelay();
				if ( motorState.hasEjectionCharge() ){
					currentStatus.addEvent(new FlightEvent(FlightEvent.Type.EJECTION_CHARGE, currentStatus.getSimulationTime() + delay,
							stage, event.getData()));
				}
				currentStatus.getFlightDataBranch().addEvent(event);
				break;
			}
			
			case EJECTION_CHARGE: {
				MotorClusterState motorState = (MotorClusterState) event.getData();
				motorState.expend( event.getTime() );
				currentStatus.getFlightDataBranch().addEvent(event);
				break;
			}
			
			case STAGE_SEPARATION: {
				RocketComponent boosterStage = event.getSource();
				final int stageNumber = boosterStage.getStageNumber();
				log.debug("separating at stage " + stageNumber);

					if (currentStatus.getConfiguration().isStageActive(stageNumber - 1)) {
						// Record the event.
						currentStatus.getFlightDataBranch().addEvent(event);

						// If I've got something other than one active stage below the separation point,
						// flag a warning
						int numActiveBelow = 0;
						for (int i = stageNumber; i < currentStatus.getConfiguration().getStageCount(); i++) {
							if (currentStatus.getConfiguration().isStageActive(i)) {
								numActiveBelow++;
							}
						}
						if (numActiveBelow != 1) {
							currentStatus.addWarning(Warning.SEPARATION_ORDER);
						}

					// If I haven't cleared the rail yet, flag a warning
					if (!currentStatus.isLaunchRodCleared()) {
						currentStatus.addWarning(Warning.EARLY_SEPARATION);
					}

					// Create a new simulation branch for the booster
					SimulationStatus boosterStatus = new SimulationStatus(currentStatus);
					// PATCH (OR #3183): the booster branch is a separated stage (its large-AOA
					// fall is expected, so it raises no LargeAOA warning); the continuing
					// sustainer is not marked.
					boosterStatus.setSeparatedStage(true);

					// Prepare the new simulation branch
					boosterStatus.setFlightDataBranch(new FlightDataBranch(boosterStage.getName(), boosterStage, currentStatus.getFlightDataBranch()));
					boosterStatus.getFlightDataBranch().addEvent(event);

						// Mark the current status as having dropped the current stage and all stages
						// below it
						currentStatus.getConfiguration().clearStagesBelow(stageNumber);
						currentStatus.removeUnattachedEvents();
						
						// Mark the booster status as having no active stages above
						boosterStatus.getConfiguration().clearStagesAbove(stageNumber);
						boosterStatus.removeUnattachedEvents();
						
						toSimulate.push(boosterStatus);

					// Make sure upper stages can still be simulated
					checkGeometry(currentStatus);
					
					// PATCH(teavm-format-g): "%g" -> "%s" — TeaVM's Formatter lacks the %g
					// conversion and throws on every stage separation. Log-only; no physics.
					log.info(String.format("==>> @ %s; from Branch: %s ---- Branching: %s ---- \n",
										   Double.toString(currentStatus.getSimulationTime()),
										   currentStatus.getFlightDataBranch().getName(), boosterStatus.getFlightDataBranch().getName()));
				} else {
					log.debug("upper stage is not active; not performing separation");
				}
				
				break;
			}
			
			case APOGEE:
				// Mark apogee as reached
				currentStatus.setApogeeReached(true);
				currentStatus.getFlightDataBranch().addEvent(event);
				// This apogee event might be the optimum if recovery has not already happened.
				if (currentStatus.getDeployedRecoveryDevices().size() == 0) {
					currentStatus.getFlightDataBranch().setOptimumAltitude(currentStatus.getMaxAlt());
					currentStatus.getFlightDataBranch().setTimeToOptimumAltitude(currentStatus.getMaxAltTime());
				}
				break;

			case RECOVERY_DEVICE_DEPLOYMENT:
				RocketComponent c = event.getSource();
				int n = c.getStageNumber();

				// Ignore event if stage not active, or if the device is already deployed.
				// OR #2092 / PR #3204 (patch): the latter can still happen after the check made
				// when the event was queued, since two motors may fire their ejection charges at
				// the very same instant. (The listener callbacks above still see the duplicate.)
				if (currentStatus.getConfiguration().isStageActive(n) &&
						!currentStatus.getDeployedRecoveryDevices().contains(c)) {
					// TODO: HIGH: Check stage activeness for other events as well?

					// Check whether any motor in the active stages is active anymore
					for (MotorClusterState state : currentStatus.getActiveMotors() ) {
						if (state.getThrust(currentStatus.getSimulationTime()) > MathUtil.EPSILON) {
							currentStatus.abortSimulation(SimulationAbort.Cause.DEPLOY_UNDER_THRUST);
						}
					}

					// Check for launch rod
					if (!currentStatus.isLaunchRodCleared()) {
						currentStatus.addWarning(Warning.RECOVERY_LAUNCH_ROD);
					}

					// Check current velocity
					if (currentStatus.getRocketVelocity().length() > 20) {
						currentStatus.addWarning(new Warning.HighSpeedDeployment(currentStatus.getRocketVelocity().length(), c));
					}

					currentStatus.setLiftoff(true);
					currentStatus.getDeployedRecoveryDevices().add((RecoveryDevice) c);

					// If we haven't already reached apogee, then we need to compute the actual coast time
					// to determine the optimum altitude.
					if (!currentStatus.isApogeeReached()) {
						FlightData coastStatus = computeCoastTime();

							currentStatus.getFlightDataBranch().setOptimumAltitude(coastStatus.getMaxAltitude());
							currentStatus.getFlightDataBranch().setTimeToOptimumAltitude(coastStatus.getTimeToApogee());
						}

					// switch to landing stepper (unless we're already on the ground)
					if (!currentStatus.isLanded()) {
						currentStepper = landingStepper;
						currentStatus = currentStepper.initialize(currentStatus);
					}
					
					currentStatus.getFlightDataBranch().addEvent(event);
				}
				log.debug("deployed recovery devices: " + currentStatus.getDeployedRecoveryDevices().size()	);
				break;
			
			case GROUND_HIT:
				currentStatus.setLanded(true);

				// take one last simulation step so we can save current
				// status and compute parameters at the instant of impact
				currentStepper.step(currentStatus, Double.NaN);
				
				currentStepper = groundStepper;
				currentStatus = currentStepper.initialize(currentStatus);
				
				currentStatus.getFlightDataBranch().addEvent(event);
				break;
			
			case SIM_ABORT:
				ret = false;

				// store current status to flight data.  Don't take one last simulation step,
				// as the SIM_ABORT may well be to avoid an exception
				currentStatus.storeData();
				
				currentStatus.getFlightDataBranch().addEvent(event);
				break;

			case SIMULATION_END:
				ret = false;
				currentStatus.getFlightDataBranch().addEvent(event);
				break;
			
			case ALTITUDE:
				// nothing special needs to be done for this event
				break;
			
			case TUMBLE:
				// Inhibit if we've deployed a parachute or we're on the ground
				if ((currentStatus.getDeployedRecoveryDevices().size() > 0) || currentStatus.isLanded())
					break;
				
				// PATCH (OR #3375 / PR #3382, narrow port; see patches/LEDGER.md): judge
				// thrust at the time the TUMBLE is HANDLED, from the active motors, with the
				// same pressure-thrust and listener path RK4 flies - not the last recorded
				// sample, which may predate burnout (stale-high: a coasting rocket aborted
				// TUMBLE_UNDER_THRUST) or ignition (stale-low). The flight stepper is used for
				// its thrust arithmetic only; it is not stepped or re-initialised, so this is
				// valid whichever stepper is current. RECOVERY_DEVICE_DEPLOYMENT keeps its own,
				// unchanged policy (any motor's curve thrust > MathUtil.EPSILON); upstream's
				// change of that threshold is deliberately NOT ported.
				final boolean tooMuchThrust = ((RK4SimulationStepper) flightStepper)
						.calculateEventThrust(currentStatus) > THRUST_TUMBLE_CONDITION;
				if (tooMuchThrust) {
					currentStatus.abortSimulation(SimulationAbort.Cause.TUMBLE_UNDER_THRUST);
				} else {
					currentStepper = tumbleStepper;
					currentStatus = currentStepper.initialize(currentStatus);
					
					currentStatus.setTumbling(true);
					currentStatus.getFlightDataBranch().addEvent(event);
				}
				break;
			}

			// If I get an event other than ALTITUDE and SIMULATION_END after I'm on the ground, there's a problem
			if (currentStatus.isLanded() &&
				(event.getType() != FlightEvent.Type.GROUND_HIT) &&
				(event.getType() != FlightEvent.Type.ALTITUDE) &&
				(event.getType() != FlightEvent.Type.SIMULATION_END))
				currentStatus.addWarning(new Warning.EventAfterLanding(event));
		}

		if (currentStatus.getSimulationTime() >= simulationConditions.getMaxSimulationTime()) {
			ret = false;
			log.error("Simulation hit max time (" + RK4SimulationStepper.RECOMMENDED_MAX_TIME + "s): aborting.");
			currentStatus.getFlightDataBranch()
					.addEvent(new FlightEvent(FlightEvent.Type.SIMULATION_END, currentStatus.getSimulationTime()));
		}
		
		
		// If no motor has ignited, abort
		if (!currentStatus.isMotorIgnited()) {
			// TODO MEDIUM: display this as a warning to the user (e.g. highlight the cell in the simulation panel in red and a hover: 'make sure the motor ignition is correct' or something)
			currentStatus.abortSimulation(SimulationAbort.Cause.NO_MOTORS_FIRED);
		}
		
		return ret;
	}
	

	
	/**
	 * Return the next flight event to handle, or null if no more events should be
	 * handled.
	 * This method jumps the simulation time forward in case no motors have been
	 * ignited
	 * The flight event is removed from the event queue.
	 *
	 * @return the flight event to handle, or null
	 */
	private FlightEvent nextEvent() {
		EventQueue queue = currentStatus.getEventQueue();
		FlightEvent event = queue.peek();
		if (event == null)
			return null;
		
		// Jump to event if no motors have been ignited
		if (!currentStatus.isMotorIgnited() &&
				event.getTime() > currentStatus.getSimulationTime()) {
			currentStatus.setSimulationTime(event.getTime());
		}
		if (event.getTime() <= currentStatus.getSimulationTime()) {
			return queue.poll();
		} else {
			return null;
		}
	}

	// we need to check geometry to make sure we can simulate the active
	// stages in a simulation branch when the branch starts executing, and
	// whenever a stage separation occurs
	private void checkGeometry(SimulationStatus currentStatus) throws SimulationException {
		
		// Active stages have total length of 0.
		if (currentStatus.getConfiguration().getLengthAerodynamic() < MathUtil.EPSILON) {
			currentStatus.abortSimulation(SimulationAbort.Cause.ACTIVE_LENGTH_ZERO);
		}

		// test -- force an exception if we aren't the sustainer
		// if (currentStatus.getConfiguration().isStageActive(0)) {
		//    throw new SimulationCalculationException("test", currentStatus.getFlightDataBranch());
		// }

		// Can't calculate stability.  If it's the sustainer we'll abort; if a booster
		// we'll just transition to tumbling (if it's a booster and under thrust code elsewhere
		// will abort).
		if (currentStatus.getSimulationConditions().getAerodynamicCalculator()
			.getCP(currentStatus.getConfiguration(),
				   new FlightConditions(currentStatus.getConfiguration()),
				   new WarningSet()).weight < MathUtil.EPSILON) {
			if (currentStatus.getConfiguration().isStageActive(0)) {
				currentStatus.abortSimulation(SimulationAbort.Cause.NO_CP);
			} else {
				currentStatus.addEvent(new FlightEvent(FlightEvent.Type.TUMBLE, currentStatus.getSimulationTime()));
			}
		}
	}
	
	private void checkNaN() throws SimulationException {
		double d = 0;
		boolean b = false;
		d += currentStatus.getSimulationTime();
		b |= currentStatus.getRocketPosition().isNaN();
		b |= currentStatus.getRocketVelocity().isNaN();
		b |= currentStatus.getRocketOrientationQuaternion().isNaN();
		b |= currentStatus.getRocketRotationVelocity().isNaN();
		d += currentStatus.getEffectiveLaunchRodLength();
		
		if (Double.isNaN(d) || b) {
			log.error("Simulation resulted in NaN value:" +
					" simulationTime=" + currentStatus.getSimulationTime() +
					" rocketPosition=" + currentStatus.getRocketPosition() +
					" rocketVelocity=" + currentStatus.getRocketVelocity() +
					" rocketOrientationQuaternion=" + currentStatus.getRocketOrientationQuaternion() +
					" rocketRotationVelocity=" + currentStatus.getRocketRotationVelocity() +
					" effectiveLaunchRodLength=" + currentStatus.getEffectiveLaunchRodLength());
			throw new SimulationCalculationException(trans.get("BasicEventSimulationEngine.error.NaNResult"),
													 currentStatus.getFlightDataBranch());
		}
	}
	
	private FlightData computeCoastTime() throws SimulationException {
		try {
			SimulationConditions conds = currentStatus.getSimulationConditions().clone();
			conds.getSimulationListenerList().add(OptimumCoastListener.INSTANCE);
			BasicEventSimulationEngine coastEngine = new BasicEventSimulationEngine();
		
			coastEngine.simulate(conds);
			return coastEngine.getFlightData();
		} catch (SimulationException e) {
			throw e;
		} catch (Exception e) {
			log.warn("Exception computing coast time: ", e);
			return null;
		}
	}

	public FlightData getFlightData() {
		return flightData;
	}
}
