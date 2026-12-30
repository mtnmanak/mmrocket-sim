import type { SimRun } from '../services/simReport.js';
import { describeRunChanges, formatRunLabel, formatRunWhenProse, mainFlightIncomplete, mainFlightStoppedClimbing } from '../services/simReport.js';
import { LOAD_WINDOW, PARTIAL_LOAD_WINDOW, type LoadPeak } from '../services/flightLoads.js';
import { usePrefs } from '../prefs/PrefsContext.js';
import { fmtSi, fmtSig, siToUi } from '../prefs/units.js';
import { noteText } from '../services/noteField.js';
import { Note } from './Note.js';

/** The same reading in All stats and in the selected flight's report. */
export function FlightLoadStats({ run, currentDesignChanges }: { run: SimRun; currentDesignChanges?: readonly string[] | null }) {
  const { prefs } = usePrefs();
  const u = prefs.units;
  const digits = (v: number | null, places: number) => v != null && Number.isFinite(v) ? v.toFixed(places) : '—';
  const at = (p: LoadPeak) => `${digits(p.time, 3)} s; ${p.altitude == null ? '—' : fmtSi('altitude', u.altitude, p.altitude)} ${u.altitude} AGL`;
  const pressure = (v: number) => Number.isFinite(v) ? fmtSig(siToUi('pressure', u.pressure, v), 4, 3) : '—';
  const alpha = (v: number | null) => {
    if (v == null || !Number.isFinite(v)) return '—';
    // Below one microradian, show zero rather than quaternion drift. Larger
    // sub-resolution readings keep three significant figures in this table.
    if (Math.abs(v) < 1e-6) return '0';
    const rounded = fmtSi('angle', u.angle, v, u.angle === '°' ? 1 : 3);
    return rounded === '0' ? fmtSig(siToUi('angle', u.angle, v), 3, 3) : rounded;
  };
  const q = run.loads?.maxQ, qa = run.loads?.maxQAlpha;
  const unavailable = run.loads ? 'Unavailable in this flight window' : 'Unavailable — launch again';
  const incomplete = mainFlightIncomplete(run);
  const window = mainFlightStoppedClimbing(run) ? PARTIAL_LOAD_WINDOW : LOAD_WINDOW;
  return <div>
    <h3>Flight loads</h3>
    {/* What these numbers are NOT comes BEFORE them (D7 §5, R28): read
        afterwards, a max Q could already have passed for structural clearance. */}
    <p className="simdet-comments flight-loads-scope"><strong>Inputs to a structural check; no structural verdict.</strong>{' '}
      This is an input to a structural loads check, not a loads check.</p>
    <p className="simdet-comments">Flown {formatRunWhenProse(run.when)}. {window}.</p>
    {incomplete && currentDesignChanges !== undefined && <Note as="p" tier="caution">This flight stopped early. The figures cover only the available samples.</Note>}
    {currentDesignChanges !== undefined && <p className="simdet-comments">Recorded flight <strong>{noteText(formatRunLabel(run))}</strong>.</p>}
    {currentDesignChanges === null && <Note as="p" tier="caution">The recorded flight could not be matched to the current design and loadout.</Note>}
    {!!currentDesignChanges?.length && <Note as="p" tier="caution">
      The loads describe the recorded flight, and {describeRunChanges(currentDesignChanges, 'since that flight')}. Press Launch to fly the current design.
    </Note>}
    <table className="fin-table"><tbody>
      <tr><th scope="row" className="simdet-label">Max dynamic pressure (max Q)</th>
        <td>{q ? `${pressure(q.value)} ${u.pressure} at ${at(q)}` : unavailable}</td></tr>
      <tr><th scope="row" className="simdet-label">Max q·α</th>
        <td>{qa ? `${pressure(Number.isFinite(qa.value) ? siToUi('angle', u.angle, qa.value) : NaN)} ${u.pressure}·${u.angle} at ${at(qa)}` : unavailable}</td></tr>
      {qa && <tr><th scope="row" className="simdet-label">At max q·α</th>
        <td>Mach {digits(qa.mach, 3)}; α {alpha(qa.aoa)}{u.angle === '°' ? '' : ' '}{u.angle}</td></tr>}
    </tbody></table>
    <p className="simdet-comments">Normal force on the airframe scales with q·α at small angles of attack.</p>
  </div>;
}
