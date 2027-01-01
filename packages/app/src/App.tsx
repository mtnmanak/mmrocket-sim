import { DEFAULT_SAFETY_LIMITS, effectiveSafetyLimits, formatSafetyLimit, nonDefaultSafetyLimits } from './services/safetyLimits.js';
import { ignitionDefaultFor } from './services/ignitionDefault.js';
import { CompactAeroMarker, WorkspaceBar } from './components/WorkspaceBar.js';
import { noteField, noteText } from './services/noteField.js';
import { motorLinkParams, type MotorLinkParams } from './services/motorLink.js';
import { planMotorLink, motorLinkMayReplace, motorLinkLoadFailure, type LinkNote } from './services/motorLinkOpen.js';
import { linkResultCurrent } from './services/motorLinkFlight.js';
import { hasRollForcing } from './services/revisionInertia.js';
import { useMotorLinkFlight } from './hooks/useMotorLinkFlight.js';
import { catalogueCheckSettled } from './services/catalogueAutoCheck.js';
import { loadMotorForMount } from './services/motorLoad.js';
import { ConfigStabilityRange } from './components/ConfigStabilityRange.js';
import { DesignPrintReport } from './components/DesignPrintReport.js';
import { designPrintHtml } from './services/designPrintReport.js';
import { displayMaxDiameter } from './services/schematicExport.js';
import { designCdOf } from './services/designCd.js';
import { LaunchOverrideWarning } from './components/LaunchOverrideWarning.js';
import { automaticIgnitionAtLaunch, describeFlightOverrides, recordFlightOverrides, type FlightOverrideSummary } from './services/flightOverrideSummary.js';
import { flightVitals } from './services/flightVitals.js';
import { DesignConfirms } from './components/DesignConfirms.js';
import { RecentDesignsDialog } from './components/RecentDesignsDialog.js';
import { rememberRecentDesign } from './services/recentDesigns.js';
import { assignMotorRecords, planMotorAssignment, retireLoadoutNote } from './services/motorAssignment.js';
import { otherMountMotor, otherMountPlan, otherMountShape, otherMountStageChanges, otherMountStagesHold,
  restoreOtherMounts, restoreOtherMountStages } from './services/otherMountLoad.js';
import { OtherMountOffer } from './components/OtherMountOffer.js';
import { prepareOrkExport, exportMotorsMap as assembleExportMotors,
  flightExportInput as assembleFlightExportInput } from './services/exportAssembly.js';
import { OpenMotorDialog } from './components/OpenMotorDialog.js';
import { applyOpenMotorChoices, collectOpenMotorIdentities, commitOpenMotorChoices, refreshOpenMotorFileIds, type OpenMotorIdentity, type OpenMotorState } from './services/openMotorChoices.js';
import { activeFlightOverrides, holdsOverrides, overrideFor, resolveFlightState, resetOverride, setOverride, sparsify,
  workingSettingsOwnOverrides, isWorkingSettings, inactiveStageNames, stageActivenessWith, useOverrideEverywhere as applyOverrideEverywhere } from './services/flightState.js';
import type { ComponentFlightTuple } from './services/flightOverrideText.js';
import { deploymentTuple } from './services/foreignConfigLayers.js';
import type { DeploymentTuple, FlightOverrides, FlightTree, IgnitionTuple, SeparationTuple } from './model/design.js';
import { matchingRecoveryEvents } from './services/recoveryFlight.js';
import { chargeSource } from './services/chargeSource.js';
import { typedCharge, withTypedCharge, type ChargeTypedStore } from './services/chargeCalculator.js';
import type { ChargeCalculatorHost } from './components/ChargeCalculator.js';
import { editProfileSurface } from './services/windProfile.js';
import { FlightLoadStats } from './components/FlightLoadStats.js';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type {
  ComponentNode,
  ComponentType,
  FlightResult,
  MotorSpec,
  OrkRocket,
  RocketTree,
} from '@online-openrocket/engine';
import { BatchSimulate, batchUnavailableReason } from './components/BatchSimulate.js';
import { batchMotorIds } from './services/batchSweep.js';
import { ConfigOverview } from './components/ConfigOverview.js';
import { ConfigPartEditors, overrideScopeText, type FlightEditScope } from './components/ConfigPartEditors.js';
import { addDeploymentCharge, assignDeploymentCharge, chargePlan, deploymentChargeDetails, editDeploymentCharge, removeDeploymentCharge } from './tree/deploymentCharges.js';
import { MountIgnitionField } from './components/MountIgnitionField.js';
import { ConfigPanel } from './components/ConfigPanel.js';
import type { LongitudeReview } from './components/LongitudeCheck.js';
import { Icon } from './components/Icon.js';
import { LazyDialog } from './components/LazyDialog.js';
import { FirstRunTour } from './components/FirstRunTour.js';
import { ScreenModeSwitch } from './components/ScreenModeSwitch.js';
import { FlyScreen } from './components/FlyScreen.js';
import { ComponentTree } from './components/ComponentTree.js';
import { FlightCharts } from './components/FlightCharts.js';
import { FlightExportLayoutEditor, type ExportLayoutDraft } from './components/FlightExportLayoutDialog.js';
import type { PlotNameDraft } from './components/SavedFlightPlots.js';
import { DragPanel } from './components/DragPanel.js';
import { kernelSimOptions, hasLaunchGuides, LaunchPanel, PANEL_TIME_STEP_FLOOR_S, type LaunchConditions } from './components/LaunchPanel.js';
import { MACH_AUTO_THRESHOLD, MACH_BARROWMAN_MARGIN_THRESHOLD } from './services/machProbe.js';
import { NoticeBar, type Notice, type NoticeSeverity } from './components/NoticeBar.js';
import { MeasuredMassBox } from './components/MeasuredMassBox.js';
import { MotorPadMass } from './components/MotorPadMass.js';
import {
  applyAllowance as applySolvedAllowance, bareWithoutAllowance, coveringCGOverride, coveringMassOverride, findAllowance, solveBallast,
  solePinnedStage, type BallastSolution,
} from './services/buildAllowance.js';
import { limitPatch } from './tree/sanitize.js';
import { MotorPicker } from './components/MotorPicker.js';
import { pluggedMotorPickAdvice, zeroDelayRecoveryAdvice } from './services/flightAdvisories.js';
import { openModalCount, useMenuPopup } from './components/useDialog.js';
import { handoffFocus, handoffFocusAfterCommit, useFocusHandoff } from './components/useFocusHandoff.js';
import { NumField } from './components/NumField.js';
import { PropertyPanel, ScopedSurfaceFinish } from './components/PropertyPanel.js';
import { PreflightAudit } from './components/PreflightAudit.js';
import { SimHistory, SimRunDetails, type SimHistoryHandle } from './components/SimResults.js';
import { FlightDataBundleDialog, type FlightDataBundleSource } from './components/FlightDataBundleDialog.js';
import { RealFlights, useRealFlightDrafts } from './components/RealFlights.js';
import { createDraftStore } from './services/draftStore.js';
import { createRealFlightStore } from './services/realFlightStore.js';
import { freezeRealFlightSimulation, realFlightDefaults } from './services/realFlightComparison.js';
import { runStatus } from './services/runConfiguration.js';
import { DesktopPredictions } from './components/DesktopPredictions.js';
import {
  DesignStats, FlightStats, StatsChip, stabilityGlyphClass,
} from './components/StatTiles.js';
/**
 * three.js + @react-three is 205 KB gzipped — about a quarter of the initial
 * bundle — for a view that is NOT the default tab and exports nobody runs on
 * first load. Lazy here, and dynamic import() in the export handlers below, so
 * the design screen (and the launch field's cell signal) does not pay for it.
 */
const Rocket3D = lazy(() => import('./components/Rocket3D.js').then((m) => ({ default: m.Rocket3D })));
const ExampleDesignsDialog = lazy(() => import('./components/ExampleDesignsDialog.js').then(m => ({ default: m.ExampleDesignsDialog })));
/**
 * The user guide (data/userGuide.ts) and the changelog (changelog.ts) are the
 * two biggest texts in the app — 270 KB and 461 KB of source at v0.140, and
 * both grow every release — and nothing on the design or flight screens reads
 * either (audit 2026-09-22, row 510). Lazy, so each is a chunk of its own that
 * the page loads the first time it opens (the service worker precaches it with
 * the rest of the build); LazyDialog stands in, in the real dialog's box and
 * under its name, while it loads, and catches a chunk that fails to download.
 * Nothing that loads at startup may import either dialog or its text, or the
 * chunk folds back into the entry: App.lazyDialogs.test.tsx checks that the
 * app's startup does not load them, and the build fails if the entry chunk
 * carries them (scripts/lazy-chunks.mjs).
 */
const GuideDialog = lazy(() => import('./components/GuideDialog.js').then((m) => ({ default: m.GuideDialog })));
const ChangelogDialog = lazy(() => import('./components/ChangelogDialog.js').then((m) => ({ default: m.ChangelogDialog })));
import { TreeSchematic } from './components/TreeSchematic.js';
import { AftView } from './components/AftView.js';
import { View3DBoundary, isChunkLoadError } from './components/View3DBoundary.js';
import { CHUNK_LOAD_GUIDANCE } from './services/lazyLoadFailure.js';
import { PanelBoundary } from './components/PanelBoundary.js';
import { designationForMotorIdentity, mountedDelayEntry, mountedMotorName, motorTooltip, restoreConfigLabels, restoreMotorLabels } from './services/motorLabels.js';
import { recordedPrimaryMountId } from './services/batchLoadout.js';
import { MOTOR_DB_DATE, getCatalogue, getCatalogueOverlay, subscribeCatalogue, type CatalogueChange, classLabel, diameterClass, namedDelayChoices } from './services/motorDb.js';
import { useCatalogue } from './components/useCatalogue.js';
import { loadCatalogueMotor, matchImportedMotor } from './services/motorMatch.js';
import { changedMotorsInDesign, designChangeLine, restoreCatalogueChanges, restoreCatalogueOverlay } from './services/catalogueOverlay.js';
import { subscribeCatalogueCheckResult } from './services/catalogueAutoCheck.js';
import { PreferencesDialog } from './components/PreferencesDialog.js';
import { SiteBand, SiteBandFooter } from './components/SiteBand.js';
import { MMR_NAV_FALLBACK, useMmrNav } from './services/useMmrNav.js';
import { AERO_NAME, aeroChoiceOf, effectiveAero, usePrefs, type AeroChoice } from './prefs/PrefsContext.js';
import { UnitChip } from './components/UnitChip.js';
import { noticeQuantity, fmtSi, INITIAL_UNITS } from './prefs/units.js';
import type { FlownAutoDelays } from './services/orkExportMotors.js';
import { withAuto, withDelay, withPlugged } from './services/mountDelayEdits.js';
import { delayMountsOf, resolutionMatchesPolicy } from './services/autoDelaySolver.js';
import { adjustableDelayRange, delayConstraint, delayPolicy, fixedPluggedOnly, isCustomAdjustableDelay, policyDelayOptions, revisedFixedDefault } from './services/motorDelayPolicy.js';
import { FixedMotorDelayPicker } from './components/FixedMotorDelayPicker.js';
import { autoDelayCardText } from './components/MountDelayReport.js';
import { installedMounts, reflyRun } from './services/flightRunner.js';
import { prepareSharedFlight, type BundleReplay } from './services/sharedFlight.js';
import { flyBuiltDesign } from './services/simulateDesign.js';
import { flyImpulseBand, type ImpulseBand } from './services/impulseBand.js';
import type { FinishComparison } from './services/finishComparison.js';
import { flightDesignFingerprint } from './services/designFingerprint.js';
import { buildDesign, designSafetyInfo, KERNEL_HANDLES, type DesignBuild } from './services/buildDesign.js';
import { preflightAudit, readAuditMasses } from './services/preflightAudit.js';
import { loadExMotorExportLibrary, loadExMotors, subscribeExMotors } from './services/exMotors.js';
import { asymmetricThrustWarnings } from './services/asymmetricThrust.js';
import { autoDelaySaveNote, exportOrk, importOrk, NEWER_ORK_FORMAT_PREFIX, ORK_MACH_ALT_LOSS, type MeasuredFigures, type OrkMotorRef } from './services/orkFile.js';
import {
  decodeShareFragment, encodeShareFragment, hasSharePayload, shareLinkOpenFailure,
} from './services/shareLink.js';
import { exportRkt, rktComponentInfo } from './services/rocksimFile.js';
import { loadPresets } from './services/presets.js';
import { componentCsv, componentMassWithChildren, componentTable } from './services/componentTable.js';
import { CSV_BOM, GLB_MIME, rocketDisplayName, rocketFileStem } from './services/fileName.js';
import { offeredDesignFileName, designFileLabel, designFileTitle, documentTitle, openedDesignFileRef, savedDesignFileRef, type DesignFileRef } from './services/designFileName.js';
import { afterFileSaves, holdFileSave, isSavingFile, onCompletedSave, onExportDownloadFallback, saveFile, saveOutcomeNote, type SaveOutcome } from './services/saveFile.js';
import { tableToXlsx, XLSX_MIME } from './services/xlsx.js';
import { exportCdx1, loadRasaeroMotorNames, rasaeroMotorNamesReady } from './services/rasaeroFile.js';
import { cdx1StageFigures } from './services/cdx1StageFigures.js';
import { checkFormatLossOf, checkFormatLossSafely, formatPhrase, lossItems, nativeSaveNote, type CheckedFormatLossReport, type FormatLossInput, type FormatLossReport, type LossyFormat } from './services/formatLoss.js';
import { gateLossySave, lossySaveStatus, replacementLossNote, type LossySaveMark } from './services/lossySave.js';
import {
  flushSession, heldSession, loadSession, allowSessionReplacement, sessionUnreadable, onSessionConflictChange, onSessionSaveStateChange, saveSessionDebounced,
  sessionConflicted, sessionPredatesThisBuild, sessionSaveFailing, takeOverSession, versionEarlierThan, type SessionState,
} from './services/session.js';
import {
  AERO_MODEL_CHANGED, BARROWMAN_TRANSONIC_MARGIN_NOTE, aeroModelLabel, barrowmanMach2Evidence, changedSinceRun,
  currentModelLabel, formatFlightChartLabel, formatRunWhenProse, formatStability, describeRunChanges, LEGACY_RUN_MATCH_UNCHECKED,
  delaysAtCurrentMounts, hasAerodynamicForce, hasLoadedCg, mainFlightStoppedClimbing, previousAutoDelayRuns, shownStability, replayMountsForRun, runMatchesDesign, runMatchesModel, runMatchesReplayDesign, runMatchesSessionDesignKey,
  runStoppedEarly, storedSimCost,
  type DesignMatchKey, type MotorMeta, type SimRun,
} from './services/simReport.js';
import { APP_HYBRID_BAND, type AeroProvenance } from './services/aeroProvenance.js';
import { Note, type NoteTier } from './components/Note.js';
import { formatWarningText, staticWarningKey, staticWarningTier, warningAckOf } from './services/simWarnings.js';
import { flightDangerAlert, previousFlightOf } from './services/noteArrangement.js';
import { ackId, acknowledge, highestWarningAckNodeId, preserveWarningAcks, unacknowledge, warningAcksOf, withoutWarningAcks, type AckKey } from './services/warningAck.js';
import type { WarningAckControls } from './components/WarningNotes.js';
import { NotesBlock } from './components/NotesBlock.js';
import { knownNoteType } from './services/noteTypes.js';
import { StaticWarning } from './components/WarningCode.js';
import { railInterferenceFindings } from './tree/mountAngle.js';
import {
  addRun, patchStoredRunReport, stampRunDesignFingerprint, withUnstoredFingerprint, type RunReportPatch, appendImportedRuns, dismissRunHistoryRecovery, loadRuns, MAX_RUNS, runHistoryWriteFailure, runHistoryRecovery, runsEvictedByLastWrite, runsUnsavedByLastWrite, runsEvictedForUndoByLastWrite,
} from './services/simStore.js';
import { APP_VERSION } from './version.js';
import { useVersionCheck } from './services/versionCheck.js';
import { applyUpdate, SAVE_BEFORE_RELOAD, setIsUntouched, setReloadHold, settleReloadHold, useSwUpdate } from './services/swUpdate.js';
import { pageActivity } from './services/pageActivity.js';
import { DebugLogDownload } from './components/DebugLogDownload.js';
import { knownIgnitionEvent, knownUnlitIgnition } from './services/ignitionEvent.js';
import { sessionDebugLog } from './services/sessionDebugLog.js';
import { offlineStatusText, useOfflineStatus } from './services/offlineStatus.js';
import { hasIgnitionSourceStage,
  addStage, nozzleStages, nozzleEditableStageIds, applyStageNozzles, autoDelayBox, duplicateNode, findNode, freshId, pasteSubtree,
  hasParallelStage, ignitionChargeContext, missingIgnitionCharge, motorMountPaths, motorMounts, moveNode,
  isPristineDefault, mountCountNote, mountMotorCount, mountName, nameOr, removeNode, stageIndexOf, stages,
  suppressingAncestor, updateAllNodes, updateNode, updateSubtreeNodes,
 } from './tree/treeModel.js';
import { positionOf } from './tree/position.js';
import { num, numOpt, numOrNull } from './tree/nodeNum.js';
import { boundedNozzleDiameter } from './tree/nozzles.js';
import {
  flightDataForExport as flightDataForExportPure, flownAutoDelays, planSummaryImport, summaryImportCounts, summaryDocument,
} from './services/orkFlightData.js';
import { sameStoredFlight, warningMergeNotes } from './services/storedRunIdentity.js';
import { motorLengthLimit } from './tree/motorLength.js';
import { noBoreReason } from './tree/motorRoom.js';
import { MotorLengthReadout } from './components/MotorLengthField.js';
import { NozzleField } from './components/NozzleField.js';
import { autoAlignFinSets } from './tree/finAlign.js';
import { meshExportNotes } from './services/meshExportNotes.js';
import { addNewComponent } from './services/addComponent.js';
import { convertShrouds, type ShroudCandidate } from './tree/shroudConvert.js';
import { mountBore } from './tree/scaleRocket.js';
import { hasAssumedMotorBore } from './services/assumedBore.js';
import { designNotices, type HeldNote } from './services/notices.js';
import { groupOf, groupText, highestTier, infoLine, tierLines, noteFlags, pluggedMotorText, type ImportNote, type NoteGroup } from './services/importNotes.js';
import { isStatedGuideNote, statedGuideNotes } from './services/statedGuides.js';
import { motorFitWarnings } from './services/motorFitWarnings.js';
import { dismissLegacyPositions, preserveLegacyPositionCheck } from './services/legacyPositionCheck.js';
import {
  legacyPadMassWrite, restoredPadMassNote, typedPadMass, type PadMassText,
} from './services/padMassReconcile.js';
import { massTextFor, padMassTextFor, statedWeightTextFor } from './services/unitText.js';
import {
  assignedMotorsOf, currentSetKeyOf, designBuildInputOf, effectiveSupersonicOf, filePrimaryOf, hardwareDeltaKgOf,
  flightBuildKeyOf, launchPrimaryOf, legacyPadMassStepOf, mountNamesOf, physicsKeyOf, provenanceKeyOf, refusedMountIdsOf,
} from './services/designDerivation.js';
import { mountedNozzleExit, stageMotors } from './services/nozzleFollow.js';
import { loadNozzleDb, nozzleDbFailed, nozzleDbRevision, publishedExitSync, subscribeNozzleDb, nozzleForMotorId, nozzleForMountedEx } from './services/nozzleDb.js';
import { barometricRunAtmosphere } from './services/barometricAltitude.js';
import { nozzleLoadCaution, withFlownNozzles } from './services/flownNozzles.js';
import { stableJson, designFingerprint, type DesignSnapshot } from './services/dirtyState.js';
import { lookupTable } from './services/xmlUtil.js';
import { ownEntry } from './services/ownEntry.js';
import { autoDelayConfigKey, autoDelayHardwareKey, autosavedDesignFile, recoveryJsonReceipt, verifiedAutosaveDelays } from './services/autosaveBackup.js';
import { designStateFromSession, type RankedPadMass } from './services/sessionRestore.js';
import { createSequencer } from './services/latestWins.js';
import { throwIfAborted } from './services/abortSignal.js';
import { designFileOpenFailure, designFileTooLarge, openDesignFile } from './services/designFile.js';
import { applyCatalogueCurveChoice, fetchMotorSpec, filedCurveTotals, heldCurveTotals, specFileThrusts, type RepairedMotorSpec } from './services/thrustcurve.js';
import {
  recoveryMass, recoveryMassByStage, recoveryMassTitle, type RecoveryByStage, type RecoveryMass,
} from './services/recoveryMass.js';
import {
  catalogueMotorMass, flownSpec, LEGACY_PAD_MASS_KEY, motorIdentity,
} from './services/hardwareMass.js';
import {
  migrateLegacyPadMass, stripPadMass, scaleConfigStageMass,
  stripRefPadMass, syncActiveConfig, withoutStoredRef, withActiveConfigTreeSynced, withActiveConfigSynced,
  createLoadedConfig, duplicateActiveConfig, renameConfig, deleteConfig, editedConfigNozzles, ownStatedNozzles,
} from './services/configSync.js';
import {
  reconcileAllIncludedMotors, OVERRIDE_INCLUDES_MOTOR, STATED_STAGE_FIGURES,
} from './services/statedLaunchWeight.js';
import { RecoverySizingPanel } from './components/RecoverySizingPanel.js';
import {
  appliedFileDelayNotes, applyConfigSwitchPlan, applyImportPlan, attachedSet, configurationImportNotes, configOntoTree, isFileDelayNote, isMotorOpenCaution, motorOpenCautions, openShareLink,
  bindPluggedMotorNote, planConfigSwitch, planImport, planNewDesign, resolveImportMotors, starterMotorMayLand, type ImportedDesign,
} from './services/importApply.js';
import { ScaleDialog } from './components/ScaleDialog.js';
import { WeatherDialog } from './components/WeatherDialog.js';
import { APPLY_KEYS, applyProposal, carryWeatherProvenance, undoApply, weatherAfterUndo, weatherDialogSource, withSigmaEstimate, type WeatherSnapshot } from './services/weatherSnapshot.js';
import { useTreeHistory } from './hooks/useTreeHistory.js';
import { DesignNotesPanel, emptyRevisionDraft } from './components/DesignNotesPanel.js';
import { togglePartVisibility } from './tree/partVisibility.js';
import { useNozzleFollow } from './hooks/useNozzleFollow.js';
import { useFlightHandleHold } from './hooks/useFlightHandleHold.js';
import { useRelaunchLatch } from './hooks/useRelaunchLatch.js';
import { useAfterMount } from './hooks/useAfterMount.js';
import { useDesignDirty, type PreRankRestore } from './hooks/useDesignDirty.js';
import { useFirstRunTour } from './hooks/useFirstRunTour.js';
import { HERO_CHIP_RESERVE, useHeroDrawer } from './hooks/useHeroDrawer.js';
import { useWorkspaceTab } from './hooks/useWorkspaceTab.js';
import { useExportAttempt } from './hooks/useExportFeedback.js';
import { loadoutRefusalMessage, savedConfigLabel, type MountMotor, type SavedConfig } from './model/design.js';

import './styles.css';

// Static save-format metadata, shared by every render (audit 2026-10-11, S2-8).
/**
 * What the picker's file-type dropdown says, and the MIME each format is
 * offered under. A blanket application/octet-stream made every save look
 * like the same anonymous binary in the dialog.
 */
const FORMAT_INFO: Record<string, { mime: string; description: string }> = {
  ork: { mime: 'application/octet-stream', description: 'OpenRocket design' },
  rkt: { mime: 'application/octet-stream', description: 'RockSim design' },
  CDX1: { mime: 'application/xml', description: 'RASAero II design' },
  obj: { mime: 'text/plain', description: 'Wavefront OBJ geometry' },
  glb: { mime: GLB_MIME, description: 'glTF binary 3D model' },
  stl: { mime: 'application/octet-stream', description: 'STL 3D shell' },
  csv: { mime: 'text/csv', description: 'Comma-separated values' },
  xlsx: { mime: XLSX_MIME, description: 'Excel workbook' },
};

// Public feedback tracker — ONE tracker for the site and all tools
// (adjudicated 2026-08-11).
// Standing rulings: GitHub links open a NEW TAB; mailto does not; plain
// browse links go to /issues, /new only where the user already has a
// concrete bug (these buttons are exactly that context).
//
// These constants are now the FALLBACK: the Nav Contract publishes the same
// four routes (`nav.feedback`), so a tracker move is a site-side edit that
// every tool picks up on the next load. They stay here because the band's
// data can be a build-time snapshot and the Feedback menu must work either way.
const FEEDBACK_REPO = 'https://github.com/mtnmanak/mountainmanrockets-feedback';
const FEEDBACK_EMAIL = 'admin@mountainmanrockets.com';
// NO `&tool=` PARAMETER. GitHub prefills issue-form fields from query
// parameters ONLY for `input` and `textarea` types, and `tool` is a required
// DROPDOWN — passing it does nothing at all, silently. `version` is a plain
// input, so that one really does arrive filled in. See the prefill table in
// the feedback-tracker ruling before adding anything here.
const feedbackIssueUrl = (template: string) =>
  `${FEEDBACK_REPO}/issues/new?template=${template}`;

/**
 * Stamp the running build onto a bug-report URL. Uses the URL API rather than
 * string concatenation because the base may come from the contract, where a
 * future revision could drop or reorder the query string — and it must never
 * clobber `?template=`, without which GitHub bounces the filer to the template
 * chooser and drops every parameter on the way.
 */
const withVersionParam = (url: string) => {
  try {
    const u = new URL(url);
    u.searchParams.set('version', `v${APP_VERSION} beta`);
    // URLSearchParams serializes a space as "+" (form encoding). Percent-
    // encoding is what this app shipped before and what reads unambiguously
    // in a GitHub prefill, so put it back.
    u.search = u.search.replace(/\+/g, '%20');
    return u.toString();
  } catch {
    return url;
  }
};

/**
 * Pre-v0.005 the max-motor-length input lived in the motor browser's filters
 * — seed the rocket-level value from there so nobody has to re-enter it.
 */
function legacyMaxMotorLength(): number | null {
  try {
    const raw = localStorage.getItem('online-openrocket.motor-filters.v1');
    const v = raw ? (JSON.parse(raw) as { maxLength?: unknown }).maxLength : null;
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * Resolves in the task after the frame React just committed has PAINTED —
 * run a synchronous simulation only after awaiting this, or the busy state
 * never shows. rAF alone does NOT do it: rAF callbacks run at the START of a
 * frame, before style/layout/paint, so the "Simulating…" label React just
 * committed was still unpainted when the synchronous flight began — the
 * button appeared frozen mid-click. rAF-then-task waits for the frame to
 * paint and resumes in the next task. (BatchSimulate always got this right,
 * with a bare setTimeout — which is why its progress bar moves.)
 */
const afterPaint = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));

// Empirical flight-data collection (open-items §4): longitude is outside the
// physics comparison key, but charts and downloads must share the recorded site.
function replayLaunchFor(run: SimRun, launch: LaunchConditions): LaunchConditions {
  return run.exportContext
    ? { ...launch, longitudeDeg: run.exportContext.launch.longitudeDeg, maxFlightTimeS: run.maxFlightTimeS }
    : { ...launch, maxFlightTimeS: run.maxFlightTimeS };
}

type FileNote = HeldNote & {
  motorAnswer?: { revision: object; provisional: ImportNote[]; confirmed: ImportNote[] };
};

/** A motor answer can replace the answered records and recalculate ignition on other mounts. */
type MotorAnswerMountChanges = { mountIds: string[]; ignitionIds: string[] };
type MotorAnswerConfigChanges = MotorAnswerMountChanges & { nozzleIds: string[]; stagingNotesChanged: boolean };

/** The history entries hold the motor records on both sides of these edits. */
type MotorHistoryRevision = {
  correction?: { previous: MotorHistoryRevision; mountIds: string[]; configId: string | null };
  answer?: MotorAnswerMountChanges & { previous: MotorHistoryRevision; configId: string | null;
    configs: Map<string, MotorAnswerConfigChanges> };
  curve?: { previous: MotorHistoryRevision; mountId: string; configId: string | null;
    motorId: string; fileThrusts: number[]; asFiled: boolean };
};

function changedMotorEntries<T>(before: Record<string, T> = {}, after: Record<string, T> = {}): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(id => ownEntry(before, id) !== ownEntry(after, id));
}

function recordedIgnition(motor?: MountMotor, ref?: OrkMotorRef) {
  return motor?.ignition ?? { event: ref?.ignitionEvent, delay: ref?.ignitionDelay };
}

function changedAnswerMounts(
  beforeMotors: Record<string, MountMotor>, afterMotors: Record<string, MountMotor>,
  beforeRefs: Record<string, OrkMotorRef> | undefined, afterRefs: Record<string, OrkMotorRef> | undefined,
  answered: ReadonlySet<string> | undefined,
): MotorAnswerMountChanges {
  const changed = new Set([...changedMotorEntries(beforeMotors, afterMotors), ...changedMotorEntries(beforeRefs, afterRefs)]);
  const mountIds: string[] = [];
  const ignitionIds: string[] = [];
  for (const id of changed) {
    if (answered?.has(id)) {
      mountIds.push(id);
    } else {
      const before = recordedIgnition(ownEntry(beforeMotors, id), ownEntry(beforeRefs, id));
      const after = recordedIgnition(ownEntry(afterMotors, id), ownEntry(afterRefs, id));
      if (before.event !== after.event || before.delay !== after.delay) ignitionIds.push(id);
    }
  }
  return { mountIds, ignitionIds };
}

function restoreAnswerMounts(
  motors: Record<string, MountMotor>, refs: Record<string, OrkMotorRef>,
  savedMotors: Record<string, MountMotor>, savedRefs: Record<string, OrkMotorRef>,
  { mountIds, ignitionIds }: MotorAnswerMountChanges,
) {
  const restoredMotors = restoreMotorEntries(motors, savedMotors, mountIds);
  const restoredRefs = restoreMotorEntries(refs, savedRefs, mountIds);
  for (const id of ignitionIds) {
    const ignition = recordedIgnition(ownEntry(savedMotors, id), ownEntry(savedRefs, id));
    const motor = ownEntry(restoredMotors, id);
    const ref = ownEntry(restoredRefs, id);
    const event = knownIgnitionEvent(ignition.event);
    if (motor && event !== null) restoredMotors[id] = { ...motor, ignition: { event, delay: ignition.delay ?? 0 } };
    if (ref) restoredRefs[id] = { ...ref, ignitionEvent: ignition.event, ignitionDelay: ignition.delay };
  }
  return { motors: restoredMotors, refs: restoredRefs };
}

function restoreMotorEntries<T>(current: Record<string, T>, saved: Record<string, T>, ids: readonly string[]): Record<string, T> {
  const restored = lookupTable(current);
  for (const id of ids) {
    if (Object.hasOwn(saved, id)) restored[id] = saved[id]!;
    else delete restored[id];
  }
  return restored;
}

function withFileNoteGroup(note: FileNote | null, group: NoteGroup): FileNote {
  const severity = highestTier(group.lines) === 'information'
    && !group.lines.some(line => line.text.startsWith(NEWER_ORK_FORMAT_PREFIX)) ? 'info' : 'warn';
  return { ...note, group, text: groupText(group), severity: note?.severity === 'error' ? 'error' : severity };
}

function motorWaitsForExportNozzle(motor: MountMotor): boolean {
  const id = motor.meta.motorId;
  return !!id && !id.startsWith('ex:') && mountedNozzleExit(motor.meta, () => publishedExitSync(id)) === undefined;
}

/** A notice stays with this mount and configuration through delay edits. */
function catalogueMotorNoticeKey(configId: string | null, mountId: string, { spec, meta }: MountMotor): string {
  return JSON.stringify([configId, mountId, meta.motorId ?? motorIdentity(meta, spec.designation), meta.availableDelays,
    spec.times, specFileThrusts(spec), spec.masses, spec.length, spec.diameter, spec.cgX]);
}

export function App() {
  const {
    prefs, resolvedTheme, daylight,
    saveFailing: prefsSaveFailing, aeroOverride, setAeroOverride,
  } = usePrefs();
  // Daylight is the brand's LIGHT theme with a contrast layer on top (mmr-brand
  // SPEC §3.1): under it every --mmr-* token must resolve light, whatever the
  // user's theme, or a dark-theme user in Daylight gets dark brand values on a
  // white page.
  const themeAttr = daylight ? 'light' : resolvedTheme;
  // Keep the document-level ground and the browser-chrome tint in step with
  // the LIVE theme. index.html paints both before React mounts (no white
  // flash), but that inline write is once-per-load: without this, switching
  // theme or Daylight in-app left the stale color behind overscroll and in
  // the scrollbar-gutter strip until a full reload (review finding, v0.076).
  // Values MUST match --surface-0 in styles.css and the index.html script.
  // data-theme is mirrored onto <html> so the brand tokens' own selectors see
  // the app's choice; theme-color is left alone (brand navy, set in index.html).
  useEffect(() => {
    const root = document.documentElement;
    root.style.background = daylight ? '#ffffff' : resolvedTheme === 'light' ? '#f6faff' : '#03254f';
    root.setAttribute('data-theme', themeAttr);
  }, [resolvedTheme, daylight, themeAttr]);
  // "Am I on the current version?" — one cache-busted read of the deployed
  // version.json, plus on-demand and hourly checks on return. Never polls.
  const { state: updateState, recheck: recheckVersion } = useVersionCheck();
  const swUpdateState = useSwUpdate();
  useEffect(() => {
    if (swUpdateState.kind === 'downloading' || swUpdateState.kind === 'failed') recheckVersion('version-only');
  }, [recheckVersion, swUpdateState.kind]);
  const offlineState = useOfflineStatus();
  // Mountain Man Rockets site band + footer strip, and the feedback routes
  // below. ONE call for all three: the hook fetches once per mount, so the
  // contract is shared state, not three copies of the same request.
  const { nav: mmrNav, source: mmrNavSource } = useMmrNav(MMR_NAV_FALLBACK);
  const [showPrefs, setShowPrefs] = useState(false);
  // Restore the previous session (autosaved on every change) if one exists.
  // normalizeTree wraps pre-v0.009 flat trees in one stage. Lazy useState:
  // loadSession parses the whole tree — never re-run it on re-renders.
  const [loadedSession] = useState(loadSession);
  const [restored] = useState(() => designStateFromSession(loadedSession, { legacyMaxMotorLengthM: legacyMaxMotorLength(), units: prefs.units }));
  const session = restored.refused ? null : loadedSession;
  const [initialWarningAckDocument] = useState(() => ({
    id: typeof session?.warningAckDesignId === 'string' && session.warningAckDesignId
      ? session.warningAckDesignId : crypto.randomUUID(),
    reservedNodeId: session ? highestWarningAckNodeId(warningAcksOf(session.tree), session.warningAckReservedNodeId) : undefined,
  }));
  const warningAckDocument = useRef(initialWarningAckDocument);
  const { id: warningAckDesignId, reservedNodeId: warningAckReservedNodeId } = warningAckDocument.current;
  const restoringOtherWarningAckDesign = useRef(false);
  const [autosavePaused, setAutosavePaused] = useState(restored.refused);
  // Save-picker continuations can retain the render from before an open released the bytes.
  const autosavePausedRef = useRef(autosavePaused);
  autosavePausedRef.current = autosavePaused;
  const [confirmAutosaveReplacement, setConfirmAutosaveReplacement] = useState(false);
  const [autosaveReplacementAction, setAutosaveReplacementAction] = useState('starts a new design');
  const [autosaveDownloadError, setAutosaveDownloadError] = useState<string | null>(null);
  const autosaveReplacementAnswer = useRef<((continueOpening: boolean) => void) | null>(null);
  const autosaveReplacementSettled = useRef<Promise<number | null> | null>(null);
  const autosaveConsent = useRef<number | null>(null);
  const autosaveReplacementUnmounted = useRef(false);
  const askAutosaveReplacement = (action: string, linkOpenId?: number): Promise<number | null> => {
    if (autosaveReplacementUnmounted.current || autosaveReplacementAnswer.current) return Promise.resolve(null);
    if (!autosavePausedRef.current) return Promise.resolve(linkOpenId ?? openSeq.begin());
    setAutosaveReplacementAction(action);
    setAutosaveDownloadError(null);
    setConfirmAutosaveReplacement(true);
    const settled = new Promise<number | null>(resolve => {
      autosaveReplacementAnswer.current = accepted => {
        if (!accepted || (linkOpenId !== undefined && !openSeq.isCurrent(linkOpenId))) {
          resolve(null);
          return;
        }
        // Merely asking must retain an earlier accepted read and its consent.
        // Startup links already have an id; every later door claims one here.
        const openId = linkOpenId ?? openSeq.begin();
        autosaveConsent.current = openId;
        resolve(openId);
      };
    });
    autosaveReplacementSettled.current = settled;
    return settled;
  };
  const answerAutosaveReplacement = (continueOpening: boolean) => {
    const answer = autosaveReplacementAnswer.current;
    autosaveReplacementAnswer.current = null;
    setConfirmAutosaveReplacement(false);
    answer?.(continueOpening);
  };
  const [lateOpen, setLateOpen] = useState<((accepted: boolean) => void) | null>(null);
  const lateOpenAnswer = useRef<typeof lateOpen>(null);
  useEffect(() => {
    autosaveReplacementUnmounted.current = false;
    return () => {
      autosaveReplacementUnmounted.current = true;
      // StrictMode replays effects without removing the door or its question.
      // A real unmount still cancels before any async open may apply.
      queueMicrotask(() => {
        if (!autosaveReplacementUnmounted.current) return;
        const answer = autosaveReplacementAnswer.current;
        autosaveReplacementAnswer.current = null;
        autosaveConsent.current = null;
        answer?.(false);
        lateOpenAnswer.current?.(false);
      });
    };
  }, []);
  const [importedDocument, setImportedDocument] = useState(() => session?.importedDocument);
  // The autosave holds the PARSED design, not the file it came from, so a
  // design restored from a session another build wrote has never been through
  // this build's importer. Every file-reading fix we ship misses it silently.
  const [restoredByOlderBuild, setRestoredByOlderBuild] = useState(
    () => session !== null && sessionPredatesThisBuild(session));
  const [timeStepMigrated, setTimeStepMigrated] = useState(
    () => session?.timeStepWasClamped === true);
  // The step the migration replaced, so its notice can NAME the number — by
  // the time the notice renders, panel, session and autosave (~400 ms) all
  // hold 0.05 and the original survives nowhere else, so "if you want it
  // back" was a promise about a value the user could no longer find.
  // loadSession records it beside the flag. A value under the panel's floor
  // stays unnamed: the Time step field refuses it, and the notice must not
  // point at a field that cannot take what it names (same rule as the
  // importer's below-floor note in orkFile.ts).
  const timeStepMigratedFrom = (() => {
    const v = session?.timeStepClampedFromS;
    return v != null && Number.isFinite(v) && v >= PANEL_TIME_STEP_FLOOR_S ? v : null;
  })();
  // The design the session restores to, decided ONCE, by the same function
  // anything else that flies a stored session uses (services/sessionRestore.ts,
  // 2026-10-01): the tree normalized and its motor-length limits migrated, a
  // v0.116/v0.117 pad mass moved onto the primary, the core-first ranking, the
  // unmatched references and the third `measured` key. Every initializer below
  // reads from this one value, so they all key onto the SAME tree — a second
  // normalizeTree would mint ids that are not in it.
  const { restoreNotes, restoreNoteTiers, preLengthRestore } = restored;
  const initialTree = restored.state.tree;
  // C-A9: drafts belong to this design, independent of stage order and history.
  const [revisionDraft] = useState(() => createDraftStore(emptyRevisionDraft()));
  const [plotNameDraft] = useState(() => createDraftStore<PlotNameDraft | undefined>(undefined));
  const [exportLayoutDraft] = useState(() => createDraftStore<ExportLayoutDraft | undefined>(undefined));
  const [jigClearanceDrafts] = useState(() => createDraftStore<ReadonlyMap<string, number>>(new Map()));
  // Only crossing a Scale step restores configuration snapshots. An ordinary
  // tree undo (especially after Apply None) must not undo saved configuration edits.
  const scaleRevision = useRef<object>({});
  const layerRevision = useRef<object>({});
  /** Nozzle exits that typing added to a configuration: clearing the box removes only these. Stage ids are new on every open. */
  const typedExitEntries = useRef(new Set<string>());
  // None clears a detached working set permanently, without resetting tree history.
  const detachedHistoryEpoch = useRef<object>({});
  const flightEdit = useRef<{ owner: 'default' | 'detached' | { configId: string }; committed: boolean;
    lastTree: RocketTree; cancel?: () => void;
    design?: { id: string; fields: Map<string, { before: unknown; after: unknown }> };
  } | null>(null);
  const motorAnswerRevision = useRef<MotorHistoryRevision>({});
  const restoringMotors = useRef<Record<string, MountMotor> | null>(null);
  const [openMotorQuestion, setMotorQuestionState] = useState<{ identities: OpenMotorIdentity[]; openId: number; generation: number;
    stagingImport?: Pick<ImportedDesign, 'rktStaging' | 'configs' | 'sourceFormat'> } | null>(null);
  const motorQuestionPending = useRef(false);
  const setOpenMotorQuestion = (question: typeof openMotorQuestion) => {
    // File reading can finish before React commits the question it opened.
    motorQuestionPending.current = question !== null;
    setMotorQuestionState(question);
  };
  // The design tree and its undo/redo history (hooks/useTreeHistory.ts, audit
  // 2026-09-22 extraction #4). `onRestore` and `blocked` are read at call time,
  // so they may name what is declared further down. A tree off the stack is
  // flown under the motors mounted NOW, which are not on the stack, so its
  // nozzle is re-decided for them (`restoreNozzleFollow`) and its stated launch
  // weight reconciled (`spendSpentMarks`); `blocked` is the
  // flight-holds-a-handle gate.
  const {
    tree, treeRef, writeTree, setTree, commitStep: commitTreeStep, checkpoint: flightCheckpoint, undo, redo,
    selectedId, setSelectedId, treeElementRef,
    reset: resetHistory, canUndo, canRedo,
  } = useTreeHistory(initialTree, {
    onRefuse: (reason) => setFileNote(reason, 'warn', true, 'caution'),
    captureCompanion: (): { revision: object; configs: SavedConfig[]; motorRevision: MotorHistoryRevision; motorState: OpenMotorState;
      layerRevision: object; detachedOverrides: FlightOverrides; activeConfigId: string | null; detachedEpoch: object;
      warningDocument: typeof initialWarningAckDocument } => {
      stampNozzleHistoryTree(treeRef.current);
      return {
        detachedEpoch: detachedHistoryEpoch.current,
        warningDocument: warningAckDocument.current,
        layerRevision: layerRevision.current, detachedOverrides, activeConfigId,
        revision: scaleRevision.current,
        motorRevision: motorAnswerRevision.current,
        motorState: { mountMotors: mountMotorsRef.current, savedConfigs, unmatchedRefs: unmatchedRefsRef.current },
        configs: withActiveConfigTreeSynced(savedConfigs, activeConfigId, treeRef.current),
      };
    },
    restoreCompanion: ({ revision, configs, motorRevision, motorState, layerRevision: priorLayerRevision,
      detachedOverrides: priorDetached, activeConfigId: priorActiveId, detachedEpoch, warningDocument }) => {
      // New is a reversible tree step. Crossing it changes which design owns the drafts and notes.
      restoringOtherWarningAckDesign.current = warningDocument.id !== warningAckDocument.current.id;
      if (restoringOtherWarningAckDesign.current) {
        warningAckDocument.current = warningDocument;
        clearDocumentDrafts();
      }
      if (priorLayerRevision !== layerRevision.current) {
        layerRevision.current = priorLayerRevision;
        if (detachedEpoch === detachedHistoryEpoch.current && priorActiveId === activeConfigId) setDetachedOverrides(priorDetached);
        // Delete is not a history boundary (audit 2026-10-11, FC-4 fixup).
        // Its former owner's edits now belong to the detached working set.
        // None keeps the saved owner: restore that entry below, leaving None clear.
        else if (detachedEpoch === detachedHistoryEpoch.current && activeConfigId === null && priorActiveId !== null
            && !savedConfigs.some(c => c.id === priorActiveId)) {
          setDetachedOverrides(activeFlightOverrides(configs, priorActiveId, priorDetached));
        }
        setSavedConfigs(prev => prev.map(c => {
          const old = configs.find(row => row.id === c.id);
          if (!old) return c;
          // Dec21:A0922:34. Restore the stored exit, which can differ from the
          // tree when a replacement motor is loaded. None leaves its old row alone.
          const nozzles = c.id === activeConfigId && c.id === priorActiveId && detachedEpoch === detachedHistoryEpoch.current
            ? motorState.savedConfigs.find(row => row.id === c.id)?.nozzles : c.nozzles;
          return { ...c, deployments: old.deployments, separations: old.separations, ignitions: old.ignitions, nozzles };
        }));
      }
      // React has not installed these motors when onRestore runs (audit 2026-10-11, S2-3).
      restoringMotors.current = null;
      // A motor answer or a pick that corrects stated weight restores its loadout with the tree.
      const currentRevision = motorAnswerRevision.current;
      const undoCurve = currentRevision.curve?.previous === motorRevision ? currentRevision.curve : undefined;
      const redoCurve = motorRevision.curve?.previous === currentRevision ? motorRevision.curve : undefined;
      const curve = undoCurve ?? redoCurve;
      if (curve) {
        motorAnswerRevision.current = motorRevision;
        const update = (motors: Record<string, MountMotor>) => {
          const motor = ownEntry(motors, curve.mountId);
          if (!motor || motor.meta.motorId !== curve.motorId || specFileThrusts(motor.spec) !== curve.fileThrusts) return motors;
          const spec = motor.spec as RepairedMotorSpec;
          return { ...motors, [curve.mountId]: { ...motor,
            spec: applyCatalogueCurveChoice(spec, curve.motorId, spec.catalogueImpulseNs, undoCurve ? !curve.asFiled : curve.asFiled) } };
        };
        const detachedOwner = activeConfigId === null && curve.configId !== null && !savedConfigs.some(c => c.id === curve.configId);
        if ((curve.configId === activeConfigId || detachedOwner) && detachedEpoch === detachedHistoryEpoch.current) {
          const motors = update(mountMotorsRef.current);
          if (motors !== mountMotorsRef.current) {
            restoringMotors.current = motors;
            setMountMotors(motors);
          }
        }
        setSavedConfigs(prev => prev.map(c => c.id === curve.configId ? { ...c, motors: update(c.motors) } : c));
      } else if (motorRevision !== currentRevision) {
        const undoCorrection = currentRevision.correction?.previous === motorRevision ? currentRevision.correction : undefined;
        const redoCorrection = motorRevision.correction?.previous === currentRevision ? motorRevision.correction : undefined;
        const correction = undoCorrection ?? redoCorrection;
        const answer = currentRevision.answer?.previous === motorRevision ? currentRevision.answer
          : motorRevision.answer?.previous === currentRevision ? motorRevision.answer : undefined;
        const mountIds = correction?.mountIds ?? [];
        // Unloading every motor is a boundary, as for the detached settings: past it, the tree alone comes back.
        const acrossUnload = !!(correction || answer) && detachedEpoch !== detachedHistoryEpoch.current;
        motorAnswerRevision.current = motorRevision;
        setFileNoteState(note => {
          if (!note?.motorAnswer) return note;
          const answer = note.motorAnswer;
          const undoAnswer = answer.revision === currentRevision;
          if (!undoAnswer && answer.revision !== motorRevision) return note;
          if (correction && !note.group) {
            const line = undoAnswer ? undefined : answer.confirmed[0];
            return { ...note, text: line?.text ?? '', tier: line?.tier,
              severity: line?.tier === 'caution' ? 'warn' : 'info' };
          }
          const outgoing = new Set(undoAnswer ? answer.confirmed : answer.provisional);
          const incoming = undoAnswer ? answer.provisional : answer.confirmed;
          const group = groupOf(note);
          const lines = [...group.lines.filter(line => !outgoing.has(line)), ...incoming];
          return { ...withFileNoteGroup(note, { ...group, lines }), motorAnswer: answer };
        });
        const detachedOwner = answer && activeConfigId === null && answer.configId !== null && !savedConfigs.some(c => c.id === answer.configId);
        const workingConfig = answer && !detachedOwner && answer.configId !== activeConfigId
          ? motorState.savedConfigs.find(c => c.id === activeConfigId) : undefined;
        const workingChanges = answer && !detachedOwner && answer.configId !== activeConfigId
          ? answer.configs.get(activeConfigId ?? '') : answer;
        if (!acrossUnload && (!answer || workingChanges?.mountIds.length || workingChanges?.ignitionIds.length)) {
          const savedMotors = workingConfig?.motors ?? motorState.mountMotors;
          const savedRefs = workingConfig ? workingConfig.unmatchedRefs ?? {} : motorState.unmatchedRefs;
          const restored = workingChanges
            ? restoreAnswerMounts(mountMotorsRef.current, unmatchedRefsRef.current, savedMotors, savedRefs, workingChanges)
            : correction ? {
              motors: restoreMotorEntries(mountMotorsRef.current, savedMotors, mountIds),
              refs: restoreMotorEntries(unmatchedRefsRef.current, savedRefs, mountIds),
            } : { motors: savedMotors, refs: savedRefs };
          restoringMotors.current = restored.motors;
          setMountMotors(restored.motors);
          setUnmatchedRefs(restored.refs);
        }
        // Configuration names and deletions are not tree-history edits; keep
        // them when crossing a motor answer (audit 2026-10-11, S2-1).
        if (!acrossUnload) setSavedConfigs(prev => prev.map(c => {
          const old = motorState.savedConfigs.find(row => row.id === c.id);
          if (!old) return c;
          if (answer) {
            const changes = answer.configs.get(c.id);
            if (!changes) return c;
            const { motors, refs } = restoreAnswerMounts(c.motors, c.unmatchedRefs ?? {}, old.motors, old.unmatchedRefs ?? {}, changes);
            const nozzles = restoreMotorEntries(c.nozzles ?? {}, old.nozzles ?? {}, changes.nozzleIds);
            const unmatched = Object.values(refs).map(ref => ref.designation);
            return { ...c, motors, unmatchedRefs: unmatched.length || old.unmatchedRefs ? refs : undefined,
              unmatched: unmatched.length || old.unmatched ? unmatched : undefined,
              nozzles: Object.keys(nozzles).length || old.nozzles ? nozzles : undefined,
              ...(changes.stagingNotesChanged ? {
                stageMassNotes: old.stageMassNotes, stageMassNoteKinds: old.stageMassNoteKinds,
              } : {}) };
          }
          if (correction) {
            if (correction.configId !== c.id) return c;
            const refs = restoreMotorEntries(c.unmatchedRefs ?? {}, old.unmatchedRefs ?? {}, mountIds);
            const unmatched = Object.values(refs).map(ref => ref.designation);
            return { ...c, unmatchedRefs: unmatched.length ? refs : undefined, unmatched: unmatched.length ? unmatched : undefined,
              motorLoadoutRefusal: old.motorLoadoutRefusal };
          }
          const { motors, unmatchedRefs, unmatched, nozzles } = old;
          return { ...c, motors, unmatchedRefs, unmatched, nozzles };
        }));
      }
      if (revision === scaleRevision.current) return;
      scaleRevision.current = revision;
      setSavedConfigs(prev => prev.map(c => {
        const old = configs.find(row => row.id === c.id);
        if (!old) return c;
        const { stageMassOverrides: _snapshot, ...rest } = c;
        return old.stageMassOverrides ? { ...rest, stageMassOverrides: old.stageMassOverrides } : rest;
      }));
    },
    onRestore: (t): RocketTree => {
      retireMotorChoice();
      restoreNozzleFollow(t);
      const restoredTree = preserveLegacyPositionCheck(spendSpentMarks.current(t), treeRef.current);
      return restoringOtherWarningAckDesign.current ? restoredTree : preserveWarningAcks(restoredTree, treeRef.current);
    },
    blocked: () => flightWorkInProgress(),
  });
  const warningAckComponents = tree.components;
  const canAcknowledge = useMemo(() => {
    const present = new Map<string, boolean>();
    return (key: AckKey) => key.subject.every(([kind, id]) => {
      if (kind !== 'id') return true;
      const cached = present.get(id);
      if (cached !== undefined) return cached;
      const found = findNode({ components: warningAckComponents }, id) !== null;
      present.set(id, found);
      return found;
    });
  }, [warningAckComponents]);
  const acknowledgeNotes = (keys: readonly AckKey[]) => {
    const strongest = new Map<string, AckKey>();
    for (const key of keys) {
      const id = ackId(key);
      const current = strongest.get(id);
      const rank = Number(key.tier === 'danger') - Number(current?.tier === 'danger');
      if (!current || rank > 0 || (rank === 0 && (key.value ?? -Infinity) > (current.value ?? -Infinity))) {
        strongest.set(id, key);
      }
    }
    const document = warningAckDocument.current;
    warningAckDocument.current = { ...document, reservedNodeId: highestWarningAckNodeId(keys, document.reservedNodeId) };
    writeTree([...strongest.values()].reduce(acknowledge, treeRef.current));
  };
  const warningAck: WarningAckControls = {
    acks: warningAcksOf(tree),
    onChange: (key, acknowledged) => {
      if (acknowledged) acknowledgeNotes([key]);
      else writeTree(unacknowledge(treeRef.current, key));
    },
    onAcknowledgeAll: acknowledgeNotes,
    canAcknowledge,
  };
  const historyFocus = useRef<{ from: HTMLButtonElement; to: HTMLButtonElement | null } | null>(null);
  const commitSchematicPosition = (id: string, patch: Partial<ComponentNode>) => {
    const live = treeRef.current;
    const node = findNode(live, id);
    if (!node) return;
    const before = positionOf(node);
    if (patch.position && before.method === patch.position.method && before.offset === patch.position.offset) return;
    commitTreeStep(updateNode(live, id, patch));
  };
  useLayoutEffect(() => {
    const pending = historyFocus.current;
    historyFocus.current = null;
    if (!pending?.from.disabled || !pending.to || pending.to.disabled) return;
    // At the end of a stack the other button becomes enabled in this commit.
    const active = document.activeElement;
    if (active === document.body || active === pending.from) handoffFocus(active, pending.to);
  });
  const runHistoryButton = (from: HTMLButtonElement, action: 'undo' | 'redo') => {
    if (flightWorkInProgress()) return;
    if (document.activeElement === from) {
      const other = action === 'undo' ? 'redo' : 'undo';
      historyFocus.current = { from, to: from.parentElement?.querySelector(`[data-history-button="${other}"]`) ?? null };
    }
    (action === 'undo' ? undo : redo)();
  };
  // Component clipboard (copy/cut → paste into another parent). Holds the
  // node AS COPIED — a later cut/delete of the original doesn't affect it.
  const [clipboard, setClipboard] = useState<{ node: ComponentNode; cut: boolean } | null>(null);
  // Per-mount motors (Release C). Legacy sessions carried ONE motor + the
  // mount it applied to — migrate it onto that mount.
  const { defaultMountId } = restored;
  /**
   * What became of a v0.116/v0.117 session's `measured.padMassKg` at restore
   * (configSync.migrateLegacyPadMass): attached to the primary mount's record
   * under the 'legacy' key, dropped because no in-tree mount had a motor, or
   * none. Read once, by the `padMassNote` seed below — the notice that says
   * where the value went is the whole reason the outcome is kept.
   */
  const legacyPadMass = useRef<ReturnType<typeof migrateLegacyPadMass> | null>(restored.legacyPadMass);
  /**
   * Where the restore moved a weighed pad mass when the core-first ranking
   * (audit 2026-09-22, row 356) named a different primary than the session was
   * saved under — treeModel.padMassOntoRankedPrimary. Read once, by the
   * `padMassNote` seed, for the same reason as `legacyPadMass`.
   */
  const rankedPadMass = useRef<RankedPadMass | null>(restored.rankedPadMass);
  /**
   * The working set and configurations exactly as the session stored them,
   * kept only when padMassOntoRankedPrimary moved a pad mass in either — for
   * the one re-take of the saved mark after the mark's seed (useDesignDirty).
   */
  const preRankRestore = useRef<PreRankRestore | null>(restored.preRankRestore);
  // The working set as restored (services/sessionRestore.ts): a session's
  // motors with any v0.116/v0.117 pad mass migrated onto the primary and a
  // weighing moved onto the core's record, a pre-per-mount session's one motor
  // on its mount, or — a fresh design — EMPTY: it gets its starter motor from
  // the effect below, the catalogue's Estes C6 with its published curve, which
  // the shipped bundle answers with no network.
  const [refusedEjectionDelay, setRefusedEjectionDelay] = useState<{
    mountId: string; motor: MountMotor; configId: string | null;
  } | null>(null);
  const [otherMountOffer, setOtherMountOffer] = useState<{
    sourceId: string; configId: string | null; shape: string;
    loadedMotorDiameterMm?: number;
    plan: ReturnType<typeof otherMountPlan>;
    before?: { motors: Record<string, MountMotor>; refs: Record<string, OrkMotorRef>; configs: SavedConfig[];
      fileNote: HeldNote | null; repairNotice: Notice | null; catalogueChanges: ReadonlyMap<string, CatalogueChange[]> };
    after?: { fileNote: HeldNote | null; repairNotice: Notice | null; catalogueChanges: ReadonlyMap<string, CatalogueChange[]> };
    stages?: ReturnType<typeof otherMountStageChanges>;
  } | null>(null);
  const [mountMotors, setMountMotorsRaw] = useState<Record<string, MountMotor>>(restored.state.mountMotors);
  const mountMotorsRef = useRef(mountMotors);
  mountMotorsRef.current = mountMotors;
  // Advance outside React's updater: a bulk pick composes several normal assignments.
  // Every motor edit also retires the previous offer and its local Undo receipt.
  const setMountMotors = useCallback((next: Record<string, MountMotor> | ((prev: Record<string, MountMotor>) => Record<string, MountMotor>)) => {
    const value = typeof next === 'function' ? next(mountMotorsRef.current) : next;
    mountMotorsRef.current = value;
    setOtherMountOffer(null);
    setMountMotorsRaw(value);
  }, []);
  const motorChoices = useRef(new Map<string, { label?: string; end: (reason: 'cancelled' | 'timeout') => void }>());
  const [pendingMotorChoices, setPendingMotorChoices] = useState<readonly { label?: string }[]>([]);
  const motorChoicePending = useCallback(() => motorChoices.current.size > 0, []);
  const [quickPickFailure, setQuickPickFailure] = useState<{ mountId: string; text: string } | null>(null);
  const retireMotorChoice = useCallback((mountId?: string, settled = false, reason: 'cancelled' | 'timeout' = 'cancelled') => {
    for (const [id, choice] of motorChoices.current) {
      if (mountId !== undefined && id !== mountId) continue;
      motorChoices.current.delete(id);
      choice.end(reason);
    }
    if (!settled) setQuickPickFailure(failure => !mountId || failure?.mountId === mountId ? null : failure);
    setPendingMotorChoices([...motorChoices.current.values()]);
  }, []);
  useEffect(() => {
    const choices = motorChoices.current;
    return () => {
      for (const choice of choices.values()) choice.end('cancelled');
      choices.clear();
    };
  }, []);
  const [exLibraryRevision, setExLibraryRevision] = useState(0);
  useEffect(() => subscribeExMotors(() => setExLibraryRevision(v => v + 1)), []);
  const beginMotorChoice = (mountId: string, label?: string) => {
    retireMotorChoice(mountId);
    let end!: (reason: 'cancelled' | 'timeout') => void;
    const ended = new Promise<'cancelled' | 'timeout'>(resolve => { end = resolve; });
    const timer = window.setTimeout(() => retireMotorChoice(mountId, true, 'timeout'), 20_000);
    const token = { label, end: (reason: 'cancelled' | 'timeout') => {
      window.clearTimeout(timer);
      end(reason);
    } };
    motorChoices.current.set(mountId, token);
    setPendingMotorChoices([...motorChoices.current.values()]);
    return Object.assign(() => motorChoices.current.get(mountId) === token
      && motorMounts(treeRef.current).some((m) => m.id === mountId), {
      ended,
      settled: () => { if (motorChoices.current.get(mountId) === token) retireMotorChoice(mountId, true); },
    });
  };
  // A previous catalogue check (the motor browser's button, or the automatic
  // one on load) left its delta in this browser; install it before anything
  // looks a motor up, so an imported file naming a motor that exists only in
  // the overlay still resolves. It discards itself if this build's motors.json
  // is newer than the base it was diffed against. Runs BEFORE the
  // starter-motor effect below on purpose, and before the automatic check
  // installs anything (services/catalogueAutoCheck.ts waits for it).
  const [catalogueChanges, setCatalogueChanges] = useState<ReadonlyMap<string, CatalogueChange[]>>(() => new Map());
  useEffect(() => {
    const overlay = restoreCatalogueOverlay();
    if (!overlay || !Array.isArray(session?.catalogueNotices) || !session.catalogueNotices.length) return;
    const removed = new Set(overlay.removed);
    const rows = new Map(getCatalogue().filter(row => !removed.has(row.motorId)).map(row => [row.motorId, row]));
    const { activeConfigId: active, mountMotors: working, savedConfigs: configs } = restored.state;
    const loadouts = new Map<string | null, Record<string, MountMotor>>(configs.map(config => [config.id, config.motors]));
    loadouts.set(active, working);
    const next = new Map<string, CatalogueChange[]>();
    for (const notice of session.catalogueNotices) {
      if (!notice || typeof notice.mountId !== 'string') continue;
      const motors = loadouts.get(notice.configId);
      const motor = motors && ownEntry(motors, notice.mountId);
      if (!motor) continue;
      const changes = changedMotorsInDesign({ changed: restoreCatalogueChanges(notice.changes, rows) },
        [{ label: motor.label, manufacturer: motor.meta.manufacturer, motorId: motor.meta.motorId }]);
      if (changes.length) next.set(catalogueMotorNoticeKey(notice.configId, notice.mountId, motor), changes);
    }
    setCatalogueChanges(next);
  }, [restored, session]);

  const starterMountId = typeof session?.pendingStarterMountId === 'string' ? session.pendingStarterMountId : defaultMountId;
  const [starterRequest, setStarterRequest] = useState(() => starterMountId
    && !session?.designFile
    && (session?.pendingStarterMountId === starterMountId || (!session?.mountMotors && !session?.motor))
    && starterMotorMayLand(tree, starterMountId, mountMotors)
    ? { mountId: starterMountId, initialMotors: mountMotors } : null);
  const pendingStarterMountId = starterRequest && mountMotors === starterRequest.initialMotors
    && motorMounts(tree).some(mount => mount.id === starterRequest.mountId) ? starterRequest.mountId : undefined;
  // Undo can bring the mount back before the curve arrives.
  useLayoutEffect(() => {
    if (starterRequest && mountMotors !== starterRequest.initialMotors) setStarterRequest(null);
  }, [starterRequest, mountMotors]);
  /**
   * The starter motor as it arrives, held until the render that has it in
   * state, where the first-visit saved mark is re-taken over it (the effect
   * after the mark's seed, below). Without that, the mark described the
   * rocket with NO motor — it is seeded on mount, one await before the C6
   * lands — so the untouched starter read as unsaved, the stale mark was
   * autosaved, and every newcomer's Open and ✕ New asked about a rocket they
   * never touched, on every reload (audit 2026-09-22).
   */
  const starterLanding = useRef<MountMotor | null>(null);
  useEffect(() => {
    if (!starterRequest) return;
    const { mountId, initialMotors } = starterRequest;
    let live = true;
    void loadCatalogueMotor('Estes', 'C6', 5)
      .then((m) => {
        // Only if nothing beat it: the user may have picked a motor, or opened
        // a file or pressed ✕ New, in the time the bundle chunk took to arrive
        // (importApply.starterMotorMayLand — the mount must still be on screen).
        if (!live || !m) return;
        // The saved mark is re-taken on the render that has this motor in
        // state (audit 2026-09-22, row 295) — see the effect that reads it.
        if (appliedSave.current !== 0 || mountMotorsRef.current !== initialMotors
            || !starterMotorMayLand(treeRef.current, mountId, initialMotors)) {
          setStarterRequest(null);
          return;
        }
        starterLanding.current = m;
        setMountMotors({ [mountId]: m });
      })
      .catch(() => { /* Keep the autosave marker so a reload retries the starter. */ });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the startup request can start a load
  }, [starterRequest]);
  // Stage B: the imported file's flight configurations as presets, and which
  // one the working set (mountMotors) came from. null = custom/none — manual
  // motor edits KEEP the active id (the working set is that config's current
  // truth, and export writes the live set into it); only unloading
  // everything or applying "None" clears it.
  // Each stored configuration's pad mass follows the core-first ranking the
  // same way the working set's does (audit 2026-09-22, row 356; applied in
  // services/sessionRestore.ts), or applying one saved with a pod motor picked
  // first would orphan it again. A row nothing moves in is kept by identity.
  const [savedConfigs, setSavedConfigs] = useState<SavedConfig[]>(restored.state.savedConfigs);
  const [detachedOverrides, setDetachedOverrides] = useState<FlightOverrides>(restored.state.detachedOverrides);
  const [activeConfigId, setActiveConfigId] = useState<string | null>(restored.state.activeConfigId);
  if (refusedEjectionDelay && (refusedEjectionDelay.configId !== activeConfigId
    || mountMotors[refusedEjectionDelay.mountId] !== refusedEjectionDelay.motor)) setRefusedEjectionDelay(null);
  /**
   * The WORKING SET's unmatched motor references, keyed by mount node id — the
   * motors the file named that nothing could resolve. Kept so Save .ork writes
   * them back verbatim instead of emitting a mount with no motor; see
   * SavedConfig.unmatchedRefs. Dropped for a mount as soon as the user assigns
   * or removes a motor there, because at that point the file's reference is no
   * longer what the user wants on that mount.
   *
   * Persisted with the session since the 2026-09-22 audit: a
   * configuration-less import (a .rkt naming a motor the catalogue lacks) has
   * no configuration to hold them, so they lived here alone and a reload lost
   * them. At restore the session's copy is used, minus any mount that has a
   * record; a session written before falls back to the ACTIVE configuration's
   * stored refs, which the write-back in applyConfig / clearConfig / onSaveOrk
   * (configSync.syncActiveConfig) keeps current (v0.118).
   */
  const [unmatchedRefs, setUnmatchedRefsRaw] = useState<Record<string, OrkMotorRef>>(restored.state.unmatchedRefs);
  /**
   * The live references, mirrored into a ref for exactly the reason `treeRef`
   * mirrors the tree (2026-09-08, from review): `assignMotor` runs after an
   * AWAITED thrust-curve fetch, so two quick-picks on a two-stage design can
   * land in one flush, and the second read this render's `unmatchedRefs` —
   * still holding the reference the first pick had just dropped. The deletions
   * themselves composed (they were functional updaters), but the
   * `remainingRefs` SNAPSHOT handed to `assignMotorRecord` was pre-batch, so
   * the adopted pad mass was keyed against a set naming a mount that already
   * had a real motor on it, and read back as a stale weighing.
   *
   * Every writer goes through `setUnmatchedRefs` below, which advances the
   * mirror as it writes. The value is computed OUT here and a plain value
   * handed to React, so the StrictMode purity rule on `treeRef` holds here too.
   */
  const unmatchedRefsRef = useRef(unmatchedRefs);
  unmatchedRefsRef.current = unmatchedRefs;
  const setUnmatchedRefs = useCallback((
    next: Record<string, OrkMotorRef> | ((prev: Record<string, OrkMotorRef>) => Record<string, OrkMotorRef>),
  ) => {
    const value = typeof next === 'function' ? next(unmatchedRefsRef.current) : next;
    unmatchedRefsRef.current = value;
    setUnmatchedRefsRaw(value);
  }, []);
  // A RASAero import's Mach-Alt table, offered to the drag panel as a sweep
  // condition. Session-only: it belongs to the imported file, not the design.
  const [fileMachAlt, setFileMachAlt] = useState<[number, number][] | undefined>(() => session?.fileMachAlt);
  const [designFile, setDesignFile] = useState<DesignFileRef | null>(() => session?.designFile ?? null);
  const [lossySaved, setLossySaved] = useState<LossySaveMark | null>(restored.session?.lossySaved ?? null);
  const [lossDialog, setLossDialog] = useState<{ report: FormatLossReport; confirm: boolean } | null>(null);
  const [liveLoss, setLiveLoss] = useState<{ file: DesignFileRef; report: CheckedFormatLossReport } | null>(null);
  const moveLossyMark = useCallback((before: string, after: string) => {
    setLossySaved(l => l && l.mark === before ? { ...l, mark: after } : l);
  }, []);
  const [launch, setLaunch] = useState<LaunchConditions>(restored.state.launch);
  const editLaunch = (next: LaunchConditions) => {
    if (next.timeStepS !== launch.timeStepS) setTimeStepMigrated(false);
    if (next.windStdDev !== launch.windStdDev) {
      setWeather(previous => previous?.sigmaEstimate ? { ...previous, sigmaEstimate: undefined } : previous);
    }
    setLaunch(next);
  };
  /**
   * The launch conditions as last rendered, for an open to merge the file's
   * into AFTER its last await (audit 2026-09-22). The open's own closure holds
   * the launch from the render that started it, so a wind typed while a file
   * was opening was kept on screen by the old updater but left out of the saved
   * mark — the just-opened design read as unsaved.
   */
  const launchRef = useRef(launch);
  launchRef.current = launch;
  /**
   * Where the applied weather came from (weather build, step 3) — SESSION
   * state beside `launch`, never part of the design: the fields it set are
   * ordinary launch conditions. Kept across ✕ New, which keeps the launch
   * conditions it describes; dropped when an opened design brings its own
   * (applyImported), since it would then describe numbers no longer there.
   */
  const [weather, setWeather] = useState<WeatherSnapshot | null>(session?.weather ?? null);
  const restoreLaunchField = (next: LaunchConditions, field: keyof LaunchConditions) => {
    setLaunch(next);
    if (field === 'timeStepS') setTimeStepMigrated(timeStepMigrated);
    if (field === 'windStdDev' && weather?.sigmaEstimate) {
      setWeather(current => current?.fetched === weather.fetched && !current.sigmaEstimate
        ? { ...current, sigmaEstimate: weather.sigmaEstimate } : current);
    }
  };
  const [bundleSource, setBundleSource] = useState<FlightDataBundleSource | null>(null);
  const [longitudeReview, setLongitudeReview] = useState<LongitudeReview | null>(null);
  /**
   * The weather dialog, and which way in: ☁ Get weather opens on today; the
   * stale strip's Fetch again opens on the applied weather's own date and
   * hour (WeatherDialog `initialHour`).
   */
  const [showWeather, setShowWeather] = useState<false | 'get' | 'again'>(false);
  const weatherForDialog = showWeather && weather ? weatherDialogSource(launch, weather) : null;
  /** ☁ Apply: ONE functional write — never from a render-captured `launch` (AUDIT row 304). */
  const applyWeather = (patch: Parameters<typeof applyProposal>[1], snapshot: WeatherSnapshot) => {
    const before = launchRef.current;
    setLaunch((prev) => applyProposal(prev, patch));
    setWeather((prev) => carryWeatherProvenance(prev, snapshot, before));
  };
  /**
   * The strip's Undo: each applied field back, unless it has been edited
   * since — and Wind gusts σ too, when the gust chip set it from this weather.
   */
  const undoWeather = () => {
    const snap = weather;
    if (!snap) return;
    setLaunch((prev) => undoApply(prev, snap));
    setWeather(weatherAfterUndo(launchRef.current, snap));
  };
  /**
   * The gust chip's click: σ written, and what σ held a moment before kept
   * on the weather record, so Undo can put it back (review of 2026-09-23).
   * `launchRef` is the launch this click was made against.
   */
  const estimateSigma = (sigmaMs: number) => {
    const current = launchRef.current;
    const before = current.windStdDev;
    setLaunch((prev) => editProfileSurface(prev, { ...prev, windStdDev: sigmaMs }));
    setWeather((w) => (w ? withSigmaEstimate(w, sigmaMs, before, current) : w));
  };
  /**
   * The in-memory flight, BOUND TO THE RUN IT BELONGS TO. It used to be a
   * bare FlightResult with no link to `lastRun`, so selecting a row in the
   * saved-run table had to null it defensively — which destroyed the charts
   * for the flight you had just flown, with no way back short of pressing
   * Launch again (and Launch always saves another row: that is where the
   * duplicate history rows came from). With the id attached, the charts can
   * simply ask "is this result the one this run is showing?".
   */
  const [result, setResult] = useState<{ runId: string; value: FlightResult } | null>(null);
  const [lastRun, setLastRun] = useState<SimRun | null>(null);
  const [impulseComparison, setImpulseComparison] = useState<{ runId: string; band: ImpulseBand | 'pending' | null } | null>(null);
  const [finishComparison, setFinishComparison] = useState<{ runId: string; value: FinishComparison } | null>(null);
  const bandRequest = useRef({ id: 0 });
  const finishComparisonAbort = useRef<AbortController | null>(null);
  const [windReserveScan, setWindReserveScan] = useState<{
    runId: string; status: 'pending' | 'ready' | 'unavailable' | 'zero-unavailable';
  } | null>(null);
  const windReserveRunId = windReserveScan?.status === 'pending' ? windReserveScan.runId : null;
  const windReserveAbort = useRef<AbortController | null>(null);
  // File summaries are read-only inspections, never the current flight.
  const [inspectedSummary, setInspectedSummary] = useState<SimRun | null>(null);
  /**
   * Re-flights of stored runs, keyed by run id. Small and insertion-ordered
   * (Map) so eviction is the oldest key; cleared by the physics-change reset
   * effect, which already owns the rule that no flight outlives the design it
   * was computed for. Series are NOT persisted — this only spares the user a
   * second re-fly when they click back and forth through history.
   */
  const reflightCache = useRef(new Map<string, FlightResult>()).current;
  const cacheFlight = useCallback((id: string, res: FlightResult) => {
    reflightCache.delete(id);
    reflightCache.set(id, res);
    while (reflightCache.size > 5) {
      const oldest = reflightCache.keys().next().value;
      if (oldest === undefined) break;
      reflightCache.delete(oldest);
    }
  }, [reflightCache]);
  /** Run id currently being re-flown by a "Show charts" press, if any. */
  const [reflying, setReflying] = useState<string | null>(null);
  /**
   * How long the last simulation took, and the step it used — kept SEPARATELY
   * from `lastRun` because it is a performance measurement, not a flight
   * result. `lastRun` is cleared whenever the design or the launch conditions
   * change (a displayed apogee must never outlive the conditions that produced
   * it), but the cost of a step is still the cost of a step. Without this split
   * the time-step caution could never show a seconds estimate: editing the
   * time-step field is itself a launch-conditions change, so it wiped the
   * number it was about to quote.
   */
  const [lastSimCost, setLastSimCost] = useState<{ ms: number; timeStepS?: number } | null>(null);
  const [runs, setRuns] = useState<SimRun[]>(() => loadRuns());
  const [realFlightStore] = useState(createRealFlightStore);
  const realFlightDrafts = useRealFlightDrafts(realFlightStore);
  const realFlights = useSyncExternalStore(realFlightStore.subscribe, realFlightStore.getSnapshot);
  useEffect(() => { void realFlightStore.load(); }, [realFlightStore]);
  const clearDocumentDrafts = () => {
    realFlightDrafts.set(undefined);
    realFlightDrafts.deletedEdit.set(false);
    revisionDraft.set(emptyRevisionDraft());
    plotNameDraft.set(undefined);
    exportLayoutDraft.set(undefined);
    jigClearanceDrafts.set(new Map());
  };
  const [historyRevision, setHistoryRevision] = useState(0);
  // A fingerprint stamp updates the displayed rows without invalidating flight evidence.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- recordRuns increments the revision on every evidence change
  const flightHistory = useMemo(() => runs, [historyRevision]);
  const preparingBundles = useRef(new Set<{ id: string; designFingerprint?: string }>());
  const historyRef = useRef<SimHistoryHandle>(null);
  const stampEpoch = useRef(0);
  useLayoutEffect(() => () => { stampEpoch.current++; }, []);
  // Every synchronous history mutation either raises or clears this warning.
  const [runsWriteFailure, setRunsWriteFailure] = useState<ReturnType<typeof runHistoryWriteFailure>>(null);
  const [historyRecovery, setHistoryRecovery] = useState(runHistoryRecovery);
  // What the 500-run cap cut since the user last dismissed the note — through
  // the same funnel, so a Launch at the cap and a batch that overflows it are
  // both counted (audit 2026-09-22: the cap evicted silently). Saved runs it
  // removed and new runs that never fit are counted apart: only a batch of
  // more than 500 can do the second, and they are not "the oldest" of anything.
  const [runsCapped, setRunsCapped] = useState({ evicted: 0, unsaved: 0, undoEvicted: 0 });
  const recordRuns = useCallback((next: SimRun[]) => {
    setRuns(next.map(withUnstoredFingerprint));
    setHistoryRevision(revision => revision + 1);
    setInspectedSummary((selected) => selected
      ? next.find((r) => r.importedSummary && sameStoredFlight(r, selected)) ?? null : null);
    setRunsWriteFailure(runHistoryWriteFailure());
    setHistoryRecovery(runHistoryRecovery());
    const evicted = runsEvictedByLastWrite();
    const unsaved = runsUnsavedByLastWrite();
    const undoEvicted = runsEvictedForUndoByLastWrite();
    if (evicted > 0 || unsaved > 0 || undoEvicted > 0) {
      setRunsCapped((n) => ({ evicted: n.evicted + evicted, unsaved: n.unsaved + unsaved, undoEvicted: n.undoEvicted + undoEvicted }));
    }
  }, []);
  // Session autosave happens inside a debounce, so its health is pushed, not
  // polled: subscribe for the working<->failing edges (deduped in session.ts).
  // Non-dismissible while failing — it clears itself when a save sticks.
  const [autosaveFailing, setAutosaveFailing] = useState(() => sessionSaveFailing());
  useEffect(() => onSessionSaveStateChange(setAutosaveFailing), []);
  // Another tab wrote the autosave since this one last read it, and this tab's
  // writes are being held back rather than overwrite that work (audit
  // 2026-09-22; services/session.ts "ONE SLOT, SEVERAL TABS"). Pushed the same
  // way, and cleared only by a choice in the banner.
  const [sessionConflict, setSessionConflict] = useState(() => sessionConflicted());
  useEffect(() => onSessionConflictChange(setSessionConflict), []);
  // Both flags are module state and can already be true on App's first render.
  // Their banners wait for the commit after it, so each region mounts empty and
  // its message is inserted as a change (owner ruling, row 113 (b)). Display
  // only: the flags themselves still feed the leave-page prompt from the start.
  const bannersMounted = useAfterMount();
  // "Load the other tab's design" reloads on purpose, and says so first.
  const leavingForOtherTab = useRef(false);
  const [simulating, setSimulating] = useState(false);
  /**
   * The Results workspace's <main>, which Launch focuses, and what the polite
   * flight announcer says (audit 2026-09-22). Launch switches tab in the same
   * click, so the button pressed unmounts (Motors & Configuration, Fly) or goes
   * disabled (the vitals strip) and focus fell to <body>; and a finished flight
   * was announced to nobody, so the app's central action gave no non-visual
   * feedback at all. `seq` keys the spoken element, so a second flight to the
   * same apogee is a DOM change a screen reader hears.
   */
  const resultsMainRef = useRef<HTMLElement>(null);
  const motorsHeading = useRef<HTMLHeadingElement>(null);
  const [flightSaid, setFlightSaid] = useState({ seq: 0, text: '' });
  const [dangerSaid, setDangerSaid] = useState({ seq: 0, text: '' });
  const [unsaidRunId, setUnsaidRunId] = useState<string | null>(null);
  const [simError, setSimError] = useState<string | null>(null);
  // Separate from the file note: repairing a loadout must preserve other import warnings.
  const [motorLoadoutRepair, setMotorLoadoutRepair] = useState<Notice | null>(null);
  /**
   * The file/transient note. Severity was added in 2026-08-23: the same widget
   * carried "share link copied" and "could not open that .ork file", so the
   * strip could not be made quieter for routine information without quietening
   * genuine errors too. setFileNote keeps its old string signature (info by
   * default) so every existing call site is unchanged.
   */
  const [fileNoteState, setFileNoteState] =
    useState<FileNote | null>(() => {
      // The restore's repairs, each line with its producer's tier (D7 §4).
      const active = savedConfigs.find(config => config.id === activeConfigId);
      const own = configurationImportNotes(active).filter(note => note.kind.startsWith('I11.'));
      const lines = [...tierLines(restoreNotes, restoreNoteTiers), ...own];
      return lines.length ? { text: lines.map(note => note.text).join('\n'), severity: 'info', group: { lines } } : null;
    });
  const setFileNote = useCallback((text: string | null, severity: NoticeSeverity = 'info', expand?: boolean, tier?: NoteTier) => {
    setFileNoteState(text === null ? null : { text, severity, ...(expand ? { expand: true } : {}), ...(tier ? { tier } : {}) });
  }, []);
  // A cancelled door's warning must survive the winning design's import receipt.
  const cancelledDoorCounter = useRef(0);
  const [cancelledDoorNotes, setCancelledDoorNotes] = useState<{ id: number; text: string; target?: string | null }[]>([]);
  // A filename identifies file/Recent/Example targets; null identifies any link.
  const reportCancelledDoor = (text: string, target?: string | null) => {
    const id = ++cancelledDoorCounter.current;
    setCancelledDoorNotes(previous => [...previous, { id, text, target }]);
  };
  /** An open's or a configuration switch's note: its text and its tiered lines (services/importApply.ts). */
  const setGroupNote = useCallback((text: string, severity: NoticeSeverity, expand?: boolean, group?: NoteGroup) => {
    setFileNoteState({ text, severity, ...(expand ? { expand: true } : {}), ...(group ? { group } : {}) });
  }, []);
  /** Imported hand-rolled camera shrouds awaiting the convert-to-native offer. */
  const [shroudPrompt, setShroudPrompt] = useState<ShroudCandidate[] | null>(null);
  // Session restore is routine good news — one quiet line that fades out,
  // not an alert banner (identity pass v0.027).
  // The writer stamps Date.now(); a hand-edited time (text, null, out of the
  // Date range) is left unnamed rather than shown as "Invalid Date" or 1970.
  const [sessionNote, setSessionNote] = useState<string | null>(() => {
    if (!session) return null;
    const savedAt: unknown = session.savedAt;
    const when = typeof savedAt === 'number' && savedAt > 0 && Number.isFinite(new Date(savedAt).getTime())
      ? `, saved ${new Date(savedAt).toLocaleString()}` : '';
    // The sanitised tree's name: the stored one can be any JSON (Gemini review, 28 Oct).
    return `Restored your previous session (“${noteField(rocketDisplayName(initialTree.name))}”${when}).`;
  });
  const [sessionNoteFading, setSessionNoteFading] = useState(false);
  useEffect(() => {
    if (!sessionNote) return;
    const fade = setTimeout(() => setSessionNoteFading(true), 7000);
    const clear = setTimeout(() => setSessionNote(null), 7800);
    return () => { clearTimeout(fade); clearTimeout(clear); };
  }, [sessionNote]);
  const [view, setView] = useState<'2d' | '3d' | 'aft'>('2d');
  // The All-stats drawer over the hero canvas, its breakpoint, its
  // auto-collapse and the canvas's fit-to-content sizing — hooks/useHeroDrawer.ts
  // (audit 2026-09-22, row 501), tested there.
  const hero = useHeroDrawer();
  /** S1's 90° toggle: draw the 2D view nose-up (viewing mode — drag/zoom off). */
  const [vert2d, setVert2d] = useState(false);
  /**
   * Roll about the rocket's long axis, shared by the 2D side view and the Aft
   * view (the desktop's rotation slider drives whichever figure is showing).
   * A VIEW state, like zoom: it is not saved with the design and not a
   * preference — reload and the rocket is back at its own clock angles.
   */
  const [viewRoll, setViewRoll] = useState(0);
  // C-B20: session view state, outside design history, autosave and flight inputs.
  const [hiddenPartIds, setHiddenPartIds] = useState<ReadonlySet<string>>(() => new Set());
  const [confirmNew, setConfirmNew] = useState(false);
  /** A decoded share-link design waiting for the user's OK to replace theirs. */
  const [shareOffer, setShareOffer] = useState<ImportedDesign | null>(null);
  const shareOfferRef = useRef(shareOffer);
  shareOfferRef.current = shareOffer;
  const linkFileImports = useRef(new WeakMap<ImportedDesign, { imported: ImportedDesign; resolved: NonNullable<ImportedDesign['resolvedMotors']> }>());
  const eligibleMotorLinks = useRef(new WeakSet<ImportedDesign>());
  const { preparedFlights, pendingLinkFlight, motorLinkNotes, setMotorLinkNotes, takeReadyLinkFlight } = useMotorLinkFlight();
  const [motorLinkMark, setMotorLinkMark] = useState<string | null>(restored.session?.motorLinkMark ?? null);
  const clearMotorLink = (clearOrigin = true, acceptedOffer?: ImportedDesign) => {
    if (clearOrigin) setMotorLinkMark(null);
    if (shareOfferRef.current && shareOfferRef.current !== acceptedOffer) {
      reportCancelledDoor('The link was not opened. To open it, open the link again.', null);
    }
    shareOfferRef.current = null;
    setShareOffer(null);
    pendingLinkFlight.current = null;
    setMotorLinkNotes(null);
  };
  const [showBatch, setShowBatch] = useState(false);
  const [showScale, setShowScale] = useState(false);
  const [showChangelog, setShowChangelog] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  // The workspace tab, persisted, and the first-run tour that walks it —
  // hooks/useWorkspaceTab.ts and hooks/useFirstRunTour.ts (audit 2026-09-22,
  // row 501), each tested there.
  const [tab, setTab] = useWorkspaceTab();
  const tour = useFirstRunTour({ tourOff: prefs.tourOff ?? false, hasSession: loadedSession != null, setTab });
  const [showFileMenu, setShowFileMenu] = useState(false);
  const [showFeedback, setShowFeedback] = useState(false);
  // Escape closes whichever header popup is open and puts focus back on the
  // button that opened it. Before this, App had no key handling of any kind:
  // the export popup — the only route to Save .ork — could be opened from the
  // keyboard and then not dismissed, and closing it by any route left focus
  // nowhere.
  const fileMenuRef = useMenuPopup(showFileMenu, () => setShowFileMenu(false));
  const feedbackRef = useMenuPopup(showFeedback, () => setShowFeedback(false));
  const fileMenuButton = useRef<HTMLButtonElement>(null);
  const recentButton = useRef<HTMLButtonElement>(null);
  const versionBadgeButton = useRef<HTMLButtonElement>(null);
  const motorWorkspaceButton = useRef<HTMLButtonElement>(null);
  const view3DButton = useRef<HTMLButtonElement>(null);
  const workspaceTabs = useRef<HTMLElement>(null);
  const handoffHeaderFocus = (from: HTMLButtonElement, to: HTMLButtonElement | null) => {
    handoffFocus(from, to, workspaceTabs.current?.querySelector<HTMLButtonElement>('[aria-current="page"]'));
  };
  // Auto aero mode: did the last flight of THIS design cross the Mach-0.9
  // threshold and upgrade to the supersonic model? Sticky until the design,
  // motors or launch conditions change, so the displayed statics match the
  // model the flight actually used. NOT reset by a model change any more —
  // switching models keeps the flight and marks it (see the reset effect).
  const [autoSupersonic, setAutoSupersonic] = useState(false);

  /**
   * What the user weighed, in SI: the AIRFRAME, with the motor out — mass and
   * CG, the two figures the Measured mass & CG box holds. Persisted with the
   * session so reopening the tab does not lose it; the ballast the pair
   * produced lives in the design itself as an ordinary mass component.
   *
   * The weighed PAD mass (motor in) is NOT here any more. v0.116 put it beside
   * these two as a third key, and a pad weight is not an airframe figure: it
   * is one rocket with one motor set and that set's adapter, retainer and
   * closure in it, so it must go with the motor. Since v0.118 it rides on the
   * primary mount's MountMotor (`padMassKg` / `padMassWeighedWith`, above);
   * the hardware it derives is re-computed on every build (buildResult below),
   * never stored. A session written by v0.116/v0.117 still carries the third
   * key here — the mountMotors initializer above migrated it, and it is
   * stripped below ONLY when present, so every other session's object is
   * returned by identity and fingerprints exactly as it did (dirtyState hashes
   * keys; a normaliser that touched every session would ask every user to
   * save on first load after the upgrade).
   */
  const [measured, setMeasured] = useState<MeasuredFigures>(restored.state.measured);
  /** A mass for a notice, in the user's unit ("7480 g"). */
  const massText = massTextFor(prefs.units);
  /**
   * The unit-aware formatters services/statedLaunchWeight.ts asks for, in one
   * place — four call sites used to build them inline and any one of them could
   * have drifted into a different unit for the same sentence. Built by
   * services/unitText.ts, which the headless Launch writes its notes with too.
   */
  const statedWeightText = statedWeightTextFor(prefs.units);
  /**
   * The words a pad-mass note is written with (services/padMassReconcile.ts):
   * the user's mass unit, and a motor named without its delay grain.
   */
  const padMassText: PadMassText = padMassTextFor(prefs.units);
  /**
   * What became of a pad mass carried in from v0.116/v0.117 — its own entry in
   * the notice strip (`pad-mass-moved`), NOT setFileNote, which would overwrite
   * an import note. Seeded here for the one outcome the restore already knows
   * (dropped: no motor to belong to); the reconcile effect below writes the
   * other two after the first build has checked the value against the motor.
   * Also where a pad mass the core-first ranking moved went (rankedPadMass),
   * so the value is not seen to jump from one card to another unexplained.
   * The sentences are services/padMassReconcile.ts's, tested there.
   */
  const [padMassNote, setPadMassNote] = useState<HeldNote | null>(() => restoredPadMassNote(
    legacyPadMass.current, rankedPadMass.current, { tree: initialTree, motors: mountMotors, text: padMassText }));

  /** The file the user picked while there was unsaved work — held for the prompt. */
  const [pendingOpen, setPendingOpen] = useState<File | 'other-tab' | null>(null);
  const doorQuestions = useRef({ pendingOpen, confirmNew });
  doorQuestions.current = { pendingOpen, confirmNew };
  const visibleDesignQuestion = useRef<string | null>(null);
  const retireQueuedDoors = (reason: string, queued?: { confirmNew: boolean }) => {
    const held = doorQuestions.current;
    // Save/discard describes the replaced design, even when already visible.
    if (held.pendingOpen) {
      if (held.pendingOpen !== 'other-tab') {
        reportCancelledDoor(`“${noteField(held.pendingOpen.name)}” was not opened because ${reason}.`, held.pendingOpen.name);
      }
      held.pendingOpen = null;
      setPendingOpen(null);
    }
    if (held.confirmNew && (visibleDesignQuestion.current !== 'new' || queued?.confirmNew)) {
      reportCancelledDoor(`A new design was not started because ${reason}.`);
      held.confirmNew = false;
      setConfirmNew(false);
    }
  };
  const [showRecent, setShowRecent] = useState(false);
  const [showExamples, setShowExamples] = useState(false);
  const [recentNote, setRecentNote] = useState<string | null>(null);
  const [exportDownloadNote, setExportDownloadNote] = useState<string | null>(null);
  const [earlierSaveNotes, setEarlierSaveNotes] = useState<{ text: string; tier: NoteTier; saveId?: number; stopped?: true }[]>([]);
  const earlierSaveNote = earlierSaveNotes[0];
  const showEarlierSaveNote = useCallback((note: { text: string; tier: NoteTier; saveId?: number; stopped?: true }) => {
    setEarlierSaveNotes(previous => {
      // Recent can add evidence to a receipt already waiting in the queue.
      if (note.saveId !== undefined && previous.some(item => item.saveId === note.saveId)) {
        return previous.map(item => item.saveId === note.saveId ? note : item);
      }
      return [...previous, note];
    });
  }, []);
  /**
   * Which OPEN is current. Opening a design is asynchronous — a file read, the
   * preset catalogue, and one thrustcurve.org fetch per unmatched motor with
   * no timeout — so two opens overlap freely and the SLOWER one used to land
   * last and win. Bumped before the first await of every open path — Open…,
   * a share link (importApply.openShareLink) — and by ✕ New, which supersedes
   * any open still in flight (audit 2026-09-22); each open checks it before
   * touching state. See applyImported.
   */
  // Starting a read supersedes older reads, but does not replace the current
  // document or its follow-up questions. Only a successful apply/New does that.
  const [openSeq] = useState(createSequencer);
  const linkOpenIds = useRef(new WeakMap<ImportedDesign, number>());
  const designModalOpen = useRef(false);
  designModalOpen.current = confirmNew || pendingOpen !== null || lateOpen !== null || shareOffer !== null || showExamples || showRecent
    || lossDialog !== null || openMotorQuestion !== null || shroudPrompt !== null;
  const refuseDesignDoor = (action: string) => {
    if (!autosavePausedRef.current && !autosaveReplacementAnswer.current) return false;
    if (!autosaveReplacementAnswer.current && !designModalOpen.current) return false;
    setFileNote(`${action} was not started. Answer or close the current design question, then try again.`, 'warn');
    return true;
  };
  const openChosenFile = (file: File) => {
    if (hasUnprotectedDesignWork()) setPendingOpen(file);
    else void onOpenOrk(file);
  };
  const chooseFile = (file: File) => {
    if (!refuseDesignDoor(`Opening “${noteField(file.name)}”`)) openChosenFile(file);
  };
  // File writes may finish after Open/New or a newer save has taken ownership.
  const documentGeneration = useRef(0);
  const renderedDocumentGeneration = documentGeneration.current;
  const saveCounter = useRef(0);
  const appliedSave = useRef(0);
  const appliedOrkSave = useRef(0);
  const appliedSaveDestination = useRef<object | null>(null);
  const appliedOrkSaveDestination = useRef<object | null>(null);
  const recentSaveByName = useRef(new Map<string, number>());
  const recentNoteSave = useRef(0);
  const latestSaveReceipt = useRef(0);
  const saveReceipt = (generation: number, saveId: number, text: string, severity: NoticeSeverity, tier: NoteTier, expand?: boolean) => {
    if (generation === documentGeneration.current && saveId >= latestSaveReceipt.current) {
      latestSaveReceipt.current = saveId;
      setFileNote(text, severity, expand, tier);
    } else showEarlierSaveNote({ text, tier, saveId });
  };
  /**
   * WHICH BUILD'S IMPORTER produced the tree now in state — not which build is
   * running.
   *
   * The autosave holds the PARSED design, so a session restored from an older
   * build has never been through this build's importer and `restoredByOlderBuild`
   * says so. That signal used to self-destruct: the mount-time autosave fires
   * ~400 ms after any load and re-stamps the stored session with the RUNNING
   * version, so the notice was gone on the next reload and the tester kept
   * flying the old parse. Carried forward here until an import or a New
   * actually re-parses the tree.
   */
  const parsedByVersion = useRef<string | undefined>(
    session ? session.appVersion : APP_VERSION);

  /**
   * The design as the user would save it, assembled ONCE per change.
   *
   * `designFingerprint` walks the tree, every mount motor and every saved
   * configuration — and a MountMotor.spec is a full MotorSpec, so the whole
   * thrust curve is in there, twice over for a design with configurations.
   * Measured with the real `stable`/`shortHash` under node: 0.27 ms for a
   * 200-point single-motor design, 2.5 ms at 900 points with 6 configurations,
   * 7.4 ms at 1500 points with 12 — 15 % to 45 % of a 60 fps frame. It used to
   * run unmemoized in the component body, so dragging the roll slider (a range
   * input firing on every pointer move) paid it on every frame, as did every
   * keystroke in the Rocket name field, to produce a string two click handlers
   * read.
   *
   * The dependency list is by construction the set of inputs the snapshot
   * reads, which is the same list the autosave effect below uses.
   */
  const designSnapshot = useMemo<DesignSnapshot>(() => {
    return {
      tree,
      mountMotors,
      unmatchedRefs,
      launch,
      savedConfigs,
      activeConfigId,
      detachedOverrides,
      measured,
    };
  }, [tree, mountMotors, unmatchedRefs, launch, savedConfigs, activeConfigId, detachedOverrides, measured]);

  /**
   * "Is there work a file on disk does not have?" — hooks/useDesignDirty.ts:
   * the mark, the seeding rule (a first visit is clean, and stays clean when
   * the starter motor lands; a restore that moved a pad mass onto the ranked
   * primary stays as saved as it was stored), the flown-since-save flag and
   * `dirty` itself, tested there by behaviour (audit 2026-09-22, row 501).
   * WHICH actions may call `markSaved` is App's to decide: three — a .ork
   * save, an import and ✕ New. The lint gate holds the sites (eslint.config.mjs
   * refuses any other `markSaved` in this file; each of the three carries a
   * reasoned disable), and App.save.test.tsx drives every Save As / Export
   * entry and the flight actions to show none of the others clears the guard
   * (AUDIT row 477 — savedMarkSites.test.ts counted the sites in this text).
   */
  const {
    dirty, startupSettled, currentMark, markSaved, invalidateSaved, migrateSavedMark, markFlown, savedMark, flownSinceSave, flightCount, dirtyTick,
  } = useDesignDirty(designSnapshot, restored.session, { landing: starterLanding, mountId: starterMountId }, preRankRestore, preLengthRestore, restored.preConfigRestore,
    // A .rkt/.CDX1 save marks the design it wrote, apart from the .ork mark:
    // a non-edit rewrite (catalogue relabel, restore migration, starter landing)
    // moves it too, or a design identical to the saved file reads as unsaved.
    { onMarkMigrated: (before, after) => {
      moveLossyMark(before, after);
      setMotorLinkMark(m => m === before ? after : m);
    } });
  const deferredFlightMarks = useRef(new Map<string, string>());
  const savedOrkFlight = useRef<SessionState['savedOrkFlight'] | null>(session?.savedOrkFlight ?? null);
  // Any other write that lands on the design's file replaces it, whichever
  // document asked for it: the refs are read as it completes (download's
  // rules, for App's own design saves, said this for one writer only).
  useEffect(() => onCompletedSave(destination => {
    if (destination === appliedOrkSaveDestination.current) {
      appliedOrkSaveDestination.current = null;
      savedOrkFlight.current = null;
      invalidateSaved();
    }
    // Even with an earlier .ork save still held: the header names THIS file,
    // and it no longer holds the design (review of the save-collision lane).
    if (destination === appliedSaveDestination.current) {
      appliedSaveDestination.current = null;
      setLossySaved(null);
      invalidateSaved();
    }
  }), [invalidateSaved]);
  useEffect(() => onExportDownloadFallback(() => {
    const generation = documentGeneration.current;
    return message => {
      if (generation === documentGeneration.current) setExportDownloadNote(previous => previous ? `${previous}\n${message}` : message);
      else showEarlierSaveNote({ text: message, tier: 'caution' });
    };
  }), [showEarlierSaveNote]);
  // A held design may be marked saved without ever reaching storage (for
  // example a share link). Read the hold at unload, including failures after render.
  const quickPicksOffered = useMemo(() => isPristineDefault(tree), [tree]);
  const hasDesignWork = session !== null || dirty || designFile !== null || importedDocument !== undefined || !quickPicksOffered;
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const heldWithoutFile = hasDesignWork && heldSession() !== null
        && !(!dirty && designFile?.format === 'ork' && designFile.via !== 'opened');
      if (leavingForOtherTab.current || !(sessionConflict || heldWithoutFile || motorChoicePending() || isSavingFile()
        || ((autosavePaused || autosaveFailing) && dirty))) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => { window.removeEventListener('beforeunload', onBeforeUnload); };
  }, [sessionConflict, autosavePaused, autosaveFailing, dirty, designFile, hasDesignWork, motorChoicePending]);
  const committedDesign = useRef({ tree, mark: currentMark, motors: mountMotors });
  useLayoutEffect(() => { committedDesign.current = { tree, mark: currentMark, motors: mountMotors }; }, [tree, currentMark, mountMotors]);
  const hasQueuedMotorEdit = () => {
    const motors = mountMotorsRef.current;
    return motors !== committedDesign.current.motors
      && !(starterLanding.current && starterMountId && motors[starterMountId] === starterLanding.current
        && Object.keys(motors).length === 1);
  };
  const hasUnprotectedDesignWork = () => dirty || hasQueuedMotorEdit() || motorChoicePending();
  // Launch, Show charts and flight-data exports hold the engine across a
  // paint. Undo and reload must wait until they are done with the handle.
  const flightHoldsHandle = useFlightHandleHold(simulating || reflying !== null);
  const postFlightHandleHolds = useRef(0);
  const flightWorkInProgress = useCallback(() =>
    flightHoldsHandle.current || postFlightHandleHolds.current > 0, [flightHoldsHandle]);
  const openChooser = useRef<HTMLInputElement>(null);
  const finishOpenChooser = useRef<(() => void) | null>(null);
  const closeOpenChooser = useCallback(() => {
    finishOpenChooser.current?.();
    finishOpenChooser.current = null;
  }, []);
  useEffect(() => {
    // Listen to the file input's native cancel event.
    const chooser = openChooser.current;
    chooser?.addEventListener('cancel', closeOpenChooser);
    return () => {
      chooser?.removeEventListener('cancel', closeOpenChooser);
      closeOpenChooser();
    };
  }, [closeOpenChooser]);
  // Protect the fragment before the mount effect can strip it, and keep that
  // protection until the imported design or replacement offer has committed.
  const [shareOpening, setShareOpening] = useState(() => hasSharePayload(window.location.hash));
  const pendingDesignOpen = shareOpening || shareOffer !== null || pendingOpen !== null;
  const holdReload = dirty || sessionConflict || pendingDesignOpen || openMotorQuestion !== null
    || simulating || reflying !== null || showBatch || bundleSource !== null || (hasDesignWork && (autosavePaused || autosaveFailing));
  const reloadActivity = useRef(true);
  const holdReloadNow = useRef(true);
  const openInProgressNow = useRef(shareOpening);
  const dirtyReloadNow = useRef(true);
  const designWorkNow = useRef(true);
  useLayoutEffect(() => {
    reloadActivity.current = showBatch || bundleSource !== null;
    holdReloadNow.current = holdReload;
    openInProgressNow.current = pendingDesignOpen;
    dirtyReloadNow.current = dirty;
    designWorkNow.current = hasDesignWork;
  });
  const [confirmUpdate, setConfirmUpdate] = useState(false);
  const unfinishedDrafts = useCallback(() => {
    const flight = realFlightDrafts.getSnapshot()?.fields.getSnapshot();
    return [flight?.hasInput ? flight : undefined, revisionDraft.getSnapshot().text,
      plotNameDraft.getSnapshot()?.name, exportLayoutDraft.getSnapshot()];
  }, [realFlightDrafts, revisionDraft, plotNameDraft, exportLayoutDraft]);
  const hasUnfinishedDrafts = useCallback(() => unfinishedDrafts().some(Boolean), [unfinishedDrafts]);
  const subscribeToUpdateDrafts = useCallback((listener: () => void) => {
    if (!confirmUpdate) return () => {};
    const subscribeToFlightFields = () => realFlightDrafts.getSnapshot()?.fields.subscribe(listener);
    let unsubscribeFields = subscribeToFlightFields();
    const unsubscribe = [
      revisionDraft.subscribe(listener), plotNameDraft.subscribe(listener), exportLayoutDraft.subscribe(listener),
      realFlightDrafts.subscribe(() => {
        unsubscribeFields?.();
        unsubscribeFields = subscribeToFlightFields();
        listener();
      }),
    ];
    return () => { unsubscribeFields?.(); unsubscribe.forEach(stop => stop()); };
  }, [confirmUpdate, realFlightDrafts, revisionDraft, plotNameDraft, exportLayoutDraft]);
  const unfinishedUpdateDrafts = useSyncExternalStore(subscribeToUpdateDrafts,
    () => confirmUpdate && hasUnfinishedDrafts());
  const updateFocus = useFocusHandoff<'keep-working'>();
  const [waitingForSaveToReload, setWaitingForSaveToReload] = useState(false);
  const holdReloadForSave = () => {
    if (!isSavingFile()) return false;
    setWaitingForSaveToReload(true);
    void afterFileSaves().then(() => setWaitingForSaveToReload(false));
    return true;
  };
  const reloadOtherTab = () => {
    if (!sessionConflicted() || motorChoicePending() || holdReloadForSave()) return;
    leavingForOtherTab.current = true;
    window.location.reload();
  };
  const reloadWarning = dirty
    ? 'This tab has unsaved changes: save them (.ork) if you want to keep them, then Reload.'
    : sessionConflict ? 'This tab is waiting because another tab changed the autosave. Save this design (.ork) if you want to keep it, then Reload.'
    : hasDesignWork && heldSession() !== null ? 'Save this tab’s design as an .ork file before reloading: autosave does not hold its current work.'
    : pendingDesignOpen || openMotorQuestion !== null || pageActivity.importsInProgress() > 0
      ? 'Save this tab’s design as an .ork file and finish or cancel the pending open first. Reloading can lose this tab’s work.'
      : pendingMotorChoices.length ? 'The selected motor is still loading. Reloading now will discard this choice.' : null;
  // The question before an update goes with its last reason, as when the motor that it waited for has failed to load.
  const updateQuestion = useRef<HTMLSpanElement>(null);
  const updateQuestionStands = unfinishedUpdateDrafts || pendingMotorChoices.length > 0 || dirty
    || sessionConflict || (hasDesignWork && heldSession() !== null);
  useEffect(() => {
    if (!confirmUpdate || updateQuestionStands) return;
    if (updateQuestion.current?.contains(document.activeElement)) versionBadgeButton.current?.focus();
    setConfirmUpdate(false);
  }, [confirmUpdate, updateQuestionStands]);
  const onApplyUpdate = (source: HTMLButtonElement, confirmed = false) => {
    if (holdReloadForSave()) return;
    if (pendingDesignOpen || motorQuestionPending.current || pageActivity.importsInProgress() > 0) {
      setFileNote('Finish or cancel the pending open before reloading. Save this tab’s design as an .ork file first if you want to keep it.', 'warn', true, 'caution');
      return;
    }
    if (reloadActivity.current || openModalCount() > 0 || flightWorkInProgress()) {
      setFileNote('Finish or close the work in progress before reloading.', 'warn');
      return;
    }
    // Decide before SKIP_WAITING changes the worker for every tab. A cancelled
    // beforeunload after activation is too late to keep this build's chunks.
    const approvedDrafts = unfinishedDrafts();
    if (!confirmed && (approvedDrafts.some(Boolean) || motorChoicePending() || dirty
      || sessionConflicted() || (hasDesignWork && heldSession() !== null))) {
      if (confirmUpdate) updateQuestion.current?.querySelector('button')?.focus();
      else updateFocus.handTo('keep-working');
      setConfirmUpdate(true);
      return;
    }
    handoffHeaderFocus(source, versionBadgeButton.current);
    setConfirmUpdate(false);
    const mark = committedDesign.current.mark;
    const outgoingTree = treeRef.current;
    const generation = documentGeneration.current;
    const flights = flightCount.current;
    const conflict = sessionConflicted();
    const held = hasDesignWork ? heldSession() : null;
    const approvedChoices = new Set(motorChoices.current.values());
    // A worker check or activation can outlast the work this click approved.
    void applyUpdate(() => !autosaveReplacementUnmounted.current && !reloadActivity.current
      && openModalCount() === 0
      && !isSavingFile() && !flightWorkInProgress()
      && unfinishedDrafts().every((draft, i) => !draft || draft === approvedDrafts[i])
      && [...motorChoices.current.values()].every(choice => approvedChoices.has(choice))
      && generation === documentGeneration.current && flights === flightCount.current
      && outgoingTree === treeRef.current && mark === committedDesign.current.mark
      && (conflict || !sessionConflicted())
      && (!designWorkNow.current || !heldSession() || held === heldSession()));
  };
  // Dirty stops changing with App; the crash panel's conflict/held design stays live.
  useEffect(() => setReloadHold(() => holdReloadNow.current || openModalCount() > 0 || sessionConflicted()
    || (designWorkNow.current && heldSession() !== null) || pageActivity.importsInProgress() > 0
    || motorQuestionPending.current || motorChoicePending() || flightWorkInProgress() || hasUnfinishedDrafts(),
    () => dirtyReloadNow.current || sessionConflicted() || motorChoicePending() || hasUnfinishedDrafts()
      || (designWorkNow.current && heldSession() !== null),
    () => holdReloadNow.current || sessionConflicted() || (designWorkNow.current && heldSession() !== null)
      || pageActivity.importsInProgress() > 0 || motorChoicePending() || flightWorkInProgress() || hasUnfinishedDrafts(),
    () => openInProgressNow.current || motorQuestionPending.current), [flightWorkInProgress, motorChoicePending, hasUnfinishedDrafts]);
  useEffect(() => {
    if (startupSettled && pendingMotorChoices.length === 0) void settleReloadHold();
  }, [startupSettled, pendingMotorChoices.length]);
  // The hook's counter is session-local; saved provenance carries its prior count.
  const lossyFlights = (session?.lossySaved?.flights ?? 0) + flightCount.current;
  const lossyStatus = designFile && (designFile.format === 'rkt' || designFile.format === 'cdx1')
    ? lossySaveStatus(lossySaved, currentMark, lossyFlights)
      ?? (dirty ? 'Unsaved changes' : null) : null;
  const showLossyStatus = lossyStatus?.startsWith('Saved as') && (lossySaved?.lossCount || lossySaved?.incomplete);
  const liveLossReport = liveLoss?.file === designFile ? liveLoss.report : null;

  // The rocket name lives INSIDE the file; the name on disk can be different.
  // Desktop OpenRocket shows both in its window title, with the same unsaved
  // marker. Keep the browser tab in step with edits, opens and Save As too.
  useEffect(() => {
    document.title = documentTitle(tree.name, designFile, dirty);
  }, [tree.name, designFile, dirty]);

  // Keep the check's effective changes with the loaded motors, including on
  // inactive configurations. A repeat check of the same publication has no new
  // delta, so the original notices stay in place.
  const catalogueLoadouts = useMemo(() => [
    { id: activeConfigId, motors: mountMotors },
    ...savedConfigs.filter(config => config.id !== activeConfigId),
  ], [activeConfigId, mountMotors, savedConfigs]);
  useEffect(() => subscribeCatalogueCheckResult(({ changed }) => {
    if (!changed.length) return;
    setCatalogueChanges(previous => {
      const next = new Map<string, CatalogueChange[]>();
      for (const { id, motors } of catalogueLoadouts) {
        for (const [mountId, motor] of Object.entries(motors)) {
          const { label, meta } = motor;
          const key = catalogueMotorNoticeKey(id, mountId, motor);
          const matching = changedMotorsInDesign({ changed }, [{ label, manufacturer: meta.manufacturer, motorId: meta.motorId }]);
          const changes = matching.length ? matching : previous.get(key);
          if (changes) next.set(key, changes);
        }
      }
      return next;
    });
  }), [catalogueLoadouts]);
  const catalogueNotice = useMemo<Notice | null>(() => {
    if (!catalogueChanges.size) return null;
    const keys = Object.entries(mountMotors).map(([id, motor]) => catalogueMotorNoticeKey(activeConfigId, id, motor));
    const mine = new Map(keys.flatMap(key => catalogueChanges.get(key) ?? []).map(change => [change.motorId, change]));
    return mine.size ? { id: 'catalogue-changed-motor', severity: 'warn', text: designChangeLine([...mine.values()]),
      onDismiss: () => setCatalogueChanges(previous => {
        const remaining = new Map(previous);
        for (const key of keys) remaining.delete(key);
        return remaining;
      }) } : null;
  }, [activeConfigId, catalogueChanges, mountMotors]);
  const copyCatalogueNotices = (id: string | null) => setCatalogueChanges(previous => {
    if (!previous.size) return previous;
    const next = new Map(previous);
    for (const [mountId, motor] of Object.entries(mountMotors)) {
      const changes = previous.get(catalogueMotorNoticeKey(activeConfigId, mountId, motor));
      const destination = catalogueMotorNoticeKey(id, mountId, motor);
      if (changes) next.set(destination, changes);
      else next.delete(destination);
    }
    return next;
  });
  useEffect(() => subscribeCatalogue(() => {
    if (getCatalogueOverlay()) return;
    setCatalogueChanges(new Map());
    setOtherMountOffer(offer => offer?.before?.catalogueChanges.size
      ? { ...offer, before: { ...offer.before, catalogueChanges: new Map() } } : offer);
  }), []);

  const catalogue = useCatalogue();
  useEffect(() => subscribeCatalogue(() => {
    const currentCatalogue = getCatalogue();
    const motors = restoreMotorLabels(designSnapshot.mountMotors, currentCatalogue);
    const configs = designSnapshot.savedConfigs.map(c => restoreConfigLabels(c, currentCatalogue));
    if (motors === designSnapshot.mountMotors
      && configs.every((c, i) => c === designSnapshot.savedConfigs[i])) return;
    migrateSavedMark(designSnapshot, { ...designSnapshot, mountMotors: motors, savedConfigs: configs });
    setMountMotors(motors);
    setSavedConfigs(configs);
  }), [designSnapshot, migrateSavedMark, setMountMotors]);

  // The autosave effect itself sits below `flownAutoDelaysNow`: it carries
  // what a Save would write for each Auto mount's delay, from the export input.

  // Close the 400 ms debounce window on the way out. `pagehide` fires on
  // close, reload and navigation away - and on a mobile browser discarding the
  // page, which `beforeunload` does not. No confirmation dialog: the autosave
  // genuinely restores the design, so stopping every tab close to say so would
  // be a nag rather than a guard — except while another tab holds the slot
  // (`sessionConflict` above), when it does not.
  useEffect(() => {
    const onHide = () => { flushSession(); };
    window.addEventListener('pagehide', onHide);
    return () => { window.removeEventListener('pagehide', onHide); };
  }, []);

  /** The design as it would be saved, as of this render — what a save marks. */
  const latestDesignSnapshot = useRef(designSnapshot);
  useLayoutEffect(() => { latestDesignSnapshot.current = designSnapshot; }, [designSnapshot]);
  /**
   * Clear the design and start over. ONE definition, because the New button
   * now reaches it directly when there is nothing to lose and through the
   * confirmation when there is - and two copies of a twelve-setter reset is
   * exactly the shape of thing that gets fixed in one place only.
   */
  const startNewDesign = async () => {
    // Save/discard the on-screen design first; this second question protects
    // the different design still held in the autosave slot.
    setConfirmNew(false);
    const openId = autosavePausedRef.current ? await askAutosaveReplacement('starts a new design') : undefined;
    if (openId === null) return;
    let newDesign: ReturnType<typeof planNewDesign>;
    try {
      if (openId !== undefined && (!openSeq.isCurrent(openId) || autosaveConsent.current !== openId)) return;
      newDesign = planNewDesign({ launch, measured: { massKg: null, cgM: null } }, openId === undefined ? openSeq : undefined);
    } catch (e) {
      autosaveConsent.current = null;
      setFileNote(`Could not start a new design: ${noteText(e instanceof Error ? e.message : String(e))}`, 'error');
      return;
    }
    setShowBatch(false);
    setShowScale(false);
    setBundleSource(null);
    retireQueuedDoors('a new design started first');
    setPendingOpen(null);
    clearMotorLink();
    documentGeneration.current++;
    deferredFlightMarks.current.clear();
    savedOrkFlight.current = null;
    setShowWeather(false);
    appliedSaveDestination.current = null;
    appliedOrkSaveDestination.current = null;
    setHiddenPartIds(new Set());
    retireMotorChoice();
    setOpenMotorQuestion(null);
    // ONE emptyTree(), for BOTH the state and the mark (importApply's
    // planNewDesign says why that matters). Pressing ✕ New twice used to raise
    // "Start a new design?" on an empty design, which is the always-fires
    // confirmation the comment on the New button warns about. Handing it the
    // open sequence supersedes any Open still in flight (audit 2026-09-22).
    const { snapshot: fresh, mark } = newDesign;
    clearDocumentDrafts();
    commitTreeStep(fresh.tree);
    warningAckDocument.current = { id: crypto.randomUUID(), reservedNodeId: undefined };
    setCatalogueChanges(new Map());
    // Keep a pending starter request alive in case Undo restores its tree.
    setMountMotors(previous => Object.keys(previous).length ? {} : previous);
    setUnmatchedRefs({});
    setSavedConfigs([]);
    setDetachedOverrides({});
    setImportedDocument(undefined);
    setActiveConfigId(null);
    setSelectedId(null);
    setResult(null);
    setLastRun(null);
    setInspectedSummary(null);
    setConfirmNew(false);
    // This tree was built by THIS build, so the stale-autosave warning no
    // longer describes what is on screen (and must not survive into the
    // session the next autosave writes).
    parsedByVersion.current = APP_VERSION;
    setRestoredByOlderBuild(false);
    // The Mach-Alt table belongs to the RASAero file it came in with. Left
    // standing, the drag panel went on offering the PREVIOUS rocket's flight
    // altitudes as a sweep condition for a design that never flew them.
    setFileMachAlt(undefined);
    setDesignFile(null);
    setLossySaved(null);
    setLongitudeReview(null);
    // A stale "Loaded <old rocket>…" banner over a fresh design
    // reads like the import happened again - clear both notes.
    setFileNote(null);
    setRecentNote(null);
    setSimError(null);
    setMotorLoadoutRepair(null);
    setShroudPrompt(null);
    // And where a restored pad mass went: it names the motors and mounts of the
    // design being cleared (seam review of audit 2026-09-22).
    setPadMassNote(null);
    // A measured mass & CG describe the rocket that was WEIGHED, which is the
    // one being cleared — as an import and a Scale already treat them. Kept,
    // the pad-mass arithmetic (services/hardwareMass.ts) took the old rocket's
    // weight as the new one's dry mass: weigh A at 2.0 kg, press New, build a
    // 1.2 kg B and type a 3.0 kg pad mass, and the hardware term came out
    // 0.8 kg short, so B flew light and high (audit 2026-09-22).
    const unweighed: MeasuredFigures = { massKg: null, cgM: null };
    setMeasured(unweighed);
    // The launch conditions stay, but for the Earth model: the new design flies
    // Spherical Earth, as desktop's every new simulation does (planNewDesign).
    // The same object when there was none to drop.
    setLaunch(fresh.launch);
    // An empty design is not work anybody would mind losing, so the NEXT Open
    // must not ask about it. Same reasoning as seeding a first visit clean.
    // The mark is the plan's, taken over exactly the values just set, not from
    // state, which has not re-rendered.
    // eslint-disable-next-line no-restricted-syntax -- ✕ New: an empty design is not work to lose
    markSaved(mark);
    // No await separates the setters from this release; effects see the applied design.
    autosavePausedRef.current = false;
    setAutosavePaused(false);
    autosaveConsent.current = null;
    allowSessionReplacement();
  };

  // ---- undo / redo (Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y / buttons) ----
  //
  // The stacks, the 800 ms coalescing, the cap of 50 and the key binding live in
  // hooks/useTreeHistory.ts (called with the tree state, above), tested there.
  // What stays here is what only App knows: what a restored tree needs, and when
  // stepping through history would pull the engine out from under a flight.
  /**
   * A tree coming BACK off the undo/redo stack, with any stated-launch-weight
   * mark a currently-mounted motor has already spent taken off it again.
   *
   * Why undo needs this at all (2026-09-08, from review). Motors live in
   * `mountMotors`, not in the tree, and this stack restores the tree ALONE. So
   * loading the M787 on an imported MESOS — which corrects the sustainer from
   * 23.310 lb to 7.940 lb and drops the mark — pushed the marked, uncorrected
   * tree onto the stack, and one Ctrl+Z put the mark and the motor-inclusive
   * override back UNDER a motor that was still mounted: 6.97 kg heavy again,
   * silently, and no longer correctable because the mark had returned.
   *
   * Re-running the reconcile on the restored tree is the fix that holds for
   * every stack entry rather than for the one the assignment happened to push:
   * a marked stage under a mounted motor is a wrong number whichever way the
   * user arrived at it. Identity for every design that carries no mark.
   *
   * IT SAYS SO NOW (2026-09-08, from review). v0.120 threw the notes away on
   * the reasoning that a paragraph about stated launch weights is not what
   * Ctrl+Z asked for. What Ctrl+Z asked for even less is a stage mass that
   * moves by tens of pounds with nothing on screen: on MESOS a Ctrl+Z with a
   * motor mounted moves the sustainer by 6.97 kg either way — corrected, or
   * cleared because the motor mounted now is not the one the file named. The
   * notice bar is the one place the app says what it did to a number, and this
   * is a number it changed.
   *
   * Held in a ref because `undo`/`redo` are stable callbacks (the history
   * hook's) and must not close over a render's `mountMotors`.
   */
  const spendSpentMarks = useRef<(t: RocketTree) => RocketTree>((t) => t);
  spendSpentMarks.current = (t) => {
    const motors = restoringMotors.current ?? mountMotors;
    restoringMotors.current = null;
    const spent = reconcileAllIncludedMotors(t, attachedSet(motors), statedWeightText);
    // Each line with the tier its producer flagged (D7 I17), as the open and the
    // open-motor answer show it — not a plain Information strip (review of b9-int).
    if (spent.notes.length) {
      setGroupNote(spent.notes.join('\n'), spent.severity, undefined, { lines: tierLines(spent.notes, noteFlags(spent.notes)) });
    }
    return spent.tree;
  };
  // ---- engine build + static analysis on every tree change ----
  // KEYED ON `tree.components`, NOT `tree`. The Rocket name input does
  // `setTree({ ...tree, name })` on every keystroke: the spread keeps the SAME
  // components array, so nothing physical moved — but tree's identity did, and
  // on tree identity this chain re-ran `resetEngine()`, `OrkRocket.buildTree`,
  // `staticInfo()` and a fresh one-point `dragSweep` for every character typed.
  // Measured against the shipped artifact on a THREE-component rocket:
  // 11.35 ms for resetEngine + buildTree + staticInfo, plus 0.91 ms for the
  // dragSweep `designCd` then performs — ~12 ms of synchronous main-thread work
  // per keystroke, and CLAUDE.md records the TeaVM kernel at 11–16x the JVM,
  // so a real 40-component design is materially worse.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- tree.components deliberately: a rename must not re-run this
  const mounts = useMemo(() => motorMounts(tree), [tree.components]);
  useLayoutEffect(() => {
    for (const id of motorChoices.current.keys()) {
      if (!mounts.some(mount => mount.id === id)) retireMotorChoice(id);
    }
  }, [mounts, retireMotorChoice]);
  const failedQuickPickMount = quickPickFailure && mounts.find(m => m.id === quickPickFailure.mountId);
  useEffect(() => {
    if (quickPickFailure && !failedQuickPickMount) setQuickPickFailure(null);
  }, [quickPickFailure, failedQuickPickMount]);
  const mountOrder = useMemo(() => mounts.map(m => m.id!), [mounts]);
  const mountPaths = useMemo(() => new Map([...motorMountPaths({ components: tree.components })]
    .map(([id, mountPath]) => [id, { mountPath }])), [tree.components]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- tree.components deliberately: a rename must not re-run this
  const stageList = useMemo(() => stages(tree), [tree.components]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- tree.components deliberately: a rename must not re-run this
  const nozzleEditableIds = useMemo(() => nozzleEditableStageIds(tree), [tree.components]);
  // A nozzle field being typed in stays listed (CFG-3 review, finding 4). A
  // stage with no motor mount is listed only while it carries a value, so it
  // can be cleared — and the field commits a blank draft as "no value" at
  // once, so backspacing the last digit removed the field from under the
  // cursor and dropped focus on the page. A stage stays here while focus is
  // inside its field, and the list is let go when the workspace changes.
  const [nozzleHeld, setNozzleHeld] = useState<ReadonlySet<string>>(() => new Set());
  const holdNozzle = (id: string, held: boolean) => setNozzleHeld((prev) => {
    if (prev.has(id) === held) return prev;
    const next = new Set(prev);
    if (held) next.add(id);
    else next.delete(id);
    return next;
  });
  const stageNozzles = useMemo(() => tab === 'motors' ? stageList.map(st => nozzleStages({ components: [st] })
    .filter(s => s.id && (nozzleEditableIds.has(s.id) || nozzleHeld.has(s.id))))
    : [], [tab, stageList, nozzleEditableIds, nozzleHeld]);
  const hasRadialLayout = useMemo(() => {
    if (tab !== 'motors') return false;
    const hasRadial = (nodes: ComponentNode[]): boolean => nodes.some(n =>
      (n.type === 'innertube' && typeof n['cluster'] === 'string' && n['cluster'] !== 'single')
      || n.type === 'podset' || n.type === 'parallelstage'
      || hasRadial(n.children ?? []));
    return hasRadial(tree.components);
  }, [tab, tree.components]);
  const hasLaunchGuide = useMemo(() => tab === 'motors' && hasLaunchGuides({ components: tree.components }), [tab, tree.components]);
  // "Staged" for the batch-sim gate: a serial stage OR a separating parallel
  // booster — both make the flight multi-branch (batch across them explodes
  // combinatorially, per the owner's rule). A non-separating pod alone is fine.
  // Memoized (2026-09-08 audit). `hasParallelStage` is a full recursive scan,
  // and on a SINGLE-stage design the `||` never short-circuits — so this walked
  // the whole tree on every App render, including the ones that have nothing to
  // do with the tree (sim progress, a notice dismissal, the 7 s session-note
  // fade). It sat between two memos that exist for exactly this reason.
  const isStaged = useMemo(
    () => stageList.length > 1 || hasParallelStage(tree),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tree.components deliberately: a rename must not re-run this
    [stageList.length, tree.components]);
  // Assigned motors on mounts that still exist in the tree.
  const activeLayer = savedConfigs.find(c => c.id === activeConfigId);
  const activeOverrides = useMemo(() => activeFlightOverrides(savedConfigs, activeConfigId, detachedOverrides),
    // Names and other configuration metadata must not rebuild flight inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only these three map identities affect resolution
    [activeLayer?.deployments, activeLayer?.separations, activeLayer?.ignitions, detachedOverrides]);
  // The saved configurations as they will fly NOW: the active row's motors
  // follow the working set, which a motor pick changes without writing back
  // until a switch, None or a save. An unnamed configuration is labelled by its
  // motors, so every label the user reads — the chooser, the Launch warning,
  // the scope wording, a run's record and Batch's — comes from this list, or a
  // run flown on a D12-5 was filed under “[C6-5]” (review of b9-int, finding 1).
  const liveConfigs = useMemo(() => withActiveConfigSynced(savedConfigs, activeConfigId, mountMotors, unmatchedRefs,
    { components: tree.components }), [savedConfigs, activeConfigId, mountMotors, unmatchedRefs, tree.components]);
  const liveActiveLayer = liveConfigs.find(c => c.id === activeConfigId);
  const overrideConfigLabel = useMemo(() => liveActiveLayer ? savedConfigLabel(liveActiveLayer, tree) : null,
    [liveActiveLayer, tree]);
  // The detached working settings own an override layer whenever no
  // configuration is active and saved ones exist, or they hold an override:
  // ONE owner rule for the scope choices, beginFlightEdit and editIgnition, so
  // an override edited back to the own setting cannot flip the user's chosen
  // scope into an own-setting edit (review of CFG-2).
  const detachedOwnsOverrides = workingSettingsOwnOverrides(savedConfigs, activeConfigId, detachedOverrides);
  // The vitals strip names the working settings only while they carry something.
  const detachedHoldsOverrides = holdsOverrides(detachedOverrides);
  const overrideScopeLabel = overrideScopeText(overrideConfigLabel, detachedOwnsOverrides);
  const flightOwnerKey = activeLayer ? `config:${activeLayer.id}` : 'working:';
  // `edit`: the Launch warning's Show lands on the row's Edit… button (CFG-SPEC A2);
  // the All configurations table lands on the row itself.
  // `nozzle`: Design's read-only Nozzle exit line lands on that stage's field (CFG-SPEC A4).
  const [configPartTarget, setConfigPartTarget] = useState<{ id: string; family: string; focus?: 'edit' } | null>(null);
  useEffect(() => {
    if (tab !== 'motors' || !configPartTarget) return;
    const kind = configPartTarget.family === 'ignition' ? 'mount' : configPartTarget.family === 'nozzle' ? 'nozzle' : 'part';
    const target = document.getElementById(`cfg-${kind}-${configPartTarget.id}`);
    target?.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    const focus = configPartTarget.focus === 'edit'
      ? target?.querySelector<HTMLButtonElement>('.config-part-actions button') ?? target : target;
    focus?.focus({ preventScroll: true });
    setConfigPartTarget(null);
  }, [tab, configPartTarget]);
  useEffect(() => {
    if (tab !== 'motors') setNozzleHeld((prev) => (prev.size ? new Set() : prev));
  }, [tab]);
  const [flyMountTarget, setFlyMountTarget] = useState<string | null>(null);
  useEffect(() => {
    if (tab !== 'motors' || flyMountTarget === null) return;
    const card = document.getElementById(`cfg-mount-${flyMountTarget}`);
    card?.scrollIntoView({ block: 'center',
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    // The control that CHANGES the motor (RES-1c), never "the first control in
    // the card": with a motor loaded that was the card's Remove button, one
    // keypress from unloading the motor with no confirmation.
    document.getElementById(`cfg-mount-${flyMountTarget}-motor`)?.focus({ preventScroll: true });
    setFlyMountTarget(null);
  }, [tab, flyMountTarget]);
  const [ignitionTarget, setIgnitionTarget] = useState<string | null>(null);
  useEffect(() => {
    if (tab !== 'motors' || ignitionTarget === null) return;
    const control = document.getElementById(`ignition-${ignitionTarget}`);
    control?.closest('.mount-card')?.scrollIntoView({ block: 'center',
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    control?.focus({ preventScroll: true });
    setIgnitionTarget(null);
  }, [tab, ignitionTarget]);
  // A motor card's "set on Design ▸" lands on that mount's Max motor length
  // field in the Design property panel (CFG-SPEC A4).
  const [designLengthTarget, setDesignLengthTarget] = useState<string | null>(null);
  const [preflightMassTarget, setPreflightMassTarget] = useState<string | null>(null);
  useEffect(() => {
    if (tab !== 'design' || preflightMassTarget === null || selectedId !== preflightMassTarget) return;
    const field = document.getElementById(`design-override-mass-${preflightMassTarget}`);
    field?.scrollIntoView({ block: 'center' });
    field?.focus({ preventScroll: true });
    setPreflightMassTarget(null);
  }, [tab, preflightMassTarget, selectedId]);
  // Design's Drag analysis section: collapsed by default, session-only (CFG-SPEC B2).
  const [dragOpen, setDragOpen] = useState(false);
  useEffect(() => {
    if (tab !== 'design' || designLengthTarget === null) return;
    const field = document.getElementById(`design-motor-length-${designLengthTarget}`);
    field?.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    field?.focus({ preventScroll: true });
    setDesignLengthTarget(null);
  }, [tab, designLengthTarget, selectedId]);
  const showMotorLengthOnDesign = (mountId: string) => {
    setSelectedId(mountId);
    setDesignLengthTarget(mountId);
    setTab('design');
  };
  /** Design's read-only flight settings: their one editor is a row or field on Motors & Configuration. */
  const showOnConfigTab = (id: string, family: 'recovery' | 'separation' | 'nozzle') => {
    setConfigPartTarget(family === 'nozzle' ? { id, family } : { id, family, focus: 'edit' });
    setTab('motors');
  };
  const showFlightOverride = (target: FlightOverrideSummary['first']) => {
    setShowBatch(false);
    if (target.family === 'ignition') {
      setIgnitionTarget(target.id);
      setTab('motors');
    }
    else {
      // Recovery and separation are edited on Motors & Configuration (CFG-SPEC A2).
      setConfigPartTarget({ id: target.id, family: target.family, focus: 'edit' });
      setTab('motors');
    }
  };
  const flightState = useMemo(() => resolveFlightState(tree, [], null, activeOverrides, mountMotors),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a rocket rename does not alter kernel inputs
    [tree.components, (tree as FlightTree).ignitionDefaults, activeOverrides, mountMotors]);
  const flightTree = useMemo(() => ({ ...withoutWarningAcks(tree), components: flightState.tree.components }), [tree, flightState.tree.components]);
  const mountsWithIgnitionSource = useMemo(() => new Set(mounts
    .filter(mount => hasIgnitionSourceStage(flightTree, mount.id!)).map(mount => mount.id!)), [mounts, flightTree]);
  const launchClockOverrides = useMemo(() => new Set(Object.keys(activeOverrides.ignitions ?? {})
    .filter(id => automaticIgnitionAtLaunch(flightTree, id))), [activeOverrides.ignitions, flightTree]);
  const assigned = useMemo(() => assignedMotorsOf(flightState.mountMotors, mounts), [flightState.mountMotors, mounts]);
  const nozzleRevision = useSyncExternalStore(subscribeNozzleDb, nozzleDbRevision);
  const mountedMotorRecords = useMemo(() => Object.values(mountMotors), [mountMotors]);
  const exLibrary = useMemo(() => {
    const isEx = (motor: MountMotor) => motor.meta.exMotorId !== undefined || motor.meta.manufacturer === 'EX'
      || motor.meta.motorId?.startsWith('ex:') === true;
    return mountedMotorRecords.some(isEx) || savedConfigs.some(c => Object.values(c.motors).some(isEx))
      ? loadExMotors() : [];
    // eslint-disable-next-line react-hooks/exhaustive-deps -- an EX import can replace a library entry under the same id
  }, [mountedMotorRecords, savedConfigs, exLibraryRevision]);
  const publishedExit = useCallback((id: string) => id.startsWith('ex:')
    ? nozzleForMountedEx(id, mountedMotorRecords, key => exLibrary.find(m => m.motorId === key))?.exitDiameterM ?? null
    : publishedExitSync(id, catalogue),
  // Revisions invalidate external library/database data used by the build.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- external store revisions
  [mountedMotorRecords, exLibrary, nozzleRevision, catalogue]);
  const fieldNozzleFor = useCallback((id: string | undefined) => id?.startsWith('ex:')
    ? Promise.resolve(nozzleForMountedEx(id, mountedMotorRecords)) : nozzleForMotorId(id),
  // eslint-disable-next-line react-hooks/exhaustive-deps -- external library revision
  [mountedMotorRecords, exLibraryRevision]);
  useEffect(() => {
    // Live motors (re)start the load whenever the loadout changes, so a failed chunk is retried.
    if (assigned.length || savedConfigs.some(c => Object.keys(c.motors).length)) void loadNozzleDb();
  }, [assigned, savedConfigs]);
  const exportNozzlePending = useMemo(() => {
    return mountedMotorRecords.some(motorWaitsForExportNozzle)
      || savedConfigs.some(c => Object.values(c.motors).some(motorWaitsForExportNozzle));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- publishedExitSync reads the external nozzle database
  }, [mountedMotorRecords, savedConfigs, nozzleRevision]);
  useEffect(() => {
    // S5-1: orphaned motor records (kept for undo) also need nozzle data to qualify flight evidence.
    if (exportNozzlePending) void loadNozzleDb();
  }, [exportNozzlePending]);

  // THE NOZZLE EXIT DIAMETER FOLLOWS THE MOTOR (Eric, 2026-09-13) — the rule,
  // and why it is decided here rather than in NozzleField, are in
  // hooks/useNozzleFollow.ts. It acts on a change of this loadout only.
  // The PRIMARY mount drives the report's lead columns, auto-delay and the
  // weighed pad mass: the topmost-stage mount with a motor (the sustainer's).
  // ONE definition of "the primary" — treeModel.primaryMountOf — shared with
  // the export gate, the .ork attach-on-open and the session migration.
  const primaryMountId = useMemo(() => launchPrimaryOf(tree, assigned), [assigned, tree]);
  /**
   * The primary as the FILE sees it: the topmost-stage mount among the
   * assigned motors AND the unmatched references. When the file's sustainer
   * motor could not be matched this differs from `primaryMountId` (the
   * booster's), and it gates the pad-mass field and the export gate — a value
   * typed under the booster would never reach the file (the gate keeps the
   * primary's), so the field is withheld and the card explains instead.
   */
  const filePrimaryMountId = useMemo(
    () => filePrimaryOf(tree, assigned, unmatchedRefs), [assigned, unmatchedRefs, tree]);
  /**
   * The identity of the motor set on the rocket RIGHT NOW — what a weighed pad
   * mass is keyed to when it is committed, and what a stored key is compared
   * against on every build (hardwareMass 'stale-set'). Built from `assigned`,
   * not the kernel-accepted subset: a refusal is a transient of the curve, not
   * of the rocket that was weighed. The tree's cluster counts are part of it,
   * which is why `tree.components` is a dependency.
   */
  const currentSetKey = useMemo(
    // THE key rule (configSync.padMassSetKey), the one an imported pad mass is
    // keyed by too. It counts the KERNEL's motors for each mount, not just its
    // cluster: an enclosing pod set or parallel stage multiplies it, so an
    // instance-count edit after weighing invalidates the weighing the same way a
    // cluster edit does (2026-09-21).
    () => currentSetKeyOf(tree, assigned),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tree.components, not tree: a rename is not a set change
    [assigned, tree.components]);

  // Three-way aero model (feature #1): classic / supersonic / auto. Auto uses
  // classic until a flight crosses Mach 0.9, then the whole design (display,
  // drag panel, subsequent flights) runs on the supersonic model.
  //
  // Normalized ONCE, in PrefsContext, so the build memo, the flight-reset
  // effect, the run label and both model controls all agree. The Preferences
  // pulldown maps BOTH classic options to aeroModel: 'classic' and tells them
  // apart purely by rogersKbf, so aeroMode alone cannot see a switch between
  // Extended Barrowman and Rogers Kbf. Normalizing rather than depending on
  // prefs.rogersKbf raw (boolean | undefined) also avoids a spurious reset
  // when it settles from undefined to true.
  //
  // `aeroOverride` is the vitals strip's session-only switch — null when the
  // stored preference is in force, which is the case that must stay
  // byte-for-byte what it always was.
  const { aeroMode, effectiveKbf } = effectiveAero(prefs, aeroOverride);
  const effectiveSupersonic = effectiveSupersonicOf(aeroMode, autoSupersonic);
  const effectiveHybrid = aeroMode === 'hybrid';
  const flownAtmosphere = useMemo(() => ({
    aeroMode: effectiveSupersonic ? 'supersonic' as const : aeroMode, effectiveKbf,
  }), [aeroMode, effectiveKbf, effectiveSupersonic]);

  // THE BUILD — services/buildDesign.ts, where the two orderings that decide
  // numbers (the ignition re-applied after the weighed-hardware write; the
  // camera-shroud THICK_FIN filter before the wake sentences) are pinned by
  // tests on a recording handle and on the kernel (audit 2026-09-22, row 494).
  // It never throws: the error is part of the memo's value, because setState
  // during render breaks under StrictMode's double-invoke.
  const editorRocket = useRef<OrkRocket | null>(null);
  const discardUncommittedBuild = useRef<(() => void) | null>(null);
  const flightBuild = useMemo(() => {
    const created: OrkRocket[] = [];
    const build = (resolvedTree: RocketTree): DesignBuild => buildDesign(designBuildInputOf({
      tree: resolvedTree,
      assigned,
      effectiveKbf,
      effectiveSupersonic,
      hybrid: effectiveHybrid,
      measuredDryMassKg: measured.massKg,
      primaryMountId,
      currentSetKey,
      lengthUnit: prefs.units.length,
    }), {
      ...KERNEL_HANDLES,
      build: engine => {
        const rocket = KERNEL_HANDLES.build(engine);
        created.push(rocket);
        return rocket;
      },
      // Auto yields between probes. A render may build a newer design while the
      // flight or reserve still holds its handle. Reserve work can be cancelled
      // by an edit, so its hold only guards the kernel reset.
      reset: () => {
        if (!flightHoldsHandle.current && postFlightHandleHolds.current === 0 && !windReserveAbort.current) KERNEL_HANDLES.reset();
      },
    }, { deferDisplay: true });
    let projection = withFlownNozzles(flightTree, stageMotors(flightTree, assigned), publishedExit);
    let result = build(projection.tree);
    if (!('error' in result) && result.motorFailures.length) {
      // Refused motors must not contribute exit area to a surviving motor.
      const accepted = withFlownNozzles(flightTree,
        stageMotors(flightTree, assigned, refusedMountIdsOf(result.motorFailures)), publishedExit);
      if (flightBuildKeyOf(accepted.tree.components) !== flightBuildKeyOf(projection.tree.components)) result = build(accepted.tree);
      projection = accepted;
    }
    const rocket = 'error' in result ? null : result.rocket;
    for (const candidate of created.splice(0)) if (candidate !== rocket) candidate.release();
    let holds = 0;
    const releaseIfUnused = () => { if (holds === 0 && editorRocket.current !== rocket) rocket?.release(); };
    const hold = () => {
      holds++;
      return () => { holds--; releaseIfUnused(); };
    };
    // StrictMode can discard a build before it commits. A committed build is
    // retired by the layout effect, once the editor has switched handles.
    if (discardUncommittedBuild.current) queueMicrotask(discardUncommittedBuild.current);
    discardUncommittedBuild.current = releaseIfUnused;
    return { ...projection, result, hold, releaseIfUnused };
  },
    // `tree.components`, not `tree` — see the note on `mounts` above. Renaming
    // the rocket is not a design change: `engineTree` passes `tree.name`
    // through structurally and nothing the app reads comes back OUT of the
    // kernel by rocket name (every consumer uses `tree.name` directly), while
    // every physical input here — geometry, component names for the THICK_FIN
    // filter, rail and wake checks — lives inside `tree.components`.
    //
    // `measured.massKg` — the one SCALAR the hardware arithmetic reads from
    // the box, not `measured` — so typing in the CG field does not rebuild
    // the rocket. The pad mass itself is on the primary's record, reached
    // through `assigned`; `currentSetKey` is the set it is checked against.
    // `primaryMountId` derives from `assigned` and `tree`, so it only ever
    // changes when they do.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- names and display units do not affect the physical build; warnings are refreshed below
  [flightTree.components, assigned, publishedExit, effectiveKbf, effectiveSupersonic, effectiveHybrid, measured.massKg, primaryMountId, currentSetKey, flightHoldsHandle]);
  const { result: buildResult, tree: nozzleTree, unresolved: nozzleDbPending, hold: holdFlightBuild, releaseIfUnused } = flightBuild;
  const flownTree = useMemo(() => ({ ...flightTree, components: nozzleTree.components }), [flightTree, nozzleTree.components]);
  const physicalBuild = 'error' in buildResult ? null : buildResult;
  useLayoutEffect(() => {
    editorRocket.current = physicalBuild?.rocket ?? null;
    if (discardUncommittedBuild.current === releaseIfUnused) discardUncommittedBuild.current = null;
    return () => {
      editorRocket.current = null;
      queueMicrotask(releaseIfUnused);
    };
  }, [physicalBuild, releaseIfUnused]);
  const { length: warningLength, angle: warningAngle, motorDimensions: warningMotorDimensions } = prefs.units;
  // Rail, wake and motor-fit checks only display these quantities.
  const warningUnits = useMemo(() => ({
    ...INITIAL_UNITS, length: warningLength, angle: warningAngle, motorDimensions: warningMotorDimensions,
  }), [warningLength, warningAngle, warningMotorDimensions]);
  const kernelWarnings = useMemo(() => {
    if (!physicalBuild) return null;
    try {
      return { texts: physicalBuild.kernelWarningsFor?.(warningLength) ?? physicalBuild.info.warningTexts };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }, [physicalBuild, warningLength]);
  const minStaticMargin = prefs.safetyLimits?.minStaticMargin;
  const maxStaticMargin = prefs.safetyLimits?.maxStaticMargin;
  const { built, warningRefreshError, designWarnings } = useMemo(() => {
    if (kernelWarnings && 'error' in kernelWarnings) return { built: null, warningRefreshError: kernelWarnings.error };
    if (!physicalBuild) return { built: null };
    const info = designSafetyInfo(physicalBuild, nonDefaultSafetyLimits({ minStaticMargin, maxStaticMargin }));
    const staticNote = (text: string) => ({ text, type: knownNoteType(staticWarningKey(text)), ack: undefined });
    if (!physicalBuild.appWarningNotesFor || !kernelWarnings) {
      return { built: { ...physicalBuild, info }, designWarnings: info.warningTexts.map(staticNote) };
    }
    try {
      const fitKeys: (AckKey | undefined)[] = [];
      const appNotes = physicalBuild.appWarningNotesFor(warningUnits, warning => fitKeys.push(warningAckOf(warning)));
      const fitOffset = appNotes.length - fitKeys.length;
      const designWarnings = [...kernelWarnings.texts.map(staticNote),
        ...appNotes.map((note, i) => ({ ...note, ack: fitKeys[i - fitOffset] }))];
      return { designWarnings, built: { ...physicalBuild, info: { ...info,
        warningTexts: designWarnings.map(note => note.text),
        warningTypes: designWarnings.map(note => note.type ?? null),
      } } };
    } catch (e) {
      return { built: null, warningRefreshError: e instanceof Error ? e.message : String(e) };
    }
  }, [physicalBuild, kernelWarnings, warningUnits, minStaticMargin, maxStaticMargin]);
  const safety = effectiveSafetyLimits(prefs.safetyLimits);
  const stabilityBand = `${formatSafetyLimit('minStaticMargin', safety.minStaticMargin, prefs.units).replace(/ cal$/, '')}–${formatSafetyLimit('maxStaticMargin', safety.maxStaticMargin, prefs.units)}`;
  const personalStabilityBand = safety.minStaticMargin !== DEFAULT_SAFETY_LIMITS.minStaticMargin
    || safety.maxStaticMargin !== DEFAULT_SAFETY_LIMITS.maxStaticMargin;
  const warningTexts = built?.info.warningTexts;
  const warningComponents = tree.components;
  const designWarningGroups = useMemo(() => {
    const railFindings = warningTexts?.length
      ? railInterferenceFindings({ components: warningComponents }, warningUnits)
        .filter(f => staticWarningTier(f.text) === 'information') : [];
    const railTexts = new Set(railFindings.map(f => f.text));
    return { railFindings, rest: (designWarnings ?? []).filter(({ text }) => !railTexts.has(text)) };
  }, [warningComponents, warningTexts, warningUnits, designWarnings]);
  const auditCanReadMass = built !== null;
  const auditMasses = useMemo(() => auditCanReadMass ? readAuditMasses(flightTree) : {},
    // The diagnostic reads only components; motor picks and rocket renames do
    // not change computed own-part mass (N028). Keep numeric evidence, not a handle.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- components deliberately: no rocket-name dependency
    [flightTree.components, auditCanReadMass]);
  const designAudit = useMemo(() => preflightAudit(flightTree, auditMasses, built?.info.warningTexts, prefs.units,
    installedMounts(assigned, built ? refusedMountIdsOf(built.motorFailures) : undefined)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- components deliberately: no rocket-name dependency
    [flightTree.components, auditMasses, built, prefs.units, assigned]);
  const stabilityRangeInput = useMemo(() => ({
    tree: { components: tree.components, ignitionDefaults: (tree as FlightTree).ignitionDefaults },
    configs: withActiveConfigTreeSynced(liveConfigs, activeConfigId, tree),
    ...(activeConfigId === null ? { workingMotors: mountMotors, workingUnmatchedRefs: unmatchedRefs } : {}),
    kbf: effectiveKbf, supersonic: effectiveSupersonic, hybrid: effectiveHybrid,
    measuredDryMassKg: measured.massKg,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only components and ignition defaults affect physics; root metadata does not
  }), [tree.components, (tree as FlightTree).ignitionDefaults, liveConfigs, activeConfigId, mountMotors, unmatchedRefs, effectiveKbf, effectiveSupersonic,
    effectiveHybrid, measured.massKg]);

  const buildError = useMemo(() => 'error' in buildResult ? buildResult.errorFor?.(prefs.units) ?? buildResult.error
    : warningRefreshError === undefined ? simError
    : `This design could not be built. Updating its warnings failed: ${noteText(warningRefreshError)}`,
  [buildResult, prefs.units, warningRefreshError, simError]);
  // A fresh array every render whenever the build failed, which invalidated the
  // `notices` memo below on every render (eslint reports it by name). Stable
  // now, so a failed build stops re-rendering the notice stack forever.
  const motorFailures = useMemo(() => physicalBuild?.motorFailures ?? [], [physicalBuild]);
  /**
   * The mounts the build refused. Launch leaves them off the handle and stores
   * the delay vector of the mounts it flew, so every re-fly — and the check
   * that offers one — leaves out the same ones (flightRunner.installedMounts),
   * or the stored vector can never match (audit 2026-09-30).
   */
  const refusedMountIds = useMemo(() => refusedMountIdsOf(motorFailures), [motorFailures]);
  const launchOverrideSummary = useMemo(() => describeFlightOverrides(
    tree, activeOverrides, mountMotors, overrideConfigLabel, prefs.units.altitude, [], refusedMountIds,
  ), [tree, activeOverrides, mountMotors, overrideConfigLabel, prefs.units.altitude, refusedMountIds]);
  const completeLoadout = refusedMountIds.length === 0;
  const unresolvedMounts = useMemo(() => mounts.filter(mount => mount.id && overrideFor(unmatchedRefs, mount.id)
    && !assigned.some(([id]) => id === mount.id)), [mounts, unmatchedRefs, assigned]);
  const unresolvedMotorNames = useMemo(() => unresolvedMounts.map(mount => noteField(mountName(mount))), [unresolvedMounts]);
  const unresolvedLoadout = unresolvedMotorNames.length ? `motor not loaded at ${unresolvedMotorNames.join(', ')}` : null;
  const recoveryLoadoutIssue = unresolvedLoadout ?? (completeLoadout ? null : 'motor omitted from build');
  const installedAssigned = useMemo(() => installedMounts(assigned, refusedMountIds), [assigned, refusedMountIds]);
  const flyThrustWarnings = useMemo(() => asymmetricThrustWarnings(flightTree, installedAssigned), [flightTree, installedAssigned]);
  // One reading of the design answers every motor card that asks whether its charge or burnout ever comes.
  const ignitionCharges = useMemo(() => ignitionChargeContext(flightTree, installedAssigned), [flightTree, installedAssigned]);
  const stageMotorLoadout = useMemo(() => stageMotors(flightTree, installedAssigned, refusedMountIds),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- names and notes do not change the motor loadout
    [flightTree.components, (flightTree as FlightTree).ignitionDefaults, installedAssigned, refusedMountIds]);
  const {
    cleared: nozzleCleared, pending: nozzleFollowPending, pendingExitClears, seed: seedNozzleFollow, restoring: restoreNozzleFollow, recordManualExit,
    stampHistoryTree: stampNozzleHistoryTree,
  } = useNozzleFollow({ loadout: stageMotorLoadout, treeRef, writeTree, lookup: fieldNozzleFor });
  const nozzlePending = nozzleFollowPending || nozzleDbPending;
  const nozzleSaveTitle = nozzleFollowPending ? 'Wait for the nozzle to update for the new motor before saving or sharing' : undefined;
  const motorSaveTitle = 'Wait for the selected motor to load before saving';
  const pendingMotorSaveTitle = pendingMotorChoices.length ? motorSaveTitle : undefined;
  const saveTitle = pendingMotorSaveTitle ?? nozzleSaveTitle;
  const requireResolvedMotorChoice = () => {
    if (motorChoicePending()) throw new Error(motorSaveTitle);
  };
  const configurationLoading = pendingMotorChoices.length > 0 || nozzlePending;
  const canLaunch = !!built && !!primaryMountId && !configurationLoading;
  const launchPendingLabel = pendingMotorChoices.length
    ? { motor: `Loading ${pendingMotorChoices.map(choice => choice.label ?? 'motor').join(', ')}…`,
      reason: 'Wait for the motor to finish loading before launch' }
    : nozzlePending ? { reason: 'Updating the nozzle for this motor before launch' } : undefined;
  /**
   * The hardware this build carries (kg), 0 when none: a provenance term
   * (simReport's motorSetKeyOf) so a pad-mass edit marks the shown flight stale.
   */
  const hardwareDeltaKg = hardwareDeltaKgOf(built);

  /**
   * RECOVERY WEIGHT — the mass that comes down under the chute, which is
   * neither of the two masses the vitals strip used to show. Dry structure
   * plus the SPENT casing: the propellant is gone by apogee. The owner's
   * Wildman only reproduced its measured drogue rate at the sim's own landing
   * mass of 8.786 kg, not the 11.7 kg pad weight, so this is a 33 % error in
   * the one number a canopy is chosen on. See services/recoveryMass.ts.
   *
   * Motors the kernel REFUSED are excluded: their mass is not in `info.mass`,
   * so subtracting their propellant would report a rocket lighter than its own
   * dry structure. Excluding them makes the tile read "load a motor" when the
   * only motor failed, which is the truth.
   */
  // `tree.components`, not `tree` — the same narrowing the four memos above
  // (mounts, stageList, buildResult, physicsKey) already make, and for the same
  // reason: the Rocket name input does `setTree({ ...tree, name })` on EVERY
  // keystroke, so a whole-tree dep re-runs this on every character typed into a
  // field that cannot change its answer. Verified before narrowing: nothing in
  // this computation, or in the functions it calls, reads `tree.name`.
  //
  // Deliberately NOT applied to `pinBlockerToMeasured` below, which is a
  // useCallback that WRITES: narrowing its dep would let it close over a stale
  // tree and setTree an older one back, silently discarding a rename.
  const recoveryInput = useMemo(() => {
    if (!built) return null;
    const failed = new Set(built.motorFailures.map((f) => f.mountId));
    return {
      tree: flightTree,
      info: built.info,
      // The FLOWN specs, hardware included (services/hardwareMass.ts). The
      // single-object path already sees the hardware through `info.mass`, but
      // the multi-stage sustainer path reads `motorBurnoutMass(spec)` from the
      // spec itself (recoveryMass.ts burnoutIn) — handed the catalogue spec it
      // would drop the adapter from the sustainer's recovery weight.
      motors: assigned
        .filter(([id]) => !failed.has(id))
        .map(([id, mm]) => [id, { ...mm, spec: flownSpec(id, mm.spec, built.hardware) }] as const),
      sectionMass: (id: string) => {
        try {
          const v = built.rocket.componentInfo(id).sectionMass;
          return Number.isFinite(v) ? v : null;
        } catch { return null; }
      },
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- tree.components deliberately: a rename must not re-run this
  }, [built, flightTree.components, assigned]);

  /**
   * What the app thinks the rocket weighs on the pad with NO hardware
   * correction — the pad field's placeholder (kg): `massEmpty` plus every
   * accepted motor's CATALOGUE mass, cluster-aware; null when a motor carries
   * no mass curve. Not `info.mass`: once a pad mass is typed that already
   * carries the hardware, and the placeholder must show the uncorrected figure
   * (NumField steps from it when the field is blank).
   */
  const computedPadMassKg = useMemo((): number | null => {
    if (!built || recoveryLoadoutIssue) return null;
    const failed = new Set(built.motorFailures.map((f) => f.mountId));
    const c = catalogueMotorMass(tree, assigned.filter(([id]) => !failed.has(id)));
    return c === null ? null : built.info.massEmpty + c;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- tree.components deliberately: a rename must not re-run this
  }, [built, recoveryLoadoutIssue, tree.components, assigned]);

  /**
   * The weighed motor, for Batch simulate: the candidate matching it on its
   * mount flies with the hardware, every other candidate at catalogue weight.
   * Absent for stale-set, a refusal, and a 'legacy' value the reconcile effect
   * has not yet decided — none of those is a number a sweep should carry.
   */
  const batchWeighed = useMemo(() => {
    if (!built || built.hardware.state !== 'ok') return undefined;
    const h = built.hardware;
    const mm = overrideFor(mountMotors, h.appliedTo);
    if (!mm || mm.padMassWeighedWith === LEGACY_PAD_MASS_KEY) return undefined;
    return {
      mountId: h.appliedTo,
      identity: motorIdentity(mm.meta, mm.spec.designation),
      pinned: !!mm.meta.exMotorId,
      name: mountedMotorName(mm),
      perMotorShiftKg: h.perMotorShiftKg,
      deltaKg: h.deltaKg,
    };
  }, [built, mountMotors]);

  const batchRetainedHardware = useMemo(() => built?.hardware.state === 'ok'
    ? { mountId: built.hardware.appliedTo, deltaKg: built.hardware.deltaKg }
    : undefined, [built]);

  const batchAssignedMotors = useMemo(() => Object.fromEntries(
    Object.entries(flightState.mountMotors).map(([id, mm]) => [id, flownSpec(id, mm.spec, built?.hardware)])),
  [flightState.mountMotors, built]);
  const batchAssignedMotorIds = useMemo(() => batchMotorIds(flightState.mountMotors), [flightState.mountMotors]);
  const batchAssignedAutoDelays = useMemo(() => Object.fromEntries(assigned.map(([id, mm]) => [id, mm.meta.autoDelay === true])), [assigned]);
  const flightIgnitionDefaults = (tree as FlightTree).ignitionDefaults;
  const batchAssignedIgnitions = useMemo(() => Object.fromEntries(
    mounts.map(m => [m.id!, overrideFor(activeOverrides.ignitions, m.id!)
      ?? overrideFor(flightIgnitionDefaults, m.id!) ?? flightState.mountMotors[m.id!]?.ignition
      ?? { event: 'automatic' as const, delay: 0 }])), [mounts, activeOverrides.ignitions, flightIgnitionDefaults, flightState.mountMotors]);

  /**
   * ONE component's own mass (kg), for the recovery-sizing panel's substitution:
   * swapping the chute in the design for a catalogue canopy changes the very
   * weight being sized against, so the panel needs to know what the chute
   * already in there weighs. Null when the kernel cannot answer, which turns
   * the substitution off rather than guessing — see recoverySizing.ts.
   */
  const componentMass = useCallback((node: ComponentNode): number | null => {
    if (!built || !node.id) return null;
    try {
      const v = built.rocket.componentInfo(node.id).mass;
      return Number.isFinite(v) ? v : null;
    } catch { return null; }
  }, [built]);

  /** A part with everything inside it (kg), or null: what a charge pushes off with the nose cone. */
  const sectionMass = (node: ComponentNode): number | null => {
    if (!built || !node.id) return null;
    try {
      const v = built.rocket.componentInfo(node.id).sectionMass;
      return Number.isFinite(v) && v > 0 ? v : null;
    } catch { return null; }
  };

  // Cosmetic edits (rocket/component names, display colors) must NOT wipe the
  // current flight result — reset on a physics-relevant projection of the
  // tree, not on tree identity (renaming used to clear Results per keystroke).
  // `tree.components` for the same reason as `mounts`/`buildResult` above: a
  // rename gives `tree` a fresh identity and this whole recursive strip +
  // JSON.stringify re-ran per keystroke to produce the identical string.
  const physicsKey = useMemo(() => physicsKeyOf(flownTree.components), [flownTree.components]);
  const flightPhysicsKey = useMemo(() => flightBuildKeyOf(flownTree.components), [flownTree.components]);
  // Catalogue relabeling changes only display text. Keep every other motor
  // field (including Auto, ignition and weighing) in the flight-reset key.
  const motorFlightKey = useMemo(() => stableJson(Object.fromEntries(
    Object.entries(flightState.mountMotors).map(([id, mm]) => [id, {
      ...mm, label: undefined, meta: { ...mm.meta, label: undefined },
    }]),
  )), [flightState.mountMotors]);

  useEffect(() => {
    setResult(null);
    setLastRun(null);
    setInspectedSummary(null);
    // Cached re-flights die with the design they were computed for — this
    // effect is the one place that owns that invariant, so a stale flight can
    // never outlive its geometry.
    reflightCache.clear();
    setAutoSupersonic(false); // re-evaluate the auto threshold on the next flight
    // A simulation error describes the flight that threw it, so it dies with
    // the design too. Without this it was cleared ONLY by the next SUCCESSFUL
    // run: the user fixed the thing the message complained about and the red
    // notice stayed up, which reads as though the fix did not take.
    setSimError(null);
    // aeroMode/effectiveKbf are DELIBERATELY NOT deps. They used to be, so
    // that a model switch could not leave the strip showing a stability and an
    // apogee computed under two different models — but throwing the flight
    // away made comparing the two models impossible, which is the whole point
    // of being able to switch them. The flight is now KEPT and MARKED: the
    // Results tab says which model it was flown on when that is no longer the
    // current one, and the strip's Apogee cell carries the same mark. Silent
    // re-labelling is the thing to avoid, not the stale number itself.
    //
    // reflightCache IS listed, and never re-runs this: it is a ref's
    // `.current`, one Map for the life of the app. It is named so the rule can
    // see the whole closure — the lint ceiling is 0, so a genuinely missing
    // dep added here later cannot hide behind this one.
  }, [flightPhysicsKey, motorFlightKey, launch, reflightCache]);
  useEffect(() => {
    const sequence = bandRequest.current;
    setImpulseComparison(null);
    setFinishComparison(null);
    setWindReserveScan(null);
    return () => {
      sequence.id++;
      finishComparisonAbort.current?.abort();
      windReserveAbort.current?.abort();
    };
  }, [renderedDocumentGeneration, flightPhysicsKey, motorFlightKey, launch, hardwareDeltaKg]);
  /**
   * The design on screen, in the three terms the effect above resets on and a
   * fourth — what onLaunch compares the design it flew against before anything
   * it computed lands (audit 2026-09-30). A Launch awaits a paint and, on auto
   * delay, yields between up to eight probes, and the whole UI stays live
   * meanwhile: Open…, a share link, ✕ New, ⏏ Unload, every field on Design and
   * Motors & Configuration. Each of those moves one of these terms; the effect clears
   * the shown flight, the Auto aero upgrade and the error for the design now on
   * screen, and a write landing after it put them back on a design that never
   * flew.
   *
   * The fourth is `hardwareDeltaKg`, the weighed hardware the kernel flies. A
   * Measured mass typed on a design with a weighed pad mass moves it (the typed
   * dry mass wins over the computed one, services/hardwareMass.ts) and none of
   * the three: the tree, the motor records and the conditions stay put. The
   * effect keeps a flight already shown over that edit and marks it ("the
   * weighed pad mass changed since"), as it does a model switch, so it is not
   * one of its keys — but a Launch held through the edit landed its report,
   * "M+", "Flight complete" and the flown-since-save mark on hardware it never
   * flew (the v0.145 release-note claim check).
   *
   * Mirrored on every render, not counted by the effect: a click handler reads
   * it, and must not depend on when an effect last ran.
   */
  const designNow = useRef({ flightPhysicsKey, motorFlightKey, launch, hardwareDeltaKg });
  designNow.current = { flightPhysicsKey, motorFlightKey, launch, hardwareDeltaKg };

  // The measured cost survives LAUNCH edits by design (see lastSimCost above)
  // but must die with the rocket it timed: flying Mach2.trf.ork (~12 s) and
  // then opening a small sport model quoted "roughly 64 s per flight" for a
  // two-second flight. Motors are part of the identity — the thing being
  // costed is this design under this motor's burn. NOT folded into the reset
  // effect above: that one keys on `launch` too, and a launch-condition dep
  // here would wipe the number the moment the time-step field is edited —
  // the exact self-defeat the lastSimCost split exists to prevent.
  useEffect(() => {
    setLastSimCost(null);
  }, [flightPhysicsKey, motorFlightKey]);

  /**
   * Power-off total Cd at a fixed subsonic Mach, for the Design tab's stats.
   *
   * There was no drag coefficient anywhere on the Design tab, so a user could
   * set a Cd override — the headline feature of v0.060 — and watch nothing at
   * all change on screen (the owner, 2026-08-23). This is the number that
   * responds to it. It is a one-point dragSweep, memoised on the build, so it
   * costs one kernel call per design change rather than one per render.
   */
  const designRocket = built?.rocket;
  const designCd = useMemo(() => {
    if (!designRocket) return null;
    try {
      return designCdOf(designRocket);
    } catch {
      // Drag is a nicety; never let it take the stats panel down with it.
      return null;
    }
  }, [designRocket]);

  // ---- Measured mass & CG -> "Build allowance" ballast (v0.061) ----

  /**
   * The existing allowance, if this design already carries one.
   *
   * This memo and the four below it that read the tree — `solePinned` (the
   * check behind `canPinBlocker`), `notices`, `provenanceKey` and `mountSizes`
   * — key on `tree.components`, like `mounts` and `buildResult` above, and for
   * their reason: the Rocket name input does `setTree({ ...tree, name })` on
   * every keystroke, and none of them reads `tree.name` (checked through every
   * function they call). The 8 September audit named nine such memos and
   * f5a4993 narrowed four; these are the other five (audit 2026-09-22, row
   * 513). App.render.test.tsx holds each to it by counting calls to a function
   * that memo alone makes — exhaustive-deps cannot, because it accepts the
   * whole `tree` wherever `tree.components` is read. A callback that WRITES the
   * tree is still never narrowed — see `pinBlockerToMeasured`.
   */
  const allowanceNode = useMemo(
    () => findAllowance(tree),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tree.components deliberately: a rename must not re-run this
    [tree.components]);

  /**
   * Computed dry mass and CG with any existing allowance BACKED OUT, so a
   * re-edit solves against the bare airframe. Without this, typing the same
   * measured numbers a second time would stack a second correction onto the
   * first.
   */
  const bare = useMemo(() => {
    if (!built) return null;
    const massKg = built.info.massEmpty;
    const cgM = built.info.cgEmpty;
    if (!allowanceNode?.id) return { massKg, cgM };
    // An allowance sitting under a mass-overridden stage contributes NOTHING
    // to massEmpty — the kernel zeroes the covered children's weight — so
    // backing it out again would report a "Computed mass" light by exactly the
    // allowance. componentInfo returns the component's own getMass(), which
    // knows nothing about its ancestors' overrides.
    if (suppressingAncestor(tree, allowanceNode.id, 'overrideSubcomponentsMass', 'overrideMass')) {
      return { massKg, cgM };
    }
    try {
      return bareWithoutAllowance(tree, allowanceNode.id, massKg, cgM, id => built.rocket.componentInfo(id));
    } catch {
      return { massKg, cgM };
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- tree.components deliberately: a rename must not re-run this
  }, [built, allowanceNode, tree.components]);

  /**
   * Inserts or moves the ballast. Re-editing UPDATES the existing component
   * rather than adding a second one (the owner asked for exactly this: swap a
   * camera or a battery, re-weigh, and correct the same part). Routed through
   * setTree, so it is a single undoable edit like any other.
   */
  const applyAllowance = (sol: Extract<BallastSolution, { kind: 'ok' }>) => {
    const next = applySolvedAllowance(tree, sol);
    if (next === tree) return;
    commitTreeStep(next);
    // setTree refuses an edit past the instance cap; select only what landed,
    // as the add paths do (audit S7-4).
    const id = findAllowance(next)?.id;
    if (id && findNode(treeRef.current, id)) setSelectedId(id);
  };

  /**
   * The component whose mass override would swallow a Build allowance solved
   * from the measured numbers. v0.073 shipped this as a SILENT no-op: type
   * your scale reading, press Apply, a component appears in the tree, and no
   * number moves. RASAero .CDX1 imports pin every stage this way, so it is
   * reachable by anyone who imports one and then weighs the build.
   */
  const allowanceBlocker = useMemo(() => {
    if (!built || !bare) return null;
    const sol = measured.massKg !== null && measured.cgM !== null
      ? solveBallast({
        computedMassKg: bare.massKg, computedCgM: bare.cgM,
        measuredMassKg: measured.massKg, measuredCgM: measured.cgM,
        rocketLengthM: built.info.length,
      })
      : null;
    if (sol?.kind !== 'ok') return null;
    // Same default length applyAllowance uses for a not-yet-created allowance,
    // read the same way (a non-finite length is none, audit row 522).
    const lengthM = allowanceNode ? num(allowanceNode, 'length', 0.02) : 0.02;
    return coveringMassOverride(tree, sol.stationM, lengthM)
      ?? coveringCGOverride(tree, sol.stationM, lengthM, id => built.rocket.componentInfo(id));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- tree.components deliberately: a rename must not re-run this
  }, [built, bare, measured, tree.components, allowanceNode]);

  /**
   * Pinning is only unambiguous when ONE component's override covers the whole
   * rocket — the measured figures are whole-airframe, the overrides are
   * per-stage, and there is no rule for which stage absorbs the difference.
   * With more than one pinned stage the box states the problem and stops,
   * which is the same refusal the RASAero importer itself makes rather than
   * guessing. The rule is services/buildAllowance.ts's `solePinnedStage`; it
   * reads the stages alone, so it is memoized on them — not on whether this
   * render has a blocker — which is what lets App.render.test.tsx count its
   * calls through a rename.
   */
  const solePinned = useMemo(() => solePinnedStage(tree.components), [tree.components]);
  const canPinBlocker = allowanceBlocker != null && solePinned === allowanceBlocker;

  /**
   * Replace the covering override with what the user actually weighed —
   * desktop OpenRocket's own move, and exact when the covered component is the
   * whole rocket. The CG is expressed from that component's own front, which
   * for a single covering stage is the nose tip.
   */
  const pinBlockerToMeasured = useCallback(() => {
    const blocker = allowanceBlocker;
    if (!canPinBlocker || !blocker?.id || measured.massKg === null || measured.cgM === null) return;
    const repairs: string[] = [];
    const patch = limitPatch(blocker, {
      overrideMass: measured.massKg,
      overrideSubcomponentsMass: true,
      overrideCGX: measured.cgM,
      overrideSubcomponentsCG: true,
      [OVERRIDE_INCLUDES_MOTOR]: undefined,
      [STATED_STAGE_FIGURES]: undefined,
    } as Partial<ComponentNode>, repairs, prefs.units);
    commitTreeStep(updateNode(tree, blocker.id, patch));
    setFileNote(`“${noteField(nameOr(blocker, 'Stage'))}” is now pinned to your measured `
      + noticeQuantity('mass', num(patch, 'overrideMass', measured.massKg), prefs.units)
      + ` and CG ${noticeQuantity('length', num(patch, 'overrideCGX', measured.cgM), prefs.units)}. `
      + 'Clear it under Overrides to go back to the computed geometry.'
      + (repairs.length ? ` ${repairs.join(' ')} Check the pinned mass and CG before flying.` : ''));
    setSelectedId(blocker.id);
  }, [canPinBlocker, allowanceBlocker, measured, tree, prefs.units, setFileNote, commitTreeStep, setSelectedId]);

  /**
   * Everything transient the user should see, in one channel with a severity
   * — services/notices.ts, where each branch's copy and its rule for offering
   * a × are tested by what the list says (audit 2026-09-22, row 501). What
   * stays here is what only App holds: the state it reads and the setters its
   * dismissals call.
   */
  const buildFailed = 'error' in buildResult || warningRefreshError !== undefined;
  // The legacy check changes on dismissal without changing components; a
  // Rocket name edit preserves both inputs the notice rules read from tree.
  const legacyPositionCheck = 'legacyPositionCheck' in tree ? tree.legacyPositionCheck : undefined;
  /*
   * The launch guides that a RockSim file states, compared with the Rod length in use. A notice of its own: it follows both
   * without waiting for another note, does not come back with each save receipt, and once dismissed it stays away until
   * the configuration, Rod length or the design changes. The receipt of an open or a switch leaves its copy to this one.
   */
  const guideLines = useMemo(() => statedGuideNotes({ statedGuides: activeLayer?.statedGuides }, launch.launchRodLengthM, prefs.units.length),
    [activeLayer?.statedGuides, launch.launchRodLengthM, prefs.units.length]);
  const guideKey = guideLines.length ? JSON.stringify([warningAckDesignId, activeConfigId, activeLayer?.statedGuides, launch.launchRodLengthM]) : null;
  const [dismissedGuide, setDismissedGuide] = useState<string | null>(null);
  // A dismissal ends with the state it was for: the same mismatch is news again after another length or configuration.
  if (dismissedGuide !== null && dismissedGuide !== guideKey) setDismissedGuide(null);
  const guideNotice = useMemo((): Notice | null => guideKey === null || guideKey === dismissedGuide ? null : {
    id: 'stated-guide', severity: highestTier(guideLines) === 'caution' ? 'warn' : 'info', tier: highestTier(guideLines),
    text: guideLines.map(line => line.text).join('\n'), group: { lines: guideLines }, onDismiss: () => setDismissedGuide(guideKey),
  }, [guideKey, dismissedGuide, guideLines]);
  // The held receipt shows advice about the motors and delays still in use.
  const fileNoteInForce = useMemo(() => {
    const group = fileNoteState?.group;
    if (!group?.lines.some(line => isStatedGuideNote(line.kind) || isFileDelayNote(line.kind) || line.pluggedMotor)) return fileNoteState;
    const flown = new Set(appliedFileDelayNotes(Object.values(mountMotors)).map(line => line.text));
    // Loaded on a mount of this design, whether or not the build accepts the motor: a refused one keeps its cautions.
    const loaded = new Map(assigned);
    const lines = group.lines.flatMap(line => {
      if (isStatedGuideNote(line.kind) || (isFileDelayNote(line.kind) && !flown.has(line.text))) return [];
      const evidence = line.pluggedMotor;
      if (!evidence) return [line];
      const count = evidence.mounts.filter(({ mountId, identity }) => {
        const motor = loaded.get(mountId);
        return motor?.spec.ejectionDelay === Infinity && !motor.meta.autoDelay
          && motorIdentity(motor.meta, motor.spec.designation) === identity;
      }).length;
      if (count === 0) return [];
      return line.kind !== 'I11.plugged-motor' || count === evidence.mounts.length
        ? [line] : [{ ...line, text: pluggedMotorText(evidence, count) }];
    });
    if (lines.length === group.lines.length && lines.every((line, index) => line === group.lines[index])) return fileNoteState;
    return lines.length ? withFileNoteGroup(fileNoteState!, { ...group, lines }) : null;
  }, [fileNoteState, mountMotors, assigned]);
  const notices = useMemo((): Notice[] => [...designNotices({
    error: buildError,
    buildFailed,
    motorFailures,
    tree,
    assigned,
    restoredByOlderBuild,
    timeStepMigrated,
    timeStepMigratedFrom,
    padMassNote,
    fileNote: fileNoteInForce,
    runsCapped,
    lengthText: (m) => noticeQuantity('motorDimensions', m, prefs.units),
  }, {
    simError: () => setSimError(null),
    staleSession: () => setRestoredByOlderBuild(false),
    timeStep: () => setTimeStepMigrated(false),
    padMassNote: () => setPadMassNote(null),
    fileNote: () => setFileNote(null),
    runsCapped: () => setRunsCapped({ evicted: 0, unsaved: 0, undoEvicted: 0 }),
    legacyPositions: () => writeTree(dismissLegacyPositions(treeRef.current)),
  }), ...cancelledDoorNotes.map(note => ({ id: `cancelled-design-action-${note.id}`, text: note.text, severity: 'warn' as const,
    onDismiss: () => setCancelledDoorNotes(previous => previous.filter(entry => entry.id !== note.id)) })),
  ...(waitingForSaveToReload ? [{ id: 'reload-waiting-for-save', text: SAVE_BEFORE_RELOAD, severity: 'warn' as const }] : []),
  ...(guideNotice ? [guideNotice] : []), ...(motorLoadoutRepair ? [motorLoadoutRepair] : []), ...(catalogueNotice ? [catalogueNotice] : []),
  ...(quickPickFailure && failedQuickPickMount && tab !== 'motors' ? [{
    id: 'quick-pick-failure', text: quickPickFailure.text, severity: 'warn' as const,
    onDismiss: () => setQuickPickFailure(null),
  }] : [])],
  // eslint-disable-next-line react-hooks/exhaustive-deps -- components and legacy check deliberately: a rename must not re-run this (row 513)
  [buildError, buildFailed, motorFailures, fileNoteInForce, guideNotice, setFileNote, cancelledDoorNotes, waitingForSaveToReload, motorLoadoutRepair, catalogueNotice,
    restoredByOlderBuild, timeStepMigrated, timeStepMigratedFrom, padMassNote, runsCapped,
    tree.components, legacyPositionCheck, treeRef, writeTree, assigned, prefs.units.motorDimensions, quickPickFailure, failedQuickPickMount, tab]);

  /** Assigns a motor to a mount, with the propellant-aware ignition default. */
  const assignMotor = (targetMountId: string, label: string, spec: MotorSpec, meta: MotorMeta, sourceMountId?: string, bulkNotes?: ImportNote[]) => {
    retireMotorChoice(targetMountId);
    // THE LIVE TREE, not this render's (2026-09-08, from review). Both motor
    // pickers call `onSelect` only after an AWAITED thrust-curve fetch, so the
    // `tree` this closure captured can be several renders old by the time the
    // motor arrives — and on a two-stage design two picks can even land in one
    // flush, where the second would rebuild the whole tree from a snapshot
    // taken before the first. See the note on `treeRef`.
    const live = treeRef.current;
    const beforeMotors = mountMotorsRef.current;
    const replaced = overrideFor(beforeMotors, targetMountId);
    // Pure decisions; keep the live reads and React effect order here (audit 2026-10-11, S2-8).
    const plan = planMotorAssignment({ tree: live, targetMountId, label, spec, meta,
      refs: unmatchedRefsRef.current, replaced, savedConfigs, activeConfigId, massText, statedWeightText,
      fromOtherMount: sourceMountId !== undefined,
      exitText: m => noticeQuantity('motorDimensions', m, prefs.units) });
    if (sourceMountId !== undefined) {
      plan.fresh = otherMountMotor(plan.fresh, replaced, plan.droppedRef);
    }
    // Dec21:V259-3: capture the old loadout before assigning the motor.
    const fix = plan.reconciliation;
    const nextMotors = assignMotorRecords(beforeMotors, live, targetMountId, plan);
    const correction: MotorHistoryRevision | null = fix?.note && sourceMountId === undefined ? { correction: {
      previous: motorAnswerRevision.current, configId: activeConfigId,
      mountIds: Object.entries(nextMotors).flatMap(([id, motor]) => motor !== ownEntry(beforeMotors, id) ? [id] : []),
    } } : null;
    if (correction && fix) {
      commitTreeStep(fix.tree);
      motorAnswerRevision.current = correction;
    }
    // A fresh pick can yield identical flight data. An offered bulk pick can
    // also go stale if a catalogue check lands before the user applies it.
    setCatalogueChanges(previous => {
      if (!previous.size) return previous;
      const key = catalogueMotorNoticeKey(activeConfigId, targetMountId, plan.fresh);
      const sourceChanges = sourceMountId === undefined ? undefined
        : previous.get(catalogueMotorNoticeKey(activeConfigId, sourceMountId, plan.fresh));
      if (previous.get(key) === sourceChanges) return previous;
      const next = new Map(previous);
      if (sourceChanges) next.set(key, sourceChanges);
      else next.delete(key);
      return next;
    });
    setMountMotors(nextMotors);
    const { repairedConfig, repairNotice } = plan;
    if (repairedConfig && repairNotice) {
      setFileNoteState(prev => retireLoadoutNote(prev, repairedConfig));
      setMotorLoadoutRepair({ ...repairNotice, onDismiss: () => setMotorLoadoutRepair(null) });
    }
    if (plan.exitNote || plan.padMassNote) {
      const lines: ImportNote[] = [];
      if (plan.padMassNote) lines.push({ ...infoLine(plan.padMassNote), tier: plan.padMassTier ?? 'information' });
      if (plan.exitNote) {
        const [caution] = motorOpenCautions([plan.exitNote]);
        lines.push(caution?.kind === 'I11.motor-nozzle-exit-too-wide' ? caution : { ...infoLine(plan.exitNote), tier: 'caution' });
      }
      if (bulkNotes) bulkNotes.push(...lines);
      else setGroupNote(lines.map(line => line.text).join('\n'), highestTier(lines) === 'information' ? 'info' : 'warn', undefined, { lines });
    }
    setUnmatchedRefs((prev) => {
      if (!Object.hasOwn(prev, targetMountId)) return prev;
      const next = { ...prev };
      delete next[targetMountId];
      return next;
    });
    // And the active configuration's STORED copy of that reference, or a
    // reload before the next sync would seed it back (restoreUnmatchedRefs).
    setSavedConfigs(prev => withoutStoredRef(prev, activeConfigId, targetMountId));
    // LAST, so its note wins: a RASAero stage whose stated launch weight still
    // holds this motor's weight has to give it back now, or the motor is
    // counted twice (+79 % on MESOS — services/statedLaunchWeight.ts). Returns
    // null for every design that carries no such mark, which is all of them
    // bar a RASAero import naming a motor the catalogue does not have. It can
    // only collide with the pad-mass notes above when a file left a weighed
    // pad mass on an unmatched reference AND a stage carries the mark, and the
    // mass being 79 % wrong outranks a note about where a weighing went.
    if (fix) {
      if (fix.note) {
        if (correction) {
          const confirmed = [{ text: fix.note, tier: plan.reconciliationTier ?? 'information', kind: 'I17.reconcile' }];
          setFileNoteState({ text: fix.note, severity: fix.severity, tier: plan.reconciliationTier,
            motorAnswer: { revision: correction, provisional: [], confirmed } });
        } else {
          commitTreeStep(fix.tree);
          if (bulkNotes) bulkNotes.push({ ...infoLine(fix.note), tier: plan.reconciliationTier ?? 'information' });
          else setFileNote(fix.note, fix.severity, undefined, plan.reconciliationTier);
        }
      } else {
        // A STALE mark and nothing else: both overrides were already cleared by
        // hand, so this only drops the bookkeeping key. `setTree` would push an
        // undo entry the user cannot see and throw away their redo stack for
        // it, so the mirror is advanced without touching the history
        // (2026-09-08, from review).
        writeTree(fix.tree);
      }
    }
  };

  const offerOtherMounts = (sourceId: string) => {
    const plan = otherMountPlan(treeRef.current, mountMotorsRef.current, sourceId, unmatchedRefsRef.current);
    if (plan.targets.length) setOtherMountOffer({ sourceId, configId: activeConfigId, plan,
      shape: otherMountShape(treeRef.current, sourceId) });
  };
  const otherMountOfferApplies = useMemo(() => otherMountOffer !== null && otherMountOffer.configId === activeConfigId
    && otherMountOffer.shape === otherMountShape(tree, otherMountOffer.sourceId, otherMountOffer.loadedMotorDiameterMm)
    && otherMountStagesHold(tree, otherMountOffer.stages ?? []), [otherMountOffer, activeConfigId, tree]);
  useEffect(() => {
    if (otherMountOffer && !otherMountOfferApplies) setOtherMountOffer(null);
  }, [otherMountOffer, otherMountOfferApplies]);
  useEffect(() => {
    if (otherMountOffer?.before && !otherMountOffer.after) {
      setOtherMountOffer({ ...otherMountOffer, after: { fileNote: fileNoteState, repairNotice: motorLoadoutRepair, catalogueChanges } });
    }
  }, [otherMountOffer, fileNoteState, motorLoadoutRepair, catalogueChanges]);
  const loadOtherMounts = () => {
    if (!otherMountOffer || !otherMountOfferApplies) return;
    const { sourceId } = otherMountOffer;
    const plan = otherMountPlan(treeRef.current, mountMotorsRef.current, sourceId, unmatchedRefsRef.current);
    if (!plan.targets.length) {
      setOtherMountOffer(null);
      return;
    }
    const source = overrideFor(mountMotorsRef.current, sourceId);
    if (!source) return;
    const before = { motors: mountMotorsRef.current, refs: unmatchedRefsRef.current, configs: savedConfigs,
      fileNote: fileNoteState, repairNotice: motorLoadoutRepair, catalogueChanges };
    const beforeTree = treeRef.current;
    // One line per mount and note: each load used to replace the note of the mount before it.
    const lines = plan.targets.flatMap(target => {
      const notes: ImportNote[] = [];
      assignMotor(target.id, source.label, source.spec, source.meta, sourceId, notes);
      return notes.map(note => ({ ...note, text: `${noteField(target.name)}: ${note.text}` }));
    });
    if (lines.length) {
      setGroupNote(lines.map(line => line.text).join('\n'), highestTier(lines) === 'information' ? 'info' : 'warn', undefined, { lines });
    }
    const loadedMotorDiameterMm = source.spec.diameter * 1000;
    setOtherMountOffer({ ...otherMountOffer, plan, before, loadedMotorDiameterMm,
      shape: otherMountShape(treeRef.current, sourceId, loadedMotorDiameterMm),
      stages: otherMountStageChanges(beforeTree, treeRef.current) });
  };
  const undoOtherMounts = () => {
    if (!otherMountOffer?.before || !otherMountOfferApplies) return;
    const { before, plan, configId } = otherMountOffer;
    const ids = plan.targets.map(t => t.id);
    const loaded = mountMotorsRef.current;
    setMountMotors(prev => {
      const next = restoreOtherMounts(prev, before.motors, ids);
      // Normal assignment can satisfy a primary mount's unmatched-motor weighing
      // sentinel. Undo restores that bookkeeping too, without moving its motor.
      for (const [id, old] of Object.entries(before.motors)) {
        if (!ids.includes(id) && overrideFor(prev, id)?.padMassWeighedWith !== old.padMassWeighedWith) next[id] = old;
      }
      return next;
    });
    setUnmatchedRefs(prev => restoreOtherMounts(prev, before.refs, ids));
    const previous = before.configs.find(c => c.id === configId);
    if (previous) setSavedConfigs(prev => prev.map(c => {
      if (c.id !== configId) return c;
      const { unmatched: _u, unmatchedRefs: _r, motorLoadoutRefusal: _f, ...rest } = c;
      return { ...rest, ...(previous.unmatched ? { unmatched: previous.unmatched } : {}),
        ...(previous.unmatchedRefs ? { unmatchedRefs: previous.unmatchedRefs } : {}),
        ...(previous.motorLoadoutRefusal ? { motorLoadoutRefusal: previous.motorLoadoutRefusal } : {}) };
    }));
    if (fileNoteState === otherMountOffer.after?.fileNote) setFileNoteState(before.fileNote);
    if (motorLoadoutRepair === otherMountOffer.after?.repairNotice) setMotorLoadoutRepair(before.repairNotice);
    const afterNotices = otherMountOffer.after?.catalogueChanges;
    setCatalogueChanges(current => {
      const next = new Map(current);
      for (const id of ids) {
        const old = overrideFor(before.motors, id);
        const replacement = overrideFor(loaded, id);
        const oldKey = old && catalogueMotorNoticeKey(configId, id, old);
        const replacementKey = replacement && catalogueMotorNoticeKey(configId, id, replacement);
        if (replacementKey && replacementKey !== oldKey) next.delete(replacementKey);
        if (!oldKey || (oldKey === replacementKey && current.get(oldKey) !== afterNotices?.get(oldKey))) continue;
        const changes = before.catalogueChanges.get(oldKey);
        if (changes) next.set(oldKey, changes);
        else next.delete(oldKey);
      }
      return next;
    });
    if (otherMountOffer.stages?.length) writeTree(restoreOtherMountStages(treeRef.current, otherMountOffer.stages));
    document.getElementById(`cfg-mount-${otherMountOffer.sourceId}-motor`)?.focus({ preventScroll: true });
  };
  const dismissOtherMounts = () => {
    if (!otherMountOffer) return;
    document.getElementById(`cfg-mount-${otherMountOffer.sourceId}-motor`)?.focus({ preventScroll: true });
    setOtherMountOffer(null);
  };

  /**
   * The pad-mass field's commit, SI kg or null. Writes BOTH keys or deletes
   * BOTH — never a null value (dirtyState hashes keys). The key is THIS
   * render's assigned set: the value is a weighing of the rocket as it stands.
   * A typed value supersedes any pad mass the file left on an unmatched
   * reference, so that is stripped too, and any on a tied mount's record
   * (padMassReconcile's typedPadMass; a clear is its dropPadMass, the one a
   * dropped legacy value goes through too).
   */
  type PadMassState = { motors: typeof mountMotors; refs: typeof unmatchedRefs };
  const padMassWrite = useRef<PadMassState | false>();
  const matchesPadMassState = (snapshot: PadMassState) => snapshot.motors === mountMotorsRef.current
    && snapshot.refs === unmatchedRefsRef.current;
  const setPadMass = (mountId: string, kg: number | null) => {
    const motors = typedPadMass(tree, mountId, kg, currentSetKey)(mountMotorsRef.current);
    const refs = stripRefPadMass(unmatchedRefsRef.current);
    // Restore both maps only while every intervening write was this edit's.
    const expected = padMassWrite.current ?? { motors: mountMotors, refs: unmatchedRefs };
    padMassWrite.current = expected && matchesPadMassState(expected) ? { motors, refs } : false;
    setMountMotors(motors);
    setUnmatchedRefs(refs);
  };
  const restorePadMass = (before: PadMassState) => {
    if (!padMassWrite.current || !matchesPadMassState(padMassWrite.current)) return;
    setMountMotors(before.motors);
    setUnmatchedRefs(before.refs);
  };

  /**
   * Reconciling a LEGACY pad mass — the effect that makes v0.116's screenshots
   * impossible. A value keyed 'legacy' (a v0.116/v0.117 session, or a
   * bare-form .ork attached in applyImported) reaches the build with no set
   * key, so `built.hardware` is the arithmetic's verdict on it against the
   * motor now loaded, while the field renders BLANK. After that first build it
   * is re-keyed to the current set or dropped, and the notice says which —
   * the four-way decision and its sentences are
   * services/padMassReconcile.ts's reconcileLegacyPadMass, tested there; what
   * stays here is writing the step into state.
   */
  useEffect(() => {
    // The decision's input and its writes are the headless settle's too
    // (designDerivation.legacyPadMassStepOf, padMassReconcile.legacyPadMassWrite,
    // 2026-10-01): written here as functional updaters, so a write in the same
    // flush — the starter motor landing, a pick — is composed with, not lost.
    const step = legacyPadMassStepOf({
      state: { tree, mountMotors, unmatchedRefs },
      derived: { primaryMountId, filePrimaryMountId, currentSetKey },
      hardware: built ? built.hardware : null,
      text: padMassText,
    });
    if (!step) return;
    const write = legacyPadMassWrite(step);
    setMountMotors(write.motors);
    if (write.refs) setUnmatchedRefs(write.refs);
    setPadMassNote(step.note);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- padMassText is a per-render closure over the same state, and the tree is read as of the build it judges
  }, [built, primaryMountId, filePrimaryMountId, unmatchedRefs, mountMotors, currentSetKey]);

  /**
   * A stored set-identity term for display on the pad-mass line:
   * Resolve loaded identities through the shared motor-name reader;
   * 'unmatched:K' remains 'K (named by the file, not loaded)'.
   */
  const describeIdentity = (identity: string): string => {
    if (identity.startsWith('unmatched:')) {
      return `${noteText(identity.slice('unmatched:'.length))} (named by the file, not loaded)`;
    }
    return noteText(designationForMotorIdentity(identity));
  };

  const launchInProgress = simulating || reflying !== null;
  const launchReady = canLaunch && !launchInProgress;
  const launchMotorRefusal = loadoutRefusalMessage(savedConfigs.find(c => c.id === activeConfigId), tree);
  const nozzleCautionFor: BundleReplay['nozzleCautionFor'] = aero =>
    nozzleLoadCaution(flightTree, stageMotorLoadout, publishedExit, aero, nozzleDbFailed());
  const launchInputs = (flightBuild: NonNullable<typeof built>, primaryMountId: string) => ({
    measuredDryMassKg: measured.massKg,
    publishedExit: (id: string) => !id.startsWith('ex:') && nozzleDbFailed() ? undefined : publishedExit(id),
    weatherSnapshot: weather,
    units: prefs.units,
    advisoryLimits: prefs.flightAdvisories,
    safetyLimits: prefs.safetyLimits,
    built: flightBuild,
    tree: flownTree,
    mountPaths,
    flightOverrides: launchOverrideSummary?.records ?? [],
    derived: { mounts, stageList, assigned, effectiveSupersonic, primaryMountId },
    launch,
    aero: { aeroMode, effectiveKbf },
    activeConfigId,
    savedConfigs,
    // The working set, so an unnamed configuration's label names the motors that fly.
    working: { motors: mountMotors, unmatchedRefs },
    // Stamped from the SAME key every comparison uses (`provenanceKey`,
    // below), so the two cannot be assembled apart.
    provenance: provenanceKey,
  });
  const onLaunch = (options?: unknown) => {
    if (motorChoicePending()) return;
    const link = options && typeof options === 'object' && 'fromLink' in options && options.fromLink === true
      ? options as { fromLink: true; onRun: (runId: string) => void } : null;
    if (launchMotorRefusal) { setSimError(noteText(launchMotorRefusal)); return; }
    if (!built || !primaryMountId || !launchReady || flightHoldsHandle.current) return;
    const request = ++bandRequest.current.id;
    finishComparisonAbort.current?.abort();
    windReserveAbort.current?.abort();
    setImpulseComparison(null);
    setFinishComparison(null);
    setWindReserveScan(null);
    const launchStampEpoch = stampEpoch.current;
    flightHoldsHandle.current = true;
    const releaseFlightBuild = holdFlightBuild();
    sessionDebugLog.record('launch-start');
    // The design this flight flies: this render's, the one `built` was built
    // from. Everything it computed lands after an await, and only while that
    // design still stands (`designNow`, audit 2026-09-30) — an Open, a ✕ New,
    // an ⏏ Unload or an edit made meanwhile has had the reset effect clear the
    // screen for the design that replaced it. An edit to this same design
    // counts: the flight does not describe the edited one, and a Save .ork
    // would not write it into the file as the edited one's. The RUN is kept
    // either way (below), stamped with the design it flew. The fourth term,
    // the weighed hardware, is one the effect does not clear on (`designNow`):
    // a Measured mass typed meanwhile leaves the screen as it was, any flight
    // shown there marked stale, and this flight lands nothing on it.
    const flown = { flightPhysicsKey, motorFlightKey, launch, hardwareDeltaKg, generation: documentGeneration.current };
    const stillFlown = () => documentGeneration.current === flown.generation
      && designNow.current.flightPhysicsKey === flown.flightPhysicsKey
      && designNow.current.motorFlightKey === flown.motorFlightKey && designNow.current.launch === flown.launch
      && designNow.current.hardwareDeltaKg === flown.hardwareDeltaKg;
    setSimulating(true);
    // Flying hands off to the Results workspace — land the user there, focus
    // included: on the Results <main>, before the flight blocks the thread,
    // because the button just pressed is gone or disabled (see resultsMainRef).
    const visibleTop = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--workspace-bar-h')) || 0;
    // A start near the bottom edge shows a line or two: on a phone the report would seem not to have come.
    const readableTop = () => window.innerHeight * 0.6;
    const previousResults = resultsMainRef.current?.getBoundingClientRect();
    const resultsWereVisible = previousResults !== undefined
      && previousResults.bottom > visibleTop() && previousResults.top <= readableTop();
    // Results can shrink and clamp the scroll position without any input from the user.
    const scrollInput = new AbortController();
    let userMoved = false;
    const noteScrollInput = () => { userMoved = true; };
    const inputOptions = { capture: true, passive: true, signal: scrollInput.signal };
    for (const event of ['wheel', 'touchmove', 'pointerdown']) window.addEventListener(event, noteScrollInput, inputOptions);
    window.addEventListener('keydown', event => {
      if ([' ', 'PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown'].includes(event.key)) noteScrollInput();
    }, inputOptions);
    setTab('results');
    void afterPaint().then(async () => {
      const resultsMain = resultsMainRef.current;
      resultsMain?.focus({ preventScroll: true });
      let resultsLanded = false;
      try {
        // THE LAUNCH — services/simulateDesign.ts's flyBuiltDesign (2026-10-01):
        // the flight (flightRunner.flyLaunch: the probe, the Auto upgrade, the
        // auto delay and the handle protocol) and the run built from it, moved
        // out of this closure so a caller with no React flies exactly what this
        // button flies (simulateDesign, simulateFile). App.simulate.test.tsx
        // holds the two to the same bytes; flyBuiltDesign.test.ts pins what it
        // hands the kernel and the report against this body as it stood at
        // 78d3015. The lint gate keeps flyLaunch and buildSimRun out of this
        // file, so the Launch cannot grow a second copy here.
        const { flight, run: report, compareFinishes, scanWindReserve } = await flyBuiltDesign({
          deferWindReserve: true,
          compareFinishes: prefs.compareFinishes,
          ...launchInputs(built, primaryMountId),
          nozzleCaution: nozzleCautionFor({ aeroMode, effectiveKbf }),
          // Rebuilds the engine handle with the flag on after this callback
          // finishes, so the design's displayed statics follow the flight. The
          // runner calls it after its last await: on a design opened meanwhile
          // it put "M+" on the strip and flew every later flight supersonic.
          onSupersonicUpgrade: () => { if (stillFlown()) setAutoSupersonic(true); },
        });
        const run = { ...report, warningAckDesignId };
        const { result: res, execMs } = flight;
        // Saved simulations keeps the flight whatever is on screen now: it is
        // stamped with the design it flew, and selecting it says what changed
        // since — a Launch press never simply vanishes.
        recordRuns(addRun(run));
        sessionDebugLog.record('launch-complete');
        const patchVisibleRun = (patch: RunReportPatch, patchSavedRow = true) => {
          const apply = <R extends SimRun | null,>(entry: R): R =>
            entry?.id === run.id ? { ...entry, ...patch } : entry;
          if (patchSavedRow) setRuns(current => current.some(entry => entry.id === run.id) ? current.map(apply) : current);
          setLastRun(apply);
          historyRef.current?.patchUndoReport(run.id, patch);
        };
        // Hash the snapshot captured by this click, after completing the flight.
        // Read history again when it settles so deletions and newer runs win.
        setTimeout(() => {
          if (stampEpoch.current !== launchStampEpoch) return;
          void flightDesignFingerprint(designSnapshot, exLibrary, refusedMountIds).then(designFingerprint => {
            if (!designFingerprint || stampEpoch.current !== launchStampEpoch) return;
            stampRunDesignFingerprint(run.id, designFingerprint);
            patchVisibleRun({ designFingerprint });
            setBundleSource(current => current?.run.id === run.id
              ? { ...current, run: { ...current.run, designFingerprint } } : current);
            for (const request of preparingBundles.current) {
              if (request.id === run.id) request.designFingerprint = designFingerprint;
            }
          });
        }, 0);
        if (!stillFlown()) {
          // Undo can restore the saved design and make this history entry
          // eligible for its .ork export again.
          if (documentGeneration.current === flown.generation
              && (run.flightConfigId || run.delayResolution?.mounts.some(m => m.mode === 'auto'))) {
            deferredFlightMarks.current.set(run.id, currentMark);
          }
          return;
        }
        link?.onRun(run.id);
        // Bound to the run it produced — the id is what lets a click through
        // the history table come back to these charts.
        setResult({ runId: run.id, value: res });
        setLastRun(run);
        resultsLanded = true;
        setInspectedSummary(null);
        setLastSimCost({ ms: execMs, ...(launch.timeStepS != null ? { timeStepS: launch.timeStepS } : {}) });
        // A flight is work even though it does not touch the design, and the
        // owner asked for it to count. Hooked HERE, at the one place a run is
        // recorded - NOT inside recordRuns, which is also SimResults' delete-one
        // and clear-all callback, where it would mark a design dirty for
        // REMOVING a flight.
        markFlown();
        setSimError(null);
        setUnsaidRunId(run.id);
        setFlightSaid((prev) => ({
          seq: prev.seq + 1,
          text: runStoppedEarly(run) ? 'The flight stopped early. The results are incomplete.'
            : `Flight complete — apogee ${noticeQuantity('altitude', res.summary.maxAltitude, prefs.units)}.`,
        }));
        const isCurrent = () => request === bandRequest.current.id && stillFlown();
        if (scanWindReserve && isCurrent()) {
          const controller = new AbortController();
          const { signal } = controller;
          windReserveAbort.current = controller;
          setWindReserveScan({ runId: run.id, status: 'pending' });
          const releaseReserve = holdFlightBuild();
          const finishReserve = () => {
            if (windReserveAbort.current === controller) windReserveAbort.current = null;
            releaseReserve();
          };
          signal.addEventListener('abort', finishReserve, { once: true });
          let status: 'ready' | 'unavailable' | 'zero-unavailable' = 'unavailable';
          void afterPaint().then(async () => {
            if (signal.aborted || !isCurrent()) return;
            const windAngleReserve = await scanWindReserve({ signal, isCurrent, yieldToUi: afterPaint });
            if (!signal.aborted && windAngleReserve && isCurrent()) {
              const patch = { windAngleReserve };
              const outcome = patchStoredRunReport(run.id, patch);
              if (outcome === 'storage refused') setRunsWriteFailure(runHistoryWriteFailure());
              patchVisibleRun(patch, outcome === 'written');
              const undetermined = windAngleReserve.zeroStatus === 'unavailable' || windAngleReserve.zeroStatus === 'cp-gap';
              if (!undetermined) status = 'ready';
              else if (windAngleReserve.marginCal !== null) status = 'zero-unavailable';
            }
          }).catch(() => {
            // The primary flight remains available if the optional scan fails.
          }).finally(() => {
            signal.removeEventListener('abort', finishReserve);
            if (!signal.aborted) finishReserve();
            const currentFlight = !signal.aborted && isCurrent();
            setWindReserveScan(current => current?.runId === run.id
              ? currentFlight ? { runId: run.id, status } : null
              : current);
          });
        }
        if (compareFinishes) {
          const controller = new AbortController();
          finishComparisonAbort.current = controller;
          void afterPaint().then(async () => {
            try {
              if (!isCurrent() || controller.signal.aborted) return;
              const value = await compareFinishes({ signal: controller.signal, isCurrent, yieldToUi: afterPaint });
              if (value && isCurrent() && !controller.signal.aborted) setFinishComparison({ runId: run.id, value });
            } catch {
              // Optional flights leave the primary report available.
            } finally {
              if (finishComparisonAbort.current === controller) finishComparisonAbort.current = null;
            }
          });
        }
        if (prefs.impulseBand === true) {
          setImpulseComparison({ runId: run.id, band: 'pending' });
          void afterPaint().then(() => {
            if (!isCurrent()) {
              setImpulseComparison(current => current?.runId === run.id ? null : current);
              return;
            }
            let band: ImpulseBand | null = null;
            try {
              band = flyImpulseBand({ tree: flownTree, assigned, hardware: built.hardware,
                refusedMountIds, launch, primaryMountId, flight, run });
            } catch {
              // An unavailable comparison leaves the completed launch report in place.
            }
            setImpulseComparison({ runId: run.id, band });
          });
        }
      } catch (e) {
        // The error is the launched design's, and dies with it like the rest.
        sessionDebugLog.record('launch-failed', e);
        if (stillFlown()) setSimError(e instanceof Error ? e.message : String(e));
      } finally {
        releaseFlightBuild();
        setSimulating(false);
        if (!resultsLanded || resultsWereVisible) scrollInput.abort();
        else void afterPaint().then(() => {
          scrollInput.abort();
          if (!userMoved && resultsMain?.isConnected && document.activeElement === resultsMain
            && stillFlown() && request === bandRequest.current.id) {
            const { top } = resultsMain.getBoundingClientRect();
            if (top < visibleTop() || top > readableTop()) resultsMain.scrollIntoView({ block: 'start' });
          }
        });
      }
    });
  };

  /**
   * The provenance of the design, its motors and the conditions AS THEY STAND:
   * what onLaunch stamps onto every run, and what a stored run is compared
   * against — for the stale marks, for "Show charts" and for the `.ork`
   * `<flightdata>` guard. ONE assembly (simReport's designMatchKeyOf) since the
   * 2026-09-22 audit found it built term by term in four places here.
   *
   * effectiveKbf, not the stored preference: with the vitals strip's session
   * override active the two differ, and the run this is compared against was
   * stamped with the effective value.
   *
   * Deliberately NOT gated on `built && primaryMountId` the way
   * `currentMatchKey` is. That gate is right for the re-fly path — you cannot
   * reproduce a flight without a buildable rocket and a mount — but applying it
   * here made the whole staleness signal vanish in exactly the states where a
   * stored run is most likely to belong to something else: unload the motor, or
   * start a new design, and the report went back to rendering an old flight with
   * nothing to say so. Every term here is computable without a motor.
   */
  // Assembled by designDerivation's provenanceKeyOf (the nozzle and the
  // physics-revision terms with it), which the headless Launch calls too.
  // `tree.components`, not `tree` (row 513, see `allowanceNode`). The memo
  // itself is ~0.3 ms, but a new key per keystroke re-ran everything keyed on
  // it too: `currentMatchKey`, `canShowCharts` and so `chartableRun`'s match
  // against every saved run, and `changedSince`.
  const provenanceKey = useMemo<DesignMatchKey>(() => provenanceKeyOf({
    refusedMountIds,
    physicsKey, tree: flownTree, assigned, hardwareDeltaKg, launch, aero: { aeroMode, effectiveKbf, autoSupersonic },
  // eslint-disable-next-line react-hooks/exhaustive-deps -- tree.components deliberately: a rename must not re-run this
  }), [physicsKey, assigned, refusedMountIds, hardwareDeltaKg, launch, aeroMode, effectiveKbf, autoSupersonic, flownTree.components, nozzleRevision]);
  const recoveryEvents = useMemo(() => matchingRecoveryEvents(flightHistory, provenanceKey,
    (id) => result?.runId === id ? result.value : reflightCache.get(id)),
  // eslint-disable-next-line react-hooks/exhaustive-deps -- Show charts fills the ref-backed cache before clearing reflying
  [flightHistory, provenanceKey, result, reflightCache, reflying]);
  const recoveryFlight = useMemo(() => {
    // The sizing panels join saved branch and deployment evidence by session IDs.
    const run = flightHistory.find(r => !r.importedSummary && runMatchesSessionDesignKey(r, provenanceKey)
      && runMatchesDesign(r, provenanceKey, { includeSeriesRevisions: false }));
    if (run && !run.refusedMountIds?.length && Number.isFinite(run.maxAltitude) && !runStoppedEarly(run)) {
      return run;
    }
    return undefined;
  }, [flightHistory, provenanceKey]);
  const recovery = useMemo((): RecoveryMass => (
    recoveryLoadoutIssue ? { state: 'unavailable', reason: `${recoveryLoadoutIssue}. Recovery weight and canopy sizing need the complete loadout` }
      : recoveryInput ? recoveryMass({ ...recoveryInput, flightEvents: recoveryEvents, distanceUnit: prefs.units.altitude }) : { state: 'no-motor' }
  ), [recoveryLoadoutIssue, recoveryInput, recoveryEvents, prefs.units.altitude]);
  /**
   * One weight per object that comes down (v0.112 arithmetic; v0.115 panel).
   * Same input, same partition, so the panel's per-stage sections can never
   * disagree with the tile above them about the sustainer.
   */
  const recoveryByStage = useMemo((): RecoveryByStage => (
    recoveryLoadoutIssue ? { state: 'unavailable', reason: `${recoveryLoadoutIssue}. Recovery weight and canopy sizing need the complete loadout` }
      : recoveryInput ? recoveryMassByStage({ ...recoveryInput, flightEvents: recoveryEvents, distanceUnit: prefs.units.altitude }) : { state: 'no-motor' }
  ), [recoveryLoadoutIssue, recoveryInput, recoveryEvents, prefs.units.altitude]);

  /** The same key, only when there is a rocket and a motor to re-fly it on. */
  const currentMatchKey = useMemo<DesignMatchKey | null>(
    () => (built && primaryMountId ? provenanceKey : null),
    [built, primaryMountId, provenanceKey],
  );

  // What the time-step caution scales from: this session's own measurement
  // when there has been a flight, else the newest STORED run of this design
  // under these motors (storedSimCost, matched on `provenanceKey` — so it sits
  // after it) — stored runs carry execMs and the step it was measured at
  // (SimRun.timeStepS) precisely so the seconds estimate survives a reload
  // instead of degrading to the bare multiplier.
  const simCostRef = useMemo(
    () => lastSimCost ?? storedSimCost(runs, provenanceKey, tree.name ?? 'Rocket'),
    [lastSimCost, runs, provenanceKey, tree.name]);

  // The provenance vector includes refused Auto mounts for change reporting.
  // Replay needs the installed subset, whose ignition and delay rules are already resolved.
  const replayDelayMounts = useMemo(() => {
    const ids = new Set(installedAssigned.map(([id]) => id));
    return provenanceKey.delayMounts.filter(mount => ids.has(mount.mountId));
  }, [installedAssigned, provenanceKey.delayMounts]);

  /**
   * Whether a stored run's charts can be recovered by re-flying it here.
   *
   * Deliberately NOT gated on a re-fly being in progress: every button that
   * would show its own ⏳ busy label is rendered behind this predicate, so
   * folding "busy" in here would unmount the button the instant it was
   * pressed — and flip the surrounding prose to "this run can no longer be
   * reproduced" for the whole length of the flight reproducing it. The
   * buttons carry `disabled` for that instead.
   */
  const canReplayRun = useCallback((run: SimRun): boolean => {
    if (run.importedSummary) return false;
    // Before the nozzle data arrives this build cannot fade at the end of the burn, and the run did.
    if (!currentMatchKey || !built || !primaryMountId || nozzleDbPending) return false;
    // The mounts the run FLEW, as reflyRun will see them — a refused motor
    // was never in its delay vector (flightRunner.installedMounts).
    return runMatchesReplayDesign(run, currentMatchKey, installedAssigned,
      recordedPrimaryMountId(run, primaryMountId), flightTree, replayDelayMounts);
  }, [currentMatchKey, built, primaryMountId, nozzleDbPending, installedAssigned, flightTree, replayDelayMounts]);
  const canShowCharts = useCallback((run: SimRun) => !reflightCache.has(run.id) && canReplayRun(run), [canReplayRun, reflightCache]);

  const replayStillMatches = useCallback((generation: number, replay: typeof designNow.current) => {
    const latest = designNow.current;
    return generation === documentGeneration.current && latest.flightPhysicsKey === replay.flightPhysicsKey
      && latest.motorFlightKey === replay.motorFlightKey && latest.launch === replay.launch
      && latest.hardwareDeltaKg === replay.hardwareDeltaKg;
  }, []);

  const bundleReplay = (generation: number, design: typeof designNow.current): BundleReplay => ({
    input: built && primaryMountId ? { ...launchInputs(built, primaryMountId), onSupersonicUpgrade: () => {} } : null,
    restore: { supersonic: effectiveSupersonic, kbf: effectiveKbf, hybrid: effectiveHybrid },
    nozzleCautionFor, nozzlePending, flightHoldsHandle, afterPaint,
    stillMatches: () => built?.rocket === editorRocket.current && replayStillMatches(generation, design),
    hold: () => {
      const release = holdFlightBuild();
      postFlightHandleHolds.current += 1;
      return () => { release(); postFlightHandleHolds.current -= 1; };
    },
  });
  const bundleReplayRef = useRef(bundleReplay);
  useLayoutEffect(() => { bundleReplayRef.current = bundleReplay; });

  const replayOnCurrentBuild = useCallback((run: SimRun, flightBuild: NonNullable<typeof built>, mountId: string) => {
    const current = { supersonic: effectiveSupersonic, kbf: effectiveKbf, hybrid: effectiveHybrid };
    return reflyRun(flightBuild.rocket, {
      assigned, tree: flightTree, hardware: flightBuild.hardware, refusedMountIds,
      ...replayMountsForRun(run, flightTree, recordedPrimaryMountId(run, mountId)), delayS: run.delayS,
      motorIdentityVerified: true,
      simOptions: kernelSimOptions(replayLaunchFor(run, launch), { aeroMode: effectiveHybrid ? 'hybrid' : effectiveSupersonic ? 'supersonic' : 'classic', effectiveKbf }),
      fly: current,
      restore: current,
    });
  }, [assigned, flightTree, refusedMountIds, launch, effectiveSupersonic, effectiveKbf, effectiveHybrid]);

  /**
   * The newest stored run this design could still reproduce — what the
   * "nothing to show yet" state offers. A page reload always lands there, and
   * it used to say "this design hasn't flown yet" directly above a table of
   * that same design's flights.
   */
  const chartableRun = useMemo(
    () => runs.find((r) => canShowCharts(r)) ?? null,
    [runs, canShowCharts],
  );

  /**
   * "Show charts" on a stored run: re-fly the design at that run's conditions
   * and cache the series under its id. It deliberately does NOT save a run —
   * six clicks through history must not cost six history rows (nor, thanks to
   * the cache, six flights).
   *
   * The physics is deterministic (fixed seed), so this reproduces the stored
   * flight exactly rather than approximating it — which holds only while the
   * re-fly is handed the delay the run FLEW; services/flightRunner.ts
   * `reflyRun` owns that and the rest of the handle protocol.
   */
  const replayFocus = useRef<string | null>(null);
  const flightPlotsHeading = useRef<HTMLHeadingElement>(null);
  const showChartsFor = useCallback(async (run: SimRun, keyboardButton?: HTMLButtonElement): Promise<void> => {
    // Not while a flight holds this handle. A Launch yields between its
    // auto-delay probes, and a re-fly in one of those yields handed the handle
    // back on the CURRENT model: on an Auto design the probe had upgraded, the
    // rest of the Launch flew Classic under an auto-supersonic stamp (audit
    // 2026-09-30). Every button that calls this waits while one runs; this is
    // the gate behind them.
    if (!built || !primaryMountId || flightHoldsHandle.current || !canShowCharts(run)) return;
    const focusPlots = keyboardButton && document.activeElement === keyboardButton;
    const generation = documentGeneration.current;
    const replay = designNow.current;
    if (focusPlots) handoffFocus(keyboardButton, resultsMainRef.current);
    flightHoldsHandle.current = true;
    const releaseFlightBuild = holdFlightBuild();
    setReflying(run.id);
    setLastRun(run);
    setInspectedSummary(null);
    // Let the busy state paint before the synchronous simulation blocks.
    await afterPaint();
    try {
      if (!replayStillMatches(generation, replay)) return;
      const res = replayOnCurrentBuild(run, built, primaryMountId);
      if (focusPlots) replayFocus.current = run.id;
      cacheFlight(run.id, res);
      setSimError(null);
    } catch (e) {
      setSimError(e instanceof Error ? e.message : String(e));
    } finally {
      releaseFlightBuild();
      flightHoldsHandle.current = false;
      setReflying(null);
    }
  }, [built, primaryMountId, replayOnCurrentBuild, replayStillMatches, cacheFlight, canShowCharts, flightHoldsHandle, holdFlightBuild]);

  /**
   * Re-flies the LAST launch with `series: 'full'` for the flight-data CSV.
   * simulate() now defaults to the summary series payload (all the report
   * needs); the CSV wants every series the kernel records, and the physics
   * is deterministic — same design/motor/conditions/seed reproduce the shown
   * flight exactly, just with more columns. Reuses the Launch path's engine
   * handle and kernelSimOptions — no second sim-setup.
   */
  const fetchFullSeriesResult = useCallback(async (): Promise<FlightResult> => {
    // Not while a flight holds this handle — see showChartsFor. The download
    // buttons wait while one runs; this is the gate behind them.
    if (flightHoldsHandle.current) throw new Error('a flight is running — download once it has finished.');
    if (!built || !primaryMountId || !lastRun) {
      throw new Error('no flight in memory — press Launch first');
    }
    if (nozzleDbPending) throw new Error('the nozzle data is still loading — try again in a moment.');
    // Downloads restore the flown aero model, but must still prove every other
    // provenance term (including kernel revisions) before replaying a stored ID.
    const wasSupersonic = lastRun.aeroModel === 'supersonic'
      || lastRun.aeroModel === 'auto-supersonic';
    const wasKbf = lastRun.rogersKbf ?? effectiveKbf;
    if (!runMatchesReplayDesign(lastRun, { ...provenanceKey,
      aeroMode: lastRun.aeroModel === 'hybrid' ? 'hybrid' : wasSupersonic ? 'supersonic' : 'classic', effectiveKbf: wasKbf, autoSupersonic: false },
    installedAssigned, recordedPrimaryMountId(lastRun, primaryMountId), flightTree, replayDelayMounts)) {
      throw new Error('This flight can no longer be reproduced — press Launch before downloading flight data.');
    }
    // Holds `built.rocket` across the paint below — no undo until it is done
    // (see `postFlightHandleHolds`).
    postFlightHandleHolds.current += 1;
    const releaseFlightBuild = holdFlightBuild();
    try {
      // Let the caller's busy state paint before the synchronous re-simulation.
      await afterPaint();
      // Restore the model the SHOWN flight was flown on, not whatever is
      // selected now. Since a model switch no longer discards the flight, the
      // two can differ — and a CSV that re-flew on today's model would be a
      // different flight from the plots it sits under, under the same name.
      return reflyRun(built.rocket, {
        assigned, tree: flightTree, hardware: built.hardware, refusedMountIds,
        ...replayMountsForRun(lastRun, flightTree, recordedPrimaryMountId(lastRun, primaryMountId)),
        // Auto delay flew the rounded optimum, recorded on the run.
        delayS: lastRun.delayS,
        motorIdentityVerified: true,
        simOptions: { ...kernelSimOptions(replayLaunchFor(lastRun, launch), { aeroMode: lastRun.aeroModel ?? 'classic', effectiveKbf: wasKbf }), series: 'full' },
        fly: { supersonic: wasSupersonic, kbf: wasKbf, hybrid: lastRun.aeroModel === 'hybrid' },
        // Hand the shared handle back on the CURRENT model: the drag panel and
        // the component table read it too.
        restore: { supersonic: effectiveSupersonic, kbf: effectiveKbf, hybrid: effectiveHybrid },
      });
    } finally {
      releaseFlightBuild();
      postFlightHandleHolds.current -= 1;
    }
  }, [built, primaryMountId, lastRun, assigned, refusedMountIds, flightTree, launch, effectiveSupersonic, effectiveKbf, effectiveHybrid, provenanceKey, flightHoldsHandle, installedAssigned, replayDelayMounts, holdFlightBuild, nozzleDbPending]);

  // ---- design file I/O (.ork native, .rkt RockSim) ----
  /**
   * The working set as the writers take it. The mapping — an EX motor's real
   * maker, an Auto mount at the delay it flew, the references on mounts left
   * empty, the pad mass on the primary alone — is services/orkExportMotors.ts's,
   * shared with the crash-recovery download. `flown`: each Auto mount's
   * rounded delay from the newest complete qualifying flight
   * (flownAutoDelaysNow); with none, an Auto mount keeps its provisional delay
   * and the Save says so (autoDelaySaveNote). Loaded motors first, as
   * filePrimaryMountId ranks them, so when two tied mounts BOTH carry a pad
   * mass the one kept is the one under the field the card shows. When that
   * mount carries none, the tied mount's value is kept instead — the file's,
   * under no field (orkExportMotors.ts padMassOnPrimaryOnly) — until a value
   * typed or cleared on the card supersedes it (typedPadMass).
   */
  const exportMotorsMap = (flown: FlownAutoDelays = {}) => assembleExportMotors({
    assigned, unmatchedRefs, tree, activeConfigId, refusedMountIds, exLibrary: loadExMotorExportLibrary,
  }, flown);

  /**
   * Prefer an app flight whose replay evidence still matches this design.
   * Otherwise preserve this opened document's own summary as OUTDATED, with
   * no inferred replay evidence. Global history is never a historical fallback.
   */
  /**
   * The stored results this design is allowed to write into a `.ork`.
   *
   * The RULES live in services/orkFlightData.ts, pure and tested — every one of
   * them guards against writing an authoritative-looking wrong number into a
   * file desktop OpenRocket renders indistinguishably from a fresh result. This
   * is the adapter that hands them the app's state.
   */
  const { components: exportComponents, ignitionDefaults: exportIgnitionDefaults } = tree as FlightTree;
  const exportFlightTree = useMemo<FlightTree>(() => ({
    components: exportComponents, ignitionDefaults: exportIgnitionDefaults,
  }), [exportComponents, exportIgnitionDefaults]);
  const exportHardwareCache = useRef<Parameters<typeof assembleFlightExportInput>[1]>(new Map());
  const makeFlightExportInput = () => {
    const resolved = withFlownNozzles(flightTree, stageMotorLoadout, publishedExit).tree;
    const key = provenanceKeyOf({ tree: resolved, physicsKey: physicsKeyOf(resolved.components),
      assigned, refusedMountIds, hardwareDeltaKg, launch, aero: { aeroMode, effectiveKbf, autoSupersonic } });
    return assembleFlightExportInput({
    runs: flightHistory, importedDocument, savedConfigs, activeConfigId, assigned, unmatchedRefs, refusedMountIds, mounts, provenanceKey: key,
    aeroMode, effectiveKbf, autoSupersonic, hardwareDeltaKg, tree: exportFlightTree, detachedOverrides, mountMotors, launch,
    measuredDryMassKg: measured.massKg, publishedExit,
    }, exportHardwareCache.current);
  };
  const flightExportInput = useMemo(() => makeFlightExportInput(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the factory's data inputs, not its per-render identity
    [flightHistory, importedDocument, savedConfigs, activeConfigId, assigned, unmatchedRefs, refusedMountIds, mounts,
    aeroMode, effectiveKbf, autoSupersonic, hardwareDeltaKg, exportFlightTree, detachedOverrides, mountMotors, launch, measured.massKg, publishedExit, flightTree.components, stageMotorLoadout]);
  // Share one Auto-delay pass and the per-configuration cache across save,
  // loss previews and autosave. Name and notes edits keep the same inputs.
  const flownForAutosave = useMemo(() => flownAutoDelays(flightExportInput), [flightExportInput]);
  const flightDataNow = useMemo(() => flightDataForExportPure(flightExportInput, flownForAutosave), [flightExportInput, flownForAutosave]);
  useLayoutEffect(() => {
    if (dirty || deferredFlightMarks.current.size === 0) return;
    // An exact Undo can restore a flight that completed during an edit. Use
    // the current .ork inputs, because the session model can change since Launch.
    const deferred = new Set(flightHistory.filter(run => deferredFlightMarks.current.get(run.id) === currentMark).map(run => run.id));
    if (deferred.size === 0) return;
    const saved = savedOrkFlight.current;
    const key = activeConfigId ?? '';
    const runId = flightDataNow[key]?.runId;
    const savedRunId = saved ? saved.runIds[key]
      : importedDocument?.storedSimulations.find(sim => sim.configId === key)?.data.runId;
    if (runId && deferred.has(runId) && runId !== savedRunId) {
      markFlown();
      return;
    }
    const delays = flownForAutosave[key];
    if (!delays) return;
    const withoutDeferred = flownAutoDelays({ ...flightExportInput, runs: flightHistory.filter(run => !deferred.has(run.id)) })[key];
    if (Object.entries(delays).some(([id, delay]) => delay !== withoutDeferred?.[id]
      && delay !== (saved ? saved.delays[id] : mountMotors[id]?.spec.ejectionDelay))) markFlown();
  }, [dirty, flightHistory, currentMark, activeConfigId, flightDataNow, importedDocument, flownForAutosave, flightExportInput, mountMotors, markFlown]);

  // Autosave the working state so a closed tab or crash never loses work.
  useEffect(() => {
    if (motorLinkMark !== null && motorLinkMark !== currentMark) setMotorLinkMark(null);
  }, [motorLinkMark, currentMark]);

  type DelaySnapshot = Parameters<typeof autoDelayHardwareKey>[0] & Pick<SessionState, 'unmatchedRefs'>;
  const autoDelayModel = useMemo<AeroProvenance>(() => ({
    aeroModel: effectiveSupersonic ? 'supersonic' : effectiveHybrid ? 'hybrid' : 'classic',
    rogersKbf: effectiveKbf,
    ...(effectiveHybrid ? { hybridBand: APP_HYBRID_BAND } : {}),
  }), [effectiveSupersonic, effectiveHybrid, effectiveKbf]);
  const [restoredAutosaveDelays] = useState(() => session ? verifiedAutosaveDelays(session) : undefined);
  const lastAutosaveDelays = useRef<{
    generation: number;
    snapshot: DelaySnapshot;
    delays: FlownAutoDelays | undefined;
    model: AeroProvenance | undefined;
    models?: SessionState['flownAutoDelayModels'];
  }>({
    generation: documentGeneration.current,
    snapshot: session?.flownAutoDelayHardwareKey !== undefined ? session : designSnapshot,
    delays: restoredAutosaveDelays,
    model: session?.flownAutoDelayModel,
    models: session?.flownAutoDelayModels,
  });
  // Keep the working snapshot recoverable during the catalogue lookup. Never
  // attach provisional flight evidence while the nozzle inputs are unresolved.
  const catalogueNotices = useMemo(() => catalogueChanges.size
    ? catalogueLoadouts.flatMap(({ id: configId, motors }) => Object.entries(motors).flatMap(([mountId, motor]) => {
        const changes = catalogueChanges.get(catalogueMotorNoticeKey(configId, mountId, motor));
        return changes ? [{ configId, mountId, changes }] : [];
      }))
    : [], [catalogueChanges, catalogueLoadouts]);
  useEffect(() => {
    if (autosavePaused) return;
    // A positive exit from the previous motor clears to automatic regardless of
    // lookup outcome. Clear it on the recovery tree but keep the saved exit
    // with the old motors so New can still copy just the working set.
    const workingTree = pendingExitClears ? applyStageNozzles(designSnapshot.tree, pendingExitClears) : designSnapshot.tree;
    const working = workingTree === designSnapshot.tree ? designSnapshot : { ...designSnapshot, tree: workingTree };
    const prior = lastAutosaveDelays.current;
    let delays = flownForAutosave;
    let delayModels: SessionState['flownAutoDelayModels'];
    if (nozzleFollowPending || exportNozzlePending) {
      delays = lookupTable({});
      delayModels = lookupTable({});
      // Each configuration keeps only the delay evidence its own inputs qualify.
      // While the active exit is changing, only the other configurations qualify.
      const configKey = (snapshot: DelaySnapshot, id: string) => {
        const saved = snapshot.savedConfigs?.find(row => row.id === id);
        const active = id === (snapshot.activeConfigId ?? '');
        const config = active && saved ? syncActiveConfig([saved], saved.id, {
          motors: snapshot.mountMotors ?? {}, unmatchedRefs: snapshot.unmatchedRefs ?? saved.unmatchedRefs ?? {}, tree: snapshot.tree,
        })[0] : saved;
        if (!active && !config) return null;
        return autoDelayConfigKey({
          tree: !active && config ? configOntoTree(snapshot.tree, config) : snapshot.tree,
          mountMotors: !active && config ? config.motors : snapshot.mountMotors,
          savedConfigs: config ? [{ ...config, name: null, isDefault: false, unmatched: undefined,
            motorLoadNotes: undefined, stageMassNotes: undefined, stageMassNoteKinds: undefined }] : [],
          activeConfigId: config?.id ?? null,
          measured: snapshot.measured, launch: snapshot.launch,
          // Detached overrides apply only when no saved configuration owns the working set.
          detachedOverrides: config ? undefined : snapshot.detachedOverrides ?? {},
        });
      };
      const configMotors = lookupTable(Object.fromEntries(working.savedConfigs.map(row => [row.id, row.motors])));
      const activeId = working.activeConfigId ?? '';
      if (nozzleFollowPending) delete configMotors[activeId];
      else configMotors[activeId] = working.mountMotors;
      const previousDelays = prior.generation === documentGeneration.current ? prior.delays : undefined;
      for (const [id, motors] of Object.entries(configMotors)) {
        const awaitingLookup = Object.values(motors).some(motorWaitsForExportNozzle);
        const current = awaitingLookup ? undefined : ownEntry(flownForAutosave, id);
        const previous = ownEntry(previousDelays, id);
        if (!current && !previous) continue;
        const key = configKey(working, id);
        if (current && key === configKey(designSnapshot, id)) {
          delays[id] = current;
          delayModels[id] = autoDelayModel;
          continue;
        }
        const priorModel = prior.models === undefined ? prior.model : ownEntry(prior.models, id);
        if (previous && (!priorModel || runMatchesModel(priorModel, { aeroMode, effectiveKbf, autoSupersonic }) === true)
          && key === configKey(prior.snapshot, id)) {
          delays[id] = previous;
          if (priorModel) delayModels[id] = priorModel;
        }
      }
    } else {
      lastAutosaveDelays.current = { generation: documentGeneration.current, snapshot: designSnapshot, delays, model: autoDelayModel };
    }
    saveSessionDebounced({
      ...working,
      ...(pendingStarterMountId ? { pendingStarterMountId } : {}),
      warningAckDesignId,
      warningAckReservedNodeId,
      // A metadata-only correction can leave the saved curve and masses
      // identical after a re-pick. Keep the per-mount reminder with its loadout.
      ...(catalogueNotices.length ? { catalogueNotices } : {}),
      configLayers: 1,
      workingRefsMarkVersion: 1,
      ...(motorLinkMark === currentMark ? { motorLinkMark } : {}),
      importedDocument,
      motorLengthLimitsMigrated: true,
      // Not part of the design either: where applied weather came from.
      // Written only while there is some, so an older session's payload is
      // unchanged until weather is applied.
      ...(weather ? { weather } : {}),
      // Nor this: an opened .CDX1's Mach-Alt table, which Drag analysis offers
      // and Save .CDX1 writes back (K10–K11); only while there is one.
      ...(fileMachAlt ? { fileMachAlt } : {}),
      // The file name is provenance, not a design edit. Restore it beside the
      // rocket name so a reload does not silently change Save As's suggestion.
      ...(designFile ? { designFile } : {}),
      ...(lossySaved?.mark === currentMark && lossySaved.flights === lossyFlights ? { lossySaved } : {}),
      // Nor this: the delay each Auto mount flew, which the crash-recovery
      // .ork writes as a Save would (audit 2026-09-30, item 23). Written only
      // while there is one, so a design with no Auto flight stores what it
      // always did.
      ...(Object.keys(delays).length > 0 ? { flownAutoDelays: delays,
        flownAutoDelayHardwareKey: autoDelayHardwareKey(working),
        ...(delayModels === undefined ? { flownAutoDelayModel: autoDelayModel } : { flownAutoDelayModels: delayModels }) } : {}),
      // The build that PARSED this design, not the one writing the file — see
      // parsedByVersion. writeNow spreads `pending` AFTER its own
      // `appVersion: APP_VERSION`, so this value is the one that reaches
      // storage; the APP_VERSION there is only the fallback for a payload
      // that carries none.
      appVersion: parsedByVersion.current,
      savedMark: savedMark.current ?? undefined, flownSinceSave: flownSinceSave.current,
      ...(savedMark.current && savedOrkFlight.current ? { savedOrkFlight: savedOrkFlight.current } : {}),
    });
  // savedMark and flownSinceSave are useDesignDirty's refs — stable, so naming
  // them costs no runs — and dirtyTick is how they announce a change. `weather`
  // (weather build, step 3) and `flownForAutosave` ride in the same payload,
  // outside the design snapshot, so they are dependencies too.
  }, [motorLinkMark, autosavePaused, exportNozzlePending, nozzleFollowPending, pendingExitClears, designSnapshot, catalogueNotices, importedDocument, dirtyTick, savedMark, flownSinceSave, weather, flownForAutosave, fileMachAlt, designFile, lossySaved, currentMark, lossyFlights, autoDelayModel, aeroMode, effectiveKbf, autoSupersonic, warningAckDesignId, warningAckReservedNodeId, pendingStarterMountId]);

  const downloadAutosavedDesign = async () => {
    setAutosaveDownloadError(null);
    const generation = documentGeneration.current;
    const saveId = ++saveCounter.current;
    try {
      const file = autosavedDesignFile();
      if (!file) {
        const text = 'There is no autosaved design to download.';
        setAutosaveDownloadError(text);
        saveReceipt(generation, saveId, text, 'warn', 'caution', true);
        return;
      }
      const out = await saveFile(file.data, { suggestedName: file.name, mime: file.mime,
        extensions: [file.extension], description: file.description });
      const note = saveOutcomeNote(out);
      if (note) {
        const severity = file.notes.length ? 'warn' : note.severity;
        saveReceipt(generation, saveId, file.ork ? [note.text, ...file.notes].join('\n') : `${note.text} ${recoveryJsonReceipt}`,
          severity, severity === 'warn' ? 'caution' : 'information', true);
      }
    } catch (e) {
      const text = `Autosave download failed: ${noteText(e instanceof Error ? e.message : String(e))}`;
      setAutosaveDownloadError(text);
      saveReceipt(generation, saveId, text, 'error', 'danger');
    }
  };

  /**
   * Save, share and bundle export one synchronized snapshot. The service
   * prepares configurations, live motors and delay notes together; only
   * Save applies the returned mark and synchronized configuration state.
   */
  const requireCurrentExportInput = (generation: number, snapshot: DesignSnapshot, refs: typeof unmatchedRefs) => {
    // A live edit can be ahead of the render that pairs it with the export inputs.
    if (generation !== documentGeneration.current || treeRef.current !== snapshot.tree
        || mountMotorsRef.current !== snapshot.mountMotors || unmatchedRefsRef.current !== refs) {
      throw new Error('The design changed while preparing the export. Try again.');
    }
  };
  const exportDocumentChanged = (generation: number) => {
    if (generation === documentGeneration.current) return false;
    showEarlierSaveNote({ text: 'An earlier export was stopped because another design was opened. Nothing was written or copied.',
      tier: 'information', stopped: true });
    return true;
  };
  const prepareCurrentOrk = async (context?: 'share' | 'bundle', bundleConfigKey?: string) => {
    requireResolvedMotorChoice();
    if (nozzleSaveTitle) throw new Error(nozzleSaveTitle);
    const generation = documentGeneration.current;
    const flightsAtSnapshot = flightCount.current;
    // Recompute after readiness even if this closure predates the DB render.
    await loadNozzleDb();
    requireResolvedMotorChoice();
    const current = orkExportInputRef.current;
    requireCurrentExportInput(generation, current.snapshot, current.unmatchedRefs);
    if (current.nozzleSaveTitle) throw new Error(current.nozzleSaveTitle);
    const { snapshot, assigned, unmatchedRefs, fileMachAlt } = current;
    // Keep the requested set of recorded flights, evaluated against the design
    // and motor loadout that will actually be written.
    const exportInput = { ...current.makeFlightExportInput(), runs: flightHistory };
    const flown = flownAutoDelays(exportInput);
    const flightNotes: string[] = [];
    const prepared = prepareOrkExport({ snapshot, assigned, unmatchedRefs, exLibrary: loadExMotorExportLibrary,
      flown, flightData: flightDataForExportPure(exportInput, flown, flightNotes, context !== 'bundle'), flightNotes, fileMachAlt, context: context === 'share' ? context : undefined });
    const { design } = prepared;
    const bundleMotors = bundleConfigKey === (design.activeConfigId ?? '') ? design.motors
      : design.configs?.find(config => config.id === bundleConfigKey)?.motors;
    const sharedDesignNotes = context === 'bundle' ? [
      ...Object.values(bundleMotors ?? {}).flatMap(motor => autoDelaySaveNote(motor, '.ork') ?? []),
      ...(fileMachAlt?.length ? [ORK_MACH_ALT_LOSS] : []),
    ] : undefined;
    return { ...prepared, sharedDesignNotes,
      snapshot, download: current.download, designFile: current.designFile, flightsAtSnapshot, provenanceKey: current.provenanceKey };
  };

  /**
   * Save a design/export file. On Chrome and Edge this opens a REAL Save-As
   * dialog with the name prefilled and editable and the folder the user's
   * choice; everywhere else it downloads, and says which file it wrote and
   * where — "I did a save as a CDX1 and I don't know where it went" is a
   * tester's own sentence, and silence is what made it possible.
   */
  const download = async (
    content: string | Uint8Array, ext: string, suffix = '',
    // What the written file could not carry (exportRkt's `notes`), said under
    // the save line as a warning — never when the user cancelled, because
    // then no file exists to have lost anything.
    losses: readonly string[] = [],
    lossTier: NoteTier = losses.length ? 'caution' : 'information',
    generation: number,
    saveId: number,
    compatibilityNotes: readonly string[] = [],
  ) => {
    if (exportDocumentChanged(generation)) return { kind: 'cancelled' } as const;
    // CSV gets a UTF-8 BOM: headers can carry non-ASCII (units, symbols), and
    // Excel's double-click open decodes BOM-less CSV as the ANSI codepage.
    // Same convention as the flight-data and run-history CSVs (SimResults).
    const info = FORMAT_INFO[ext] ?? { mime: 'application/octet-stream', description: 'File' };
    const parts: BlobPart[] = ext === 'csv' ? [CSV_BOM, content as BlobPart] : [content as BlobPart];
    // Design formats keep the file's own stem, including spaces and Unicode.
    // Tables and geometry still name the rocket and the data they export;
    // all three design formats become the header's file after a successful write.
    // Only the design saves are App's to judge here; every other write reaches
    // the onCompletedSave rule above.
    const designSave = suffix === '' && ['ork', 'rkt', 'cdx1'].includes(ext.toLowerCase());
    const name = designSave
      ? offeredDesignFileName(designFile, tree.name, ext.toLowerCase() as DesignFileRef['format'])
      : `${rocketFileStem(tree.name)}${suffix}.${ext}`;
    const out = await saveFile(new Blob(parts, { type: info.mime }), {
      suggestedName: name,
      mime: info.mime,
      extensions: [`.${ext}`],
      description: info.description,
      designSave,
    });
    if (designSave && generation !== documentGeneration.current && out.kind === 'saved' && out.destination) {
      if (out.destination === appliedOrkSaveDestination.current) invalidateSaved();
      if (out.destination === appliedSaveDestination.current) {
        if (!appliedOrkSaveDestination.current) invalidateSaved();
        setLossySaved(null);
      }
    }
    if (designSave && ext.toLowerCase() !== 'ork' && out.kind === 'saved' && out.destination
      && out.destination === appliedOrkSaveDestination.current) {
      appliedOrkSaveDestination.current = null;
      invalidateSaved();
    }
    const said = saveOutcomeNote(out, losses);
    if (said && compatibilityNotes.length) said.text += `\n${compatibilityNotes.join('\n')}`;
    const tier = out.kind === 'downloaded' && out.fellBack !== undefined ? 'caution' : lossTier;
    if (suffix === '' && ['ork', 'rkt', 'cdx1'].includes(ext.toLowerCase())
        && (out.kind === 'saved' || out.kind === 'downloaded')) {
      // C-A2: keep the exact bytes written, including lossy formats' own limits.
      recentNoteSave.current = Math.max(recentNoteSave.current, saveId);
      const recentFinished = (note: string | null) => {
        if (generation === documentGeneration.current && saveId === recentNoteSave.current) setRecentNote(note);
        // Keep this save's destination warning and export losses with its Recent note.
        else if (note) showEarlierSaveNote({ text: `${said ? said.text : `Saved “${noteField(out.name)}”.`}\n${note}`, tier: 'caution', saveId });
      };
      if (saveId >= (recentSaveByName.current.get(out.name) ?? 0)) {
        recentSaveByName.current.set(out.name, saveId);
        void new Blob(parts).arrayBuffer().then(bytes => saveId === recentSaveByName.current.get(out.name)
          ? rememberRecentDesign(out.name, bytes) : undefined)
          .then(note => { if (note !== undefined) recentFinished(note); }, () => recentFinished('The app could not keep a copy in Recent. Save a file to keep this design.'));
      }
    }
    // A cancelled dialog says nothing.
    if (said) saveReceipt(generation, saveId, said.text, said.severity, tier, compatibilityNotes.length > 0);
    return out;
  };
  const orkExportInputRef = useRef({
    snapshot: designSnapshot, assigned, unmatchedRefs, fileMachAlt, makeFlightExportInput, download, designFile, nozzleSaveTitle, provenanceKey,
  });
  useLayoutEffect(() => {
    orkExportInputRef.current = {
      snapshot: designSnapshot, assigned, unmatchedRefs, fileMachAlt, makeFlightExportInput, download, designFile, nozzleSaveTitle, provenanceKey,
    };
  });

  // Component data table (issue 2026-08-11a): all components + attributes in
  // the user's units, with engine-computed mass/CG/position where available.
  const buildComponentTable = () => componentTable(
    tree,
    { units: prefs.units, radiusMode: prefs.radiusMode },
    built ? (id) => {
      try { return built.rocket.componentInfo(id); } catch { return null; }
    } : undefined,
    currentComponentFlightSettings,
  );

  const exportComponentData = async (kind: 'csv' | 'xlsx') => {
    const generation = documentGeneration.current;
    const saveId = ++saveCounter.current;
    try {
      requireResolvedMotorChoice();
      const t = buildComponentTable();
      await download(kind === 'csv' ? componentCsv(t) : tableToXlsx(t.headers, t.rows, 'Components'), kind, '-components', [], undefined, generation, saveId);
    } catch (e) {
      saveReceipt(generation, saveId, `Component ${kind.toUpperCase()} export failed: ${noteText(e instanceof Error ? e.message : String(e))}`, 'error', 'danger');
    }
  };

  const onSaveOrk = async (): Promise<SaveOutcome | { kind: 'failed' | 'incomplete' }> => {
    const generation = documentGeneration.current;
    const saveId = ++saveCounter.current;
    const releaseSave = holdFileSave();
    // Caught, like onSaveRkt and onSaveCdx1 below (audit 2026-09-22): the
    // writer can throw on a design it cannot represent, and none of this
    // handler's five callers catches, so a throw was an unhandled rejection —
    // a Save that silently did nothing. 'failed' is not 'cancelled' but stops
    // the same things: nothing is marked saved, and "Save .ork, then open"
    // does not go on to open the other file.
    try {
      // The mark is taken SYNCHRONOUSLY, before the await. `download` opens a
      // Save-As picker that can sit open indefinitely, and the user can keep
      // editing behind it — marking from post-await state would bless those
      // edits as saved when the file on disk does not have them.
      //
      // Everything live — motors, references and what the tree holds for the
      // active configuration — is written back into it FIRST and the mark taken
      // over the synced set (importApply.planOrkSave says why).
      const { savedConfigs: synced, mark, design, snapshot, download, designFile, flightsAtSnapshot } = await prepareCurrentOrk();
      if (generation === documentGeneration.current && stableJson({ ...latestDesignSnapshot.current, tree: withoutWarningAcks(latestDesignSnapshot.current.tree) })
          === stableJson({ ...snapshot, tree: withoutWarningAcks(snapshot.tree) })
          && synced !== snapshot.savedConfigs) setSavedConfigs(synced);
      const losses = design.notes!;
      let omittedMotor = false;
      const hasPreparationNotes = losses.length > 0;
      const out = await download(exportOrk({ ...design, forSavedFile: true, onOmittedMotor: () => { omittedMotor = true; } }),
        'ork', '', losses, omittedMotor || hasPreparationNotes ? 'caution' : highestTier(noteFlags(losses)), generation, saveId);
      // Only a real write counts. 'cancelled' means the user backed out of the
      // picker, and treating that as saved is how work gets discarded silently.
      if (generation === documentGeneration.current
          && (out.kind === 'saved' || out.kind === 'downloaded')) {
        setStarterRequest(null);
        // Full-design persistence is independent of the latest header format:
        // a newer lossy write cannot supersede a successful .ork snapshot.
        // For the same picked file, the last close determines its bytes, even
        // when an older snapshot finishes last. Downloads may be renamed.
        const overwritesSavedOrk = out.kind === 'saved' && out.destination && out.destination === appliedOrkSaveDestination.current;
        const namesCurrentFile = saveId > appliedSave.current
          || (out.kind === 'saved' && out.destination && out.destination === appliedSaveDestination.current);
        if (omittedMotor) {
          // An opened design and a complete download can both have a clean mark without a destination.
          if (overwritesSavedOrk || (saveId > appliedOrkSave.current && (namesCurrentFile || !appliedOrkSaveDestination.current))) {
            if (namesCurrentFile) {
              appliedOrkSave.current = Math.max(appliedOrkSave.current, saveId);
              appliedOrkSaveDestination.current = null;
            }
            savedOrkFlight.current = null;
            invalidateSaved();
          }
        } else if (saveId > appliedOrkSave.current || (out.kind === 'saved' && out.destination
          && (out.destination === appliedOrkSaveDestination.current || out.destination === appliedSaveDestination.current))) {
          appliedOrkSave.current = Math.max(appliedOrkSave.current, saveId);
          appliedOrkSaveDestination.current = out.kind === 'saved' ? out.destination ?? null : null;
          savedOrkFlight.current = {
            delays: lookupTable(Object.fromEntries(Object.entries(design.motors ?? {})
              .filter(([, motor]) => Number.isFinite(motor.delay)).map(([id, motor]) => [id, motor.delay]))),
            runIds: lookupTable(Object.fromEntries(Object.entries(design.flightData ?? {})
              .flatMap(([id, data]) => data.runId === undefined ? [] : [[id, data.runId]]))),
          };
          // eslint-disable-next-line no-restricted-syntax -- the .ork writer kept every motor
          markSaved(mark, flightsAtSnapshot);
        }
        if (namesCurrentFile) {
          // A cancelled or failed newer attempt must not supersede a real write.
          appliedSave.current = Math.max(appliedSave.current, saveId);
          appliedSaveDestination.current = out.kind === 'saved' ? out.destination ?? null : null;
          setDesignFile(savedDesignFileRef(out.name, out.kind, 'ork', snapshot.tree.name, designFile));
          setLossySaved(null);
        }
      }
      return omittedMotor && (out.kind === 'saved' || out.kind === 'downloaded') ? { kind: 'incomplete' } : out;
    } catch (e) {
      saveReceipt(generation, saveId, `Save .ork failed — nothing was written: ${noteText(e instanceof Error ? e.message : String(e))}`, 'error', 'danger');
      return { kind: 'failed' };
    } finally {
      releaseSave();
    }
  };

  // DELIBERATELY does not clear the unsaved-changes mark, and neither does
  // onSaveCdx1 below. Both formats are LOSSY relative to the design in the app:
  // the RockSim export carries name, tree, motors and per-component mass/CG,
  // and measured mass/CG only as a one-stage rocket's known mass, but no launch
  // conditions and no flight configurations; the RASAero export keeps launch
  // but drops configurations, measured and flight data. Treating either as
  // "saved" would let the next Open discard the parts the file does not hold -
  // which is the defect this guard exists for. Only a complete .ork marks.
  // flownForAutosave and flightDataNow are this render's flownAutoDelaysNow()
  // and flightDataForExport(), memoized: the check runs after every edit.
  // Dec21:S13a-17-1: RASAero stages on burnout plus delay, even with a plugged booster.
  const cdx1NozzleLoadout = useMemo(() => stageMotors(flightTree, installedAssigned, refusedMountIds,
    { requireIgnitionCharge: false }), [flightTree, installedAssigned, refusedMountIds]);
  const lossInput = (format: LossyFormat, { refresh = false, forSave = false }: {
    refresh?: boolean; forSave?: boolean;
  } = {}): FormatLossInput => {
    const exportInput = refresh ? makeFlightExportInput() : null;
    const flown = exportInput ? flownAutoDelays(exportInput) : flownForAutosave;
    const exportTree = format === 'cdx1' ? withFlownNozzles(tree, cdx1NozzleLoadout, publishedExit).tree : tree;
    const motors = exportMotorsMap(flown);
    return {
      tree: exportTree,
      storedNozzleTree: tree,
      overrides: activeOverrides, launch, measured, configs: liveConfigs, activeConfigId,
      motors, flightData: exportInput ? flightDataForExportPure(exportInput, flown) : flightDataNow,
      fileMachAlt,
      distanceUnit: prefs.units.altitude,
      units: prefs.units,
      compInfo: format === 'rkt' && built ? rktComponentInfo(tree, id => built.rocket.componentInfo(id)) : {},
      cdx1Figures: format === 'cdx1' && built ? {
        launchMassKg: built.info.mass, launchCgM: built.info.cg,
        // Only omission notes use these figures during a dry run.
        launchStages: stageList.length > 1 && (forSave || Object.values(motors).some(m => Object.hasOwn(m, 'cdx1Omission')))
          ? cdx1StageFigures(exportTree, Object.fromEntries(assigned.filter(([id]) => !refusedMountIds.includes(id))
            .map(([id, mm]) => [id, flownSpec(id, mm.spec, built.hardware)])), built.info)
          : undefined,
      } : format === 'cdx1' ? null : undefined,
    };
  };
  const lossyExportFailed = (format: LossyFormat, e: unknown, generation: number, saveId: number) =>
    saveReceipt(generation, saveId, `${format === 'rkt' ? 'RockSim' : 'RASAero'} export failed: ${noteText(e instanceof Error ? e.message : String(e))}`, 'error', 'danger');
  // Use the latest render at the idle edge, without restarting the timer for
  // unrelated UI renders. The preview reads the current built rocket. The ref is
  // written after render, in a layout effect, so before the timer's effect.
  const lossySaveInput = { lossInput, currentMark, lossyFlights, designFile, download, nozzleSaveTitle,
    snapshot: designSnapshot, unmatchedRefs };
  const lossInputRef = useRef(lossySaveInput);
  useLayoutEffect(() => { lossInputRef.current = lossySaveInput; });
  // CDX1-NAMES-1: opening a CDX1 also starts its header's save check.
  const checkingCdx1 = designFile?.format === 'cdx1';
  const [cdx1NamesStatus, setCdx1NamesStatus] = useState(() => rasaeroMotorNamesReady() ? 'ready' : 'pending');
  useEffect(() => {
    if (!checkingCdx1) return;
    let current = true;
    const finish = () => { if (current) setCdx1NamesStatus(rasaeroMotorNamesReady() ? 'ready' : 'unavailable'); };
    void loadRasaeroMotorNames().then(finish, finish);
    return () => { current = false; };
    // With another file open the list is asked for again, if it did not load before.
  }, [checkingCdx1, designFile]);
  useEffect(() => {
    if (!designFile || designFile.format === 'ork' || simulating || reflying !== null) return;
    if (checkingCdx1 && cdx1NamesStatus === 'pending') return;
    const file = designFile;
    const format = designFile.format;
    const timer = window.setTimeout(() => {
      if (flightHoldsHandle.current) return;
      // A throw building the input still replaces the last report: the header
      // says the check did not finish, never a stale list or nothing at all.
      setLiveLoss({ file, report: checkFormatLossOf(format, () => lossInputRef.current.lossInput(format), Boolean(fileMachAlt?.length)) });
    }, 500);
    return () => window.clearTimeout(timer);
  }, [designFile, designSnapshot, unmatchedRefs, flightHistory, importedDocument, simulating, reflying, flightExportInput,
    prefs.units.altitude, prefs.units.length, prefs.units.pressure, built, catalogue, exLibraryRevision, fileMachAlt, flightHoldsHandle,
    checkingCdx1, cdx1NamesStatus]);
  // The Open, ✕ New and share confirms say what the .rkt or .CDX1 on disk does
  // not keep. Computed now, from the design on screen, while one is open: the
  // header's debounced preview may not have run yet (just after an Open or an
  // edit, or while a flight holds it), and a stale or missing list is wrong.
  const replacing = confirmNew || pendingOpen !== null || shareOffer !== null;
  const replaceReport = useMemo(() => {
    if (!replacing || !designFile || designFile.format === 'ork') return null;
    // A check that cannot run still says so: the confirm never drops the paragraph silently.
    const format = designFile.format;
    return checkFormatLossOf(format, () => lossInput(format), Boolean(fileMachAlt?.length));
  // Keyed on what lossInput reads (through designSnapshot and the two memoized
  // export values), not on lossInput itself, which is rebuilt every render.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on lossInput's inputs, not its per-render identity
  }, [replacing, designFile, designSnapshot, unmatchedRefs, flownForAutosave, flightDataNow,
    prefs.units.altitude, prefs.units.length, prefs.units.pressure, built, catalogue, exLibraryRevision, fileMachAlt, cdx1NamesStatus]);
  const replaceLoss = [replaceReport?.refused, replacementLossNote(designFile, replaceReport)].filter(Boolean).join(' ') || null;

  const saveLossy = async (format: LossyFormat, accepted?: FormatLossReport) => {
    const releaseSave = holdFileSave();
    try { await prepareLossySave(format, accepted); }
    finally { releaseSave(); }
  };
  const prepareLossySave = async (format: LossyFormat, accepted?: FormatLossReport) => {
    const generation = documentGeneration.current;
    const saveId = ++saveCounter.current;
    const blocked = motorChoicePending() ? motorSaveTitle : format === 'cdx1' ? nozzleSaveTitle : undefined;
    if (blocked) {
      saveReceipt(generation, saveId, blocked, 'warn', 'caution');
      return;
    }
    const refresh = exportNozzlePending || (format === 'cdx1' && withFlownNozzles(flightTree, cdx1NozzleLoadout, publishedExit).unresolved);
    if (format === 'cdx1' && !rasaeroMotorNamesReady()) {
      try { await loadRasaeroMotorNames(); }
      catch { /* The writer falls back to unchecked names and reports the loss. */ }
    }
    if (refresh) await loadNozzleDb();
    if (exportDocumentChanged(generation)) return;
    if (format === 'cdx1') setCdx1NamesStatus(rasaeroMotorNamesReady() ? 'ready' : 'unavailable');
    // Nozzle readiness can rebuild the rocket and retire the previous handle.
    const current = lossInputRef.current;
    const stillBlocked = motorChoicePending() ? motorSaveTitle : format === 'cdx1' ? current.nozzleSaveTitle : undefined;
    if (stillBlocked) {
      saveReceipt(generation, saveId, stillBlocked, 'warn', 'caution');
      return;
    }
    let data: FormatLossInput;
    let report: CheckedFormatLossReport;
    try {
      requireCurrentExportInput(generation, current.snapshot, current.unmatchedRefs);
      data = current.lossInput(format, { refresh, forSave: true });
      report = checkFormatLossSafely(format, data);
    } catch (e) {
      // The input is the writer's own (the motor set): what cannot be
      // assembled cannot be written, so report it as a failed write would.
      lossyExportFailed(format, e, generation, saveId);
      return;
    }
    // If the design changed behind a dialog, show the new losses before
    // writing. There is no await before download reaches the file picker.
    const write = async () => {
      setLossDialog(null);
      try {
        const name = rocketDisplayName(data.tree.name);
        const xml = format === 'rkt'
          ? exportRkt({ name, tree: data.tree, overrides: data.overrides, motors: data.motors, measured: data.measured,
            compInfo: data.compInfo ?? {},
            ...(data.distanceUnit !== undefined ? { distanceUnit: data.distanceUnit } : {}) })
          : exportCdx1({ name, tree: data.tree, overrides: data.overrides, motors: data.motors, launch: data.launch,
            stageActiveness: data.configs.find(c => c.id === data.activeConfigId)?.stageActiveness,
            ...data.cdx1Figures,
            ...(data.fileMachAlt ? { machAlt: [...data.fileMachAlt] } : {}) });
        const out = await current.download(xml, format === 'rkt' ? 'rkt' : 'CDX1', '', report.losses, undefined, generation, saveId,
          report.compatibilityNotes);
        if (generation === documentGeneration.current
            && (saveId > appliedSave.current || (out.kind === 'saved' && out.destination && out.destination === appliedSaveDestination.current))
            && (out.kind === 'saved' || out.kind === 'downloaded')) {
          setStarterRequest(null);
          appliedSave.current = Math.max(appliedSave.current, saveId);
          appliedSaveDestination.current = out.kind === 'saved' ? out.destination ?? null : null;
          const file = savedDesignFileRef(out.name, out.kind, format, data.tree.name, current.designFile);
          setDesignFile(file);
          setLossySaved({ mark: current.currentMark, flights: current.lossyFlights, format, lossCount: report.losses.length,
            ...(report.incomplete ? { incomplete: true } : {}) });
          setLiveLoss({ file, report });
        }
      } catch (e) {
        lossyExportFailed(format, e, generation, saveId);
      }
    };
    if (accepted && !report.refused && stableJson(report) === stableJson(accepted)) void write();
    else gateLossySave(report, () => { void write(); }, next => setLossDialog({ report: next, confirm: true }));
  };
  const onSaveRkt = () => { void saveLossy('rkt'); };
  const onSaveCdx1 = () => { void saveLossy('cdx1'); };

  // NOTE for the three handlers below: they `await import(...)` before saving,
  // which spends the click's transient user activation — so on Chrome the
  // Save-As picker raises NotAllowedError and saveFile falls back to a plain
  // download. That degradation is deliberate and safe (the user still gets the
  // file, and is told where it went); the alternative is preloading three lazy
  // chunks on every page load to keep a dialog for three rarely-used exports.
  const onSaveObj = async () => {
    const generation = documentGeneration.current;
    const saveId = ++saveCounter.current;
    try {
      const { rocketToObj } = await import('./services/objExport.js');
      await download(rocketToObj(tree, rocketDisplayName(tree.name)), 'obj', '', meshExportNotes(tree, prefs.units), undefined, generation, saveId);
    } catch (e) {
      saveReceipt(generation, saveId, `OBJ export failed: ${geometryExportFailure(e)}`, 'error', 'danger');
    }
  };

  const geometryExportFailure = (e: unknown) => {
    if (isChunkLoadError(e)) return `The export code could not be downloaded. ${CHUNK_LOAD_GUIDANCE}`;
    const message = noteText(e instanceof Error ? e.message : String(e));
    return message.startsWith('Nothing to export —')
      ? [message, ...meshExportNotes(tree, prefs.units)].join(' ')
      : message;
  };

  const onSaveGlb = async () => {
    const generation = documentGeneration.current;
    const saveId = ++saveCounter.current;
    try {
      const { rocketToGlb } = await import('./services/gltfExport.js');
      await download(new Uint8Array(await rocketToGlb(tree, rocketDisplayName(tree.name))), 'glb', '', meshExportNotes(tree, prefs.units), undefined, generation, saveId);
    } catch (e) {
      saveReceipt(generation, saveId, `glTF export failed: ${geometryExportFailure(e)}`, 'error', 'danger');
    }
  };

  const onSaveStl = async () => {
    const generation = documentGeneration.current;
    const saveId = ++saveCounter.current;
    try {
      const [{ buildPieces }, { piecesToStl }] = await Promise.all([
        import('./tree/pieces.js'),
        import('./services/stlExport.js'),
      ]);
      const { pieces } = buildPieces(tree);
      await download(piecesToStl(pieces, rocketDisplayName(tree.name)), 'stl', '', meshExportNotes(tree, prefs.units), undefined, generation, saveId);
    } catch (e) {
      saveReceipt(generation, saveId, `STL export failed: ${geometryExportFailure(e)}`, 'error', 'danger');
    }
  };

  const resolveOpenMotors = (imported: ImportedDesign, openId: number) => {
    const signal = openSeq.signalFor(openId);
    return resolveImportMotors(imported, (ref, resolveRow, lookups) => matchImportedMotor(ref, {
      units: prefs.units, resolveRow, ...lookups,
      fetchSpec: (motor, delay, digest) => fetchMotorSpec(motor, delay, signal, { digest, units: prefs.units, openingDesign: true }),
    }), signal, { units: prefs.units });
  };

  /**
   * Applies an imported design to the app — the ONE apply path, shared by
   * Open… and the share-link loader so a linked rocket behaves exactly like
   * an opened file: per-mount motor matching, launch conditions, notes, the
   * camera-shroud offer.
   *
   * The matching itself is `matchImportedMotor` in services/motorMatch.ts —
   * the shipped database and nothing below it: since v0.107 a motor whose
   * curve cannot be had is reported, never substituted. It used to be a
   * closure in this file, where the only thing that could reach it was a
   * regular expression over App.tsx.
   *
   * There used to be an `withoutMotors` option here, driven by the config
   * picker's "Open with no motors loaded" button. The picker is gone
   * (2026-08-22b) and nothing else ever passed it, so the option went with it.
   * The capability did NOT: ⏏ Unload in the vitals strip and the "None" row in
   * the Flight configurations panel both empty the working set in one click.
   */
  const openRevision = () => ({ mark: committedDesign.current.mark, tree: treeRef.current, flights: flightCount.current,
    motors: mountMotorsRef.current, motorChoices: new Set(motorChoices.current.values()) });
  const askLateOpen = (signal: AbortSignal) => new Promise<boolean>(resolve => {
    const cancel = () => answer(false);
    const answer = (accepted: boolean) => {
      signal.removeEventListener('abort', cancel);
      if (lateOpenAnswer.current === answer) {
        lateOpenAnswer.current = null;
        if (!autosaveReplacementUnmounted.current) setLateOpen(null);
      }
      resolve(accepted);
    };
    if (signal.aborted) return cancel();
    lateOpenAnswer.current = answer;
    signal.addEventListener('abort', cancel, { once: true });
    setLateOpen(() => answer);
  });
  const applyImported = async (imported: ImportedDesign, seq?: number, file: DesignFileRef | null = null, outgoing = openRevision()) => {
    const finishImport = pageActivity.startImport();
    const openId = seq ?? openSeq.begin();
    const linkOfferPending = shareOffer === imported && designModalOpen.current;
    // Accepting a link closes its offer before motor resolution. Remember doors
    // queued behind it even if one becomes visible while those motors resolve.
    const queuedDoors = {
      confirmNew: visibleDesignQuestion.current !== 'new' && doorQuestions.current.confirmNew,
    };
    try {
      // Which open this is. Every motor in the file can cost a live
      // thrustcurve.org fetch with no timeout, so two opens a second apart
      // finish in whatever order the network decides: at a launch site the
      // second (all built-ins, milliseconds) painted, then the first resolved
      // and its setter block overwrote it AND stamped its own fingerprint as
      // saved — leaving the user editing a rocket they had not asked for, with
      // `dirty` false so the next Open discarded the work silently.
      // The awaits of an open: every motor the file names, resolved.
      const resolved = imported.resolvedMotors ?? await resolveOpenMotors(imported, openId);
      // A newer unanswered door still protects the original recovery bytes.
      // Continue claims its id before waking us; Cancel leaves this open live.
      while (autosaveReplacementAnswer.current && autosaveReplacementSettled.current) {
        await autosaveReplacementSettled.current;
      }
      // A newer Open owns the screen, including when it starts during a question.
      if (!openSeq.isCurrent(openId)) return;
      if (autosaveReplacementUnmounted.current) return;
      // An accepted read may finish beneath an unrelated dialog. Its own link
      // offer still needs the explicit Open handoff.
      if (autosavePausedRef.current && (autosaveConsent.current !== openId || linkOfferPending)) {
        reportCancelledDoor(file
          ? `“${noteField(file.name)}” was not opened because its autosave replacement was not confirmed. Open the file again to retry.`
          : 'The link was not opened because its autosave replacement or link offer was not confirmed. Open the link again to retry.', file?.name ?? null);
        return;
      }
      const current = openRevision();
      // The clean mark also moves when the starter motor lands or a restore
      // migration settles. Only newly unprotected work needs a second choice.
      const queuedTreeEdit = current.tree !== outgoing.tree && current.tree !== committedDesign.current.tree;
      const queuedMotorEdit = current.motors !== outgoing.motors && hasQueuedMotorEdit();
      const changedSinceOpen = queuedTreeEdit || queuedMotorEdit || current.flights !== outgoing.flights
        || [...current.motorChoices].some(choice => !outgoing.motorChoices.has(choice))
        || (current.mark !== outgoing.mark && current.mark !== savedMark.current);
      if (changedSinceOpen) {
        const accepted = await askLateOpen(openSeq.signalFor(openId));
        if (!openSeq.isCurrent(openId) || autosaveReplacementUnmounted.current) return;
        if (!accepted) {
          reportCancelledDoor(file
            ? `“${noteField(file.name)}” was not opened. Your current design is still open.`
            : 'The link was not opened. Your current design is still open.', file?.name ?? null);
          return;
        }
      }
      // Consume this action's consent even if planning or applying throws.
      if (autosaveConsent.current === openId) autosaveConsent.current = null;
      clearMotorLink(true, imported);
      documentGeneration.current++;
      warningAckDocument.current = { id: crypto.randomUUID(), reservedNodeId: undefined };
      deferredFlightMarks.current.clear();
      savedOrkFlight.current = null;
      setShowWeather(false);
      setShowBatch(false);
      setShowScale(false);
      setBundleSource(null);
      appliedSaveDestination.current = null;
      appliedOrkSaveDestination.current = null;
      recentNoteSave.current = ++saveCounter.current;
      if (file) recentSaveByName.current.set(file.name, recentNoteSave.current);
      setHiddenPartIds(new Set());
      setRecentNote(null);
      // Only a winning open replaces the old parse on screen and its notice
      // (audit 2026-10-11, S2-4).
      setRestoredByOlderBuild(false);
      setTimeStepMigrated(false);
      // The winning open owns the file name as well as the design. A share link
      // has no file, so its omitted argument clears the previous file's name.
      setDesignFile(file);
      setStarterRequest(null);
      setLossySaved(null);
      // What goes on screen, decided in services/importApply.ts and written by
      // applyImportPlan, which marks from the SAME plan — so the two cannot be
      // assembled apart. The launch is merged ONCE, from the mirror, now that
      // every await is behind us (audit 2026-09-22). The history starts over
      // from the opened design: Ctrl+Z does not reach across a file open.
      const fileImport = linkFileImports.current.get(imported);
      const filePlan = fileImport && planImport({ ...fileImport.imported, notes: imported.notes, noteTiers: imported.noteTiers, expand: imported.expand }, fileImport.resolved,
        { launch: launchRef.current, text: statedWeightText, units: prefs.units });
      const previousLaunch = launchRef.current;
      const plan = planImport(imported, resolved, { launch: previousLaunch, text: statedWeightText, units: prefs.units });
      if (filePlan) {
        // A link's injected motor is working hardware. Only motors from the
        // pre-injection file plan may receive the browser's file exceptions.
        for (const mount of motorMounts(plan.snapshot.tree)) {
          const ids = findNode(filePlan.snapshot.tree, mount.id!)?.['fileMotorIds'];
          plan.snapshot.tree = updateNode(plan.snapshot.tree, mount.id!, { fileMotorIds: ids });
        }
      }
      if (filePlan) {
        // The original motor-free import owns the orphan weighing caution.
        const lines = [...plan.note.group.lines.filter(n => !n.kind.startsWith('I16.')),
          ...filePlan.note.group.lines.filter(n => n.kind.startsWith('I16.'))];
        const group = { ...plan.note.group, lines };
        plan.note = { ...plan.note, group, text: [group.heading, ...lines.map(n => n.text)].filter(Boolean).join('\n'),
          severity: highestTier(lines) === 'information' ? plan.note.severity : 'warn' };
      }
      plan.snapshot.savedConfigs = ownStatedNozzles(plan.snapshot.savedConfigs, plan.snapshot.activeConfigId,
        plan.snapshot.tree, plan.snapshot.mountMotors);
      retireMotorChoice();
      // The opened design loads its motors from the current catalogue: the replaced design's notice does not apply.
      setCatalogueChanges(new Map());
      applyImportPlan(plan, {
        history: { reset: resetHistory },
        setMountMotors, setUnmatchedRefs, setSavedConfigs, setActiveConfigId, setDetachedOverrides, setLaunch, setMeasured,
        setLongitudeCheck: (evidence) => setLongitudeReview(evidence ? { evidence, applied: false } : null),
        setMachAlt: setFileMachAlt, setNote: (text, severity, expand, group) => {
          setFileNoteState({ text, severity, ...(expand ? { expand: true } : {}), ...(group ? { group } : {}) });
        }, setShroudPrompt,
        // eslint-disable-next-line no-restricted-syntax -- an import: the design on screen IS the file on disk
        markSaved,
      });
      clearDocumentDrafts();
      const identities = collectOpenMotorIdentities(imported, resolved, plan.snapshot);
      setOpenMotorQuestion(identities.length ? {
        identities, openId, generation: documentGeneration.current,
        ...(imported.rktStaging || imported.sourceFormat === 'cdx1' ? { stagingImport: {
          rktStaging: imported.rktStaging, configs: imported.configs, sourceFormat: imported.sourceFormat,
        } } : {}),
      } : null);
      const storedCount = imported.storedSimulations?.length ?? 0;
      setImportedDocument(summaryDocument(imported));
      setInspectedSummary(null);
      if (storedCount) {
        const current = loadRuns();
        // The matched configurations, so an unnamed one's runs carry its shown label.
        const summaryPlan = planSummaryImport(fileImport?.imported ?? imported, current, filePlan?.snapshot.savedConfigs ?? plan.snapshot.savedConfigs);
        let next = current;
        if (summaryPlan.runs.length || summaryPlan.updatedRuns.length) {
          next = appendImportedRuns(summaryPlan.runs, summaryPlan.updatedRuns, summaryPlan.warningMergeBudget);
          recordRuns(next);
        }
        const { added, updated, alreadySaved, notKept } = summaryImportCounts(summaryPlan, next);
        // Their own lines in the open's group: Information, unless a stored run
        // was not kept — imported flight evidence incomplete (D7 I28).
        const runLines: ImportNote[] = [
          ...warningMergeNotes(summaryPlan.warningMergeBudget).map((text): ImportNote => ({
            kind: 'I28.stored-warnings', tier: 'caution', text,
          })),
          { kind: 'I28.stored-runs', tier: notKept > 0 ? 'caution' : 'information',
            text: `Stored runs: ${added} added to Saved runs; ${updated ? `${updated} updated in Saved runs; ` : ''}${alreadySaved} already in Saved runs; ${notKept} not kept.` },
          { kind: 'I27.stored-runs-rule', tier: 'information',
            text: `Imports fill available spaces up to the ${MAX_RUNS}-run limit in file order; no existing runs were removed or reordered.` },
        ];
        setFileNoteState({ text: [plan.note.text, ...runLines.map(l => l.text)].filter(Boolean).join('\n'),
          severity: plan.note.severity, ...(plan.note.expand ? { expand: true } : {}),
          group: { ...plan.note.group, lines: [...plan.note.group.lines, ...runLines] } });
      }
      // The receipt describes the site and weather inputs, for the configuration actually opened.
      const nextLaunch = plan.snapshot.launch;
      if ([...APPLY_KEYS, 'windStdDev' as const].some(key => !Object.is(nextLaunch[key], previousLaunch[key]))
        || stableJson(nextLaunch.windLevels) !== stableJson(previousLaunch.windLevels)
        || stableJson(nextLaunch.windProfileSource) !== stableJson(previousLaunch.windProfileSource)) setWeather(null);
      // This design has now been through THIS build's importer, so the session
      // the next autosave writes really was parsed by the running build.
      parsedByVersion.current = APP_VERSION;
      // A simulation error belonged to the design that threw it, and that design
      // has just been replaced — as did the motors and mounts a pad-mass notice
      // names (seam review of audit 2026-09-22). One the opened file earns is
      // written after this, by the reconcile effect.
      setSimError(null);
      setPadMassNote(null);
      setMotorLoadoutRepair(null);
      setSelectedId(null);
      const flight = preparedFlights.current.get(imported);
      if (eligibleMotorLinks.current.has(imported)) setMotorLinkMark(designFingerprint(plan.snapshot));
      if (flight) pendingLinkFlight.current = { ...flight, gen: documentGeneration.current, tree: plan.snapshot.tree,
        ignition: { ...resolveFlightState(plan.snapshot.tree, plan.snapshot.savedConfigs, plan.snapshot.activeConfigId,
          plan.snapshot.detachedOverrides ?? {}, plan.snapshot.mountMotors).mountMotors[flight.mountId]!.ignition },
        motor: plan.snapshot.mountMotors[flight.mountId]!, motorDelay: plan.snapshot.mountMotors[flight.mountId]!.spec.ejectionDelay, previousTree: tree, previousMotor: mountMotors[flight.mountId], committed: false };
      // All apply work succeeded, in one synchronous block, before releasing recovery bytes.
      retireQueuedDoors(file ? `“${noteField(file.name)}” opened first` : 'the design from the link opened first', queuedDoors);
      // Only a successful open of the same filename retires its earlier warning.
      // Link warnings stay until dismissed: startup links only open once per mount.
      if (file) setCancelledDoorNotes(previous => previous.filter(note => note.target !== file.name));
      autosavePausedRef.current = false;
      setAutosavePaused(false);
      autosaveConsent.current = null;
      allowSessionReplacement();
      return plan.snapshot.tree;
    } catch (error) {
      if (openSeq.isCurrent(openId)) throw error;
      return undefined;
    } finally {
      if (autosaveConsent.current === openId) autosaveConsent.current = null;
      finishImport();
    }
  };

  /**
   * Loads a flight-configuration preset into the working set (Stage B) — the
   * decision is importApply's planConfigSwitch, which says what a switch writes
   * back and what it carries across.
   */
  const applyConfig = (requested: SavedConfig) => {
    if (configurationLoading) return;
    setMotorLoadoutRepair(null);
    retireMotorChoice();
    const plan = planConfigSwitch(
      { savedConfigs, activeConfigId, mountMotors, unmatchedRefs, tree, launch }, requested, statedWeightText, prefs.units);
    // The history starts over from the switched design (applyConfigSwitchPlan
    // says why): the stack holds the tree alone, and one Ctrl+Z used to put the
    // previous configuration's nozzle and recovery back under these motors.
    applyConfigSwitchPlan(plan, savedConfigs, {
      seedNozzleFollow,
      history: { reset: resetHistory },
      setSavedConfigs, setMountMotors, setUnmatchedRefs, setActiveConfigId, setDetachedOverrides, setNote: setGroupNote,
    });
  };

  // FC-4: capture defaults and all layer maps before any setter runs. FC-5's
  // default+override controls use this same transaction, one history step.
  const beginFlightEdit = () => {
    flightEdit.current = { committed: false, lastTree: treeRef.current, cancel: flightCheckpoint(), owner: activeLayer ? { configId: activeLayer.id }
      : detachedOwnsOverrides ? 'detached' : 'default' };
  };
  const finishFlightEdit = (commit: () => void) => {
    if (flightEdit.current?.committed && flightEdit.current.lastTree === treeRef.current) commit();
    flightEdit.current = null;
  };
  const cancelFlightEdit = () => {
    const gesture = flightEdit.current;
    flightEdit.current = null;
    if (!gesture?.committed || !gesture.cancel || gesture.lastTree !== treeRef.current) return false;
    gesture.cancel();
    return true;
  };
  const writeNumericTree = (next: RocketTree, editing: boolean, write = setTree, flight = false) => {
    const gesture = editing ? flightEdit.current : null;
    if (gesture && gesture.lastTree !== treeRef.current) {
      gesture.cancel = flight ? flightCheckpoint() : undefined;
      gesture.committed = false;
    }
    (flight && gesture?.committed ? writeTree : write)(next);
    if (treeRef.current !== next) return false;
    if (gesture) {
      gesture.committed = true;
      gesture.lastTree = next;
    }
    return true;
  };
  const numericTreeEdit = { onEditStart: beginFlightEdit, onEditEnd: () => { flightEdit.current = null; }, onEditRollback: cancelFlightEdit };
  const writeDesignNumber = (id: string, next: RocketTree, editing: boolean, discrete?: boolean) => {
    const gesture = editing ? flightEdit.current : null;
    const before = gesture && findNode(treeRef.current, id);
    if (!writeNumericTree(next, editing, discrete ? commitTreeStep : setTree)) return false;
    const after = before && findNode(next, id);
    if (!gesture || !before || !after) return true;
    gesture.design ??= { id, fields: new Map() };
    const { fields } = gesture.design;
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (Object.is(before[key], after[key])) continue;
      const prior = fields.get(key);
      fields.set(key, { before: prior && Object.is(prior.after, before[key]) ? prior.before : before[key], after: after[key] });
    }
    return true;
  };
  const patchDesignNumber = (id: string, patch: Partial<ComponentNode>, editing: boolean, discrete?: boolean) =>
    writeDesignNumber(id, updateNode(treeRef.current, id, patch), editing, discrete);
  const commitChargeStep = (next: RocketTree) => {
    if (next === treeRef.current) return false;
    commitTreeStep(next);
    return treeRef.current === next;
  };
  // RECOVERY-CHARGES-1, step 2: what the calculator reads. Nothing here touches the design until Use.
  const [chargeTyped, setChargeTyped] = useState<ChargeTypedStore>({});
  const chargeCalculator: ChargeCalculatorHost = {
    typed: id => typedCharge(chargeTyped, flightOwnerKey, id),
    onTyped: (id, typed) => setChargeTyped(all => withTypedCharge(all, flightOwnerKey, id, typed)),
    source: device => chargeSource(device, {
      tree, flightTree, launch, atmosphereModel: flownAtmosphere, run: recoveryFlight, recoveryByStage, sectionMass,
      motorLengthM: id => overrideFor(mountMotors, id)?.spec.length ?? null,
    }),
    onUse: (deviceId, role, grams) => {
      const current = chargePlan(treeRef.current).byDevice.get(deviceId)?.[role];
      if (current && Math.abs(deploymentChargeDetails(current).grams - grams) < 1e-9) return true;
      const id = current?.id ?? freshId();
      return commitChargeStep(editDeploymentCharge(
        current ? treeRef.current : addDeploymentCharge(treeRef.current, deviceId, role, id), id, { grams }));
    },
  };
  const designEditBefore = (id: string, keys?: readonly string[]): Partial<ComponentNode> | undefined => {
    const design = flightEdit.current?.design;
    const current = design?.id === id && findNode(treeRef.current, id);
    if (!design || !current) return undefined;
    // Keep only properties that still hold this edit's writes.
    const owned = [...design.fields].filter(([key, field]) => (!keys || keys.includes(key)) && Object.is(current[key], field.after));
    return owned.length ? Object.fromEntries(owned.map(([key, field]) => [key, field.before])) : undefined;
  };
  const rollbackDesignNumber = () => {
    const id = flightEdit.current?.design?.id;
    const restore = id ? designEditBefore(id) : undefined;
    if (cancelFlightEdit()) return true;
    if (!id || !restore) return false;
    const next = updateNode(treeRef.current, id, restore);
    writeTree(next);
    return treeRef.current === next;
  };
  const commitFlightLayers = (next: { tree?: RocketTree; configs?: SavedConfig[]; detached?: FlightOverrides }, numeric = false) => {
    // Ordinary fields use setTree's timed coalescing. Override fields also need
    // a stable owner and deferred sparsification, so their focus/blur gesture
    // explicitly keeps the first companion snapshot, even during slow typing.
    writeNumericTree(next.tree ?? treeRef.current, numeric, commitTreeStep, true);
    layerRevision.current = {};
    if (next.configs) setSavedConfigs(next.configs);
    if (next.detached) setDetachedOverrides(next.detached);
  };
  const editCurveChoice = (id: string, asFiled: boolean) => {
    const motor = ownEntry(mountMotorsRef.current, id);
    const motorId = motor?.meta.motorId;
    if (!motor || !motorId || flightWorkInProgress()) return;
    const spec = motor.spec as RepairedMotorSpec;
    const next = applyCatalogueCurveChoice(spec, motorId, spec.catalogueImpulseNs, asFiled);
    if (next === spec) return;
    commitTreeStep(treeRef.current);
    motorAnswerRevision.current = { curve: { previous: motorAnswerRevision.current, mountId: id,
      configId: activeConfigId, motorId, fileThrusts: specFileThrusts(spec), asFiled } };
    setMountMotors(prev => ({ ...prev, [id]: { ...motor, spec: next } }));
  };

  /**
   * CFG-SPEC A3: the motor card edits an explicit scope. 'own' is the mount's
   * own setting (every configuration without an override flies it); 'override'
   * is the active owner's layer. There is no implicit "an active configuration
   * means override" rule any more.
   */
  const editIgnition = (id: string, tuple: IgnitionTuple, scope: FlightEditScope, numeric = false, finished = false) => {
    setOtherMountOffer(null);
    const gesture = numeric ? flightEdit.current : null;
    const own = overrideFor((tree as FlightTree).ignitionDefaults, id);
    const baseline = own ?? overrideFor(mountMotors, id)!.ignition;
    if (scope === 'own') {
      // Establishing the first shared default must not change what another
      // configuration flies: one whose own motor record lights differently
      // from today's own setting keeps that as an override. Existing
      // overrides are never touched (own-setting scope).
      let frozen = false;
      const configs = own ? savedConfigs : savedConfigs.map(c => {
        const native = overrideFor(c.motors, id)?.ignition;
        if (c.id === activeConfigId || !native || overrideFor(c.ignitions, id) || !sparsify(baseline, native)) return c;
        frozen = true;
        return { ...c, ignitions: { ...c.ignitions, [id]: { ...native } } };
      });
      commitFlightLayers({ tree: { ...tree, ignitionDefaults: { ...(tree as FlightTree).ignitionDefaults, [id]: { ...tuple } } } as FlightTree,
        ...(frozen ? { configs } : {}) }, numeric);
      return;
    }
    const owner = gesture?.owner ?? (activeLayer ? { configId: activeLayer.id }
      : detachedOwnsOverrides ? 'detached' : 'default');
    // Native configurations can still inherit their own propellant-based motor
    // record. Establishing one shared default must not change any other owner.
    const establishing = !own;
    const configs = establishing ? savedConfigs.map(c => {
      const effective = overrideFor(c.ignitions, id) ?? overrideFor(c.motors, id)?.ignition;
      return effective ? { ...c, ignitions: setOverride(c.ignitions, id, baseline, effective) } : c;
    }) : savedConfigs;
    const detached = establishing ? { ...detachedOverrides,
      ignitions: setOverride(detachedOverrides.ignitions, id, baseline, overrideFor(detachedOverrides.ignitions, id) ?? overrideFor(mountMotors, id)!.ignition),
    } : detachedOverrides;
    // With no owner there is no override layer: the mount default it is (FC-5).
    if (owner === 'default') {
      commitFlightLayers({ tree: { ...tree, ignitionDefaults: { ...(tree as FlightTree).ignitionDefaults, [id]: tuple } } as FlightTree }, numeric);
      return;
    }
    const previous = typeof owner === 'object' ? configs.find(c => c.id === owner.configId)?.ignitions : detached.ignitions;
    const ignitions = gesture && !finished ? { ...previous, [id]: tuple } : setOverride(previous, id, baseline, tuple);
    // Freeze a native mount's true default before exporting resolved motors
    // (audit 2026-10-11, FC-4 fixup). Undo restores both layers together.
    const defaults = { ...tree, ignitionDefaults: { ...(tree as FlightTree).ignitionDefaults, [id]: baseline } } as FlightTree;
    if (typeof owner === 'object') {
      commitFlightLayers({ tree: defaults, configs: configs.map(c => c.id === owner.configId ? { ...c, ignitions } : c), detached }, numeric);
    } else commitFlightLayers({ tree: defaults, configs, detached: { ...detached, ignitions } }, numeric);
  };

  const commitActiveOverrides = (patch: FlightOverrides, numeric = false) => {
    if (patch.ignitions) setOtherMountOffer(null);
    const owner = numeric ? flightEdit.current?.owner : undefined;
    const configId = owner ? typeof owner === 'object' ? owner.configId : null : activeLayer?.id;
    if (configId) commitFlightLayers({ configs: savedConfigs.map(c => c.id === configId ? { ...c, ...patch } : c) }, numeric);
    else commitFlightLayers({ detached: { ...detachedOverrides, ...patch } }, numeric);
  };
  const editComponentOverride = (node: ComponentNode, tuple: ComponentFlightTuple, numeric = false, finished = false) => {
    const id = node.id!;
    const gesture = numeric ? flightEdit.current : null;
    const owner = gesture?.owner;
    const overrides = owner
      ? activeFlightOverrides(savedConfigs, typeof owner === 'object' ? owner.configId : null, detachedOverrides)
      : activeOverrides;
    commitActiveOverrides('deployEvent' in tuple
      ? { deployments: gesture && !finished ? { ...overrides.deployments, [id]: tuple }
        : setOverride(overrides.deployments, id, deploymentTuple(node), tuple) }
      : { separations: gesture && !finished ? { ...overrides.separations, [id]: tuple }
        : setOverride(overrides.separations, id, {
        separationEvent: String(node['separationEvent'] ?? 'ejection'),
        separationDelay: num(node, 'separationDelay', 0), separationAltitude: num(node, 'separationAltitude', 200),
      }, tuple) }, numeric);
  };
  const resetComponentOverride = (node: ComponentNode) => {
    const id = node.id!;
    commitActiveOverrides(node.type === 'parachute' || node.type === 'streamer'
      ? { deployments: resetOverride(activeOverrides.deployments, id) }
      : { separations: resetOverride(activeOverrides.separations, id) });
  };
  const adoptComponentOverrideEverywhere = (node: ComponentNode) => {
    const id = node.id!;
    const family = node.type === 'parachute' || node.type === 'streamer' ? 'deployments' : 'separations';
    const tuple = overrideFor<ComponentFlightTuple>(activeOverrides[family], id);
    if (!tuple) return;
    // Clear every owner, including detached choices, in the same history step (FC-5).
    const { defaultTuple, overrideMaps } = applyOverrideEverywhere<ComponentFlightTuple, Partial<ComponentFlightTuple>>(
      id, tuple, [...savedConfigs.map(config => config[family]), detachedOverrides[family]],
    );
    commitFlightLayers({
      tree: updateNode(tree, id, { ...defaultTuple }),
      configs: savedConfigs.map((config, index) => ({ ...config, [family]: overrideMaps[index] })),
      detached: { ...detachedOverrides, [family]: overrideMaps[savedConfigs.length] },
    });
  };

  /** CFG-SPEC A2 own-setting scope: the part's tree default, as the Design field edits it. Overrides are left alone. */
  const editComponentDefault = (node: ComponentNode, patch: Partial<ComponentFlightTuple>, numeric = false) => {
    commitFlightLayers({ tree: updateNode(tree, node.id!, patch as Partial<ComponentNode>) }, numeric);
  };
  /** One undo step: drop the active owner's overrides for these parts of one family. */
  const resetComponentOverrides = (family: 'recovery' | 'separation', ids: string[]) => {
    const map = family === 'recovery' ? activeOverrides.deployments : activeOverrides.separations;
    const next = ids.reduce<Record<string, ComponentFlightTuple>>((acc, id) => resetOverride(acc, id), { ...map });
    commitActiveOverrides(family === 'recovery'
      ? { deployments: next as Record<string, DeploymentTuple> }
      : { separations: next as Record<string, SeparationTuple> });
  };

  const createConfig = (): string | null => {
    if (configurationLoading) return null;
    const next = createLoadedConfig({ savedConfigs, activeConfigId, detachedOverrides, tree, mountMotors, unmatchedRefs });
    if (!next) return null;
    // Older scale companions cannot restore configurations created after them.
    resetHistory();
    copyCatalogueNotices(next.activeConfigId);
    retireMotorChoice();
    setSavedConfigs(next.savedConfigs);
    setActiveConfigId(next.activeConfigId);
    setDetachedOverrides(next.detachedOverrides);
    setFileNote('New flight configuration created from the loaded motors.');
    return next.activeConfigId;
  };

  const duplicateFlightConfig = () => {
    if (configurationLoading) return;
    const next = duplicateActiveConfig({ savedConfigs, activeConfigId, tree, mountMotors, unmatchedRefs });
    if (!next) return;
    resetHistory();
    copyCatalogueNotices(next.activeConfigId);
    retireMotorChoice();
    setSavedConfigs(next.savedConfigs);
    setActiveConfigId(next.activeConfigId);
    setFileNote('Flight configuration duplicated.');
  };

  const renameFlightConfig = (id: string, name: string) => {
    if (renameConfig(savedConfigs, id, name) === savedConfigs) return;
    setSavedConfigs(prev => renameConfig(prev, id, name));
    setFileNote('Flight configuration renamed.');
  };

  const deleteFlightConfig = (config: SavedConfig) => {
    if (configurationLoading && config.id === activeConfigId) return;
    const next = deleteConfig(savedConfigs, activeConfigId, config.id, detachedOverrides);
    if (next.activeConfigId !== activeConfigId) {
      copyCatalogueNotices(next.activeConfigId);
      retireMotorChoice();
    }
    setSavedConfigs(next.savedConfigs);
    setActiveConfigId(next.activeConfigId);
    setDetachedOverrides(next.detachedOverrides);
    // History remains a record of flown flights. Its result export gate rejects this
    // missing id; remove the file-owned fallback association as well.
    setImportedDocument(prev => prev ? { ...prev,
      storedSimulations: prev.storedSimulations.filter(s => s.configId !== config.id) } : prev);
    setFileNote(`Flight configuration “${noteField(savedConfigLabel(config, tree))}” deleted.`);
  };

  /** The "None" row / full unload: no motors, no active configuration. */
  const clearConfig = () => {
    retireMotorChoice();
    detachedHistoryEpoch.current = {};
    // The working set — and what the tree holds for the configuration — goes
    // back into it before it is emptied, for the same reason applyConfig does
    // it: "None" is a switch, not a discard, and the configuration must still
    // hold the edits made on it.
    const synced = syncActiveConfig(savedConfigs, activeConfigId, { motors: mountMotors, unmatchedRefs, tree });
    if (synced !== savedConfigs) setSavedConfigs(synced);
    const had = Object.keys(mountMotors).length > 0;
    setMountMotors({});
    // "No motors" has to mean no motors in the saved file too, so the file's
    // unresolved references go with them.
    setUnmatchedRefs({});
    setActiveConfigId(null);
    setDetachedOverrides({});
    // Every other action in the Flight configurations panel confirms through
    // the notice bar; this one said nothing, and it is now the last control on
    // the tab. The copy has to read correctly from the vitals strip's
    // ⏏ Unload button too, which is the same function.
    if (had) setFileNote('Every motor unloaded — the rocket is shown and weighed clean.');
  };

  const onOpenOrk = async (file: File, outgoing = openRevision()) => {
    if (autosaveReplacementAnswer.current) {
      reportCancelledDoor(`“${noteField(file.name)}” was not opened. Answer the autosave replacement question, then open the file again.`, file.name);
      return;
    }
    const finishImport = pageActivity.startImport();
    sessionDebugLog.record('import-start');
    // Claim before reading, but only after Continue in a paused session.
    // Cancel leaves the older open and its consent untouched.
    const openId = autosavePausedRef.current ? await askAutosaveReplacement(`opens “${noteField(file.name)}”`) : openSeq.begin();
    try {
      if (openId === null) {
        if (!autosaveReplacementUnmounted.current) {
          sessionDebugLog.record('import-failed', new Error('Import cancelled by the user at the autosave replacement question.'));
        }
        return;
      }
      if (!openSeq.isCurrent(openId) || autosaveReplacementUnmounted.current) return;
      const signal = openSeq.signalFor(openId);
      clearMotorLink();
      // Cheap pre-check before the bytes are read, let alone inflated — the
      // file door (services/designFile.ts), which the headless open uses too.
      const tooBig = designFileTooLarge(file.size, file.name);
      if (tooBig) {
        sessionDebugLog.record('import-failed', new Error('File exceeds the design-file size limit.'));
        setFileNote(tooBig, 'error');
        return;
      }
      const buffer = await file.arrayBuffer();
      // The parts catalogue rides along so a part the file names by
      // manufacturer + part number (.rkt <PartMfg>/<PartNo>, .ork <preset>) is
      // linked to its row and takes the catalogue's values for whatever the
      // file left unset - a RockSim chute's "auto" Cd, above all. The importer
      // the extension names reads it (the user's altitude unit to the .rkt
      // reader, whose note quotes each configuration's deployment altitude),
      // and a generically-named design takes its file's name.
      const presets = await loadPresets();
      throwIfAborted(signal);
      // A .CDX1's stated launch weight is backed out with the curve the motor
      // match below will fly (`fetchMotorSpec`, its default), loaded here first.
      const imported = await openDesignFile(buffer, file.name, { units: prefs.units, presets, distanceUnit: prefs.units.altitude,
        horizontalDistanceUnit: prefs.units.distance,
        rktPodAngleFrame: () => openSeq.isCurrent(openId) && window.confirm(
          'This .rkt does not record how it measures angles inside pods. If you saved it in MMRocket Sim before v0.225, '
          + 'choose OK to keep angles relative to each pod. Choose Cancel to open it using standard RockSim angles.',
        ) ? 'local' : 'absolute',
        aeroChoice: aeroOverride ?? aeroChoiceOf(prefs),
        flownSpec: (motor, delay) => fetchMotorSpec(motor, delay, signal, { units: prefs.units }) });
      // A multi-configuration .ork used to stop here and ask which one to
      // open. Two testers found that modal the worst moment in the app — it
      // was the FIRST thing a new user saw, and it listed configurations by
      // the only thing most files give them, an OpenRocket GUID. We now open
      // the file's own default configuration, exactly as desktop OpenRocket
      // does, and say which one in the import note; the Flight configurations
      // panel on Motors & Configuration switches between them (motors AND recovery
      // deployment, since applyConfig applies both now).
      const applied = await applyImported(imported, openId, openedDesignFileRef(file.name, imported.sourceFormat!, imported.fileRocketName), outgoing);
      if (!applied) return;
      if (openSeq.isCurrent(openId)) {
        sessionDebugLog.record('import-complete');
        const recentId = recentSaveByName.current.get(file.name);
        const note = await rememberRecentDesign(file.name, buffer);
        if (openSeq.isCurrent(openId) && recentId === recentNoteSave.current) setRecentNote(note);
      }
    } catch (e) {
      // A superseded open must not shout about a design nobody is waiting for.
      if (openId === null || !openSeq.isCurrent(openId)) return;
      sessionDebugLog.record('import-failed', e);
      // Named for the format the user actually picked (designFile.ts says why);
      // the headless open words a refused file with the same sentence.
      // 'error', not the default 'info'. The design on screen did not change,
      // so this note is the ONLY feedback the click produced — and an info
      // notice never opens the collapsed bar, which is exactly the shape of
      // "I clicked it and nothing happened". Every other export/import failure
      // in this file already passes an explicit severity.
      setFileNote(designFileOpenFailure(file.name, e), 'error');
    } finally {
      if (autosaveConsent.current === openId) autosaveConsent.current = null;
      finishImport();
    }
  };

  // No asynchronous resolution is allowed after applying the shared design.
  const prepareMotorLink = async (imported: ImportedDesign, link: MotorLinkParams, openId: number): Promise<ImportedDesign> => {
    const addNotes = (notes: LinkNote[]) => {
      if (notes.length) imported.expand = true;
      const seen = new Set(imported.notes);
      for (const note of notes) {
        if (seen.has(note.text)) continue;
        seen.add(note.text);
        imported.notes.push(note.text);
        (imported.noteTiers ??= []).push({ ...note, kind: 'motor-link' });
      }
    };
    const problems: LinkNote[] = link.problems.map(text => ({ tier: 'caution', text }));
    if (link.motorId === null) { addNotes(problems); return imported; }
    // Only the active configuration counts. Raw references include unresolved and EX motors.
    if (Object.keys(imported.motors).length) {
      addNotes([...problems, { tier: 'caution', text: noteField("The link's motor was not used because the design already has motors. No flight was run.") }]);
      return imported;
    }
    eligibleMotorLinks.current.add(imported);
    const checkingNote = { text: 'Checking the motor catalogue… This can take up to 10 seconds.', severity: 'info' as const };
    if (!openSeq.isCurrent(openId)) return imported;
    setFileNoteState(checkingNote);
    await catalogueCheckSettled(10_000);
    setFileNoteState(previous => previous === checkingNote ? null : previous);
    if (!openSeq.isCurrent(openId)) return imported;
    const resolved = await resolveOpenMotors(imported, openId);
    if (!openSeq.isCurrent(openId)) return imported;
    imported.resolvedMotors = resolved;
    const snapshot = planImport(imported, resolved, { launch: launchRef.current, text: statedWeightText, units: prefs.units }).snapshot;
    const plan = planMotorLink({ tree: snapshot.tree, mountIds: motorMounts(snapshot.tree).map(m => m.id!), params: link,
      loadedMountIds: Object.keys(snapshot.mountMotors), catalogue: getCatalogue(), units: prefs.units,
      catalogueDate: getCatalogueOverlay()?.snapshot?.generated ?? MOTOR_DB_DATE });
    const notes: LinkNote[] = plan.notes.map(n => link.problems.includes(n.text) ? { ...n, tier: 'caution' } : n);
    const refusal = loadoutRefusalMessage(snapshot.savedConfigs.find(c => c.id === snapshot.activeConfigId), snapshot.tree);
    if (refusal) {
      addNotes([...(plan.kind === 'no-flight' ? notes : problems),
        { tier: 'caution', text: `The link's motor was not loaded: this configuration's motor loadout was refused. ${noteText(refusal)} No flight was run.` }]);
      return imported;
    }
    if (plan.kind === 'no-flight') { addNotes(notes); return imported; }
    let loaded: Awaited<ReturnType<typeof loadMotorForMount>>;
    try { loaded = await loadMotorForMount(plan.motor, plan.delay, { units: prefs.units, autoDelay: plan.autoDelay, signal: openSeq.signalFor(openId) }); }
    catch (error) { addNotes([...problems, { tier: 'caution', text: motorLinkLoadFailure(plan.motor, plan.delay, plan.autoDelay, error) }]); return imported; }
    if (!openSeq.isCurrent(openId)) return imported;
    const flightNotes = plan.notes.filter(n => !link.problems.includes(n.text));
    // Settle the link's nozzle lookup before applying the design, without
    // writing its published figure into the stored tree.
    try { await nozzleForMotorId(plan.motor.motorId); } catch { /* the shared flight caution reports unavailable data */ }
    if (!openSeq.isCurrent(openId)) return imported;
    linkFileImports.current.set(imported, { imported: { ...imported, motors: { ...imported.motors },
      configs: imported.configs?.map(c => ({ ...c, motors: { ...c.motors } })) },
      resolved: { ...resolved, working: { ...resolved.working } } });
    // Let the ordinary motor-free import own orphan weighing notes. Do not
    // turn an orphan into a weighing of the newly injected motor.
    imported.configs = imported.configs?.map(c => c.id === imported.chosenConfigId
      ? { ...c, padMassKg: undefined, padMassLegacy: undefined } : c);
    imported.motors[plan.mountId] = { designation: plan.motor.designation, manufacturer: plan.motor.manufacturerAbbrev,
      diameter: plan.motor.diameter / 1000, length: plan.motor.length / 1000, delay: plan.delay };
    const mounted = { ...loaded, ignition: ignitionDefaultFor(snapshot.tree, { mountId: plan.mountId, propellant: loaded.meta.propellant }) };
    resolved.working[plan.mountId] = { motor: mounted, note: '' };
    const cfg = imported.configs?.find(c => c.id === imported.chosenConfigId);
    if (cfg) cfg.motors[plan.mountId] = imported.motors[plan.mountId]!;
    addNotes(notes);
    preparedFlights.current.set(imported, { mountId: plan.mountId, notes: flightNotes });
    return imported;
  };
  useEffect(() => {
    const pending = takeReadyLinkFlight(documentGeneration.current, tree, mountMotors, flightState.mountMotors,
      canLaunch && !motorChoicePending() && !openMotorQuestion && !flightHoldsHandle.current);
    if (!pending) return;
    onLaunch({ fromLink: true, onRun: (runId: string) => {
      if (pending.gen !== documentGeneration.current) return;
      setMotorLinkNotes({ gen: pending.gen, physicsKey, motorFlightKey, activeConfigId, launch, runId, notes: pending.notes });
    } });
  });

  // ---- "Open from a link": #d=<compressed .ork> in the URL fragment ----
  // Decoded once at startup, then the fragment is cleared up front —
  // declined and broken links included — so a reload never re-triggers it.
  // Every failure lands in the file-note with the current design untouched;
  // a bad link must never blank the app.
  const shareHandled = useRef(false);
  const latestApplyImported = useRef(applyImported);
  latestApplyImported.current = applyImported;
  const linkMayReplace = useRef(false);
  linkMayReplace.current = motorLinkMayReplace({ motorLinkMark, currentMark, designFile, autosavePaused });
  const shareShouldOffer = useRef(false);
  /**
   * Offer the Quick Picks at all? They are the Quick Start's four Estes
   * motors, so they are advice only while the design is still the Quick
   * Start's rocket (Eric, 2026-09-21). Memoised on the tree rather than called
   * inline: `isPristineDefault` builds a fresh `defaultTree()`, which mints new
   * ids, and this is read once per mount card per render.
   */
  // Share and Quick picks use one memoized tree check (audit 2026-10-11, S2-9).
  // The preservation question already covers a clean paused starter. Keep
  // the on-screen design's own save/discard offer first only when it is dirty.
  shareShouldOffer.current = dirty || (!autosavePaused && !quickPicksOffered);
  useEffect(() => {
    if (shareHandled.current || !hasSharePayload(window.location.hash)) return;
    const outgoing = openRevision();
    const finishImport = pageActivity.startImport();
    shareHandled.current = true; // StrictMode double-invoke guard (the ref survives the remount)
    clearMotorLink(false);
    const hash = window.location.hash;
    const link = motorLinkParams(hash);
    const declined = new Error('Autosave replacement declined');
    // window.history explicitly: the browser's, not the design's undo history.
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    // Sequenced like every other open, claimed before its first await
    // (importApply.openShareLink).
    void openShareLink(hash, {
      openSeq,
      read: async (h, openId) => {
        if (autosavePausedRef.current && !await askAutosaveReplacement('opens the design from the link', openId)) {
          throw declined;
        }
        if (!openSeq.isCurrent(openId) || autosaveReplacementUnmounted.current) throw declined;
        const imported = importOrk(await decodeShareFragment(h), { units: prefs.units, presets: await loadPresets(), distanceUnit: prefs.units.altitude,
          horizontalDistanceUnit: prefs.units.distance });
        if (!imported.hasRocketName) {
          imported.name = rocketDisplayName(undefined);
          imported.tree.name = imported.name;
        }
        linkOpenIds.current.set(imported, openId);
        return prepareMotorLink(imported, link, openId);
      },
      // Include non-tree edits and work done while the link was decoding.
      shouldOffer: imported => shareShouldOffer.current
        && !(eligibleMotorLinks.current.has(imported) && linkMayReplace.current),
      onOffer: imported => { setShareOffer(imported); },
      apply: async (imported, openId) => { await latestApplyImported.current(imported, openId, null, outgoing); },
      // 'warn', not the default 'info'. The message is 165 characters before the
      // reason is appended and the collapsed bar truncates at 157, so as an info
      // notice the reader got the first sentence, an 'i' glyph, no reason, and a
      // bar that never opened itself — for a link that simply did not work.
      // The sentence names the browser when this one cannot unpack links at
      // all, rather than calling every link damaged (audit 2026-09-22).
      onError: (e) => {
        autosaveConsent.current = null;
        if (autosaveReplacementUnmounted.current) return;
        sessionDebugLog.record('import-failed', e);
        if (e === declined) setFileNote(
          'The link was not opened. To open it, download the autosaved design if you want it, then open the link again.', 'warn');
        else setFileNote(shareLinkOpenFailure(e), 'warn');
      },
    }).finally(() => { finishImport(); setShareOpening(false); });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one-shot startup decode
  }, []);

  /**
   * Copy-share-link (Save/Export menu): the WHOLE design — components,
   * motors, launch conditions — deflated into the URL fragment, which never
   * reaches a server (see services/shareLink.ts).
   */
  const onCopyShareLink = async () => {
    const generation = documentGeneration.current;
    const saveId = ++saveCounter.current;
    try {
      const { design } = await prepareCurrentOrk('share');
      const saveNotes = design.notes!;
      let omittedMotor = false;
      const hasPreparationNotes = saveNotes.length > 0;
      const xml = exportOrk({ ...design, onOmittedMotor: () => { omittedMotor = true; } });
      const lossTier = omittedMotor || hasPreparationNotes ? 'caution' : highestTier(noteFlags(saveNotes));
      const frag = await encodeShareFragment(xml);
      if (exportDocumentChanged(generation)) return;
      const url = `${window.location.origin}${window.location.pathname}${window.location.search}${frag}`;
      // DELIBERATELY does not clear the unsaved-changes mark. The payload is
      // byte-identical to what a .ork save writes, so it is not a fidelity
      // problem - it is that nothing lands on disk, and on the clipboard
      // fallback path below the URL goes into a window.prompt() where we
      // cannot tell whether the user ever copied it. Marking work as saved
      // because a link MIGHT have been copied is how it gets lost.
      // Chat apps truncate very long messages, and a truncated link decodes
      // to nothing — warn at the copy, not after a confused report.
      const sizeNote = url.length > 64 * 1024
        ? '\nHeads up: this design is complex, so the link is very long — some chat apps truncate long messages, and a cut-off link won’t open. If it fails for the recipient, send the .ork file instead.'
        : '';
      try {
        await navigator.clipboard.writeText(url);
        saveReceipt(generation, saveId, [`Share link copied for “${noteField(design.name)}”.${sizeNote}`,
          ...saveNotes].join('\n'), saveNotes.length ? 'warn' : 'info', lossTier);
      } catch {
        if (exportDocumentChanged(generation)) return;
        // Clipboard refused (permissions, iframe embed, non-secure context):
        // hand the link over for a manual Ctrl+C — prompt() pre-selects it.
        window.prompt('Copy this share link (Ctrl+C):', url);
        const fallbackNotes = [sizeNote.trim(), ...saveNotes].filter(Boolean).join('\n');
        if (fallbackNotes) saveReceipt(generation, saveId, fallbackNotes, 'warn', lossTier);
      }
    } catch (e) {
      // 'error' — nothing was copied and nothing is on screen to say so
      // otherwise, matching what onSaveRkt/onSaveCdx1 already do.
      saveReceipt(generation, saveId, `Share link failed: ${noteText(e instanceof Error ? e.message : String(e))}`, 'error', 'danger');
    }
  };

  const showMountCards = tab === 'motors';
  const components = tree.components;
  const flightComponents = flightTree.components;
  // Match the stored delay vector against the motors the build actually installed.
  const flownDelayMounts = useMemo(() => showMountCards
    ? delayMountsOf(installedAssigned, undefined, { components: flightComponents })
    : [], [showMountCards, installedAssigned, flightComponents]);
  const mountCardGeometry = useMemo(() => {
    if (!showMountCards) return null;
    const geometry = { components };
    // The card counts every physical copy, including pods and strap-ons.
    return new Map(mounts.map(m => [m.id!, {
      count: mountMotorCount(geometry, m.id!), countNote: mountCountNote(geometry, m.id!),
      autoBox: autoDelayBox(geometry, m.id!), stageIndex: stageIndexOf(geometry, m.id!),
    }]));
  }, [showMountCards, components, mounts]);
  const mountDelayHistory = useMemo(() => {
    if (!showMountCards) return null;
    for (const run of flightHistory) {
      if (!runMatchesDesign(run, provenanceKey, { includeSeriesRevisions: false })) continue;
      const delayResolution = delaysAtCurrentMounts(run, provenanceKey.mountPaths);
      if (resolutionMatchesPolicy(delayResolution, flownDelayMounts)) {
        return { current: { ...run, delayResolution }, previous: null };
      }
    }
    // A mount's previous Auto delay belongs to this design and motor,
    // including saved batch candidates. Mount IDs alone are not unique.
    const identities = new Map(flownDelayMounts.map(mount => [mount.mountId, mount.motorIdentity]));
    const previous = previousAutoDelayRuns(flightHistory, provenanceKey, new Map(mounts.map(m => [m.id!, {
      motor: overrideFor(flightState.mountMotors, m.id!), motorIdentity: identities.get(m.id!),
    }])));
    return { current: null, previous };
  }, [showMountCards, mounts, flightHistory, provenanceKey, flownDelayMounts, flightState.mountMotors]);
  const loadedPickerMotors = useMemo(() => showMountCards
    ? catalogueLoadouts.flatMap(({ id, motors }) => Object.entries(motors).map(([mountId, motor]) => ({
        label: motor.label, manufacturer: motor.meta.manufacturer, motorId: motor.meta.motorId,
        pendingChanges: catalogueChanges.get(catalogueMotorNoticeKey(id, mountId, motor)),
      })))
    : [], [showMountCards, catalogueLoadouts, catalogueChanges]);
  const chargeAdvice = useMemo(() => new Map((tab === 'motors' ? mounts : []).map(m => {
    const mm = overrideFor(flightState.mountMotors, m.id!);
    if (!mm || knownUnlitIgnition(mm.ignition?.event, !hasIgnitionSourceStage(flightTree, m.id!))) return [m.id!, null];
    const advice = mm.spec.ejectionDelay === Infinity && !mm.meta.autoDelay
      ? pluggedMotorPickAdvice(flightTree, m.id!, assigned)
      : zeroDelayRecoveryAdvice(flightTree, m.id!, mm.spec.ejectionDelay, mm.meta.autoDelay);
    return [m.id!, advice];
  })), [tab, mounts, flightState.mountMotors, flightTree, assigned]);
  const motorDims = useMemo(
    () => Object.fromEntries(installedAssigned.map(([id, mm]) => [
      id, { length: mm.spec.length, diameter: mm.spec.diameter, label: mm.label },
    ])),
    [installedAssigned],
  );

  // Flight evidence is sticky for this page load, even after New or an edit
  // clears the displayed result. Batch work lives inside its modal; new runs
  // also pass through recordRuns. Stored runs from before this load are fine.
  const initialRuns = useRef(runs);
  const producedFlight = useRef(false);
  useEffect(() => {
    if (result || lastRun || lastSimCost || runs !== initialRuns.current) producedFlight.current = true;
  }, [result, lastRun, lastSimCost, runs]);
  // The predicate reads this render's state through a ref refreshed after every
  // render, and is REGISTERED once, on mount. Registering it per render re-ran
  // the auto-apply check on every render (one worker round trip each).
  const untouchedNow = useRef<() => boolean>(() => false);
  useEffect(() => { untouchedNow.current = () =>
    pageActivity.importsInProgress() === 0 && !tour.open
    && !canUndo && !canRedo && !producedFlight.current
    && !simulating && reflying === null && !flightWorkInProgress() && !motorChoicePending()
    && !shareOffer && !pendingOpen && !pendingLinkFlight.current
    && !showBatch && !showPrefs && !showGuide && !showChangelog && !showWeather && !showScale
    && !showRecent && !showExamples && !confirmNew && !confirmAutosaveReplacement && !lossDialog && !openMotorQuestion
    && !showFileMenu && !showFeedback && !autosavePaused && !autosaveFailing && !sessionConflict
    && openModalCount() === 0
    && !document.querySelector('[role="dialog"][aria-modal="true"], dialog[open]');
  });
  useEffect(() => setIsUntouched(() => untouchedNow.current()), []);

  // Data header for the 2D/3D image exports (issue 2026-08-11a) — name,
  // dimensions, mass, CG/CP/margin in the user's units.
  const omittedMotors = useMemo(() => motorFailures.map(f =>
    noteField(mountName(findNode({ components: tree.components }, f.mountId)))),
  [motorFailures, tree.components]);
  const exportName = rocketDisplayName(tree.name);
  const exportInfo = built?.info ?? null;
  const maxDiameterM = useMemo(() => exportInfo && displayMaxDiameter(flownTree, exportInfo.refDiameter), [flownTree, exportInfo]);
  const exportWithMotors = installedAssigned.length > 0;
  const viewExportData = useMemo(() => ({
    name: exportName,
    info: exportInfo,
    maxDiameterM,
    units: prefs.units,
    withMotors: exportWithMotors,
    appVersion: APP_VERSION,
    omittedMotors,
    unresolvedMotors: unresolvedMotorNames,
  }), [exportName, exportInfo, maxDiameterM, prefs.units, exportWithMotors, omittedMotors, unresolvedMotorNames]);

  // Both drawings share the latest attempt even when one unmounts mid-encode.
  const heroExportInputs = useMemo(() => ({ tree, hiddenPartIds, motorDims, viewExportData }),
    [tree, hiddenPartIds, motorDims, viewExportData]);
  const startHeroExport = useExportAttempt(heroExportInputs);
  const schematicExportInputs = useMemo(() => ({ viewRoll, walls: prefs.walls2d, grid: prefs.grid2d,
    rulers: prefs.rulers2d, reference: prefs.rulerReference2d, offset: prefs.rulerOffset2dM, reversed: prefs.rulerReversed2d,
    stabilityUnit: prefs.stabilityUnit }),
  [viewRoll, prefs.walls2d, prefs.grid2d, prefs.rulers2d, prefs.rulerReference2d, prefs.rulerOffset2dM,
    prefs.rulerReversed2d, prefs.stabilityUnit]);
  const view3dExportInputs = useMemo(() => ({ markers: prefs.markers3d, stabilityUnit: prefs.stabilityUnit }),
    [prefs.markers3d, prefs.stabilityUnit]);
  const startSchematicExport = useExportAttempt(schematicExportInputs);
  const startView3dExport = useExportAttempt(view3dExportInputs);
  const beginHeroExportFeedback = (drawing: '2d' | '3d') => {
    const generation = documentGeneration.current;
    const current = startHeroExport();
    const currentDisplay = drawing === '2d' ? startSchematicExport() : startView3dExport();
    return (text: string) => {
      if (generation !== documentGeneration.current) showEarlierSaveNote({ text, tier: 'danger' });
      else if (current() && currentDisplay()) {
        setFileNoteState({ text, severity: 'error', tier: 'danger', inBar: true });
      }
    };
  };

  // Memoized: a `findNode` walk per render, and the dep of the `selectedInfo`
  // memo below it, so leaving it unstable defeated that one too.
  const selectedNode = useMemo(
    () => (selectedId ? findNode(tree, selectedId) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tree.components deliberately: a rename must not re-run this
    [tree.components, selectedId]);
  const applySurfaceFinish = (rootId: string | null, finish: string) => {
    commitTreeStep(updateSubtreeNodes(treeRef.current, rootId, { finish, surfaceRoughness: undefined }));
  };
  // Per-component static info (mass covers ALL fins of a set, per OpenRocket).
  const selectedInfo = useMemo(() => {
    if (!built || !selectedNode?.id) return null;
    try {
      return built.rocket.componentInfo(selectedNode.id);
    } catch {
      return null;
    }
  }, [built, selectedNode]);
  const selectedMassWithChildren = useMemo(() => {
    if (!built || !selectedNode || !selectedInfo) return null;
    return componentMassWithChildren(selectedNode, selectedInfo, id => {
      try { return built.rocket.componentInfo(id); } catch { return null; }
    });
  }, [built, selectedNode, selectedInfo]);
  // Sub-minimum mounts (caseAirframe): the motor case IS the airframe, so the
  // fit reference is the tube's OUTER diameter — bore would hide the very
  // motor the rocket is built around.
  // Through `mountBore`, not a fourth hand-rolled copy of the same arithmetic:
  // the bore reader and the snap writer disagreeing about what an absent wall
  // means already put a snapped tube 1 mm off the class it reported, and the
  // next change to the kernel's default wall or the caseAirframe rule would
  // have re-opened that split here, in the motor browser and the batch runner.
  const mountDiaMm = (m: ReturnType<typeof findNode>) =>
    (m ? mountBore(m) * 1000 : 18);
  const mountSizeLabel = (diameterMm: number) => classLabel(diameterClass(Math.round(diameterMm)));
  /**
   * Motor diameter (m) per mount id, memoized.
   *
   * NOT because typing in the Scale dialog rebuilds it — the factor is the
   * dialog's own state, so a keystroke re-renders the dialog alone, this
   * object keeps its identity across those renders, and `previewMounts`
   * recomputes anyway because the factor is one of its deps. (An earlier
   * comment here claimed the keystroke path; measurement says otherwise, and a
   * comment that contradicts the measurement sends the next reader past the
   * real cost, which is `allClasses` rescanning the motor DB — cached at
   * source in `motorDb.ts`.)
   *
   * What it does buy: App re-renders for its OWN reasons while the dialog is
   * open — sim progress ticks, notices, autosave — and each of those would
   * otherwise hand the dialog a fresh object and re-walk the tree.
   */
  const assignedMotorDiameters = useMemo(
    () => Object.fromEntries(assigned.map(([id, mm]) => [id, mm.spec.diameter])),
    [assigned],
  );
  // Batch simulate targets the PRIMARY (sustainer) mount; per the owner's rule
  // batch never runs across staged rockets (combinatorics).
  const primaryLabel = primaryMountId && !refusedMountIds.includes(primaryMountId)
    ? overrideFor(mountMotors, primaryMountId)?.label : undefined;
  const assignedCopies = useMemo(() => installedAssigned.reduce((sum, [id]) => sum + mountMotorCount({ components: tree.components }, id), 0),
    [installedAssigned, tree.components]);
  const installedMotorLabel = useMemo(() => installedAssigned.map(([id, mm]) => {
    const count = mountMotorCount({ components: tree.components }, id);
    return `${count > 1 ? `${count}× ` : ''}${noteField(mm.label).trim() || 'Unknown motor'}`;
  }).join(' + ') || undefined, [installedAssigned, tree.components]);
  const displayMountNames = useMemo(() => mountNamesOf(mounts), [mounts]);
  const batchMounts = useMemo(() => showBatch ? mounts.map(mount => {
    const id = mount.id!;
    const diameterMm = mountDiaMm(mount);
    const boreAssumed = hasAssumedMotorBore(mount);
    // Batch flies every motor in the cluster and its enclosing pods or strap-on ring.
    const motorCount = mountMotorCount({ components: tree.components }, id);
    return {
      id,
      label: `${displayMountNames[id]!} (⌀ ${mountSizeLabel(diameterMm)} mm${boreAssumed ? ' estimated' : ''}${motorCount > 1 ? ` ×${motorCount}` : ''})`,
      diameterMm,
      boreAssumed,
      motorCount,
      maxMotorLengthM: motorLengthLimit(mount),
    };
  }) : [], [displayMountNames, mounts, showBatch, tree.components]);
  const otherMountDisplayPlan = otherMountOffer?.plan;
  const namedOtherMountPlan = otherMountDisplayPlan && {
    targets: otherMountDisplayPlan.targets.map(target => {
      const mount = mounts.find(m => m.id === target.id);
      return { ...target, name: displayMountNames[target.id] ?? target.name, boreAssumed: mount && hasAssumedMotorBore(mount) ? true as const : undefined };
    }),
    skipped: otherMountDisplayPlan.skipped.map(target => ({ ...target, name: displayMountNames[target.id] ?? target.name })),
  };
  const assignedCount = assigned.length;
  // The strip's Flight item (CFG-SPEC B3): the configuration Launch flies,
  // then its motor; the tooltip names the configuration and every loaded motor.
  // The chooser's own test (isWorkingSettings), so the strip says "Working
  // settings" exactly when the chooser does.
  const flightWorking = isWorkingSettings({ active: !!activeLayer, hasMotors: assignedCount > 0,
    hasUnmatched: Object.keys(unmatchedRefs).length > 0, hasOverrides: detachedHoldsOverrides });
  const flightItem = useMemo(() => flightVitals({
    tree: { components: tree.components },
    active: liveActiveLayer, working: flightWorking,
    motors: [...assigned].sort(([a], [b]) => Number(b === primaryMountId) - Number(a === primaryMountId))
      .map(([id, mm]) => {
        const count = mountMotorCount({ components: tree.components }, id);
        return { mount: displayMountNames[id]!,
          text: (count > 1 ? `×${count} ` : '')
            + motorTooltip(overrideFor(mountMotors, id) ?? mm, catalogue)
            + (refusedMountIds.includes(id) ? ' (omitted from build)' : '') };
      }),
  }), [tree.components, liveActiveLayer, flightWorking, assigned, primaryMountId, displayMountNames, mountMotors, catalogue, refusedMountIds]);

  // Motor-mount sizes (nominal motor diameter each mount accepts), per stage —
  // surfaced in the Rocket panel and Motors panel so the flyer never has to
  // open the mount tube in the tree to recall what the rocket takes.
  const mountSizes = useMemo(() => mounts.map((m) => {
    const stIdx = stageIndexOf(tree, m.id!);
    return {
      id: m.id!,
      size: mountSizeLabel(mountDiaMm(m)),
      stage: nameOr(stageList[stIdx], `Stage ${stIdx + 1}`),
      // Every motor the mount fires, pods and strap-ons included (audit
      // 2026-09-22, row 351) — the same count the mass figures carry.
      count: mountMotorCount(tree, m.id!),
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- tree.components deliberately: a rename must not re-run this (row 513)
  }), [mounts, tree.components, stageList]);

  /**
   * The series to draw for whatever run the Results tab is showing — the one
   * value every chart/alert gate reads. Either the in-memory flight, when it
   * belongs to this run, or a cached re-flight of it. Null means "this run's
   * report is stored, but nobody has computed its series in this session",
   * which is what the Show-charts button is for.
   */
  const shownResult: FlightResult | null = !lastRun ? null
    : result?.runId === lastRun.id ? result.value
    : reflightCache.get(lastRun.id) ?? null;
  const reportRun = inspectedSummary ?? lastRun;
  const selectReportRun = (run: SimRun) => {
    setInspectedSummary(run.importedSummary ? run : null);
    if (!run.importedSummary && run.id !== lastRun?.id) setLastRun(run);
  };
  const realFlightRun = runs.find(run => run.id === reportRun?.id);
  const realFlightMatch = realFlightRun ? runStatus(realFlightRun, provenanceKey) : null;
  const realFlightStatus = realFlightMatch?.label;
  const realFlightDragReason = realFlightMatch?.label === 'Changed'
    ? `This simulation is Changed (${realFlightMatch.title}). Coast drag needs the design and conditions it flew with.`
    : realFlightStatus === 'Unknown' ? 'This simulation is Unknown. The app cannot confirm the design and conditions it flew with.'
      : realFlightRun && !canReplayRun(realFlightRun) ? 'The app cannot replay this saved simulation to compare coast drag.'
        : simulating || reflying !== null ? 'A simulation is running. Coast drag is available after it finishes.' : '';
  const replayForRealFlight = useCallback(async (signal: AbortSignal) => {
    const run = realFlightRun!;
    if (!built || !primaryMountId || flightHoldsHandle.current) {
      return freezeRealFlightSimulation(run, 'A simulation is running. Try again when it finishes.');
    }
    const generation = documentGeneration.current;
    const replay = designNow.current;
    postFlightHandleHolds.current += 1;
    const release = holdFlightBuild();
    try {
      await afterPaint();
      if (signal.aborted || !replayStillMatches(generation, replay)) {
        return freezeRealFlightSimulation(run, 'The design or launch settings changed before the simulation could be replayed.');
      }
      // Let Launch or Charts take priority while the busy message paints.
      if (flightHoldsHandle.current) return freezeRealFlightSimulation(run, 'A simulation is running. Try again when it finishes.');
      return freezeRealFlightSimulation(run, '', replayOnCurrentBuild(run, built, primaryMountId), !isStaged);
    } catch {
      return freezeRealFlightSimulation(run, 'The simulation could not be replayed. Its saved apogee and speed are shown.');
    } finally {
      release();
      postFlightHandleHolds.current -= 1;
    }
  }, [realFlightRun, built, primaryMountId, flightHoldsHandle, holdFlightBuild, replayStillMatches, replayOnCurrentBuild, isStaged]);
  useLayoutEffect(() => {
    const replay = replayFocus.current;
    replayFocus.current = null;
    if (replay && replay === reportRun?.id && resultsMainRef.current && openModalCount() === 0) {
      handoffFocus(resultsMainRef.current, flightPlotsHeading.current);
    }
  }, [reportRun?.id, shownResult]);
  // The Results column's Barrowman Mach warning, read by its always-mounted region.
  const machWarning = !inspectedSummary && !!shownResult && lastRun?.aeroModel === 'classic'
    && shownResult.summary.maxMachNumber > MACH_AUTO_THRESHOLD;
  const machWarningModel = machWarning ? aeroModelLabel(lastRun.aeroModel, lastRun.rogersKbf) : null;
  const fastBarrowmanAlert = machWarning && shownResult.summary.maxMachNumber > MACH_BARROWMAN_MARGIN_THRESHOLD;

  // Vitals strip: apogee of the launched or selected app flight.
  const lastApogee = shownResult?.summary.maxAltitude ?? lastRun?.maxAltitude ?? null;
  /**
   * Whether the shown flight was flown on a DIFFERENT aerodynamics model than
   * the one now selected. Switching models used to throw the flight away, so
   * this could not arise — but that made comparing the two models impossible,
   * which is what being able to switch them is for. Keeping the flight is only
   * honest if the app says which model produced it.
   *
   * `null` from runMatchesModel means "the run predates the field that would
   * answer this" — unknown is not a mismatch, and old runs must not be accused
   * of a difference we cannot see.
   */
  const modelMatch = lastRun
    ? runMatchesModel(lastRun, { aeroMode, effectiveKbf, autoSupersonic })
    : null;

  /**
   * What has changed since the SHOWN run was flown, against `provenanceKey`
   * (the design as it stands — deliberately not gated on a motor, see there).
   *
   * Selecting a row in Saved simulations loads any stored run into the report —
   * deliberately, because looking at an earlier flight is a real thing to want.
   * But the run list is global and outlives the design, and a change that does
   * not touch the ascent (a parachute's Cd, say) leaves apogee, max velocity and
   * pad mass identical, so every visible column matched and nothing said the
   * numbers were from a different rocket. Meanwhile the far milder aerodynamics
   * MODEL mismatch already got a banner above the tiles. This closes that gap:
   * same treatment, same place, for the bigger discrepancy.
   *
   * `null` when it cannot be told — unknown is not a mismatch.
   */
  const changedSince = useMemo(
    () => (lastRun ? changedSinceRun(lastRun, provenanceKey) : null),
    [lastRun, provenanceKey],
  );
  const lastRunWarningAck = lastRun?.warningAckDesignId === warningAckDesignId
    && runMatchesSessionDesignKey(lastRun, provenanceKey) && !lastRun.batch && !lastRun.importedSummary
    && changedSince?.length === 0 ? warningAck : undefined;
  const previousFlight = lastRun && prefs.noteMode === 'compact' ? previousFlightOf(lastRun, runs) : undefined;
  // Each launch is announced once, in the render that first shows its flight, so it counts what Results shows.
  // A later unit change, mute or acknowledgement says nothing again.
  if (unsaidRunId !== null) {
    setUnsaidRunId(null);
    const text = lastRun?.id === unsaidRunId ? flightDangerAlert(lastRun, prefs.units,
      lastRunWarningAck?.acks ?? [], prefs.mutedNotes, previousFlightOf(lastRun, runs)) : '';
    setDangerSaid(said => ({ seq: said.seq + 1, text }));
  }
  const currentComponentFlightSettings = {
    tree: flightState.tree,
    name: overrideConfigLabel ?? (flightWorking ? 'Working settings (not saved)' : 'None'),
  };
  const preparePrintReport = () => {
    requireResolvedMotorChoice();
    const run = reportRun;
    // C-A6: imported references never reach installation, but still make the intended loadout incomplete.
    const unresolved = unresolvedMounts.map(mount => {
      const ref = overrideFor(unmatchedRefs, mount.id!)!;
      return { mount, identity: [ref.manufacturer, ref.designation].filter(Boolean).join(' ') };
    });
    const loadout = [
      ...assigned.map(([id, mm]) => `${displayMountNames[id]!}: ${mm.label} ×${mountMotorCount(tree, id)} (${!built ? 'build unavailable' : refusedMountIds.includes(id) ? 'omitted from build' : 'installed in build'})`),
      ...unresolved.map(({ mount, identity }) => `${displayMountNames[mount.id!]!}: ${noteField(identity)} ×${mountMotorCount(tree, mount.id!)} (unresolved; omitted from build)`),
    ];
    return designPrintHtml({
      tree, info: built?.info ?? null, maxDiameterM, units: prefs.units, radiusMode: prefs.radiusMode,
      stabilityUnit: prefs.stabilityUnit, withMotors: installedMounts(assigned, refusedMountIds).length > 0, appVersion: APP_VERSION,
      motorFailures: [...motorFailures, ...unresolved.map(({ mount, identity }) => ({ mountId: mount.id!,
        text: `Unresolved imported motor ${noteField(identity)}: no motor curve is loaded.` }))],
      componentFlightSettings: currentComponentFlightSettings,
      currentLoadout: `${currentComponentFlightSettings.name}; `
        + (loadout.length ? loadout.join('; ') : 'no motor assigned'),
      infoFor: built ? id => { try { return built.rocket.componentInfo(id); } catch { return null; } } : undefined,
      run, changedSince: run ? changedSinceRun(run, provenanceKey) : null,
      windReservePending: run?.id === windReserveRunId,
      finishComparison: finishComparison && finishComparison.runId === run?.id ? finishComparison.value : undefined,
    });
  };
  /**
   * The non-model changes, which is what the new banner reports.
   *
   * The aerodynamics model has had its OWN banner since v0.074 and its own row
   * in the report; `changedSince` still carries it so the report HEADER can be
   * a complete answer on its own (that panel gets screenshotted and forwarded
   * without the banners above it), but repeating it here would be two amber
   * notes saying the same thing.
   */
  const changedSinceNonModel = useMemo(
    () => (changedSince ?? []).filter((c) => c !== AERO_MODEL_CHANGED),
    [changedSince],
  );
  /**
   * The vitals strip's apogee ⚠. It used to mark only a model mismatch — but the
   * strip is the most prominent surface in the app, and `lastApogee` falls back
   * to the stored run, so selecting a saved flight from another rocket put THAT
   * rocket's apogee at the top of the screen unmarked while the report below it
   * carried a warning banner. Any provenance gap earns the mark now.
   */
  const designMatchUnknown = changedSince === null;
  const savedApogee = lastRun && (result?.runId !== lastRun.id || designMatchUnknown);
  // A flight that stopped on its way up has a highest point, not an apogee.
  const apogeeName = lastRun && mainFlightStoppedClimbing(lastRun) ? 'Highest recorded' : 'Apogee';
  const apogeeNoun = apogeeName === 'Apogee' ? apogeeName : `${apogeeName} altitude`;
  const apogeeLabel = savedApogee ? `${apogeeNoun} of the saved flight ${formatRunWhenProse(lastRun.when)}` : `${apogeeNoun} of the most recent flight`;
  /**
   * WHY the ⚠ is there, in one sentence: the strip's tooltip AND, since the ⚠
   * itself is aria-hidden, what a screen reader hears after the number (audit
   * 2026-09-22) — it heard a stale apogee as current on Design and Motors &
   * Launch. Null when the apogee is not stale. The last branch is for a
   * provenance gap that is neither: say the flight may not be this design's,
   * rather than nothing.
   */
  const apogeeStaleWhy = !lastRun ? null
    : modelMatch === false
      ? `${apogeeLabel}, which was flown on ${aeroModelLabel(lastRun.aeroModel, lastRun.rogersKbf)}. That is not the model now selected. Press Launch to re-fly it.`
      : changedSinceNonModel.length > 0
        ? `${apogeeNoun} of the flight ${formatRunWhenProse(lastRun.when)} — ${describeRunChanges(changedSinceNonModel)}. Press Launch to fly the current design.`
        : designMatchUnknown ? `${apogeeLabel}. Design match unknown. Press Launch to fly the current design.` : null;

  // "Try Auto & re-fly" from the supersonic-flight alert: once the session
  // override has propagated (aeroMode now 'auto') and the engine handle has
  // been rebuilt with it, fire a fresh launch — or drop the request, if that
  // rebuild left nothing to fly (hooks/useRelaunchLatch, audit 2026-09-22).
  const relaunchReady = launchReady && !launchMotorRefusal;
  const requestRelaunch = useRelaunchLatch(relaunchReady, onLaunch);
  const relaunchUnavailable = launchInProgress ? 'A flight is running. Try again when it finishes.'
    : launchPendingLabel?.motor ?? (nozzlePending ? 'Wait for the motor nozzle data to finish loading.'
      : launchMotorRefusal ? noteText(launchMotorRefusal)
        : !launchReady ? 'The current design needs a buildable motor configuration.' : undefined);

  /**
   * The All-stats drawer, built ONCE and rendered in one of two places: inside
   * the hero stage as an overlay at >= 981px, or as a block under the canvas
   * below that (2026-09-21). One element, so its state, its ref and its
   * Collapse button cannot drift between the two placements.
   */
  const statsDrawerNode = built ? (
    <div className={hero.wide ? 'stats-drawer' : 'stats-drawer stats-drawer-flow'} ref={hero.drawerRef}>
      <div className="stats-drawer-head">
        <span>All stats</span>
        <button className="file-btn" aria-expanded={true} ref={hero.focusRef('collapse')}
          onClick={() => hero.setByUser(false)}>▾ Collapse</button>
      </div>
      {completeLoadout ? <DesignStats
        info={built.info}
        maxDiameterM={maxDiameterM}
        cd={designCd}
        recovery={recovery}
        unresolvedLoadout={unresolvedLoadout}
        motorLabel={installedMotorLabel}
      /> : <Note tier="caution" as="p">Complete-loadout mass, CG, CP and stability unavailable: a motor was omitted from the build.
        With all assigned motors, the rocket can have more mass and less stability margin.</Note>}
      {lastRun && <FlightLoadStats run={lastRun} currentDesignChanges={changedSince} />}
    </div>
  ) : null;

  return (
    <div className="viz-root" data-theme={themeAttr} data-contrast={daylight ? 'high' : undefined}
      data-tab={tab}>
      <SiteBand nav={mmrNav} source={mmrNavSource} />
      <header className="app-header">
        <div className="app-header-row">
          {/* Wordmark + badge are ONE flex item so a wrap never splits them;
              the cluster (not the badge) now carries the auto margin that
              pushes the buttons right whenever they share its line. */}
          <div className="app-header-brand">
            {/* The header lockup (mmr-brand CHECKLIST step 5): the tool's
                header logo, -on-dark in dark and -on-light in light AND
                Daylight — themeAttr already maps Daylight to light. A span,
                not a link (navigating would reload the app); the h1 stays
                for the document outline. Below ~480px CSS swaps in the
                square mark with the name as live text. */}
            <h1>
              <span className="mmr-lockup">
                <img className="mmr-lockup-wide"
                  src={`${import.meta.env.BASE_URL}brand/marks/mmrocket-sim-header-on-${themeAttr === 'dark' ? 'dark' : 'light'}.svg`}
                  alt="MMRocket Sim" width={240} height={40} />
                <span className="mmr-lockup-narrow">
                  <img src={`${import.meta.env.BASE_URL}brand/marks/mmrocket-sim-square.svg`}
                    alt="" width={28} height={28} />
                  <span className="mmr-lockup-name">MMRocket Sim</span>
                </span>
              </span>
            </h1>
            <button
              ref={versionBadgeButton}
              className="version-badge"
              title="What's new in this build"
              onClick={() => setShowChangelog(true)}
            >
              v{APP_VERSION} beta
            </button>
            {/* "Am I on the current version?" — the recurring support
                conversation, answered. version.json is deliberately not
                precached, so this always reports what is actually deployed,
                even in a tab running an old cached build. */}
            {/* aria-live on the WRAPPER, which is always present — a live
                region that is itself swapped out announces nothing. And every
                non-stale state renders the SAME button element, so clicking
                "check again" does not destroy the node the user is standing
                on and throw focus back to the document. */}
            <span className="version-check" aria-live="polite">
              {confirmUpdate && <span className="reload-confirmation" ref={updateQuestion}>
                {unfinishedUpdateDrafts && <>Reloading will discard your unfinished text.{' '}</>}
                {pendingMotorChoices.length > 0 && <>The selected motor is still loading. Reloading now will discard this choice.{' '}</>}
                {(dirty || sessionConflict || (hasDesignWork && heldSession() !== null)) && <>
                  Save this tab’s design as an .ork file before applying the update.
                  Reloading can lose this tab’s work because the tabs share one autosave.{' '}
                </>}
                <button ref={updateFocus.refFor('keep-working')} className="file-btn" onClick={e => {
                  const update = e.currentTarget.closest('.version-check')?.querySelector<HTMLButtonElement>('button.version-update:not(:disabled)');
                  handoffFocus(e.currentTarget, update, versionBadgeButton.current);
                  setConfirmUpdate(false);
                }}>Keep working</button>{' '}
                <button className="file-btn" onClick={e => onApplyUpdate(e.currentTarget, true)}>Apply update and reload anyway</button>
              </span>}
              {swUpdateState.repairFailed && <span>Couldn’t repair the offline copy. Check your connection and try again. </span>}
              {swUpdateState.checking ? (
                <button className="version-update" disabled>↻ Checking for the update…</button>
              ) : swUpdateState.applying ? (
                <button className="version-update" disabled
                  title="The update is being applied. This tab will reload.">↻ Updating…</button>
              ) : swUpdateState.reloadRequired ? (
                <button className="version-update" disabled={swUpdateState.applying}
                  title={reloadWarning ?? 'Reload to finish updating this tab or repairing its offline copy.'}
                  onClick={e => onApplyUpdate(e.currentTarget)}>↻ Reload to finish the update</button>
              ) : swUpdateState.kind === 'ready' ? (
                <button className="version-update" disabled={swUpdateState.applying}
                  title={reloadWarning ?? 'The download is finished. Reload updates the app; other tabs with unsaved changes wait.'}
                  onClick={e => onApplyUpdate(e.currentTarget)}>
                  {swUpdateState.readyVersion && versionEarlierThan(APP_VERSION, swUpdateState.readyVersion)
                    ? `↻ v${swUpdateState.readyVersion} ready — Reload` : '↻ New version ready — Reload'}
                </button>
              ) : swUpdateState.kind === 'downloading' ? (
                <span className="version-update version-downloading"
                  title="The new version is downloading in the background. The app will offer a reload when it is ready.">
                  ↻ Downloading the new version…
                </span>
              ) : updateState.kind === 'stale' ? (
                <>
                  {swUpdateState.kind === 'failed' && <span>The download did not complete. Check your connection and try again. </span>}
                  <button className="version-update"
                    title={reloadWarning ?? `v${updateState.latest.version}${updateState.latest.released ? ` (released ${updateState.latest.released})` : ''} is deployed. Check its download, then reload when ready; other tabs with unsaved changes wait.`}
                    onClick={e => onApplyUpdate(e.currentTarget)}>
                    ↻ v{updateState.latest.version} available — Reload
                  </button>
                </>
              ) : (
                <button className="version-ok"
                  disabled={updateState.kind === 'checking'}
                  title={updateState.kind === 'current'
                    ? 'Checked against what is actually deployed. Click to check again.'
                    : updateState.kind === 'checking'
                    ? 'Checking what is deployed…'
                    // Never a warning, and never a claim that the user is out
                    // of date: an unreachable version.json means offline, a
                    // blocked request, or a dev server — the app's standing
                    // posture for a failed background fetch is to degrade
                    // quietly.
                    : 'Could not reach the server to check — you may be offline. Click to try again.'}
                  onClick={e => {
                    handoffHeaderFocus(e.currentTarget, versionBadgeButton.current);
                    recheckVersion();
                  }}>
                  {updateState.kind === 'current' ? '✓ Up to date'
                    : updateState.kind === 'checking' ? 'Checking…'
                    : 'Version unknown'}
                </button>
              )}
              {offlineState.kind !== 'unknown' && (
                <span className="offline-status" title={offlineState.detail}>
                  {offlineStatusText(offlineState)}
                </span>
              )}
            </span>
          </div>
          <div className="recent-open-controls">
          <label className="file-btn" title="Open an OpenRocket (.ork), RockSim (.rkt), or RASAero II (.CDX1) design">
            <Icon name="folder" /> Open…
            {/* Visually hidden, NOT display:none — the input must stay in the
                Tab order so the keyboard can reach it (Enter/Space opens the
                picker); the label paints its focus ring via :focus-within. */}
            <input ref={openChooser} type="file" accept=".ork,.rkt,.CDX1" className="file-btn-input"
              aria-label="Open a design file"
              onClick={() => { finishOpenChooser.current ??= pageActivity.startImport(); }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                // Ask before discarding unsaved work (2026-09-01a). The File
                // object stays readable after the input is cleared - the
                // handler below already relied on that, calling the async
                // onOpenOrk and then clearing synchronously - so holding it
                // for the prompt is safe.
                if (f) chooseFile(f);
                closeOpenChooser();
                e.target.value = '';
              }} />
          </label>
            <button ref={recentButton} className="file-btn" onClick={() => { if (!refuseDesignDoor('Recent')) setShowRecent(true); }}>Recent…</button>
          <button className="file-btn" onClick={() => { if (!refuseDesignDoor('Examples')) setShowExamples(true); }}>Examples…</button>
          </div>
          <div ref={fileMenuRef} className="file-menu-wrap">
            {/* A DISCLOSURE button, not a menu button. It used to carry
                aria-haspopup="menu" over a container of plain <button>
                children: a bare button is not an allowed child of
                role="menu", so assistive tech prunes or misreports them —
                the ten export formats, Save .ork included, were announced as
                an empty menu and were effectively pointer-only. Nothing in
                styles.css keys on the role. */}
            <button ref={fileMenuButton} className="file-btn" onClick={() => setShowFileMenu((v) => !v)}
              aria-expanded={showFileMenu}>
              {/* "Save As": every entry writes a NEW file/download — nothing
                  saves back in place, so the label says what the button does
                  (Eric's ruling, 2026-08-25). */}
              <Icon name="save" /> Save As / Export ▾
            </button>
            {showFileMenu && (
              <>
                {/* The click-away: pointer-only, so presentational, as every
                    dialog's overlay is. Escape is the keyboard's way out
                    (useMenuPopup). */}
                <div className="file-menu-backdrop" role="presentation" onClick={() => setShowFileMenu(false)} />
                <div className="file-menu" role="group" aria-label="Save As / Export"
                  onClick={() => setShowFileMenu(false)}>
                  <button disabled={!!saveTitle} title={saveTitle}
                    onClick={() => { void onSaveOrk(); }}>Save .ork — OpenRocket design</button>
                  <button disabled={!!saveTitle} onClick={() => { void onCopyShareLink(); }}
                    title={saveTitle ?? 'The whole design — components, motors, launch conditions — packed into a link you can paste in chat or email. It opens right in the browser; the design travels in the link itself and never touches a server.'}>
                    🔗 Copy share link
                  </button>
                  <button disabled={!!pendingMotorSaveTitle} onClick={onSaveRkt}
                    title={pendingMotorSaveTitle ?? 'RockSim design (max 3 stages; clusters split into individual tubes)'}>
                    Save .rkt — RockSim
                  </button>
                  <button disabled={!!saveTitle} onClick={onSaveCdx1}
                    title={saveTitle ?? 'RASAero II design (aero geometry + recovery + launch weight; RASAero needs conical transitions and 3–8 trapezoid fins)'}>
                    Save .CDX1 — RASAero II
                  </button>
                  <button onClick={() => { void onSaveObj(); }}
                    title="External 3D geometry as a Wavefront OBJ (meters) — print preview / CAD reference">
                    Export .obj — 3D geometry
                  </button>
                  <button onClick={() => { void onSaveGlb(); }}
                    title="Modern 3D model with your component colors (glTF binary, meters) — drops straight into Windows 3D Viewer, PowerPoint, Blender, and web viewers">
                    Export .glb — 3D model with colors
                  </button>
                  <button onClick={() => { void onSaveStl(); }}
                    title="Whole-rocket display shell as binary STL (mm). Reference/display model — NOT watertight; for printable parts use the 🖨 button on a selected component">
                    Export .stl — 3D shell (reference)
                  </button>
                  <button disabled={!!pendingMotorSaveTitle} onClick={() => { void exportComponentData('csv'); }}
                    title={pendingMotorSaveTitle ?? 'Every component and its attributes as one row per component, in your preferred units — dimensions, materials, and the computed mass/CG/position. For sharing measurement data.'}>
                    Export .csv — component data
                  </button>
                  <button disabled={!!pendingMotorSaveTitle} onClick={() => { void exportComponentData('xlsx'); }}
                    title={pendingMotorSaveTitle ?? 'The same component table as a spreadsheet — typed cells, frozen header, autofilter.'}>
                    Export .xlsx — component data
                  </button>
                  <DesignPrintReport menu prepare={preparePrintReport} blockedReason={pendingMotorSaveTitle} />
                </div>
              </>
            )}
          </div>
          {/* Undo lives in the header so it's reachable from EVERY tab —
              Ctrl+Z has worked globally since v0.013, but nothing advertised
              it outside the Design tab (issue 2026-08-05a #20). */}
          <button className="file-btn" data-history-button="undo" onClick={event => runHistoryButton(event.currentTarget, 'undo')} disabled={!canUndo}
            // audit 2026-10-11, S2-6: crossing a motor answer restores its companion state.
            title="Undo the last change to the design tree or a motor's thrust-curve choice (Ctrl+Z), up to 50 steps. Undoing past an answer to the open-file motor question restores the motors it replaced. Undoing a motor pick that corrected a stated launch weight restores that motor and weight together.">
            ↩ Undo
          </button>
          <button className="file-btn" data-history-button="redo" onClick={event => runHistoryButton(event.currentTarget, 'redo')} disabled={!canRedo}
            title="Redo the change you just undid (Ctrl+Shift+Z or Ctrl+Y) — a new edit clears what is left to redo">
            ↪ Redo
          </button>
          <button className="file-btn" data-tour="guide" onClick={() => setShowGuide(true)} title="User guide — quick start, features, and the physics behind the sim">
            <Icon name="book" /> Guide
          </button>
          {/* Replay lives in the header, not inside the Guide (batch 08-21c). */}
          <button className="file-btn" onClick={tour.start}
            title="Replay the seven-step interface tour">
            ⟲ Tour
          </button>
          <div ref={feedbackRef} className="file-menu-wrap">
            {/* Disclosure, not a menu — see the Save As button above. This
                popup is the app's only in-product bug-report route, which
                makes it the one a blocked user most needs to reach. */}
            <button className="file-btn" onClick={() => setShowFeedback((v) => !v)}
              aria-expanded={showFeedback}
              title="Report a bug or request a feature — filed on the public tracker; email works too, no account needed">
              <Icon name="bug" /> Feedback
            </button>
            {showFeedback && (
              <>
                <div className="file-menu-backdrop" role="presentation" onClick={() => setShowFeedback(false)} />
                {/* Contract first, hardcoded constants second — see the
                    FEEDBACK_REPO comment. GitHub links open a new tab (the owner's
                    ruling: don't take the user away from the site); the mailto
                    deliberately does NOT, because a mail client launched into a
                    new tab leaves a blank tab behind. */}
                <div className="file-menu feedback-menu" role="group" aria-label="Feedback"
                  onClick={() => setShowFeedback(false)}>
                  <button onClick={() => window.open(
                    withVersionParam(mmrNav.feedback?.bug ?? feedbackIssueUrl('bug-report.yml')),
                    '_blank', 'noopener')}>
                    Report a bug — GitHub
                  </button>
                  <button onClick={() => window.open(
                    mmrNav.feedback?.feature ?? feedbackIssueUrl('feature-request.yml'),
                    '_blank', 'noopener')}>
                    Request a feature — GitHub
                  </button>
                  {/* Safe to concatenate: `parseNav` strips trailing slashes
                      from `feedback.tracker`, so this can never become
                      `…feedback//issues` (which GitHub 404s, dead-ending the
                      only in-app route to the existing-issue list). Keep the
                      normalisation there, at the contract boundary — not here,
                      where every future concatenation site would need its own
                      guard. */}
                  <button onClick={() => window.open(
                    `${mmrNav.feedback?.tracker ?? FEEDBACK_REPO}/issues?q=${encodeURIComponent('is:open label:tool:mmrocket-sim')}`,
                    '_blank', 'noopener')}>
                    Browse open issues
                  </button>
                  <button onClick={() => {
                    const to = mmrNav.feedback?.email ?? FEEDBACK_EMAIL;
                    window.location.href = `mailto:${to}?subject=${encodeURIComponent(`MMRocket Sim v${APP_VERSION} feedback`)}`;
                  }}>
                    Email instead — no account needed
                  </button>
                  <DebugLogDownload />
                </div>
              </>
            )}
          </div>
          <ScreenModeSwitch tourAnchor />
          <button className="file-btn" onClick={() => setShowPrefs(true)} title="Preferences">
            <Icon name="sliders" /> Preferences
          </button>
        </div>
        <div className="design-file">
          <span className="design-file-name" title={designFileTitle(designFile, tree.name, Boolean(fileMachAlt?.length))}>{designFileLabel(designFile, tree.name)}</span>
          <span className={`design-save-status${showLossyStatus ? ' design-save-status-lossy' : ''}`} role="status" aria-label="Design save status" aria-live="polite">
            {lossyStatus ?? (dirty ? 'Unsaved changes' : 'No unsaved changes')}
          </span>
          {liveLossReport && (liveLossReport.refused || liveLossReport.losses.length > 0) && (
            <button className={`design-loss-warning message-tier message-${liveLossReport.refused ? 'danger' : 'caution'}`} onClick={() => setLossDialog({ report: liveLossReport, confirm: false })}>
              {liveLossReport.refused ? `\u26a0 This design can't be saved in ${formatPhrase(liveLossReport.format)}${liveLossReport.orkFallback === false ? '' : ' — save as .ork'}`
                : liveLossReport.incomplete ? `\u26a0 Couldn't fully check what ${formatPhrase(liveLossReport.format)} can store`
                : `\u26a0 ${formatPhrase(liveLossReport.format, true)} can't store ${lossItems(liveLossReport.losses.length)} from this design. ${nativeSaveNote(Boolean(fileMachAlt?.length), liveLossReport.format)}`}
            </button>
          )}
          {liveLossReport && !liveLossReport.refused && !liveLossReport.losses.length && Boolean(liveLossReport.compatibilityNotes?.length) && (
            <button className="file-btn" onClick={() => setLossDialog({ report: liveLossReport, confirm: false })}>
              Desktop OR compatibility for .rkt
            </button>
          )}
        </div>
        {/* the owner's chosen identity line (2026-08-05b #9) — the per-model detail
            lives in Preferences and the launch report's "Aero model" row. */}
        {fileNoteState?.tier === 'danger' && !fileNoteState.inBar && <Note tier="danger" className="file-operation-note">
          {fileNoteState.text}
          <button className="file-btn" onClick={event => {
            handoffHeaderFocus(event.currentTarget, fileMenuButton.current);
            setFileNote(null);
          }} aria-label="Dismiss failed save or export">×</button>
        </Note>}
        <p className="app-tagline">
          Design, simulate, fly — OpenRocket-derived physics, validated to
          Mach&nbsp;4.6 against NASA wind-tunnel data.
          {' '}
          <a
            href="https://github.com/mtnmanak/mmrocket-sim"
            target="_blank"
            rel="noreferrer"
            title="This app is free software under the GPL v3 or later — source code for this build"
          >
            source&nbsp;(GPL)
          </a>
        </p>
        {/* The four banners below are ALWAYS-MOUNTED alert regions, each holding
            its message as a conditional child (audit 2026-09-22): a region
            inserted with its text already in place is announced unreliably.
            .app-header is block layout, so an empty region takes no space and
            the message's own margin collapses through it as before. */}
        <div className="autosave-paused-alert" role="alert">
        {autosavePaused && (
          <Note tier="caution" className="file-note autosave-warn">
            {sessionUnreadable() ? 'The autosave stored in this browser could not be read.' : 'The autosaved design was not restored because it exceeds the 10,000 expanded component instance limit.'}{' '}
            Autosave is paused to keep that original design. Download it before choosing New or opening another
            design, which resumes autosave. Save edits to the starter design with Save As / Export.{' '}
            <button className="file-btn" onClick={() => { void downloadAutosavedDesign(); }}>Download the autosaved design{sessionUnreadable() ? ' (JSON)' : ''}</button>
          </Note>
        )}
        </div>
        <div className="autosave-failing-alert" role="alert">
        {bannersMounted && autosaveFailing && (
          // Persistent (not dismissible) on purpose: while this shows, edits
          // do NOT survive a reload. It clears itself on the recovery edge.
          <Note tier="danger" className="file-note file-note-error autosave-warn">
            ⚠ Autosave can&apos;t write (storage full or blocked) — save your
            design to a file (Save As / Export → .ork) to keep it safe.
          </Note>
        )}
        </div>
        <div className="session-conflict-alert" role="alert">
        {bannersMounted && sessionConflict && (
          // Persistent until answered: until then neither tab's work is at
          // risk, and a × that merely hid it would leave this tab's changes
          // unsaved with nothing on screen to say so.
          <Note tier="caution" className="file-note file-note-error autosave-warn">
            ⚠ This design was changed in another tab. This tab has stopped
            autosaving so it does not overwrite that work — changes made here
            are not kept until you choose.{' '}
            <button className="file-btn" onClick={e => {
              handoffFocusAfterCommit(e.currentTarget, takeOverSession,
                () => workspaceTabs.current?.querySelector<HTMLButtonElement>('[aria-current="page"]'));
            }}
              title="Autosave this tab's design over the other tab's. The other tab will then show this same warning.">
              Keep this tab&apos;s design
            </button>{' '}
            <button className="file-btn"
              disabled={pendingMotorChoices.length > 0}
              title={pendingMotorChoices.length ? 'Wait for the selected motor to load before reloading.'
                : "Reload this tab from the autosave, which holds the other tab's design. This tab's unsaved changes are discarded — Save .ork first to keep them."}
              onClick={() => {
                if (motorChoicePending()) return;
                if (holdReloadForSave()) return;
                if (hasUnprotectedDesignWork() || flownSinceSave.current) setPendingOpen('other-tab');
                else reloadOtherTab();
              }}>
              Load the other tab&apos;s design
            </button>
          </Note>
        )}
        </div>
        <div className="prefs-failing-alert" role="alert">
        {prefsSaveFailing && !autosaveFailing && (
          // Same shape, different store. Shown only when autosave is NOT
          // already shouting — one banner is a diagnosis, two are noise, and
          // the autosave one is the more urgent of the pair.
          <div className="file-note file-note-warn autosave-warn">
            ⚠ This browser isn&apos;t keeping your preferences (private window,
            or site data blocked) — units, theme and the tour setting will go
            back to their defaults when you reload.
          </div>
        )}
        </div>
        <Note tier={recentNote ? 'caution' : 'information'} role="status" className={`recent-storage-note ${recentNote ? '' : 'sr-only'}`}>
          {recentNote && <>{recentNote} <button className="file-btn" onClick={event => {
            handoffHeaderFocus(event.currentTarget, recentButton.current);
            setRecentNote(null);
          }} aria-label="Dismiss recent storage note">Dismiss</button></>}
        </Note>
        <Note tier={exportDownloadNote ? 'caution' : 'information'} role="status" className={`export-download-note ${exportDownloadNote ? 'file-note' : 'sr-only'}`}>
          {exportDownloadNote && <>{exportDownloadNote}
          {' '}<button className="file-btn" onClick={event => {
            handoffHeaderFocus(event.currentTarget, fileMenuButton.current);
            setExportDownloadNote(null);
          }} aria-label="Dismiss export download note">Dismiss</button>
          </>}
        </Note>
        <Note tier={earlierSaveNote?.tier ?? 'information'}
          role="status" className={`earlier-save-note ${earlierSaveNote ? 'file-note' : 'sr-only'}`}>
          {earlierSaveNote && <>{earlierSaveNote.stopped ? '' : earlierSaveNote.tier === 'danger' ? 'An earlier export failed: ' : 'An earlier export finished: '}{earlierSaveNote.text}
          {' '}<button className="file-btn" onClick={event => {
            if (earlierSaveNotes.length === 1) handoffHeaderFocus(event.currentTarget, fileMenuButton.current);
            setEarlierSaveNotes(previous => previous.slice(1));
          }} aria-label="Dismiss earlier save note">Dismiss</button>
          </>}
        </Note>
      </header>
      {showPrefs && <PreferencesDialog onClose={() => setShowPrefs(false)} />}
      {showGuide && (
        <LazyDialog label="User guide" className="guide-dialog panel" onClose={() => setShowGuide(false)}>
          <GuideDialog onClose={() => setShowGuide(false)} />
        </LazyDialog>
      )}
      {tour.open && <FirstRunTour onSetTab={setTab} onClose={tour.close} />}
      {showChangelog && (
        <LazyDialog label="Changelog" className="prefs-dialog panel" onClose={() => setShowChangelog(false)}>
          <ChangelogDialog onClose={() => setShowChangelog(false)} />
        </LazyDialog>
      )}
      {showWeather && (
        <WeatherDialog launch={launch} flownAtmosphere={flownAtmosphere}
          initialPlace={weatherForDialog ? { ...weatherForDialog.place, timezone: weatherForDialog.timezone } : null}
          initialHour={showWeather === 'again' && weatherForDialog && weatherForDialog.validUnix !== null
            ? { validUnix: weatherForDialog.validUnix, timezone: weatherForDialog.timezone } : null}
          onApply={(patch, snapshot) => {
            if (renderedDocumentGeneration === documentGeneration.current) applyWeather(patch, snapshot);
          }} onClose={() => setShowWeather(false)} />
      )}
      {showScale && (
        <ScaleDialog
          tree={tree}
          assignedMotorDiameters={assignedMotorDiameters}
          {...(() => {
            const padMass = Object.values(mountMotors).some(m => m.padMassKg != null)
              || Object.values(unmatchedRefs).some(m => m.padMassKg != null)
              || savedConfigs.some(c => Object.values(c.motors).some(m => m.padMassKg != null)
                || Object.values(c.unmatchedRefs ?? {}).some(m => m.padMassKg != null));
            return {
              losesMeasurements: measured.massKg !== null || measured.cgM !== null || padMass,
              lossDetail: { massKg: measured.massKg, cgM: measured.cgM, padMass },
            };
          })()}
          onApply={(res) => {
            const configDiagnostics = { notes: [] as string[], needsAttention: false };
            const scaledConfigs = scaleConfigStageMass(savedConfigs, activeConfigId, tree, res.factor, configDiagnostics, res.tree, prefs.units, mountMotors);
            commitTreeStep(res.tree);
            scaleRevision.current = {};
            // A measured mass describes the rocket that was weighed. After a
            // scale it describes one that no longer exists, and the box would
            // report the new design's gap against someone else's scale.
            setMeasured({ massKg: null, cgM: null });
            // The weighed pad mass, for the same reason — on the working set,
            // on every saved configuration's records, and on the unmatched
            // references a file may have left it on (refToExportMotor writes
            // those back, and the pad weight of a rocket that no longer exists
            // must not re-attach on the next open). Identity when none carries
            // one, so a design without a pad mass is untouched.
            setMountMotors((prev) => stripPadMass(prev));
            setUnmatchedRefs((prev) => stripRefPadMass(prev));
            setSavedConfigs(() => {
              const prev = scaledConfigs;
              let changed = false;
              const next = prev.map((c) => {
                const motors = stripPadMass(c.motors);
                const refs = c.unmatchedRefs ? stripRefPadMass(c.unmatchedRefs) : undefined;
                if (motors === c.motors && refs === c.unmatchedRefs) return c;
                changed = true;
                return { ...c, motors, ...(refs ? { unmatchedRefs: refs } : {}) };
              });
              return changed ? next : prev;
            });
            // 'warn' when something needs attention afterwards, so the bar
            // auto-expands. As plain 'info' it stays collapsed showing only the
            // headline - and "the motor no longer fits", which the dialog warned
            // about BEFORE the click, was hidden after it.
            setFileNote([...res.notes, ...configDiagnostics.notes].join('\n'),
              res.needsAttention || configDiagnostics.needsAttention ? 'warn' : 'info');
          }}
          onSaveBackup={() => { void onSaveOrk(); }}
          onClose={() => setShowScale(false)}
        />
      )}
      {/* Gated on having a motor MOUNT, not an assigned MOTOR. Batch simulation
          exists to FIND a motor, so requiring one already loaded was backwards —
          it made the feature unavailable on exactly the designs it is for.
          Reported 2026-09-01b on two single-stage .ork files that carry no motor. */}
      {showBatch && built && mounts.length > 0 && !isStaged && (
        <BatchSimulate
          warningAckDesignId={warningAckDesignId}
          startPendingReason={pendingMotorChoices.length ? 'Wait for the selected motor to finish loading before starting Batch.'
            : nozzleFollowPending ? 'Wait for the nozzle to update for the new motor before starting Batch.' : undefined}
          guideNotes={guideLines}
          configurationForMount={(targetId, targetIds) => {
            // As in a Launch of the row: a candidate replaces what the file names for its mount, and switches on a stage
            // that was switched off and held no other motor.
            const targets = targetId ? [targetId] : targetIds ?? [];
            const layer = activeLayer && targets.reduce((c, id) => withoutStoredRef([c], c.id, id)[0]!, activeLayer);
            const inactiveStagesFlown = inactiveStageNames(flightTree, layer && { stageActiveness: stageActivenessWith(
              flightTree, layer, { ...mountMotors, ...Object.fromEntries(targets.map(id => [id, true])) }) });
            return {
              flightOverrides: recordFlightOverrides(tree, activeOverrides, mountMotors, targetId, targetIds, refusedMountIds),
              ...(inactiveStagesFlown.length ? { inactiveStagesFlown } : {}),
            };
          }}
          overrideSummaryForMount={(targetId, targetIds) => describeFlightOverrides(tree, activeOverrides,
            mountMotors,
            overrideConfigLabel, prefs.units.altitude, targetIds ?? (targetId === undefined ? [] : [targetId]), refusedMountIds)}
          onShowOverride={showFlightOverride}
          // The Saved simulations export's key, so both exports agree on Status.
          provenance={provenanceKey}
          info={built.info}
          tree={flightTree}
          fingerprintDesign={designSnapshot}
          // Every mount is batchable — a cluster ring around a central mount
          // (the owner's Darkstar) needs the RING selectable, not just the primary.
          mounts={batchMounts}
          // The mount with a motor when there is one; otherwise the first mount,
          // because a design with nothing loaded is the normal starting point.
          initialMountId={primaryMountId ?? mounts[0]!.id!}
          assignedMountMotors={flightState.mountMotors}
          unmatchedRefs={unmatchedRefs}
          refusedMountIds={refusedMountIds}
          // Flown specs, not catalogue: a weighed motor on a NON-target mount
          // keeps its hardware through the batch's applyOthers; the batch
          // itself shifts only the target mount's matching candidate (weighed).
          assignedMotors={batchAssignedMotors}
          // The nozzle-database ids alongside the specs: the database is keyed
          // on the motor's id and a MotorSpec has none, so the sweep needs these
          // to resolve the published exit of every motor firing beside the
          // candidate. The SAME expression nozzleFollow reads: an EX motor
          // carries `exMotorId`, never `motorId`, and reading `motorId` alone
          // (as this did until audit 2026-09-22) left an imported motor out of
          // the sweep's stage sum and kept its row off the exit typed for it.
          assignedMotorIds={batchAssignedMotorIds}
          // …and their ignition settings, for the same reason: a MotorSpec
          // carries none, and every setMotorById resets the mount to
          // AUTOMATIC. An imported single-stage design can hold a `never` or
          // a delayed mount; every loaded motor shows its control, including on a
          // single-stage design.
          assignedAutoDelays={batchAssignedAutoDelays}
          assignedIgnitions={batchAssignedIgnitions}
          weighed={batchWeighed}
          retainedHardware={batchRetainedHardware}
          launch={launch}
          weatherSnapshot={weather}
          rocketName={rocketDisplayName(tree.name)}
          onRunsChange={recordRuns}
          onOpenRun={(r) => {
            setInspectedSummary(r.importedSummary ? r : null);
            if (!r.importedSummary && r.id !== lastRun?.id) setLastRun(r);
            setTab('results');
            void afterPaint().then(() => { resultsMainRef.current?.focus(); });
          }}
          onClose={() => setShowBatch(false)}
        />
      )}
      {showExamples && <LazyDialog label="Example designs" className="modal-card example-design-dialog" onClose={() => setShowExamples(false)}>
        <ExampleDesignsDialog onClose={() => setShowExamples(false)} onOpen={file => {
          setShowExamples(false);
          designModalOpen.current = false;
          openChosenFile(file);
        }} /></LazyDialog>}
      {showRecent && <RecentDesignsDialog onClose={() => setShowRecent(false)} onOpen={file => {
        setShowRecent(false);
        designModalOpen.current = false;
        openChosenFile(file);
      }} />}
      <DesignConfirms tree={tree} lossDialog={lossDialog} setLossDialog={setLossDialog} saveLossy={(format, accepted) => { void saveLossy(format, accepted); }}
        lateOpen={lateOpen}
        preservedAutosave={confirmAutosaveReplacement ? {
          unreadable: sessionUnreadable(), action: autosaveReplacementAction, downloadError: autosaveDownloadError,
          onDownload: () => { void downloadAutosavedDesign(); },
          onContinue: () => answerAutosaveReplacement(true), onCancel: () => answerAutosaveReplacement(false),
        } : null}
        visibleQuestion={visibleDesignQuestion}
        unprotected={hasUnprotectedDesignWork() || flownSinceSave.current} confirmNew={confirmNew} setConfirmNew={setConfirmNew} replaceLoss={replaceLoss} startNewDesign={() => { void startNewDesign(); }}
        onSaveOrk={onSaveOrk} nozzleSaveTitle={saveTitle} pendingOpen={pendingOpen} setPendingOpen={setPendingOpen}
        prepareOpenOrk={file => {
          const outgoing = openRevision();
          const generation = documentGeneration.current;
          return async () => {
            if (file !== 'other-tab') return onOpenOrk(file, outgoing);
            if (generation !== documentGeneration.current) return;
            const current = openRevision();
            if ((current.mark !== outgoing.mark && current.mark !== savedMark.current) || current.flights !== outgoing.flights
              || (current.tree !== outgoing.tree && current.tree !== committedDesign.current.tree) || hasQueuedMotorEdit()) {
              setFileNote('This design changed while saving. Choose Load the other tab’s design again to replace it.', 'warn');
            } else reloadOtherTab();
          };
        }}
        shareOffer={shareOffer} setShareOffer={setShareOffer}
        cancelShareOffer={() => {
          if (shareOffer && autosaveConsent.current === linkOpenIds.current.get(shareOffer)) autosaveConsent.current = null;
          setShareOffer(null);
        }}
        applyImported={async imported => {
          designModalOpen.current = false;
          await applyImported(imported, autosavePausedRef.current ? linkOpenIds.current.get(imported) : undefined);
        }}
        shroudPrompt={shroudPrompt} setShroudPrompt={setShroudPrompt} hasOpenMotorQuestion={openMotorQuestion !== null}
        onConvertShrouds={() => {
          if (!shroudPrompt) return;
          const res = convertShrouds(tree, shroudPrompt.map((s) => s.id), prefs.units);
          commitTreeStep(res.tree);
          setFileNote(res.notes.join('\n'));
          setShroudPrompt(null);
        }}>
      {openMotorQuestion && (
        <OpenMotorDialog key={openMotorQuestion.openId} identities={openMotorQuestion.identities}
          onLater={() => setOpenMotorQuestion(null)}
          onApply={async choices => {
            const { identities, generation, stagingImport } = openMotorQuestion;
            const next = await applyOpenMotorChoices({ tree, mountMotors, savedConfigs, unmatchedRefs },
              activeConfigId, identities, choices, undefined, prefs.units, stagingImport);
            if (documentGeneration.current !== generation) return;
            // The chosen motor and its back-out are one undo step (audit 2026-10-11, S2-2).
            const chosenTree = refreshOpenMotorFileIds(treeRef.current, next, activeConfigId, identities);
            const spent = reconcileAllIncludedMotors(chosenTree, attachedSet(next.mountMotors), statedWeightText);
            const fitNotes: ImportNote[] = motorFitWarnings(spent.tree, Object.entries(next.mountMotors), prefs.units)
              .map(w => ({ kind: 'I12.motor-fit', tier: 'caution', text: w.message }));
            const answered = new Map<string | null, Set<string>>();
            for (const { locations } of identities) for (const { configId, mountId } of locations) {
              let mounts = answered.get(configId);
              if (!mounts) answered.set(configId, mounts = new Set());
              mounts.add(mountId);
            }
            const configs = new Map<string, MotorAnswerConfigChanges>();
            for (const config of next.savedConfigs) {
              const before = savedConfigs.find(row => row.id === config.id);
              if (!before) continue;
              const changes = changedAnswerMounts(before.motors, config.motors, before.unmatchedRefs, config.unmatchedRefs, answered.get(config.id));
              const nozzleIds = changedMotorEntries(before.nozzles, config.nozzles);
              const stagingNotesChanged = config.stageMassNotes !== before.stageMassNotes
                || config.stageMassNoteKinds !== before.stageMassNoteKinds;
              if (changes.mountIds.length || changes.ignitionIds.length || nozzleIds.length || stagingNotesChanged) {
                configs.set(config.id, { ...changes, nozzleIds, stagingNotesChanged });
              }
            }
            const answerRevision: MotorHistoryRevision = { answer: {
              previous: motorAnswerRevision.current, configId: activeConfigId, configs,
              ...changedAnswerMounts(mountMotors, next.mountMotors, unmatchedRefs, next.unmatchedRefs, answered.get(activeConfigId)),
            } };
            commitOpenMotorChoices(next, {
              commitStep: () => {
                commitTreeStep(spent.tree);
                motorAnswerRevision.current = answerRevision;
                // RockSim can also revise the saved configuration's flight layer.
                if (next.savedConfigs.some((c, i) => c.ignitions !== savedConfigs[i]?.ignitions)) layerRevision.current = {};
              },
              setMountMotors, setSavedConfigs, setUnmatchedRefs,
            });
            setOpenMotorQuestion(null);
            setFileNoteState(prev => {
              const { motorNotes, stagingNotes: staging } = next;
              if (!prev && !fitNotes.length && !staging?.lines.length && !motorNotes.added.length) return null;
              // @atestani TRF #162, Eric 2026-10-06: edit the CURRENT notice,
              // preserving embedded-EX/storage lines and literal dollars in names.
              // Its group loses the same lines and gains the reconcile's, each
              // keeping its tier (D7 §4).
              const original = prev ? groupOf(prev) : { lines: [] };
              const stagingTexts = new Set(staging?.previousNotes);
              const retired = (line: ImportNote) => line.pluggedMotor !== undefined || stagingTexts.has(line.text)
                || ((isMotorOpenCaution(line.kind) || isFileDelayNote(line.kind)) && motorNotes.removed.has(line.text));
              const provisional = original.lines.filter(retired);
              const confirmed = [...motorNotes.added, ...(staging?.lines ?? []),
                ...provisional.filter(line => line.pluggedMotor && !stagingTexts.has(line.text))]
                .map(line => bindPluggedMotorNote(line, next.mountMotors));
              const lines = [...original.lines.filter(line => line.kind !== 'I12.motor-fit' && !retired(line)), ...confirmed, ...fitNotes,
                ...tierLines(spent.notes, noteFlags(spent.notes))];
              const note = withFileNoteGroup(prev, { ...original, lines });
              return provisional.length || confirmed.length
                ? { ...note, motorAnswer: { revision: answerRevision, provisional, confirmed } } : note;
            });
          }} />
      )}
      </DesignConfirms>
      <div className="workspace">
        <WorkspaceBar>
        {/* Always-visible vitals, styled as an instrument readout: the
            tweak-and-refly loop never needs a tab switch to check stability/
            mass or start a flight. The Fly screen is the one exception — it
            IS these numbers, phone-sized, so the strip would be a duplicate. */}
        {tab !== 'fly' && (
        <div className="vitals-strip">
          <span className="vitals-item vitals-item-name" title="Rocket name — edit it in the Design workspace">
            <span className="vitals-label">Rocket</span>
            <span className="vitals-value">{rocketDisplayName(tree.name)}</span>
          </span>
          {built ? (
            <>
              <span className="vitals-item vitals-item-stability"
                title={`Static stability margin. ✓ = ${personalStabilityBand ? `your ${stabilityBand} band (default ${DEFAULT_SAFETY_LIMITS.minStaticMargin}–${DEFAULT_SAFETY_LIMITS.maxStaticMargin} cal)` : stabilityBand}, △ = short-rocket caution or over-stable, ⚠ = below the stability floor. Calibers or % of length: Preferences → Display.`}>
                <span className="vitals-label">Stability</span>
                {(() => {
                  // A design with no aerodynamic normal force has no margin to
                  // show — see hasAerodynamicForce. Passing null gives the
                  // neutral glyph rather than a green tick.
                  const hasAero = completeLoadout && hasAerodynamicForce(built.info);
                  const hasCg = hasLoadedCg(built.info);
                  const { glyph, cls, label, short } = stabilityGlyphClass(
                    hasAero && hasCg ? shownStability(built.info) : null, built.info.stabilityFloorCal, safety);
                  return (
                    <span className={`vitals-value ${cls}`}>
                      <span aria-hidden="true">{glyph}</span><span className={short ? undefined : 'sr-only'}>{label}{short ? ' ' : `; ${personalStabilityBand ? 'your ' : ''}stable band ${stabilityBand}. `}</span> {hasAero && hasCg
                        ? formatStability(built.info, prefs.stabilityUnit)
                        : completeLoadout ? (hasCg ? 'no lift yet' : 'unavailable — no center of gravity') : 'unavailable — motor omitted from build'}
                    </span>
                  );
                })()}
              </span>
              <span className="vitals-item vitals-item-mass" title="Mass, loaded (with motors, and any hardware the weighed pad mass carries)">
                <span className="vitals-label">Mass</span>
                <span className="vitals-value">
                  {recoveryLoadoutIssue ? `unavailable — ${recoveryLoadoutIssue}`
                    : <>{fmtSi('mass', prefs.units.mass, built.info.mass)}&nbsp;<UnitChip quantity="mass" /></>}
                </span>
              </span>
              {/* RECOVERY WEIGHT, right of the pad weight and on every
                  workspace the strip shows — which includes Motors & Configuration,
                  where the motor gets chosen and therefore where the mass
                  under the chute changes. It is deliberately shown even with
                  no motor loaded, saying "load a motor", because a readout
                  that only appears once you already know to look for it is a
                  readout nobody finds. See services/recoveryMass.ts. */}
              <span className="vitals-item" title={recoveryMassTitle(recovery)}>
                <span className="vitals-label">Recovery</span>
                <span className="vitals-value">
                  {recovery.state === 'ok'
                    ? <>{fmtSi('mass', prefs.units.mass, recovery.mass)}&nbsp;<UnitChip quantity="mass" />{recovery.estimate && ' · estimate'}</>
                    : (
                      <span className="vitals-none">
                        {recovery.state === 'no-motor' ? 'load a motor' : unresolvedLoadout ?? 'n/a'}
                      </span>
                    )}
                </span>
              </span>
            </>
          ) : buildError && (
            <span className="vitals-item vitals-item-build" title={buildError}>
              <span className="vitals-label">Build</span>
              <span className="vitals-value stability-bad">⚠ error</span>
            </span>
          )}
          <span className="vitals-item vitals-item-flight" title={flightItem.title}>
            <span className="vitals-label">Flight</span>
            <span className="vitals-value vitals-motor">
              {flightItem.name !== null && <>
                <span className="vitals-flight-name">{flightItem.name}</span>
                <span className="vitals-flight-sep">{' · '}</span>
              </>}
              <span className="vitals-motor-label">
                {primaryLabel ?? <span className="vitals-none">{primaryMountId && refusedMountIds.includes(primaryMountId) ? 'Motor omitted from build' : flightItem.name !== null ? 'no motor' : 'none'}</span>}
              </span>
              {primaryLabel && assignedCopies > 1 && <span className="vitals-motor-count">{` +${assignedCopies - 1}`}</span>}
              {assigned.length > 0 && (
                // One click from ANY tab: strip every loaded motor so the
                // rocket can be viewed/weighed clean (2026-08-05 chat). A
                // labeled button — the bare ⏏ glyph was undiscoverable
                // (batch 08-21c).
                <button className="file-btn vitals-unload"
                  title="Unload all motors — view and weigh the rocket clean (empty mass, no motor silhouettes). Reload any time from Motors & Configuration."
                  onClick={event => {
                    handoffFocus(event.currentTarget, motorWorkspaceButton.current);
                    clearConfig();
                  }}>⏏ Unload</button>
              )}
            </span>
          </span>
          {/* The model, switchable from every workspace that shows the strip.
              It used to be a read-only chip that appeared ONLY when supersonic
              was active, so the model most people fly was never named — and
              changing it meant a trip into Preferences.

              This switch is SESSION-SCOPED and does not write the preference
              (the owner, 2026-08-26): an experiment must not quietly become
              next session's default. Preferences remains the durable setting,
              and choosing there clears this override. */}
          <span className="vitals-item vitals-item-aero"
            title="Which aerodynamics model computes stability, drag and flights. Changing it here applies for this session only — Preferences → Aerodynamics is the setting that persists.">
            <span className="vitals-label">Aero</span>
            <span className="vitals-value">
              <CompactAeroMarker choice={aeroOverride ?? aeroChoiceOf(prefs)} preference={aeroChoiceOf(prefs)}
                autoSupersonic={effectiveSupersonic && aeroMode === 'auto'} />
              <select className="vitals-aero-select"
                aria-label="Aerodynamics model (this session)"
                value={aeroOverride ?? aeroChoiceOf(prefs)}
                disabled={simulating}
                onChange={(e) => setAeroOverride(e.target.value as AeroChoice)}>
                {(['kbf', 'eb', 'auto', 'supersonic', 'hybrid'] as const).map((c) => (
                  <option key={c} value={c}>{AERO_NAME[c]}</option>
                ))}
              </select>
              {effectiveSupersonic && aeroMode === 'auto' && (
                // Auto has upgraded itself on this design — worth saying,
                // because the select still reads "Auto".
                <span className="vitals-aero" role="img" aria-label="Auto aero is using the supersonic model" title="Auto aero selected the supersonic model. Stability, drag analysis and flights use that model.">
                  {' '}M+
                </span>
              )}
              {aeroOverride && aeroOverride !== aeroChoiceOf(prefs) && (
                <button className="vitals-aero-revert" title={`Session override — Preferences is set to ${AERO_NAME[aeroChoiceOf(prefs)]}. Click to go back to it.`}
                  aria-label={`Clear the session aero override and use ${AERO_NAME[aeroChoiceOf(prefs)]}`}
                  onClick={event => {
                    const parent = event.currentTarget.parentElement;
                    handoffFocusAfterCommit(event.currentTarget, () => setAeroOverride(null),
                      () => parent?.querySelector<HTMLSelectElement>('select:not(:disabled)') ?? motorWorkspaceButton.current);
                  }}>↺</button>
              )}
            </span>
          </span>
          {lastApogee !== null && (
            <span className={`vitals-item vitals-item-apogee${apogeeStaleWhy ? ' vitals-item-stale' : ''}`}
              title={apogeeStaleWhy ?? apogeeLabel}>
              <span className="vitals-label">{apogeeName}</span>
              <span className="vitals-value">
                {fmtSi('altitude', prefs.units.altitude, lastApogee)}&nbsp;<UnitChip quantity="altitude" />
                {/* A model switch no longer throws the flight away — so the
                    number has to say when it belongs to a different model,
                    rather than being silently re-labelled under the new one. */}
                {apogeeStaleWhy && (
                  <>
                    {/* "previous flight" in words beside the number (D7 §5, R04);
                        the sr-only sentence below carries the same fact. */}
                    <span className="vitals-stale" aria-hidden="true"> ⚠ {designMatchUnknown ? 'design match unknown' : 'previous flight'}</span>
                    <span className="sr-only">{` — warning: ${apogeeStaleWhy}`}</span>
                    <span className="sr-only vitals-compact-launch-help"> Launch is under Details in the compact summary, or on the phone Fly screen.</span>
                  </>
                )}
              </span>
            </span>
          )}
          <button
            aria-describedby={launchOverrideSummary ? 'launch-override-vitals' : undefined}
            className="launch-btn vitals-launch"
            data-tour="launch"
            onClick={onLaunch}
            disabled={!launchReady}
            title={launchPendingLabel?.motor ? `${launchPendingLabel.motor} ${launchPendingLabel.reason}`
              // The pending reason first, as Fly and Launch Conditions show it; a
              // stored refusal follows (review of the W3C merge).
              : [launchPendingLabel?.reason, noteText(launchMotorRefusal ?? '')].filter(Boolean).join(' ')
                || (!primaryMountId ? 'Assign a motor first (Motors & Configuration workspace)' : 'Simulate the flight')}
          >
            {simulating ? 'Simulating…' : launchPendingLabel?.motor ?? <><Icon name="rocket" size={15} /> Launch</>}
          </button>
          <LaunchOverrideWarning id="launch-override-vitals" summary={launchOverrideSummary}
            onShow={showFlightOverride} compact />
        </div>
        )}

        {/* A NAV with aria-current, not a tablist (audit 2026-09-22) — the
            same call DragPanel made for its toggles on 2026-09-08. A tablist
            promises tabpanels, aria-controls, one tab stop and arrow keys, and
            this had none of them: NVDA announced "tab 1 of 3" (Fly is hidden on
            a desktop) and Right Arrow then did nothing on the main navigation.
            The workspaces are whole
            pages — each has its own <main> — so "current page" is what these
            buttons really are, and Tab reaches every one of them. */}
        <nav ref={workspaceTabs} className="workspace-tabs" aria-label="Workspace">
          <button aria-current={tab === 'fly' ? 'page' : undefined}
            className={`tab-fly${tab === 'fly' ? ' active' : ''}`} onClick={() => setTab('fly')}>
            <Icon name="flame" size={13} /> Fly
          </button>
          <button aria-current={tab === 'design' ? 'page' : undefined}
            className={tab === 'design' ? 'active' : ''} onClick={() => setTab('design')}>
            <Icon name="wrench" size={13} /> Design
          </button>
          <button ref={motorWorkspaceButton} aria-current={tab === 'motors' ? 'page' : undefined} data-tour="motors-tab"
            className={tab === 'motors' ? 'active' : ''} onClick={() => setTab('motors')}>
            <Icon name="flame" size={13} /> Motors &amp; Configuration
          </button>
          <button aria-current={tab === 'results' ? 'page' : undefined}
            className={tab === 'results' ? 'active' : ''} onClick={() => setTab('results')}>
            <Icon name="chart" size={13} /> Results
          </button>
        </nav>
        </WorkspaceBar>

        {built && completeLoadout && unresolvedLoadout && <Note as="p" tier="caution">
          Live CG and stability use only the installed motors ({unresolvedLoadout}). With all assigned motors, the rocket can have more mass and less stability margin.
        </Note>}

        {sessionNote && (
          <p className={`session-note${sessionNoteFading ? ' fading' : ''}`}>{sessionNote}</p>
        )}

        {tab === 'fly' && (
          <FlyScreen
            configurationLoading={configurationLoading}
            configs={liveConfigs} activeConfigId={activeConfigId}
            // THE shared test (flightState.isWorkingSettings), the one the tab's
            // chooser and the strip read, unresolved motor references included —
            // so None can be chosen here exactly as on the tab (review of b9-int).
            hasWorkingSettings={flightWorking}
            onApplyConfig={applyConfig} onClearConfig={clearConfig}
            overrideSummary={launchOverrideSummary} onShowOverride={showFlightOverride}
            tree={tree}
            recoveryDeployments={activeOverrides.deployments}
            info={built?.info ?? null}
            completeLoadout={completeLoadout}
            run={lastRun}
            warningAck={lastRunWarningAck}
            previousFlight={previousFlight}
            motorLabel={primaryMountId && refusedMountIds.includes(primaryMountId) ? 'Motor omitted from build' : primaryLabel
              ? `${primaryLabel}${assignedCopies > 1 ? ` +${assignedCopies - 1}` : ''}`
              : null}
            motorTitle={flightItem.title}
            launch={launch}
            onLaunchChange={editLaunch}
            onLaunch={onLaunch}
            // A held Show charts re-flight is a launch in progress too (W3D merge review).
            simulating={launchInProgress}
            recovery={recovery}
            unresolvedLoadout={unresolvedLoadout}
            canLaunch={canLaunch} launchPendingLabel={launchPendingLabel}
            onChangeMotor={() => { setFlyMountTarget(primaryMountId ?? mounts[0]?.id ?? null); setTab('motors'); }}
            onCompare={() => setShowBatch(true)}
            canCompare={!!built && mounts.length > 0 && !isStaged}
            thrustWarnings={flyThrustWarnings}
            staleModel={modelMatch === false && lastRun
              ? aeroModelLabel(lastRun.aeroModel, lastRun.rogersKbf) : null}
            // The same provenance the vitals strip's ⚠ and the Results note
            // read — this screen replaces the strip on a phone.
            changedSince={changedSince === null ? null : changedSinceNonModel}
            onGetWeather={() => setShowWeather('get')}
            weather={weather}
          />
        )}

        {tab === 'design' && (
        <div className="design-layout">
        <aside>
          <div className="panel" data-tour="tree">
            <div className="panel-head">
              <h2 style={{ flex: 1 }}>Components</h2>
              <button
                className="file-btn"
                title="Clear all components and start from scratch"
                onClick={() => {
                  // Same test as Open: a design that is already on disk (or a
                  // starter rocket nobody has touched) has nothing to lose, and
                  // a confirmation that always fires is one people learn to
                  // click through - which is how the one that MATTERS gets
                  // dismissed.
                  if (refuseDesignDoor('New')) return;
                  if (hasUnprotectedDesignWork()) setConfirmNew(true);
                  else void startNewDesign();
                }}
              >
                ✕ New
              </button>
              <button
                className="file-btn"
                title="Scale the whole design by one factor - every length, diameter and position (Ctrl+Z undoes it in one step)"
                onClick={() => setShowScale(true)}
              >
                ⤢ Scale…
              </button>
              <button className="file-btn" data-history-button="undo" onClick={event => runHistoryButton(event.currentTarget, 'undo')} disabled={!canUndo}
                title="Undo the last design-tree change or a motor's thrust-curve choice (Ctrl+Z). Undoing past an answer to the open-file motor question restores the motors it replaced. Undoing a motor pick that corrected a stated launch weight restores that motor and weight together.">↩ Undo</button>
              <button className="file-btn" data-history-button="redo" onClick={event => runHistoryButton(event.currentTarget, 'redo')} disabled={!canRedo}
                title="Redo (Ctrl+Shift+Z or Ctrl+Y)">↪ Redo</button>
            </div>
            <div className="field" style={{ marginBottom: 8 }}>
              {/* Wired (audit 2026-09-22): the label reached nothing, so the box
                  announced as "edit, <the design's name>", or "edit, blank". */}
              <label htmlFor="rocket-name">Rocket name</label>
              <input id="rocket-name" value={tree.name ?? ''} onChange={(e) => setTree({ ...tree, name: e.target.value })} />
            </div>
            <DesignNotesPanel tree={tree} onChange={setTree} onAddRevision={commitTreeStep} draftStore={revisionDraft} />
            <ComponentTree
              hiddenIds={hiddenPartIds}
              onToggleVisibility={id => setHiddenPartIds(ids => togglePartVisibility(tree, ids, id))}
              onShowAll={() => setHiddenPartIds(new Set())}
              treeElementRef={treeElementRef}
              tree={tree}
              selectedId={selectedId}
              onSelect={setSelectedId}
              onMove={(id, dir) => {
                const next = moveNode(tree, id, dir);
                if (next !== tree) commitTreeStep(next);
              }}
              onDelete={(id) => {
                // Never delete the last stage — an empty top level breaks the
                // "components are always stage nodes" invariant until reload.
                const stageList = stages(tree);
                if (stageList.length === 1 && stageList[0]!.id === id) return;
                commitTreeStep(removeNode(tree, id));
                if (selectedId === id) setSelectedId(null);
              }}
              onDuplicate={(id) => {
                const { tree: next, newId } = duplicateNode(tree, id);
                commitTreeStep(next);
                if (newId && findNode(treeRef.current, newId)) setSelectedId(newId);
              }}
              clipboard={clipboard?.node ?? null}
              onCopy={(id) => {
                const n = findNode(tree, id);
                if (n) setClipboard({ node: n, cut: false });
              }}
              onCut={(id) => {
                const n = findNode(tree, id);
                if (!n) return;
                commitTreeStep(removeNode(tree, id));
                setClipboard({ node: n, cut: !findNode(treeRef.current, id) });
                if (selectedId === id) setSelectedId(null);
              }}
              onPaste={(parentId) => {
                if (!clipboard) return;
                const { tree: next, newId } = pasteSubtree(tree, parentId, clipboard.node, clipboard.cut);
                commitTreeStep(next);
                if (findNode(treeRef.current, newId)) {
                  setSelectedId(newId);
                  if (clipboard.cut) setClipboard({ ...clipboard, cut: false });
                }
              }}
              onAdd={(parentId, type: ComponentType) => {
                // services/addComponent.ts: inherited diameter and material,
                // interleaved fin sets, and a new rail button as an auto-placed
                // pair — ONE tree write, so one Ctrl+Z removes the new part.
                // A rail button's pair is placed on the design it lands in,
                // built exactly as the build memo builds it (same motors,
                // weighing and model flags), so its CG is the one the panel's
                // Auto-place reads. Release its measurement handles without
                // resetting the kernel, which could invalidate a flown handle.
                const measurements: OrkRocket[] = [];
                const measure = (t: RocketTree) => {
                  const b = buildDesign(designBuildInputOf({
                    tree: withFlownNozzles(resolveFlightState(t, [], null, activeOverrides, mountMotors).tree,
                      stageMotors(t, assigned, refusedMountIds), publishedExit).tree, assigned, effectiveKbf, effectiveSupersonic, hybrid: effectiveHybrid,
                    measuredDryMassKg: measured.massKg, primaryMountId, currentSetKey,
                  }), { reset: () => {}, build: engine => {
                    const rocket = KERNEL_HANDLES.build(engine);
                    measurements.push(rocket);
                    return rocket;
                  } });
                  if ('error' in b || b.motorFailures.length > 0 || !hasLoadedCg(b.info)) return null;
                  return {
                    rocketLength: b.info.length,
                    cg: b.info.cg,
                    stationOf: (id: string) => {
                      try { return b.rocket.componentInfo(id).positionX; } catch { return undefined; }
                    },
                  };
                };
                try {
                  const { tree: next, node } = addNewComponent(tree, parentId, type, unresolvedLoadout ? null : measure);
                  commitTreeStep(next);
                  if (findNode(treeRef.current, node.id!)) setSelectedId(node.id!);
                } finally {
                  for (const rocket of measurements) rocket.release();
                }
              }}
              onAddStage={() => {
                const { tree: next, newId } = addStage(tree);
                commitTreeStep(next);
                if (findNode(treeRef.current, newId)) setSelectedId(newId);
              }}
            />
          </div>
          {/* Under the tree, because it is a build-time task rather than a
              design-time one: you come back to it with a scale in your hand. */}
          {built && bare && (
            <MeasuredMassBox
              bareMassKg={bare.massKg}
              bareCgM={bare.cgM}
              rocketLengthM={built.info.length}
              hasAllowance={!!allowanceNode}
              measured={measured}
              onChange={setMeasured}
              onApply={applyAllowance}
              onRemove={() => {
                if (!allowanceNode?.id) return;
                commitTreeStep(removeNode(tree, allowanceNode.id));
                if (selectedId === allowanceNode.id) setSelectedId(null);
              }}
              blockedBy={allowanceBlocker ? { name: nameOr(allowanceBlocker, 'Stage'),
                kind: allowanceBlocker['overrideSubcomponentsMass'] === true && numOpt(allowanceBlocker, 'overrideMass') !== undefined ? 'mass' : 'cg' } : null}
              onPinStage={allowanceBlocker && canPinBlocker ? pinBlockerToMeasured : undefined}
            />
          )}
        </aside>

        <main tabIndex={-1}>
          {/* S1 (batch 08-21c): the canvas IS the center column now — it
              flexes to the viewport, the stat grid lives in a drawer overlay,
              and the five constants float in a chip on the canvas sky. */}
          <div className="panel hero-panel">
            <div className="panel-head">
              <h2 style={{ flex: 1 }}>Rocket</h2>
              {view === '2d' && (
                <button className={`file-btn${vert2d ? ' hc-on' : ''}`} aria-pressed={vert2d}
                  title="Rotate the drawing 90° — nose up, the way it sits on the pad (viewing mode: drag and zoom pause while rotated)"
                  onClick={() => setVert2d((v) => !v)}>⟳ 90°</button>
              )}
              {/* Toggle buttons in a named group, not tabs — see the workspace
                  nav above and DragPanel's CP toggle (audit 2026-09-22). */}
              <div className="view-toggle" role="group" aria-label="Drawing view">
                <button className={view === '2d' ? 'active' : ''}
                  aria-pressed={view === '2d'} onClick={() => setView('2d')}>2D</button>
                <button ref={view3DButton} className={view === '3d' ? 'active' : ''}
                  aria-pressed={view === '3d'} onClick={() => setView('3d')}>3D</button>
                <button className={view === 'aft' ? 'active' : ''}
                  title="Looking at the rocket from behind — clusters, pods and fin counts as they really sit"
                  aria-pressed={view === 'aft'} onClick={() => setView('aft')}>Aft</button>
              </div>
            </div>
            {/* data-vert raises the stage's height cap in ⟳90° mode ONLY:
                there the container's height is the rocket's length axis, so
                height buys drawing rather than empty sky (styles.css). It is
                gated on view === '2d' as well, because vert2d persists while
                the user is on 3D/Aft — where the taller cap would just be
                letterbox. */}
            <div className="rocket-stage hero-stage" data-tour="canvas"
              data-view={view}
              ref={hero.stageRef}
              data-vert={view === '2d' && vert2d ? 'on' : undefined}
              // Fit-to-content sizing for a horizontal 2D drawing only — 3D and
              // Aft have no natural height (hooks/useHeroDrawer.ts heroStageStyle).
              style={view === '2d' && !vert2d ? hero.stageStyle : undefined}>
              {/* .hero-view owns fill-and-center: the drawing must never size
                  its own container (see the styles.css note on the feedback
                  loop), and the schematic wrap carries inline positioning of
                  its own, so the absolute box has to be ours. */}
              <div className="hero-view" style={hero.clearance ? { bottom: hero.clearance } : undefined}>
                {view === '2d'
                  ? (
                    <TreeSchematic
                      hiddenIds={hiddenPartIds}
                      tree={tree}
                      info={built?.info ?? null}
                      completeLoadout={completeLoadout}
                      motors={motorDims}
                      onPatchNode={commitSchematicPosition}
                      selectedId={selectedId}
                      onSelect={(id) => setSelectedId(id)}
                      exportData={viewExportData}
                      beginExportFeedback={() => beginHeroExportFeedback('2d')}
                      vertical={vert2d}
                      fillHeight
                      onNaturalHeight={hero.setNatural}
                      // Spend the chip's headroom above the rocket instead of
                      // letting centring split it in half. Only in horizontal
                      // 2D: ⟳90° draws the rocket along the height axis, where
                      // there is no "above" to reserve.
                      topReserve={vert2d ? 0 : HERO_CHIP_RESERVE}
                      roll={viewRoll}
                      onRoll={setViewRoll}
                    />
                  )
                  : view === '3d'
                  ? (
                    // Boundary OUTSIDE the Suspense on purpose: that is what
                    // makes a lazy chunk that fails to DOWNLOAD land here too.
                    <View3DBoundary opener={view3DButton} onBack={() => setView('2d')}>
                      <Suspense fallback={<div className="hero-loading">Loading 3D view…</div>}>
                        <Rocket3D tree={tree} hiddenIds={hiddenPartIds} info={built?.info ?? null} motors={motorDims} exportData={viewExportData}
                          beginExportFeedback={() => beginHeroExportFeedback('3d')} />
                      </Suspense>
                    </View3DBoundary>
                  )
                  : <AftView tree={tree} hiddenIds={hiddenPartIds} motors={motorDims} roll={viewRoll} onRoll={setViewRoll} />}
              </div>
              {built && completeLoadout && <StatsChip info={built.info} drawerOpen={hero.open} tight={hero.tight} unresolvedLoadout={unresolvedLoadout} />}
              {/* THE DRAWER IS AN OVERLAY ONLY WHERE IT CAN AFFORD TO BE
                  (2026-09-21). At >= 981px the stage has a height and the
                  drawing is lifted clear of the drawer; below that the stage
                  has no height at all, the inline lift is inert, and the
                  drawer simply painted over the rocket. There it renders as a
                  BLOCK under the canvas instead — a sibling of the stage, so
                  it is outside the stage's border and drafting-grid sky
                  rather than a white card floating on it. Same element, same
                  state, same buttons; only where it sits changes. */}
              {built && (hero.open
                ? (hero.wide ? statsDrawerNode : null)
                : (
                  // aria-expanded on both halves of the drawer's disclosure
                  // (audit 2026-09-22): this one only shows while it is shut,
                  // and a press hands focus across — see useHeroDrawer.
                  <button className="file-btn stats-drawer-chip" aria-expanded={false} ref={hero.focusRef('chip')}
                    onClick={() => hero.setByUser(true)}
                    title="Every design stat, with unit switches">▤ All stats</button>
                ))}
              {mountSizes.length > 0 && (
                <div className="mount-sizes hero-mounts" title="Motor mount inner diameter — the nominal motor size each mount accepts">
                  <span className="mount-sizes-label">
                    Motor mount{mountSizes.length > 1 ? 's' : ''}:
                  </span>
                  {mountSizes.map((s) => (
                    <span key={s.id} className="mount-size-chip">
                      {isStaged ? `${s.stage} · ` : ''}⌀&nbsp;{s.size}&nbsp;mm{s.count > 1 ? ` ×${s.count}` : ''}
                    </span>
                  ))}
                </div>
              )}
            </div>
            {built && <ConfigStabilityRange input={stabilityRangeInput} />}
            {built && hero.open && !hero.wide && statsDrawerNode}
            {(() => {
              // Rail-line findings are a mechanical fit problem on the pad, not an
              // aerodynamic footnote or a failed flight (D7 §5, R08): their own
              // block, each with the parts it names one click away, where the
              // rail button's snap controls are. The same sentences buildDesign
              // appended, matched by identity, so nothing is said twice.
              const { railFindings, rest } = designWarningGroups;
              // One ALWAYS-MOUNTED live region per tier and one for rail fit,
              // each holding its note as a conditional child (audit 2026-09-22):
              // a region inserted with its text already in place is announced
              // unreliably. Mounted while the design fails to build too, empty,
              // so the notes after a fixed edit land in the same regions. With
              // no notes, #design-notes and its regions are empty blocks that
              // take no space. Danger and
              // caution interrupt; information and rail fit, which change no
              // flight number, are polite (owner ruling, row 113 (a)).
              return <NotesBlock surface="design" controls={warningAck} notes={[
                ...rest.map(note => ({
                  ...note, kind: 'warning' as const, high: false, tier: staticWarningTier(note.text),
                  label: formatWarningText(note.text, prefs.units), content: <StaticWarning text={note.text} />,
                })),
                ...railFindings.map(({ type, text, parts }) => ({
                  kind: 'warning' as const, type, tier: 'information' as const, high: false, text, label: text, railFit: true,
                  content: <>{text}{' '}{parts.filter(p => p.id).map(p => (
                    <button key={p.id} type="button" className="finish-all-btn"
                      onClick={() => setSelectedId(p.id)}>Select “{noteField(p.name)}”</button>
                  ))}</>,
                })),
              ]} />;
            })()}
            <PreflightAudit result={designAudit} onSelectPart={(id, target) => {
              setSelectedId(id);
              if (target === 'mass-note') setPreflightMassTarget(id);
            }} />
          </div>
          {/* Drag analysis is a property of the geometry, so it sits under the
              rocket on Design (CFG-SPEC B2, ruling D5), collapsed until asked
              for; its open state lasts the session (the sweep costs ~3 aero
              solves per Mach step, so it never opens itself on a reload). */}
          {built && (completeLoadout ? (
            <PanelBoundary what="The drag chart" resetKey={built}>
              <DragPanel rocket={built.rocket} supersonicModel={effectiveSupersonic || aeroMode === 'hybrid'} hybridModel={aeroMode === 'hybrid'}
                effectiveKbf={effectiveKbf}
                multiStage={nozzleStages(flownTree).length > 1}
                multipleMotors={assignedCopies > 1}
                aeroLabel={currentModelLabel({ aeroMode, effectiveKbf, autoSupersonic })}
                designName={tree.name} fileMachAlt={fileMachAlt} unresolvedLoadout={unresolvedLoadout}
                open={dragOpen} onOpenChange={setDragOpen} />
            </PanelBoundary>
          ) : <Note tier="caution" as="p">Drag analysis unavailable: a motor was omitted from the build.
            Complete-loadout CG and stability cannot be established.</Note>)}
        </main>

        <aside className="design-props">
          {selectedNode ? (
            <PropertyPanel
              // Keyed by the component, so nothing the panel holds for one part
              // — an in-progress field, the export note, a slider's frozen drag
              // range — is inherited by the next one selected (audit
              // 2026-09-22: tube A's mass-override draft once committed onto
              // tube B through this very element).
              key={selectedNode.id}
              tree={tree}
              node={selectedNode}
              jigClearanceDrafts={jigClearanceDrafts}
              // Deployment, separation and nozzle exit are read-only here;
              // their one editor is on Motors & Configuration (ruling D2a).
              flight={{
                overrides: activeOverrides, configLabel: overrideConfigLabel, detached: detachedOwnsOverrides,
                onOpenPart: (id) => showOnConfigTab(id, selectedNode.type === 'parachute' || selectedNode.type === 'streamer' ? 'recovery' : 'separation'),
                onOpenNozzle: (id) => showOnConfigTab(id, 'nozzle'),
                nozzleEditable: nozzleEditableIds,
              }}
              info={selectedInfo}
              massWithChildrenKg={selectedMassWithChildren}
              rocketInfo={built?.info ?? null}
              completeLoadout={completeLoadout}
              unresolvedLoadout={unresolvedLoadout}
              onPatch={(patch) => setTree(updateNode(tree, selectedNode.id!, patch))}
              numericEdit={{ ...numericTreeEdit, onEditRollback: rollbackDesignNumber }}
              onNumericEditBefore={keys => designEditBefore(selectedNode.id!, keys)}
              onNumericPatch={(patch, editing, discrete) => patchDesignNumber(selectedNode.id!, patch, editing, discrete)}
              onCommitPatch={(patch) => commitTreeStep(updateNode(tree, selectedNode.id!, patch))}
              onPatchAll={(patch) => {
                const notes: string[] = [];
                commitTreeStep(updateAllNodes(tree, patch, notes));
                if (notes.length) setFileNote(notes.join('\n'), 'warn', true, 'caution');
              }}
              onApplyFinish={(finish) => applySurfaceFinish(selectedNode.id!, finish)}
              onAutoAlignFins={(parentId) => {
                const res = autoAlignFinSets(tree, prefs.units, parentId);
                if (res.caution) {
                  setFileNote(res.caution, 'warn', true, 'caution');
                } else if (res.changes.length) {
                  commitTreeStep(res.tree);
                  setFileNote(res.changes.join('\n'));
                } else {
                  setFileNote('No fin rotation improved clearance. The fin sets stayed where they were.');
                }
              }}
            />
          ) : selectedId === '' ? (
            <div className="panel">
              <h2>Rocket</h2>
              <ScopedSurfaceFinish nodes={tree.components} onChange={(finish) => applySurfaceFinish(null, finish)} />
            </div>
          ) : (
            <div className="panel placeholder empty-state">
              <Icon name="wrench" size={22} />
              <p>Select a component in the tree to edit its properties here.</p>
            </div>
          )}
          {/* Recovery sizing lives in the RIGHT column, under the component
              properties, and NOT beside the tree where it shipped in v0.104:
              there it pushed the measured-mass box below the fold (owner,
              2026-09-04). It renders whether or not a component is selected,
              because it is a fact about the whole rocket, and it collapses to a
              one-line summary because this column is already the long one. */}
          <RecoverySizingPanel
            flownAtmosphere={flownAtmosphere}
            apogeeM={recoveryFlight?.maxAltitude}
            deployments={recoveryFlight?.deployments}
            boosterApogees={recoveryFlight?.branches}
            recovery={recovery}
            byStage={recoveryByStage}
            tree={flightTree}
            launch={launch}
            deviceMass={componentMass}
          />
        </aside>
        </div>
        )}

        {/* <main>, like every other workspace (audit 2026-09-22): landmark
            navigation found nothing on this tab. */}
        {tab === 'motors' && (
        <main className="motors-layout">
          <ConfigPanel deletionUnprotected={dirty || !!replaceLoss} configs={liveConfigs} tree={tree} motors={mountMotors} refusedMountIds={refusedMountIds} unmatchedRefs={unmatchedRefs} detachedOverrides={detachedOverrides}
            configurationLoading={configurationLoading}
            activeConfigId={activeConfigId} hasMotors={assigned.length > 0}
            onApply={applyConfig} onClear={clearConfig} onCreate={createConfig} onDuplicate={duplicateFlightConfig}
            onRename={renameFlightConfig} onDelete={deleteFlightConfig}
            onResetOverrides={() => commitActiveOverrides({ deployments: {}, separations: {}, ignitions: {} })} />
          <div className="panel motors-schematic">
            <h2>Rocket — motors drawn to scale</h2>
            <div className="rocket-stage" data-view="2d">
              <TreeSchematic
                hiddenIds={hiddenPartIds}
                tree={tree}
                info={built?.info ?? null}
                completeLoadout={completeLoadout}
                motors={motorDims}
                onPatchNode={commitSchematicPosition}
                maxHeight={300}
                selectedId={selectedId}
                onSelect={(id) => setSelectedId(id)}
                roll={viewRoll}
                onRoll={setViewRoll}
              />
            </div>
            {/* The end-on view, always. It went in as a cluster/pod inset
                (issue #13) and was gated on the design having one — but fin
                count, fin clocking and motor fit read from behind on any
                rocket, and the roll slider it shares with the side view gives
                it a job on a plain 3FNC too (owner, 2026-08-30). */}
            {(() => {
              return (
                <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', marginTop: 8 }}>
                  <div className="rocket-stage" style={{ flex: '0 1 300px' }}>
                    <AftView tree={tree} hiddenIds={hiddenPartIds} motors={motorDims} roll={viewRoll} onRoll={setViewRoll} />
                  </div>
                  <p className="comp-stats" style={{ margin: '4px 0', maxWidth: 260 }}>
                    {hasRadialLayout
                      ? `Aft view — the cluster / pod layout seen from behind, at the
                         current layout, rotation and spacing settings.`
                      : `Aft view — the rocket from behind: fin count and clocking as they
                         really sit, and the motor in its mount. The roll slider turns it
                         with the side view above.`}
                  </p>
                </div>
              );
            })()}
          </div>

          <div className="panel">
            <h2 ref={motorsHeading} tabIndex={-1}>Motors</h2>
            {mounts.length === 0 && (
              <p className="stability-bad" style={{ fontSize: 12 }}>
                No motor mount — add an inner tube, or check “Motor mount” on a body tube (minimum-diameter).
              </p>
            )}
            {stageList.map((st, stIdx) => {
              const stMounts = mounts.filter((m) => mountCardGeometry?.get(m.id!)?.stageIndex === stIdx);
              const stNozzles = stageNozzles[stIdx]!;
              // A stage with no mount still lists a nozzle value it carries, so
              // its one editor can clear it (CFG-SPEC A4).
              if (stMounts.length === 0 && stNozzles.length === 0) return null;
              const stName = nameOr(st, `Stage ${stIdx + 1}`);
              return (
                <div key={st.id}>
                  {isStaged && <div className="motor-stage-header">{stName}</div>}
                  <div className="field" style={{ marginBottom: 8 }}>
                    {/* The nozzle exit diameter, beside the motor it belongs to
                        (Eric, 2026-09-08b: he went looking for it here and it
                        was on the stage in the Property Panel). Still the SAME
                        stage field — this is a second view of it, not a second
                        value. Blank stays automatic, with the flown published
                        exit and its provenance shown below. */}
                    {stNozzles.map((nozzleStage) => {
                      const loadout = stageMotorLoadout.find((s) => s.stageId === nozzleStage.id);
                      const nozzleStageName = nameOr(nozzleStage, nozzleStage.type === 'parallelstage' ? 'Strap-on' : stName);
                      return <div key={nozzleStage.id}
                        onFocus={() => holdNozzle(nozzleStage.id!, true)}
                        onBlur={(e) => {
                          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) holdNozzle(nozzleStage.id!, false);
                        }}>
                        {nozzleStage.type === 'parallelstage' && <div className="motor-stage-header">{nozzleStageName}</div>}
                        <NozzleField
                          inputId={`cfg-nozzle-${nozzleStage.id!}`}
                          stageName={nozzleStageName}
                          parallel={nozzleStage.type === 'parallelstage'}
                          exitDiameterM={numOrNull(nozzleStage, 'nozzleExitDiameter')}
                          motors={loadout?.motors ?? []}
                          unlitMotors={loadout?.unlitMotors}
                          nozzleFor={fieldNozzleFor}
                          motorLabel={loadout?.motors[0]?.label ?? loadout?.unlitMotors?.[0]?.label ?? null}
                          clearedFor={overrideFor(nozzleCleared, nozzleStage.id!) ?? null}
                          numericEdit={numericTreeEdit}
                          onCommit={(m, oneShot, editing = false) => {
                            const stageId = nozzleStage.id!;
                            const before = treeRef.current;
                            const next = applyStageNozzles(before, { [stageId]: m });
                            // Re-entering the same exit can change its ownership.
                            const edited = next === treeRef.current && nozzleFollowPending ? { ...next } : next;
                            if (!writeNumericTree(edited, editing, oneShot ? commitTreeStep : setTree)) return false;
                            recordManualExit(stageId, edited);
                            if (activeLayer) {
                              const key = `${activeLayer.id}|${stageId}`;
                              const madeByTyping = overrideFor(activeLayer.nozzles, stageId) === undefined || typedExitEntries.current.has(key);
                              const nozzles = editedConfigNozzles(activeLayer, savedConfigs, before,
                                mountMotorsRef.current, stageId, boundedNozzleDiameter(m), madeByTyping);
                              if (madeByTyping) typedExitEntries.current.add(key); // Undo can bring a cleared entry back
                              if (nozzles !== activeLayer.nozzles) {
                                layerRevision.current = {};
                                setSavedConfigs(prev => prev.map(c => c.id === activeLayer.id ? { ...c, nozzles } : c));
                              }
                            }
                            return true;
                          }}
                        />
                      </div>;
                    })}
                  </div>
                  {stMounts.map((m) => {
              const mm = overrideFor(flightState.mountMotors, m.id!);
              const mNode = m;
              const { count, countNote, autoBox } = mountCardGeometry!.get(m.id!)!;
              const delayRun = mountDelayHistory?.current ?? mountDelayHistory?.previous?.get(m.id!);
              const delayCurrent = !!mountDelayHistory?.current;
              const delayEntry = mm ? mountedDelayEntry(mm) : undefined;
              const namedChoices = delayEntry ? namedDelayChoices(delayEntry) : [];
              const adjustment = delayEntry ? delayConstraint(delayEntry) : undefined;
              const adjustmentRange = adjustableDelayRange(adjustment);
              const policy = delayEntry ? delayPolicy(delayEntry) : undefined;
              const prescribedDelays = policy?.shippedDelay !== undefined && delayEntry ? policyDelayOptions(delayEntry)
                : policy?.adjustmentSettings ?? mm?.meta.availableDelays?.filter(delay => !isCustomAdjustableDelay(adjustment, delay));
              const customAdjustment = mm && !mm.meta.autoDelay && isCustomAdjustableDelay(adjustment, mm.spec.ejectionDelay);
              const onlyPlugged = policy && fixedPluggedOnly(policy);
              const legacyPluggedAuto = onlyPlugged && mm?.meta.autoDelay === true;
              const revisedDefault = delayEntry ? revisedFixedDefault(delayEntry) : undefined;
              const curveSpec: RepairedMotorSpec | undefined = mm?.spec;
              const scale = curveSpec?.curveScale;
              const held = curveSpec && heldCurveTotals(curveSpec, mm?.meta.motorId);
              const filed = curveSpec?.curveAsFiled ? filedCurveTotals(curveSpec) : undefined;
              const fileDifference = scale ? (scale.fileNs / scale.listedNs - 1) * 100 : 0;
              // Edit the raw mount record so an active ignition override stays scoped to its configuration.
              const setEjectionDelay = (value: number) => setMountMotors(prev => ({ ...prev, [m.id!]: withDelay(prev[m.id!]!, value) }));
              const delayRefused = refusedEjectionDelay !== null && refusedEjectionDelay.mountId === m.id;
              const delayRefusalId = `ejection-delay-refused-${m.id!}`;
              const restoreEjectionDelay = mm && {
                value: overrideFor(mountMotors, m.id!) ?? mm,
                apply: (before: MountMotor) => {
                  const current = overrideFor(mountMotorsRef.current, m.id!);
                  if (!current) return;
                  const motor = { ...current, label: before.label,
                    spec: { ...current.spec, ejectionDelay: before.spec.ejectionDelay },
                    meta: { ...current.meta, autoDelay: before.meta.autoDelay, label: before.meta.label } };
                  setMountMotors({ ...mountMotorsRef.current, [m.id!]: motor });
                  setRefusedEjectionDelay({ mountId: m.id!, motor, configId: activeConfigId });
                },
              };
              return (
                <div key={m.id} id={m.id ? `cfg-mount-${m.id}` : undefined} tabIndex={-1} className="mount-card" style={{ marginBottom: 10, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
                    {/* The card's title, not a <label>: it names no control
                        (audit 2026-09-30). */}
                    <span className="mount-card-title" style={{ flex: 1, fontWeight: 600 }}>
                      {displayMountNames[m.id!]}
                      <span className="mount-size-inline">⌀&nbsp;{mountSizeLabel(mountDiaMm(mNode))}&nbsp;mm</span>
                      {countNote && ` (${countNote})`}
                    </span>
                    {mm && (
                      <button className="fin-row-del" title="Remove this motor"
                        // Named, not "multiplication x" (audit 2026-09-22).
                        aria-label={`Remove ${mm.label} from ${displayMountNames[m.id!]!}`}
                        onClick={event => {
                          const card = event.currentTarget.closest<HTMLElement>('.mount-card');
                          handoffFocusAfterCommit(event.currentTarget, () => {
                            retireMotorChoice(m.id!);
                            setMountMotors((prev) => {
                              const next = { ...prev };
                              delete next[m.id!];
                              return next;
                            });
                            // An emptied mount stays empty across a reload: the
                            // active configuration's stored reference for it (a
                            // v0.117 session kept one beside the motor assigned
                            // over it) would otherwise be seeded back and saved.
                            setSavedConfigs((prev) => withoutStoredRef(prev, activeConfigId, m.id!));
                          }, () => {
                            const picker = document.getElementById(`cfg-mount-${m.id!}-motor`);
                            return picker && !picker.matches(':disabled') ? picker : card;
                          });
                        }}>✕</button>
                    )}
                  </div>
                  {/* Read-only: the limit belongs to the physical mount and is
                      edited, with its Estimate, on Design (CFG-SPEC A4). */}
                  <MotorLengthReadout mountName={displayMountNames[m.id!]!} value={motorLengthLimit(mNode)}
                    noBore={mNode ? noBoreReason(mNode) : null}
                    onOpenDesign={() => showMotorLengthOnDesign(m.id!)} />
                  <MotorPicker
                    recoveryAdviceFor={(delay, auto) => {
                      // N003: replacement resets the motor's ignition; only mount/config layers survive.
                      const ignition = overrideFor(activeOverrides.ignitions, m.id!)
                        ?? overrideFor((tree as FlightTree).ignitionDefaults, m.id!);
                      if (knownUnlitIgnition(ignition?.event, !hasIgnitionSourceStage(flightTree, m.id!))) return null;
                      return delay === Infinity && !auto
                        ? pluggedMotorPickAdvice(flightTree, m.id!, assigned)
                        : zeroDelayRecoveryAdvice(flightTree, m.id!, delay, auto);
                    }}
                    mountDiameterMm={mountDiaMm(mNode)}
                    boreAssumed={!!mNode && hasAssumedMotorBore(mNode)}
                    fileMotorIds={Array.isArray(mNode?.['fileMotorIds']) ? mNode['fileMotorIds'].filter((id): id is string => typeof id === 'string') : undefined}
                    maxMotorLengthM={motorLengthLimit(mNode)}
                    selectedLabel={mm?.label ?? ''}
                    beginSelection={label => beginMotorChoice(m.id!, label)}
                    onQuickPickFailure={text => setQuickPickFailure({ mountId: m.id!, text: noteText(text) })}
                    quickPickFailure={quickPickFailure?.mountId === m.id ? quickPickFailure?.text : undefined}
                    onSelect={(label, spec, meta) => {
                      assignMotor(m.id!, label, spec, meta);
                      offerOtherMounts(m.id!);
                    }}
                    loadedMotors={loadedPickerMotors}
                    showQuickPicks={quickPicksOffered}
                    primaryControlId={`cfg-mount-${m.id!}-motor`}
                  />
                  {held ? <div className="comp-stats">
                    Thrust curve flown as filed ({Number(held.fileNs.toPrecision(6))} N·s): the sources disagree on the listed {held.listedNs} N·s.
                  </div> : (scale || curveSpec?.curveAsFiled) && <div className="comp-stats">
                    {scale && <span>Thrust curve scaled to the listed {scale.listedNs} N·s (the file has {Number(scale.fileNs.toPrecision(6))} N·s, {fileDifference > 0 ? '+' : ''}{fileDifference.toFixed(1)}%). </span>}
                    {filed && <span>Thrust curve flown as filed ({Number(filed.fileNs.toPrecision(6))} N·s). The motor is listed with {filed.listedNs} N·s. </span>}
                    <label className="motor-inline-label">
                      <input type="checkbox" checked={curveSpec?.curveAsFiled === true}
                        disabled={flightWorkInProgress()} onChange={e => editCurveChoice(m.id!, e.target.checked)} />
                      Fly the file as it is
                    </label>
                  </div>}
                  <div className="other-mount-offer-status" role="status">
                    {otherMountOfferApplies && otherMountOffer && namedOtherMountPlan && otherMountOffer.sourceId === m.id && mm && <OtherMountOffer
                      motor={mm} plan={namedOtherMountPlan} loaded={!!otherMountOffer.before}
                      onLoad={loadOtherMounts} onUndo={undoOtherMounts} onDismiss={dismissOtherMounts} />}
                  </div>
                  <div className="zero-delay-recovery" role="status">
                    {chargeAdvice.get(m.id!) && (
                      <Note tier="caution" as="p" className="comp-stats">
                        {chargeAdvice.get(m.id!)}
                      </Note>
                    )}
                  </div>
                  {mm && (
                    <div className="field" style={{ marginTop: 6 }}>
                      {/* Tied to its box (audit 2026-09-30), which keeps the
                          name that says which mount, as Max motor length's does. */}
                      <label htmlFor={`ejection-delay-${m.id!}`}>
                        Ejection delay (s)
                        {namedChoices.length === 0 && prescribedDelays?.length
                          ? ` — prescribed: ${prescribedDelays.map((d) => (Number.isFinite(d) ? d : 'P')).join(', ')}`
                          : ''}
                      </label>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        <div style={{ flex: 1 }}>
                          {namedChoices.length && delayEntry ? <FixedMotorDelayPicker
                            key={delayEntry.motorId ?? delayEntry.designation}
                            id={`ejection-delay-${m.id!}`} name={displayMountNames[m.id!]!}
                            delay={legacyPluggedAuto ? Infinity : mm.spec.ejectionDelay} autoDelay={!onlyPlugged && mm.meta.autoDelay === true}
                            choices={policy?.kind === 'adjustable' && mm.spec.ejectionDelay === Infinity
                              ? [...namedChoices, { delay: Infinity, label: 'Plugged — no ejection charge' }] : namedChoices}
                            allowCustom={!onlyPlugged} onDelay={setEjectionDelay} restore={restoreEjectionDelay}
                            onEditStart={() => setRefusedEjectionDelay(null)} editContext={activeConfigId}
                            describedBy={delayRefused ? delayRefusalId : undefined} />
                            : <NumField
                            key={motorIdentity(mm.meta, mm.spec.designation)}
                            id={`ejection-delay-${m.id!}`}
                            // A plugged motor has no numeric delay — blank the
                            // field (it used to render the literal "Infinity").
                            value={Number.isFinite(mm.spec.ejectionDelay) ? mm.spec.ejectionDelay : undefined}
                            step={1}
                            max={60}
                            placeholder={mm.meta.autoDelay ? 'auto (optimal)' : mm.spec.ejectionDelay === Infinity ? 'plugged' : Number.isFinite(mm.spec.ejectionDelay) ? undefined : 'unknown'}
                            // The card heading's own fallback: never the internal id (audit 2026-09-30).
                            ariaLabel={`Ejection delay for ${displayMountNames[m.id!]!}`}
                            onEditStart={() => setRefusedEjectionDelay(null)}
                            editContext={activeConfigId}
                            describedBy={delayRefused ? delayRefusalId : undefined}
                            restore={restoreEjectionDelay}
                            onCommit={v => { if (v !== null) setEjectionDelay(v); }}
                          />}
                          {adjustmentRange && <span className="field-hint">{adjustmentRange}</span>}
                          {customAdjustment && <span className="field-hint">Custom (simulation)</span>}
                          {revisedDefault && !mm.meta.autoDelay && mm.spec.ejectionDelay === revisedDefault.delay
                            && <span className="field-hint">{revisedDefault.note}</span>}
                        </div>
                        <label className="motor-inline-label" style={{ whiteSpace: 'nowrap' }}
                          title="This motor has no ejection charge. Recovery set to Motor ejection charge needs another motor's charge in the same recovery assembly or it will not deploy. Set the deployment trigger to match if you use apogee or altitude electronics. An upper-stage motor that depends on this charge will not ignite without it.">
                          <input
                            type="checkbox"
                            checked={legacyPluggedAuto || (!mm.meta.autoDelay && mm.spec.ejectionDelay === Infinity)}
                            disabled={onlyPlugged && (legacyPluggedAuto || mm.spec.ejectionDelay === Infinity)}
                            style={{ width: 'auto' }}
                            onChange={(e) => {
                              // Un-plugging restores the longest prescribed
                              // delay, or 6 s (mountDelayEdits).
                              const plugged = e.target.checked;
                              setMountMotors((prev) => ({ ...prev, [m.id!]: withPlugged(prev[m.id!]!, plugged) }));
                            }}
                          />
                          plugged
                        </label>
                        {autoBox && !onlyPlugged && (
                          <label className="motor-inline-label" style={{ whiteSpace: 'nowrap' }}
                            title="Auto targets this mount's recovery-free branch apogee and applies its motor delay policy.">
                            <input
                              type="checkbox"
                              checked={mm.meta.autoDelay === true}
                              style={{ width: 'auto' }}
                              onChange={(e) => {
                                const auto = e.target.checked;
                                setMountMotors((prev) => ({ ...prev, [m.id!]: withAuto(prev[m.id!]!, auto) }));
                              }}
                            />
                            auto (optimal)
                          </label>
                        )}
                      </div>
                    </div>
                  )}
                  <div id={delayRefusalId} className={delayRefused ? 'field-hint' : 'sr-only'} role="status">
                    {delayRefused && 'Delay entry refused. The previous setting was restored.'}
                  </div>
                  {mm?.meta.autoDelay === true && !onlyPlugged && <p className="field-hint">{autoDelayCardText(
                    delayRun?.delayResolution?.mounts.find((d) => d.mountId === m.id), delayCurrent,
                    knownUnlitIgnition(mm.ignition.event, !hasIgnitionSourceStage(flightTree, m.id!))
                      || missingIgnitionCharge(flightTree, m.id!, mm.ignition.event, installedAssigned, undefined, ignitionCharges)
                      ? mm.spec.ejectionDelay : undefined,
                  )}</p>}
                  {/* FC-5: keep the same ignition controls visible for every loaded
                      motor, so an inherited default can also be inspected and edited. */}
                  {mm && (
                    <div className="field" style={{ marginTop: 6 }}
                      title="When this motor lights. Automatic = launch-stage motors at launch, upper-stage motors on the ejection charge of the stage below — which lights a black powder motor, but not a composite one. Composite and hybrid motors need an igniter whatever their size, so they default to booster burnout + delay.">
                      {/* The words on screen name the select (audit
                          2026-09-30): it carried its own aria-label, "Ignition
                          event", beside a label tied to nothing. The scope
                          choice is explicit (CFG-SPEC A3). */}
                      <MountIgnitionField mountId={m.id!} mountName={displayMountNames[m.id!]!} ownerKey={flightOwnerKey}
                        own={overrideFor((tree as FlightTree).ignitionDefaults, m.id!) ?? overrideFor(mountMotors, m.id!)?.ignition ?? mm.ignition}
                        override={overrideFor(activeOverrides.ignitions, m.id!)}
                        overrideLabel={overrideScopeLabel} isStaged={isStaged}
                        withoutSourceStage={!mountsWithIgnitionSource.has(m.id!)}
                        automaticAtLaunch={launchClockOverrides.has(m.id!)}
                        missingCharge={event => missingIgnitionCharge(flightTree, m.id!, event, installedAssigned, undefined, ignitionCharges)}
                        onEdit={(scope, tuple, numeric) => editIgnition(m.id!, tuple, scope, numeric)}
                        onEditStart={beginFlightEdit}
                        onEditCancel={cancelFlightEdit}
                        onEditEnd={(scope, tuple) => finishFlightEdit(() => { if (scope === 'override') editIgnition(m.id!, tuple, scope, true, true); })}
                        onReset={() => commitActiveOverrides({ ignitions: resetOverride(activeOverrides.ignitions, m.id!) })} />
                    </div>
                  )}
                  {/* The weighed pad mass lives under the PRIMARY mount's motor —
                      one number for the whole rocket, carried on that motor
                      (services/hardwareMass.ts) — so only the primary's card
                      gets the field. When the file's primary is a reference the
                      app could not load, a value typed here would never reach
                      the file (the export gate keeps the primary's), so the card
                      explains instead of offering a field. */}
                  {mm && m.id === primaryMountId && filePrimaryMountId === primaryMountId && (
                        <MotorPadMass
                          mountId={m.id!}
                          motorLabel={mountedMotorName(mm)}
                          mountName={displayMountNames[m.id!]!}
                          multiMotor={assigned.length > 1 || count > 1}
                          valueKg={mm.padMassKg ?? null}
                          legacyPending={mm.padMassWeighedWith === LEGACY_PAD_MASS_KEY}
                          onChange={(kg) => setPadMass(m.id!, kg)}
                          onEditStart={() => { padMassWrite.current = undefined; }}
                          restore={{ value: { motors: mountMotors, refs: unmatchedRefs }, apply: restorePadMass }}
                          editContext={currentSetKey}
                          computedPadMassKg={computedPadMassKg}
                          flownPadMassKg={built?.info.mass ?? null}
                          hardware={built?.hardware}
                          nameOfMount={(id) => displayMountNames[id] ?? 'a removed mount'}
                          describeIdentity={describeIdentity}
                          identityKey={motorIdentity(mm.meta, mm.spec.designation)}
                        />
                  )}
                  <div className="unmatched-pad-mass-status" role="status">
                  {mm && m.id === primaryMountId && filePrimaryMountId !== primaryMountId && (() => {
                    // The file's primary is an unmatched reference (filePrimaryMountId
                    // is never null while primaryMountId is not).
                    const fileRef = filePrimaryMountId ? overrideFor(unmatchedRefs, filePrimaryMountId) : undefined;
                    const where = filePrimaryMountId ? displayMountNames[filePrimaryMountId] ?? 'a removed mount' : 'a removed mount';
                    const named = fileRef?.designation ?? 'a motor the file names';
                    return typeof fileRef?.padMassKg === 'number' && fileRef.padMassKg > 0
                      ? (
                        <p className="print-note print-note-warn">
                          {`The file's weighed pad mass belongs to the motor on ${noteField(where)} (${noteField(named)}), which could not`
                            + ' be loaded. It is kept so the file saves unchanged, and nothing is carried. Load that'
                            + ' motor to use it, or load a motor there and re-weigh with these motors in.'}
                        </p>
                      )
                      : (
                        // No pad mass in the file either: say why there is no field
                        // rather than claiming a value the file never had.
                        <p className="comp-stats" style={{ margin: '3px 0 0' }}>
                          {`The motor the file names on ${noteField(where)} (${noteField(named)}) could not be loaded, so there is no`
                            + ' weighed pad mass field here — a weighing belongs with every motor in. Load that'
                            + ' motor, or another one there, and the field appears under it.'}
                        </p>
                      );
                  })()}</div>
                </div>
              );
                  })}
                </div>
              );
            })}
            {/* CFG-SPEC A2: own settings and overrides for recovery and separation are edited here. */}
            <ConfigPartEditors tree={tree} overrides={activeOverrides} ownerKey={flightOwnerKey}
              configLabel={overrideConfigLabel} detached={detachedOwnsOverrides}
              chargeEditor={{
                onAdd: (id, role) => commitChargeStep(addDeploymentCharge(treeRef.current, id, role, freshId())),
                onRemove: id => commitChargeStep(removeDeploymentCharge(treeRef.current, id)),
                onAssign: (id, device, role) => commitChargeStep(assignDeploymentCharge(treeRef.current, id, device, role)),
                onEdit: (id, fields, editing) => {
                  const next = editDeploymentCharge(treeRef.current, id, fields);
                  if (fields.grams !== undefined) return writeDesignNumber(id, next, editing ?? false, !editing);
                  setTree(next);
                  return treeRef.current === next;
                },
                numericEdit: { ...numericTreeEdit, onEditRollback: rollbackDesignNumber },
                calculator: chargeCalculator,
              }}
              onEdit={(node, scope, tuple, patch, numeric) => scope === 'own'
                ? editComponentDefault(node, patch, numeric) : editComponentOverride(node, tuple, numeric)}
              onEditStart={beginFlightEdit}
              onEditCancel={cancelFlightEdit}
              onEditEnd={(node, scope, tuple) => finishFlightEdit(() => { if (scope === 'override') editComponentOverride(node, tuple, true, true); })}
              onReset={resetComponentOverride}
              onResetAll={resetComponentOverrides}
              onEverywhere={adoptComponentOverrideEverywhere} />
            {/* A disabled button that does not say why reads as a broken button —
                reported 2026-09-01b as "when I click the button, nothing happens".
                There are THREE reasons this can be off and the tooltip named only
                one of them, so the other two showed the ENABLED text and then did
                nothing. The reason is now on screen, not just in a title. */}
            {(() => {
              const blocked = batchUnavailableReason({
                built: !!built, hasMount: mounts.length > 0, isStaged,
              });
              return (
                <>
                  <button
                    className="file-btn"
                    style={{ marginTop: 8, width: '100%' }}
                    disabled={!!blocked}
                    title={blocked
                      ? `Batch simulation is not available here: ${blocked}.`
                      : 'Simulate every motor that fits this rocket, with filters and acceptance criteria'}
                    onClick={() => setShowBatch(true)}
                  >
                    <Icon name="zap" /> Batch simulate motors…
                  </button>
                  {blocked && (
                    <p className="comp-stats" style={{ margin: '4px 0 0' }}>
                      Batch simulation is not available here — {blocked}.
                    </p>
                  )}
                </>
              );
            })()}
          </div>

          <LaunchPanel flownAtmosphere={flownAtmosphere} overrideSummary={launchOverrideSummary} onShowOverride={showFlightOverride} hasLaunchGuide={hasLaunchGuide} value={launch} onChange={editLaunch} onLaunch={onLaunch} simulating={launchInProgress}
            onRestoreField={restoreLaunchField}
            longitudeReview={longitudeReview} onLongitudeReview={setLongitudeReview}
            canLaunch={canLaunch} launchPendingLabel={launchPendingLabel}
            lastRun={simCostRef}
            weather={weather} onGetWeather={() => setShowWeather('get')}
            onWeatherFetchAgain={() => setShowWeather('again')}
            onWeatherUndo={undoWeather} onWeatherDismiss={() => setWeather(null)} onWeatherSigma={estimateSigma} />

          <ConfigOverview configs={stabilityRangeInput.configs}
            configurationLoading={configurationLoading}
            activeConfigId={activeConfigId} tree={tree} onApply={applyConfig} refusedMountIds={refusedMountIds}
            onShowPart={(id, family) => setConfigPartTarget({ id, family })} />
        </main>
        )}

        {tab === 'results' && (
        <main className="results-column" data-tour="results-panel" ref={resultsMainRef} tabIndex={-1}>
          {motorLinkNotes && !inspectedSummary && reportRun?.id === motorLinkNotes.runId
            && result?.runId === motorLinkNotes.runId && launch === motorLinkNotes.launch
            && linkResultCurrent(motorLinkNotes, { gen: documentGeneration.current, physicsKey, motorFlightKey, activeConfigId })
            && motorLinkNotes.notes.map((note, i) => <Note key={i} tier={note.tier}>{note.text}</Note>)}
          {/* ALWAYS MOUNTED (audit 2026-09-22): an alert inserted with its text
              already in place is announced unreliably. sr-only while empty, so
              the column's flex gap does not space an empty region. */}
          <div role="alert" className={machWarning ? 'mach-warn-alert' : 'mach-warn-alert sr-only'}>
          {machWarningModel && shownResult && (
            <div className="file-note file-note-warn">
              ⚠ This flight reaches <strong>Mach {shownResult.summary.maxMachNumber.toFixed(2)}</strong> on
              the {machWarningModel} model,
              which is approximate past ~Mach {MACH_AUTO_THRESHOLD}. {BARROWMAN_TRANSONIC_MARGIN_NOTE}{' '}
              {fastBarrowmanAlert && `${barrowmanMach2Evidence(machWarningModel)} `
                + 'A simulated flight can tumble even when the real rocket flies straight. '}
              The Supersonic model is available. Switching to it changes the model for the <strong>entire
              flight</strong>, including the subsonic portions, so expect stability and apogee to shift.{' '}
              <button aria-describedby={launchOverrideSummary ? 'launch-override-relaunch' : undefined} className="file-btn" style={{ marginLeft: 6 }}
                disabled={!relaunchReady} title={relaunchUnavailable}
                onClick={() => {
                  if (!relaunchReady || motorChoicePending() || flightHoldsHandle.current) return;
                  // Sets the SESSION switch, not the stored preference. It
                  // used to write the preference, which under an active strip
                  // override would have been outranked — leaving a button that
                  // visibly did nothing, twice. Session-scoped also matches
                  // what the button is for: trying the other model on this
                  // flight, not changing what every future session flies.
                  setAeroOverride('auto');
                  requestRelaunch();
                }}>
                Try Auto &amp; re-fly (this session)
              </button>
              <LaunchOverrideWarning id="launch-override-relaunch" summary={launchOverrideSummary} onShow={showFlightOverride} />
              {relaunchUnavailable && <p>{relaunchUnavailable}</p>}
            </div>
          )}
          </div>
          {!inspectedSummary && shownResult && lastRun?.aeroModel === 'auto-supersonic' && (
            <div className="file-note">
              Auto aero. This flight used the <strong>supersonic model</strong>.
              The final peak was <strong>Mach {shownResult.summary.maxMachNumber.toFixed(2)}</strong>.
            </div>
          )}
          <div role="status" className={!inspectedSummary && lastRun && (modelMatch === false || changedSinceNonModel.length > 0) ? undefined : 'sr-only'}>{!inspectedSummary && lastRun && (modelMatch === false || changedSinceNonModel.length > 0) &&
            <Note tier="caution" className="result-freshness">
          {!inspectedSummary && modelMatch === false && lastRun && (
            // States what the flight DID first, matching the auto-supersonic
            // note's precedent. This exists because a model switch no longer
            // destroys the flight: keeping it is only honest if the report
            // says which model produced these numbers, rather than letting
            // them be silently re-read under the new one.
            <div className="file-note file-note-warn">
              These numbers were <strong>flown on {aeroModelLabel(lastRun.aeroModel, lastRun.rogersKbf)}</strong>.
              The model now selected is <strong>{currentModelLabel({ aeroMode, effectiveKbf, autoSupersonic })}</strong>,
              so they are not comparable with a fresh flight — press <strong>Launch</strong> to
              re-fly this design on the current model.
            </div>
          )}
          {!inspectedSummary && lastRun && changedSinceNonModel.length > 0 && (
            // States what the flight DID first, like the two notes above it.
            // No auxiliary verb: "the launch conditions HAS changed" is wrong,
            // and picking has/have from the list length gets that case backwards
            // because one of the three labels is itself plural.
            <div className="file-note file-note-warn">
              These numbers were <strong>flown {formatRunWhenProse(lastRun.when)}</strong>, and{' '}
              <strong>{describeRunChanges(changedSinceNonModel)}</strong>{changedSinceNonModel.includes(LEGACY_RUN_MATCH_UNCHECKED)
                ? '.' : ' \u2014 they describe the rocket as it was then, not the one you have now.'}{' '}
              Press <strong>Launch</strong> to fly the current design.
            </div>
          )}
            </Note>}</div>
          {/* Each panel below draws stored or computed data, so each has its
              own boundary (audit 2026-09-22): a throw in one says so in place,
              and the rest of the tab — the run table included, where a bad
              run can be deleted — keeps working instead of the app going down. */}
          <PanelBoundary what="The desktop stored predictions" resetKey={importedDocument}>
            <DesignPrintReport prepare={preparePrintReport} blockedReason={pendingMotorSaveTitle} />
            <DesktopPredictions key={renderedDocumentGeneration} predictions={importedDocument?.desktopPredictions}
              configId={(reportRun?.batch !== true ? reportRun?.flightConfigId : undefined) ?? activeConfigId} run={reportRun} />
          </PanelBoundary>
          {reportRun && <div className="panel">
            <button className="file-btn" disabled={!!saveTitle} title={saveTitle} onClick={() => {
              const generation = documentGeneration.current;
              const saveId = ++saveCounter.current;
              const request: { id: string; designFingerprint?: string } = { id: reportRun.id };
              preparingBundles.current.add(request);
              void (async () => {
                try {
                  await realFlightStore.load();
                  if (generation !== documentGeneration.current) return;
                  const { design, provenanceKey, sharedDesignNotes } = await prepareCurrentOrk('bundle', reportRun.flightConfigId ?? '');
                  if (generation !== documentGeneration.current) return;
                  const replay = designNow.current;
                  setBundleSource({
                    design, sharedDesignNotes,
                    prepare: async signal => {
                      const readReplay = () => bundleReplayRef.current(generation, replay);
                      if (readReplay().nozzlePending) await loadNozzleDb();
                      return prepareSharedFlight(reportRun, readReplay, signal);
                    },
                    run: request.designFingerprint ? { ...reportRun, designFingerprint: request.designFingerprint } : reportRun,
                    changedSince: inspectedSummary ? null : changedSinceRun(reportRun, provenanceKey),
                    ...(!inspectedSummary && shownResult ? { result: shownResult } : {}),
                    realFlights: realFlightStore.getSnapshot().records.filter(flight => flight.runId === reportRun.id),
                  });
                } catch (e) {
                  saveReceipt(generation, saveId, `Flight-data bundle could not be prepared: ${noteText(e instanceof Error ? e.message : String(e))}`, 'error', 'danger');
                } finally {
                  preparingBundles.current.delete(request);
                }
              })();
            }}>Export flight-data bundle</button>
            <p className="download-caption">Selected run, current design and your measurements in one ZIP for sharing with the app owner.</p>
          </div>}
          <PanelBoundary what="Real flights" resetKey={reportRun?.id}>
            <RealFlights selected={realFlightRun ? {
              run: realFlightRun,
              defaults: realFlightDefaults(realFlightRun, realFlightStatus === 'Current' ? launch : undefined,
                realFlightStatus === 'Current' && !isStaged),
              summary: freezeRealFlightSimulation(realFlightRun, realFlightDragReason || 'Coast drag comparison needs a replay of this simulation.'),
              replay: realFlightDragReason ? undefined : replayForRealFlight,
              waitingForReplay: realFlightStatus === 'Current' && canReplayRun(realFlightRun) && (simulating || reflying !== null),
            } : undefined} runs={runs} store={realFlightStore} snapshot={realFlights} drafts={realFlightDrafts}
              onSelectRun={selectReportRun} />
          </PanelBoundary>
          {!inspectedSummary && shownResult && lastRun ? (
            <>
              <PanelBoundary what="This flight's report" resetKey={lastRun.id}>
                <FlightStats run={lastRun} />
                <SimRunDetails warningAck={lastRunWarningAck} previousFlight={previousFlight} run={lastRun} hasSeries changedSince={changedSince} mountOrder={mountOrder}
                  windReservePending={windReserveRunId === lastRun.id}
                  impulseBand={impulseComparison?.runId === lastRun.id ? impulseComparison.band : undefined}
                  finishComparison={finishComparison?.runId === lastRun.id ? finishComparison.value : undefined} />
              </PanelBoundary>
              <PanelBoundary what="The flight plots" resetKey={shownResult}>
                <FlightCharts result={shownResult} onFullSeries={fetchFullSeriesResult} headingRef={flightPlotsHeading}
                  plotNameDraft={plotNameDraft} exportLayoutDraft={exportLayoutDraft}
                  atmosphere={barometricRunAtmosphere(lastRun)}
                  flightName={formatFlightChartLabel(lastRun)}
                  designName={tree.name}
                  /* Decision 17: a canted design's roll-rate charts say the roll rate is a rough estimate. */
                  cantedFins={lastRun.cantedFins ?? hasRollForcing(tree)}
                  /* The two downloads re-fly the design AS IT STANDS, so they
                     refuse where the 📈 Charts button already does. The
                     aerodynamics model is excluded on purpose —
                     fetchFullSeriesResult puts the flown model back before it
                     runs, so a model switch is a labelling matter, not a
                     different rocket. */
                  staleReason={changedSinceNonModel.length > 0
                    ? changedSinceNonModel : null}
                  /* And they wait while a Launch flies the same handle (see
                     showChartsFor). */
                  flightRunning={simulating} />
              </PanelBoundary>
            </>
          ) : reportRun ? (
            // A stored run whose series nobody has computed in this session —
            // after a reload, or a run flown before the design was edited.
            // The tiles and the report come from the stored scalars; the plots
            // need series, which run history does not carry.
            <>
              <PanelBoundary what="This flight's report" resetKey={reportRun.id}>
                <FlightStats run={reportRun} />
                <SimRunDetails warningAck={inspectedSummary ? undefined : lastRunWarningAck} previousFlight={inspectedSummary ? undefined : previousFlight}
                  run={reportRun} changedSince={inspectedSummary ? null : changedSince} mountOrder={mountOrder}
                  windReservePending={windReserveRunId === reportRun.id}
                  impulseBand={impulseComparison?.runId === reportRun.id ? impulseComparison.band : undefined}
                  finishComparison={finishComparison?.runId === reportRun.id ? finishComparison.value : undefined} />
              </PanelBoundary>
              {!inspectedSummary && lastRun && (
              <div className="panel placeholder empty-state">
                <p><strong>Flight plots aren&apos;t saved with a run</strong></p>
                <p>
                  The report above is stored in full, but the plots are drawn from the
                  simulation&apos;s raw time series, which run history doesn&apos;t keep.
                  {/* This panel owns ONE job: why the plots are missing. The
                      staleness claim and the Launch instruction belong to the
                      banner above, which now names exactly what changed —
                      repeating them here put two "Press Launch" buttons and two
                      accounts of the same fact on one screen. */}
                  {canShowCharts(lastRun)
                    ? ' The app can redraw them by replaying this flight with its recorded settings.'
                    : currentMatchKey && changedSinceRun(lastRun, currentMatchKey)?.length === 0
                      && !runMatchesDesign(lastRun, currentMatchKey)
                      ? ' Plots cannot be redrawn because the app now orders simultaneous events differently from the version that flew this run.'
                      : changedSinceNonModel.includes(LEGACY_RUN_MATCH_UNCHECKED)
                        ? ' The app cannot check the design match for this older run, so it cannot redraw its plots.'
                        : ' This run no longer matches the design, so its plots cannot be redrawn for it.'}
                </p>
                {canShowCharts(lastRun) && (
                  <button className="file-btn file-btn-primary" disabled={reflying !== null || simulating}
                    title="Re-fly this design at this run's conditions to redraw its plots. Does not add a row to the run history."
                    onClick={e => { void showChartsFor(lastRun, e.detail === 0 ? e.currentTarget : undefined); }}>
                    {reflying === lastRun.id ? '⏳ Re-flying…' : '📈 Show charts'}
                  </button>
                )}
              </div>
              )}
            </>
          ) : (
            <div className="panel placeholder empty-state">
              <Icon name="rocket" size={30} />
              <p><strong>Nothing to show yet</strong></p>
              <p>
                <span className="results-full-launch-help">Press <strong>Launch</strong> (above)</span>
                <span className="results-compact-launch-help">Press <strong>Launch</strong> in <strong>Details</strong> above or on <strong>Fly</strong></span> to fly this design and see altitude,
                velocity and acceleration plots.
                {chartableRun && ' Its previous flights are saved below — the report and the plots for any of them can be brought back without flying a new one.'}
              </p>
              {chartableRun && (
                <button className="file-btn file-btn-primary" disabled={reflying !== null || simulating}
                  title="Re-fly this design at that run's conditions to redraw its report and plots. Does not add a row to the run history."
                  onClick={e => { void showChartsFor(chartableRun, e.detail === 0 ? e.currentTarget : undefined); }}>
                  {reflying === chartableRun.id ? '⏳ Re-flying…' : '📈 Show the last saved flight'}
                </button>
              )}
            </div>
          )}
          {/* Always mounted, sr-only while empty — the Mach warning's pattern above. */}
          <div role="alert" className={runsWriteFailure || historyRecovery ? 'runs-quota-alert' : 'runs-quota-alert sr-only'}>
          {historyRecovery && (
            <Note tier="caution" className="file-note file-note-warn">
              {historyRecovery === 'backed-up'
                ? 'The old run history could not be read. A copy was kept in browser storage. The table shows the new history.'
                : 'Saved simulations could not read this browser’s run history. The original data is still in browser storage.'}
              {historyRecovery === 'unreadable-backed-up' && ' A copy was kept in browser storage.'}
              <button className="file-note-dismiss" onClick={event => {
                handoffFocus(event.currentTarget, resultsMainRef.current);
                dismissRunHistoryRecovery();
                setHistoryRecovery(undefined);
              }} aria-label="Dismiss">×</button>
            </Note>
          )}
          {runsWriteFailure && (
            <Note tier="danger" className="file-note file-note-warn">
              {runsWriteFailure === 'slots-full'
                ? <>⚠ Run history could not be saved because all three run history recovery slots are occupied.
                  The unreadable history and its earlier copies remain in browser storage.</>
                : runs.length === 0
                // Nothing stored at all (private mode / storage blocked): the
                // "table below / export the CSV" advice is unfollowable —
                // SimHistory renders nothing with zero runs.
                ? <>⚠ This flight&apos;s report is shown, but it could not be
                  saved — browser storage is full or blocked (private
                  browsing does this). Run history won&apos;t survive a reload.</>
                : <>⚠ Run history is no longer being saved — browser storage is
                  full. The table below shows what is actually stored; export the
                  CSV to keep your results.</>}
              <button className="file-note-dismiss" onClick={event => {
                handoffFocus(event.currentTarget, resultsMainRef.current);
                setRunsWriteFailure(null);
              }} aria-label="Dismiss">×</button>
            </Note>
          )}
          </div>
          <PanelBoundary what="The run history" resetKey={historyRevision}>
            <SimHistory
              provenance={provenanceKey}
              documentGeneration={documentGeneration.current}
              runs={runs}
              historyRef={historyRef}
              onRunsChange={recordRuns}
              selectedId={reportRun?.id ?? null}
              // Selecting a row no longer destroys the in-memory flight: the
              // result carries the id of the run it belongs to, so the charts
              // decide for themselves whether they are showing this run. Coming
              // back to the run you just flew restores its charts for free.
              onSelect={selectReportRun}
              canShowCharts={canShowCharts}
              onShowCharts={(r, keyboardButton) => { void showChartsFor(r, keyboardButton); }}
              reflyingId={reflying}
              flightRunning={simulating}
              hasChartsFor={(r) => (result?.runId === r.id) || reflightCache.has(r.id)}
              designName={tree.name}
            />
          </PanelBoundary>
        </main>
        )}
      </div>
      <SiteBandFooter nav={mmrNav} />
      <div className="sr-only" role="alert" aria-live="assertive">
        {dangerSaid.text && <span key={dangerSaid.seq}>{dangerSaid.text}</span>}
      </div>
      <NoticeBar notices={notices} />
      <FlightExportLayoutEditor active={tab === 'results'} drafts={exportLayoutDraft} fallbackFocus={() => flightPlotsHeading.current
        ?? workspaceTabs.current?.querySelector<HTMLButtonElement>('[aria-current="page"]')} />
      {bundleSource && <FlightDataBundleDialog source={bundleSource} onClose={() => setBundleSource(null)} />}
      {/* Always mounted, so the first "Flight complete" lands in a region that
          already exists — see resultsMainRef. */}
      <div className="sr-only" role="status" aria-live="polite" aria-label="Launch outcome">
        {flightSaid.text && <span key={flightSaid.seq}>{flightSaid.text}</span>}
      </div>
      <div className="sr-only" role="status" aria-label="Wind-angle reserve">
        {windReserveScan?.status === 'pending' ? 'Calculating the wind-angle reserve'
          : windReserveScan?.status === 'ready' ? 'Wind-angle reserve ready'
            : windReserveScan?.status === 'zero-unavailable' ? 'Zero-margin angle unavailable'
              : windReserveScan?.status === 'unavailable' ? 'Wind-angle reserve unavailable' : ''}
      </div>
    </div>
  );
}
