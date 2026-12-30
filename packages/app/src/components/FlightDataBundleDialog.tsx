import { useEffect, useMemo, useRef, useState } from 'react';
import { strFromU8, strToU8, zipSync } from 'fflate';
import { Modal } from './Modal.js';
import { Note } from './Note.js';
import { WeatherCredit } from './WeatherCredit.js';
import { handoffFocus, handoffFocusAfterCommit } from './useFocusHandoff.js';
import { formatRunLabel, describeRunChanges, LEGACY_RUN_MATCH_UNCHECKED } from '../services/simReport.js';
import { flightDataBundleContents, flightDataBundleFiles, flightDataBundleLongitudeComparison, flightDataBundleWeatherCredit, type FlightDataBundleInput } from '../services/flightDataBundle.js';
import { fmtFieldValue, readDecimal, siToUi, uiToSi } from '../prefs/units.js';
import { displayUnitDraft, type UnitDraft } from '../prefs/unitDraft.js';
import { usePrefs } from '../prefs/PrefsContext.js';
import { timedName } from '../services/fileName.js';
import { captureExportDownloadFallback, exportDownloadFallbackNote, saveFile } from '../services/saveFile.js';
import { BundleReplayBusy, replayAdvice, type SharedFlight } from '../services/sharedFlight.js';
import { newestRealFlight, realFlightMeasurements } from '../services/realFlights.js';

