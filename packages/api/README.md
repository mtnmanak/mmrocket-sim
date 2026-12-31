# MMRocket Sim API

A Cloudflare module Worker that opens and flies a raw `.ork`, `.rkt` or `.CDX1` through the app's existing headless path and OpenRocket 24.12 Java core compiled with TeaVM. It also serves the bundled nozzle data. GPL-3.0-or-later; see the repository LICENSE.

Live at `https://api.mmrsim.mountainmanrockets.com` since 2026-10-29 (commit `9978d0ad`, API deploy run 40964828731, dispatched by the owner). API v1 was first deployed 2026-11-03 (API deploy run 41671822797; /health reported app 0.197). These are recorded first-live facts, not a fresh live check; subsequent deployments and changes are recorded in the API guides (User Guide and Technical Reference) given to API users. The source implements the stable v1 `/describe` contract (`api: "1"`). Links stored now keep working; any future format will be read alongside the old, with every old reader kept. `/experimental/fly` is for testing and is not a contract. Every completed `Deploy` run on `main` creates an `API deploy` run (`api-deploy.yml`). Only a successful app deploy for the commit still at the head of `main` builds the Worker. It then deploys by itself, or waits for the owner: see *Who approves a deploy*. All jobs are skipped in other automatic runs.


## Who approves a deploy

A normal release deploys by itself once build and tests have passed. The owner is asked first (the job `approve`, environment `api-review`):

- when something that callers rely on has changed since the last API deploy. `contract.json` holds it: addresses, parameters, the fields of the answers with their types, error codes, the link format and the rate limit. `src/contract.test.ts` compares it with what the Worker does. After a wanted change, tell the people who call the API, then run `UPDATE_API_CONTRACT=1 npx vitest run src/contract.test.ts` in this folder. A field that keeps its name but changes its meaning is invisible to that test, and so is a field that is now sometimes empty. Raise `meaning` in `contract.json` by hand for both;
- when `wrangler.toml` or a file of the deploy procedure has changed (`scripts/api-release.mjs` lists them);
- when the live API does not answer or is not the version last deployed, when the deploy before failed after its upload, or when no finished deploy is on record;
- always for a delete.

The run stops if `api-review` has no required reviewer. All this guards against mistakes, not against someone who can push to `main`: they can change the procedure itself. Running a failed job again by hand keeps the approval that the run already had. After an upload the workflow asks the live API for its version. If the answer is not right within a few minutes, the version that served before comes back, if it is known, and the run fails. Routes and the domain do not come back that way, nor does anything after a delete: a delete also removes the `API_KEYS` secret. The first deploy after a delete therefore ends as failed until the secret is set again: set it, then run the failed job again. That check uses no key, so it proves that the Worker starts, routes and refuses, not that it can fly a design; the test suites do that before the upload.

## Access and limits

The configured hostname is `https://api.mmrsim.mountainmanrockets.com`, a Workers Custom Domain. `workers.dev` and preview URLs are disabled. `GET /health` is public. Every other route requires `Authorization: Bearer <key>` (scheme case-insensitive). Missing or unknown keys get 401 and a link to the app. Path and method checks run first, followed by key verification and configuration. An invalid `aero` selector, missing filename, absent body, declared oversize bodies, a poisoned kernel, an already-full kernel queue and the per-key upload guard are refused before upload using a separate bounded refusal allowance. After authentication and configuration, the Worker checks `aero` before the filename, body and admission checks. Requests that pass the cheap checks use the work rate limit before loading nozzle data or reading and admitting a design. A rejecting rate-limit binding fails closed with 503 `INTERNAL_ERROR` and `Retry-After: 5` on every keyed route.

The `API_KEYS` Worker secret contains newline- or comma-separated `<name>:<sha256>` entries: names match `[a-z0-9-]{1,32}`, hashes are 64 lowercase hex digits. Blank/malformed lines are skipped; no valid entries, or a missing `RATE_LIMITER`, fails closed with 503 `NOT_CONFIGURED`. The app never receives a caller's key. Rate-limit identifiers use the configured name, with a `refused:` prefix for cheap refusals; they never contain the credential.

From `packages/api`, the owner runs `node scripts/new-api-key.mjs <name>`. Pass every existing `name:hash` entry as an extra argument, or pass comma- or newline-separated entries in one argument; surrounding entry whitespace is trimmed. It generates a 32-random-byte base64url key and writes no files. The key (shown once) and the next steps go to **stderr**; **stdout is only the one comma-separated secret line** holding every entry, so it can be piped. **Pipe the line into Wrangler; never paste it at the prompt.** On go-live night an interactive paste created a secret *named after* the line, and the Worker kept answering `NOT_CONFIGURED`. In PowerShell, from `packages/api`:

```powershell
$line = node scripts/new-api-key.mjs thrustcurve          # the key prints on screen once; $line holds name:hash
$line | npx wrangler secret put API_KEYS
# Adding a second key later keeps the first: pass the existing line.
$line = node scripts/new-api-key.mjs owner $line
$line | npx wrangler secret put API_KEYS
```

The secret replaces the whole list, so leaving an entry out revokes that key. `npx wrangler secret list` shows the secret names only: expect exactly `API_KEYS`. Keep the key out of logs, chat and files, and send it by a one-time link with a passphrase sent another way, never plain email. Existing keys must contain only printable ASCII characters without spaces (bytes 0x21 through 0x7e); the script refuses other characters without echoing them. To hash an existing key, pipe it on stdin to `node scripts/new-api-key.mjs <name> --hash`; the script strips one leading U+FEFF from Windows PowerShell 5.1 piping and a final LF/CRLF before validating the key. Existing entries can also be passed as extra arguments, and stdout contains only the combined comma-separated line. A same-name rotation prints `Replaced the existing <name> entry.` to stderr. For local dev, supply the same secret through an ignored `.dev.vars` file. Never commit keys or secret files.

