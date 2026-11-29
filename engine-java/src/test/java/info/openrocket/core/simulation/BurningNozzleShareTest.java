package info.openrocket.core.simulation;

import static org.junit.jupiter.api.Assertions.*;
import java.util.ArrayList;
import org.junit.jupiter.api.Test;
import info.openrocket.core.aerodynamics.FlightConditions;
import info.openrocket.core.logging.WarningSet;
import info.openrocket.core.motor.IgnitionEvent;
import info.openrocket.core.motor.Motor;
import info.openrocket.core.rocketcomponent.ClusterConfiguration;
import info.openrocket.core.rocketcomponent.InnerTube;
import info.openrocket.core.rocketcomponent.RocketComponent;
import info.openrocket.core.rocketcomponent.PodSet;
import info.openrocket.core.rocketcomponent.BodyTube;
import info.openrocket.core.rocketcomponent.AxialStage;
import info.openrocket.core.rocketcomponent.ParallelStage;
import info.openrocket.core.util.Coordinate;

/** S7b-2: actual motor states, pressure thrust and base drag at fixed conditions. */
class BurningNozzleShareTest {
    private static final class Fixture {
        final EventThrustTest.Fixture f = EventThrustTest.reference();
        final InnerTube shortMount = new InnerTube();
        final SimulationStatus status;
        final ArrayList<MotorClusterState> motors;
        final AxialStage nozzleStage;

        Fixture(boolean weighted, double delay) {
            this(weighted, delay, false);
        }

        Fixture(boolean weighted, double delay, boolean podsOnly) {
            this(weighted, delay, podsOnly, 1);
        }

        Fixture(boolean weighted, double delay, boolean podsOnly, int stageCopies) {
            f.stage.setNozzleExitDiameter(0.01);
            f.body.addChild(shortMount);
            shortMount.setMotorMount(true);
            shortMount.setClusterConfiguration(ClusterConfiguration.CONFIGURATIONS[4]); // three copies
            EventThrustTest.installMotor(f, f.mount, new double[] {0, 0.01, 3.99, 4},
                    new double[] {0, 32, 32, 0}, IgnitionEvent.LAUNCH, Motor.PLUGGED_DELAY);
            EventThrustTest.installMotor(f, shortMount, new double[] {0, 0.01, 0.99, 1},
                    new double[] {0, 16, 16, 0}, IgnitionEvent.LAUNCH, Motor.PLUGGED_DELAY);
            if (weighted) {
                f.mount.setNozzleExitWeight(4);
                shortMount.setNozzleExitWeight(1);
            }
            if (podsOnly) {
                for (InnerTube mount : new InnerTube[] {f.mount, shortMount}) {
                    f.body.removeChild(mount);
                    PodSet pod = new PodSet(); pod.setInstanceCount(1); f.body.addChild(pod);
                    BodyTube body = new BodyTube(0.1, 0.012, 0.001); pod.addChild(body); body.addChild(mount);
                }
            }
            if (stageCopies > 1) {
                ParallelStage parallel = new ParallelStage(); parallel.setInstanceCount(stageCopies);
                f.body.addChild(parallel);
                BodyTube body = new BodyTube(0.1, 0.012, 0.001); parallel.addChild(body);
                for (InnerTube mount : new InnerTube[] {f.mount, shortMount}) {
                    f.body.removeChild(mount); body.addChild(mount);
                }
                f.stage.setNozzleExitDiameter(0); parallel.setNozzleExitDiameter(0.01);
                nozzleStage = parallel;
            } else {
                nozzleStage = f.stage;
            }
            SimulationConditions conditions = EventThrustTest.conditions(f, 0.05);
            conditions.setAerodynamicCalculator(EventThrustTest.calculator("kbf"));
            status = new SimulationStatus(f.rocket.getSelectedConfiguration(), conditions);
            status.setRocketPosition(new Coordinate(0, 0, 1000));
            motors = new ArrayList<>(status.getActiveMotors());
            assertEquals(2, motors.size());
            for (MotorClusterState motor : motors) {
                motor.ignite(motor.getMount() == shortMount ? delay : 0);
            }
        }

        FlightConditions at(double time) {
            status.setSimulationTime(time);
            FlightConditions c = new FlightConditions(status.getConfiguration());
            c.setMach(0.3); c.setAOA(0);
            AbstractSimulationStepper.applyThrustState(status, c);
            return c;
        }

        double thrust(double time) throws Exception {
            at(time);
            return new RK4SimulationStepper().calculateEventThrust(status);
        }

        double base(FlightConditions c) {
            return status.getSimulationConditions().getAerodynamicCalculator()
                    .getAerodynamicForces(status.getConfiguration(), c, new WarningSet()).getBaseCD();
        }
    }

    @Test void unequalBurnoutUsesWeightedCopiesForBothHalves() throws Exception {
        Fixture weighted = new Fixture(true, 0), legacy = new Fixture(false, 0);
        assertEquals(1.0, weighted.at(0.5).getStageBurningShare(0));
        assertEquals(legacy.thrust(0.5), weighted.thrust(0.5));
        assertEquals(legacy.base(legacy.at(0.5)), weighted.base(weighted.at(0.5)));
        FlightConditions c = weighted.at(2);
        double share = 4.0 / 7.0;
        assertEquals(share, c.getStageBurningShare(0), 1e-15);
        double curve = weighted.motors.stream().mapToDouble(m -> m.getThrust(2)).sum();
        assertEquals((legacy.thrust(2) - curve) * share, weighted.thrust(2) - curve, 1e-12,
                "N: subtraction of curve from rounded force");
        FlightConditions coast = c.clone(); coast.setThrustingStages(new java.util.HashSet<>());
        double off = weighted.base(coast);
        assertEquals((off - legacy.base(legacy.at(2))) * share, off - weighted.base(c), 1e-13,
                "dimensionless base Cd: same conditions and geometric exit budget");
        assertEquals(0.0, weighted.at(5).getStageBurningShare(0));
    }

