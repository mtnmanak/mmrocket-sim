package api;

import static org.junit.jupiter.api.Assertions.*;
import java.util.Map;
import org.junit.jupiter.api.Test;
import info.openrocket.core.rocketcomponent.RocketComponent;

class NozzleExitWeightTest {
    @Test void bridgeRejectsOversizedWeights() {
        for (String type : new String[] {"innertube", "bodytube"}) {
            RocketComponent refused = ComponentFactory.create(Map.of("type", type, "nozzleExitWeight", 1e308));
            assertTrue(Double.isNaN(refused.getNozzleExitWeight()));
            RocketComponent accepted = ComponentFactory.create(Map.of("type", type, "nozzleExitWeight", 0.0004));
            assertEquals(0.0004, accepted.getNozzleExitWeight());
        }
    }
}