- Each key name has two approximate rate thresholds of 20 requests per 60 seconds per Cloudflare location, one for work and one for cheap refusals. Requests can exceed a threshold while counts synchronize. When the binding denies a request in either bucket, the Worker returns 429 with `Retry-After: 60`. For `/nozzles`, cheap refusals are `INVALID_MOTOR_ID` and `TOO_MANY_MOTOR_IDS`. For design routes, they are `INVALID_AERO`, `FILENAME_REQUIRED`, `EMPTY_FILE` when no body stream exists or Content-Length is zero, declared-oversize `FILE_TOO_LARGE`, pre-upload `KERNEL_UNAVAILABLE`, `KERNEL_BUSY`, and `SERVER_BUSY` when the initial 64 KiB reservation would exceed the per-key or isolate reader budget. Filename, empty-body and declared-oversize checks precede kernel and reader capacity checks, so deterministic 400/413 errors take precedence over busy responses. A stream found empty only after reading, or a queue/buffer budget that fills during upload, still spends a work token. [Cloudflare rate-limit accuracy](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/#accuracy)
- Both design routes share three admitted jobs per isolate, one kernel holder plus at most two waiters. A full queue is checked before upload and checked again at admission after upload. A fourth job gets 503 `KERNEL_BUSY` with `Retry-After: 5`. Slots cover the entire service promise, including import and describe's compression. After a client disconnect, `ctx.waitUntil` can extend execution by up to 30 seconds. A job can still be canceled by the platform before its promise settles. The Worker releases the slot when the promise settles. A killed flight whose promise never settles retains its slot until isolate replacement. The 10 s dead-holder watchdog rejects queued calls and poisons the kernel, and those rejected jobs release their slots. [Cloudflare Worker context](https://developers.cloudflare.com/workers/runtime-apis/context/#waituntil)
- The upload reader's deadline is 30 seconds from handler start, including time spent on authentication and rate limiting. If the reader reaches its deadline while the request is still active, the Worker cancels the read, responds with 408 `BODY_TIMEOUT` and releases the buffer reservation. A client disconnect or platform termination can end the request first. The timer is cleared on every reader exit.
- Body 8 MiB, inflated XML 16 MiB; reader capacity 24 MiB per isolate including buffers during growth. Each configured key name may reserve at most 12 MiB across both routes, leaving at least half the reader budget available to other keys. There is no upload-count cap. Initial reservations of 64 KiB are claimed before the work limiter; a reservation that would cross either byte cap gets 503 `SERVER_BUSY`, `Retry-After: 5`, without reading or spending a work token. Growth checks both byte caps before allocating; a refusal after reading spends a work token. Bytes remain charged to the key until returned during shrinking or response cleanup, including while kernel work runs. XML: 16,000 kept elements, 64,000 nodes and depth 64; omitted stored-flight samples have separate 1,000,000-element / 4,000,000-node limits.

### Error contract

Every route uses the stamped error envelope described below. A design-route error can include an `error.importNote` with this shape.

```typescript
{
  text: string,
  severity: "info" | "warn" | "error",
  group?: { heading?: string, lines: { kind: string, tier: "information" | "caution" | "danger",
    text: string, configuration?: string, part?: string }[] },
  expand?: boolean
}
```

| HTTP | Code | Meaning / headers |
| --- | --- | --- |
| 400 | `FILENAME_REQUIRED` | Missing filename |
| 400 | `EMPTY_FILE` | Empty body |
| 400 | `INVALID_FILE` | Refused import |
| 400 | `INVALID_AERO` | A design route received an unsupported, empty, or repeated `aero` value |
| 400 | `INVALID_MOTOR_ID` | A `motorId` value is empty or fails the 24-lowercase-hex format |
| 400 | `TOO_MANY_MOTOR_IDS` | More than 200 `motorId` parameters, counting repeats |
| 401 | `API_KEY_REQUIRED` | Missing/non-Bearer credentials; `WWW-Authenticate: Bearer realm="mmrsim-api"` |
| 401 | `API_KEY_INVALID` | Unknown Bearer key; same challenge |
| 404 | `NOT_FOUND` | Unknown path |
| 405 | `METHOD_NOT_ALLOWED` | Wrong method. `Allow: GET` for `/health` and `/nozzles`, `Allow: POST` for `/describe` and `/experimental/fly` |
| 408 | `BODY_TIMEOUT` | Upload deadline |
| 413 | `FILE_TOO_LARGE` | Body, inflate or XML limit |
| 413 | `LINK_TOO_LARGE` | Describe share-link limit |
| 422 | `DESIGN_BUILD_FAILED` | Build refusal |
| 422 | `NO_MOTOR` | Fly requires a usable motor |
| 422 | `FLIGHT_FAILED` | Flight refusal |
| 429 | `RATE_LIMITED` | Per-key limit; `Retry-After: 60` |
| 503 | `NOT_CONFIGURED` | Missing usable key configuration or binding |
| 503 | `SERVER_BUSY` | Isolate 24 MiB or per-key 12 MiB reader-capacity budget; `Retry-After: 5` |
| 503 | `KERNEL_BUSY` | Three admitted jobs; `Retry-After: 5` |
| 503 | `KERNEL_UNAVAILABLE` | Poisoned kernel; no `Retry-After`, since recovery requires isolate replacement |
| 503 | `NOZZLE_DATA_UNAVAILABLE` | The bundled nozzle data could not be loaded |
| 500 | `INTERNAL_ERROR` | Unexpected failure; no private error details |
| 503 | `INTERNAL_ERROR` | Rate-limit binding failure; `Retry-After: 5`, no private error details |

Installed Wrangler 4.177.0 accepts `[[ratelimits]]` with `name`, string `namespace_id`, and `simple = { limit = 20, period = 60 }`. Installed Miniflare supports this binding. `preview_urls = false` is supported by the installed schema. Custom-domain publishing calls account Worker domain changeset/records endpoints; the installed code does **not** state their API-token permission requirements. Whether the current Workers Scripts Write / Workers Tail Read / Account Settings Read plus zone Workers Routes Write token is sufficient was unverified before go-live. Go-live (2026-10-29) confirmed it in practice: the custom-domain step succeeded with that token unchanged, and no DNS record existed for the hostname beforehand. In non-interactive deployment Wrangler also enables replacement of conflicting origin/DNS records, so check the intended hostname first.


From the repository root, build the engine once (`npm run build -w @online-openrocket/engine`), then run:

```sh
npm run dev -w @online-openrocket/api
npm test -w @online-openrocket/api
```

`GET http://127.0.0.1:8787/health` returns `ok: true` and `api: "s1"` with the app, engine and catalogue stamp. POST a raw file to `http://127.0.0.1:8787/experimental/fly?filename=reference.ork` (for example, `curl -H 'Authorization: Bearer <key>' --data-binary @reference.ork 'http://127.0.0.1:8787/experimental/fly?filename=reference.ork'`). Motors resolve from the bundled external catalogue or the uploaded design's own usable motor definitions and thrust curves. The Worker uses the same catalogue impulse rule as the app and honours **Fly the file as it is** when the uploaded `.ork` carries that choice. The experimental JSON includes apogee in m, velocity in m/s, Mach, flight time in s, motors with recorded ignition (subject to the fallback described below), counts and flown delays (`"plugged"` for no charge; a flown mount with no motor entry is left out of `motors` rather than failing the request), existing warnings and notes, and wall timings in ms. This is not the API contract.

### Aerodynamics for design requests

Both `POST /describe` and `POST /experimental/fly` accept one optional, case-sensitive `aero` parameter. The values are `kbf` (Rogers Modified Barrowman, the default), `eb` (Classic Extended Barrowman), `supersonic`, `hybrid` and `auto`. Invalid requests use the cheap-refusal quota. The API charges a single per-key work or refusal bucket per request. The buckets are shared across all models and both design routes.

`analysis.aeroRequested` echoes the choice, including `kbf` when omitted. `analysis.aeroFlown` identifies the model used for the numbers as `kbf`, `eb`, `supersonic` or `hybrid`. Both responses use the app's run stamp conventions for `analysis.aeroModel` and `analysis.rogersKbf`. Auto starts with Kbf, and the app's Mach probe and reflight logic can switch the whole flight to Supersonic (`aeroModel: "auto-supersonic"`, `rogersKbf: false`). `/describe?aero=auto` starts a fresh Auto session and uses Kbf for its dry figures. Use `/describe?aero=supersonic` for the Supersonic statics shown in the app after an Auto upgrade. `/experimental/fly` also returns `analysis.physicsRevision` from the app's flight report. A supplied model applies to the API request. The link returned by `/describe` stays the same and uses the viewer's aerodynamics Preferences when opened.

`/describe` keeps the existing `designFingerprint` for the default model, including explicit `aero=kbf`. Other choices prefix it with `aero:<choice>:` so analyses of one design can be keyed by model. `analysis.sourceDesignFingerprint` carries the original design identity for comparison with the app. Both fingerprints are `null` if the source design fingerprint is unavailable. Motor identity in the fingerprint includes the thrust samples that would fly, including any catalogue scaling or saved choice to fly as filed. A motor exit stated in a design file can change the flight while leaving the fingerprint unchanged.

Every JSON body, success or error, from every route carries the same version stamp as top-level keys beside the route's own: `appVersion`, `engine: { openRocket: "24.12", appVersion }` and `catalogue: { motorsGenerated, curvesGenerated }`. An error body is `{ error: { code, message, importNote? }, appVersion, engine, catalogue }`; the `error` object is unchanged. The catalogue dates identify the bundled external snapshot, not the uploaded design’s motor definitions or thrust curves: the Worker flies with `network: 'forbid'` and never installs a catalogue overlay. The test-only overlay isolate does, and its stamp still shows the bundled dates. One builder (`src/stamp.ts`) makes every response. A platform failure (a CPU-limit or memory-limit kill, Cloudflare error 1102) is not the Worker's JSON and carries no stamp.

`parseMs` includes upload/body reading, bundled preset loading and import, excluding key verification and rate-limit calls (which remain in `totalMs`); `flyMs` includes motor resolution, planning, build, flight and report. Both can include waiting behind other flights in the same isolate; they do not isolate contention or CPU cost. There is no lock-queue timing field. `totalMs` also includes summary preparation. Every timing block labels its basis: wall-clock, not CPU time; deployed Workers advance the clock only at I/O, so treat these as local-only. The tests record first-per-fixture and repeat values in `packages/api/.wrangler/timing-previews.json`.

S2 measures resources from outside: host-side elapsed time and workerd process memory locally, then Workers CPU metrics after deploy. A body over 8 MiB (8,388,608 bytes), a ZIP member whose declared size is over 16 MiB (16,777,216 bytes), or gzip XML that expands past 16 MiB returns HTTP 413 `FILE_TOO_LARGE` and points to https://mmrsim.mountainmanrockets.com for larger files. ZIP data that inflates past its own declared size is refused as damaged with HTTP 400 `INVALID_FILE`, whatever its size. These API-only caps leave the app's 64 MiB limits unchanged. They do not establish safety within a 128 MB isolate: deployed memory peaked at 118.7 MB, leaving about 9 MB of headroom. Content-Length only enables early rejection above the cap; it never sizes the buffer. An early size refusal says declared bytes; a streamed overrun says received bytes. The reader grows one resizable buffer in place to the received bytes rounded up to 64 KiB steps (never past its 8 MiB maxByteLength). Growth uses `resize()` and reserves only the added capacity, so an 8 MiB body peaks at 8 MiB of reader capacity; no received chunk is retained. At handoff a shorter buffer is shrunk in place with `resize(received)`, with no second buffer or importer view copy. The installed workerd supports growth and shrinking: local regressions check TextDecoder, Blob and SHA-256 on a grown 8 MiB buffer, successfully describe a streamed 6 MiB design while the same key holds a small body, and hold three concurrent uploads of 8 MiB minus one byte at 24 MiB of reader capacity, checking the same backing buffers shrink by one byte each at handoff. A header declaring 8 MiB but sending ten bytes presents exactly ten bytes backed by ten bytes after an initial 64 KiB reservation. Format decoding can allocate further buffers. Each request reserves its current backing capacity against an isolate-wide reader budget of 24 MiB and gives it back when its response is built, on every exit. Three full 8 MiB buffers fit, including during growth. An upload that would cross the isolate or 12 MiB per-key cap is cancelled and refused with HTTP 503 `SERVER_BUSY` and `Retry-After: 5`. Incoming stream chunks, downstream import/parse allocations and buffers awaiting garbage collection are outside this reader budget, so 24 MiB is not a process-memory ceiling. Earlier resizable-reader measurements used transferToFixedLength and cannot establish this implementation's deployed memory peak. The live API uses the 24 MiB reader budget as a policy limit; it is not a measured process-memory ceiling.

Responses explicitly say `outcome: "completed" | "aborted" | "incomplete"`; `aborts` gives the reason and stopping event, and `partial: true` means at least one flight branch did not complete (`partial: false` for completed flights). An EXCEPTION on any flight branch marks the result aborted, and so does a SIM_ABORT before that branch lands, or when no landing is known for that branch. A SIM_ABORT at or after the landing of its branch is not counted and not listed in `aborts`. Without an abort, an INCOMPLETE_FLIGHT warning on any branch marks it incomplete, matching the app's stopped-flight signal. The top-level numbers always describe the main flight. If only a booster is incomplete, `outcome` is still `incomplete` and `partial` is true, but the completed main flight's numbers remain valid, including its time to landing in `flightTimeS`. Events recorded after the main flight touches down do not extend `flightTimeS`. If the main flight is incomplete, its numbers cover only the recorded part of that flight and `flightTimeS` is its last recorded sample time, not time to landing. The required Show-off.CDX1 fixture currently aborts when recovery deploys under thrust. `motorFailures` preserves kernel build refusals (`mount`, `text`) and uses the same API mount-name map as `motors`. Node ids come from a module counter and differ with the isolate's history, so `motorFailures` and abort events omit them.

`mainFlightEvents` gives the main flight's recorded `apogee` and `landing` flags. If `apogee` is `false`, `apogeeM` is the highest recorded altitude. If `landing` is `false`, `flightTimeS` is the last recorded sample time. The object is omitted if the run has no event flags.

`massBasis` is `"pad"` when the flight used no pad weighing for motor hardware mass. This includes a missing, stale, implausible or dropped weighing. It is `"airframe"` when the hardware calculation used a pad weighing with calculated airframe mass, and `null` when that calculation used both weighings. `notes.padMass` still reports the legacy pad weighing adjustment when one applies.

The motor list starts with the flight runner's delay-resolution mounts and the projected flight state. When any mount has a recorded `IGNITION` event on the main or booster branches, `motors` lists the motors that ignited in flight. A motor whose only ignition came after its part had landed is not listed. The Worker assigns display names across all installed mounts, including unlit mounts, and disambiguates different motors that would have the same name. If no mount has recorded ignition and the main flight aborts with `NO_MOTORS_FIRED`, `motors` is empty. With neither kind of evidence, the list falls back to excluding mounts whose ignition configuration is known to leave them unlit (`knownUnlitIgnition`). This fallback lists possible firing mounts. Warnings use the app's human text. Error bodies retain import notes, including the reason for a missing motor. The stamp pairs OpenRocket 24.12 with the app version; there is no independent kernel build identity yet.

`enteredRodLengthM` gives the configured rod or rail length in metres, `guidedLengthM` gives the effective guided distance in metres and `launchGuideReason` gives the recorded reason. The reason can be `none` (no lug or button, full length as for a tower), `lug`, `buttons`, `single-button` (zero guided distance), `mixed-lug`, `mixed-buttons` or `off` (guide allowance switched off). A missing recorded value is `null`.

The headless barrel defaults to a timer-free microtask yield; the underlying service retains its timer default when the watchdog is off for app parity tests, and App still yields between auto-delay probes. Enabling the watchdog without an explicit yield also selects microtask-only yields. The Worker explicitly passes the microtask yield and keeps the real flight in `ctx.waitUntil` as defence in depth. It opts into a 10 s dead-holder watchdog only while a call waits for the kernel lock. Because locked API work is microtask-only, a watchdog timer firing means no holder is running: the instance is then poisoned, the waiter and later flights return HTTP 503 `KERNEL_UNAVAILABLE` without `Retry-After`: this instance cannot recover until replaced, so no recovery time can be promised. Later requests to a poisoned isolate are refused before reserving reader capacity or reading the upload, using the separate refusal allowance instead of a work token. Poison arising during upload is also checked at admission before inflation or parsing; that request has already spent its work token. The Worker logs one fixed line per poisoned isolate, without request data or credentials. Clients should avoid immediate automatic retries. This guard is unsafe with browser macrotask yields and is off by default. Any future in-lock I/O or timer requires revisiting this assumption. A poisoned instance keeps answering 503 until Cloudflare replaces it; a redeploy replaces every instance. Resetting the lock instead is unsafe: the per-flight kernel reset (`OrkEngine.reset`) clears handles only, not the kernel's static state or class initialisers. Admission is now bounded as described above, independently of the body budget. On the deployed Worker (2026-10-23), Cloudflare spread concurrent requests over isolates, and eight simultaneous requests for the memory-heaviest corpus design all succeeded. Platform termination itself cannot be caught as JSON.

The Worker requests summary series and uses primitive sample columns. The historical comparison of unminified kernel/full-series and minified ASCII patched-kernel/summary-series Workers found smallest workerd V8 old-space caps of 88 and 60 MiB across the measured designs (flight-bound worst 88 and 44; Worker start floor 38 and 22), in 2 MiB steps; typed-array storage is outside these caps. On 29 November 2026, the sound-speed rerun measured four files with post-change local workerd old-space thresholds of 26–34 MiB. The CPU timings in that run overlapped other tests. A separate idle-laptop rerun on the v0.222 production bundle measured 31.7 s of local Node CPU for the heaviest RockSim design, compared with 33.1 s on v0.221. These timings describe the local harness. The dated results are in the owner’s lane archive under `lane-archives/sittings/fix-2026-11-28/out/api-measure-KS1/RESULTS.md` and `lane-archives/sittings/fix-2026-11-28/out/api-retime-v0222/RESULTS.md`. The API returns no load peaks (maxQ/max q-alpha), but does return low rod-exit thrust-to-weight warnings in notes.flight; summary uses the same WGS84 model evaluated at the pad latitude and interpolated height rather than reading the kernel's per-step g (which also follows the rocket's drifting latitude). Summary series include local sound speed (`Vs`), so opening advice in `notes.flight` uses airspeed (Mach times local sound speed) at every opening when available. A device can meet the air at high speed even when the rocket's vertical rate is low, risking damage to the recovery gear or airframe. Without airspeed, the first opening uses ground speed and later openings fall back to vertical speed, then ground speed.

