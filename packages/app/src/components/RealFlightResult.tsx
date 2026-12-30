import type { ReactNode } from 'react';
import { usePrefs } from '../prefs/PrefsContext.js';
import { fmtSi } from '../prefs/units.js';
import { BAROMETRIC_ALTITUDE_LABEL } from '../services/barometricAltitude.js';
import { binEdge } from '../services/flightLog/coastMath.js';
import { realFlightDrag } from '../services/realFlightComparison.js';
import { realFlightMeasurements, type RealFlight } from '../services/realFlights.js';

type ResultInput = Pick<RealFlight, 'apogeeM' | 'altimeter' | 'topSpeedMs' | 'log' | 'simulated'>;
const dash = '—';
const machRange = (low: number, high: number) => 'Mach ' + low.toFixed(2) + ' to ' + high.toFixed(2);
const percent = (value: number) => Math.round(value * 100) + ' %';
const columns = ['Measured', 'Simulated', 'Difference'] as const;

function ReadingColumns({ name }: { name: string }) {
  // eslint-disable-next-line jsx-a11y/no-redundant-roles -- Phone CSS positions the headers out of the table layout.
  return <thead role="rowgroup"><tr role="row">
    <th role="columnheader" scope="col">{name}</th>
    {columns.map(column => <th key={column} role="columnheader" scope="col">{column}</th>)}
  </tr></thead>;
}

function ReadingValues({ values }: { values: readonly [ReactNode, ReactNode, ReactNode] }) {
  return <>{columns.map((column, index) =>
    // eslint-disable-next-line jsx-a11y/no-interactive-element-to-noninteractive-role -- Keep the table cell semantics when phone CSS stacks the cells.
    <td key={column} role="cell">
      <span className="real-flight-column-label" aria-hidden="true">{column} </span>{values[index]}
    </td>)}</>;
}

function dragDifference(ratio: number, uncertainty: number) {
  const change = ratio - 1;
  if (Math.abs(change) < .03 || Math.abs(change) <= uncertainty)
    return 'No difference found (± ' + percent(uncertainty) + ')';
  return percent(Math.abs(change)) + ' ± ' + percent(uncertainty) + (change < 0 ? ' less than simulated' : ' more than simulated');
}

function useResult(flight: ResultInput) {
  const { prefs: { units } } = usePrefs();
  const { log, simulated } = flight;
  const measured = realFlightMeasurements(flight);
  const apogeeSim = measured.altimeter === 'Barometric' ? simulated.barometricApogeeM
    : measured.altimeter === 'GPS' || measured.altimeter === 'Other or optical' ? simulated.apogeeM : null;
  const speedSim = measured.airSpeed ? simulated.airSpeedMs : simulated.groundSpeedMs;
  const drag = realFlightDrag(log, simulated);
  const format = (kind: 'altitude' | 'velocity' | 'mass', value: number | null, digits?: number) =>
    value === null ? dash : fmtSi(kind, units[kind], value, digits) + ' ' + units[kind];
  const decimals = (kind: 'altitude' | 'velocity', value: number) => fmtSi(kind, units[kind], value).split('.')[1]?.length ?? 0;
  const difference = (kind: 'altitude' | 'velocity', value: number | null, baseline: number | null) => {
    if (value === null || baseline === null) return dash;
    const places = Math.min(decimals(kind, value), decimals(kind, baseline));
    const change = value - baseline;
    return (change > 0 && Number(fmtSi(kind, units[kind], change, places)) > 0 ? '+' : '') + format(kind, change, places);
  };
  const apogee = format('altitude', measured.apogeeM);
  const apogeeDifference = difference('altitude', measured.apogeeM, apogeeSim);
  const speed = measured.airSpeed && measured.topSpeedMs !== null
    ? fmtSi('velocity', units.velocity, measured.topSpeedMs) + ' ± '
      + format('velocity', measured.airSpeed.uncertaintyMs, decimals('velocity', measured.topSpeedMs))
    : format('velocity', measured.topSpeedMs);
  const dragReading = drag?.weightedMean ? dragDifference(drag.weightedMean.ratio, drag.weightedMean.uncertainty) : dash;
  let dragRange = '';
  if (drag?.pairs.length) {
    const low = drag.pairs[0]!.machLow;
    const high = drag.pairs.at(-1)!.machHigh;
    const steps = Math.round((high - low) / (binEdge(1) - binEdge(0)));
    dragRange = machRange(low, high) + (drag.pairs.length < steps ? ` (${drag.pairs.length} of ${steps} steps)` : '');
  }
  return { measured, apogeeSim, speedSim, drag, dragReading, dragRange, apogee, apogeeDifference, speed, format, difference };
}

