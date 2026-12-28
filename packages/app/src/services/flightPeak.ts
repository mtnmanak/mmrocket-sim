import type { FlightEvent, FlightSeries } from '@online-openrocket/engine';

/** Find the highest sample and whether the recording cut off during the climb to it. */
export function recordedPeak(
  { events, series }: { events: readonly FlightEvent[]; series?: FlightSeries },
  since = -Infinity,
  landed = events.some(event => event.type === 'GROUND_HIT'),
) {
  let index = -1;
  let lastIndex = -1;
  let altitude = -Infinity;
  let last = -Infinity;
  let previous = -Infinity;
  series?.altitude?.forEach((height, i) => {
    if (!Number.isFinite(height) || (series.time?.[i] ?? Infinity) < since) return;
    previous = last;
    last = height;
    lastIndex = i;
    if (height > altitude) {
      altitude = height;
      index = i;
    }
  });
  // The kernel records APOGEE only once. A later burn can set a new high as the recording ends.
  // Vertical speed distinguishes a cutoff exactly at the peak from one still climbing.
  const verticalSpeed = series?.['Vz']?.[lastIndex];
  const rising = typeof verticalSpeed === 'number' && Number.isFinite(verticalSpeed)
    ? verticalSpeed > 0 : last >= previous - 1e-6;
  const stillClimbing = !landed && altitude - last <= 1e-6 && rising
    && events.some(event => event.type === 'SIMULATION_END' || event.type === 'SIM_ABORT' || event.type === 'EXCEPTION');
  return { index, altitude: index === -1 ? null : altitude, stillClimbing };
}