`limits.cpu_ms = 300000` is the paid Workers maximum (300 s); local workerd does not enforce it. The budget was raised on 2026-10-24 after the old 60 s budget killed the heaviest design on cold isolates (47-56 s warm). Cold-isolate CPU P999 was about 124 s, giving about 2.4x headroom. Deploy B returned 129/129 corpus responses (111 HTTP 200 flight results and 18 HTTP 422 refusals), with 0 kills; the HTTP 503 `KERNEL_UNAVAILABLE` path was verified on Cloudflare. These measurements size the budget; they are not a guarantee for other designs. Every completed `Deploy` run on `main` creates an `API deploy` run (`.github/workflows/api-deploy.yml`). It builds the Worker only if the app deploy succeeded for the commit still at the head of `main`. Every job is skipped in other automatic runs. The owner can also dispatch a deploy or delete from `main`. *Who approves a deploy* says when a run waits. A fly request can run at most eight auto-delay target probes and one reported flight with a fixed aerodynamic model (nine kernel flights). With `aero=auto`, the shared runner has a conservative bound of eleven kernel flights including a Mach probe and a possible aero-upgrade reflight. `/describe` runs dry analysis only. The access and admission policy above applies to both routes.

Clients must allow more than 300 s of wall time before response headers for a flight near the CPU budget: cold startup and scheduling add wall time. Node 22's default fetch has an undici headersTimeout of 300 s; use a client with a longer headers timeout as well as an appropriate overall request timeout. A proxy with a 60-120 s idle timeout can also abort before the first byte. Check every proxy in the route. After a client timeout or disconnect, admitted work may still be running under `ctx.waitUntil`. While work continues, its CPU time is still billed. Immediate automatic retries can duplicate that work.

The API applies a 0.05 s minimum to the requested Time step for the reported flight, Auto delay probes and the Auto aerodynamics Mach probe. The resulting setting is the requested integration ceiling. The solver can take shorter steps, including while the rocket is on the rod. A reader caution for a file below the browser's Time step minimum describes the browser setting. If the API raises that setting, `notes.api` gives both settings and explains that the solver can take shorter steps. When both settings display alike at six decimal places, the note gives the API setting and says the browser's is slightly finer. If the API keeps the browser setting, `notes.api` is an empty array.

`/experimental/fly` uses a fixed **Maximum flight time** of 1,200 s for Auto delay probes and full flights. The Auto aerodynamics Mach probe is capped at the lesser of its usual duration and the flight-time limit. With a very short stored Maximum flight time, Auto in the app can stay on Kbf while the API has enough simulated time to detect a crossing and switch to Supersonic. If an Auto delay probe identifies the branch carrying the Auto motor and that branch aborts or ends without landing, the API returns `422 FLIGHT_FAILED` and names the fixed limit. The browser app can open the upload for review and lets you change its time limit or choose a fixed delay. `/describe` runs no probe or flight. Its share link keeps the imported Maximum flight time setting where the app's share format supports it.

