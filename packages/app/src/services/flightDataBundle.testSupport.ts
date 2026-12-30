import type { FlightResult } from '@online-openrocket/engine';
import type { SharedFlight } from './sharedFlight.js';
import type { SimRun } from './simReport.js';

/** Serializer and form fixtures. The kernel tests exercise the actual preparation path. */
export function sharedFlightFixture(run: SimRun, result?: FlightResult): SharedFlight {
  return {
    run: { ...run, sharedAtLatitudeDeg: 45 }, singleStage: true,
    result: result ?? { events: [], summary: {}, series: { time: [], altitude: [] } } as unknown as FlightResult,
  };
}
