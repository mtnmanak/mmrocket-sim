// v0.281 N1 inventory review: FlightCharts 14 -> 13 shares one stale-export sentence. flightAdvisories 31 -> 32 orders an
// abort against touchdown. orkFile 577 -> 579 and statedGuides 2 -> 3 read, bound and compare stated rod lengths (the same
// 0.01 mm rule). runConfiguration 2 -> 3 and simWarnings 14 -> 15 word an older run and a roughness in micrometres.
// flightReportEvidence, orkFile, runConfiguration and simWarnings tests cover them. No flight threshold or tolerance changes.
// W2B r2 inventory review: PropertyPanel 94 -> 95 compares the saved material
// with the same-key entry at click time to detect a concurrent storage edit.
// The material-panel tests cover both stale Save and stale Update. No flight threshold changes.
// W2B inventory review: MyMaterialsDialog 3 -> 4 adds a categorical stale-edit
// message. OpenMotorDialog 2 -> 3 formats the file's stated motor dimensions in
// the selected units, with no difference threshold. Material and open-motor
// tests cover the conflict paths. No flight tolerance changes.
// MTI r2 inventory review: motorMatch 10 -> 11 adds total-impulse difference
// disclosure above 3% of the larger known value. Tests cover the exact boundary,
// just above it with synthetic rows; this changes no selected motor.
// MTI A30-11 inventory review: motorMatch 7 -> 10 adds current-version length
// and total-mass comparisons (shorter/longer, less/more) to disclosure only.
// motorMatch.test covers the inclusive 5 mm and 1 g/5% boundaries, missing
// measurements and both unit systems. No selection or flight tolerance changed.
// MTC r5 inventory review: motorMatch 6 -> 7 adds "rather than" to the
// length disagreement note. It now requires a fitting considered alternative;
// motorMatch.test covers delay-ranked/OOP candidates, no-fit silence, the
// unchanged inclusive 5 mm boundary, both EX paths and escaped names/units.
// No flight, selection or validation tolerance changed.
// MTC r4 inventory review: motorMatch 4 -> 6 adds file and loaded-row length
// disclosure, using the existing motor-dimension formatter. motorMatch.test
// checks both sides of the inclusive 5 mm window, unusable lengths, digest
// priority and both unit systems. This is an identity notice, not a changed
// physics or validation tolerance.
// MOT F6-2 inventory review: motorMatch 1 -> 4 adds the file diameter,
// catalogue diameter and absolute difference to a bounded-fallback caution.
// motorMatch.test covers 1.5/just-over-1.5/5/just-over-5 mm, length at/past
// 5 mm, ambiguous rows and both unit systems. No flight tolerance changed.
// RAS r2 inventory review: rasaeroFile 278 -> 277 removes the misleading
// "default instead" literal. Numeric replay and int32 syntax/range guards
// introduce no comparison-copy producer or flight tolerance. M3 covers
// duplicate setters, nested numeric content, int32 overflow and valid syntax.
// RAS inventory review (2026-11-30): rasaeroFile 275 -> 278 adds the engine
// XML selector and the omitted <LERadius> caution with its unit formatter.
// Scope exemptions: selector syntax and loss disclosure, no flight threshold
// or tolerance changes. rasaeroFile.M3 covers positive, zero, negative and
// retained airfoil radii, plus an unreadable engine's later mass correction.
// RKT r2 inventory review: rocksimMotorEvidence 4 -> 3 moves the nested-scalar
// boundary into scalarText; the comparison is XML structure, not a flight limit.
// The r2 evidence matrix covers every repeated/nested measurement and serial.
// noteExplanations 51 -> 50 removes the obsolete stage-count "range" wording;
// fractional stage counts now keep one stage. No measured threshold changed.
// RKT inventory review: noteExplanations 50 -> 51 adds polygon-area disclosure.
// Scope exemption: format interpretation, no numerical threshold or tolerance.
// rocksimRecoveryCount covers unchanged circular diameter and the new Caution;
// rocksimAttachRules covers source front/aft frames. Other census counts stay put.
// ORK r4 inventory: orkFile 550 -> 551, designProvenance 5 -> 6 and
// orkExtensions 18 -> 19. Reviewed all changed parser selectors, enum tables,
// material/keyword guards and static retained-value notices. The new matches
// are XML syntax/repair advice, exempt from physical comparison boundaries.
// orkScalarReplay covers every converted tag in both parsers, including
// blank/nested/unknown values; no physical threshold or tolerance changed.
// Compatibility receipts keep the existing cross-section/geodetic wording,
// unit-aware fillet default, empty-EX refusal and opaque future warning formats.
// The final +4 from the first r4 draft is syntax/static advice, not thresholds.
// ORK r3 inventory: orkFile 555 -> 550 consolidates thickness selectors and
// numeric replay/receipt branches. Reviewed the added keyword/measurement
// guards, atomic placement and typed-longitude selection: parser validity
// checks and static repair advice, with no flight threshold/tolerance change.
// orkFile r3 regressions cover blanks, special values, descendants, method
// pairs, weighed figures and hole counts under both XML parsers.
// ORK audit inventory: orkFile 560 -> 555 removes six XML-selector literals
// (four override flags, a selected-config lookup, one designation lookup)
// and adds one duplicate-configuration receipt. These are syntax and static
// file-repair advice, not measured comparisons. orkFile.lane tests replay,
// integer parsing, unknown atmospheres and malformed scalar fields; no
// physics threshold or tolerance changes.
// KS2 r3 inventory review: typed-exit loading/fallback copy adds no measured
// comparison producer or safety threshold. Relative-area provenance and rebuild
// keys compare captured inputs, not measured results. Projection, App/headless
// pending/failure and Batch/Launch parity regressions cover the new wiring.
// KS2 inventory review: census unchanged. Burning-share/tail-off disclosure and
// the ring drawing-only caution add no comparison producer or safety threshold.
// No tolerance changed; simReport, ringInstanceCounts and physicsRevision tests
// cover the copy and the affected/unaffected design predicates.
// ADV inventory review: RecoverySizingPanel 18 -> 17 removes the selected-main
// ternary's comparison-copy hit while explaining combined co-deployed drag.
// RecoverySizing tests cover unequal canopies, multiplicity, vent correction,
// catalogue mass substitution and zero residual drag. No safety band changed.
// Caution/Danger grading and incomplete-loadout display guards add no producer.
// FMT r3 inventory review: rocksimFile 308 -> 311 adds mount selectors and
// omission-note copy; formatLoss 9 -> 8 replaces static preservation copy.
// Scope exemptions: XML syntax and copy. rasaeroFile's net count stays 275;
// its new formatted-positive hardware checks are covered at zero, negative,
// tiny-positive and representable values in rasaeroFile.laneAudit, including
// body, fin-can and booster paths. No flight threshold or tolerance changed.
// FMT r2 inventory review: rasaeroFile 273 -> 275 adds two EventType XML
// selectors when checking whether the paired-apogee note governs. Scope
// exemption: selectors, no measured comparisons or tolerance changes.
// rasaeroFile.laneAudit covers paired/non-paired slots and note collisions.
// FMT inventory review (2026-11-28): orkFile 558 -> 560, rocksimFile 305 -> 308,
// rasaeroFile 276 -> 273, formatLoss 8 -> 9. XML selectors/tags and static
// omission/approximation copy are scope exemptions, not measured comparisons.
// The positive hardware-dimension eligibility boundaries (including zero and
// negative input) are exercised by rasaeroFile.FMT; no tolerance changes.
// The FMT regressions cover assembly placement, packed-size persistence, removed
// pods, hardware import/export and raw recovery compatibility. The corpus test
// measures the authorized added hardware drag through the app Launch path.
// UI v0.222: WindProfile 2 -> 3 shares fmtSi for compass/relative degree
// precision (HF13); its rendered regression covers 10/190 degrees. Sanitize
// 40 -> 41 names the 5,000-point simulation refusal (A25:7-2); buildDesign
// tests cover refusal before any kernel call and retained original points.
// These are display precision and a work-budget bound, not flight tolerances.
// UI HF13 follow-up: units 26 -> 27 reuses noticeEqual's existing arithmetic
// residue rule before retaining a small measured angle. units.test and the
// existing aligned-fin mountAngle tests distinguish residue from 0.0001 rad;
// no physical tolerance or interference threshold changes.
// J9b r2 inventory review: shareLink 2 -> 3 adds a browser-capability message
// offering the .ork file "instead". Scope exemption: no measured comparison,
// flight threshold or tolerance changes. shareLink.test exercises missing
// CompressionStream and an existing constructor that rejects deflate-raw.
// THM inventory review: App loses its two "maximum contrast" tooltip literals;
// ScreenModeSwitch owns one shared copy instead. Scope exemption: display
// contrast advice, with no flight-number comparison or changed threshold.
// Deltas are from the source diff; execution is pending because npx was denied.
// ScreenModeSwitch.test covers the tooltip, state selection and exact writes.
// B152 r4 inventory review: BatchSimulate 23 -> 24 and batchSweep 3 -> 5.
// Scope exemptions: "arrangements" matches the census's "range" substring.
// The checkbox, typed-nozzle refusal and persisted skipped-loadout mapping
// are categorical eligibility/disclosure text, not measured-value comparisons.
// Round r4 removes three narrow refusals. batchSweep's 152 predicate tests cover each
// condition and BatchSimulate.sweep covers enabled/disabled counts and mapping.
// Keep these three explicitly reviewed additions here; the shared JSON is untouched.
// K25A r2: executed census: SimResults 52 -> 54 (under/over enum allow-list),
// rocksimFile 304 -> 305 (mount-only SerialNo selector). Reviewed producers:
// SimResults/simStore preserve failed stopped-flight verdicts; BatchSimulate
// counts firing targets and shows the estimate's delay-search count;
// batchMountDisclosure resolves target/kept ignition and its unlit consequence;
// orkFile wraps guide angles for desktop setters; rocksimFile routes serials
// and filters inherited cautions. All have row regressions. Only the selector
// and enum literals affect this text/call census; the .rkt angle wrap is removed.
// No numerical threshold or tolerance changed. Counts below come from Vitest.
// AS1 / row 165: DesignConfirms 2 -> 3 repeats the existing 10,000-instance
// refusal in the recovery question. No limit or flight threshold changes;
// App.instances and App.save cover preservation, download and replacement.
// AS1 r3: census re-run unchanged (DesignConfirms 3, App 35, session 7).
// Recovery action/error copy and unreadable-list guards add no measured
// comparison, threshold or tolerance; session and App regressions cover them.
// D1 r2: MotorBrowser remains 14: the three-date wording retains one data-date
// producer and one delta producer. These dates do not compare flight numbers.
// D1 CAT-CHECKED: MotorBrowser 13 -> 14 adds "last changed" to the catalogue
// freshness label. This compares dates, not flight measurements or thresholds.
// MotorBrowser.test covers both dates, checked-date age and offline fallback;
// execution is blocked by the denied npx launcher in this lane.
// K1 r2: census unchanged from r1. Name-presence flags reuse existing XML
// selectors; early recovery-length resolution adds no comparison copy. The
// plain-word hardware advice retains its one reviewed producer. New tests
// cover spaced offers, unnamed imports and catalogue line-length conflicts;
// execution remains blocked by the denied npm/npx launchers.
// K1 OR2611-1: orkFile 555 -> 558 adds an XML selector, a preferred-unit
// length formatter and the cord-approximation hardware check. noteExplanations
// 49 -> 50 adds that same check. These are import translation and static advice,
// not verdict thresholds or tolerances. orkFile tests cover the 26.11 ratios,
// active core stages, units, numeric preservation and fixed-number round trips;
// execution is pending because this lane's npm/npx launchers were denied.
// v0.213 integration (J23 merged): asymmetricThrust 5, autoDelaySolver 1, noteExplanations 49, orkFile 555 and rocksimFile 304
// add J23's reviewed producers. motorLinkOpen 2 -> 3 is the orchestrator's r7 estimated-room wording (Gemini P4),
// pinned in motorLinkOpen.test.ts 'r5 motor links warn on estimated room without an explicit limit'.
// rocksimFile 302: the merge removed J6's dead says assignment (J9a dropped the field).
// v0.213 integration (J9a merged): MyMaterialsDialog 3, OpenMotorDialog 2, orkFile 553, rocksimFile 303, xmlUtil 16 and
// sanitize 40 are the merged sums of the lanes' reviewed producers; the merge adds no new producer.
// v0.213 integration (J6 merged onto J1/J4/J5/J7): BatchSimulate 23, units 26, orkFile 552, rocksimFile 302 and
// sanitize 41 are the sums of each lane's reviewed producers; the merge adds no new producer.
// @vitest-environment happy-dom
// J23N r5: rasaeroFile 277 -> 276 shares one readable/nonnegative nozzle
// parser across Design and simulation fields instead of two presence guards.
// Empty, unreadable and negative fields are absent, not explicit OFF; both
// sources are tested. No physical threshold or numerical tolerance changes.
// J6 r5: BatchSimulate 19 -> 24 and DragPanel 43 -> 44 convert editor
// bounds using MAX_VALUE/4 display ceilings (altitude and rod-exit speed). Batch criteria and
// drag preferences also repair persisted overflow; both UI tests cover typed
// and stored 1e308 m. No flight threshold, default or tolerance changes.
// J6 r3 angle sibling: units 24 -> 26 is the degree conversion and explicit
// display-range explanation for a finite rejected cant whose degrees overflow.
// noticeQuantity/sanitize tests preserve its finite radians and the original
// signed cant bound; no flight input, ceiling or tolerance changes.
// J6 round r3: units 23 -> 24 explains finite SI values whose preferred-unit
// conversion overflows as outside the display range, preserving the finite
// counterpart. noticeQuantity, sanitize and RockSim tests cover 1e308 m in
// metric/imperial notices; flight inputs and existing altitude bounds stay put.
// J6 round r2 inventory: PropertyPanel 91 -> 94 uses noticeEqual for each
// coupled rail-button height; 11/8/3 mm and actual conflicts are tested.
// units 19 -> 23 formats close angle limits without equal rounded numbers
// and preserves tiny nonzero line/surface densities, including scientific
// notation below fixed-decimal precision. noticeQuantity and sanitize tests
// cover both sides, zero, residue in other quantities and near-limit cant.
// rocksimFile 290 -> 295 bounds simulation-only deployment heights using
// the existing MAX_EVENT_ALTITUDE_M display-representability ceiling and
// preferred-unit repair copy. rocksimFile's r2 regression tests overflow;
// no flight threshold, physical default or numerical tolerance changed.
// J6 inventory review: ConfigPartEditors 1 -> 2 and TreeSchematic 2 -> 4
// add converted editor caps. Event altitude uses MAX_VALUE/4 solely to remain
// finite in every altitude unit; ruler offsets reuse MAX_DIMENSION_M.
// ConfigPartEditors, PrefsContext, sanitize, session and orkFile regressions
// cover overflow and both own/configuration layers. Cant reuses the kernel's
// signed PI/12 limit; PropertyPanel.limits covers both signs and angle units.
// PropertyPanel 87 -> 91 adds the internal-Cd scope explanation and the three
// effective rail-button dimensions, in preferred units; overrides tests cover
// ignored internal Cd and the 0 -> 4 mm effective-height disclosure.
// sanitize 31 -> 33 formats cant and event-height repair notes in their own
// preferred units. designFile 4 -> 8 is bounded sniff/prolog bookkeeping,
// covered by long comments and split root tokens; the file budget is unchanged.
// orkFile 545 -> 546 discloses configuration heights outside representability.
// No warning tier, flight threshold or numerical tolerance was loosened.
// V211-1: View3DBoundary 2 -> 1 removes the download fallback's numeric
// reassurance ("every number ... unchanged") along with its false autosave
// promise. The WebGL fallback retains its reassurance. No measurement or
// threshold changed; View3DBoundary.test covers both failure kinds and the hold.
// J4 r4: NozzleField 8 -> 9 is the static phrase "at least one loaded
// motor" in the multi-mount cleared-nozzle caution. It changes attribution,
// not a numeric threshold; the mounted mixed-known/unknown-source test covers it.
// J4 r3: MeasuredMassBox 18 -> 17 removes the prose fallback "A stage above
// it" in favor of nameOr(..., "Stage"). This is a label, not a numerical
// threshold; MeasuredMassBox's whitespace-blocker regression pins the label.
// J4: MeasuredMassBox 17 -> 18 and session 6 -> 7 reuse MAX_DIMENSION_M
// for measured CG; mounted typing and stored-CG tests cover the same 1000 m
// limit as file import. RecoverySizingPanel 17 -> 18 is a static disclosure
// that co-deployed mains are not a drogue (recoverySizing J4 tuple tests).
// recoverySizing 6 -> 5 merges nose/transition fit refusals; J4 shoulder-only,
// absent/zero-wall parity and existing taper/obstacle tests cover the changes.
// elasticCordNote adds one static consequence/remedy (no density changes),
// covered by preflightAudit's two named upstream-material regressions.
// motorMass adds the existing noticeEqual comparison, now shared by file and
// catalogue weights; motorMass.test covers zero, extreme mass and ULP residue.
// J7 r4: units 19 -> 23 handles angle comparisons hidden by rounding;
// sanitize 37 -> 39 handles scalar rounding and binary32 Haack boundary
// serialization without a spurious repair. shroudConvert 3 -> 5 refuses
// native dimensions outside the existing schema limits, retaining the fin.
// geometryRound4J7 tests both angle signs, real/noisy scalar excesses and
// each refused envelope. No flight threshold or numerical tolerance changed.
// J7 r3: sanitize 36 -> 37 applies existing noticeEqual residue handling to
// the load vent repair, matching its patch sibling. geometryRound3J7 tests
// exact 95% (0.665 / 0.7 m) and a real 1 mm excess; no limit changed.
// J7 r2: meshExportNotes 2 -> 3 discloses the existing 5,000-point validation
// ceiling and omitted fins; geometryRound2J7 and PropertyPanel.inputs cover
// preservation, bounded fabrication and visible simulation/mesh differences.
// No flight threshold changed. Haack/vent repairs now report the final limit
// once; geometryRound2J7 covers load and patch paths with original values.
// J7: finOutline 5 -> 6 adds the existing file-reader point ceiling to editor
// validation (retains source data, no flight threshold). schema 5 -> 7 names
// the simulator's existing 2.5 m shroud limit; sanitize 31 -> 36 formats
// angle and cross-field vent repairs in selected units. meshExportNotes adds
// two comparison producers for effective vs specified width, using the shared
// precision-aware comparison formatter. geometryAuditJ7, PropertyPanel.inputs
// and meshExportNotes tests cover loaded/typed limits, clipped tabs and widths.
// J7 sweep: shroudConvert 2 -> 3 discloses retained oversized outlines;
// solidMesh 5 -> 6 supplies the common invalid-bore refusal. printPack and
// shroudConvert regressions cover these messages. No flight threshold moved.
// The final two sanitize producers cover the same vent repair on patch/scale
// writes; scaleRocket's 100x load-boundary identity regression covers the cap.
// J1 r5: census unchanged. Detached-stack membership and finite sold-plugged
// Auto evidence add no measurement comparison, threshold or tolerance.
// Real two/three-stage and Launch/card regressions cover the new guards.
// J1 r4: MountDelayReport 3 -> 2 and designPrintReport 25 -> 24 remove
// the mode-label arrow and the false charge-recovery claim. Hypothetical
// charge is independent of the recovery trigger; both table tests cover it.
// Reviewed carrier membership, sold-delay classification and safe provisional
// exports: no measurement threshold or tolerance changes.
// J1 r3: reviewed unchanged census. Ring subsets and ignition topology compare
// membership, not measurement thresholds. Mixed-delay labels and charge-timer
// loss recognition introduce no numeric notice producer or tolerance.
// J1 r2: batchSweep 4 -> 3 removes the false "no deployment at all"
// assertion from hypothetical-charge copy. Recovery outcomes and numerical
// thresholds are unchanged; batchSweep r2 covers electronics and kept charges.
// J1: BatchSimulate 19 -> 18 replaces the single-primary optimum formatter
// with recorded per-group delay text. This changes display scope, no verdict
// threshold or tolerance. Mixed-delay export and per-group regressions cover it.
// J5 r5: census unchanged. The five-code list cap and omitted-code count bound
// diagnostic text only. laneJ5.test covers 1/5/6 codes, 10,000 codes across
// 256 configurations, and cache keys based on effective overridden serials.
// J5 r4: census unchanged. Cached recovery diagnostics retain their existing
// aggregate copy and tiers; caching sites changes no comparison boundary.
// laneJ5.test covers linear XML query counts, partial/full serial overrides,
// retained unknown-code/Pro cautions and legacy catalogue-mass recognition.
// J9a 2026-11-19: MyMaterialsDialog 1 -> 4 converts bulk densities at the
// Round r2: MyMaterialsDialog 4 -> 3 shares the rounded edit seed instead of
// repeating the conversion in submit. The imperial name-only edit regression
// pins exact SI preservation; no material ceiling or flight threshold moved.
// preference boundary; OpenMotorDialog 1 -> 2 and SimResults 51 -> 52 format
// motor dimensions. ScaleDialog 38 -> 41 converts bore validation/input limits,
// retaining the same SI fit thresholds (ScaleDialog's inch regression covers it).
// orkFile 545 -> 546 gives maxtime defaults seconds; rocksimFile 290 -> 291
// formats normalized fin rotations. xmlUtil 12 -> 15 counts CDATA growth before
// escaping against the existing size cap. importNotices and API index regressions
// cover these boundaries. No safety threshold or density ceiling was changed.
// J23 r7: census unchanged. The existing fit comparison moves into the shared
// file-choice refresh; mount quotes, API bounds and configuration note refresh
// add no physical threshold. motorChanges.r7 and the real Worker tests cover it.
// J23 r6: B-9 removed by owner ruling; NozzleField 7 -> 8 restores the
// v0.211 published numeric placeholder and mount-time fill. Base field tests
// cover it. No new comparison or threshold; all other lane producers remain.
// J23 r5: NozzleField 8 -> 7 removes the numeric source placeholder;
// blank explicitly means effects off, and spinners do not step from a source.
// The existing fit dimensions/slack and lone-burn thresholds are unchanged.
// MotorBrowser/motorDb tests cover every filter on original file choices;
// motorLinkOpen covers the shared estimated-room fallback. Provenance and
// configuration null checks are metadata/presence, not numeric thresholds.
// J23 r4: rocksimFile 290 -> 292 reads/writes assumed-bore provenance.
// These boolean marker comparisons add no numerical boundary or note text;
// motorFitWarnings.test covers true/false RockSim and legacy ORK round trips.
// The 2 mm RASAero recovery now shares assumedBore on open and restore.
// J23 r3: census unchanged. Explicit false also preserves a measured bore;
// sessionRestore migrates released RASAero assumptions without changing geometry.
// The corrected lone-burn gate is 0.5 s / 5% of combined peak; threshold and
// shipped-curve regressions cover it. No other threshold or tolerance changed.
// J23 r2: orkFile 545 -> 547 recognizes and writes the assumed-bore
// provenance tag. This is metadata, with no numerical threshold change;
// motorFitWarnings.test covers real/assumed bores and save/reopen preservation.
// Lone-burn duration/average gates follow the owner's corrected 0.5 s / 5% ruling;
// asymmetricThrust.test covers below/equal thresholds and relative endpoints.
// J23 r1b: motorFitWarnings adds 3 producers (preferred-unit dimension formatter,
// length and bore comparisons). Tests cover both units, fit, explicit/estimated
// room, equality and the existing 1e-9 m arithmetic slack. asymmetricThrust 2 -> 5
// adds duration and interval endpoints for the longest off-axis lone burn;
// synthetic and corpus checks retain the peak rating and cover contiguous tails.
// autoDelaySolver adds 1 and simStore 5 -> 6 name the existing time-limit
// consequence, without a new numerical threshold. simWarnings 7 -> 9 and
// noteExplanations 41 -> 44 add fit/lone-burn labels and remedies; no flown
// quantity or existing warning threshold changes. B-5 preserves ignition inputs.
// PreflightAudit 5 -> 6 describes the same motor-fit check in its scope help;
// this is static copy, covered by the preferred-unit fit and preflight tests.
// PRFL-1: census unchanged. The owner-defined 0.85–1.15 display band and
// unity crossings describe the sampled flight, with no verdict or flight
// threshold change. rollPitchResonance.test covers interval boundaries,
// interpolation, gaps and apogee clipping; FlightCharts.diagnostics covers
// the formatted times, no-data/never-near copy and five-crossing list cap.
// PRFL-1 round 2: FlightCharts 12 -> 13 formats positive band times below
// 0.005 s as "under 0.01 s". This is display precision, not a flight verdict;
// FlightCharts.diagnostics tests below/at that boundary and ordinary durations.
// Inventory review (2026-11-18, swup round 4): App 34 -> 35 is the reload
// recovery tooltip "The update has taken over" (the census matches "over").
// Scope exemption: worker lifecycle copy, no measured comparison or tolerance.
// App.swUpdate.test covers applying, recovered takeover and later update states.
// Row 49: census unchanged (preflightAudit 8; PreflightAudit 5). The density
// producer retains its named-family bounds and intersects recovery ranges with
// shared type bands, also screening unknown names. preflightAudit.test covers
// both type endpoints, residue, zero, paper/nylon slips and both unit systems;
// C04 still covers the existing named-family upper boundary and copy formatting.
// The component's added help is static scope text, not a numerical producer.
// N052 r2: FlightCharts 11 -> 12 adds "against Mach" in the static-slope
// explanation. This is static diagnostic copy, not a measurement comparison
// or threshold; FlightCharts.diagnostics checks the flight/static conditions.
// Rows 136/138 r2: batchCriteria 3 -> 4 adds the selected-mixed refusal:
// at least two candidates are needed for a mixed flight. The shared count,
// fit slack and flight cap are unchanged. batchCriteria.test's r2-1 case
// covers zero/one/two candidates, selected/unselected mixes and singles on/off;
// batchMyMotors.test's r2-5 cases cover both compared dimensions and units.
// Rows 136-138: BatchSimulate 17 -> 19 covers My motors' two dimension
// formatters. batchMyMotors adds 3 producers: the too-long maximum wording
// and the preferred-unit bore/length formatters. The
// existing fitsMount class/bore rule and 1e-9 m length slack are unchanged;
// batchMyMotors.test covers width, length, unavailable ids, units and the fit
// boundary. BatchSimulate.sweep tests visible refusals and filter precedence.
// Row 140: PreferencesDialog 13 -> 14 adds the 700 px viewport-height hint.
// This is a layout breakpoint, not a design/flight measurement or tolerance.
// WorkspaceBar.test covers short/tall viewport transitions and zero offset;
// PreferencesDialog.test covers the labelled, persisted opt-in and its hint.
// N052: DragPanel 42 -> 43 reuses chart-model-limit for the CNα chart;
// FlightCharts 10 -> 11 explains the existing "over-perfect" disturbance.
// These are static diagnostic copy/style, not new measurement decisions.
// DragPanel.cp and FlightCharts.diagnostics cover the captions/explanations;
// stabilityDiagnostics covers phase gates. No threshold or tolerance changed.
// Row 132 r3 (closure review): rocksimFile 292 -> 290 removes the import-time
// CG-direction diagnostic (an unloaded CG named the wrong direction) and its
// noticeEqual colocated guard; the Caution now states both cases against the
// loaded CG. rocksimRecoveryCount tests both cases at two device positions and
// the unchanged 0.1 boundary. Each no-Caution test has a positive control.
// Row 132: rocksimFile 284 -> 290 adds the recovery pin's noticeEqual guard,
// two mass formatters, per-device comparison and aggregate consequence/remedy.
// noteExplanations 39 -> 41 explains the same threshold and override remedy.
// rocksimRecoveryCount.test covers both sides and equality at one tenth,
// half/twice the estimate, both device types, both unit systems and retained
// flown mass. The existing noticeEqual residue rule is unchanged.
// Row 129 round 2: MaximumFlightTimeField 7 -> 13 disambiguates near-bound
// clamps and ignores residue. Its mounted test covers typing, blur/refocus,
// arrow/spinner bounds and file replacement. importApply 16 -> 31 mirrors
// time-step reset/receipt notes; maxFlightTime tests cover all three formats.
// orkFile 538 -> 545 formats maxtime against its bound (C41, both endpoints).
// simulateFile 3 -> 7 distinguishes API policy from a completed flight and
// suppresses the UI clamp; API tests cover refusal, residue and both clamps.
// NumField's new opt-in bounded commit adds no comparison-note producer;
// all existing callers retain their parsing policy. No tolerance changed.
// Row 129: MaximumFlightTimeField adds 7 label/format/caution producers;
// its mounted test covers both clamps, decimal input and the 3600 s boundary.
// formatLoss 7 -> 8 and noteExplanations 38 -> 39 name the setting, with
// formatLoss/maxFlightTime and noteExplanations regressions. orkFile 535 -> 538
// covers the selected simulation's maxtime label, seconds and XML export;
// maxFlightTime tests bound and round-trip it. simReport 50 -> 52 formats
// each run's own limit; stored/fresh incomplete-flight tests cover it.
// simulateFile 1 -> 3 discloses the API policy with a seconds formatter;
// API maxFlightTime tests cover shorter, longer, default and clamped uploads.
// No published-data tolerance changed; the default remains 1200 seconds.
// Misc round 2: ScaleDialog 36 -> 38 adds the hard motor-mount bore refusal
// and its preferred-unit formatter. MAX_DIMENSION_M (1000 m radius), less
// the scaled wall, supplies the bound; no flight tolerance changes. The
// unresolved-host custom-bore and radius-limit wall fixtures in ScaleDialog.test
// cover rejection and the last accepted value. scaleRocket.test checks both
// snap writers and load-boundary identity near the same limit.
// Rows 115(e)/121 round 2: rocksimFile 281 -> 284 adds the unresolved-delay
// import disclosure and the numeric timer/consequence in burnout export fallback.
// The airfoil threshold now uses noticeEqual and formats against its boundary;
// 90 g / 0.9 kg and just-below rounding regressions cover that decision. Staging
// tests cover written Auto/sentinel delays, folding, per-config caution tiers,
// plugged/mixed/empty export semantics and independent event/timer expectations.
// Rows 115(e)/121: rocksimFile 276 -> 281 reviews two unit-aware mass
// formatters (the strictly-below-0.1 airfoil caution) and three staging
// disclosures (plugged, mixed delays, ignition before separation). Boundary,
// density and selected-unit tests live in rocksimFile.test; exact timeline
// and inverse export cases live in rocksimStaging.peakOfFlight.test. The
// I11/I18 explanation codes share existing groups, so no explanation count moves.
// Row 96 round 2: designPrintReport 24 -> 25 is the average-only source-link
// HTML literal (the census matches angle brackets). It adds no measured
// comparison or tolerance; designPrintReport.test checks its URL and the
// exact flown-delay explanation with no band present. The prose stays census-safe.
// Row 96: designPrintReport 21 -> 24 adds the conditional published-delay
// cell/header HTML literals and the existing measured-band safety explanation.
// It reuses formatDelayBand's outward rounding; designPrintReport.test covers
// bands, averages, missing figures and separate explanations. The new average
// label/note compare no measurements and add no census producer or tolerance.
// Batch-all Round 5: batchSweep 3 -> 4 adds a per-leg diameter refusal using
// motorDb.fitsMount's existing diameter-class / picker-bore rule. The dialog
// applies that same rule to the narrowest target (including OOP refusal advice).
// The 16.90/16.49 mm regressions cover rounded 17/16 mm picker bores, mixed
// legs and box-OFF preservation. No new tolerance or note code. Frozen-loadout
// text reuses batchLoadoutText, with rendered six-ring arrangement coverage.
// Batch-all Round 4: census unchanged. Separate-ring mixtures always use the
// ordered descriptor; the existing tooltip producer counts those arrangements.
// Synchronous 4-/6-ring, overhang, loaded-OFF and cluster-split regressions cover
// enumeration, keys and counts. No measurement limit, tolerance or note changed.
// Batch-all Round 3: BatchSimulate 16 -> 17 adds the shared mixed-tooltip
// producer, whose count uses the same descriptor as enumeration and visible
// counts. The 4-/6-ring dialog tests cover ignition and weighed ordering.
// No measurement-threshold change. Mixed-row
// nozzle reuse, hardware-sensitive ordering, Auto provenance and recorded
// target-set wording use the existing comparisons. batchSweep, SimResults,
// dialog and owner-corpus tests cover them; no new note code or tolerance.
// Rows 124/125: BatchSimulate 15 -> 16 names the limiting target mount in
// the existing max-length exclusion. batchSweep 1 -> 3 adds the same refusal
// in ordinary and separate-ring mixed passes, using the existing 1e-9 m
// motor-fit slack. batchSweep/batchTargets and dialog tests exercise short
// targets, same-stage bore matching, ring geometry and excluded candidates.
// No displayed measurement comparison or published-data tolerance changes.
// Batch-all Round 2: census unchanged. Motor identity defaults, effective
// ignition on empty targets, fixed delays on unlit targets, ordered ring
// assignments and installed-motor wording add no measurement thresholds.
// batchTargets, batchSweep, batchCriteria, SimResults, App.render and owner
// corpus tests cover those paths. No note codes or tolerances changed.
// Row 126 round 3: OtherMountOffer's too-short copy now formats against the
// mount's actual limit (OtherMountOffer 2 -> 3: one direct noticeQuantity call
// with against). The offer, browser warnings/EX filtering and batch candidates
// reuse motorDb's existing 1e-9 m slack; no flight threshold changes.
// Rounded peer bores remain consistent with the invalidation signature.
// otherMountLoad, OtherMountOffer, MotorBrowser and batchCriteria tests cover it.
// Row 126 round 2: the same-bore offer gate now reuses MOUNT_TOLERANCE_MM
// from the browser fit test on the same rounded bores. Reviewed: no new copy
// producer or census change; otherMountLoad.test covers both rounding directions
// and a wider bore that remains excluded. No browser or flight tolerance changed.
// Row 126: OtherMountOffer adds two producers: the shared motor-dimension
// formatter and the too-short skip reason. The browser's exact length bound
// is reused (otherMountLoad.test.ts); no flight threshold or tolerance changes.
// OtherMountOffer.test.tsx checks both unit preferences and file-name escaping.
// Batch disclosure: census unchanged. The half-millimetre bore comparison
// selects a Caution tier; it reports no rounded measurement or flight limit.
// batchMountDisclosure.test.ts covers both sides and separate-stage exclusion.
// New text groups recorded motor counts/roles; batchLoadout and dialog tests
// cover counts, empty/never mounts and supported/unsupported layout copy.
// Round 2: duplicate-name indices, equal/unequal installed-copy counts and
// pod/layout explanations compare no flight measurement against a limit.
// Their branch tests live in batchLoadout and batchMountDisclosure.
// Round 3: reserved name indices, bounded stored evidence and the eligible-mount
// hint change no measured-value note or census count. Regression coverage lives
// in batchLoadout, batchSweep and batchMountDisclosure; flight inputs stay fixed.
// Round 4: identity clash allocation and scrubbed-text guards add no measurement
// note. Missing stages cannot match; the existing bore tolerance stays fixed.
// motorLabels, batchLoadout, batchSweep and batchMountDisclosure cover the changes.
// Round 5: motor-name length limits, readable collision ordinals and normalized
// mount-name reservations compare no flight measurement. The census is unchanged;
// helper, report and App.render regressions guard these display-only branches.
// Round 6: stable identity ordinals and mount-order indices compare no physical
// measurement. batchSweep.reports and motorLabels guard frozen/fallback names.
// Round 7: legacy label memoization, unnumbered legacy mount names and noteText
// compare no physical measurement; no census count changes. batchLoadout,
// motorLabels, batchSweep, App.render and report/dialog tests guard these paths.