Results come from the same engine as the app, but the Worker's JavaScript runtime computes some floating-point Math differently. The initial deployed Worker comparison against Node covered 127 responses: 109 HTTP 200 flight results and 18 HTTP 422 refusals. Across those 109 flights, Worker-versus-Node differences reached 0.26% in flight time and 0.026% in apogee; most were in the 11th-13th significant digit. A browser is a third runtime, so app results may also differ slightly; those measurements do not quantify browser differences.

- S1: local Worker/kernel/file-to-flight; S2 measures, S3 describes (v1 below, endpoint live since 2026-10-29), S4 measures fragments (147 tester designs, 2026-10-28), S5 adds a motor to the describe link, with the delay hint.
- Thin app-owned headless exports; no moved or copied importer/flight implementation.
- Engine access uses only `@online-openrocket/engine`'s public API.
- Fixed `network: 'forbid'` uses bundled external motors plus validated motor definitions and usable thrust curves carried in the uploaded design. For a catalogue motor, the Worker selects and repairs the source curve before comparing its impulse with the listed total. It flies the file as it is up to a 1% difference. It scales the thrust samples to the listed total above 1% through 10%, and above 10% only if the listed figure was confirmed. A held figure, a missing usable total or a saved **Fly the file as it is** choice uses the file samples. For an unconfirmed difference above 3%, the Worker also uses the file samples if the propellant mass differs in the same direction by half to one and a half times the impulse percentage. Sample times and masses stay the same. Uploaded motor definitions and archive curves keep their repaired thrust samples. The Worker uses an archive curve when the normal match is missing, lacks a published curve or comes from a different maker. Withheld motors cannot use a file curve. Each curve may be at most 1 MiB and must stay within the XML limits; the curves of one file together may be at most 4 MiB, and those it loads at most 100,000 points, counted once for every motor that uses them. When a curve cannot be used, the matched motor flies when one is available. If no other motor matches, the import note gives the reason for a motor of the opened configuration; a curve that fails in another configuration is not reported. A flight request can still return HTTP 200 if another loaded motor can launch the design. The optional `aero` parameter selects the aerodynamic model. The Worker makes no thrustcurve.org calls.
- Raw design files only; no scripts, accounts or persisted state.
- `simulateFile` owns its kernel lock; never wrap it in `withKernel`.
- Install `setXmlParser(createJsXmlParser(API_XML_LIMITS))` once at Worker module scope; browser entry cannot import the headless entry. `API_XML_LIMITS` (`src/xmlLimits.ts`) is `{ maxElements: 16_000, maxDepth: 64, omitOrkSamples: { maxElements: 1_000_000 } }`. The SAX gate refuses excessive structure before building a DOM with HTTP 413 `FILE_TOO_LARGE`: more than 16,000 elements (`XML element limit is 16,000.`), depth over 64, or more than 64,000 nodes (`XML node limit is 64,000.`; elements, attributes, text, comments, processing instructions and CDATA counted together, `maxElements` × 4). The budget is set from memory (audit S1-1, measurements below): content the gate keeps builds the DOM in full, and at 16,000 kept elements the heaviest measured shape flies in 60 MiB of Node old space, under a 64 MiB target, with 2.4× headroom over the largest kept count measured on the owner's local corpus (about 6,510, a RASAero `.CDX1`). Until 2026-10-28 it was 50,000, set against 185 local files whose largest (40,610 elements) was almost all stored flight samples, which no longer reach the DOM. The app keeps its native parser without these structural limits.
- The API omits ordinary `.ork` stored samples from the DOM (`omitOrkSamples`). A branch holding an `extension` or `parsererror` element stays whole so import diagnostics can still read it. A nested extension can produce an `I02.nested-dropped` note, and a literal `parsererror` makes the import fail. The gate validates every byte, then gives xmldom a self-closing element with the original attributes in place of each omitted `openrocket > simulations > simulation > flightdata > databranch`. Names match exactly as written, so prefixed or relocated lookalikes stay. The stored summary attributes, simulation wrappers, conditions, configuration IDs, warnings and extensions remain. The element and node budgets above count the elements the DOM gets; depth counts the source. The omitted content has its own budgets and messages: 1,000,000 elements (`Stored flight data element limit is 1,000,000.`) and 4,000,000 nodes. The gate validates a skipped element without building it in about 0.85 µs on Node 22 (4.2 M bare elements in 16 MiB), so each of its two passes stays near a second of CPU; a 16 MiB file of one-value datapoints is about 700,000. `.rkt` and `.CDX1` are unchanged: RockSim reads `SimulationResults` and `EngineSet` document-wide, and RASAero's simulations carry motors and masses. `node packages/api/scripts/import-memory.mjs` generates stored-flight designs from reference.ork and measures a baseline tree against this one.
- Wrangler selects fflate's browser ESM build. The Worker config supplies no `nodejs_compat` flag. Its compatibility date enables Node compatibility by default in local workerd. Lint forbids Node globals and `node:` imports in Worker source.
- API-only 8 MiB whole-file and 16 MiB inflated XML caps, including streamed bodies; errors are JSON without stacks.
- No CORS. The live configuration above adds a custom domain and access guards.
- Tests use Wrangler 4's `unstable_startWorker` and real local workerd; a test-only entry traps outbound fetch, counts attempts and request timer calls and checks its own fetch trap. Ordinary fixture checks use production catalogue state; only the separate missing-curve isolate installs a newer test overlay. Late fetch observation awaits waitUntil work plus 100 ms; unregistered work beyond that window remains unverified.

For fully offline local commands, set `WRANGLER_HIDE_BANNER=true`, `WRANGLER_SEND_METRICS=false` and `CLOUDFLARE_CF_FETCH_ENABLED=false` to disable the update-banner check, telemetry and development `Request.cf` metadata refresh. The tests set these before loading Wrangler.

Ordinary fixture numeric parity assertions use 1e-10 relative (floor 1e-10 SI) for apogee, maximum velocity and Mach. The round-2 review measured at most 1e-12 SI drift for the compared non-time quantities, and identical Node 22/24 results for all five designs reviewed. Event times, flight time and motor delays use 1e-5 relative (floor 1e-5 s): the cluster's descent-time drift across workerd/Node was 1.7e-6 relative. The time-step-floor cases also compare apogee at the event-time tolerance and prove the floor by checking that its apogee is nearer the floored Node oracle than the unfloored one. Every expected flight and outcome is computed afresh in the Node host; this is cross-runtime parity, not a published-data accuracy tolerance. Test-only motor selections follow the current bundled catalogue rather than specific upstream motor identities or snapshot dates.

Stored-flight import memory (2026-10-27, Node v22.22.0, `node packages/api/scripts/import-memory.mjs measure`): generated designs are reference.ork with one stored simulation (configuration id, conditions and summary attributes kept) and one sample branch of 39 values per datapoint. Main `31cb6f1` (E1 budgets) is compared with `omitOrkSamples` (`f3a62d3`; `12ff682` for the 40,500-point and 60,000-point rows, which changes only the script). Each tree's `src/index.ts` is bundled by esbuild and each request runs in a fresh, cold Node process. "Import" is importOrk with the 16 MiB inflated cap; "fly" is the Worker's whole fetch handler. Old space is the smallest passing `--max-old-space-size`, found by binary search at 1 MiB resolution with the boundary rerun three times. It excludes young generation, code space and ArrayBuffer backing stores. Peak RSS (resourceUsage maxRSS) and the largest heap used before a GC (`--trace-gc`) are medians of three uncapped runs. These are different populations, so do not add them.

| Datapoints | XML bytes (zip) | Elements / depth | Import old space, MiB | Peak RSS, MiB | Peak heap before GC, MB |
|---:|---:|---:|---:|---:|---:|
| 1,000 | 382,280 (156,566) | 1,140 / 11 | 25 → 25 | 148 → 141 | 32.5 → 32.1 |
| 5,000 | 1,882,075 (763,998) | 5,140 / 11 | 31 → 26 | 171 → 147 | 45.9 → 32.6 |
| 10,000 | 3,756,798 (1,523,310) | 10,140 / 11 | 39 → 27 | 184 → 152 | 57.6 → 34.8 |
| 20,000 | 7,516,263 (3,042,115) | 20,140 / 11 | 58 → 28 | 221 → 176 | 78.0 → 45.9 |
| 40,500 | 15,223,159 (6,155,614) | 40,640 / 11 | 95 → 36 | 278 → 200 | 113.8 → 53.6 |
| 60,000 (20 values) | 12,415,357 (4,799,830) | 60,140 / 11 | refused by main (`XML element limit is 50,000.`) → 33 | — → 192 | — → 50.5 |

Fly, the same files: 1,000 datapoints 31 → 31 MiB old space; 40,500 datapoints 98 → 41 MiB (peak RSS 317 → 257 MiB). Main's import old space grows by about 1.8 MiB per 1,000 datapoints; with the omission, by about 0.3 MiB. The 40,500-point design matches the decoded size (15.2 MB) and element count of the local-only "Wildman Mach 2 this one.ork" but not its geometry or flight; that file must be measured itself. These are Node figures, a proxy for workerd: they do not establish safety within a 128 MB isolate.

