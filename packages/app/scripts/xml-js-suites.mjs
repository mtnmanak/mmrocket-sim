/**
 * The test files vitest runs a SECOND time with the JS XML parser installed
 * (the `jsxml` project in vite.config.ts; headless step 2, 2026-10-01).
 *
 * WHY (critique F1). The corpus and the committed fixtures cannot see many
 * kinds of silent parser defect: of 25 deliberate defects in a JS DOM, 10
 * changed no corpus file and 12 no fixture, because the paths that would show
 * them — stray motor configs, wind levels with and without a standard
 * deviation, pods and boosters, hand-written edge cases — appear only in the
 * importers' own unit and hardening tests. So those tests run twice: once
 * under happy-dom's DOMParser, as always, and once through
 * services/xmlParseJs.ts. They pass unchanged both ways.
 *
 * WHICH. Every test file that calls an importer entry point (importOrk,
 * importRkt, importCdx1, parseRse, parseMotorFile, rocksimMotorEvidence) or
 * an XML reader helper (xmlText, xmlNum), or that hands the app a design or
 * motor file as a `new File(...)` or a share link via encodeShareFragment.
 * xmlParse.guard.test.ts greps for exactly
 * that and fails if a file is in neither list below, so a new importer test is
 * run both ways unless someone writes down why not.
 *
 * Paths are relative to packages/app.
 */
