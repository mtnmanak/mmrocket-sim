package api;

import static org.junit.jupiter.api.Assertions.*;
import java.util.Map;
import org.junit.jupiter.api.Test;
import info.openrocket.core.masscalc.MassCalculator;
import info.openrocket.core.rocketcomponent.*;

/** J5-S3: bridge count/spacing and desktop aggregate mass/CG semantics. */
class RadiusRingInstancesTest {
    private RocketComponent part(String type, double count, double spacing, boolean override) {
        Map<String, Object> node = new java.util.HashMap<>(Map.of("type", type, "length", 0.005,
                "instanceCount", count, "instanceSeparation", spacing, "outerRadius", 0.02,
                "innerRadius", 0.01, "density", 500.0));
        if (override) node.put("overrideMass", 0.06);
        Rocket rocket = new Rocket(); AxialStage stage = new AxialStage(); rocket.addChild(stage);
        BodyTube body = new BodyTube(0.5, 0.025, 0.001); stage.addChild(body);
        ComponentFactory.attachChildren(body, Map.of("children", java.util.List.of(node)), new java.util.HashMap<>());
        return body.getChild(0);
    }

    @Test void threeRadiusRingsHaveThreeMassesAndMidpointCg() {
        for (String type : new String[] {"centeringring", "bulkhead"}) {
            RocketComponent single = part(type, 1, 0.1, false), triple = part(type, 3, 0.1, false);
            assertEquals(3, triple.getInstanceCount());
            assertEquals(single.getComponentMass() * 3, triple.getComponentMass(), 1e-14, "kg");
            assertEquals(0.005 / 2 + 0.1 * (3 - 1) / 2, triple.getComponentCG().x, 1e-14, "m");
            // Through the real bridge and mass calculator: a 0.06 kg override is a TOTAL, applied once,
            // so three overridden copies weigh exactly what one does, and 0.06 kg more than none.
            double one = rocketMass(type, 1, true), three = rocketMass(type, 3, true), bare = rocketMass(type, 3, false);
            assertEquals(one, three, 1e-14, "kg total applied once");
            assertEquals(rocketMass(type, 1, false) + 0.06 - single.getComponentMass(), one, 1e-12, "kg override replaces one ring");
            assertTrue(bare > rocketMass(type, 1, false), "three unoverridden copies weigh more than one");
        }
    }

    private double rocketMass(String type, int count, boolean override) {
        String ring = "{\"type\":\"" + type + "\",\"length\":0.005,\"instanceCount\":" + count
                + ",\"instanceSeparation\":0.1,\"outerRadius\":0.02,\"innerRadius\":0.01,\"density\":500"
                + (override ? ",\"overrideMass\":0.06" : "") + "}";
        int handle = OrkEngine.buildRocket("{\"name\":\"Rings\",\"components\":[{\"type\":\"bodytube\",\"length\":0.5,"
                + "\"outerRadius\":0.025,\"thickness\":0.001,\"density\":950,\"children\":[" + ring + "]}]}");
        Object mass = JsonLite.parseObject(OrkEngine.getStaticInfo(handle)).get("mass");
        return ((Number) mass).doubleValue();
    }

    @Test void countsAreBoundedAndSignedSpacingUsesDesktopOffsets() {
        for (String type : new String[] {"centeringring", "bulkhead"}) {
            for (double count : new double[] {0, 2.6, 1e8}) {
                RocketComponent p = part(type, count, -0.1, false);
                int bounded = Math.min(64, Math.max(1, (int) Math.round(count)));
                assertEquals(bounded, p.getInstanceCount());
                assertEquals(-0.1 * (bounded - 1), p.getInstanceOffsets()[bounded - 1].x, 1e-14, "m");
            }
            RocketComponent p = part(type, 1, -0.1, false);
            RocketComponent absent = ComponentFactory.create(Map.of("type", type, "length", 0.005, "outerRadius", 0.02));
            assertEquals(1, absent.getInstanceCount());
            assertEquals(p.getInstanceOffsets()[0], absent.getInstanceOffsets()[0]);
        }
        for (String type : new String[] {"tubecoupler", "engineblock"}) assertEquals(1, part(type, 3, 0.1, false).getInstanceCount());
    }
}
