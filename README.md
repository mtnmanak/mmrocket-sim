# MMRocket Sim

Formerly "Online OpenRocket" — renamed 2026-08 (same app; the name now makes clear this
is an independent derivative of OpenRocket, not the OpenRocket project's own).

A browser-based re-creation of [OpenRocket](https://openrocket.info/) — model-rocketry
design and flight simulation with the real OpenRocket 24.12 physics kernel compiled to
JavaScript and verified bit-for-bit against the desktop application. Design, simulate,
fly: nothing to install, works offline as a PWA.

**Live app:** https://mmrsim.mountainmanrockets.com

Part of [mountainmanrockets.com](https://www.mountainmanrockets.com)'s online tools.

## Feedback

Bug reports and feature requests for this tool — and for every mountainmanrockets.com
tool — go to one central public tracker,
[mountainmanrockets-feedback](https://github.com/mtnmanak/mountainmanrockets-feedback/issues):

- **[Report a bug](https://github.com/mtnmanak/mountainmanrockets-feedback/issues/new?template=bug-report.yml)**
- **[Request a feature](https://github.com/mtnmanak/mountainmanrockets-feedback/issues/new?template=feature-request.yml)**
  — content requests count too ("write up how to assemble an Aerotech RMS motor")
- **[Browse this tool's open issues](https://github.com/mtnmanak/mountainmanrockets-feedback/issues?q=is%3Aopen+label%3Atool%3Ammrocket-sim)**

Both forms ask which tool the report is about — pick **MMRocket Sim**. That
dropdown is what routes the issue, and GitHub can't preselect it from a link, so the
🐞 Feedback button in the app opens the same bug form with only the app version
filled in for you.

No GitHub account? Email **admin@mountainmanrockets.com** and I'll file it for you.
(Reading the tracker needs no account; filing does.)

**This repository's Issues tab is disabled on purpose** — all reports live in the one
tracker above, so nothing gets filed in two places.

## Licensing

GPL-3.0-or-later, inherited from OpenRocket. The engine's physics kernel is carved from
the OpenRocket 24.12 source (`info.openrocket.core`) and compiled to JavaScript with
TeaVM; targeted modifications are documented in `engine-java/patches/LEDGER.md`. The
full GPLv3 text is in this repository's [`LICENSE`](LICENSE) file.

## Repository layout

- `packages/engine` — the UI-free simulation engine (`@online-openrocket/engine`)
- `packages/app` — Vite + React front-end
- [`packages/api`](packages/api/README.md) — Cloudflare Worker and API contract
- `engine-java/` — the TeaVM Java→JS kernel build (carve + patches + differential tests)
- `packages/app/user-guide.md` — the in-app user guide's source (built into the app)
- `validation/` — supersonic-aero validation harness and anchors

## Building

Requires Node 22.19 or later on the 22 line, Node 24, or Node 26 and later, as
specified by `engines` in `package.json`: Wrangler needs 22.19, and scripts that
import `net.ts` need the TypeScript type stripping of 22.18. The deploy runs Node 22, which
`.nvmrc` names too. The physics kernel ships as a committed build artifact
(`packages/engine/vendor/orkengine.mjs`), so a normal build needs **no JDK**.

```bash
npm ci
npm run build     # engine, then the app -> packages/app/dist
npm test          # engine, app and API test suites
npm run dev       # Vite dev server
```

A push to `main` deploys, and CI runs `npm run typecheck`, `npm run lint` (zero
warnings allowed) and `npm test` first — run all three before pushing. New test
files sit beside the module they test as `<module>.<aspect>.test.ts` (`.tsx` when
the test renders JSX), e.g. `FinPointsEditor.pointer.test.tsx`, so a module's
tests are found by name rather than by grep. A test of something that is not a
module is named for what it checks: shipped data
(`packages/app/scripts/preset-density.test.mjs`) or the dependency tree
(`packages/app/scripts/dependencies.threeTypes.test.mjs`).

`npm run motors:refresh` keeps the bundled 18-field catalogue. The weekly workflow
also passes `--full-out <path>` to produce the 25-field public catalogue from the
same fetch, freezing/uploading it before npm ci. The independent
`catalogue-publish.yml` workflow checks the refresh job through the jobs API,
downloads the immutable artifact by ID with its API digest, and plans without npm.
Artifact created_at fixes freshness across re-runs; the gate uses the producing
attempt, not the latest attempt. Its summary names the motors with old and new values, links the source run/commit
and names live/new snapshots, row/curve changes, and metadata/order changes.
Older/equal changed fetches refuse at plan and upload; a whole-workflow replay of
an already-published input is green.
A normal week is uploaded without approval. `catalogue-limits.mjs` says when Eric is
asked first (environment `catalogue-review`). The summary always lists changes to motor
designations, common names, manufacturer abbreviations and propellant descriptions.
More than 10 motors with these changes ask for approval, counted separately from changes
that affect flight. Upload preserves history
and schema-1 extensions, resumes matching objects (bytes AND headers), and chooses
another suffix for different orphan bytes or headers (20 attempts). The pointer
is written last with a conditional PUT. Re-running upload of an already-live plan
reconstructs its receipt and retries public verification. The nozzle data of
the source commit is joined to the rows; measured delays are excluded.
The pre-install window detects naive tampering; against a dependency that compromises
the runner, the limits catch only large changes. The input pair check enforces
matching generated dates and curve IDs being a subset of rows; it cannot
independently prove that a hand-paired bundle saw every row.

Rebuilding the kernel from the carved Java sources (only needed when changing
`engine-java/`) additionally requires a JDK 17:

```bash
node engine-java/scripts/carve.mjs                  # copy manifest-listed sources in
cd engine-java && ./gradlew generateJavaScript      # TeaVM Java -> JS
cd .. && node engine-java/scripts/build-engine.mjs  # -> packages/engine/vendor/
node engine-java/scripts/difftest.mjs               # JVM vs TeaVM differential test
```

Carved sources under `engine-java/src/carved/` are never edited directly —
changes live in `engine-java/patches/` and are documented in
[`engine-java/patches/LEDGER.md`](engine-java/patches/LEDGER.md).

### Engine invariants

Inherited from OpenRocket's core and not to be violated: internal units are pure
SI (m, kg, s, N) with angles in radians — degrees exist only at the `.ork` file
and UI boundaries; orientation is a quaternion, never Euler angles; integration
is RK4 with an adaptive time step; aerodynamics are Extended Barrowman; the
atmosphere is ISA.