export const XML_JS_SUITES = [
  // v0.298: D30-4 and D30-9 open and save through both parsers.
  'src/services/exportCompatibility.test.ts',
  'src/services/importRemainders.test.ts',
  'src/services/rasaeroCaseWarning.test.ts',
  // Flight-log truth uses imported app examples as the engine inputs.
  'src/services/flightLog/coastReduction.test.ts',
  // RECOVERY-CHARGES-1: charge marks in both design formats and share links.
  'src/services/deploymentCharges.test.ts',
  // Dec26:BX26-1: a flight stays current after Save .ork and opening it, for a .CDX1 and a .rkt.
  'src/services/flownFileKey.test.ts',
  // Dec21:S10b-b4: catalogue links of shared part numbers through .ork and .rkt.
  'src/services/presets.test.ts',
  // J4: resolved mount evidence and shoulder-wall save/reopen parity.
  'src/services/rocksimMotorEvidence.test.ts',
  'src/services/recoverySizing.test.ts',
  // J5 import/export regressions must agree under the browser and Worker parsers.
  'src/services/laneJ5.test.ts',
  // J5-S2/S3/S4: repeated-part masses and ring counts survive either XML parser.
  'src/services/presetInstanceCounts.test.ts',
  'src/services/ringInstanceCounts.test.ts',
  // J23: motor-fit and flight-disclosure regressions.
  'src/services/flightDisclosures.test.ts',
  'src/services/motorFitWarnings.test.ts',
  'src/services/motorMatch.test.ts',
  // Row 129: selected-simulation maxtime, clamps and round trips under both parsers.
  'src/services/maxFlightTime.test.ts',
  'src/services/asymmetricThrust.tester.test.ts',
  'src/services/r119.test.ts',
  // ST2 (STAB-2): finish comparisons fly a design built by importOrk; both parsers must agree.
  'src/services/finishComparison.test.ts',
  'src/services/integrationFix.test.ts',
  'src/services/fileNoteSafety.test.ts',
  'src/services/ejectionDelay.test.ts',
  'src/services/rocksimRecoveryCount.test.ts',
  'src/services/rocksimFile.importExport.test.ts',
  // S13b-3: the file picker passes the legacy pod-frame choice to either parser.
  'src/App.otherMountLoad.test.tsx',
  'src/tree/shroudConvert.test.ts',
  'src/tree/schemaInertia.test.ts',
  // KS1: imported overrides use both XML parsers.
  'src/tree/separationOverrideDrag.test.ts',
  'src/services/finOutline.closure.test.ts',
  'src/services/motorClosureCompatibility.test.ts',
  'src/services/exMotors.closure.test.ts',
  'src/services/foreignFiles.closure.test.ts',
  'src/services/orkFile.closure.test.ts',
  'src/services/exMotors.laneAudit.test.ts',
  'src/services/orkFile.audit.test.ts',
  'src/services/orkFile.laneN3.test.ts',
  'src/services/orkFile.laneH5a.test.ts',
  'src/services/orkFile.laneW2F.test.ts',
  'src/services/orkFile.laneM3A.test.ts',
  'src/services/rasaeroFile.laneAudit.test.ts',
  'src/services/rocksimFile.audit.test.ts',
  'src/services/comparisonProducers.test.ts',
  // Dec21:BX-1: a flight matches the design it flew after the same .ork is opened again.
  'src/services/exportAssembly.test.ts',
  // F8/F9: restored flight data survives a file round-trip through either parser.
  'src/services/storedStateRepairs.test.ts',
  'src/services/noticeBoundaries.test.ts',
  'src/services/noticeFollowup.test.ts',
  'src/App.instances.test.tsx',
  'src/tree/sanitize.instances.test.ts',
  // E7 S4a-g1: motor room on real tester designs (local corpus) through either XML parser.
  'src/tree/motorRoom.tester.test.ts',
  'src/tree/solidContext.tester.test.ts',
  // Tier 1 row 48 (2026-11-14): the owner's four-mount design opened and batch-swept under either XML parser.
  'src/services/batchDisclosure.corpus.test.ts',
  'src/components/PropertyPanel.filled.test.tsx',
  // M2: desktop-linked fields are cleared through the imported property panel.
  'src/components/PropertyPanel.inputs.test.tsx',
  'src/services/orkPresetExport.test.ts',
  // S7b-3: a zero-Cd .ork canopy must reach sizing unchanged through either XML parser.
  'src/services/recoverySizing.import.test.ts',
  // M3: desktop document materials and share-link restores use both parsers.
  'src/services/documentMaterials.test.ts',
  // OR-EXPR-1: desktop custom expressions are read, bounded and written the same under both parsers.
  'src/services/documentExpressions.test.ts',
  // OR2611-2, OR2611-4: designs of OpenRocket 26.11 open the same under both parsers.
  'src/tree/massComponentParts.test.ts',
  'src/services/openrocket2611.corpus.test.ts',
  'src/services/cdx1StagingCheck.test.ts',
  // M1: custom materials named in the panel survive both file formats.
  'src/components/PropertyPanel.materials.test.tsx',
  // N028: the preflight check reads designs opened through importOrk.
  'src/components/PreflightAudit.test.tsx',
  // C-H3: diagnostic messages are taken from the real importer refusals.
  'src/services/sessionDebugLog.imports.test.ts',
  'src/services/sessionDebugLog.test.ts',
  'src/App.a11y.test.tsx',
  // Per-line note tiers on file open, and the tier surfaces that render them (rows 93/94, 2026-10-12).
  'src/services/importNotes.test.ts',
  'src/components/NoticeBar.groups.test.tsx',
  'src/components/NoteSurfaces.test.tsx',
  'src/services/configLayers.wiring.test.ts',
  'src/services/legacyPositionCheck.test.ts',
  'src/services/legacyPositionCheck.round2.test.ts',
  'src/services/legacyPositionCheck.round3.test.ts',
  'src/services/rasaeroConfigMass.test.tsx',
  'src/services/addComponent.test.ts',
  'src/services/baseDragImportNotes.test.ts',
  'src/services/componentTable.test.ts',
  'src/services/configSync.test.ts',
  'src/services/autosaveBackup.test.ts',
  'src/services/exMotors.test.ts',
  'src/services/exMotors.storageNotes.test.ts',
  'src/services/formatLoss.test.ts',
  'src/services/h4MotorBounds.test.ts',
  'src/services/h4MassProperty.test.ts',
  'src/services/importMotorFiles.test.ts',
  'src/services/importMotorFiles.notice.test.ts',
  // EX validation and same-id nozzle imports (audit 2026-10-11, S1c-4/S3c-2).
  'src/services/exMotors.audit.test.ts',
  'src/hooks/useNozzleFollow.test.tsx',
  'src/services/importApply.repick.test.ts',
  'src/services/importApply.test.ts',
  'src/App.openMotorChoices.test.tsx',
  'src/services/importLimits.test.ts',
  // The 2,000-part refusal (board row 84) in all three importers.
  'src/services/designPartLimit.test.ts',
  'src/services/motorMatch.policy.test.ts',
  // C-F6-4 / E-E2-1: retained motor identity survives a save/reopen under both parsers.
  'src/services/orkExportMotors.test.ts',
  'src/services/openMotorChoices.test.tsx',
  'src/services/nozzleStage.test.ts',
  'src/services/nozzleWiring.test.ts',
  'src/services/deployOverrideNote.test.ts',
  'src/services/orkFile.test.ts',
  'src/services/partComments.test.ts',
  // C-A9: root metadata, foreign comments and sharing use both XML parsers.
  'src/services/designProvenance.test.ts',
  // C-A2: recent copies reopen through the real file door, including nonstandard names.
  'src/services/recentDesigns.test.ts',
  'src/services/orkFile.layers.test.ts',
  'src/services/orkFile.audit-fidelity.test.ts',
  'src/services/orkExtensions.test.ts',
  // J9a: locale notes, blank maxtime and CDATA expansion refusals in both parsers.
  'src/services/importNotices.test.ts',
  'src/services/orkFile.version.test.ts',
  'src/services/orkExMotors.test.ts',
  'src/services/orkNozzleArchive.test.ts',
  'src/services/orkExRound2.test.ts',
  'src/services/orkFileHardening.test.ts',
  'src/services/orkLongitude.test.ts',
  'src/services/orkFlightData.test.ts',
  'src/services/orkDesktopPredictions.test.ts',
  'src/services/warningImport.test.ts',
  'src/services/warningUnits.kernel.test.ts',
  'src/services/warningUnits.test.ts',
  // N7: malformed stored warnings and recovery receipts through either parser.
  'src/services/laneN7Round2.test.ts',
  'src/services/laneN7Round3.test.ts',
  'src/services/laneN7Round4.test.ts',
  'src/services/noticeUnits.test.ts',
  'src/services/orkAero.test.ts',
  'src/services/orkFilledTube.test.ts',
  'src/services/orkFlippedNose.test.ts',
  'src/services/orkGeodetic.test.ts',
  'src/services/orkNewFields.test.ts',
  'src/services/orkPackedSize.test.ts',
  'src/services/orkRadial.test.ts',
  'src/services/rasaeroFile.test.ts',
  'src/services/rasaeroMotorNames.test.ts',
  'src/services/rasaeroMotorImport.test.ts', // CDX1-NAMES-2: motor identity on the first open
  'src/services/rasaeroFile.auditN6.test.ts',
  'src/services/rasaeroFile.m3e.test.ts',
  // M3: stage figures, finishes, lugs and excluded-booster cautions use both parsers.
  'src/services/rasaeroFile.M3.test.ts',
  // U2: exercise the ORK finish attribute and native RASAero paint values with both parsers.
  'src/services/surfaceRoughness.test.ts',
  'src/services/rasaeroFile.audit.test.ts',
  'src/services/rasaeroStatedFigures.test.ts',
  'src/services/recoveryMass.test.ts',
  'src/services/rocksimFile.test.ts',
  'src/services/rocksimFile.m3c.test.ts',
  // Row 121: descent/count and staging/delay anchors use the real RockSim reader.
  'src/services/recoveryDescent.peakOfFlight.test.ts',
  'src/services/rocksimStaging.peakOfFlight.test.ts',
  'src/services/rocksimFile.auditN6.test.ts',
  // Mount fidelity and early part bounds (audit 2026-10-11, S1b-6/S1b-3).
  'src/services/rocksimFile.fidelity.test.ts',
  'src/services/rocksimFile.bounds.test.ts',
  'src/services/rocksimAmbiguousLoadout.test.ts',
  'src/services/rocksimFileHardening.test.ts',
  'src/services/rocksimFile.wave2.test.ts',
  // S8-1: the unsafe-snap fin caution once per fin set, on restore and on .ork open.
  'src/services/finSnapNote.test.ts',
  'src/services/rocksimFileIgnored.test.ts',
  'src/services/rocksimRecovery.test.ts',
  'src/services/chargeBay.test.ts', // RECOVERY-CHARGES-1: deployment bay corpus under both parsers.
  'src/services/foreignFile.layers.test.ts',
  'src/services/rocksimRingBore.test.ts',
  'src/services/rocksimAttachRules.test.ts',
  'src/services/rocksimFile.lossNotes.test.ts',
  'src/services/rocksimLaunchSite.test.ts',
  'src/services/laneH5b.test.ts',
  'src/services/rocksimPackedChute.test.ts',
  'src/services/statedLaunchWeight.test.ts',
  'src/services/transitionShoulders.test.ts',
  'src/services/untrustedFileHardening.test.ts',
  'src/services/windProfile.test.ts',
  'src/services/xmlUtil.test.ts',
  'src/tree/motorLength.test.ts',
  'src/components/TreeSchematic.golden.test.tsx',
  // These six reach an importer THROUGH the app rather than by calling one
  // (verify-step2 finding 2): App.session opens rocksimTestRocket1.rkt and
  // App.nozzle ThreeCarbYen-2018.CDX1 as a user would, and MotorBrowser drops a
  // hand-written .rse — an edge case (exit diameter in inches) no other suite
  // carries — on its import input, which reaches parseRse via parseMotorFile.
  // App.rodAim, App.weather and App.motorLink open designs through share links.
  'src/App.session.test.tsx',
  'src/services/session.test.ts',
  'src/App.render.test.tsx',
  // Update auto-apply guards must protect real design imports with either parser.
  'src/App.swUpdate.test.tsx',
  'src/App.nozzle.test.tsx',
  'src/App.rodAim.test.tsx',
  'src/App.weather.test.tsx',
  'src/App.motorLink.test.tsx',
  'src/components/MotorBrowser.test.tsx',
  // Proves this project really runs the JS parser (and the default project the
  // browser's): without it, a setup file that stopped installing the parser
  // would leave every suite above passing under happy-dom twice.
  'src/services/xmlParse.project.test.ts',
  'src/services/xmlParse.guard.test.ts',
  // The DOCTYPE refusal (Tier 0 row 59, v0.150): the same answer on both paths.
  'src/services/xmlParse.doctype.test.ts',
  // The headless door (step 1, 2026-10-01): simulateFile opens bytes through
  // the importers, which is exactly the path a server takes under this parser.
  'src/services/designFile.test.ts',
  'src/services/fileMotorCurve.test.ts',
  'src/services/apiGrowth.test.ts',
  'src/services/simulateFile.test.ts',
  'src/services/describeFile.test.ts',
  'src/services/digestPick.test.ts',
  'src/services/digestCurveNote.test.ts',
  'src/services/flyBuiltDesign.test.ts',
  // Fin root fillets (C-B14): .ork reopen and the .rkt/.CDX1 loss notes.
  'src/components/PropertyPanel.fillets.test.tsx',
  'src/services/filletExport.test.ts',
  // S3a-1 (audit 2026-10-17): an unknown cross-section opens through importOrk into the panel.
  'src/components/PropertyPanel.finPrintScope.test.tsx',
  // Dec21:S3a-b1: motor picks after an edit, with an .ork save and reopen between them.
  'src/components/PropertyPanel.statedWeight.test.tsx',
  // C-A3: the bundled example rockets open through importOrk.
  'src/App.examples.test.tsx',
  'src/components/ExampleDesignsDialog.test.tsx',
  'src/components/LaunchPanel.test.tsx', // row 191: imports a .CDX1 to check the launch-pressure provenance
  'src/data/exampleDesigns.test.ts',
  'src/data/exampleMaterials.test.tsx',
  // Flight-data bundle: its design.ork is read back through the importer.
  'src/components/FlightDataBundleDialog.test.tsx',
  'src/services/flightDataBundle.test.ts',
  // N045: vent / marking holes round-trip as .ork tube metadata.
  'src/services/tubeHoles.test.ts',
  // S7c-2 (C3): an imported rounded freeform fin's unused fillet material stays off the build sheet.
  'src/services/designPrintReport.test.ts',
];