    @Test void delayedIgnitionAndMissingWeightsPreserveTheContract() throws Exception {
        Fixture delayed = new Fixture(true, 1);
        assertEquals(4.0 / 7.0, delayed.at(0.5).getStageBurningShare(0), 1e-15);
        assertEquals(1.0, delayed.at(1.5).getStageBurningShare(0));
        delayed.shortMount.setNozzleExitWeight(Double.NaN);
        assertEquals(1.0, delayed.at(0.5).getStageBurningShare(0));
    }

    @Test void oversizedWeightsFallBackToFiniteLegacyForces() throws Exception {
        for (double weight : new double[] {1e308, 750000, 300000}) {
            Fixture f = new Fixture(true, 0), legacy = new Fixture(false, 0);
            // Huge raw weight, copies over the cap, then only the stage sum over the cap.
            f.f.mount.setNozzleExitWeight(weight);
            f.shortMount.setNozzleExitWeight(weight);
            assertEquals(1.0, f.at(2).getStageBurningShare(0));
            assertTrue(Double.isFinite(f.thrust(2)));
            assertEquals(legacy.thrust(2), f.thrust(2));
            assertEquals(legacy.base(legacy.at(2)), f.base(f.at(2)));
        }
    }

    @Test void podsOnlyReliefUsesTheSameBurningArea() {
        Fixture weighted = new Fixture(true, 0, true), legacy = new Fixture(false, 0, true);
        FlightConditions c = weighted.at(2), coast = c.clone();
        coast.setThrustingStages(new java.util.HashSet<>());
        double off = weighted.base(coast);
        double fullCredit = off - legacy.base(legacy.at(2));
        assertTrue(fullCredit > 0, "pod terminal bases must receive relief");
        assertEquals(fullCredit * (4.0 / 7.0), off - weighted.base(c), 1e-13,
                "dimensionless base Cd, no capacity saturation for this small exit");
    }

    @Test void zeroWeightIsAnExcludedAutomaticExitRatherThanALegacyCaller() {
        Fixture f = new Fixture(true, 0);
        f.shortMount.setNozzleExitWeight(0);
        assertEquals(1.0, f.at(2).getStageBurningShare(0));
        f.shortMount.setNozzleExitWeight(Double.NaN);
        assertEquals(1.0, f.at(2).getStageBurningShare(0));
        // Distinguish zero from missing with only the short motors burning.
        f.f.mount.setNozzleExitWeight(0);
        f.shortMount.setNozzleExitWeight(1);
        assertEquals(0.0, f.at(2).getStageBurningShare(0));
    }

    @Test void parallelStageCopiesPreserveTheWeightedShareAndPressureBudget() throws Exception {
        Fixture weighted = new Fixture(true, 0, false, 2), legacy = new Fixture(false, 0, false, 2);
        assertEquals(2, weighted.nozzleStage.getComponentLocations().length);
        assertEquals(4.0 / 7.0, weighted.at(2).getStageBurningShare(weighted.nozzleStage.getStageNumber()), 1e-15);
        double curve = weighted.motors.stream().mapToDouble(m -> m.getThrust(2)).sum();
        assertEquals((legacy.thrust(2) - curve) * (4.0 / 7.0), weighted.thrust(2) - curve, 1e-12, "N");
        assertEquals(legacy.thrust(0.5), weighted.thrust(0.5));
    }

    @Test void singleMotorAndAllBurningHaveExactIdentityAndCloneIndependence() throws Exception {
        Fixture weighted = new Fixture(true, 0), legacy = new Fixture(false, 0);
        for (MotorClusterState motor : weighted.motors) {
            ((RocketComponent) motor.getMount()).setNozzleExitWeight(0.1);
        }
        assertEquals(legacy.thrust(0.25), weighted.thrust(0.25));
        FlightConditions source = weighted.at(2), clone = source.clone();
        clone.setThrustingStages(new java.util.HashSet<>());
        assertEquals(0.25, source.getStageBurningShare(0), 1e-15);
        assertEquals(0, clone.getStageBurningShare(0));
        EventThrustTest.Fixture f = EventThrustTest.reference();
        EventThrustTest.installMotor(f, f.mount, EventThrustTest.TIMES, EventThrustTest.THRUSTS,
                IgnitionEvent.LAUNCH, Motor.PLUGGED_DELAY);
        f.stage.setNozzleExitDiameter(0.01);
        SimulationConditions conditions = EventThrustTest.conditions(f, 0.05);
        conditions.setAerodynamicCalculator(EventThrustTest.calculator("kbf"));
        SimulationStatus s = new SimulationStatus(f.rocket.getSelectedConfiguration(), conditions);
        s.getActiveMotors().iterator().next().ignite(0); s.setSimulationTime(0.5);
        s.setRocketPosition(new Coordinate(0, 0, 1000));
        RK4SimulationStepper stepper = new RK4SimulationStepper();
        double before = stepper.calculateEventThrust(s);
        f.mount.setNozzleExitWeight(0.1);
        assertEquals(before, stepper.calculateEventThrust(s));
    }
}
