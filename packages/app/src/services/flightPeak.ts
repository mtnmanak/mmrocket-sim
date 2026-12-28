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
  // The kernel records APOGEE once. A second climb can be underway below that peak.
  const verticalSpeed = series?.['Vz']?.[lastIndex];
  const penultimateTime = series?.time?.at(-2) ?? Infinity;
  const stillAtApogee = events.some(event => event.type === 'APOGEE'
    && event.time >= penultimateTime);
  const lastTime = series?.time?.[lastIndex] ?? -Infinity;
  // The latest canopy: a motor between drogue and main says nothing about the descent under the main.
  const deployment = events.filter(event => event.type === 'RECOVERY_DEVICE_DEPLOYMENT' && event.time <= lastTime).at(-1);
  // Under a canopy, a gust can briefly reverse the descent. Only use the
  // below-peak climb rule if another motor has fired since deployment.
  const canClimbBelowPeak = !deployment || events.some(event => event.type === 'IGNITION'
    && event.time > deployment.time && event.time <= lastTime);
  const rising = typeof verticalSpeed === 'number' && Number.isFinite(verticalSpeed)
    ? verticalSpeed > 0 && (canClimbBelowPeak || altitude - last <= 1e-6)
    : altitude - last <= 1e-6 && last >= previous - 1e-6;
  const stillClimbing = !landed && !stillAtApogee && rising
    && events.some(event => event.type === 'SIMULATION_END' || event.type === 'SIM_ABORT' || event.type === 'EXCEPTION');
  return { index, altitude: index === -1 ? null : altitude, stillClimbing };
}