/** Files that call an importer but are NOT run twice, each with the reason. */
export const XML_JS_EXCLUDED = {
  'src/components/RealFlights.test.tsx':
    'its files are Blue Raven CSV logs and the JSON archive of real flights; no design or motor file, no XML',
  'src/services/batchSweep.test.ts': 'opens one committed .CDX1 with the JS parser set in the test itself, only to have a design to '
    + 'sweep with a nozzle exit of 0; the importer suites above read that file under both parsers',
  'src/components/FlyScreen.test.tsx': 'opens one shipped example only to have a design to fly; the importer suites above read it under both parsers',
  'src/components/BatchSimulate.sweep.test.tsx': 'opens one shipped example only to have a design to sweep; the importer suites above read it under both parsers',
  'src/App.catalogueCheck.test.tsx': 'mocks the Open reader to let two designs reuse a mount ID when checking notice retirement.',
  'src/services/headless.node.test.ts': 'installs the JS parser explicitly to test the public headless path in plain Node without browser globals',
  'src/services/exitWidth.node.test.ts': 'installs the JS parser explicitly to fly a stated nozzle exit through the headless path in plain Node',
  'src/services/simulateFile.series.test.ts': 'installs the JS parser explicitly in plain Node to test the public headless series options',
  'src/services/uiBounds.tester.test.ts': 'optionally measures numeric bounds in local tester files; the headless '
    + 'import and parser parity are covered by the committed fixtures above',
  'src/tree/referenceRadius.corpus.test.ts': 'measures app/kernel MAXIMUM reference radii after the normal open with bundled '
    + 'presets; importer parity is covered by the suites above, so repeating 139 corpus builds adds cost without a new oracle',
  'src/components/DesignConfirms.test.tsx': 'renders the design questions with mocked File objects (new File([], "Next.ork")) and '
    + 'never calls an importer or parses XML',
  'src/components/RecentDesignsDialog.test.tsx': 'passes mocked File objects through the chooser callback '
    + 'without calling an importer or parsing XML',
  'src/App.simulate.test.tsx': 'holds the mounted app and the headless Launch to the same flight; BOTH sides '
    + 'parse with the same parser, so a second run tests nothing the importer suites and simulateFile.test.ts '
    + '(above) do not, at the cost of a full app mount per case',
  'src/services/shareLink.test.ts': 'encodes and decodes the link payload as text and never parses it: no importer '
    + 'and no XML parser is reached (the scan counts encodeShareFragment( as reaching one, which is true of the App '
    + 'suites that then open the link)',
  'src/App.flight.test.tsx': 'drives the whole app through a flight; it opens files only to have a design, '
    + 'and the importer suites above cover what it would parse',
  'src/App.save.test.tsx': 'presses every Save and Export entry; its imports read back what the app itself '
    + 'wrote, which the round-trip suites above already cover under both parsers',
  'src/App.saveCollision.test.tsx': 'drives every writer over the saved design file; it opens one fixture only '
    + 'to have a second document, and the importer suites above cover what it would parse',
  'src/App.surfaceFinish.test.tsx': 'opens one small file only to have its caution on the notice bar while a part '
    + 'is edited; the readers and their density note are pinned in the importer suites.',
  'src/App.longitudeCheck.test.tsx': 'mounts the app to prove the longitude row is wired to a real open; the '
    + 'reading itself is orkLongitude.test.ts (above), which runs under both parsers',
  'src/services/lemivSweep.test.ts': 'a measurement driver that prints a sweep of simulated flights; it opens '
    + 'one fixture, which the golden test already holds to Chrome',
  'src/services/motorDigest.census.test.ts': 'a measurement driver (scripts/digest-census.mjs) that skips unless '
    + 'its manifest is named; it opens local-only designs, never run in npm test',
};

/** The setup file that installs the JS parser for that project. */
export const XML_JS_SETUP = 'src/services/xmlParseJs.setup.ts';
