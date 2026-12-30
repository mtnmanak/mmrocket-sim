import { Note } from './Note.js';
import { catalogueDelayAdvice, validDelayResolution, type MountDelayRecord } from '../services/autoDelaySolver.js';
import { formatDelayAverage, formatDelayBand, publishedDelayAverage, publishedDelayBand, PRINTED_AVERAGE_NOTE, PUBLISHED_DELAYS_URL } from '../services/publishedDelays.js';
import { delayReportMotorNames, nonFlightDelayLabels } from '../services/batchLoadout.js';
import type { SimRun } from '../services/simReport.js';
import { noteText } from '../services/noteField.js';

export function autoDelayCardText(record: MountDelayRecord | undefined, current: boolean, provisionalDelay?: number): string {
  if (provisionalDelay !== undefined) {
    return 'Auto is inactive because this motor cannot ignite.'
      + (provisionalDelay === Infinity ? ' The provisional setting is plugged.' : ` The provisional delay is ${provisionalDelay} s.`);
  }
  if (!record || record.mode !== 'auto' || record.status !== 'resolved') return 'Auto delay not yet calculated.';
  // A resolved Auto record always carries its optimum and its branch's name
  // (the solver writes both; validDelayResolution refuses one without them).
  const advice = catalogueDelayAdvice(record);
  const auto = advice ? `Optimum ${record.rawOptimum!.toFixed(1)} s; ${advice}`
    : `Auto flew ${record.flownDelay} s · ballistic optimum ${record.rawOptimum!.toFixed(1)} s`;
  return `${current ? '' : 'Previous flight: '}${auto} · ${record.branchName!}`
    + (record.caution ? `. ${record.caution}` : '');
}

/** Same persisted evidence supplies the report and mount cards. */
export function MountDelayReport({ resolution, run, mountOrder }: {
  resolution: unknown; run?: Pick<SimRun, 'batch' | 'batchMounts'>; mountOrder?: readonly string[];
}) {
  if (!validDelayResolution(resolution)) return null;
  const excluded = nonFlightDelayLabels(run);
  // Published measurements (2026-09-08) and separately labelled printed
  // averages (2026-11-15), only at the exact catalogue motor and flown setting.
  const bands = resolution.mounts.map((m) => excluded.has(m.mountId) ? null : publishedDelayBand(m.motorIdentity, m.flownDelay));
  const averages = resolution.mounts.map((m, i) => excluded.has(m.mountId) || bands[i] ? null : publishedDelayAverage(m.motorIdentity, m.flownDelay));
  const anyBand = bands.some((b) => b !== null);
  const anyAverage = averages.some(a => a !== null);
  const anyPublished = anyBand || anyAverage;
  const motorNames = delayReportMotorNames(resolution.mounts, run, mountOrder);
  return <section aria-label="Per-mount ejection delays">
    <p className="simdet-delay">Auto targets each mount's recovery-free branch apogee and uses the delay policy of that motor. With an unknown policy it rounds to a whole second.</p>
    {resolution.mounts.some(m => m.pluggedOnly) && <p className="simdet-delay">
      A motor sold only plugged has no charge to time, so it gets no delay advice.
    </p>}
    {resolution.mounts.some(m => !m.pluggedOnly && m.mode !== 'auto' && m.rawOptimum === null) && <p className="simdet-delay">
      Fixed-delay advice needs an established ballistic optimum and one known burnout on the main carrier.
      A single-mount flight can keep this advice without landing. Multi-mount advice also needs a completed flight with burnout before apogee.
      A separated carrier or an ambiguous burnout needs its own ballistic flight; the main carrier’s optimum cannot set its charge.
    </p>}
    <div style={{ overflowX: 'auto' }} tabIndex={0} role="region" aria-label="Ejection delays by mount">
      <table>
        <caption>Ejection delays by mount</caption>
        <thead><tr><th scope="col">Mount</th><th scope="col">Motor</th><th scope="col">Branch</th><th scope="col">Mode</th>
          <th scope="col">Ballistic optimum</th><th scope="col">Recommended</th><th scope="col">Flown delay</th>
          {anyPublished && <th scope="col">Published test delays</th>}</tr></thead>
        <tbody>{resolution.mounts.map((m, i) => excluded.has(m.mountId) ? <tr key={m.mountId}>
          <th scope="row">{m.mountName}</th><td>{noteText(motorNames?.get(m.mountId) ?? '—')}</td>
          <td>—</td><td>{m.mode}</td><td>Unavailable</td><td>Unavailable</td><td>{excluded.get(m.mountId)}</td>
          {anyPublished && <td>—</td>}
        </tr> : <tr key={m.mountId}>
          <th scope="row">{m.mountName}</th><td>{noteText(motorNames?.get(m.mountId) ?? '—')}</td><td>{m.branchName ?? '—'}</td><td>{m.exception ? 'Auto (hypothetical charge)' : m.mode}</td>
          <td>{m.rawOptimum === null ? 'Unavailable' : `${m.rawOptimum.toFixed(1)} s`}</td>
          <td>{catalogueDelayAdvice(m) ?? (m.recommendedDelay === null ? 'Unavailable' : `${m.recommendedDelay} s`)}</td>
          <td>{m.flownDelay === 'plugged' ? 'plugged' : `${Number(m.flownDelay.toFixed(3))} s`}
            {m.customDelay && <span className="simdet-delay-mark"> · Custom simulation</span>}
            {/* The charge this delay fires is one the motor as sold does not
                have: said IN the flown-delay cell (D7 §5, L20/M16), so
                "plugged" never reads as hardware supplying it. */}
            {m.exception === 'plugged-on-charge' && <span className="simdet-delay-mark"> · hypothetical charge (motor sold plugged)</span>}
            {/* Auto's earliest-possible charge, said in the row (D7 §5, M17). */}
            {m.mode === 'auto' && m.rawOptimum !== null && m.rawOptimum < 0
              && <span className="simdet-delay-mark"> · limited by burnout</span>}
            {m.caution && <Note as="p" tier="caution">{m.caution}</Note>}</td>
          {anyPublished && <td>{bands[i] ? formatDelayBand(bands[i]) : averages[i] ? formatDelayAverage(averages[i]) : '—'}</td>}
        </tr>)}</tbody>
      </table>
    </div>
    {anyBand && <p className="simdet-delay">
      Published test delays: the shortest and longest delay measured when that motor was fired at that delay setting in
      its certification tests, and how many motors were fired (<a href={PUBLISHED_DELAYS_URL} target="_blank" rel="noopener noreferrer">AeroTech’s
      published delay measurements</a>). The flight fires the charge at exactly the flown delay. A real charge can fire
      anywhere in that range, and the tests are a small sample of motors, not a guarantee: it can fire outside it too.
    </p>}
    {anyAverage && <p className="simdet-delay">{PRINTED_AVERAGE_NOTE}{' '}
      Source: <a href={PUBLISHED_DELAYS_URL} target="_blank" rel="noopener noreferrer">AeroTech’s certification documents</a>.
    </p>}
  </section>;
}