// Row 127 round 7: the early-ended report shares the preflight source-event
// keys and combined moment bound. Relative display time subtracts the first
// ignition delay; thresholds and the two formatter census counts are unchanged.
// Real kernel aborts and a delayed upper burn are covered by round7 tests.
// Row 127 round 6: reviewed owning/source-stage activation keys and the
// conservative preflight sum of known/unknown maximum moment magnitudes.
// Existing 5%/20%/1 mm thresholds, two formatters and census counts remain.
// round6 regressions distinguish missed additive moments from measured advice.
// Row 127 round 5: reviewed common peak/radius floors for unknown-event sets,
// per-motor relative delays, retained launch-clock times and inclusive 1 mm
// roundoff. Caution display is capped at 19.9% so rounding cannot print 20%.
// The same two formatters and physical thresholds remain; round5 tests cover
// the changed advisory boundaries. noteExplanations 37 -> 38 adds the remedy
// for unknown sets below the existing thresholds; no flown number changes.
// Row 127 round 4: reviewed serial-stage plus strap-on whole-burn groups,
// relative timing for one upper trigger, and early-ended-flight uncertainty.
// Inclusive 5%/20% now uses a 1e-12 relative arithmetic allowance. No physical
// threshold or new formatter; group/groupKernel tests cover the changed advice.
// Row 127 round 3: reviewed vehicle lifetime windows, strict burn overlap,
// per-vehicle peak/radius and stage/trigger/delay co-ignition sets. The two
// measurement formatters and the 5%/20%/1 mm policy stay unchanged; no new
// census producer. vehicle/kernel regressions cover separation and late burns.
// Row 127 round 2: reviewed the 1 mm advisory offset floor, exact jump limits,
// overlap grouping and unknown-mount cancellation. The same two formatters
// emit fraction/time; no new comparison-bearing copy or census count change.
// asymmetricThrust tests cover each boundary; no flown input or tolerance moves.
// Row 127: asymmetricThrust adds two formatters for the measured fraction and
// worst time. Its boundary tests cover inclusive 5%/20%, symmetry, and tail-off
// peak normalization. noteExplanations 35 -> 37 states those owner thresholds;
// no flown quantity or existing comparison threshold changes.
// HF integration: exMotorArchive 7 -> 8 names the number-limit reason for an
// oversized embedded motor (exMotorBeyondLimits, existing 1e15 kg / 1000 m
// ceilings); a refusal note, not a measurement comparison. exMotorArchive.test.ts.
// HF integration: sanitize 30 -> 31 is the default-outline repair wording when
// no reduction keeps a fin outline usable (schemaInertia.test.ts); no threshold.
// HF integration: session 5 -> 6 tells a reduced stage override from a raised
// one (repair direction for the restore note, session.test.ts); no threshold.
// HF integration: FinPointsEditor 7 -> 9 refuses a typed point beyond the
// existing 1000 m coordinate limit even on a crossed outline; userMaterials
// 12 -> 14 applies the existing 1e15 surface/line density ceiling in My
// materials. Representability limits, not measurement comparisons; tests in
// FinPointsEditor.test.tsx and userMaterials.test.ts.
// HF4 r4: 273 -> 274 replaces one raw selector with all-occurrence selector
// plus last-value projection; all other added checks are string compatibility.
// laneH5b covers duplicate numerics/devices, missing tags, ignored fields and
// the unknown-first-device altitude warning. No flown number or threshold moves.
// HF4 r2: 274 -> 273 uses raw strings for desktop enablement/device checks.
// Paired-event qualification adds no numeric threshold or flown-value change;
// laneH5b covers padded/empty strings and non-recovery Unicode numeric spaces.
// HF4: rasaeroFile 276 -> 274 replaces normalized compatibility reads with raw
// recovery text and adds the missing DeviceType guard. Only disclosures change;
// laneH5b covers empty disabled fields and Unicode whitespace in both slots.
// HF10 r4: reviewed runSummaryColumns 4 -> 3 (shared pressure formatter).
// Rod degree branch and readable two-line radian reset are presentation only;
// angleDisplays and summary tests cover rounding, sizing, and pressure ladders.
// HF10 r3: reviewed increment-driven radian ticks and significant-figure
// reset text (including tiny nonzero fallback). Census unchanged: these
// replace presentation branches, not physical thresholds or note producers.
// DragPanel.cp and angleDisplays regressions cover zoom and both orientations.
// HF10 r2: reviewed RollControl 2 -> 3, runSummaryColumns 1 -> 4,
// finAlign 0 -> 1 and mountAngle 1 -> 2: angle formatter branches,
// JSX suffix/call arrows and reset-label presentation, not physics thresholds.
// Radian warnings/alignment, both summary units and precision/endpoint tests
// sit beside the producers. No comparison-note explanation changed.
// HF10: DragPanel 38 -> 42, FlightLoadStats 3 -> 5, LaunchCompass 0 -> 1,
// RollControl 1 -> 2 and WindProfile 1 -> 2 select angle display precision
// and spacing by unit; no physical threshold or simulation input changes.
// Radians regressions: DragPanel.cp/roll, FlightLoadStats and angleDisplays.
// The peak's finite guard remains before conversion: SimResults tests corrupt
// saved booleans and hex strings without coercing them to flown numbers.
// HF11 final: folded corroboration now uses the existing diameter/bore fit
// predicate too. No numeric threshold or notice producer added; policy tests
// cover undersized K700BB/E31 mounts on both sides of the mass boundary.
// HF11 r5: exact physical-record equality only deduplicates evidence; the
// shared historical-identity gate limits splitting to E31/K700BB. Incremental
// bidirectional checks reuse unchanged tolerances. No notice producer added.
// HF11/HF12 r4: catalogue fingerprints include the conflict boolean; blank
// refusal names use a character predicate. Neither adds numeric comparisons.
// HF11 r3: split conflicting qualifying records before folding; reuse the
// existing physical tolerances and compare motor ids, adding no numeric producer.
// HF11 r2: reviewed symmetric folded-evidence checks and bore preservation.
// Existing physicalEvidenceFits tolerances are reused; no census count changes.
// motorMatch.policy covers both source orders, EX fallback and E31 refusal copy.
// HF2 final: PropertyPanel 86 -> 87 refuses excessive recovery density;
// session 4 -> 5 bounds restored pad readings. Representability scope exemption: these
// ceilings do not compare display-rounded measurements. Regressions live in
// PropertyPanel.materials and session tests respectively.
// HF2 r5: flightRunner 1 -> 2 adds the representability backstop's refusal
// sentence ("before flying"); the numeric policy stays in exMotors. RASAero
// 276 -> 277 tests whether a stage has repair notes, not a measurement.
// RockSim 274 -> 276 repeats the positive-CG presence test to quote the raw
// file value and labels the checked values explicitly. No display tolerance
// changed. flightRunner/rocksimFile/rasaeroFile HF2 tests cover these paths.
// HF2 r4: orkFile 534 -> 535 bounds imported measured CG at the shared length
// ceiling. Representability scope exemption (not a display-rounded comparison);
// orkFile.test covers reduction and repair notice. RockSim uses shared sanitizer
// limits; the pin uses limitPatch, with regressions at both boundaries.
// HF2 r3: session 3 -> 4 checks snapshot repair equality; finOutline 3 -> 5
// and sanitize 28 -> 30 bound both signed fin coordinates. Representability
// limits, exempt from rounding: schemaInertia and stageMassOverrides/session
// regressions cover refusal, repair notes, finite inertia and restored use.
// HF2 r2: reviewed exMotors 34 -> 38 (mass/dimension refusal, not a rounded
// comparison), orkFile 532 -> 534 (measurement repair notes), and MeasuredMassBox
// 16 -> 17 / MotorPadMass 9 -> 10 (NumField max props). Scope exemption:
// representability ceilings are far above display precision and physical rockets;
// Session 1 -> 3 adds the same mass/dimension refusal and measurement repair;
// session.test covers per-motor retention and restored mass before stage pinning.
// h4MotorBounds, orkFile, MeasuredMassBox and MotorPadMass pin each boundary door.
// H2: MotorBrowser 17 -> 13 removes native number-input type literals; NumField
// comma/invalid/blank boundaries are covered in MotorBrowser.test.tsx.
// SimResults 50 -> 51 and flightChartModel 10 -> 11 add angle formatters;
// radians preference regressions cover both display paths beside their code.
// motorLinkOpen 1 -> 2 adds the shared dimension formatter; imperial fit notes
// and the browser's existing length tolerance are pinned in motorLinkOpen.test.ts.
// H6 r10: direct-mount versus stated-hole refusal copy adds two PropertyPanel
// branches and one paperTemplates branch. Shared ring-fit tolerance only;
// no numeric text producer. Geometry, button and build-sheet regressions cover both.
// H6 r9: PropertyPanel 82 -> 84, paperTemplates 15 -> 16 split centred
// coupler-too-wide refusal from off-axis copy; no numeric text/threshold added.
// h6Geometry and PropertyPanel.solidContext cover both causes and contained controls.
// H6 r8: reviewed coupler envelope/bore precedence and nose aft-radius default;
// fabrication containment changes no comparison-note producer or census count.
// H6 r7: kernel radius fallbacks preserve existing fit/base-drag comparisons;
// centered oversized coupler contents are fit issues, not off-axis layouts.
// Reviewed these readers: no comparison producer/count is added.
// H6 r2: reviewed the no-bore refusal explanation; census remains 82.
// H6 r3: file/fabrication purpose separates filled tapered sizing only; no new numeric comparison producer.
// H6 r4: recovery parent radius requests kernel sizing; no new numeric comparison producer.
// H6 r5: omitted tube radii use kernel defaults; no new numeric comparison producer.
// H6 r6: ringFit uses known kernel radii for omitted inner-tube dimensions;
// no comparison producer/count change. Sibling/parent controls: ringFit.test.ts.
// Zero bore versus unknown/positive bore is covered in PropertyPanel.solidContext.test.tsx.
// H4 r7: census stays 34; independent gram-finiteness guards and the squared
// cluster bound add no notice producer. h4MotorBounds/orkFile cover overflow.
// H4 r6: exMotors 35 -> 34 unifies mass ordering in massesDoNotRise;
// the legacy-writer grid covers header/prepended/dry-mass residue and Save/restore.
// H4 r5: exMotors 34 -> 35 admits header-mass floating residue with the same
// noticeEqual as fresh RSE imports; h4MotorBounds pins preservation and Save/reopen.
// H4 r4: exMotors 33 -> 34 separately names a degenerate source thrust curve
// even when its snapshot is usable; h4MotorBounds covers zero/coincident points.
// H4 r3: archive 8 -> 7 moves the refusal reason into exMotors (30 -> 33).
// New producers name measurement-band mass refusal and non-finite impulse;
// h4MotorBounds covers band residue, gross rise, overflow and good siblings.
// H4 r2: exMotors 28 -> 30 adds the rising/above-loaded mass fallback and
// equality-residue normalization. h4MotorBounds and exMotors R10 cover these.
// H5b r4: rasaeroFile 269 -> 276 reviews slot enablement, required fields,
// Java-double validity and the shared Cd fallback predicates. These only select
// compatibility cautions; auditN6 covers absent/invalid values in both slots,
// single/paired Apogee and disabled slots. No simulation boundary changes.
// noteExplanations 36 -> 35 removes the old numeric Altitude-slot phrase;
// the replacement explains all required numeric recovery fields together.
// H5b r3: burn agreement now uses max(0.02 s, 2%); the existing comparison
// census count is unchanged. laneH5b.test covers both sides in both orders.
// H5b r2: rasaeroFile 267 -> 269 adds the Altitude slot selector and
// numeric read for desktop parse-failure copy; noteExplanations 35 -> 36
// adds the matching explanation. No deployment value changes. laneH5b.test
// covers missing, invalid, decimal suffix, infinity and hexadecimal spellings.
// H5b (2026-11-08): reviewed the cord override and shape-code predicates
// (categorical), finite Altitude2 validation, repaired lug radii and boat-tail
// station ordering. laneH5b.test covers missing/invalid altitude, negative and
// underflowing dimensions, and stations on both sides of a transition. No
// published-data tolerance changed; the producer census remains satisfied.
// H5a r2: orkFile 530 -> 532 adds "replacing" in the pipe-empty material
// diagnostic and "against" in the ignored tab-method caution. These are copy,
// not numeric boundaries; laneH5a covers both and material dedup tests stay.
// H5a: orkFile 528 -> 530 adds two selector strings containing ">": the
// bulk-fillet name lookup and bare separation-event deduplication lookup.
// These are not numeric comparisons; laneH5a tests both behaviors.
// r119: orkFile 529 -> 528 removes the obsolete elevated-wind rod caution;
// recovery fills use the existing I19 producer. r119.test covers both changes.
// noteExplanations 34 -> 35: I19 now describes replacing a lone canopy vent;
// this is static explanatory copy, with behavior covered by r119.test.
// S5 round 4: rocksimFile 273 -> 274 adds the > in the EjectionDelay XML selector;
// file-stated numeric/plugged/every/unreadable boundaries are in describeFile.test.ts.
// Task 4: motorLinkOpen's length warning adds one producer; fitting, too-wide
// and too-long plans (SI mount limits versus mm catalogue dimensions) are tested beside it.
// /describe stages (2026-12-07): describeFile 1 -> 2 is the per-request cap on separate stage dry figures
// (MAX_STAGE_PARTITIONS, a kernel-lock work bound, not a flight threshold); describeFile.test.ts covers
// exactly the cap (figures kept) and one past it (all withheld, with the note).
// S5 round 3: describeFile 0 -> 1 is the share-size refusal, covered at the exact motor-suffix boundary in describeFile.test.ts.
// N7 round 4 census review: presets 20 -> 21 and userMaterials 11 -> 12
// add only recovery-copy message declarations. No numeric boundary changed.
// HF7 r3: paper/DXF forward the shared ringFit caution, with no new numeric
// predicate. Actual export-button tests cover the accepted band and controls.
// HF7 r2: census remains ringFit 14 / designPrintReport 21. Advice now uses
// centeringRingBore eligibility (including overhangs), shared by panel/report;
// ringFit and designPrintReport regressions cover accepted and unusable bores.
// HF7: ringFit 12 -> 14 adds the coupler opening shortfall message and its
// accepted-band predicates. Panel tests cover contained/equal/within/at/beyond
// tolerance and exports retaining the hole; ringFit tests cover units and silence.
import { createElement, act } from 'react';
// H9 S5-6: sanitize 29 -> 28 removes the uncalled configuration-separation
// note. No active numeric comparison or warning boundary changes.
import { createRoot } from 'react-dom/client';
import { readFileSync, readdirSync } from 'node:fs';
import { URL as NodeURL, fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import type { ComponentNode, FlightResult, RocketTree, StaticInfo } from '@online-openrocket/engine';
import { INITIAL_UNITS, IMPERIAL_UNITS, noticeQuantity, type UnitSelection } from '../prefs/units.js';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { ScaleDialog } from '../components/ScaleDialog.js';
import { PropertyPanel } from '../components/PropertyPanel.js';
import { SimRunDetails } from '../components/SimResults.js';
import { fieldNoticeText } from '../components/weatherText.js';
import { ringFitFor } from '../components/ringFit.js';
import { screenEntry } from './catalogueOverlay.js';
import { parseMotorFile, parseRse } from './exMotors.js';
import { samplesToMotorSpec, impulseNote } from './thrustcurve.js';
import { MOTOR_DB } from './motorDb.js';
import { preflightAudit, DENSITY_RANGE_FACTOR } from './preflightAudit.js';
import { SURFACE_MATERIALS } from '../data/materials.js';
import { treeProblems } from '../tree/sanitize.js';
import { planAxialSplit } from '../tree/splitSolid.js';
import { parseForecast, parseCoordinates } from './openMeteo.js';
import { importCdx1 } from './rasaeroFile.js';
import { importOrk } from './orkFile.js';
import { reconcileIncludedMotor, OVERRIDE_INCLUDES_MOTOR } from './statedLaunchWeight.js';
import { statedWeightTextFor } from './unitText.js';
import { groundWindAdvice, flightLimitAdvice, SURFACE_WIND_LIMIT_MS } from './flightAdvisories.js';
import { buildSimRun, SAFETY, commentsOf } from './simReport.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { printOffer } from './printPack.js';
import { componentDxf, dxfUnitFor } from './dxfExport.js';
import { nozzleOversize, nozzleOversizeText } from './nozzleCheck.js';
import { testMotor } from './autoDelay.testSupport.js';
import { formatWarning } from './simWarnings.js';
import { planImport } from './importApply.js';
import { designNotices } from './notices.js';
import { setXmlParser } from './xmlParse.js';
import ts from 'typescript';
import { join, relative } from 'node:path';
// F150 r2 inventory: App.tsx 35 -> 36 is "under Details", a navigation
// location in stale-apogee speech, not a numerical comparison. Exempt;
// WorkspaceBar.test covers the Launch location. No flight threshold changed.
// F150 r3: App.tsx 36 -> 37 is the second "above" location in the compact
// Results empty-state directions. Exempt: navigation, no measured quantity;
// WorkspaceBar.test covers both conditional copies and their viewport scope.
import reviewedCensus from './comparisonCensus.testSupport.json';
// J5 inventory review: added .ork size/reference/ignition notices, RockSim
// integer-stage and removed-pod/motorless-recovery notices, and corrected the
// impulse advice. laneJ5.test.ts pins those cases. XML's extra comparison is
// quote scanning (scope exemption: syntax, no measured quantity). Existing
// dimensional boundaries remain covered by the C cases and noticeUnits.
// The note explanation additions describe these same substitutions (scope
// exemption: explanatory advice; producer tests above own the behavior).
// RockSim's additional two fragments count omitted attached parts and mark
// a capped traversal as "at least"; laneJ5 tests flat and capped lists.
// The final soft-material wording also names the selected/default fallback;
// S1a-b4 covers each soft-material reader, including parachute lines.
// S1b-2 now checks parsed recovery data/diagnostics instead of a DOM selector;
// the removed selector fragment is syntax, not a physical comparison. An
// empty-slot control proves the motorless-loss warning does not fire for it.
// J5 r2: orkFile 550 -> 551 is the part-limit producer code literal;
// noteExplanations 44 -> 46 describes that same opening limit and remedy.
// laneJ5 and App.save cover its Caution tier and oversized share receipt.
// rasaeroFile 275 -> 276 is an XML selector (scope exemption: syntax).
// rocksimFile 295 -> 297 adds a selector and the same part-limit code.
// Recovery tests cover the effective apogee
// fallback; site-fold tests cover usable, unusable and numerically equal sites.
// J5 r3: census unchanged. Site-only folding adds no numerical boundary;
// per-tube saved-part version checks describe stored schema, not a measured
// comparison. laneJ5 covers legacy and versioned storage/CSV picks and pod loss notes.
import { readUserMaterials, USER_MATERIALS_KEY } from './userMaterials.js';
import { unreadableBackupKey } from './storeBackup.js';

// N7 round 2: MotorBrowser 16 -> 17 is a storage-result notice tier, not a physical comparison.

/** A conservative coverage census, not a text golden: a new comparison-bearing
 * producer must be assigned a boundary fixture or an explicit scope exemption.
 * Literal wording is not pinned. Counts include split sentences/JSX text. */
function comparisonCensus(root: string): Record<string, number> {
  const found: Record<string, number> = {};
  function scan(dir: string) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      if (e.isDirectory() && !['node_modules', 'dist', '__fixtures__'].includes(e.name)) scan(path);
      else if (/\.tsx?$/.test(path) && !/\.test\.|\.testSupport\.|changelog|userGuide/.test(path)) {
        const text = readFileSync(path, 'utf8');
        const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
        let count = 0;
        function visit(n: ts.Node) {
          // Include call sites as well: "more propellant ... than loaded mass"
          // can split the comparison words across template spans or JSX nodes.
          if (ts.isCallExpression(n) && /^(noticeQuantity|noticeComparison|noticeNumber|noticeChange|noticeEqual|fmtSi|fmtSig|fmtStepS|siToUi)$/.test(n.expression.getText(file))) count++;
          const literal = ts.isTemplateExpression(n) ? n.head.text + n.templateSpans.map(s => s.literal.text).join(' ')
            : ts.isStringLiteral(n) || ts.isJsxText(n) ? n.text : '';
          // Counts/bytes, static help and ordinary ranges can be false positives;
          // the reviewed census records those too so new producers cannot hide.
          if (literal && /outside|exceed|\bover\b|\bunder\b|below|above|\bthan\b|against|at most|at least|limit|range|accepts|maximum|minimum|beyond|too (large|small|long|short|heavy|light)|does not fit|changed|replacing|instead|becomes|[<>≤≥→]/i.test(literal)
            && !ts.isImportDeclaration(n.parent)) count++;
          ts.forEachChild(n, visit);
        }
        visit(file);
        if (count) found[relative(root, path).replaceAll('\\', '/')] = count;
      }
    }
  }
  scan(root);
  return found;
}


