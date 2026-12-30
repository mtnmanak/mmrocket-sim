import { noticeNumber } from '../../app/src/prefs/units.js';
import { AERO_NAME, effectiveAero, type AeroChoice } from '../../app/src/prefs/aeroChoice.js';
import { DEFAULT_PREFS } from '../../app/src/prefs/preferences.js';
import { boosterBranches } from '@online-openrocket/engine';
import {
  kernelPoisoned, KernelUnavailableError, InflatedFileTooLargeError,
  commentsOf, formatWarning, createJsXmlParser, XmlBudgetExceededError, mountMotorCount, mountNamesOf, motorMounts, resolveFlightState, setXmlParser,
  simulateFile, SimulateDesignError, type TimedSimulateFileResult, describeFile, type DescribeFileResult, SHARE_TOO_LARGE_ERROR_NAME,
} from '../../app/src/headless/index.js';
import { MOTOR_DB } from '../../app/src/services/motorDb.js';
import { loadoutMotorNames, mountedDelayEntry } from '../../app/src/services/motorLabels.js';
import { displayEcho, filenameEcho } from './filenameEcho.js';
import { hasNoMotorsFiredAbort, knownUnlitIgnition } from '../../app/src/services/ignitionEvent.js';
import { ignitionEvidence } from '../../app/src/services/flownCurves.js';
import { headlessNoteText } from '../../app/src/services/importApply.js';
import { AutoDelayCarrierIncompleteError } from '../../app/src/services/autoDelaySolver.js';
import { groupText, type NoteGroup } from '../../app/src/services/importNotes.js';
import { hasIgnitionSourceStage } from '../../app/src/tree/treeModel.js';
import { branchLandings } from '../../app/src/services/flightAdvisories.js';
import { recordedPeak } from '../../app/src/services/flightPeak.js';
import { boundWarningName, noteEcho, noteStrings, warningEcho, warningName } from './fileStrings.js';
import { stampedJson } from './stamp.js';
import { declaredBodySize, MAX_API_BODY_BYTES, BodyReservation, BodyTimeout, BodyTooLarge, readBody, ServerBusy } from './body.js';
import { checkKey, type Env } from './auth.js';
import { kernelBusy, kernelJob, KernelBusy } from './admission.js';
import { API_XML_LIMITS } from './xmlLimits.js';
import { nozzleSnapshot } from './nozzles.js';

export { API_XML_LIMITS };
setXmlParser(createJsXmlParser(API_XML_LIMITS));

const MAX_API_INFLATED_BYTES = 16 * 1024 * 1024;
const MIN_API_TIME_STEP_S = 0.05;
const MAX_API_FLIGHT_TIME_S = 1200;
const MAX_NOZZLE_MOTOR_IDS = 200;
const AERO_CHOICES = ['kbf', 'eb', 'supersonic', 'hybrid', 'auto'] as const satisfies readonly AeroChoice[];
const APP_URL = 'https://mmrsim.mountainmanrockets.com';
let kernelUnavailableLogged = false;

function error(code: string, message: string, status: number, headers?: HeadersInit): Response {
  return stampedJson({ error: { code, message } }, { status, headers });
}

function bodySizeError(received: number, declared: boolean, filename: string): Response {
  return error('FILE_TOO_LARGE', `${filenameEcho(filename)}: the API body limit is 8 MiB; ${declared ? 'declared' : 'received'} ${received.toLocaleString('en-US')} bytes. Use ${APP_URL} for larger files.`, 413);
}

function uploadBusyError(): Response {
  return error('SERVER_BUSY', 'The API is busy with other uploads. Retry in a few seconds.', 503, { 'Retry-After': '5' });
}

function kernelUnavailableError(): Response {
  if (!kernelUnavailableLogged) {
    kernelUnavailableLogged = true;
    console.error('API kernel unavailable: isolate replacement required.');
  }
  return error('KERNEL_UNAVAILABLE', 'A previous flight on this server instance was stopped part-way. Please retry later; this instance cannot recover until it is replaced.', 503);
}