Kept-content DOM memory (audit S1-1; 2026-10-28, Node v22.22.0, local workerd 2026-10-06 (wrangler 4.149.0); main `0bb70bd` with its 50,000 budget against this branch at 16,000). Each design is reference.ork plus content the gate keeps for the DOM, made by `node packages/api/scripts/import-memory.mjs measure --shape <shape>`: `extension` is a stored flight whose sample branch holds an `<extension/>`, so the whole branch is kept (39 values per datapoint); `rows` is the same rows directly under `<simulation>` (the branch's ten events are still cut); `attributes` is elements of 999 empty attributes; `text` is 16.7 M characters of datapoint text in 16 elements. "Kept" counts the elements the DOM gets. Node: fly mode, the smallest passing `--max-old-space-size` at 1 MiB resolution, boundary rerun three times, as above. workerd: each wrangler bundle (`wrangler deploy --dry-run`) served by the workerd binary with `v8Flags = ["--max-old-space-size=N"]`, a fresh process per request, the smallest passing N in 2 MiB steps, boundary rerun three times; typed-array storage is outside both caps.

| Shape | Kept elements / nodes | XML bytes (zip) | Main: Node / workerd, MiB | This branch: Node / workerd, MiB |
|---|---:|---:|---:|---:|
| extension | 40,641 / 121,995 | 15,223,199 (6,155,647) | 101 / 62 | refused (`XML element limit is 16,000.`) |
| extension | 20,141 / 60,495 | 7,516,303 (3,042,145) | 62 / 40 | refused |
| extension | 17,641 / 52,995 | 6,576,435 (2,662,419) | 57 / 36 | refused |
| extension | 16,000 / 48,072 | 5,959,514 (2,413,255) | 56 / — | 55 / 36 |
| extension | 16,001 / 48,075 | 5,959,890 (2,413,408) | 55 / — | refused, before any DOM |
| extension | 15,141 / 45,495 | 5,636,569 (2,282,811) | 53 / 34 | 52 / — |
| rows | 15,990 / — | 5,674,370 (2,403,229) | 68 / — | 58 / 40 |
| rows | 15,991 / — | 5,674,727 (2,403,382) | 60 / — | 60 / 40 |
| attributes | 204 / 63,892 | 508,174 (9,638) | 52 / — | 52 / 26 |
| attributes | 339 / 199,492 | 1,577,449 (18,194) | 83 / 44 | refused (`XML node limit is 64,000.`) |
| text | 156 / 540 | 16,708,558 (7,204,043) | 47 / 38 | 47 / 38 |

The 16,000 budget keeps the heaviest kept shape at its boundary (rows, 60 MiB) under 64 MiB of Node old space; the text-heavy shape needs less than the element shapes at that boundary, so there is no text budget, and the node budget stays at the ×4 default. One rows figure on main (68 MiB at 15,990) is above its neighbours; the bisection reruns its boundary until three passes in a row, so one failed rerun raises it. These are proxies: neither runtime's cap includes ArrayBuffer storage, and they do not establish safety within a 128 MB isolate. The owner re-measures the local corpus's exact kept-element maximum against this budget.

## V1 `GET /nozzles`

Send a Bearer key with `GET /nozzles`. The request takes no body or filename. Omit `motorId` to get every row with a ThrustCurve motor ID, including rows that have a throat diameter and no exit diameter. To select rows, repeat `?motorId=<id>&motorId=<id>`. Each ID must have exactly 24 lowercase hexadecimal characters. The limit is 200 occurrences, counting repeats. Unknown IDs contribute no rows, and repeated IDs do not duplicate rows. Results keep the bundled snapshot's order.

The response is `{ api: "1", nozzles: { generated, catalogueGenerated, source, rule, motors }, appVersion, engine, catalogue }`. The four `nozzles` metadata fields describe the nozzle snapshot. `catalogueGenerated` is the date of the motor catalogue used to build that snapshot. The outer `catalogue` identifies the Worker's currently bundled motor and curve snapshots. The motor rows carry their available names, identifiers, dimensions and source or confidence information, including alternate figures and Medusa details where present. `…M` diameters are in metres, `…In` diameters and `throatVariants` are in inches, and `casingDiameterMm` is in millimetres. Figures are copied from the snapshot. Optional fields are omitted when the source row lacks them. The response omits internal file references, including `provenance` and `alternatives[].assemblyDrawing`.

- Motor row keys are `motorId`, `manufacturer`, `designation`, `catalogDesignation`, `commonName`, `caseFamily`, `docFamily`, `casingDiameterMm`, `nozzlePartNo`, `exitDiameterM`, `exitDiameterIn`, `throatDiameterM`, `throatDiameterIn`, `exitSource`, `exitConfidence`, `confidenceNote`, `throatVariants`, `exitAmbiguous`, `exitPickedBy`, `customExitNote`, `alternatives` and `medusa`.
- Rows with `exitSource: "tripoli-sheet"` use Tripoli Motor Testing certification data kept by Sue McMurray. These rows name the motor's maker in `manufacturer`, carry medium confidence, and omit `nozzlePartNo`.
- `alternatives[]` can contain `nozzlePartNo`, `exitDiameterM`, `exitDiameterIn`, `throatDiameterM`, `lomDescription` and `medusa`.
- `medusa` and `alternatives[].medusa` can contain `openOuterThroats`, `outerCountAssumed`, `centerExitIn`, `outerExitIn`, `centerThroatIn` and `outerThroatIn`.

Success includes `Cache-Control: private, max-age=3600` and `Vary: Authorization`. The request shares the work allowance with the design routes. Invalid filters use the separate bounded refusal allowance. The Worker loads the snapshot on demand and serves it without an upload reservation or a kernel job. If loading fails, it returns 503 `NOZZLE_DATA_UNAVAILABLE`.

## V1: `POST /describe` (endpoint live since 2026-10-29)

**Status.** Stable v1 contract: every `/describe` success response has `api: "1"` and no `experimental` field. Links stored now keep working through later releases. A breaking link change requires a new format (for example, `#d=2.`), read alongside the old format with every old reader kept. `/health` is unchanged; `/experimental/fly` keeps its `experimental: true` marker and version stamps. V1 has been live since 2026-11-03; later Worker deployments remain an owner action.

**Request.** `POST /describe?filename=<name>` with the raw `.ork`, `.rkt` or `.CDX1` bytes as the body: the same reader, caps and importer as `/experimental/fly`. For ZIP uploads a supported design suffix (otherwise `.ork`) sets the first member preference. The XML root of the selected file identifies the reader when recognized. The response includes a format-mismatch import note when that format disagrees with the filename-derived format hint. A name such as `archive.zip` defaults to OpenRocket, so an OpenRocket member produces no mismatch note. The optional `aero` query parameter selects the model for the dry analysis. Other query parameters are ignored and cannot enable the network. Motor sources are the bundled external motors plus validated motor definitions and usable thrust curves carried in the upload (`network: 'forbid'`). The same catalogue impulse rule and any uploaded `.ork` choice apply to the resolved design identity. When a curve cannot be used, the description uses the matched motor when one is available. If no other motor matches, the import note gives the reason for a motor of the opened configuration; a curve that fails in another configuration is not reported. The endpoint describes motorless designs and designs with unmatched motors like any other design, with HTTP 200. Nothing is flown: no flight, no auto-delay solve and no auto-aero Mach probe.

**Response** (HTTP 200, `application/json`). Types, then a real example.

```ts
{
  api: "1",
  name: string,
  sourceFormat: "ork" | "rkt" | "cdx1",
  designFingerprint: string | null,         // original fp1 for Kbf, model-scoped otherwise
  analysis: {
    basis: "dry; no installed motors",
    aeroModel: string,                      // app run-stamp name, "classic" by default
    rogersKbf: boolean,                     // true by default
    aeroRequested: "kbf" | "eb" | "supersonic" | "hybrid" | "auto",
    aeroFlown: "kbf" | "eb" | "supersonic" | "hybrid",
    sourceDesignFingerprint: string | null,
    mach: 0.3,
    angleOfAttackRad: 0,
    lengthM: number,
    aerodynamicLengthM: number | null,      // modeled kernel aerodynamic span (lengthM if unavailable)
    minStabilityCalibers: number,           // static stability warning floor at the app's default limits
    referenceDiameterM: number,             // the kernel's aerodynamic reference diameter
    dryMassKg: number,
    dryCgM: number | null,                  // unavailable when dry mass is zero or the kernel returns no finite CG
    measuredMassKg: number | null,          // stated airframe measurement, when supplied
    measuredCgM: number | null,             // stated balance point, when supplied
    cpM: number | null,                     // forward CP over all roll angles
    stabilityCalibers: number | null,       // (cpM − dryCgM) / referenceDiameterM
    cdEstimate: {
      value: number | null,
      mach: 0.3,
      angleOfAttackRad: 0,
      powerState: "off",
      atmosphere: "kernel default; no Mach-altitude table",
      referenceAreaM2: number               // π · referenceDiameterM² / 4 (an area)
    }
  },
  mounts: [{
    key: string,                            // "m1", "m2", … request-local traversal order; not a placement instruction
    mountPath: string,                      // design-relative typed component path for this dry mount
    name: string,
    stageIndex: number,                     // 0 = sustainer (top stage)
    stageName: string,
    diameterM: number,                      // model bore, or the outside for a case airframe; 0 for a solid tube
    boreAssumed: boolean,                   // true when the bore comes from an assumed wall thickness
    maxMotorLengthM: number | null,         // the mount's stored limit; null = unset, 0 is a real limit
    aftM: number | null,                    // mount tube's aft end in metres from the whole rocket's nose tip, or null if unavailable
    motorOverhangM: number,                 // signed metres, positive aft, default 0; motor aft end = aftM + motorOverhangM when aftM is known
    count: number,                          // motors one motor here becomes: cluster × pods/strap-ons × enclosing clusters
    placement: {
      inPod: boolean, inStrapOn: boolean,
      motorsPerTube: number, podCopies: number, strapOnCopies: number, enclosingClusterCopies: number
    }
  }],
  stages: [{
    kind: "stage" | "strapOn",
    stageIndex: number,                     // own axial stage or the axial stage carrying this strap-on set
    name: string,
    count: number,                          // 1 for axial stages, total copies for a strap-on set
    foreM: number,                          // forward end from the whole rocket's nose tip
    lengthM: number,                        // modeled body span of one instance
    maxDiameterM: number,                   // maximum outside body diameter of one instance
    dryMassKg: number | null,               // all copies, null when merged or unavailable
    dryCgM: number | null,                  // from the whole rocket's nose tip, null when unavailable
    massIncludesStrapOns: boolean,          // axial stage figures include one or more of its strap-on entries
    recovery: ({ name: string, deployEvent: "ejection" | "apogee" | "altitude" | "launch" | "never",
      deployAltitudeM: number | null,      // altitude event only
      deployDelayS: number } & (           // configured delay in seconds
      { kind: "parachute", diameterM: number } |
      { kind: "streamer", stripLengthM: number, stripWidthM: number }
    ))[]
  }],
  launchMount: string | null,                // mounts[].key filled by a motor link; null when mounts is empty
  mountPath: string | null,                  // design-relative path of the installed launch mount in the identity pass
  fragment: string,                         // "#d=1.…", optionally followed by &delay=<seconds|P>; no motor chosen
  link: string,                             // exactly "https://mmrsim.mountainmanrockets.com/" + fragment
  notes: {
    import: { text: string, severity: string },   // the app's own import note
    analysis: string[],                     // why a figure is null, and other cautions
    export: string[]                        // what the fragment left out, and the writer's own save notes
  },
  appVersion: string,                       // the version stamp, as on every response
  engine: { openRocket: "24.12", appVersion: string },
  catalogue: { motorsGenerated: string, curvesGenerated: string }
}
```

`reference.ork` captured with app 0.259. The fragment and link are shortened for display. The figures and catalogue stamp describe this capture. Each recovery device also shows the `deployDelayS` returned by the current schema.

```json
{
  "api": "1",
  "name": "Reference Rocket",
  "sourceFormat": "ork",
  "designFingerprint": "fp1:e1099a9b69464b652f9155406d469a3ef406e8c4145e294decadb4c7e5d335fa",
  "analysis": {
    "basis": "dry; no installed motors",
    "aeroModel": "classic",
    "rogersKbf": true,
    "mach": 0.3,
    "angleOfAttackRad": 0,
    "lengthM": 0.37,
    "aerodynamicLengthM": 0.37,
    "minStabilityCalibers": 1,
    "referenceDiameterM": 0.024,
    "dryMassKg": 0.02733579215809241,
    "dryCgM": 0.19313402043559422,
    "cpM": 0.2990617804118221,
    "stabilityCalibers": 4.413656665676161,
    "measuredMassKg": null,
    "measuredCgM": null,
    "cdEstimate": {
      "value": 1.0840587963267343,
      "mach": 0.3,
      "angleOfAttackRad": 0,
      "powerState": "off",
      "atmosphere": "kernel default; no Mach-altitude table",
      "referenceAreaM2": 0.0004523893421169302
    },
    "aeroRequested": "kbf",
    "aeroFlown": "kbf",
    "sourceDesignFingerprint": "fp1:e1099a9b69464b652f9155406d469a3ef406e8c4145e294decadb4c7e5d335fa"
  },
  "launchMount": "m1",
  "mountPath": "mp1:stage[0]/bodytube[0]/innertube[0]",
  "mounts": [
    {
      "key": "m1",
      "mountPath": "mp1:stage[0]/bodytube[0]/innertube[0]",
      "name": "Inner Tube",
      "stageIndex": 0,
      "stageName": "Sustainer",
      "diameterM": 0.018,
      "boreAssumed": false,
      "maxMotorLengthM": null,
      "aftM": 0.37,
      "motorOverhangM": 0,
      "placement": {
        "inPod": false,
        "inStrapOn": false,
        "motorsPerTube": 1,
        "podCopies": 1,
        "strapOnCopies": 1,
        "enclosingClusterCopies": 1
      },
      "count": 1
    }
  ],
  "stages": [
    {
      "kind": "stage",
      "stageIndex": 0,
      "name": "Sustainer",
      "count": 1,
      "foreM": 0,
      "lengthM": 0.37,
      "maxDiameterM": 0.024,
      "dryMassKg": 0.02733579215809241,
      "dryCgM": 0.19313402043559422,
      "massIncludesStrapOns": false,
      "recovery": [
        {
          "name": "Parachute",
          "deployEvent": "ejection",
          "deployAltitudeM": null,
          "deployDelayS": 0,
          "kind": "parachute",
          "diameterM": 0.3
        }
      ]
    }
  ],
  "fragment": "#d=1.vVjbbuM2EH3fryD0khZoLNmJ7RigtWgXLVAUWyyS_…",
  "link": "https://mmrsim.mountainmanrockets.com/#d=1.vVjbbuM2EH3fryD0khZoLNmJ7RigtWgXLVAUWyyS_…",
  "notes": {
    "import": {
      "text": "Loaded “Reference Rocket”.\nMotor “C6” loaded as Estes C6 (18 mm [0.709 in], 8.8 Ns, black powder). 2 other motors match it as well: Klima C6 (18 mm [0.709 in], 10 Ns, composite); Quest C6 (18 mm [0.709 in], 8.8 Ns, black powder). Different motors can change thrust, mass and flight results. Check it is the motor you fly, or pick another.",
      "severity": "warn"
    },
    "analysis": [],
    "export": [
      "Motor selections were removed from the link: 1 on the opened motor set and 1 across 1 saved configuration (unmatched references included). Selected motor delays were removed from the design payload. This link carries a delay hint of 5 s. Mount ignition settings are kept."
    ]
  },
  "appVersion": "0.259",
  "engine": {
    "openRocket": "24.12",
    "appVersion": "0.259"
  },
  "catalogue": {
    "motorsGenerated": "2026-12-21",
    "curvesGenerated": "2026-12-21"
  }
}
```

**Units and meaning.** Lengths, CG and CP in metres, measured aft from the nose tip; mass in kilograms; angles in radians; Mach, Cd, count and calibers are dimensionless, and one caliber is `referenceDiameterM`. The analysis uses a design with **no motor installed**. Its stability margin is the dry margin. Dry analysis uses Kbf by default or the selected `aero` model. Imported design overrides (Cd, mass/CG, stage overrides) still apply. Auto uses Kbf for dry analysis. The model name and Rogers Kbf flag are separate fields (`aeroModel`, `rogersKbf`). When `mounts` is empty, `notes.analysis` says that the design has no motor mount, so no motor can be placed in it. `cpM`/`stabilityCalibers` are the app's forward-CP figures (`shownCp`/`shownStability`), and both are `null` with a note when no part produces normal force (the kernel's no-force sentinel would otherwise read as a large negative margin). A design with zero dry mass returns `null` for `dryCgM` and `stabilityCalibers`. The service still reports an available CP. `cdEstimate` is a one-point power-off drag sweep at Mach 0.3, angle of attack 0, in the kernel's default atmosphere: an estimate under those stated conditions, not a measured or flown coefficient. A Cd-only failure gives `null` plus a note; a missing dry CG likewise. JSON never carries NaN or Infinity; a non-finite length, reference diameter or dry mass is a build failure (422), not a zero.