(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const readFixture = (name: string) => readFileSync(new NodeURL('./__fixtures__/' + name, import.meta.url), 'utf8');
const caught = (run: () => unknown) => { try { run(); return ''; } catch (e) { return String(e); } };
const cdx = (site: string, simulation = '') => '<RASAeroDocument><RocketDesign><BodyTube><Length>20</Length><Diameter>3</Diameter></BodyTube></RocketDesign>'
  + '<LaunchSite>' + site + '</LaunchSite><SimulationList><Simulation>' + simulation + '</Simulation></SimulationList></RASAeroDocument>';
const ork = (condition: string) => '<openrocket version="1.10"><rocket><subcomponents><stage><subcomponents><bodytube><length>1</length><radius>0.05</radius></bodytube></subcomponents></stage></subcomponents></rocket>'
  + '<simulations><simulation><conditions>' + condition + '</conditions></simulation></simulations></openrocket>';
const marked = (cg: number, mass = 2): RocketTree => ({ components: [{ type: 'stage', id: 'stage',
  overrideMass: mass, overrideSubcomponentsMass: true, overrideCGX: cg, overrideSubcomponentsCG: true,
  [OVERRIDE_INCLUDES_MOTOR]: 'Test', children: [{ type: 'bodytube', id: 'mount', length: 0.508 }] }] });
const motor = { designation: 'Test', launchMassKg: 1, lengthM: 0.2, cgXFromFrontM: 0.1 };
const info: StaticInfo = {
  length: 0.37, lengthAerodynamic: 0.37, mass: 1, massEmpty: 1, cgEmpty: 0.19, cg: 0.26,
  rotationalInertia: 0.1, longitudinalInertia: 0.1, rotationalInertiaEmpty: 0.1, longitudinalInertiaEmpty: 0.1,
  cp: 0.29, cna: 8, stabilityCalibers: 1.3, refDiameter: 0.024, warnings: 0, warningTexts: [],
};
function flight(rod = 20, opening = 1, landing = 1): FlightResult {
  return { summary: { maxAltitude: 100, maxVelocity: 30, maxAcceleration: 10, maxMachNumber: 0.1,
    timeToApogee: 3, flightTime: 10, groundHitVelocity: landing, launchRodVelocity: rod, deploymentVelocity: opening, optimumDelay: 1 },
  events: [{ type: 'LAUNCH', time: 0 }, { type: 'LAUNCHROD', time: 1 }, { type: 'BURNOUT', time: 2 },
    { type: 'APOGEE', time: 3 }, { type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 4, source: 'Drogue' }, { type: 'GROUND_HIT', time: 10 }],
  series: { time: [0, 1, 2, 3, 4, 9, 10], altitude: [0, 1, 90, 100, 99, landing, 0],
    velocity: [0, rod, 30, 0, opening, landing, landing], Vz: [0, rod, 30, 0, -opening, -landing, -landing],
    acceleration: [0, 10, 0, 0, 0, 0, 0], mass: [1, 1, 1, 1, 1, 1, 1], thrust: [0, 100, 0, 0, 0, 0, 0],
    drag: [0, 0, 0, 0, 0, 0, 0], mach: [0, 0.1, 0.1, 0, 0, 0, 0], stability: [1.3, 1.3, 1.3, 1.3, 1.3, 1.3, 1.3],
    cpLocation: [0.29, 0.29, 0.29, 0.29, 0.29, 0.29, 0.29], cgLocation: [0.26, 0.26, 0.26, 0.26, 0.26, 0.26, 0.26],
    aoa: [0, 0, 0, 0, 0, 0, 0] } };
}
function report(units: UnitSelection, part: 'rod' | 'drogue' | 'opening' | 'fallback-opening' | 'landing' | 'booster-landing' | 'booster-opening', delta: number): string {
  const kind = part === 'rod' ? 'rod' : part.includes('opening') ? 'opening' : 'landing';
  const limit = part === 'rod' ? 15 : part === 'drogue' ? SAFETY.maxDrogueDescentRate
    : kind === 'opening' ? SAFETY.warnDeploymentVelocity : SAFETY.maxLandingRate;
  const value = limit + (part === 'rod' ? -delta : delta);
  const f = flight(kind === 'rod' ? value : 20, kind === 'opening' ? value : 1, kind === 'landing' ? value : 1);
  if (part === 'drogue') {
    f.events.push({ type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 9, source: 'Main' });
    f.series.Vz![4] = -value;
    f.series.Vz![5] = -value;
  }
  if (part === 'fallback-opening') f.events = f.events.filter(e => e.type !== 'RECOVERY_DEVICE_DEPLOYMENT');
  if (part === 'landing' || part === 'booster-landing') f.events = f.events.filter(e => e.type !== 'RECOVERY_DEVICE_DEPLOYMENT');
  const main = flight();
  const result = part.startsWith('booster') ? { ...main, branches: [
    { name: 'Sustainer', events: main.events, series: main.series }, { name: 'Booster', events: f.events, series: f.series },
  ] } : f;
  const run = buildSimRun({ result, info, motor: { designation: 'Test', diameter: 0.02, length: 0.1,
    times: [0, 2], thrusts: [10, 0], masses: [1, 0.5], cgX: 0.05, ejectionDelay: 2 },
    launch: DEFAULT_CONDITIONS, rocketName: 'Boundary', execMs: 1, units });
  const match = part === 'rod' ? /Rod-exit/ : part === 'drogue' ? /Descent under/ : part === 'booster-landing' ? /Booster lands/
    : part === 'landing' ? /Landing / : part === 'fallback-opening' ? /Deployment/ : part === 'booster-opening' ? /Booster:.*opens/ : /opens /;
  return commentsOf(run).find(c => match.test(c.text))?.text ?? '';
}
async function rendered(units: UnitSelection, component: (host: HTMLDivElement) => void | Promise<void>): Promise<string> {
  localStorage.clear();
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units }));
  const host = document.createElement('div');
  document.body.appendChild(host);
  try { await component(host); return host.textContent ?? ''; }
  finally { host.remove(); localStorage.clear(); }
}
async function scale(units: UnitSelection, delta: number) {
  return rendered(units, async host => {
    const root = createRoot(host);
    const tree: RocketTree = { components: [{ type: 'stage', children: [{ type: 'bodytube', id: 'body', length: 0.5,
      outerRadius: (29 - delta * 1000) / 4000 + 0.0023, thickness: 0.0015,
      children: [{ type: 'innertube', id: 'mount', length: 0.1, outerRadius: 0.0078, thickness: 0.0008, motorMount: true }] }] }] };
    try {
      await act(async () => root.render(createElement(PrefsProvider, null, createElement(ScaleDialog, {
        tree, assignedMotorDiameters: {}, onApply: () => {}, onSaveBackup: () => {}, onClose: () => {},
      }))));
      act(() => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
      const text = host.textContent ?? '';
      const match = text.match(/A ([\d.]+ (?:mm|in) \([\d.]+ (?:mm|in)\)) mount does not fit inside the\s+part around it once scaled — at most (.+?) does\./);
      host.dataset.result = text.includes('mount is just over') ? text.match(/The mount is just over.+?maximum bore/)![0] : match ? match[1] + ' > ' + match[2] : '';
    } finally { act(() => root.unmount()); }
    host.textContent = host.dataset.result!;
  });
}
async function buttons(units: UnitSelection, delta: number, cg?: number, rocketLength = 0.6096) {
  return rendered(units, async host => {
    const rb: ComponentNode = { type: 'railbutton', id: 'rb', position: { method: 'top', offset: 0 } };
    const tree: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'bodytube', id: 'front', length: 0.3556, outerRadius: 0.025 },
      { type: 'bodytube', id: 'aft', length: 0.254, outerRadius: 0.025, children: [rb] },
    ] }] };
    const root = createRoot(host);
    try {
      act(() => root.render(createElement(PrefsProvider, null, createElement(PropertyPanel, {
        tree, node: rb, onPatch: () => {},
        info: { length: 0, mass: 0.002, sectionMass: 0.002, cgX: 0, positionX: 0.3556 },
        rocketInfo: { ...info, length: rocketLength, cg: cg ?? 0.3556 - delta },
      }))));
      const b = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Auto-place rail buttons'))!;
      host.dataset.result = b.disabled ? b.title : '';
    } finally { act(() => root.unmount()); }
    host.textContent = host.dataset.result!;
  });
}
type BoundaryCase = { id: string; run: (u: UnitSelection, d: number) => string | Promise<string>; sign?: number; indices?: [number, number]; at?: 'equal-refusal' | 'inclusive'; single?: boolean };
it.each([INITIAL_UNITS, IMPERIAL_UNITS])('R12 preserves the direction of a rounded inside forward button (%j)', async units => {
  const text = await buttons(units, 0, 0.3556001, 0.8096);
  expect(text).toContain('just inside this tube');
  expect(text).not.toContain('just before this tube');
});
it.each([INITIAL_UNITS, IMPERIAL_UNITS])('R12 preserves the direction of a rounded inside aft button (%j)', async units => {
  const text = await buttons(units, 0, 0.1556, 0.6349999);
  expect(text).toContain('just inside this tube');
  expect(text).not.toContain('just after this tube');
});
const material = SURFACE_MATERIALS.find(m => m.name === 'Mylar')!;
const densityMax = Math.max(...SURFACE_MATERIALS.filter(m => m.group === material.group).map(m => m.density)) * DENSITY_RANGE_FACTOR;
const stageXml = (cg: number) => cdx('', '<SustainerLaunchWt>2</SustainerLaunchWt><SustainerCG>' + cg * 39.37 + '</SustainerCG>');
const cases: BoundaryCase[] = [
  { id: 'C01', run: (u,d) => screenEntry({ ...MOTOR_DB[0]!, totalWeightG: 100, propWeightG: 100 + d * 1000 },u) ?? '' },
  { id: 'C02', run: (u,d) => caught(() => parseMotorFile('test.eng', 'Test 24 70 P ' + (0.1+d) + ' 0.1 Test\n0 0\n1 1\n2 0', [], u)) },
  { id: 'C03', run: (u,d) => caught(() => samplesToMotorSpec({ ...MOTOR_DB[0]!, totalWeightG: 100, propWeightG: 100+d*1000 }, [{time:0,thrust:0},{time:1,thrust:1}],0,undefined,u)) },
  { id: 'C04', run: (u,d) => preflightAudit({components:[{type:'parachute',id:'p',surfaceMaterialName:material.name,surfaceDensity:densityMax+d}]},{},[],u).findings.find(f=>f.kind==='material-density')?.reason ?? '', indices:[0,2] },
  { id: 'C05', run: (u,d) => treeProblems({components:[{type:'bodytube', length:1000+d}]},u).join(' ') },
  { id: 'C06', run: (u,d) => { const p=planAxialSplit(0.1,(0.192+d)/2,{x:0.208,y:0.208,z:0.208},0,u); return p.reason.includes('usable bed')?p.reason:''; } },
  { id: 'C07', run: (u,d) => planAxialSplit(0.4,0.02,{x:0.208,y:0.208,z:0.208,spigot:0.2+d,lean:false},0,u).reason, at:'equal-refusal' },
  { id: 'C08', run: (u,d) => { const p=planAxialSplit(0.2+d,0.02,{x:0.208,y:0.208,z:0.208,spigot:0.01,lean:false},0,u);return p.fits?'':p.reason; } },
  { id: 'C09', run: (u,d) => {const n:ComponentNode={type:'centeringring',id:'r',outerRadius:0.02025+d,length:0.01}; return ringFitFor({components:[{type:'bodytube',id:'b',length:1,outerRadius:0.021,thickness:0.001,children:[n]}]},n,{outside:true,inside:false},u).notes[0]??'';} },
  { id: 'C10', run: (u,d) => {const f=JSON.parse(readFixture('open-meteo/forecast-blackrock-1190m.json')); return caught(()=>parseForecast({...f,elevation:1190.5+d},[1190],u));} },
  { id: 'C11', run: (u,d) => { const xml='<RASAeroDocument><RocketDesign><BodyTube><Length>30</Length><Diameter>3</Diameter></BodyTube><Booster><Length>15</Length><Diameter>3</Diameter><InsideDiameter>3</InsideDiameter><ShoulderLength>2</ShoulderLength><Location>'+ (d?30.0101:30) +'</Location></Booster></RocketDesign></RASAeroDocument>'; return importCdx1(xml,{units:u}).notes.find(n=>n.includes('starts at'))??'';} },
  { id: 'C12', run: (u,d) => {const xml=readFixture('Complex.Two-Stage.CDX1').replace(/<Booster1LaunchWt>[^<]+</,'<Booster1LaunchWt>'+ (4.06-d) +'<');return importCdx1(xml,{units:u}).notes.find(n=>n.includes('LESS than'))?.match(/Its <Booster1LaunchWt> (.+?) stated for the stack above it/)?.[1]??'';}, sign:-1 },
  { id: 'C13', run: (u,d) => importCdx1(stageXml(20/39.37+d),{units:u}).notes.find(n=>n.includes('outside the stage'))?.split('works out to ')[1]??'' },
  { id: 'C14', run: (u,d) => reconcileIncludedMotor(marked(0.2,1),'mount',{...motor,launchMassKg:1+d},statedWeightTextFor(u))!.note!, sign:-1, at:'equal-refusal' },
  { id: 'C15', run: (u,d) => reconcileIncludedMotor(marked((0.508+d+0.408)/2),'mount',motor,statedWeightTextFor(u))!.note?.split('stage’s own CG ')[1]??'' },
  { id: 'C16', run: (u,d) => d ? fieldNoticeText('temperatureC',60+d,u,'auto',false,60):'' },
  { id: 'C17', run: scale },
  { id: 'C18', run: buttons, sign:-1, indices:[0,2] },
  { id: 'C19', run: (u,d) => groundWindAdvice(SURFACE_WIND_LIMIT_MS+d,u)??'' },
  { id: 'C20', run: (u,d) => {const f=flight(); f.series.mach=[(10+d)/100];f.series.Vs=[100];f.series.time=[0];return flightLimitAdvice(f,{maxAirspeedMs:10},'Test',undefined,u)[0]?.text??'';} },
  { id: 'C21', run: (u,d) => {const f=flight();f.summary.maxAltitude=100-d;return flightLimitAdvice(f,{armingAltitudeM:100},'Test',undefined,u)[0]?.text??'';},sign:-1,at:'inclusive' },
  ...(['rod','drogue','opening','fallback-opening','landing','booster-landing','booster-opening'] as const).map((part,i)=>({id:'C'+(22+i),run:(u:UnitSelection,d:number)=>report(u,part,d),sign:part==='rod'?-1:1,
    ...(part.includes('opening') ? { at:'inclusive' as const } : {}) })),
  { id:'C29',run:(u,d)=>importOrk(ork('<atmosphere model="extendedisa"><basetemperature>'+(333.15+d)+'</basetemperature></atmosphere>'),{units:u}).notes.find(n=>n.includes('outside the'))??'' },
  { id:'C30',run:(u,d)=>importOrk(ork('<atmosphere model="extendedisa"><basepressure>'+(110000+d*100)+'</basepressure></atmosphere>'),{units:u}).notes.find(n=>n.includes('outside the'))??'' },
  { id:'C31',run:(u,d)=>importCdx1(cdx('<Temperature>'+(140+d*1.8)+'</Temperature>'),{units:u}).notes.find(n=>n.includes('outside the'))??'' },
  { id:'C32',run:(u,d)=>importCdx1(cdx('<Pressure>'+((1100+d)/33.8639)+'</Pressure>'),{units:u}).notes.find(n=>n.includes('outside the'))??'' },
  { id:'C33',run:(u,d)=>importOrk(ork('<launchrodlength>'+(-d)+'</launchrodlength>'),{units:u}).notes.find(n=>n.includes('accepts'))??'',sign:-1 },
  // C34/C35 rings state no bore, so the mount supplies it: a stated zero
  // inner radius is a solid disc, which has no bore to refuse.
  { id:'C34',run:(u,d)=>{const offer=printOffer({type:'centeringring',length:0.01,outerRadius:0.025},{mountOuterRadius:0.025+d},null,'Printer',u);return offer.note?.split('motor mount ')[1]??'';},at:'equal-refusal' },
  { id:'C35',run:(u,d)=>{const text=componentDxf({type:'centeringring',length:0.01,outerRadius:0.025},{mountOuterRadius:0.025+d},'Boundary',dxfUnitFor(u.length))!.text;return text.split('\n').find(n=>n.includes('does not fit'))??'';},single:true },
  { id:'C36',run:async(u,d)=>rendered(u,async host=>{
    const run=buildSimRun({result:flight(),info,motor:testMotor().spec,launch:DEFAULT_CONDITIONS,rocketName:'Boundary',execMs:1,units:u});
    run.railProfile={segments:[[0,15-d,0,1]],railM:2,offsetM:0,allowance:false,thrustEnded:false};
    const root=createRoot(host);
    let text='';
    try{
      act(()=>root.render(createElement(PrefsProvider,null,createElement(SimRunDetails,{run}))));
      act(()=>[...host.querySelectorAll('button')].find(b=>b.textContent?.includes('Show all details'))!.click());
      text=[...host.querySelectorAll('tr')].find(r=>r.cells[0]?.textContent==='Rail needed')!.cells[1]!.textContent!;
    }finally{act(()=>root.unmount());}
    host.textContent=text;
  }),single:true,at:'inclusive' },
  { id:'C37',run:(u,d)=>{
    const tree:RocketTree={components:[{type:'stage',id:'s',nozzleExitDiameter:0.029+5e-5+d,children:[{type:'innertube',id:'m',length:0.1}]}]};
    const w=nozzleOversize(tree,[['m',testMotor()]])[0];
    return w?nozzleOversizeText(w,m=>noticeQuantity('motorDimensions',m,u)):'';
  }},
  { id:'C38',run:(u,d)=>{
    if(!d)return '';
    const w=formatWarning({key:'HighSpeedDeployment',message:'',quantity:{kind:'velocity',value:20+d},sources:[]},u);
    return w.label.split('fixed ')[1]!.split(' — ')[0]+'; '+w.detail;
  },sign:-1},
  { id:'C39',run:(u,d)=>{
    const notes:string[]=[];
    parseRse('<engine-database><engine-list><engine code="Boundary" mfg="Test" dia="29" len="120" initWt="100" propWt="50" delays="5" auto-calc-mass="0"><data>'
      +'<eng-data t="0" f="0" m="'+(101+d*1000)+'"/><eng-data t="0.5" f="60" m="40"/><eng-data t="1" f="0" m="20"/>'
      +'</data></engine></engine-list></engine-database>',notes,u);
    return notes.find(n=>n.includes('neither its loaded mass'))??'';
  }},
  { id:'C40',run:(u,d)=>planAxialSplit(0.2-d,0.02,{x:0.208,y:0.208,z:0.208},0,u).reason,at:'inclusive',sign:-1},
  { id:'C41',run:(u,d)=>[
    ...([['launchrodangle',30,'Rod angle'],['launchlatitude',90,'Latitude'],['launchlongitude',180,'Longitude']] as const).map(([tag,bound,field])=>
      importOrk(ork('<'+tag+'>'+(bound+d/100)+'</'+tag+'>'),{units:u}).notes.find(n=>n.includes(field+' field'))??''),
    ...([14400+d,1-d/1000]).map(limit=>importOrk(ork('<maxtime>'+limit+'</maxtime>'),{units:u})
      .notes.find(n=>n.includes('Maximum flight time field'))??''),
    importCdx1(cdx('<RodAngle>'+(30+d/100)+'</RodAngle>'),{units:u}).notes.find(n=>n.includes('Rod angle field'))??'',
  ].filter(Boolean).join(' || ')},
  { id:'C42',run:(_u,d)=>{const p=parseCoordinates(String(90+d)+' 0');return p&&!p.ok?p.error:'';}},
  { id:'C43',run:(u,d)=>importOrk(ork('<timestep>'+(0.01-d/10000)+'</timestep>'),{units:u}).notes.find(n=>n.includes('below the'))??'',sign:-1},
  { id:'C44',run:(u,d)=>importOrk(ork('<timestep>'+(0.05-d/100)+'</timestep>'),{units:u}).notes.find(n=>n.includes('The browser’s Time step is set'))??'',sign:-1},
  { id:'C45',run:(u,d)=>{
    const imported={name:'Boundary',tree:{components:[]},notes:[],motors:{},sourceFormat:'ork' as const};
    const ctx={launch:{...DEFAULT_CONDITIONS,timeStepS:0.05-d/100},text:statedWeightTextFor(u)};
    const p=planImport({...imported,launch:{timeStepS:0.05}},{working:{},configs:{}},ctx);
    const q=planImport(imported,{working:{},configs:{}},ctx);
    const restored=d?designNotices({error:null,buildFailed:false,motorFailures:[],tree:{components:[]},assigned:[],
      restoredByOlderBuild:false,timeStepMigrated:true,timeStepMigratedFrom:0.05-d/100,padMassNote:null,fileNote:null,
      runsCapped:{evicted:0,unsaved:0},lengthText:m=>String(m)},
      {simError:()=>{},staleSession:()=>{},timeStep:()=>{},padMassNote:()=>{},fileNote:()=>{},runsCapped:()=>{}})[0]!.text:'';
    return [p.note.text.includes('simulation time step') ? p.note.text : '',q.note.text.includes('simulation time step') ? q.note.text : '',restored].filter(Boolean).join(' || ');
  }},
  { id:'C46',run:async(_u,d)=>{
    // Call the module Worker directly. No Wrangler, server or network listener.
    // The keyed Worker (go-live gate): the real key check, a test-only key.
    const {authenticatedWorker:worker}=await import('../../../api/src/auth.testSupport.js');
    const {unzipSync,strFromU8,zipSync,strToU8}=await import('fflate');
    const bytes=new Uint8Array(readFileSync(new NodeURL('./__fixtures__/reference.ork',import.meta.url)));
    const xml=strFromU8(unzipSync(bytes)['rocket.ork']!).replace('creator="OpenRocket 24.12"','creator="MMRocket Sim"')
      .replace('<simulations>','<simulations><simulation status="notsimulated"><name>Step test</name><conditions><configid>b61d1bfe-9ef0-4607-9756-382bf2bab907</configid><timestep>'+(0.05-d/100)+'</timestep></conditions></simulation>');
    try {
      const response=await worker.fetch(new Request('https://local/experimental/fly?filename=boundary.ork',
        {method:'POST',body:zipSync({'rocket.ork':strToU8(xml)})}),{}, {waitUntil:()=>{}});
      const data=await response.json() as {notes:{api:string[]}};
      expect(response.status).toBe(200);
      return data.notes.api[0]??'';
    } finally {
      const {jsXmlParser}=await import('./xmlParseJs.js');
      setXmlParser(process.env['VITEST_XML_PARSER']==='js'?jsXmlParser:null);
    }
  }},
  { id:'C47',run:(u,d)=>{
    const first=reconcileIncludedMotor(marked(0.4),'mount',motor,statedWeightTextFor(u))!;
    return reconcileIncludedMotor(first.tree,'mount',{...motor,launchMassKg:1+d*10},statedWeightTextFor(u))?.note??'';
  }},
  { id:'C48',run:(_u,d)=>[1.05+d,0.95-d].map(factor=>impulseNote({designation:'Boundary',totImpulseNs:0.32},
    [{time:0,thrust:0},{time:1,thrust:0.32*factor},{time:2,thrust:0}])??'').filter(Boolean).join(' || ')},
];
export const comparisonProducerIds = cases.map(c=>c.id);
it('does not hide a nonfinite impulse integral as threshold roundoff', () => {
  expect(impulseNote({designation:'Overflow',totImpulseNs:1},
    [{time:0,thrust:Number.MAX_VALUE},{time:2,thrust:Number.MAX_VALUE}])).not.toBeNull();
});
// J23-N/L7: automatic exits add no comparison-bearing copy. Motor links drop
// the two duplicate fit sentences and their dimension formatter (3 producers).
// motorFitWarnings remains the shared source; its boundary and real-build
// regressions in motorLinkOpen.test preserve the warnings. No threshold changes.
// The retained strip warnings keep their existing thresholds and tolerances.
// J23-N r2: simReport 52 -> 51 removes the positional word "under" when
// replacing "Clear the nozzle" with explicit zero/OFF versus blank/automatic
// guidance. This is static control advice, not a measured comparison. The
// pressure-thrust report test covers both instructions and no invented total.
// J23N r3: rasaeroFile 276 -> 278 adds the two flight/Design XML-presence
// selectors needed to distinguish stated zero (OFF) from an absent automatic
// field. Scope exemption: format syntax, no changed numerical threshold.
// Synthetic import cases cover absent/zero/positive and fallback precedence.
// J23N r4: rasaeroFile 278 -> 277 removes "under" from the stale clear-to-OFF
// instruction. Scope exemption: static control advice; MESOS import-note test
// now checks explicit 0 and blank/automatic guidance. No threshold changed.
// W1B r2: BatchSimulate 24 -> 23 removes "outside" from mount-picker guidance.
// The rendered omission test verifies the picker copy. The change concerns
// which mounts are included in the sweep.
// Dec21:S3d-2 / Dec21:S3d-b5 apply the existing one-degree tolerance to tube positions
// from any anchor tube. batchTargets.test covers the limit in every
// tree order. Dec21:S7a-b2 compares the saved ignition and touchdown times for
// a loadout label. Dec21:S3a-7 compares installed and per-cluster motor counts
// for the export label. The census counts and flight tolerances stay fixed.
// W2K S7b-b2: RecoverySizingPanel 17 -> 18 adds the higher-chute apogee
// disclosure. recoverySizing.test covers unknown, below, equal and above the trigger.
it('requires inventory review and a boundary case or scope exemption for new producers', () => {
  expect(comparisonProducerIds).toEqual(Array.from({length:48},(_,i)=>'C'+String(i+1).padStart(2,'0')));
  expect({
    app: comparisonCensus(fileURLToPath(new NodeURL('../', import.meta.url))),
    api: comparisonCensus(fileURLToPath(new NodeURL('../../../api/src/', import.meta.url))),
  }).toEqual({ ...reviewedCensus, app: { ...reviewedCensus.app,
    // Dec26 audit E1: the pad caution's pressure-thrust wording follows the
    // atmosphere model (LaunchPanel 28 -> 29). PropertyPanel 115 -> 117 adds
    // the existing reference area to two drag readouts. runSummaryColumns
    // 3 -> 5 converts and formats the saved load in bar or atm. These are
    // model-specific copy and display conversions with no new flight limits.
    // S7f-b8 replaces the bar/atm unit gate with a small-value boundary for every unit.
    // runSummaryColumns.test keeps the ordinary pressure ladder and covers both angle units.
    'services/runSummaryColumns.ts': 4,
    // Real flight reports compare recorded readings and shared coast bins without
    // assigning flight verdicts. Blue Raven tests cover paired traces, clock offsets and
    // optional file limits. The coast tests cover tilt and force qualification and bin
    // uncertainty. RealFlights.test covers the display thresholds, including SI rounding.
    'components/RealFlightForm.tsx': 4,
    'components/RealFlightResult.tsx': 7,
    'services/flightLog/blueRaven.ts': 8,
    'services/flightLog/coastReduction.ts': 8,
    'services/realFlightComparison.ts': 1,
    'services/realFlightLog.ts': 3,
    // The store compares the current record with the edit's original snapshot. realFlights.test covers stale edits.
    'services/realFlightStore.ts': 2,
    'services/realFlights.ts': 1,
    // RECOVERY-CHARGES-1: the charge calculator's warnings use the BP Calculator's own limits, and
    // chargeCalculator.test covers both sides of each. The component's comparisons are field hints, step sizes and labels; its test covers
    // a design value over the limit, a typed one that differs, and a part heavier than the rocket.
    'services/chargeCalculator.ts': 10,
    'components/ChargeCalculator.tsx': 13,
    // RECOVERY-CHARGES-1: chargeBay's are positions and advice, no threshold a flight is judged by. chargeBay.test
    // covers both sides of each: outside the tube, outside the free span, inside a coupler, past a joint, a motor
    // longer than its tube.
    'services/chargeBay.ts': 6,
    // Dec21:S3c-b12 marks incomplete comparisons as recorded samples. No new flight threshold.
    'components/DesktopPredictions.tsx': reviewedCensus.app['components/DesktopPredictions.tsx'] + 1,
    // Dec21:S3c-1 checks the stored export layout against the recipe at open. Preference identity only.
    'components/FlightExportLayoutDialog.tsx': reviewedCensus.app['components/FlightExportLayoutDialog.tsx'] + 1,
    // Dec21:S3c-9 removes the ceiling disclosure comparison. NumField uses its existing bound checks.
    // Dec21:S11-b1 retains the zero-entry fallback for older workers. No physical comparison.
    'services/precacheGuard.ts': 1,
    // S3a-4: batchMountDisclosure picks one of two pieces of advice about rings. No flight threshold; batchTargets.test
    // covers both.
    'services/batchMountDisclosure.ts': 2,
    // Dec21:S1e-3: "catalogue changed" gives retry advice for a publication swap.
    // It compares no physical quantity. Covered in thrustcurve.snapshotCurves.test.ts.
    // Row 227 compares listed totals, file impulse and propellant loading before scaling.
    // curveImpulsePolicy.test and digestPick.test cover the decision and its boundaries.
    'services/thrustcurve.ts': 19,
    // Dec21:S1c-b9 distinguishes an empty comment body from malformed trailing hyphens.
    // designPartLimit.test covers both parsers and both cases. No part threshold changed.
    'services/foreignPartPrecount.ts': reviewedCensus.app['services/foreignPartPrecount.ts'] + 1,
    // N077 r3b adds display copy and fold counts, with no physical comparisons.
    'components/NotesBlock.tsx': 2,
    'components/WarningNotes.tsx': 2,
    // N077 r3a scope exemption: producer IDs, labels, comparison keys and the
    // additional IDs in batchSweep/simReport carry existing wording and thresholds.
    'services/flightAdvisories.ts': reviewedCensus.app['services/flightAdvisories.ts'] + 4 + 1,
    // N077 r3c: +3, a type name and the counts "unchanged danger(s)" in the after-launch sentence; noteArrangement.test covers them.
    'services/noteArrangement.ts': 1 + 3,
    'services/noteTypes.ts': 21,
    // Dec21:S7c-b3 asks which faces of a standing piece stick out past the 45° line, by more than a nozzle line
    // (0.5 mm), and which end leaves the fewest. printPack.test covers 45° itself, 48° over 2 mm and over 30 mm,
    // a 0.4 mm step, ceilings under and over 5 mm (flat) and 20 mm (closing at a slope), a foot under half the
    // other end's, and walls inside and outside. Print advice only: no flight limit.
    // Dec21:S4b-b4 locates the outer shoulder step. printPack.test covers leaned parts with and without the ledge.
    'services/printPack.ts': 19,
    // STAB-2 r4 reports the sampled range, bracket and missing CP outcomes.
    // windAngleReserve.test covers the angle boundaries and both units, and
    // App.print.test checks the selected unit in the reserve line.
    // Dec21:BX-5 adds a Hybrid model selection and an already measured two-point
    // comparison in help. Dec21:S7a-10 reuses the existing range at restore.
    'services/windAngleReserve.ts': 13,
    // N077 r2c uses one limit formatter, moves the disclosures into simReport,
    // and gives corrupt records and waived Batch checks explicit wording.
    // safetyLimits, SimResults and BatchSimulate.sweep cover the changed boundaries.
    // Dec21:S7f-5 moves Launch's rod-exit comparison into a shared predicate.
    // batchCriteria.test covers the residue boundary and the matching warning waiver.
    'services/safetyLimits.ts': 18, // safetyLimits.test covers either sign when rounding would display zero.
    // N077 r2f: mixed-band formatting and wording for tiny bounds. Tests cover both unit systems and sizing; thresholds did not change.
    'services/simWarnings.ts': reviewedCensus.app['services/simWarnings.ts'] + 1 + 4 + 1,
    // Dec21:S7b-b3 renders the companion-only rate in the header and band when present.
    'components/RecoverySizingPanel.tsx': reviewedCensus.app['components/RecoverySizingPanel.tsx'] + 1 + 3 + 2,
    // Dec21:S7b-b2 checks the stated outside diameter. The catalogue and packing tests cover the estimated bore and outside limit.
    'services/recoverySizing.ts': reviewedCensus.app['services/recoverySizing.ts'] + 1,
    // DLY validates a persisted policy marker and its delay constraint before replay.
    // flightRunner tests cover both recorded legacy delays and catalogue limits.
    'services/autoDelaySolver.ts': reviewedCensus.app['services/autoDelaySolver.ts'] + 1,
    // W4H S3c-16 converts the existing schema floor to display units.
    // ConfigPartEditors.test covers the retained negative values and the ceiling.
    'components/ConfigPartEditors.tsx': reviewedCensus.app['components/ConfigPartEditors.tsx'] + 1,
    // W4H S2-b5 shares the generic CSV hint across panels and comparisons,
    // removing a duplicate "above". The diagnostic tests pin the derived-series
    // disclosures. Plot calculations and export columns are the same.
    // Round-2 decision 17 (14 Dec): a canted design's roll-rate charts carry "Rough estimate for canted
    // fins" in the title and one sentence in the diagnostics explanation. Scope exemption: a copy gate on
    // nonzero fin cant (hasRollForcing) and a chart-key membership test, no measurement threshold.
    // flightChartModel.test and FlightCharts.diagnostics.test cover canted, uncanted and other charts.
    // C12 (v0.247): the pitch damping explanation names Classic's term and the other models' term
    // ("Under Classic Extended Barrowman ..."). Scope exemption: static help text, no threshold or
    // comparison of values; FlightCharts.diagnostics.test pins both sentences.
    'components/FlightCharts.tsx': reviewedCensus.app['components/FlightCharts.tsx'] - 1 + 1,
    // Tier 0 row 230: the canted-fin sentence no longer says "checked against" (only one fin shape has a measured roll
    // rate), so flightChartModel is back at the reviewed count. Same copy gate, same charts, no threshold.
    // Dec21:S2-8 shows the existing canted-fin qualification on custom charts.
    // FlightCharts.diagnostics tests roll rate on each axis. No flight threshold changes.
    'components/ComparisonChart.tsx': reviewedCensus.app['components/ComparisonChart.tsx'] + 1,
    // W3A S2-1 asks again when the outgoing design has "changed". This is
    // an edit check, with no measurement threshold. App.save covers it.
    // W3-r9 moves the late edit's replacement wording to the shared dialog.
    // This edit check still uses no measurement threshold.
    // 193(b) adds the Mach 2 boundary to the classic-model alert (App) and the CP chart hint
    // (DragPanel). simReport.threshold covers peaks 2.00 and 2.01 for both stamps; App.liveRegions
    // and DragPanel tests cover the two surfaces. The flight and its numbers are unchanged.
    // Round 2 shares the measured Mach 2 comparison with the flight report.
    // Dec21:S2-1 r2: the export can say the design changed during readiness.
    // This compares document identity and adds no measurement threshold.
    // Dec21:V257-2 and V259-1 report replaced-document exports and changes during Save, then open. Identity checks only.
    // OR2611-EXIT-1 formats the rejected file exit in the selected motor units. App.nozzle exercises the caution.
    // E2: move the oversized share fragment receipt into shareLink. No flight threshold.
    'App.tsx': reviewedCensus.app['App.tsx'] - 2 + 1 - 1 + 1 + 1 + 1 + 3 - 1, // Real flight replay status and saved-reading copy.
    'components/DragPanel.tsx': reviewedCensus.app['components/DragPanel.tsx'] + 1,
    'components/DesignConfirms.tsx': reviewedCensus.app['components/DesignConfirms.tsx'] + 1,
    // S7d-2 displays the existing altitude comparison on Fly. App.weather
    // covers retained air after a second Apply without adding a threshold.
    'components/FlyScreen.tsx': reviewedCensus.app['components/FlyScreen.tsx'] + 1,
    // W3D: the changed-altitude prompt invalidates a weather review for a
    // different request altitude. WeatherDialog.test covers a response
    // arriving after the change. There is no new tolerance or threshold.
    'components/WeatherDialog.tsx': reviewedCensus.app['components/WeatherDialog.tsx'] + 1,
    // W4J S3b-15 / S3b-g6 format the recorded vent diameter for display, with
    // metric and inch fixtures in SimResults.test. There is no new threshold.
    // STAB1 consolidates stability comparisons and draws the shared verdict.
    // SimResults and stabilityWording tests cover the displayed states.
    // 193(b) adds the Mach 2 suffix to the report title hint; SimResults.test covers 2.00 and above.
    // U1 names the measured apogee sensitivity in the unweighed line. The
    // temperature help compares times of day. Neither adds a physical test.
    // SimResults and flyBuiltDesign tests cover both weighing disclosures.
    // Dec21:S7b-10 also treats roundoff around calm as zero for the full-profile field.
    'components/LaunchPanel.tsx': reviewedCensus.app['components/LaunchPanel.tsx'] + 2 + 1,
    // Dec21:S7a-b10 moves the vent comparisons to runDisplay. Dec21:S13a-13-2 displays the recorded ratio without recomputing the verdict.
    'components/SimResults.tsx': reviewedCensus.app['components/SimResults.tsx'] - 2 + 1 + 1 + 1 + 7 + 8 - 2 + 1,
    // The appended barometric cell converts to the selected altitude unit.
    // simStore tests cover a recorded zero and an unavailable measurement.
    // STAB-2 checks the saved display data in simStore.batchColumns.test.
    'services/simStore.ts': reviewedCensus.app['services/simStore.ts'] + 2 + 2, // Shared rail header removes one guard.
    'components/StatTiles.tsx': reviewedCensus.app['components/StatTiles.tsx'] - 4,
    // W4J S3c-8 counts four CSS child selectors, with no physical comparison.
    // useDialog.test and BatchSimulate.sweep.test cover the focus boundaries.
    'components/useDialog.ts': 4,
    // W2O O2 replaces the old "Save location changed" fragment with the shared
    // filename receipt. FlightDataBundleDialog.test covers the local status.
    // Dec21:S3c-4 also counts the display conversion, its error ID and range copy.
    // The bundle tests cover overflow and recovery for altitude, velocity and mass.
    'components/FlightDataBundleDialog.tsx': reviewedCensus.app['components/FlightDataBundleDialog.tsx'] - 1 + 4 + 1
      + 1, // Real flight prefill uses the selected unit. Row 228: a sentence that results of the 45-degree copy can differ; no threshold.
    // W2A S3c-g1 applies the existing dimension limit at the motor-length editor.
    // MotorLengthField.test covers oversized metric, imperial and exponent input.
    'components/MotorLengthField.tsx': reviewedCensus.app['components/MotorLengthField.tsx'] + 1,
    // W4N S13a-11-6 names both signs of the existing pressure correction.
    // NozzleField.test covers the mismatch copy. The reference pressure is unchanged.
    // Dec21:S10a-b1 displays the case change already checked by nozzleDb.test.
    // Dec21:S13a-17-1 counts a mixed-loadout disclosure and keeps the existing just-cleared wording.
    // Both branches describe lookup evidence without changing a flight threshold.
    'components/NozzleField.tsx': reviewedCensus.app['components/NozzleField.tsx'] + 2 + 1, // Dec26:S3d-2: the spinner starts from the exact automatic exit.
    // Dec26:S3d-b5, S3d-b4: the spinners start from the exact computed values; Dec26:S7b-b8 names the models a nozzle warning applies to.
    'components/MeasuredMassBox.tsx': reviewedCensus.app['components/MeasuredMassBox.tsx'] + 2,
    // S7b-b8 adds one sentence that qualifies the correction for the model Auto uses. nozzleCheck.test covers the copy.
    'services/nozzleCheck.ts': reviewedCensus.app['services/nozzleCheck.ts'] + 2,
    // Dec21:S3d-b1 compares choice counts to disambiguate labels; OpenMotorDialog.test covers tied figures.
    'components/OpenMotorDialog.tsx': reviewedCensus.app['components/OpenMotorDialog.tsx'] + 3,
    // W3E bounds preference inputs, with stored and typed regressions in
    // flightAdvisories, printers and PreferencesDialog. Recovery adds limit
    // status text and a part-limit note lookup, neither with a new numeric threshold.
    // Dec21:S4b-11 formats the current bed margin and both clearance examples.
    // PreferencesDialog.test covers the saved bed margin and the imperial examples.
    'components/PreferencesDialog.tsx': reviewedCensus.app['components/PreferencesDialog.tsx'] + 1 + 3 + 3,
    // Dec21:S3c-3/S3c-4 formats drafts without changing the SI value saved by either dialog.
    'prefs/unitDraft.ts': 1,
    'services/autosaveBackup.ts': 2,
    // W4M S7c-5 compares CSV cell counts before mapping. The mixed-width
    // regression keeps a shorter row and rejects both overflowing records.
    'services/presets.ts': reviewedCensus.app['services/presets.ts'] + 1 + 3 - 2, // Dec26:S10b-b1 uses one refusal for every tube part (presets.test covers equal and inverted bores). Dec21:S7c-b8 checks the representable packed sizes before and after fitting.
    // W3E S11-5 rewrites the check tooltip to describe the automatic cooldown.
    // MotorBrowser.test checks both waits and the immediate manual check.
    // W4-r30 adds two CSS class literals containing "range". MotorBrowser.test
    // covers their layout wrappers. The filter bounds use the same thresholds.
    // Dec21:S3a-b2 and Dec21:S3a-12 show bore refusal and the applicable delay cap in MotorBrowser.test.
    'components/MotorBrowser.tsx': reviewedCensus.app['components/MotorBrowser.tsx'] + 3,
    // W3C S3b-b1 enforces the existing mount bore limit at the Scale writer.
    // scaleRocket.test covers rejected and accepted calls without the dialog.
    // Dec21:S13b-g1 checks the actual motor width against scaled outside diameter for assumed bores.
    // Dec21:S13b-g2 compares stored roughness with the scaled bore limit, including inherited walls.
    'tree/scaleRocket.ts': reviewedCensus.app['tree/scaleRocket.ts'] + 1 + 2 + 1 - 1, // Dec26:S4a-b7: one landing-speed sentence fewer.
    // Dec26:S3a-2 refuses a drawing buffer smaller than asked for (Rocket3D.export.test covers equal and smaller).
    'components/Rocket3D.tsx': reviewedCensus.app['components/Rocket3D.tsx'] + 1,
    'components/TreeSchematic.tsx': reviewedCensus.app['components/TreeSchematic.tsx'] - 1, // Dec26:S3a-b11: caliper help without a comparison word.
    // W2O removed a duplicate message (-1). W3C S3c-b4 adds the refresh checks
    // (+2) and checks the revision, time and byte count in the Recent read (+3).
    // RecentDesignsDialog and recentDesigns tests exercise those identity checks.
    'components/RecentDesignsDialog.tsx': reviewedCensus.app['components/RecentDesignsDialog.tsx'] + 1,
    'services/recentDesigns.ts': reviewedCensus.app['services/recentDesigns.ts'] + 3,
    'components/ScreenModeSwitch.tsx': 1,
    // W2C compares the built launch mass to the scale reading, rejects
    // nonpositive catalogue thrust, and distinguishes equal from oversized
    // ring bores. MotorPadMass, catalogueOverlay and dxfExport pin the cases.
    'components/MotorPadMass.tsx': reviewedCensus.app['components/MotorPadMass.tsx'] + 1 + 2, // Dec26:S3d-b4, S3c-b8
    // W4K S7d-b7 applies the existing field comparisons to successive effective
    // catalogues for the receipt. The automatic and manual reversion tests cover it.
    'services/catalogueOverlay.ts': reviewedCensus.app['services/catalogueOverlay.ts'] + 2,
    'services/dxfExport.ts': reviewedCensus.app['services/dxfExport.ts'] + 1,
    // S8-b2 labels estimated bores and selects the narrowest measured target.
    // Motor-selection tests retain the existing measured diameter limit.
    // Dec21:S3a-10 compares the apogee bounds, and Dec21:S3a-4 compares counts of qualifying and lit mounts.
    // BatchSimulate.sweep.test covers equal apogee bounds and a delay that qualifies only on one mount.
    // It also names the window the results keep to while that edit is inverted: the user's own two bounds, formatted once
    // each, with no limit and no verdict. BatchSimulate.sweep.test pins the sentence.
    // Dec21:S3a-6 matches the categorical strings "under" and "static-margin-under" to avoid repeating the stability mark.
    // The verdict still uses the recorded classification. There is no new numeric comparison.
    // BX26-4 asks typedExitApplies which sentence the preview shows. BatchSimulate.sweep.test covers 0 and a positive exit.
    'components/BatchSimulate.tsx': reviewedCensus.app['components/BatchSimulate.tsx'] + 1 + 2 + 4 + 2 + 2 + 2 + 1,
    // Dec21:S3a-5 says which way apogee, rod-exit speed and the stability margin read when a stage still includes the
    // RASAero motor. batchSweep.test flies the four cases and checks each direction; no limit is compared.
    // ORK111-EXIT adds a mirror-arrangement refusal for a stated motor exit.
    // batchSweepMirror.test covers categorical eligibility without a numerical limit.
    'services/batchSweep.ts': reviewedCensus.app['services/batchSweep.ts'] + 5 + 1,
    // Dec21:S3a-b3 removed the "flying it under" phrase from the assignment caution.
    'services/statedLaunchWeight.ts': reviewedCensus.app['services/statedLaunchWeight.ts'] - 1,
    // W3-r20 certifies the generated segment height and explains which fit constraint blocked a split.
    // splitSolid.test covers the piece cap, joint height and the shoulder cut window.
    'tree/splitSolid.ts': reviewedCensus.app['tree/splitSolid.ts'] + 1,
    // S6-3: "over HTTPS" is connection guidance, not a measured comparison.
    // browserSupport.test covers insecure HTTP versus missing APIs on secure origins.
    'services/browserSupport.ts': 1,
    // E2: two share-size receipts and their preserved diagnostic text refer to existing file limits. shareLink.test exercises both refusals.
    'services/shareLink.ts': reviewedCensus.app['services/shareLink.ts'] + 1 + 3,
    // S8-b3: the import receipt now names the Time step setting. C43–C46
    // cover the same bounds and precision without changing either floor.
    // W4-r21(c) follows the .ork reader's positive-weighing rule. The Open
    // planner test covers zero, a negative value and non-finite values.
    // Dec21:BX-22 moved the guide comparison to statedGuides.
    // v0.257 integration: one text comparison that leaves the app's places out for an API caller. No figure is compared.
    // Dec21:S1e-g2: the caution on an unsold delay is said only while 0 s flies. importApply.test covers 0 s and an edited delay.
    // Dec21:V259-2 adds headless wording replacements. The added matches are control names and prose, not thresholds.
    // S1b-8 and S1b-g9 carry a guide-record caution and reword a field label for the API.
    // rocksimFile.m3c.test exercises the switch and headless receipts without a changed flight threshold.
    'services/importApply.ts': reviewedCensus.app['services/importApply.ts'] + 2 + 9 + 19 + 2,
    // W3A S2-9 removes "exceeded" from the Auto-selected model label.
    // The flight threshold is unchanged. aeroChoice and orkAero cover the label.
    // W4N S13a-11-6 also recognizes old one-sided pressure copy for display.
    // simReport.test compares the stored wording with a fresh report.
    // STAB1 adds a length-aware floor. simReport.test covers invalid lengths
    // and the exact floor, one-caliber and three-caliber boundaries.
    // Round 2 covers the separation sample boundary and the precision of
    // the warning and caution copy in simReport.test and buildDesign.test.
    // 193(b) adds the Mach 2 margin note: the strict Mach 2 peak, the Mach 2 sample window, the
    // report floor and the tumble Mach (simReport.threshold covers each boundary).
    // Round 2 adds a counted literal for the measured Mach 2 ranges without adding a threshold.
    // K1 adds three noticeNumber calls that print the kernel's nozzle impulses (pressure thrust in N·s
    // and percent, base relief in N·s). Scope exemption: display formatting, no comparison or threshold.
    // simReport.test covers the line and its gates (terms not evaluated, each switch off, both off).
    // Round-2 decision 8 (14 Dec): the Mach 2 evidence gains one model-specific sentence per variant (Kbf more margin
    // than measured on the fifth rocket; Classic within 0.4 caliber), each with a measured comparison and no
    // threshold. simReport.threshold covers both variants.
    // N077 r2h: a measurement shown as <0.001 is never printed as above or below a bound (one guard, two comparisons);
    // the opening note's ground speed takes the airspeed's precision beside a personal bound. No threshold moved;
    // simReport.test covers both, and both fail with the change reverted.
    // Dec21:M2E: report-only use of recorded touchdown and missed deployment.
    // simReport and SimResults exercise the evidence present and unavailable.
    // Row 203: + 1 says when an exit is no wider than its throat; words from the kernel's count, no measured pair.
    // Dec21:S7a-b3 checks the Mach and sound-speed basis. One shared opening
    // warning producer now handles both the main and detached branches.
    'services/simReport.ts': reviewedCensus.app['services/simReport.ts'] + 13 + 4 + 1 + 3 + 2 + 20 + 4 + 9 + 2 + 6 + 2 + 8 + 1 + 1 - 1,
    // W2E S7c-3: remove the receipt-only approximate-equality check. The floor
    // now uses the same strict comparison as the kernel path. laneJ5 verifies
    // the selected site's snapshot, kernel settings and both host receipts.
    'services/simulateFile.ts': reviewedCensus.app['services/simulateFile.ts'] - 1,
    // W2H S7c-6 reports skipped exact identities and stale deletes. The My
    // parts picker tests cover the restore and link choices by identity.
    // W4R S10b-1 compares catalogue sizes at the description's rounding
    // precision. Round r3 shares the caution with PropertyPanel and removes
    // the picker's separate described-diameter presence check. PresetPicker.test
    // checks both figures, and PropertyPanel.catalogue.test checks the linked action.
    // Dec21:S3d-b6 adds a stale My part notice. PresetPicker.myParts tests its
    // storage check and second pick. The notice compares no measured value.
    'components/PresetPicker.tsx': reviewedCensus.app['components/PresetPicker.tsx'] + 6 + 1,
    // W2H S7b-b6 explains the existing Auto-place clearance in the tooltip.
    // W2O O6 inserts the shared motor-picker label between two existing
    // "instead" phrases. Each JSX fragment is counted separately. This is
    // control guidance without a numeric comparison (PropertyPanel.statedWeight).
    // W3H S4a-9 displays the flown waist on an unrepaired button and reports
    // coupled corrections in the chosen units. PropertyPanel.limits pins the
    // companion height adjustment when a user shortens a button.
    // W4I S5-12 uses noticeEqual for shoulder limit labels. PropertyPanel.oneShots
    // covers inch residue, omitted walls and distinct simulation and STL limits.
    // S3a-13 counts matching design option labels to show exact SI on collisions.
    // PropertyPanel.materials tests the same-name pair in both bulk selectors.
    // W4I post-cap: the STL clamp compares against MESH_CLAMP_TOLERANCE_M, not noticeEqual (one fewer).
    // U2c adds the bounded roughness field's shown range and its requested/flown notice.
    // App.surfaceFinish.test covers the absolute cap, the lug bore cap and zero.
    // Dec21:S3a-b3 tells a stage that keeps only a CG from one that keeps its weight (PropertyPanel.statedWeight).
    // Dec21:M5G retires the paired figure banner, counts enclosing drag copies
    // and tests the transition cap's clamped opening. PropertyPanel tests cover
    // one/two copies and walls below/above the radius. These are display gates.
    // Dec21:S4b-b1 names positive stock in the STL refusal. PropertyPanel.fabrication
    // covers the zero-stock hint and click outcome. Its existing print requirement stays fixed.
    // Dec21:S3a-g1 and S3a-b7 show a fallback only when the stored roughness or applicable density cannot fly.
    // v0.285: the canopy mark no longer says that the maker measures the Cd against the vented canopy: one word less, no comparison changed.
    'components/PropertyPanel.tsx': reviewedCensus.app['components/PropertyPanel.tsx'] + 15 + 6 - 1 + 2,
    // W4I S3b-g5 converts a spinner step to the preferred motor dimension.
    // ScaleDialog.test covers clicking and ArrowUp. Fit limits are unchanged.
    'components/ScaleDialog.tsx': reviewedCensus.app['components/ScaleDialog.tsx'] + 1 + 2 - 1, // Dec26:S4a-b7 removed one sentence; // Dec21:S13b-g1 renders the shared verdict and outside limit.
    'services/configSync.ts': 1, // Dec21:S13b-g1 chooses the units-formatted dimension from Scale's shared fit result.
    // W2H S7b-12 checks ordered on-guide travel and the clipped guide end.
    // W2-t shares the same noticeEqual call across both profile formats.
    // railNeeded.test covers invalid order, the clipped end and first-passage rebounds.
    'services/railNeeded.ts': reviewedCensus.app['services/railNeeded.ts'] + 1, // BatchSimulate.sweep.test covers equal and finer criterion labels.
    // W1C S7a-11: use each carrying branch's recorded time boundary to label
    // any later curve-based projection. The lone-burn test splits at the branch
    // end and the delayed-ignition test covers a completed landing. Thresholds
    // for the thrust warning itself retain their established values.
    'services/asymmetricThrust.ts': reviewedCensus.app['services/asymmetricThrust.ts'] + 2,
    // W1C print rows add an HTML row literal and label installed count scope
    // when mount records are unavailable. These are disclosure and markup
    // with no measured threshold. Batch print and export cases verify both.
    // STAB1 uses the shared verdict to color the printed design and launch margin.
    // designPrintReport.test exercises both caution lines with their recorded floors.
    // Dec21:S7c-3, Dec21:S7f-7 and Dec21:S13b-3 add parts-table and recorded-evidence wording with no measured threshold.
    // RECOVERY-CHARGES-1 hides an empty charge table and labels an unentered weight. The HTML adds comparison tokens too.
    'services/designPrintReport.ts': reviewedCensus.app['services/designPrintReport.ts'] + 6 + 3 + 1 + 5,
    // Dec21:S7d-g1 uses the credit flag to include GeoNames when the print names a searched place.
    // The print test compares both HTML variants with WeatherCredit.
    'components/WeatherCredit.tsx': 1,
    // Dec21:S7d-4 and Dec21:S7d-b3 share usable zone validation, replacing the metadata-only check.
    // openMeteo.test covers unsupported supplied, metadata and response zones.
    // Dec21:S11-1 counts input tokens and degree marks at the geocoding boundary.
    // The place search table covers the resulting requests and corrections.
    // S7d-1 (Safari 15.4): three of the counted signs were the lookbehinds of regular expressions. No comparison changed.
    'services/openMeteo.ts': reviewedCensus.app['services/openMeteo.ts'] - 1 + 3 - 3,
    // S3c-6: “under this name” describes the material's storage key. The dialog tests cover a rename and a deletion.
    'components/MyMaterialsDialog.tsx': reviewedCensus.app['components/MyMaterialsDialog.tsx'] + 1,
    // Dec21:S7a-b10 moves the existing vent comparisons into the shared formatter.
    // The Results vent cases and corrupt Cd print case cover the same boundaries.
    'services/runDisplay.ts': 2,
    // S8-b4 counts XML root-name syntax, with mismatched-suffix coverage.
    // Dec21 M3A changes file-size advice and preserves the XML prefix scan.
    'services/designFile.ts': reviewedCensus.app['services/designFile.ts'] + 3,
    // S1a-12 shares one CDATA opener literal across counting and rewriting.
    // xmlUtil.test.ts covers the final UTF-8 byte limit and one byte below it.
    // M3A r2 shares the comment closer. The extra matches are XML punctuation.
    'services/xmlUtil.ts': 17,
    // W2D: stored curve representability, fin label wrapping and branch suffixes
    // cover format or layout limits. Import copy drops "more than once" and
    // "under the same name". The EX, fin-template and flight-export regressions
    // cover those paths without changing any measured safety threshold.
    // v0.260 names the three reasons why a fin gets no cut file; dxfExport.test.ts covers each.
    'services/finTemplate.ts': reviewedCensus.app['services/finTemplate.ts'] + 2,
    // Dec21:S4b-9, Dec21:S4b-b10 and Dec21:S4a-b6 label the existing cut span.
    // Dec21:S7d-b2 checks whether rounded SVG endpoints collapse an arc.
    // The fin, wrap and paper tests cover output precision only.
    'services/finTabCutNote.ts': 2,
    'services/paperTemplates.ts': 18,
    // Dec21:S4a-b6 r3 summarizes distinct clip notes when they exceed three groups.
    // The 25-set wrap test covers this page-layout rule. Flight comparisons are unchanged.
    'services/tubeWrapGuide.ts': reviewedCensus.app['services/tubeWrapGuide.ts'] + 1,
    'services/flightDataCsv.ts': reviewedCensus.app['services/flightDataCsv.ts'] + 1,
    // STAB1 round 2 documents the saved stability verdict and legacy flag.
    // flightDataBundle.test covers the manifest and run.json fields.
    'services/flightDataBundle.ts': reviewedCensus.app['services/flightDataBundle.ts'] + 3, // Invalid-snapshot metadata is a schema check.
    // W2D r5: the EX re-import gate compares flown endpoints with noticeEqual.
    // The receipt tests cover equal, near-equal, shorter and longer endpoints.
    // W4L classifies negative nozzle exits, checks numeric-name header dimensions
    // and checks retained .rse masses. exMotors.test.ts covers those boundaries.
    // Dec21:S3a-2 compares stored EX definitions for equality. Batch and MotorBrowser tests cover stale rows.
    // Dec26:S1c-g1 adds length refusals for the loaded motor name, motor ID and library ID.
    'services/exMotors.ts': reviewedCensus.app['services/exMotors.ts'] + 6,
    'services/importMotorFiles.ts': reviewedCensus.app['services/importMotorFiles.ts'],
    // S8-b1 replaces a header concatenation with a shared mass-availability check.
    // STAB1 round 2 applies the shared verdict to header text and warning ink.
    // schematicExport.test and TreeSchematic.test cover the word, glyph and color.
    'services/schematicExport.ts': reviewedCensus.app['services/schematicExport.ts'] + 2, // tier lookup and current-design limit disclosure
    // W3I S4b-2 discloses drawing omission at the existing outline point limit.
    // The side and aft regressions cover retained oversized outlines. Flight
    // validation keeps its existing point limit and refusal.
    'tree/finOutline.ts': reviewedCensus.app['tree/finOutline.ts'] + 1,
    // E2: finTabFit explains why a common tab depth is unavailable. fitHelpers.test covers the same geometry branches.
    'tree/fitHelpers.ts': 1,
    // Dec21:S4a-8 formats a suggested angle and checks the typed value against
    // the existing wake window. mountAngle.test covers both sides of the rounding boundary.
    // Dec26 round 2 adds the wake-gap precision disclosure. The wake window stays fixed.
    'tree/mountAngle.ts': reviewedCensus.app['tree/mountAngle.ts'] + 2,
    // S7a-b6 formats stored fit evidence at display time. S7a-b4 compares the
    // measured diameter to the bore plus the existing 1 mm allowance.
    // motorFitWarnings.test covers two off-class casings, a standard mount
    // and equality at the allowance after deriving a bore from tube dimensions.
    'services/motorFitWarnings.ts': 8,
    // S1c-4 names the requested and selected delay. motorLinkOpen.test covers
    // a missing numeric delay and a plugged request falling back to Auto.
    // DLY closure: an explicit link delay that equals the flown one but is not a sold
    // delay of a fixed motor gets a Custom-simulation note. No tolerance: delays are
    // whole listed values compared for identity; motorLinkOpen.test covers 7 s on a
    // 4/6/9 motor (kept) and an unlisted 5 s (falls back).
    // Dec21:S1e-b3/g3/g4 use the checked range from motorDelayPolicy for the new information line
    // and move the retained-setting disclosure through shared delay formatting.
    'services/motorDelayPolicy.ts': 1,
    'services/motorLinkOpen.ts': 1,
    // S7a-4 checks the stated length for EX confirmation and rechecks changed
    // catalogue rows. openMotorChoices.test covers stale offers and EX length.
    'services/openMotorChoices.ts': 1,
    // IMP F4-4: two altitude notices name the paired main's converted height.
    // auditN6 covers positive, zero, negative, missing/unreadable heights and
    // malformed other fields. No comparison or validation tolerance changed.
    // IMP r3: 279 -> 280 adds a direct Altitude2 XML selector for its raw
    // last-readable token. Syntax/receipt only; raw spelling, repeated invalid
    // tags and nested-element regressions cover it. No threshold changed.
    // S8-b4 adds prefixed-root fallback selectors. The inventory counts selector combinators.
    // W2I: CDX1 diagnoses changed transition radii, shifted boat tails and
    // downstream parts, and compares the recreated count to the import cap
    // (rasaeroFile.test). Round 2 adds Comments/filename disclosure and tests
    // that a tail at the serialized station reports only the downstream shift.
    // Round 3 replaces the SI comparison with formatted inch equality. Both
    // quantized flush-tail fixtures test the boundary and retained shift note.
    // W2N N5/N6 review engine-slot gates. N8 exercises radius and station
    // changes below display precision in rasaeroFile.test. No tolerance changed.
    // W4N S13a-11-6 describes both signs of the pressure correction without
    // deriving a value from the atmosphere. rasaeroFile.test covers the text.
    // W4M S13a-14-2 checks whether an override mass remains. The .CDX1
    // save regression checks retained weight and the omitted engine together.
    // Row 191 removes the altimeter caution and discloses the ISA conversion.
    // rasaeroFile.test covers the sea-level and station bands, the supported
    // envelope, user units and the export disclosure for out-of-band values.
    // Lane I nets one entry for the stepped fin-can geometry and fallback copy.
    // rasaeroFile.test covers both flush tolerance and host length boundaries.
    // Dec21:BX-24 adds the above-stage term to the refusal text. The RASAero
    // audit test checks the note with synthetic inputs.
    // Dec21:S3a-b3 names a stated CG that falls with a refused weight, "the stack above it" included: no figure is compared.
    // Dec21:S1c-1, S1c-4, S1c-5, S1c-b2/b3/b6/b10 and S1c-g1: review
    // XML cell names and fallback text, the first retained Mach altitude,
    // and a second pressure display at the retained site. The M3E tests
    // cover omitted dimensions, positive stack inputs and joint overlap.
    // M3E r2 consolidates the duplicate CG dependency checks and uses the
    // existing station calculation with zero as the minimum tail length.
    // Its last two are stage-index tests: they choose the words “the motor” and “the stack
    // above” in the line on a balance point outside its stage, and compare no figure.
    // Dec21:S1d-b5 names the motor “above” a stage .CDX1 leaves out: the word, no figure.
    // formatLoss.test covers every way a middle stage can be left out.
    // CDX1-STAGE-1 and OR2611-9: + 8. The import note prints both delays and their sum for every upper motor and names a tailwind; the save
    // names a time from the charge, an ignition set before the separation, and when a motor that stays unlit here lights in the
    // file; two are the "<" of a tag and the ">" of a selector that tell who wrote a file. rasaeroFile.test covers ignition before,
    // at and after separation, separation before, at and after the charge, and a flight of each.
    // CDX1-NAMES-1: the unchecked-name notice compares with the motor list.
    // App.save covers it. The case fit moved with the shared CDX1 name matcher.
    // Lane B covers negative and zero transition fin dimensions, omitted negative drag
    // area, and the reported capped stage mass in the RASAero import tests.
    // D30 F6-1: 313 -> 314, "far too low" in the note for a stage without a stated weight. Scope
    // exemption: static advice about a missing figure; nothing is compared and no threshold changed.
    // rasaeroConfigMass.test covers weight, CG, both, a refused figure and hand entry.
    // E5-2: 314 -> 316, two references to the stage below in the Never save note.
    // These describe the engine slots in the file. No measured threshold changes.
    // D30 F4-2 adds the Location selector. importRemainders.test covers absence and a stated zero.
    // v0.298 r3 removes the separate fin Location presence check; importRemainders covers the fallback and explicit zero.
    'services/rasaeroFile.ts': 316,
    // CDX1-STAGE-1: in a design an older version opened, a separation delay above zero, and the ignition before or after it.
    // cdx1StagingCheck.test covers separation at 0 s, ignition before it, exactly at it and after it. No flight changed.
    'services/cdx1StagingCheck.ts': 7,
    // W1G r2 adds a RASAero hardware child selector for the explicit clock-angle
    // marker. The .ork round-trip test covers absent and stated zero angles.
    // S7b-b3 adds the editor's existing 1 s maximum to import and restore.
    // orkFile and session tests cover 60 s, equality residue and a small overage.
    // S1a-10 centralizes the exact simulation ID selector.
    // W2F reviews the net ORK change after replay, save-status and notice updates.
    // Its lane regressions cover retained inputs and fit the fin-validation
    // budget exactly, then cross it in both ORK and RockSim.
    // W2F r2 adds Save limit notices and formats the retained/default plate
    // angle. The lane tests cover the outline/simulation limits and the
    // plate range and positive step parser predicates. No tolerance changed.
    // MMH round 3 adds fingerprint-only XML for stored flight settings. The
    // fingerprint suite compares values across configurations and the four
    // fixture saves pin normal .ork bytes. No comparison threshold changes.
    // Round 4 resolves those settings in fingerprint-only blocks and simplifies
    // the Save's provenance checks. The same fixtures pin the ordinary writer.
    // MMH r5 centralizes the angle elements and preserves exact stored angle
    // values. The census drops repeated XML template syntax. The rail-angle
    // and Show-off round trips cover values between four-decimal degree steps.
    // Round 7b adds two fingerprint-only XML tags for the resolved curve and
    // EX nozzle source. The census matches markup, with no new notice or threshold.
    // The two RASAero part markers add two XML reads and two writes.
    // Scope exemption for format syntax. rasaeroFile.test covers their round trip.
    // A22 reuses noticeEqual for the 22.02 replacement note. The packed-radius
    // regressions in orkFile.test cover arithmetic residue and changed diameters.
    // Combined with the two RASAero part markers above (+4 from 537): 537 + 4 + 1.
    // U2c reads the roughness attribute from the successful <finish> setter.
    // surfaceRoughness.test covers duplicate setters and invalid values.
    // Dec21 M3A covers ordered weather fields, site-unit screening, source wind
    // comparison and shared-setting notices. Flight tolerances stay unchanged.
    // Round r2 covers the interleaved altitude setter, humidity endpoints and
    // coordinate tiers in orkFile.laneM3A.
    // ORK111-EXIT reads the 1.11 motor field. Tests cover a complete cluster, zero and the 1.10 boundary.
    // M3B r2 adds motor exit and speed-basis XML selectors and validation copy.
    // These check file syntax and recorded evidence. No flight threshold or tolerance changes.
    // Dec21:BX-22 bounds the guide attribute before decoding it. session.test
    // covers rejected record counts and the recovery and share-link round trips.
    // Dec21:S3a-b1 consolidates the XML mark for single-figure provenance.
    // PropertyPanel.statedWeight covers reopening and loading the named motor.
    // Dec21:STATED-PICK-1 checks optional launch metadata against existing representation bounds.
    // EXIT-BOUND-1 compares file-stated exit and case diameters in mm. orkFile.test covers rejection and rounding.
    // NOZZLE-FAIL-2: the exit count no longer calls stated exits usable. A count of entries, no measured pair.
    // CDX1-STAGE-1: + 1, the ">" of the selector that reads the mark on <name>. No figure compared.
    // RECOVERY-CHARGES-1 counts the component-id filter for charge marks. It does not compare physical quantities.
    // OR-EXPR-1: + 8, the markup of the <datatypes> block that carries desktop's custom expressions. No figure compared.
    // Row 227 reads the per-motor choice on the delay leaf. digestPick.test covers its round trip.
    // Lane B coalesces wind selector replay and distinguishes readable nozzle exits.
    // The XML shape, wind-order and nozzle fallback cases are covered by the ORK tests.
    // D30 adds automatic packing and axial placement reads and the AGL aim disclosure.
    // importRemainders.test covers matching and differing bearings and the packing and placement boundaries.
    // D30-4 round 2 reports when a legacy packing adjustment reaches the existing length limit.
    // importRemainders.test covers capped packing and both setter orders.
    'services/orkFile.ts': 583,
    // OR-EXPR-1: the entry limit and the text lengths of desktop's custom expressions. documentExpressions.test
    // covers each length and the 100-entry limit. No measured pair.
    'services/documentExpressions.ts': 3,
    // Comment, CDATA and tag bounds are XML syntax. orkFile.laneM3A
    // covers the shared scanner, archive budgets and negative flight delays.
    'services/orkLargeFile.ts': 14,
    // OR2611-6: ZIP attachment budgets and the file-curve size, count and provenance notes.
    'services/zipMember.ts': 6, // Dec26:S1a-g1 adds a directory-work refusal.
    // Dec26:S1c-g1 limits opens to 128 Mi characters of stored motor text, or the host limit,
    // counting the text once per mount and configuration using it.
    'services/exMotorArchive.ts': reviewedCensus.app['services/exMotorArchive.ts'] + 2, // Dec26:S1c-g1: the limit on opening and the note on saving. Characters of stored text, no measured pair.
    'services/exMotorLimits.ts': reviewedCensus.app['services/exMotorLimits.ts'] + 1, // v0.264 text limit of 1,024 characters; a refusal note, no measured pair.
    // DIGEST-NOTE-1 compares measured impulse and burn time at the existing 1% tolerance. fileMotorCurve.test covers silence and both differences.
    // The peak thrust speaks above 10%, so its two figures at four digits always differ on screen.
    'services/fileMotorCurve.ts': 2 + 1, // Dec26:S1e-6 also compares peak and masses. // Round 3 #6 budgets attached points only. App archives keep their existing limits.
    'services/sessionFlightLayers.ts': 1,
    // The canonicalizer has two markup literals (closing the XML declaration
    // and emitting a start tag). Motor inputs now serialize in orkFile above.
    // Dec26:BX26-1 moved it out of designFingerprint.ts, so that the key of the saved file reads the same text.
    'services/canonicalOrk.ts': 2,
    // S1d-b6 compares the restored step with the Launch panel minimum.
    'services/session.ts': 15,
    'services/importFinOutline.ts': 2,
    // W1E r3 S1c-b6 / S5-b4: the casing-fit predicate uses noticeEqual at the
    // existing 1 mm allowance. MotorBrowser and otherMountLoad test a wall-derived bore.
    // CDX1-NAMES-2: the moved RASAero case comparison keeps its existing tolerances.
    // rasaeroMotorImport exercises both fitting and non-fitting cases.
    'services/motorDb.ts': 3,
    // W1E r2 S5-b4: noticeEqual keeps the existing 1 mm peer boundary inclusive
    // despite subtraction roundoff. otherMountLoad tests the boundary and an overage.
    // W1E r4 S5-b4 restores integer bore grouping and drops its noticeEqual call.
    // otherMountLoad.test covers rounded peers and the independent measured casing-fit boundary.
    // Dec21:S1a-g5 applies one escaped-text guard to all optional native design notes.
    'services/designProvenance.ts': 5,
    // M3A r2 skips the complete comment and CDATA openers when slicing extensions.
    'services/orkExtensions.ts': 19,
    // IMP r4: 311 -> 312 adds "outside and inside diameters" to the wall
    // conversion notice. This names source geometry, not a comparison limit;
    // importExport tests cover plate kinds, all three tube-ring kinds and ID 0.
    // S8-b4 adds explicit, conformance-covered RockSim root fallback selectors.
    // W1E S13b-3 adds the unmarked pod angle frame receipt and its explanation.
    // The matches describe a format choice, with no new physical tolerance.
    // rocksimFile.importExport exercises both frames and the marked re-open.
    // W1E r2 S13b-4 adds the design-order occurrence to duplicate pod names.
    // The count identifies a component and is not a physical comparison.
    // W2J reviews the shared fin-direction tolerance, placed outline span,
    // serial and part budgets, catalogue and site comparisons, finite export
    // timer, and last-valid delay/bore reads. rocksimFile.wave2 covers the
    // affected boundaries. The folded-site coordinates describe file data.
    // W2J r2 keeps the raw and post-regroup part budgets distinct, bounds
    // repeated routing fields, and exercises the radius and folded-site edges.
    // W2J r3 adds parser occupancy, wall-preservation and cluster-scale
    // checks, and display comparisons for folded altitudes. The wave2
    // regressions cover absent/zero ignition, exact-zero and nearby sites,
    // finite and overflowing cluster scales, and reopening an editable wall.
    // These are input, schema-representability and display bounds.
    // W2N replaces the duplicate-delay selector with ordered replay and
    // describes close site altitudes against the kept one. rocksimFile.wave2
    // exercises both delay orders, both altitude directions and the fin-clock guard.
    // W2-a exposes staging for a configuration that carries motors on multiple stages.
    // W4N S13a-7-2 and S13a-12-2 name what the receiver calculates when a
    // counterpart is missing or the saved stage CG is nonpositive.
    // rocksimFile.test covers both partial overrides, zero mass and the CG boundary.
    // DLY r7 inventory review: rocksimFile 318 -> 319 adds the static
    // "under the verified factory-plugged motor policy" notice. Scope
    // exemption: it attributes a categorical policy and compares no measured
    // quantity. rocksimFile.test covers the ordinary E6 note and legacy text.
    // MR1 r2 inventory review: 319 -> 320 adds the static holed-bulkhead note
    // ("…can still stop the estimate if its hole is too small for the motor").
    // Scope exemption: it states the Estimate rule and compares no quantity;
    // rocksimFile.test pins the singular and plural notes.
    // Dec21 guide admission (0.1–100 m), 0.01 mm agreement, and Cd note tier
    // (20% of 0.75). Other new matches are XML or diagnostic-copy gates.
    // rocksimFile.m3c.test exercises invalid, matching and conflicting records.
    // Dec21:BX-22 r3 recognizes the existing writer's XML shape and caps the
    // records kept per configuration. The live comparison now has its own census.
    // Dec21 M3D reviews EX source identity, the two typed fin-can markers,
    // computed airfoil figure presence and stage override coverage. The
    // RockSim/RASAero round-trip tests cover the changed branches, and the
    // existing clock limit and known-mass slot rules retain their thresholds.
    // Round r2 adds the checkbox label "Use instead of everything inside" to
    // the omitted-stage note. This is a control reference, with no comparison.
    // OR2611-7: + 2, how much smaller a polygon canopy is than its circle and how much faster it lands.
    // rocksimRecoveryCount.test states both figures for 3, 6 and 8 sides. No flight changed.
    // Dec26:S1b-g2 adds the configuration note text limit. The bound counts
    // characters prepared by the importer. rocksimFile.bounds tests the boundary.
    // RKT-POLY-1 uses the same polygon geometry for the flown diameter and
    // the CalcMass fabric correction. The import notice formats the stated
    // and equivalent diameters, covered by rocksimRecoveryCount.test.
    // RECOVERY-CHARGES-1 counts paired XML leaf tags used to write the charge assignments. No physical comparison.
    // RECOVERY-CHARGES-1 adds charge-note leaf tags. RKT-12-1 compares only the file version to 4, covered by rocksimFileIgnored.test.
    // RECOVERY-CHARGES-1 adds a type leaf and its child selector. Both counts come from XML syntax.
    // rkt280 adds a guide-record limit receipt, rejected-density explanations and the empty-stage warning.
    // rocksimFile.m3c.test covers the cut records, conversions and staging. No new flight threshold.
    // S1b-b4 / Claude D5 and D8 use mount occupancy and receipt sample counts.
    // rocksimFile.m3c and orkFile.closure cover these display and identity checks.
    // Lane B covers zero and negative transition fin dimensions and the two automatic
    // ring-bore cases in rocksimFile.audit.test and formatLoss.test.
    // S13a-5-3 names the ring's outside diameter cap. The payload-tube round trip checks the capped bore.
    // D30 adds the source-stage advice and compares stated overhangs with the tube.
    // importRemainders.test covers the valid source, a detached source and equal or differing overhangs.
    // D30-4 round 2 filters the overhang caution by mount identity and a 10 mm
    // floor. importRemainders.test covers both sides and an explicit zero.
    // v0.298 r3 compares overhangs with roundoff allowance at 10 mm; importRemainders covers both sides and the untouched default.
    'services/rocksimFile.ts': 362,
    // D30 F4-1 shares the existing empty-stage advice with CDX1. "Below" refers to a stage.
    'services/importNotes.ts': 4,
    'services/runConfiguration.ts': reviewedCensus.app['services/runConfiguration.ts'] + 1,
    'services/statedGuides.ts': 3,
    'services/rocksimMotorEvidence.ts': 3,
    // W2I r4: CDX1 ignition copy names the omitted engine immediately below.
    // formatLoss.test covers adjacent, skipped and absent lower engines. No physical threshold changed.
    // Dec21:S1d-b5 compares the stored separation altitude with the 200 m CDX1 reopen default.
    // Dec21:S1c-g2 qualifies frontal area preservation by where the bump is attached.
    // formatLoss.test covers both cases. No flight threshold changed.
    // CDX1-STAGE-1: + 1 prints the separation time that the writer states. No threshold.
    // OR-EXPR-1: + 1. A mass object whose override differs from its own mass is named in a .rkt save; no figure is shown.
    'services/formatLoss.ts': 13,
    // BH-2 adds one static explanation for the missing-charge warning.
    // W2J adds static explanations for dropped recovery, fabric fallback,
    // cord CG and folded launch sites. The text adds no decision threshold.
    // W2J r2 names the Motors & Configuration tab in the folded-site remedy.
    // This label is static copy and adds no numeric comparison.
    // Dec21:BX-25 adds an explanation for an unreadable engine entry.
    // M3A r2 adds static explanations for negative ignition and deployment delays.
    // Dec21:S1c-5 adds static help for conflicting altitudes at one Mach.
    // Dec21:S1b-b6 and Dec21:BX-22 explain fallback values in display copy.
    // Dec21:BX-22 r3 removes the count from the folded-site explanation. Only copy changes.
    // Dec21:S1e-g3 adds static help for a retained listed delay.
    // EXIT-BOUND-1: + 1 explains an exit wider than its motor case; help text, no measured pair.
    // OR2611-2: + 1 explains parts moved out of a mass component; OR2611-7: + 1 the polygon canopy. Help text, no measured pair.
    // CDX1-STAGE-1: + 3, meaning and remedy for the staging delay of an older import and of an older .CDX1. Help text, no measured pair.
    // RKT-POLY-1 drops the OpenRocket version number from the canopy help.
    // CDX1-NAMES-2: + 1 lists the retry advice for the unavailable motor names. No physical limit in the note.
    // RKT-12-1 adds a version explanation and splits the omitted-parts text from the shared entry.
    // rkt280 adds static help for omitted pods and guide records and rejected densities.
    // S1b-b4 adds “More than one” to explain how many mounts were free, with no physical threshold.
    // D30 F6-1: the last + 1 is the same static advice in the note's explanation.
    // v0.298 r3 adds explanations of existing cautions. No flight limits are introduced by the lookup copy.
    'services/noteExplanations.ts': 80,
    'services/motorMatch.ts': 11,
    // v0.276: the nested-mass note names the setting that decides. Same condition, one more sentence. preflightAudit.test holds the text.
    // BX26-12 adds two geometry comparisons. preflightAudit.test covers a different radius and wall.
    'services/preflightAudit.ts': reviewedCensus.app['services/preflightAudit.ts'] + 1 + 2,
    // S1a-g4 names the limit on stored warning characters. The ORK tests cover both sides of the document budget.
    'services/storedWarnings.ts': reviewedCensus.app['services/storedWarnings.ts'] + 1,
    'components/WindProfile.tsx': reviewedCensus.app['components/WindProfile.tsx'] + 1,
    // W3H S4a-g3 reuses the unit-aware limit text for restored and edited
    // rail-button dimensions. numericFieldRules.test pins both paths at the bounds.
    // U2c reports rejected custom roughness and the preset used on restore and import.
    // The restore and bulk cases in surfaceRoughness.test cover both producers.
    // Dec21:S4a-12 adds the import outline work budget before building. buildDesign.test
    // and pieces.test cover the boundary and the first excess outline. No flight threshold changed.
    'tree/sanitize.ts': reviewedCensus.app['tree/sanitize.ts'] + 4 + 2,
    // Dec21:S1c-b4 adds shared empty-design save copy. No physical comparison.
    'tree/treeModel.ts': reviewedCensus.app['tree/treeModel.ts'] + 2,
    // UI r2: small-alpha display precision belongs only to Flight loads.
    // The 1e-6 rad floor is display-only; no flight threshold is changed.
    // FlightLoadStats tests cover drift and small nonzero angles in both units.
    'components/FlightLoadStats.tsx': reviewedCensus.app['components/FlightLoadStats.tsx'] + 2,
  }, api: { ...reviewedCensus.api,
    // W3K adds the nozzle query occurrence cap. nozzles.test covers 200 and 201
    // occurrences, including repeated IDs. This is a request limit.
    // ABS-IMPORT-1 adds the size to the Worker refusal at its existing cap.
    'index.ts': reviewedCensus.api['index.ts'] + 2,
  } });
}, 30_000);
// AS3 inventory review: RecentDesignsDialog 2 -> 1 removes the duplicate deferred
// loader's missing-copy message. No numeric comparison or flight number changed.
// Inventory review (2026-11-25, AS2): RecentDesignsDialog 1 -> 2. The new hit is the
// deferred loader's "This copy is no longer in Recent" notice: wording about a missing
// stored copy, not a numeric comparison: scope exemption. No flight behavior changed.
// Inventory review (2026-11-02, integration of lanes N1-N9): counts where several lanes touched one file are the
// merged totals of additions each lane reviewed in its own note below — noteExplanations.ts 34 (N2, N3, N5, N6 help
// entries: static text, no thresholds) and orkFile.ts 529 (N2, N3, N4, N7). No comparison was added at integration.
// S8-3 inventory review: API index.ts 14 -> 16 covers the fixed flight-time
// policy wording and its seconds formatter. maxFlightTime.test covers the
// refusal at the default limit without an override note. No threshold changed.
// Inventory review (2026-11-02, N1 round 2): API index.ts 12 -> 14. The new
// limiter-outage text ("limit") describes access, not a numerical quantity;
// the other hit is the RATE_LIMITER type-index string: scope exemptions.
// The declared/received size message moved to bodySizeError; laneGuards.test.ts
// covers declared oversize before busy admission, and body.test.ts covers a
// streamed cap crossing. No new unit-bearing physical comparison was added.
// Inventory review (2026-11-02, N6 round 3): rasaeroFile 266 -> 267:
// the new `:scope > Altitude2` selector quotes the file value in a notice;
// its `>` selects a child, not a numeric boundary. auditN6 covers 0/nonzero
// values and sanitization. No numeric comparison or flight behavior changed.
// Inventory review (2026-11-02, N6 round 2): rasaeroFile 262 -> 266:
// case-insensitive surface/nose key searches contain no numeric comparisons;
// unknown-section fallback and paired-apogee wording replace prior notices.
// Booster boat-tail omission and launch delay notes are format-loss statements,
// covered by auditN6 (missing/zero rear diameter; 1/2/3-stage delay overrides).
// noteExplanations 26 -> 27 is static recovery/boat-tail help, not a threshold.
// Inventory review (2026-11-02, N5 round 4): noteExplanations 27 -> 28.
// "against" in the cord remedy is categorical, not a numerical threshold
// (scope exemption). Bulk-typed cord caution and unchanged density are covered
// by rocksimFile.importExport.test.ts; no flight comparison changed.
// Inventory review (2026-11-02, N5 round 3): rocksimFile 272 -> 273.
// Reviewed added density-kind and pin predicates (categorical, not measured
// comparisons), plus positive mass/CG boundaries for save notes. Zero-mass,
// cord, computed-zero and CG-only cases in rocksimFile.importExport.test.ts
// cover those note gates; existing density and fin overlap thresholds stay put.
// Inventory review (2026-11-02, N5 round 2): reviewed rocksimFile census is 272
// (previous JSON: 271). New matches include two XML comment literals and the
// measured-stage "instead" note; these carry format intent, not measured
// comparisons (exempt). The new non-bulk explanation's "against" is also
// categorical, not numerical (noteExplanations 26 -> 27). Both are covered by
// rocksimFile.importExport.test.ts and noteExplanations.test.ts. Streamer
// original/combined mass formatting reuses the existing recovery producer;
// bulk/surface/invalid-density boundaries are in the importExport tests.
// Inventory review (N4 round 2): orkFile 527 -> 528 is the tilted-rod/winds
// aloft save caution. orkFile.layers.test.ts covers zero altitude, vertical
// rod, manual aim and absent profile boundaries; no flight input is changed.
// N3 round 3: orkFile 529 -> 528 replaces two position selectors with an
// ordered child walk and adds a deployment selector for disclosure. These are
// XML routing, not numeric thresholds; laneN3 tests cover both setter orders.
// N3 round 2 inventory review: designFile's four hits are the existing byte
// refusal (covered by size boundary tests) and root-name regex, not new flight
// comparisons. importNotes adds the actual-density quantity (synthetic 1234
// catalogue tests). noteExplanations adds advice/format descriptions, not numeric
// thresholds. orkFile's net +2 covers XML selectors/serialization and fallback
// messages; laneN3 tests cover omitted motor dimensions, capped inferred IDs,
// material defaults and axial positions. No flight tolerance changed.
// Inventory review (2026-11-01, M3): rasaeroFile.ts rose 261 -> 262 on
// `:scope > IncludeBooster${i}`, an XML child selector in the excluded-booster
// caution loop. Its `>` is not a numeric comparison or user-facing text, so
// it is exempt from the numeric boundary matrix. rasaeroFile.M3.test.ts
// covers included/excluded configurations and an excluded middle booster.