async function rateLimit(limiter: NonNullable<Env['RATE_LIMITER']>, key: string): Promise<Response | undefined> {
  try {
    if (!(await limiter.limit({ key })).success) {
      return error('RATE_LIMITED', 'This API key has made too many requests. Retry in a minute.', 429, { 'Retry-After': '60' });
    }
  } catch {
    return error('INTERNAL_ERROR', 'The API request limit could not be checked. Retry in a few seconds.', 503, { 'Retry-After': '5' });
  }
  return undefined;
}

function aeroAnalysis(aeroRequested: AeroChoice, aeroModel: string, rogersKbf: boolean) {
  const aeroFlown = aeroModel === 'supersonic' || aeroModel === 'auto-supersonic' ? 'supersonic'
    : aeroModel === 'hybrid' ? 'hybrid' : rogersKbf ? 'kbf' : 'eb';
  return { aeroModel, rogersKbf, aeroRequested, aeroFlown } as const;
}

function importNoteForModel<T extends { text: string; group?: NoteGroup }>(note: T, requested: AeroChoice, used: AeroChoice): T {
  if (requested === used || !note.group?.lines.some(line => line.kind === 'I23.aero-model')) return note;
  // The importer describes the preference at open. In an API success, name
  // the model that produced the reported numbers if Auto picked a branch.
  const group = { ...note.group, lines: note.group.lines.map(line => line.kind === 'I23.aero-model'
    ? { ...line, text: `The file’s author turned Modified Barrowman off. The API used ${AERO_NAME[used]}. Choose Classic Extended Barrowman to match the author’s setting; importing changes no aerodynamics setting.` }
    : line) };
  return { ...note, group, text: groupText(group) };
}

export interface WorkerContext { waitUntil(promise: Promise<unknown>): void }
const TIMING_BASIS = 'wall-clock; not CPU time; includes waiting behind other in-isolate flights; under deployed Workers the clock only advances at I/O, so treat these as local-only';