The dry figures, mounts, stages, import note and link use the legacy RockSim import defaults. The top-level `designFingerprint` and `mountPath` use the current import rules, as does `/experimental/fly`. For example, the legacy delay default can retain charge-triggered ignition for the upper stage where the current import uses burnout ignition.

`minStabilityCalibers` is the static stability warning floor at the app's default limits. It is normally 1. It is `0.1 * aerodynamicLengthM / referenceDiameterM` when that ratio is below 1, both dimensions are positive and finite, the airframe produces normal force, eligible fins provide lift, and there is no possible base-drag model flagged. The browser can use a personal stability minimum.

When `aftM` is `null`, `notes.analysis` names the mount whose aft end the kernel could not locate. Stage extents span the located nose cones, body tubes and transitions for that entry, excluding pods and other entries. An unlocated airframe component produces a partial-extent note. If none can be located, the extent starts at the kernel's stage position (zero if unavailable) with zero length. The maximum diameter still uses the entry's modeled body dimensions.

`stages[].recovery[].deployDelayS` is the configured deployment delay in seconds for the configuration being described. The default is `0`.

**Kernel lock.** The dry build, `staticInfo` and drag sweep share one synchronous `withKernel` turn under the 10 s dead-holder watchdog. The first import and compression run outside that lock. After fragment compression the Worker imports the file again using current rules. When this pass has resolved mount motors, inspecting the installed design takes a second kernel turn and can wait behind other requests. If either turn is refused because the kernel is poisoned, the request returns 503 `KERNEL_UNAVAILABLE`, even if the dry figures and fragment were ready.