// Inventory review (2026-11-01, M4 round 4): rocksimFile 269 -> 271. One new
// noticeQuantity names the original surface-density figure beside the corrected
// all-canopy mass. UseKnownMass 0 is a format flag, not a measured comparison
// (exempt); the compInfo known-CG/no-known-CG cases cover it. Both unit systems
// and file-geometry cases are covered in rocksimRecoveryCount.test.ts;
// no comparison threshold is introduced.
// Inventory review (2026-11-01, M4 round 3): rocksimFile 268 -> 269. One new
// noticeQuantity formats the stated total recovery mass. CalcMass validity,
// count 1/2, known-mass priority and metric/imperial cases are covered in
// rocksimRecoveryCount.test.ts. No comparison threshold is introduced.
// Inventory review (2026-11-01, M4 round 2): rocksimFile 262 -> 268. The two new
// EngineCode selector and StreamerCount XML literal compare no measured quantity
// (exempt). The ChuteCount template replaces its old literal, with no net rise.
// Four noticeQuantity calls name source/equivalent chute diameter and streamer
// length/width; recovery-count boundary and unit checks live in
// rocksimRecoveryCount.test.ts (count 1/2, invalid counts, metric/imperial).
// Inventory review (2026-10-29, API go-live gate): the API index.ts count rose
// 11 -> 12 on the error code string "RATE_LIMITED" (the word "limit"), a code,
// not a comparison a user reads; the new refusals compare no quantity. Exempt.
// N7 inventory review: the added userMaterials collision note counts rows and
// caps names at six; it compares no physical quantity. Covered in userMaterials.test.ts.
// Inventory review (2026-10-28, cloud lane 20 integration): unreadableNote's
// backup preflight compares stored bytes, not quantities, so it is exempt from
// the numeric boundary matrix. Exercise its empty/matching/occupied side-key
// boundary through the read notice instead.
it.each(['{broken', '{}'])('unreadable materials notice follows backup availability for %s', raw => {
  localStorage.clear();
  const side = unreadableBackupKey(USER_MATERIALS_KEY);
  localStorage.setItem(USER_MATERIALS_KEY, raw);
  try {
    localStorage.setItem(side + '.2', 'second');
    localStorage.setItem(side + '.3', 'third');
    for (const held of [null, raw, 'older']) {
      if (held === null) localStorage.removeItem(side);
      else localStorage.setItem(side, held);
      const note = readUserMaterials().note;
      expect(note.includes('next save keeps a copy')).toBe(held !== 'older');
      expect(note.includes('leaves this list unchanged')).toBe(held === 'older');
      expect(localStorage.getItem(USER_MATERIALS_KEY)).toBe(raw);
      expect(localStorage.getItem(side)).toBe(held);
    }
  } finally { localStorage.clear(); }
});
it.each(cases.flatMap(c=>[INITIAL_UNITS,IMPERIAL_UNITS,
  ...(c.id==='C36'?[{...INITIAL_UNITS,velocity:'km/h'}]:[]),
  ...(c.id==='C38'?['km/h','mph','kt'].map(velocity=>({...INITIAL_UNITS,velocity})):[]),
].map(units=>({ ...c,units }))))('$id at and just past its boundary (%j)',async c=>{
  const at=await c.run(c.units,0);
  if (!c.at && c.id!=='C35') expect(at,c.id+' at boundary').toBe('');
  else expect(at,c.id+' at boundary').not.toBe('');
  if(c.id==='C36') expect(at).toContain('Reaches');
  if(c.id==='C40') expect(at).toContain('Fits upright');
  if (['C24','C25','C28'].includes(c.id)) expect(at).toContain('fast opening');
  const text=await c.run(c.units,1e-6);
  expect(text,c.id+' past boundary').not.toBe('');
  // The current policy uses field precision, a six-digit ceiling, and words
  // for genuine differences that display alike. Every producer is exercised.
  for (const match of text.matchAll(/[-+−]?\d[\d.,]*(?:e[+-]?\d+)?/g)) {
    const significant = match[0].split('e')[0]!.replace(/[^0-9]/g,'').replace(/^0+/,'').replace(/0+$/,'');
    expect(significant.length,text).toBeLessThanOrEqual(6);
  }
  const semantic = /just (above|below|over|under|beyond|before|after|outside)|slightly (more|less|LESS|different|above|finer)|changed slightly/.test(text);
  if(c.id==='C47') {
    for(const kind of ['mass','CG']) {
      const part=text.match(new RegExp('its '+kind+' override (.+?)(?: from|, and|\\.$)'))![1]!;
      expect(part,text).toMatch(/changed slightly \(now /);
      expect(part).not.toContain('→');
    }
    return;
  }
  if(c.id==='C48') {
    for(const part of text.split(' || ')) {
      const values=[...part.matchAll(/([\d.]+) N·s/g)].map(m=>Number(m[1]));
      expect(values).toHaveLength(2);
      expect((values[0]!-values[1]!)*(part.includes('read high')?1:-1),part).toBeGreaterThan(0);
      const percent=Number(/([-+][\d.]+) %/.exec(part)![1]);
      expect(100*(values[0]!/values[1]!-1),part).toBeCloseTo(percent,1);
    }
    return;
  }
  if(c.id==='C36'){expect(text).toContain('15 m/s');expect(text).toContain('Did not reach');return;}
  if(['C24','C25','C28'].includes(c.id)) expect(text).toContain('hard opening');
  // When a bound supplies the number for a slight difference, it appears
  // once in that comparison, including the counterpart. Never circular copy.
  if (semantic) {
    for (const part of text.split(' || ')) {
      const physical=[...part.matchAll(/([-+−\d.,e]+ [^\s()[\]]+) [([]([-+−\d.,e]+ [^\s()[\]]+)[)\]]/g)].map(m=>m[1]+' ('+m[2]+')');
      expect(new Set(physical).size,part).toBe(physical.length);
    }
    expect(text).not.toMatch(/just (above|below).+just (above|below)/);
    return;
  }
  if(['C41','C42','C43','C44','C45','C46'].includes(c.id)) {
    const values=[...text.matchAll(/([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?) s/g)].map(m=>Number(m[1]));
    if(c.id==='C42'){expect(text).toContain('outside');return;}
    if(c.id==='C41'){expect(text).toContain('maximum');expect(text).toContain('Maximum flight time field');return;}
    expect(values.length,text).toBeGreaterThan(1);
    expect(values[0],text).not.toBe(values[1]);
    return;
  }
  if(c.id==='C35') {
    const m=text.match(/motor mount dia ([\d.]+) (mm|in) does not fit this ring's ([\d.]+) (mm|in) OD/)!;
    expect(m,text).not.toBeNull();expect(Number(m[1])).toBeGreaterThan(Number(m[3]));return;
  }
  const p=[...text.matchAll(/([-+\d.,e]+) ([^\s()[\]]+) [([]([-+\d.,e]+) ([^\s()[\]]+)[)\]]/g)];
  const [a,b]=c.indices??[0,1];
  expect(p.length,text).toBeGreaterThan(Math.max(a,b));
  const differences = [1,3].map(k => {
    const number=(s:string)=>Number(s.replaceAll(',',''));
    return (number(p[a]![k]!)-number(p[b]![k]!))*(c.sign??1);
  });
  expect(differences.every(d=>d>=0),text).toBe(true);
  expect(differences.some(d=>d>0),text).toBe(true);
}, 120_000);

it.each([INITIAL_UNITS, IMPERIAL_UNITS])('R9 rail-button aft-end refusal follows selected units (%j)', async units => {
  const text = await buttons(units, 0, 0.57);
  expect(text).toContain(units.length === 'in' ? 'placed 1 in (25.4 mm) from the aft end' : 'placed 25.4 mm (1 in) from the aft end');
  expect(text).not.toContain('within an inch');
});
it.each([INITIAL_UNITS, IMPERIAL_UNITS, {...INITIAL_UNITS, velocity:'mph'}])('R9 unrecovered high-power booster reports its measured speed (%j)', units => {
  for (const landing of [6.2, SAFETY.maxLandingRate + 1e-4]) {
  const booster=flight(20,1,landing);
  booster.events=booster.events.filter(e=>e.type!=='RECOVERY_DEVICE_DEPLOYMENT');
  const main=flight();
  const run=buildSimRun({result:{...main,branches:[
    {name:'Sustainer',events:main.events,series:main.series},
    {name:'Booster',events:booster.events,series:booster.series},
  ]},info,motor:testMotor().spec,launch:DEFAULT_CONDITIONS,rocketName:'Boundary',execMs:1,units,
    stageMotorInfo:{Booster:{label:'Test',highPower:true}}});
  const text=commentsOf(run).find(c=>c.text.includes('Booster has NO recovery'))!.text;
  expect(text).toContain(noticeQuantity('velocity',landing,units));
  expect(text).not.toMatch(/just (above|below)/);
  }
});
it.each(cases.filter(c=>['C01','C02','C03','C04','C05','C19','C20','C22','C26','C33','C37','C43','C44','C46'].includes(c.id)))('$id does not produce a notice for residue alone',async c=>{
    expect(await c.run(INITIAL_UNITS,1e-15)).toBe('');
  },120_000);

it.each(cases.filter(c=>['C07','C14','C34','C40'].includes(c.id)))('$id R9 names an equal boundary only once',async c=>{
  const text=await c.run(INITIAL_UNITS,0);
  const values=[...text.matchAll(/([-+−\d.,e]+ [^\s()[\]]+) [([]([-+−\d.,e]+ [^\s()[\]]+)[)\]]/g)].map(m=>m[1]+' ('+m[2]+')');
  expect(values.length,text).toBeGreaterThan(0);
  expect(new Set(values).size,text).toBe(values.length);
});
it('C36 R9 reaches the rail target within residue', async()=>{
  expect(await cases.find(c=>c.id==='C36')!.run(INITIAL_UNITS,1e-15)).toContain('Reaches');
});

it('R9 caps impulse percentages and retains small nonzero listed impulse',()=>{
  const text=impulseNote({designation:'Small',totImpulseNs:1e-7},
    [{time:0,thrust:0},{time:1,thrust:1.23456789},{time:2,thrust:0}])!;
  expect(text).toContain('against the listed 1e-7 N·s');
  for(const m of text.matchAll(/[-+]?\d[\d.,]*(?:e[+-]?\d+)?/g)) {
    expect(m[0].split('e')[0]!.replace(/[^0-9]/g,'').replace(/^0+/,'').replace(/0+$/,'').length,text).toBeLessThanOrEqual(6);
  }
});
// J10 r2: BatchSimulate returns 20 -> 19 after removing the obsolete
// single-target ignition disclosure under ruling 157 (implemented by J23).
// The remaining full-input/nozzle comparison copy adds no measured comparison
// or safety threshold. BatchSimulate.sweep checks that copy with and without
// a typed nozzle exit; designPrintReport checks legacy summary delay wording.
// KS2 r2 inventory review: counts unchanged. Loaded-mount provenance and
// coincident overridden-ring exclusions compare configuration/geometry, not
// measured flight values. Dec21:S7b-3 uses casing areas for a typed total
// shared by unlike motors when some exits are unknown. Regression cases cover both producers,
// known-unlit mounts and refused/empty mounts. No tolerance or default changed.