/** Only mounts installed by the flight runner appear in its delay-resolution vector. */
function summary(out: TimedSimulateFileResult, requested: AeroChoice) {
  // simulateDesign returns editor state; use the same projection as its flight.
  const state = resolveFlightState(out.state.tree, out.state.savedConfigs, out.state.activeConfigId,
    out.state.detachedOverrides ?? {}, out.state.mountMotors);
  const mountNames = mountNamesOf(motorMounts(state.tree), warningName, boundWarningName);
  const floor = out.timeStepFloor;
  const { hardware } = out.build;
  const { ignited, inFlight } = ignitionEvidence(out.result);
  const noIgnition = ignited.size === 0 && hasNoMotorsFiredAbort(out.result.events);
  const installed = out.flight.delayResolution.mounts.flatMap(mount => {
    const motor = state.mountMotors[mount.mountId];
    return motor ? [{ mount, motor }] : [];
  });
  // Dec21:S8a-1. Disambiguate names across the installed loadout before selecting the receipt rows.
  const motorNames = loadoutMotorNames(installed.map(({ mount, motor }) => ({
    ...mountedDelayEntry(motor, MOTOR_DB), flownDelay: mount.flownDelay === 'plugged' ? Infinity : mount.flownDelay,
  })), MOTOR_DB);
  const { maxAltitude, maxVelocity, maxMachNumber } = out.result.summary;
  const analysis = aeroAnalysis(requested, out.run.aeroModel!, out.run.rogersKbf!);
  const branches = [
    { name: out.state.tree.name ?? 'Rocket', events: out.result.events },
    ...boosterBranches(out.result),
  ];
  const landings = branchLandings(branches);
  const aborts = branches.flatMap(branch => branch.events.filter(event => event.type === 'EXCEPTION'
    || (event.type === 'SIM_ABORT' && !(event.time >= (landings.get(branch)?.time ?? Infinity))))
    // The kernel's node ids come from a module counter (see motorFailures): never returned.
    .map(({ sourceId: _sourceId, motorMountId: _motorMountId, ...event }) => ({ branch: warningName(branch.name), reason: event.cause ?? event.type,
      event: { ...event, ...(event.source !== undefined ? { source: warningName(event.source) } : {}) } })));
  const incomplete = out.run.simWarnings?.some(warning => warning.key === 'INCOMPLETE_FLIGHT') ?? false;
  const climbingAgain = out.result.events.some(event => event.type === 'APOGEE') && recordedPeak(out.result).stillClimbing;
  const warnings = (out.run.simWarnings ?? []).map(warning => {
    const safe = { ...warning,
      ...(warning.sources ? { sources: warning.sources.map(source => source ? { ...source, name: warningName(source.name) } : null) } : {}) };
    const message = warningEcho(warning.message, {
      names: (warning.sources ?? []).flatMap(source => source?.name ? [source.name] : []),
      format: shown => {
        const text = formatWarning({ ...safe, message: shown });
        return headlessNoteText(`${text.label}${text.detail ? ` — ${text.detail}` : ''}`);
      },
    });
    // The descent evidence serves browser history. The API exposes the resulting message.
    const { noRecoveryDescent: _descent, ...responseWarning } = safe as typeof safe & { noRecoveryDescent?: unknown };
    return { ...responseWarning, message };
  });
  return {
    experimental: true,
    outcome: aborts.length ? 'aborted' : incomplete ? 'incomplete' : 'completed',
    partial: aborts.length > 0 || incomplete,
    aborts,
    // No node id: ids come from a module counter, so they would differ per isolate history.
    motorFailures: out.build.motorFailures.map(({ mountId, text }) => ({ mount: mountNames[mountId], text: noteEcho(headlessNoteText(text)) })),
    appVersion: out.appVersion,
    apogeeM: maxAltitude,
    maxVelocityMs: maxVelocity,
    maxMach: maxMachNumber,
    flightTimeS: out.run.totalFlightTime,
    mainFlightEvents: out.run.mainFlightEvents,
    massBasis: hardware.state !== 'ok' ? 'pad' : hardware.drySource === 'computed' ? 'airframe' : null,
    // Dec21:S8a-b1. Use the lengths and reason already recorded by the run.
    enteredRodLengthM: out.run.enteredRodLengthM ?? null,
    guidedLengthM: out.run.guidedLengthM ?? null,
    launchGuideReason: out.run.launchGuideReason ?? null,
    motors: noIgnition ? [] : installed.flatMap(({ mount, motor }, index) => {
      if (ignited.size > 0 ? !inFlight.has(mount.mountId) : knownUnlitIgnition(motor.ignition?.event, !hasIgnitionSourceStage(state.tree, mount.mountId))) return [];
      return [{
        mount: mountNames[mount.mountId] ?? warningName(mount.mountName), designation: displayEcho(motor.spec.designation),
        displayName: displayEcho(motorNames[index]!),
        manufacturer: displayEcho(motor.meta.manufacturer ?? ''),
        count: mountMotorCount(state.tree, mount.mountId), delayS: mount.flownDelay,
        ...(mount.customDelay ? { customDelay: true } : {}),
      }];
    }),
    warnings,
    notes: { ...noteStrings({ api: floor
      ? [noticeNumber(floor.appStepS, 6) === noticeNumber(floor.flownStepS, 6)
        ? `The API raised Time step to its minimum setting of ${noticeNumber(floor.flownStepS, 6)} s. The browser uses a slightly finer setting. The solver can take shorter steps.`
        : `The API raised Time step to its minimum setting of ${noticeNumber(floor.flownStepS, 6)} s. The browser sets it to ${noticeNumber(floor.appStepS, 6)} s. The solver can take shorter steps.`] : [],
      import: importNoteForModel(out.importNote, requested, analysis.aeroFlown),
      padMass: out.padMassNote && { ...out.padMassNote, text: headlessNoteText(out.padMassNote.text) } }),
      flight: [
        ...(climbingAgain ? [{ level: 'info' as const,
          text: 'The recording ended while the rocket was still climbing after an earlier peak, so apogeeM is the highest point recorded and not the apogee.' }] : []),
        ...warnings.filter(warning => warning.key === 'PLUGGED_CHARGE_MISSING' || warning.key === 'STAGE_SEPARATION_TRIGGER_MISSING')
          .map(warning => ({ level: 'caution' as const, text: warning.message })),
        ...commentsOf(out.run).map(entry => ({ ...noteStrings({ ...entry, text: '' }), text: warningEcho(entry.text, { format: headlessNoteText }) })),
      ] },
    analysis: { ...analysis, physicsRevision: out.run.physicsRevision },
  };
}