**Fragment and projection.** The fragment is the app's existing share-link codec, format 1 (`#d=1.` + base64url of deflate-raw .ork XML, `shareLink.ts`), unchanged; any existing `#d=1.` link still decodes, and a future packing change must keep this reader. It is written by `exportOrk` from a private, motor-free projection of the opened design (`describeFile.ts`, `motorFreeProjection`), never by editing XML text:

- Removed: the working motor set and every saved configuration's motors (exportOrk's `motors: {}` alone would have kept the inactive ones), unmatched motor references and their text, motor-loadout refusals, the weighed pad mass (it rides on the motor record) and so any embedded EX motor archive; no stored simulation summaries, warnings, provenance or series are written (every `<simulation>` is `notsimulated`).
- Kept: the normalized tree (geometry, motor-mount tubes and flags, fins including freeform/rounded/airfoil, materials, component and stage mass/CG overrides, the opened configuration's stage nozzle settings), each mount's ignition default and every configuration's ignition, deployment, separation, stage-activeness, stage mass/CG and nozzle exit layers, the launch conditions the open merged (there is no caller location field), the positive values of the Measured mass & CG box and the design notes. Scripts follow the exporter's existing inert rules.
- A configuration with no motor and no overrides is written with its simulation conditions; the app's reader folds such a lone empty configuration into the launch conditions on reopen, as it does for any dry save.
- Format-1 links write lug, rail-button, shroud and protuberance angle offsets to four decimal places in degrees. The same limit applies to radial directions for lugs, internal tubes and rings, recovery devices, shock cords and mass components. Fin rotation and cant keep full-precision degree text.
- Every configuration's nozzle exits are written since app 0.257 (`<nozzleconfiguration>` on the stage: a diameter in metres, `0` for off, `auto` for automatic). An exit that an OpenRocket 26.11 file states for one motor belongs to that motor, and the link carries no motors. `notes.export` no longer reports exits that differ between configurations.
- Delay: each selected motor's ejection delay is removed from the design payload with the motor (said in `notes.export`); a mount's ignition delay is kept. Only the file's stated delay for the active configuration's launch-mount motor supplies a hint outside the compressed payload, whether matched or unmatched. `P` requires explicit plugged evidence (RockSim -2, `.ork` `none`, or a RASAero P token). No motor, Auto, RockSim every-delay (-1), unset, unreadable or overflowing values give no hint; catalogue defaults and synthesized flight delays never supply it. Finite delays in [0, 999.99] s within 0.000001 s of two-decimal rounding are written rounded; other values give no hint. The normal flight import rules still apply, independently of the hint. `notes.export` names the hint actually written. The complete fragment reserves 31 characters for ThrustCurve's motor suffix within the app's character cap; a larger result is refused with HTTP 413 `LINK_TOO_LARGE`.

**Motor links (S5 contract).** Store `link` once per upload. Its format is `https://mmrsim.mountainmanrockets.com/#d=1.<base64url>` with an optional `&delay=<seconds|P>` hint already attached. ThrustCurve appends only `&motor=<ThrustCurve motorId>` to that returned link, without another API call at page or click time. The motor ID is 24 lowercase hexadecimal characters. Parameters follow the payload as `&name=value` pairs, in either order; unknown names are ignored. Delay seconds use one to three digits with an optional one or two decimal places; `P` means plugged. ThrustCurve does not add or replace the delay. The format-1 design payload is unchanged and decodes identically with or without the suffix.

When `boreAssumed` is `true`, `diameterM` is an estimate derived from an assumed wall thickness. Check the actual bore before using that estimate to rule out a motor.

`launchMount` names the request-local `mounts[].key` the motor link fills: the bottom-most inline stage with a mount, then core before pod before strap-on, then traversal order. It is null exactly when `mounts` is empty. Keys remain display-only, not caller placement instructions. One mount with N positions gets N copies of the motor; other mounts stay empty with a note. The app accepts a sold setting, a delay the catalogue lists for that motor, or a setting the motor can be drilled to. For a fixed-delay motor, an unsold catalogue setting flies as a Custom simulation and the opening notice identifies it. If the requested delay cannot be used, the app uses the default. The S5 app reader opens the design, loads the injected motor with the app’s default curve policy and flies automatically. A plain link only opens. The fit warning is advisory and explains the physical consequence of using the motor. Automatic flight still requires an eligible motor-free design, a launch mount, a motor in the catalogue, a loadout the app accepts, and a usable curve the app and kernel can load. An existing motor assignment in the active configuration, a refused loadout, a missing motor or mount, or a failed motor load prevents automatic flight. The file's launch conditions and the viewer's aerodynamics Preferences apply.

For an unknown motor ID, the S5 reader first checks the same motor sources as the Motors & Configuration tab (bundled catalogue plus any newer published snapshot, including corrections), with a bounded wait for a pending catalogue check. If still absent, it opens the design with the launch mount empty, does not fly, and shows the requested ID and catalogue date, directing the person to the Motors & Configuration tab. The app's automatic load-and-fly reader implements this contract; `/describe` is v1 (`api: "1"`).

**Determinism.** Node ids come from a module counter, so they depend on earlier requests in the isolate. The projection renames every node depth-first (`n1`, `n2`, …) on its clone, with every id-keyed map and id-naming record (such as `mountId` and `loadedMountId`) following; configuration ids already come from the bytes (the `.ork` configid, `rocksim-sim-N`, `rasaero-sim-N`) and are kept; `exportOrk` takes an optional id source (absent in the app, so app saves and share links keep random UUIDs) and the projection passes a counter. The global counter is never reset. Tests repeat identical describes around unrelated describes and flights in one isolate and compare the complete JSON and fragment.

**Errors** (S1's `{ error: { code, message, importNote? } }` envelope with the version stamp beside it, `{ error, appVersion, engine, catalogue }`; no stacks):

The table gives describe-specific details. The [shared errors](#error-contract) also apply.

| HTTP | code | when |
| --- | --- | --- |
| 404 | `NOT_FOUND` | unknown route |
| 405 | `METHOD_NOT_ALLOWED` | not POST on `/describe` (`Allow: POST`) |
| 400 | `FILENAME_REQUIRED` / `EMPTY_FILE` | no `?filename=` / empty body |
| 400 | `INVALID_FILE` | the importer's own explanation; false-small ZIP sizes included |
| 400 | `INVALID_AERO` | unsupported, empty or repeated `aero` selector |
| 413 | `FILE_TOO_LARGE` | body over 8 MiB, inflated XML over 16 MiB, or the XML structure budget; points to the app |
| 413 | `LINK_TOO_LARGE` | the design is past the share link's own limits (4 MiB of XML, 1,048,576 characters); no partial result |
| 422 | `DESIGN_BUILD_FAILED` | the kernel will not build the design (with the import note); missing motors are not an error here; wins over `LINK_TOO_LARGE` when both apply |
| 503 | `KERNEL_UNAVAILABLE` | poisoned instance; no `Retry-After`, recovery requires replacement |
| 503 | `SERVER_BUSY` | the isolate's 24 MiB or key's 12 MiB reader-capacity budget is spent; growth resizes in place; `Retry-After: 5` |
| 500 | `INTERNAL_ERROR` | anything else: "The design could not be described." |

A refusal that repeats `?filename=` (both routes) uses `displayEcho`: at most 200 code points, keeping the head and last 16 code points around `…`, with control, line-separator, bidi-control and lone-surrogate characters shown as `?`. The design `name` and `/experimental/fly` fields `motors[].designation`, `motors[].displayName` and `motors[].manufacturer` use the same rule. Component and stage names use the shared warning-name projection below. For ZIP uploads, a supported design suffix in the filename sets the first member preference. Other filenames start with `.ork`. If no usable member has the preferred suffix, the reader looks for `.ork`, `.rkt` and `.cdx1` in that order, then picks the first usable member if none match. After at most one ZIP or gzip layer, the XML root in the selected file determines the reader and `sourceFormat` when recognizable. Otherwise it uses the same format hint from the filename, with `.ork` as the default. The full filename also supplies the fallback design name. Nested archives are refused as `400 INVALID_FILE`.

The `/describe` response `name` is the display echo of the design name (owner ruling 113-14a). Its `mounts[].name`, `mounts[].stageName`, `stages[].name` and `stages[].recovery[].name` use the warning-name projection. Analysis warning notes use the flight route's 200-code-point quoted-span and 1,000-code-point message bounds. Other note text uses the per-entry note rule below. Structured note `configuration` and `part` fields appear on the flight route and in `error.importNote` on either design route. Every warning name, warning text, note text, configuration and part uses the shared visibility rule below. Joiners require visible immediate raw neighbours under that rule, with both-ASCII neighbours marked. U+FE0F immediately after an Extended_Pictographic code point counts as a visible neighbour. Whitespace, other ignorables and string edges do not. The rule runs before any trim, whitespace collapse or cut; fillers and bidi controls are always marked. Fields may differ in spacing, but never in which retained characters are marked. For example, a name consisting of NBSP, U+034F and A has `part: "[U+034F]A"`, while note text retains the NBSP before `[U+034F]A`. The flight route's additional warning-name fields are listed below.

Notes, nested note entries, motor-refusal text and import-error text are limited to 4,000 code points per entry, including a final ellipsis if cut. Structured import-note headings and entries are joined with newlines after sanitizing; the aggregate has no combined cut. Within entries, file line breaks (including Unicode line separators), unsafe controls and lone surrogates are dropped, and TAB becomes a space.

The shared `noteText`/`noteField` rule marks Unicode format characters (`Cf`), including bidi controls, as visible `[U+XXXX]` markers (at least four hex digits). App notes preserve complete black-flag emoji tag sequences. ZWJ/ZWNJ are kept only between two visible letter, mark, digit, pictographic or emoji-modifier code points that are not both ASCII. Both app and API notes keep U+FE00 through U+FE0F after a visible base when its Unicode properties indicate a presentation or script variant. These include emoji presentation and keycaps, Han, Myanmar and Phags Pa script variants, and mathematical symbols. U+E0100 through U+E01EF are kept immediately after an ideographic base. Unattached selectors in these ranges are marked. An emoji presentation selector after a pictograph can also serve as a neighbour for a joiner. Mongolian selectors use the existing app rules for default-ignorable spans. Joiners at string ends or beside spaces, punctuation, quotes or other invisible characters are marked. Invisible fillers (U+034F, U+115F, U+1160, U+17B4, U+17B5, U+3164 and U+FFA0) are always marked, including beside non-ASCII text. Non-`Cf` default-ignorables outside the listed attachment rules are marked in app notes when that run has ASCII on both sides, ASCII on one side and a string edge or curly quote on the other, or both sides are string edges or curly quotes. Other script and emoji uses are preserved. File spans passed through `noteField` also mark curly `“` and `”` delimiters as `[U+201C]` and `[U+201D]`. Its optional input cut counts code points before escaping, so marker expansion may exceed that input bound.

At the API boundary, the remaining default-ignorables also need visible immediate raw neighbours. Emoji tag runs are marked at this boundary because their neighbours are other ignorables. `noteEcho` decides visibility on the raw input, then applies a head-only cut and sanitizes, keeping markers complete and including the final ellipsis within the bound. A structured note's `configuration` field makes the DATA head-and-tail selection by raw code point before expanding the selected tokens (other unsafe characters become `?`; over 200 code points keeps 183 head code points, an ellipsis and 16 tail code points), then a 200-code-point head-only bound; its `part` field uses the warning-name projection described below. This second head-only cut may remove the retained tail when invisible characters expand into markers. Warning messages, flight notes from design checks and build-error messages have a 1,000-code-point bound. In a flight warning, a quoted span that matches an exact raw source name uses the same head-and-tail projection as the structured source name. Other quoted warning spans use the raw-neighbour rule and a 200-code-point head-only cut with visible markers. Straight `"…"` or curly `“…”` delimit spans; an unclosed span runs to the end, and `’` is an apostrophe. An embedded closing quote ends a span, leaving the remainder under the whole-message bound. The encoded fragment and its full link remain intact as payloads.

`warnings[].sources[].name`, nested `notes[].part`, `motors[].mount`, `motorFailures[].mount`, `aborts[].branch`, `aborts[].event.source`, and `/describe`'s `mounts[].name`, `mounts[].stageName`, `stages[].name` and `stages[].recovery[].name` use the same warning-name projection: decide visibility on raw neighbours, select the DATA head and tail by raw code point, expand selected tokens and curly quote delimiters into visible `[U+XXXX]` markers, then apply a 200-code-point bound including any ellipsis. A head cut beside a retained shaping run includes its right neighbour, using fewer tail points as needed; a tail cut skips a shaping run whose left neighbour was removed. Later bounds omit a shaping character if its neighbour cannot fit. Every retained shaping character therefore keeps its visible neighbours, and projecting the displayed spelling again leaves it unchanged. Each API carrier decides visibility once from its raw input. Mount names are projected before duplicate numbering. Each suffix is chosen against the reserved names after applying the 200-code-point bound, so numbered labels remain distinct. Structured names with marked invisible characters trim and collapse whitespace after visibility is decided. Warning messages expose the same invisible characters in quoted source names; note text may retain whitespace that a structured name collapses. Clients should treat these fields as display text, not stable identifiers. This changes these fields for names containing those characters.

Every row's body carries `appVersion`, `engine` and `catalogue` beside `error`.

**Tests.** `describe.test.ts` runs in real local workerd (a normal and a fetch-trapped Worker) and checks the three formats against a fresh Node `describeFile` oracle. The parity tests compare non-time quantities at 1e-10 relative (the S1 tolerance) and mounts' `aftM` at the same tolerance, with the remaining mount fields compared exactly. They compare notes and decoded fragment XML exactly. Deflate bytes may differ between runtimes. The suite also covers motorless/unmatched/cluster designs, ignored options, zero fetch attempts and one upload-deadline timer per body read (no kernel timers), determinism around unrelated requests, overlapping describes and flights, a forced build refusal followed by success, the poisoned kernel, the `/describe` error table above (with `INVALID_AERO` covered by `aero.test.ts` and `SERVER_BUSY` covered on both design routes by `laneGuards.test.ts`), both `LINK_TOO_LARGE` limits, and the body/stream/inflate/XML caps. `packages/app/src/services/describeFile.test.ts` holds the service in Node to the flight build's own dry figures, the Design tab's loaded-build Cd (1e-12 relative: same kernel, same tree), the fixture XML's tube walls, pod, strap-on, cluster, case-airframe and length-limit semantics, a share link written by release v0.100 (`__fixtures__/share-link-v0.100.txt`, made with that release's own code) decoding and describing like its source file, a fixed point through the fragment (the reopened fragment describes to the same analysis and mounts), motor-free inactive configurations, unchanged source state, id-independent projection and lock ordering. The field-shape check covers every committed .ork, .rkt and .CDX1 fixture; generated trees cover per-configuration nozzle exits, automatic/off values, parallel stages and the no-mount note. `describeLink.test.ts` also exercises the API handler directly with fetch forbidden, checking the link path and oversized-link guidance. The local-only tester corpus is not part of these tests.

`nozzles.test.ts` covers the nozzle route's `INVALID_MOTOR_ID`, `TOO_MANY_MOTOR_IDS`, and `NOZZLE_DATA_UNAVAILABLE` errors.

**Owner rulings** (2026-10-29; all ruled, carried into v1 with S5):

1. **Ruled: carry; mechanism in S5.** `/describe` now emits only the file's stated, representable delay for the active launch motor as an optional `&delay=<seconds|P>` hint outside the motor-free payload. Explicit plugged is required for P. Auto, RockSim every-delay (matched or unmatched), unset, unreadable, overflowing and unrepresentable delays give no hint. ThrustCurve appends only the motor ID; the S5 reader keeps the hint if the catalogue lists that delay for the motor (one that is not sold flies as a Custom simulation, and the opening notice says so), otherwise uses the motor's default.
2. **Ruled: keep the app's import note.** `notes.import` uses the app's note, including matched, ambiguous and unloaded motors, after API display processing. The per-entry rules above can sanitize or shorten the text. The original ruling (`docs/open-items.md`, Row 116, item A2) kept the app's note verbatim. The go-live ruling (`docs/cloud-briefs/25-api-golive-gate.md`, item F) approved bounding and sanitizing note strings at the API edge.
3. **Ruled: split.** `analysis.aeroModel` is the app model stamp (`"classic"` by default), and `analysis.rogersKbf` is a boolean (`true` by default), as on a stored run.
4. **Ruled: keep.** Mount `key` remains request-local traversal order (`m1`...). It is for display, not a link placement instruction.
5. **Ruled: include the root path.** `link` is `https://mmrsim.mountainmanrockets.com/` + fragment.
6. **Ruled: keep and flag.** Stage mass/CG overrides marked `overrideIncludesMotor` remain in the dry analysis, with the caution in `notes.analysis` that the figures include that motor.
7. **Ruled: accept for v1 with a note; no longer needed since app 0.257.** The link keeps the nozzle exits of every configuration, and the line in `notes.export` is gone.
8. **Ruled: keep precedence.** A design both unbuildable and over the share-link limit reports `422 DESIGN_BUILD_FAILED` first, because the build runs before export.
9. **Ruled: note no mount.** When `mounts` is empty, `notes.analysis` says that no motor can be placed in the design.

This README describes the stable /describe contract and current Worker policy. Every completed `Deploy` run on `main` creates an `API deploy` run. Only a successful app deploy for the commit still at the head of `main` builds the Worker. Other automatic runs show every job as skipped. Manual dispatch from `main` is also available. *Who approves a deploy* says when an upload waits for the owner.
