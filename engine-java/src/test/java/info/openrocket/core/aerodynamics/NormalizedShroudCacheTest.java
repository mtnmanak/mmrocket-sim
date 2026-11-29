package info.openrocket.core.aerodynamics;

import static org.junit.jupiter.api.Assertions.*;

import api.OrkEngine;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.List;
import org.junit.jupiter.api.Test;
import info.openrocket.core.logging.WarningSet;
import info.openrocket.core.rocketcomponent.AxialStage;
import info.openrocket.core.rocketcomponent.FlightConfiguration;
import info.openrocket.core.rocketcomponent.Rocket;

/** Direct cache contracts are not exposed by the app/TeaVM bridge. */
class NormalizedShroudCacheTest {
    private static Rocket rocket() {
        return OrkEngine.getRocketForTesting(OrkEngine.buildRocket("""
            {"components":[
              {"type":"stage","children":[
                {"type":"nosecone","length":0.15,"aftRadius":0.025,"thickness":0.001},
                {"type":"bodytube","length":0.4,"outerRadius":0.025,"thickness":0.001,"children":[
                  {"type":"railbutton","overrideCD":0.03,"overrideCDBodyRatio":0.08,
                   "overrideCDBodyNormalized":true,"launchGuide":false}]}]},
              {"type":"stage","children":[
                {"type":"bodytube","length":0.2,"outerRadius":0.05,"thickness":0.001}]}]}
            """));
    }

    private static double scale(BarrowmanCalculator calculator, FlightConfiguration configuration) throws Exception {
        Method method = BarrowmanCalculator.class.getDeclaredMethod("normalizedBodyScale", FlightConfiguration.class);
        method.setAccessible(true);
        return (Double) method.invoke(calculator, configuration);
    }

    @Test void firstAllActiveForceAnalysisRetainsItsCalculatorMap() throws Exception {
        Rocket rocket = rocket();
        FlightConfiguration configuration = rocket.getSelectedConfiguration();
        BarrowmanCalculator calculator = new BarrowmanCalculator();
        FlightConditions conditions = new FlightConditions(configuration);
        conditions.setMach(0.3);
        conditions.setAOA(0);
        calculator.getForceAnalysis(configuration, conditions, new WarningSet());
        Field map = BarrowmanCalculator.class.getDeclaredField("calcMap");
        map.setAccessible(true);
        assertNotNull(map.get(calculator), "normalization must not void the in-progress force-analysis map");
    }

    /** A configuration with legal noncontiguous stage identities. */
    private static class SparseConfiguration extends FlightConfiguration {
        private List<AxialStage> ownStages;
        private int activeNumber = 3;

        SparseConfiguration(Rocket rocket) {
            super(rocket);
            AxialStage a = new AxialStage(), b = new AxialStage();
            a.setStageNumber(0); b.setStageNumber(3);
            ownStages = List.of(a, b);
        }

        @Override public List<AxialStage> getAllStages() {
            return ownStages == null ? super.getAllStages() : ownStages;
        }

        @Override public boolean isStageActive(int number) {
            if (ownStages == null) return super.isStageActive(number);
            assertTrue(number == 0 || number == 3, "must query the configuration's own stage numbers");
            return activeNumber == -1 || activeNumber == number;
        }

        @Override public FlightConfiguration clone() {
            SparseConfiguration copy = new SparseConfiguration(getRocket());
            copy.activeNumber = activeNumber;
            return copy;
        }

        @Override public void setAllStages() { activeNumber = -1; }
    }

    @Test void stageKeyUsesActualNumbersAndSeparatesTheirCachedReferences() throws Exception {
        SparseConfiguration configuration = new SparseConfiguration(rocket());
        BarrowmanCalculator calculator = new BarrowmanCalculator() {
            @Override protected double bodyReferenceCD(FlightConfiguration c) {
                double sum = 0;
                for (AxialStage stage : c.getAllStages()) {
                    if (c.isStageActive(stage.getStageNumber())) sum += stage.getStageNumber() + 1;
                }
                return sum;
            }
        };
        // Synthetic reference coefficients isolate stage identity from physics.
        assertEquals(5.0 / 4, scale(calculator, configuration), 0);
        configuration.activeNumber = 0;
        assertEquals(5.0, scale(calculator, configuration), 0);
        configuration.activeNumber = 3;
        assertEquals(5.0 / 4, scale(calculator, configuration), 0);
    }

    @Test void fullReferenceExplicitlyInvalidatesAlreadyPopulatedCloneGeometry() throws Exception {
        Rocket rocket = rocket();
        FlightConfiguration live = new FlightConfiguration(rocket) {
            @Override public FlightConfiguration clone() {
                FlightConfiguration copy = new FlightConfiguration(getRocket());
                copy.copyStageActiveness(this);
                // Reproduce a clone implementation that retains valid live caches.
                copy.getReferenceLength();
                copy.getLengthAerodynamic();
                return copy;
            }
        };
        live.clearStage(1);
        FlightConfiguration full = new FlightConfiguration(rocket);
        full.setAllStages();
        double expected = full.getReferenceLength() / live.getReferenceLength();
        assertTrue(expected > 1, "different full/live references are required");
        BarrowmanCalculator calculator = new BarrowmanCalculator() {
            @Override protected double bodyReferenceCD(FlightConfiguration c) {
                if (c.getActiveStageCount() == full.getActiveStageCount()) {
                    assertEquals(full.getLengthAerodynamic(), c.getLengthAerodynamic(), 1e-12);
                }
                return c.getReferenceLength();
            }
        };
        assertEquals(expected, scale(calculator, live), 1e-12);
    }

    @Test void invalidFullOrLiveBodyReferenceSignalsScalarFallback() throws Exception {
        for (double invalid : new double[] {0, -1, Double.NaN, Double.POSITIVE_INFINITY, Double.NEGATIVE_INFINITY}) {
            for (boolean invalidFull : new boolean[] {false, true}) {
                FlightConfiguration live = rocket().getSelectedConfiguration();
                live.clearStage(1);
                BarrowmanCalculator calculator = new BarrowmanCalculator() {
                    @Override protected double bodyReferenceCD(FlightConfiguration c) {
                        return (c.getActiveStageCount() == 2) == invalidFull ? invalid : 1;
                    }
                };
                assertTrue(Double.isNaN(scale(calculator, live)), "undefined normalization must select scalar drag");
            }
        }
    }
}