/** The /describe v1 contract (S5): the service's result, with the fragment's full app link; stampedJson adds the stamp. */
function described(out: DescribeFileResult, requested: AeroChoice) {
  const aero = aeroAnalysis(requested, out.analysis.aeroModel, out.analysis.rogersKbf);
  const notes = noteStrings({ ...out.notes, import: importNoteForModel(out.notes.import, requested, aero.aeroFlown),
    analysis: out.notes.analysis.slice(out.analysisWarningCount).map(headlessNoteText) });
  notes.analysis = [...out.notes.analysis.slice(0, out.analysisWarningCount)
    .map(text => warningEcho(text, { format: headlessNoteText })), ...notes.analysis];
  const { group: _group, ...importNote } = notes.import;
  const stages = out.stages.map(stage => ({ ...stage, name: warningName(stage.name),
    recovery: stage.recovery.map(device => ({ ...device, name: warningName(device.name) })) }));
  return {
    api: '1',
    name: displayEcho(out.name),
    sourceFormat: out.sourceFormat,
    designFingerprint: requested === 'kbf' || out.designFingerprint === null
      ? out.designFingerprint : `aero:${requested}:${out.designFingerprint}`,
    analysis: { ...out.analysis, ...aero, sourceDesignFingerprint: out.designFingerprint },
    launchMount: out.launchMount,
    mountPath: out.mountPath,
    // Mount names were projected from raw names before duplicate numbering.
    mounts: out.mounts.map(mount => ({ ...mount, stageName: warningName(mount.stageName) })),
    stages,
    fragment: out.fragment,
    link: `${APP_URL}/${out.fragment}`,
    notes: { ...notes, import: importNote },
  };
}