export function RealFlightSummary({ flight }: { flight: RealFlight }) {
  const { measured, apogee, apogeeDifference, dragReading } = useResult(flight);
  return <>{flight.date || 'No date'} · {flight.altimeter || measured.altimeter || 'Altimeter not recorded'}
    {' · Apogee '}{apogee}{apogeeDifference !== dash && ' (' + apogeeDifference + ')'} · Coast drag {dragReading}</>;
}

export function RealFlightResult({ flight, logFailure, showLogReasons = true }: {
  flight: ResultInput; logFailure?: string; showLogReasons?: boolean;
}) {
  const { log, simulated } = flight;
  const { measured, apogeeSim, speedSim, drag, dragReading, dragRange, apogee, apogeeDifference, speed, format, difference } = useResult(flight);
  const apogeeFromLog = flight.apogeeM === null && log?.apogeeM != null;
  const dragReasons = logFailure ? [] : [...new Set([...(showLogReasons ? log?.reasons ?? [] : []), simulated.dragReason].filter(Boolean))];
  const weight = log?.burnout;
  const tilt = log?.coastTiltRad === undefined ? null : log.coastTiltRad * 180 / Math.PI;
  return <>
    <table className="real-flight-table" role="table">
      <caption>Result</caption>
      <ReadingColumns name="Reading" />
      {/* eslint-disable-next-line jsx-a11y/no-redundant-roles -- Keep the row group when phone CSS changes its display to block. */}
      <tbody role="rowgroup">
        <tr role="row"><th role="rowheader" scope="row">Apogee{measured.altimeter && <small>{measured.altimeter === 'Barometric'
          ? BAROMETRIC_ALTITUDE_LABEL : 'Altitude above the pad'}</small>}</th>
          <ReadingValues values={[
            <>{apogee}{apogeeFromLog && <small>{log?.apogeeSource === 'summary'
              ? "From the altimeter's summary" : 'From the Blue Raven log'}</small>}</>,
            logFailure && flight.apogeeM === null ? dash : format('altitude', apogeeSim),
            apogeeDifference,
          ]} />
        </tr>
        <tr role="row"><th role="rowheader" scope="row">Top speed<small>{measured.airSpeed ? 'Air speed' : 'Ground speed'}</small></th>
          <ReadingValues values={[speed, logFailure && flight.topSpeedMs === null ? dash : format('velocity', speedSim),
            difference('velocity', measured.topSpeedMs, speedSim)]} />
        </tr>
        <tr role="row"><th role="rowheader" scope="row">Coast drag{dragRange && <small>{dragRange}</small>}</th>
          <ReadingValues values={[drag?.weightedMean ? percent(drag.weightedMean.ratio) : dash,
            drag?.weightedMean ? '100 %' : dash, dragReading]} />
        </tr>
      </tbody>
    </table>
    {dragReasons.map(reason => <p key={reason}>{reason}</p>)}
    {log && !logFailure && !log.reasons.length && dragReasons.length === 0 && !drag?.weightedMean
      && <p>The flight and simulation have no shared Mach steps with enough upward coast.</p>}
    {drag?.weightedMean && weight && <p>This holds if the rocket weighed {format('mass', weight.kg)} after burnout.
      {' A weight 5 % off changes it by 5 %. '}{weight.source === 'weighed' ? 'You weighed it.'
        : weight.source === 'from the simulation' ? 'The weight comes from the simulation.'
          : weight.source === 'weighed liftoff minus simulated propellant' ? 'It uses weighed liftoff minus simulated propellant.' : ''}</p>}
    {tilt !== null && tilt >= 15 && tilt <= 25 && <p>The rocket flew {Math.round(tilt)}° off vertical, which makes this less certain.</p>}
    {(drag?.weightedMean || log?.boardTopSpeedMs != null) && <details>
      <summary>{drag?.weightedMean ? 'Coast drag by Mach step' : 'Blue Raven board reading'}</summary>
      {log?.boardTopSpeedMs != null && <p>Blue Raven board peak ground speed {format('velocity', log.boardTopSpeedMs)}.</p>}
      {drag?.weightedMean && <table className="real-flight-table" role="table" aria-label="Coast drag by Mach step">
        <ReadingColumns name="Mach step" />
        {/* eslint-disable-next-line jsx-a11y/no-redundant-roles -- Keep the row group when phone CSS changes its display to block. */}
        <tbody role="rowgroup">{drag.pairs.map(pair => <tr role="row" key={pair.machLow}>
          <th role="rowheader" scope="row">{machRange(pair.machLow, pair.machHigh)}</th>
          <ReadingValues values={[percent(pair.ratio), '100 %', dragDifference(pair.ratio, pair.uncertainty)]} />
        </tr>)}</tbody>
      </table>}
    </details>}
    {log?.notes.map(note => <p key={note}>{note}</p>)}
  </>;
}
