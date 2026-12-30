import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { usePrefs } from '../prefs/PrefsContext.js';
import { displayUnitDraft, type UnitDraft } from '../prefs/unitDraft.js';
import { fmtFieldValue, fmtSi, readDecimal, siToUi, uiToSi } from '../prefs/units.js';
import { blueRavenFilesError, type LogAnswer, type LogRequest } from '../services/realFlightLog.js';
import { ALTIMETERS, type Altimeter, type RealFlight, type WeightSource } from '../services/realFlights.js';
import { RealFlightResult } from './RealFlightResult.js';
import type { realFlightDefaults } from '../services/realFlightComparison.js';

type Field = 'altitude' | 'velocity' | 'temperature' | 'mass';
type MeasurementDraft = UnitDraft & { originalSi?: number };
interface Values { apogee: MeasurementDraft; speed: MeasurementDraft; temperature: MeasurementDraft; liftoff: MeasurementDraft; burnout: MeasurementDraft }
interface Received { files: File[]; conditions: string; answer: LogAnswer }
type FlightIdentity = Pick<RealFlight, 'id' | 'runId' | 'rocket' | 'configuration' | 'motor' | 'recordedAt'>;

export function RealFlightForm({ flight, identity, defaults, summary, replay, waitingForReplay, onSave, onClose }: {
  flight?: RealFlight;
  identity: FlightIdentity;
  defaults: ReturnType<typeof realFlightDefaults>;
  summary: RealFlight['simulated'];
  replay?: (signal: AbortSignal) => Promise<RealFlight['simulated']>;
  waitingForReplay?: boolean;
  onSave: (record: RealFlight) => Promise<string>;
  onClose: () => void;
}) {
  const { prefs } = usePrefs();
  const { units } = prefs;
  const oldLog = flight?.log;
  const oldDerived = oldLog?.burnout?.source === 'weighed liftoff minus simulated propellant' ? oldLog.burnout : null;
  const oldLiftoff = oldLog?.liftoff;
  const inferredPropellant = oldDerived && oldLiftoff ? oldLiftoff.kg - oldDerived.kg : 0;
  const savedPropellantKg = oldLog?.propellantKg ?? (inferredPropellant > 0 ? inferredPropellant : null);
  const draft = (quantity: Field, si: number | null | undefined): MeasurementDraft => ({ unit: units[quantity],
    text: '', ...(si == null ? {} : { originalSi: si }) });
  const [values, setValues] = useState<Values>(() => ({
    apogee: draft('altitude', flight?.apogeeM), speed: draft('velocity', flight?.topSpeedMs),
    temperature: draft('temperature', oldLog ? oldLog.padTemperatureK : defaults.temperatureK),
    liftoff: draft('mass', oldLog?.liftoff?.kg), burnout: draft('mass', oldLog ? oldLog.burnout?.kg : defaults.burnoutKg),
  }));
  const [chosenDate, setDate] = useState<string | undefined>(flight?.dateEntered ? flight.date
    : flight?.dateEntered === false ? undefined : flight?.date || undefined);
  const [chosenAltimeter, setAltimeter] = useState<Altimeter | '' | undefined>(
    flight?.altimeterEntered === false ? undefined : flight?.altimeter);
  const [notes, setNotes] = useState(flight?.notes ?? '');
  const [files, setFiles] = useState<File[]>();
  const [removed, setRemoved] = useState(false);
  const [received, setReceived] = useState<Received>();
  const [selectionError, setSelectionError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const [temperatureFromSim, setTemperatureFromSim] = useState(oldLog?.padTemperatureFromSimulation ?? defaults.temperatureK !== null);
  const [liftoffWeighed, setLiftoffWeighed] = useState(oldLog?.liftoff?.source === 'weighed');
  const [burnoutSource, setBurnoutSource] = useState<WeightSource>(oldLog?.burnout?.source ?? 'from the simulation');
  const [derivedPropellantKg, setDerivedPropellantKg] = useState(savedPropellantKg);
  const [comparison, setComparison] = useState<{ replay: NonNullable<typeof replay>; simulated: RealFlight['simulated'] }>();
  const worker = useRef<{ worker: Worker; files: File[] }>();
  const sequence = useRef(0);
  const picker = useRef<HTMLInputElement>(null);
  const chooseButton = useRef<HTMLButtonElement>(null);
  const replaceButton = useRef<HTMLButtonElement>(null);
  const dateInput = useRef<HTMLInputElement>(null);
  const fieldId = useId();
  useEffect(() => { dateInput.current?.focus(); }, []);
  useLayoutEffect(() => {
    if (files) replaceButton.current?.focus();
    else if (removed) chooseButton.current?.focus();
  }, [files, removed]);

  const quantityOf = (key: keyof Values): Field => key === 'apogee' ? 'altitude' : key === 'speed' ? 'velocity'
    : key === 'temperature' ? 'temperature' : 'mass';
  const field = (key: keyof Values, min: number, max: number) => {
    const input = values[key];
    const quantity = quantityOf(key);
    const number = readDecimal(input.text);
    const converted = input.originalSi ?? (number === null ? null : uiToSi(quantity, input.unit, number));
    const si = converted !== null && Number.isFinite(converted) && converted >= min && converted <= max ? converted : null;
    return { si, invalid: (!!input.text.trim() || input.originalSi !== undefined) && si === null,
      value: input.originalSi === undefined ? displayUnitDraft(quantity, input, units[quantity], si, prefs.fieldPrecision)
        : key === 'temperature' || key === 'burnout' || key === 'liftoff'
          ? fmtSi(quantity, units[quantity], input.originalSi)
          : fmtFieldValue(siToUi(quantity, units[quantity], input.originalSi), prefs.fieldPrecision) };
  };
  const apogee = field('apogee', 0, 1e7);
  const speed = field('speed', 0, 1e6);
  const temperature = field('temperature', 150, 350);
  const liftoff = field('liftoff', Number.MIN_VALUE, 1e7);
  const burnout = field('burnout', Number.MIN_VALUE, 1e7);
  const subtractPropellant = (propellantKg: number | null) =>
    liftoffWeighed && liftoff.si !== null && propellantKg !== null && liftoff.si > propellantKg
      ? liftoff.si - propellantKg : null;
  const offeredBurnoutKg = subtractPropellant(defaults.propellantKg);
  const derivedKg = oldDerived && liftoffWeighed === (oldLiftoff?.source === 'weighed')
    && values.liftoff.originalSi === oldLiftoff?.kg && derivedPropellantKg === savedPropellantKg
    ? oldDerived.kg : subtractPropellant(derivedPropellantKg);
  const burnoutKg = burnoutSource === 'weighed liftoff minus simulated propellant' ? derivedKg : burnout.si;
  const gravity = oldLog?.gravityMs2 ?? defaults.gravityMs2;
  const conditions = `${temperature.si ?? ''}/${burnoutKg ?? ''}/${gravity}`;
  const answer = received?.files === files && received?.conditions === conditions ? received.answer : undefined;
  const logFailure = answer && 'error' in answer ? answer.error : '';
  const parsing = !!files && !answer;
  const retained = !removed && !files ? oldLog : undefined;
  const names = files?.map(file => file.name) ?? retained?.names ?? [];
  const { launchDate, ...reduction } = answer && 'result' in answer ? answer.result : { launchDate: undefined };
  const log = files && 'apogeeM' in reduction ? {
    ...reduction, names, padTemperatureK: temperature.si, padTemperatureFromSimulation: temperatureFromSim,
    gravityMs2: gravity,
    liftoff: liftoff.si === null ? null : { kg: liftoff.si, source: liftoffWeighed ? 'weighed' as const : 'entered' as const },
    burnout: burnoutKg === null ? null : { kg: burnoutKg, source: burnoutSource },
    ...(burnoutSource === 'weighed liftoff minus simulated propellant' && derivedPropellantKg !== null
      ? { propellantKg: derivedPropellantKg } : {}),
  } : retained ?? null;
  const date = chosenDate ?? launchDate ?? (retained ? flight?.date : undefined) ?? '';
  const altimeter = chosenAltimeter ?? (log ? 'Barometric' : '');
  const hasReading = apogee.si !== null || speed.si !== null || log !== null;
  const needsReplay = !flight && (hasReading || !!files);
  const calculating = !!replay && needsReplay && comparison?.replay !== replay;
  const simulated = flight?.simulated ?? (comparison?.replay === replay ? comparison?.simulated : undefined) ?? summary;

  useEffect(() => {
    if (!files) return;
    const id = ++sequence.current;
    let active = true;
    const timer = setTimeout(() => {
      const existing = worker.current?.files === files ? worker.current.worker : undefined;
      const accept = (reply: LogAnswer) => {
        if (active && id === reply.id) setReceived({ files, conditions, answer: reply });
      };
      try {
        if (!existing) worker.current?.worker.terminate();
        const handle = existing ?? new Worker(new URL('../services/realFlightLog.worker.ts', import.meta.url), { type: 'module' });
        worker.current = { worker: handle, files };
        handle.onmessage = (event: MessageEvent<LogAnswer>) => accept(event.data);
        handle.onerror = () => {
          handle.terminate();
          if (worker.current?.worker === handle) worker.current = undefined;
          accept({ id, error: 'Could not read the Blue Raven files. Choose them again.' });
        };
        const request: LogRequest = { id, ...(existing ? {} : { files }), conditions: {
          gravityMs2: gravity, padAirTemperatureK: temperature.si ?? NaN, coastingMassKg: burnoutKg ?? NaN,
        } };
        handle.postMessage(request);
      } catch { accept({ id, error: 'Could not start reading the Blue Raven files.' }); }
    }, 150);
    return () => { clearTimeout(timer); active = false; };
  }, [files, conditions, gravity, temperature.si, burnoutKg]);
  useEffect(() => () => { worker.current?.worker.terminate(); worker.current = undefined; }, []);
  useEffect(() => {
    if (!needsReplay || !replay) return;
    const controller = new AbortController();
    void replay(controller.signal).then(result => {
      if (!controller.signal.aborted) setComparison({ replay, simulated: result });
    });
    return () => controller.abort();
  }, [needsReplay, replay]);

  const editField = (key: keyof Values, text: string) => {
    setSaveError('');
    if (key === 'temperature') setTemperatureFromSim(false);
    if (key === 'burnout') setBurnoutSource(burnoutSource === 'weighed' ? 'weighed' : 'entered');
    setValues(previous => ({ ...previous, [key]: { text, unit: units[quantityOf(key)] } }));
  };
  const numberInput = (key: keyof Values, label: string, value: Pick<ReturnType<typeof field>, 'value' | 'invalid'>,
    disabled = false, hint?: string | false, check?: ReactNode) => {
    const hintId = hint ? fieldId + '-' + key : undefined;
    return <div>
      <label>{label} ({units[quantityOf(key)]})
        <input type="text" inputMode="decimal" value={value.value} aria-invalid={value.invalid} disabled={disabled}
          aria-describedby={hintId} onChange={event => editField(key, event.target.value)} />
      </label>
      {check}
      {hint && <p id={hintId} className="hint real-flight-hint">{hint}</p>}
    </div>;
  };

  const choose = (selected: File[]) => {
    setSaveError('');
    const error = blueRavenFilesError(selected);
    setSelectionError(error);
    if (!error) setFiles(selected);
  };
  const remove = () => {
    worker.current?.worker.terminate();
    worker.current = undefined;
    setFiles(undefined);
    setRemoved(true);
    setReceived(undefined);
    setSelectionError('');
  };
  const submit = async () => {
    if (parsing || calculating || waitingForReplay || saving) return;
    if (apogee.invalid || speed.invalid || (files && (temperature.invalid || liftoff.invalid || burnout.invalid))) {
      setSaveError('Check the highlighted measurements. Enter a number in the unit shown or leave the field blank.'); return;
    }
    if (files && !log) { setSaveError('Replace or remove the unreadable log before saving.'); return; }
    if (!hasReading) { setSaveError('Enter an apogee or top speed, or add a Blue Raven log.'); return; }
    setSaving(true);
    try {
      const error = await onSave({ ...identity, date, dateEntered: chosenDate !== undefined,
        altimeter, altimeterEntered: chosenAltimeter !== undefined,
        apogeeM: apogee.si, topSpeedMs: speed.si, notes, log, simulated });
      if (error) setSaveError(error);
      else onClose();
    } catch { setSaveError('Could not save this real flight.'); }
    finally { setSaving(false); }
  };

  return <form className="real-flight-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
    <fieldset disabled={saving}>
      <legend>{flight ? 'Edit real flight' : 'Add a real flight'}</legend>
      <div className="real-flight-fields">
        <label>Date (optional)<input ref={dateInput} type="date" value={date} onChange={event => setDate(event.target.value)} /></label>
        <label>Altimeter<select value={altimeter} onChange={event => setAltimeter(event.target.value as Altimeter | '')}>
          <option value="">Choose a type</option>{ALTIMETERS.map(type => <option key={type}>{type}</option>)}
        </select></label>
        {numberInput('apogee', 'Apogee', apogee, false, names.length > 0 && 'Leave empty to use the log.')}
        {numberInput('speed', 'Top speed (optional)', speed, false, names.length > 0
          && 'A speed you enter compares with simulated ground speed. Leave empty to compare the log’s air speed with simulated air speed.')}
        <label className="real-flight-wide">Notes<textarea rows={3} maxLength={2000} value={notes} onChange={event => setNotes(event.target.value)} /></label>
      </div>
      <input ref={picker} type="file" accept=".csv,text/csv" multiple hidden onChange={event => {
        const selected = Array.from(event.target.files ?? []);
        event.target.value = '';
        if (selected.length) choose(selected);
      }} />
      <h3>Blue Raven log</h3>
      {names.length === 0 && <button type="button" ref={chooseButton} className="file-btn"
        onClick={() => picker.current?.click()}>Choose the Blue Raven files…</button>}
      <p className="hint real-flight-hint">The files stay on this device. The app keeps the results, not the files.</p>
      {names.length > 0 && <>
        <ul>{names.map((name, index) => <li key={index + '/' + name}>{name}</li>)}</ul>
        <div className="real-flight-actions">
          <button type="button" ref={replaceButton} className="file-btn" onClick={() => picker.current?.click()}>Replace log</button>
          <button type="button" className="file-btn" onClick={remove}>Remove log</button>
        </div>
      </>}
      <div role="alert">{selectionError || logFailure || saveError || log?.reasons.join(' ')}</div>
      {names.length > 0 && <>
        <div className="real-flight-fields">
          {numberInput('temperature', 'Pad air temperature', temperature, !!retained,
            temperatureFromSim && temperature.si !== null && 'Pad air temperature from the simulation.')}
          {numberInput('liftoff', 'Liftoff weight (optional)', liftoff, !!retained,
            liftoffWeighed && liftoff.si !== null && 'You weighed it at liftoff.',
            <label className="real-flight-check"><input type="checkbox" checked={liftoffWeighed} disabled={!!retained}
              onChange={event => setLiftoffWeighed(event.target.checked)} /> I weighed the rocket at liftoff</label>)}
          {numberInput('burnout', 'Weight after burnout', burnoutSource === 'weighed liftoff minus simulated propellant'
            ? { value: derivedKg === null ? '' : fmtSi('mass', units.mass, derivedKg), invalid: false } : burnout,
          !!retained,
          burnoutKg !== null && (burnoutSource === 'from the simulation' ? 'Weight after burnout from the simulation.'
            : burnoutSource === 'weighed liftoff minus simulated propellant' ? 'Uses weighed liftoff minus simulated propellant.'
              : burnoutSource === 'weighed' ? 'You weighed it.' : false),
            <label className="real-flight-check"><input type="checkbox" checked={burnoutSource === 'weighed'}
              disabled={!!retained || burnoutKg === null || burnoutSource === 'from the simulation'
                || burnoutSource === 'weighed liftoff minus simulated propellant'}
              onChange={event => setBurnoutSource(event.target.checked ? 'weighed' : 'entered')} />
              {' '}I weighed the rocket after burnout</label>)}
          {files && offeredBurnoutKg !== null && <button type="button" className="file-btn" onClick={() => {
            setValues(previous => ({ ...previous, burnout: draft('mass', offeredBurnoutKg) }));
            setDerivedPropellantKg(defaults.propellantKg);
            setBurnoutSource('weighed liftoff minus simulated propellant');
          }}>Use liftoff minus simulated propellant ({fmtSi('mass', units.mass, offeredBurnoutKg)} {units.mass})</button>}
          {retained && <p>Replace the log to recalculate with different air or weights.</p>}
        </div>
      </>}
      <div role="status">{parsing ? 'Reading and reducing the Blue Raven files…'
        : waitingForReplay ? 'Waiting for the simulation to finish…' : calculating ? 'Replaying the selected simulation…' : ''}</div>
      {(hasReading || (names.length > 0 && !parsing)) && <RealFlightResult logFailure={logFailure} showLogReasons={false} flight={{ apogeeM: apogee.si,
        topSpeedMs: speed.si, altimeter, log, simulated }} />}
      <div className="real-flight-actions">
        <button type="submit" className="file-btn file-btn-primary" disabled={parsing || calculating || waitingForReplay || saving}>Save real flight</button>
        <button type="button" className="file-btn" onClick={onClose}>Cancel</button>
      </div>
    </fieldset>
  </form>;
}