export const worker = {
  async fetch(request: Request, env: Env | undefined, ctx: WorkerContext): Promise<Response> {
    const started = performance.now();
    let filename = '';
    let describing = false;
    // Held until the response is built: every exit below gives the body bytes back.
    let reservation: BodyReservation | undefined;
    try {
      const url = new URL(request.url);
      if (url.pathname === '/health') {
        if (request.method !== 'GET') return error('METHOD_NOT_ALLOWED', 'Use GET for /health.', 405, { Allow: 'GET' });
        return stampedJson({ ok: true, api: 's1' });
      }
      const listingNozzles = url.pathname === '/nozzles';
      if (listingNozzles) {
        if (request.method !== 'GET') return error('METHOD_NOT_ALLOWED', 'Use GET for /nozzles.', 405, { Allow: 'GET' });
      } else {
        if (url.pathname !== '/describe' && url.pathname !== '/experimental/fly') return error('NOT_FOUND', 'Unknown endpoint.', 404);
        if (request.method !== 'POST') return error('METHOD_NOT_ALLOWED', 'Use POST with a raw design file.', 405, { Allow: 'POST' });
      }
      describing = url.pathname === '/describe';
      const key = await checkKey(request, env?.API_KEYS);
      if ('code' in key) {
        if (key.code === 'NOT_CONFIGURED') return error(key.code, 'The API is not configured yet.', 503);
        const message = key.code === 'API_KEY_REQUIRED' ? 'This API needs a key.' : 'This API key is not recognised.';
        return error(key.code, message + ' To fly a design yourself, use ' + APP_URL + '.', 401,
          { 'WWW-Authenticate': 'Bearer realm="mmrsim-api"' });
      }
      if (!env?.RATE_LIMITER) return error('NOT_CONFIGURED', 'The API is not configured yet.', 503);
      if (listingNozzles) {
        const ids = url.searchParams.getAll('motorId');
        const refusal = ids.length > MAX_NOZZLE_MOTOR_IDS
          ? error('TOO_MANY_MOTOR_IDS', `Supply at most ${MAX_NOZZLE_MOTOR_IDS} motor IDs.`, 400)
          : ids.some(id => !/^[0-9a-f]{24}$/.test(id))
            ? error('INVALID_MOTOR_ID', 'Motor IDs must be 24 lowercase hexadecimal characters.', 400) : undefined;
        if (refusal) return (await rateLimit(env.RATE_LIMITER, 'refused:' + key.name)) ?? refusal;
        const limited = await rateLimit(env.RATE_LIMITER, key.name);
        if (limited) return limited;
        try {
          const nozzles = await nozzleSnapshot(new Set(ids));
          return stampedJson({ api: '1', nozzles }, { headers: { 'Cache-Control': 'private, max-age=3600', Vary: 'Authorization' } });
        } catch {
          return error('NOZZLE_DATA_UNAVAILABLE', 'The nozzle data could not be loaded. Please try again later.', 503);
        }
      }
      filename = url.searchParams.get('filename')?.trim() ?? '';
      const models = url.searchParams.getAll('aero');
      const requested = models.length === 0 ? 'kbf' : AERO_CHOICES.find(choice => choice === models[0]);
      if (models.length > 1 || requested === undefined) {
        const limited = await rateLimit(env.RATE_LIMITER, 'refused:' + key.name);
        return limited ?? error('INVALID_AERO', `Supply exactly one aero value from ${AERO_CHOICES.join(', ')}.`, 400);
      }
      const aero = { ...effectiveAero(DEFAULT_PREFS, requested), autoSupersonic: false };
      // Cheap refusals have their own bounded allowance, never an unlimited bypass.
      const declared = declaredBodySize(request);
      const refusal = !filename ? error('FILENAME_REQUIRED', 'Supply the design filename in ?filename=.', 400)
        : !request.body || declared === 0 ? error('EMPTY_FILE', 'Supply a raw design file as the request body.', 400)
          : declared !== undefined && declared > MAX_API_BODY_BYTES ? bodySizeError(declared, true, filename)
            : kernelPoisoned() ? kernelUnavailableError()
              : kernelBusy() ? error('KERNEL_BUSY', 'The API is busy with other designs. Retry in a few seconds.', 503, { 'Retry-After': '5' }) : undefined;
      if (refusal) return (await rateLimit(env.RATE_LIMITER, 'refused:' + key.name)) ?? refusal;
      // Reserve the first 64 KiB atomically before awaiting the work limiter.
      reservation = new BodyReservation();
      try { reservation.setKey(key.name); reservation.prepare(); }
      catch (e) {
        if (!(e instanceof ServerBusy)) throw e;
        return (await rateLimit(env.RATE_LIMITER, 'refused:' + key.name)) ?? uploadBusyError();
      }
      const limited = await rateLimit(env.RATE_LIMITER, key.name);
      if (limited) return limited;
      const readingStarted = performance.now();
      const data = await readBody(request, reservation, started + 30_000);
      if (!data.byteLength) return error('EMPTY_FILE', 'Supply a raw design file as the request body.', 400);
      const readMs = performance.now() - readingStarted;
      if (describing) {
        // Read only dry statics with the requested model. The build and its
        // handle reads take the kernel lock inside describeFile; the import before it and
        // the fragment compression after it run outside, so the watchdog's microtask-only
        // assumption holds. No flight, auto-delay solve or Mach probe.
        const description = kernelJob(() => describeFile(data, filename, {
          aero,
          kernelDeadHolderMs: 10_000, maxInflatedBytes: MAX_API_INFLATED_BYTES, designName: displayEcho,
          includeImportNoteGroup: true, mountName: warningName, boundNumberedMountName: boundWarningName,
        }));
        ctx.waitUntil(description.catch(() => undefined));
        return stampedJson(described(await description, requested));
      }
      // The bundled snapshot is the only external motor source.
      // simulateFile takes withKernel internally. An outer lock here would deadlock.
      // A microtask-only flight has no macrotask cancellation point inside withKernel.
      // Shipped Wrangler bundles, old unminified kernel/full -> minified ASCII
      // patched kernel/summary: smallest workerd V8 old-space caps in 2 MiB steps,
      // worst across measured designs 88 -> 60 MiB, flight-bound worst 88 -> 44,
      // Worker start floor 38 -> 22; typed-array storage is outside these caps.
      // 129/129 API responses identical (excluding timing). notes.flight still returns
      // low rod-exit thrust:weight using the same WGS84 model at pad latitude and
      // interpolated height rather than reading the kernel's per-step g (which also
      // follows the rocket's drifting latitude); the difference is at rounding level.
      // Summary carries local sound speed (Vs). The shared report grades every
      // opening on Mach * Vs when available, with fallbacks for missing samples.
      const flight = kernelJob(() => simulateFile(data, filename, {
        aero,
        network: 'forbid', reportSeries: 'summary', yieldToUi: () => Promise.resolve(), computeDesignFingerprint: false,
        kernelDeadHolderMs: 10_000, minTimeStepS: MIN_API_TIME_STEP_S, maxInflatedBytes: MAX_API_INFLATED_BYTES,
        maxFlightTimeS: MAX_API_FLIGHT_TIME_S,
        mountName: warningName, boundNumberedMountName: boundWarningName,
        // The design's name, as every response shows it: bounded and made safe like the filename echo.
        designName: displayEcho,
      }));
      // Defence in depth: keep the real flight and its cleanup alive after disconnect.
      ctx.waitUntil(flight.catch(() => undefined));
      const out = await flight;
      return stampedJson({ ...summary(out, requested), timing: {
        basis: TIMING_BASIS,
        parseMs: readMs + out.timing.parseMs,
        flyMs: out.timing.flyMs,
        totalMs: performance.now() - started,
      } });
    } catch (e) {
      // Display only. The full filename can prefer a ZIP member and supplies the fallback format.
      if (e instanceof BodyTimeout) return error('BODY_TIMEOUT', e.message, 408);
      if (e instanceof BodyTooLarge) {
        return bodySizeError(e.received, e.declared, filename);
      }
      const shown = filenameEcho(filename);
      if (e instanceof InflatedFileTooLargeError) {
        const size = e.sizeBytes === undefined ? '' : ` This file reaches at least ${e.sizeBytes.toLocaleString('en-US')} bytes.`;
        return error('FILE_TOO_LARGE', `${shown}: the API inflated XML limit is 16 MiB.${size} Use ${APP_URL} for larger files.`, 413);
      }
      if (e instanceof XmlBudgetExceededError) {
        return error('FILE_TOO_LARGE', `${shown}: ${e.message} Use ${APP_URL} for larger files.`, 413);
      }
      if (e instanceof Error && e.name === SHARE_TOO_LARGE_ERROR_NAME) {
        return error('LINK_TOO_LARGE', `${shown}: this design is too large for a share link (the app's limit is 4 MiB of design XML and 1,048,576 link characters). Use ${APP_URL}/ with the file itself.`, 413);
      }
      if (e instanceof KernelBusy) {
        return error('KERNEL_BUSY', 'The API is busy with other designs. Retry in a few seconds.', 503, { 'Retry-After': '5' });
      }
      if (e instanceof ServerBusy) {
        return uploadBusyError();
      }
      if (e instanceof KernelUnavailableError) {
        return kernelUnavailableError();
      }
      if (e instanceof SimulateDesignError) {
        const codes = { file: 'FILE_TOO_LARGE', parse: 'INVALID_FILE', build: 'DESIGN_BUILD_FAILED',
          'no-motor': 'NO_MOTOR', flight: 'FLIGHT_FAILED' } as const;
        // Auto delay errors put mount names before the final remedy sentence without quotes.
        const remedyAt = e.kind === 'flight' && e.message.startsWith('Auto delay did not settle for ')
          ? e.message.lastIndexOf('. ') + 2 : 0;
        const message = e.kind === 'flight' && e.cause instanceof AutoDelayCarrierIncompleteError
          ? `Auto delay did not settle for ${warningName(e.cause.mountName)}: the carrier flight aborted or ended before landing. This API uses a fixed Maximum flight time of ${noticeNumber(MAX_API_FLIGHT_TIME_S, 6)} s. Open the file in ${APP_URL} to review the flight, adjust the time limit if it was reached, or choose a fixed delay.`
          : e.message.slice(0, remedyAt) + headlessNoteText(e.message.slice(remedyAt));
        return stampedJson({ error: { code: codes[e.kind], message: e.kind === 'build' ? warningEcho(message) : noteEcho(message),
          ...(e.importNote ? { importNote: noteStrings(e.importNote) } : {}) } },
        { status: e.kind === 'file' ? 413 : e.kind === 'parse' ? 400 : 422 });
      }
      return error('INTERNAL_ERROR', describing ? 'The design could not be described.' : 'The design could not be simulated.', 500);
    } finally {
      reservation?.release();
    }
  },
};

// eslint-disable-next-line no-restricted-syntax -- Cloudflare's module Worker entry requires a default export.
export default worker;