export type FlightDataBundleSource = Omit<FlightDataBundleInput, 'includeCoordinates' | 'measurements' | 'attachment' | 'sharedFlight'> & {
  prepare?: (signal: AbortSignal) => Promise<SharedFlight>;
};
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
type BundleDraft = UnitDraft & { originalSi?: number };
const MEASUREMENT_ERROR = Symbol('measurement error');
const MEASUREMENT_ERRORS = {
  'bundle-number-error': 'Enter zero or a positive number (1.5 or 1,5), without thousands separators, or leave it blank.',
  'bundle-unit-range-error': 'This value is too large to show in the current unit. Switch back to the unit you typed it in, enter a smaller value, or leave it blank.',
};
export function FlightDataBundleDialog({ source, onClose }: { source: FlightDataBundleSource; onClose: () => void }) {
  const { prefs } = usePrefs();
  const units = prefs.units;
  const [includeCoordinates, setIncludeCoordinates] = useState(false);
  // A fingerprint or a form edit keeps the same request. Coordinate consent
  // cancels pending work and a finished copy stays available for reuse.
  const { prepare } = source;
  const [prepared, setPrepared] = useState<{ request: typeof prepare; copy?: SharedFlight; error?: Error }>();
  const [retry, setRetry] = useState(0);
  const current = prepared?.request === prepare ? prepared : undefined;
  const sharedFlight = current?.copy;
  const unavailable = prepare ? current?.error?.message : 'The app could not repeat this flight.';
  const canRetry = current?.error instanceof BundleReplayBusy;
  useEffect(() => {
    if (!prepare || includeCoordinates || sharedFlight) return;
    const controller = new AbortController();
    const { signal } = controller;
    void prepare(signal).then(copy => {
      if (!signal.aborted) setPrepared({ request: prepare, copy });
    }, (error: unknown) => {
      if (!signal.aborted) setPrepared({ request: prepare,
        error: error instanceof Error ? error : new Error('The app could not repeat this flight.') });
    });
    return () => controller.abort();
  }, [prepare, includeCoordinates, sharedFlight, retry]);
  const [altimeterType, setAltimeterType] = useState('');
  const [notes, setNotes] = useState('');
  const newest = newestRealFlight(source.realFlights?.filter(flight => flight.runId === source.run.id) ?? []);
  const prefill = newest && realFlightMeasurements(newest);
  const [apogee, setApogee] = useState<BundleDraft>(() => ({ text: '', unit: units.altitude, originalSi: prefill?.apogeeM ?? undefined }));
  const [velocity, setVelocity] = useState<BundleDraft>(() => ({ text: '', unit: units.velocity, originalSi: prefill?.topSpeedMs ?? undefined }));
  const [mass, setMass] = useState<UnitDraft>({ text: '', unit: units.mass });
  const [attachment, setAttachment] = useState<FlightDataBundleInput['attachment']>();
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | typeof MEASUREMENT_ERROR>('');
  const [status, setStatus] = useState('');
  const readId = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const saving = useRef(false);
  const firstInvalid = useRef<HTMLInputElement | null>(null);
  const weatherCredit = flightDataBundleWeatherCredit(source);
  const longitudeComparison = flightDataBundleLongitudeComparison(source);
  const basePreview = useMemo(() => {
    if (!includeCoordinates && !sharedFlight) return { files: null, notices: [], error: '' };
    try {
      return { ...flightDataBundleContents({ ...source, includeCoordinates, sharedFlight, measurements: {
        altimeterType: '', apogeeM: null, maxVelocityMs: null, liftoffMassKg: null, notes: '',
      }, ...(attachment ? { attachment } : {}) }), error: '' };
    } catch (e) { return { files: null, filename: '', notices: [], error: e instanceof Error ? e.message : String(e) }; }
  }, [source, includeCoordinates, sharedFlight, attachment]);
  const previewText = useMemo(() => Object.fromEntries(Object.entries(basePreview.files ?? {})
    .filter(([path]) => !path.startsWith('attachment/'))
    .map(([path, bytes]) => [path, strFromU8(bytes)])), [basePreview]);
  const measurement = (quantity: 'altitude' | 'velocity' | 'mass', label: string,
    draft: BundleDraft, setDraft: (next: BundleDraft) => void) => {
    const unit = units[quantity];
    const n = readDecimal(draft.text);
    const si = draft.originalSi ?? (n === null ? null : uiToSi(quantity, draft.unit, n));
    let errorId: keyof typeof MEASUREMENT_ERRORS | undefined;
    if ((draft.originalSi !== undefined || draft.text.trim() !== '')
      && (si === null || si < 0 || !Number.isFinite(si))) errorId = 'bundle-number-error';
    else if (draft.unit !== unit && si !== null && !Number.isFinite(siToUi(quantity, unit, si))) errorId = 'bundle-unit-range-error';
    return {
      quantity, label: `${label} (${unit})`, si: errorId === 'bundle-number-error' ? null : si,
      value: draft.originalSi === undefined ? displayUnitDraft(quantity, draft, unit, si, prefs.fieldPrecision)
        : fmtFieldValue(siToUi(quantity, unit, draft.originalSi), prefs.fieldPrecision),
      errorId,
      set: (text: string) => {
        setError(e => e === MEASUREMENT_ERROR ? '' : e);
        setDraft({ text, unit });
      },
    };
  };
  const measuredApogee = measurement('altitude', 'Measured apogee above launch', apogee, setApogee);
  const measuredVelocity = measurement('velocity', 'Measured max velocity', velocity, setVelocity);
  const measuredMass = measurement('mass', 'As-flown liftoff mass, motor in', mass, setMass);
  const fields = [measuredApogee, measuredVelocity, measuredMass];
  const firstErrorId = fields.find(f => f.errorId)?.errorId;
  const alertText = error === MEASUREMENT_ERROR ? firstErrorId && MEASUREMENT_ERRORS[firstErrorId] : error;
  const files: Record<string, Uint8Array> | null = basePreview.files && { ...basePreview.files,
    'measurements.json': strToU8(JSON.stringify({ altimeterType, apogeeM: measuredApogee.si,
      maxVelocityMs: measuredVelocity.si, liftoffMassKg: measuredMass.si, notes }, null, 2) + '\n'),
  };
  const preview = { ...basePreview, files };
  const download = async (form: HTMLFormElement) => {
    if (saving.current || reading || !preview.files) return;
    setError(''); setStatus('');
    if (firstErrorId) {
      setError(MEASUREMENT_ERROR);
      firstInvalid.current?.focus();
      return;
    }
    const receiveOutside = captureExportDownloadFallback();
    const active = document.activeElement;
    if (active && form.contains(active) && (active.matches('button[type="submit"]') || active.closest('fieldset'))) {
      handoffFocus(active, closeButton.current);
    }
    saving.current = true; setBusy(true);
    try {
      // Zip exactly the contents being previewed, including this manifest.
      const bytes = zipSync(preview.files);
      const outcome = await saveFile(new Blob([new Uint8Array(bytes)], { type: 'application/zip' }), {
        // The minute of the export, however long the dialog has been open.
        suggestedName: timedName(source.design.name, 'flight-data-bundle', 'zip'), mime: 'application/zip', extensions: ['.zip'], description: 'Flight-data bundle',
      });
      const fallback = exportDownloadFallbackNote(outcome);
      if (!fileInput.current) {
        if (fallback) receiveOutside(fallback);
      } else if (outcome.kind !== 'cancelled') {
        const receipt = fallback ?? (outcome.kind === 'saved' ? 'ZIP saved.' : 'ZIP handed to the browser for download.');
        setStatus(`${receipt} You can attach it to a message or forum post.`);
      }
    } catch (e) { setError(`Could not save the ZIP: ${e instanceof Error ? e.message : String(e)}`); }
    finally { saving.current = false; setBusy(false); }
  };
  return <Modal label="Export flight-data bundle" className="flight-bundle-dialog" onClose={onClose}>
    <div className="flight-bundle">
      <h2>Export flight-data bundle</h2>
      <p>Selected run: <strong>{formatRunLabel(source.run)}</strong>. Nothing is sent anywhere.
        Download one ZIP to attach to a message or forum post for the app owner.</p>
      <Note tier={source.changedSince?.length || longitudeComparison === 'different' ? 'caution' : 'information'} as="p">
        The design file is the current design.
        {source.changedSince === null ? ' Whether its simulation-relevant inputs match this run is unknown.' : source.changedSince.length
          ? ` ${describeRunChanges(source.changedSince, 'since this run')}${source.changedSince.includes(LEGACY_RUN_MATCH_UNCHECKED)
            ? '.' : '; its results describe the earlier rocket.'}`
          : ' Simulation-relevant inputs match the selected run; this comparison excludes site longitude and design names or appearance.'}
        {longitudeComparison === 'different' && " The current design's site longitude differs from the selected run's recorded site."}
        {' '}The app does not retain an earlier design file with each run.
      </Note>
      <p>{source.run.exportContext ? 'Launch settings and the weather receipt are from the selected run. The receipt may differ from the launch settings after manual edits. A null weather receipt means none was recorded.'
        : 'Launch settings and weather were not recorded with this older run. Their bundle entry is null; current settings remain in the current design file.'}
        {' '}{!includeCoordinates || source.result ? 'Available per-step data may be sampled.' : 'Only the saved summary is available; raw time series are not saved in run history.'}</p>
      {weatherCredit.openMeteo && <p><WeatherCredit geoNames={includeCoordinates && weatherCredit.geoNames} /></p>}
      <form noValidate onSubmit={e => { e.preventDefault(); void download(e.currentTarget); }}>
        <fieldset disabled={busy}>
          <legend>What you measured (optional)</legend>
          <p>Leave unknown values blank. These values do not change the design or simulation.</p>
          <label>Altimeter type / model<input value={altimeterType} onChange={e => setAltimeterType(e.target.value)} /></label>
          {fields.map((f, i) => <label key={f.quantity}>{f.label}<input type="text" inputMode="decimal" value={f.value}
            ref={el => { if (f.errorId && !fields.slice(0, i).some(p => p.errorId)) firstInvalid.current = el; }}
            aria-invalid={!!f.errorId} aria-describedby={f.errorId}
            onChange={e => f.set(e.target.value)} /></label>)}
          {Object.entries(MEASUREMENT_ERRORS).map(([id, message]) => fields.some(f => f.errorId === id) && <p key={id} id={id}>{message}</p>)}
          <label>Notes<textarea className="resize-none" rows={5} value={notes} onChange={e => setNotes(e.target.value)} /></label>
          <label>Data-log file (optional, up to 25 MiB)<input ref={fileInput} type="file" disabled={reading} onChange={e => { void (async () => {
            const input = e.currentTarget;
            const file = input.files?.[0];
            const id = ++readId.current;
            setAttachment(undefined); setError('');
            if (!file) return;
            if (file.size > MAX_ATTACHMENT_BYTES) { setError('Choose a data-log file no larger than 25 MiB.'); input.value = ''; return; }
            handoffFocus(input, closeButton.current);
            setReading(true);
            try {
              const bytes = new Uint8Array(await file.arrayBuffer());
              if (readId.current === id) setAttachment({ name: file.name, bytes });
            } catch { if (readId.current === id) {
              input.value = '';
              setError('Could not read that file. Choose it again or leave it out.');
            } }
            finally { if (readId.current === id) setReading(false); }
          })(); }} /></label>
          <p role="status" className={reading ? undefined : 'sr-only'}>{reading ? 'Reading the data-log file…' : ''}</p>
          {attachment && <p>{attachment.name} ({attachment.bytes.byteLength} bytes) <button type="button" className="file-btn"
            onClick={event => {
              handoffFocusAfterCommit(event.currentTarget, () => {
                ++readId.current;
                setAttachment(undefined);
                if (fileInput.current) fileInput.current.value = '';
              }, () => fileInput.current);
            }}>Leave out attachment</button></p>}
          <label className="bundle-coordinate-choice"><input type="checkbox" checked={includeCoordinates}
            onChange={e => {
              if (e.target.checked && !sharedFlight) setPrepared(undefined);
              setIncludeCoordinates(e.target.checked);
            }} /> Include launch site coordinates</label>
          <p>{includeCoordinates ? 'Latitude and longitude are included in the design, recorded launch/weather data and available flight series.'
            : 'Without the coordinates, the app flies the rocket again at 45 degrees latitude for the bundle. Results can differ a little from the flight on screen, as can warnings and events near a limit. The app leaves out latitude, longitude and weather place labels. Enter the coordinates again before flying the design file. The site altitude stays in. Weather with the site’s time zone, your computer’s time zone (inferred from the file name and export time), names and notes can still point to the place. If the site must stay private, do not share this bundle.'}
            {' '}Design names, comments, your notes, and attachment contents are unchanged. Check them for location or personal details before sharing.</p>
          {(newest || attachment) && <p>A saved real flight or a flight log can give the exact place.</p>}
        </fieldset>
        <p role="status">{!includeCoordinates && !sharedFlight && (unavailable
          ? (canRetry || source.run.batch ? unavailable : `${unavailable} ${replayAdvice}`)
          : 'Preparing the bundle flight at 45 degrees latitude…')}</p>
        {!includeCoordinates && canRetry && <button type="button" className="file-btn" onClick={event => {
          handoffFocus(event.currentTarget, closeButton.current);
          setPrepared(undefined);
          setRetry(attempt => attempt + 1);
        }}>Try again</button>}
        <h3>Inside this ZIP</h3>
        {preview.notices.length > 0 && <Note tier="caution">{preview.notices.map(n => <p key={n}>{n}</p>)}</Note>}
        <p>Expand each file to review its exact contents before downloading. JSON measurements use null for unknown values.
          {' '}The attachment is copied unchanged and is not displayed here.</p>
        {preview.files ? flightDataBundleFiles(!!preview.files['flight-data.csv'], attachment?.name, !!preview.files['real-flights.json']).map(f => <details key={f.path}>
          <summary>{f.path} ({preview.files![f.path]!.byteLength} bytes)</summary>
          <p>{f.description}</p>
          {!f.path.startsWith('attachment/') && <pre tabIndex={0}>{f.path === 'measurements.json'
            ? strFromU8(preview.files![f.path]!) : previewText[f.path]}</pre>}
        </details>) : preview.error && <Note tier="information" as="p">Preview unavailable: {preview.error}</Note>}
        {/* Always mounted (audit 2026-09-22): an alert inserted with its text already in place is announced unreliably. */}
        <div className="bundle-alert" role="alert">{alertText && <Note tier="information" as="p">{alertText}</Note>}</div>
        <p role="status">{status}</p>
        <div className="modal-actions">
          <button ref={closeButton} type="button" className="file-btn" onClick={onClose}>Close</button>
          <button type="submit" className="file-btn file-btn-primary" disabled={busy || reading || !preview.files} aria-busy={busy}>Download ZIP</button>
        </div>
      </form>
    </div>
  </Modal>;
}
