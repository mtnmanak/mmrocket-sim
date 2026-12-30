import { couplerRingFitNote, ringFitFor } from './ringFit.js';
import { isComposingKey } from '../services/keyboardComposition.js';
import { GlossaryHelp } from './GlossaryHelp.js';
import { componentTerm, fieldTerm } from '../tree/glossaryTerms.js';
import { Note, type NoteTier } from './Note.js';
import { noteField, noteText } from '../services/noteField.js';
import { PaperTemplateButton } from './PaperTemplateButton.js';
import { PAPER_TEMPLATE_TYPES } from '../services/paperTemplates.js';
import { MotorLengthField } from './MotorLengthField.js';
import { motorLengthLimit } from '../tree/motorLength.js';
import { measureMotorRoom, noBoreReason } from '../tree/motorRoom.js';
import { DesignFlightSetting, DesignNozzleSetting, type DesignFlightContext } from './DesignFlightSetting.js';

/** Shown read-only by DesignFlightSetting, at the event field's place. */
const FLIGHT_SETTING_KEYS: ReadonlySet<string> = new Set([
  'deployAltitude', 'deployDelay', 'separationAltitude', 'separationDelay',
]);
import { Fragment, memo, useEffect, useId, useMemo, useRef, useState } from 'react';
import { handoffFocusAfterCommit } from './useFocusHandoff.js';
import { MAX_OVERRIDE_CD } from '../tree/schema.js';
import { useExportFeedback } from '../hooks/useExportFeedback.js';
import type { ComponentInfo, ComponentNode, ComponentPosition, RocketTree, StaticInfo } from '@online-openrocket/engine';
import { FinPointsEditor, type FinPoint } from './FinPointsEditor.js';
import { NumField, type NumFieldTransaction } from './NumField.js';
import { UnitChip } from './UnitChip.js';
import {
  applyFieldLimit, blankValue, customSurfaceRoughnessLimit, DISPLAY_NAME, fieldLimit, FIELDS, FINISH, MAX_BULK_DENSITY, MAX_RECOVERY_DENSITY, METRES_PER_MICROMETRE, nearestFinish,
  POSITIONABLE, presetSurfaceRoughness, supportsCustomSurfaceRoughness, SURFACE_FINISH_HELP, surfaceFinishPresetLabel,
  surfaceRoughnessLabel, surfaceRoughnessOf, type FieldDef,
} from '../tree/schema.js';
import {
  bodyDragReference, enclosingCopyCount, fairingCd, fairingDeliveredCd, fairingFrontalArea, findParent,
  mountName, nameOr, protuberanceCd, protuberanceClass, protuberanceDeliveredCd,
  protuberanceExplicitCd, protuberanceFrontalArea, referenceArea, suppressingAncestor, surfaceFinishes, updateNode,
} from '../tree/treeModel.js';
import { isDeploymentCharge } from '../tree/chargeFields.js';
import { chargePlan } from '../tree/deploymentCharges.js';
import { anchorStarts, axialLength, offsetForStart, positionOf, snapStart, startFromPosition } from '../tree/position.js';
import { effectiveRailButtonHeights, filletMaterialPatch, numericFieldRules, RAIL_BUTTON_COUPLED_FIELDS, RAIL_BUTTON_DIMENSIONS, railButtonCoupledBounds, railButtonDimensionEdit } from '../tree/numericFieldRules.js';
import { finSnapAngles } from '../tree/mountAngle.js';
import { shroudEnds } from '../tree/shroud.js';
import { drawnRadius } from '../tree/schematicLayout.js';
import { displayTransitionEnds, resolveTransitionRadii } from '../tree/transitionRadii.js';
import { finMeshOmissionNotice, surfaceOmissionNotice, shroudWidthNotice } from '../services/meshExportNotes.js';
import { finTabFit, shoulderFit } from '../tree/fitHelpers.js';
import { ventLimit } from '../tree/canopyVent.js';
import { num, numOpt } from '../tree/nodeNum.js';
import { lineInstanceCount } from '../tree/counts.js';
import { CHUNK_LOAD_GUIDANCE, isChunkLoadError } from '../services/lazyLoadFailure.js';
import { KERNEL_DEFAULT_MATERIALS, kernelDefault, kernelNum } from '../tree/kernelDefaults.js';
import { tubeFinRadius, tubeFinWall } from '../tree/tubefins.js';
import { RAIL_BUTTON_AFT_GAP, RAIL_BUTTON_MIN_SPACING, railButtonPlacement } from '../services/railButtonPlacement.js';
import { hasLoadedCg } from '../services/simReport.js';

/**
 * Selects whose displayed value is not simply "the stored key or a default",
 * because an older file stores it somewhere else. Keyed by field, resolved with
 * the SAME function every other consumer uses — see the comment at the call
 * site.
 */
const RESOLVE_SELECT: Record<string, (n: ComponentNode) => string | undefined> = {
  fairingForeShape: (n) => shroudEnds(n).fore,
  fairingAftShape: (n) => shroudEnds(n).aft,
};
import { shapeUsesParameter } from '../tree/shapeProfile.js';
import { centeringRingBore, componentLoop, componentSolid, finPlanformPoints, finPrintShape, hasPrintableRevolvedVolume,
  NO_PRINTABLE_VOLUME_NOTE, printableShoulderEndRadius, printableShoulderRadius, ringOuterRadius, TOUCHING_FIN_LOBES_NOTE, unusableStatedRingBore,
  UNUSABLE_RING_BORE_NOTE, type FinPrintFallback, type FinPrintShape } from '../tree/solidMesh.js';
import { finSectionLaw, type FinSectionLaw } from '../tree/finSection.js';
import { finSectionFlatReason } from '../tree/finChords.js';
import { finOutlineProblem } from '../tree/finOutline.js';
import { finRootChord, finTabClipsLength, finTabFront, finTabSpan } from '../tree/finTab.js';
import { finTabCutNote } from '../services/finTabCutNote.js';
import { massObjectParentRadius, solidContextFor } from '../tree/solidContext.js';
import { componentDxf, DXF_CUTTABLE, DXF_MIME, dxfUnitFor, dxfUnitWord } from '../services/dxfExport.js';
import { buildPrintPack, printOffer, SINGLE_BUTTON, ZIP_MIME } from '../services/printPack.js';
import { AERO_NAME } from '../prefs/aeroChoice.js';
import { usePrefs } from '../prefs/PrefsContext.js';
import { printerName, toPrinterVolume } from '../prefs/printers.js';
import { noticeComparison, noticeEqual, noticeNumber, noticeQuantity, fmtFieldValue, fmtSi, fmtSig, niceStep, QUANTITY_LABEL, siToUi, uiToSi, type Quantity } from '../prefs/units.js';
import { BULK_MATERIALS, LINE_MATERIALS, SURFACE_MATERIALS, type MaterialDef } from '../data/materials.js';
import { elasticCordNote } from '../services/elasticCordNote.js';
import { PresetPicker, ringDiameterWarning } from './PresetPicker.js';
import { SaveMyPartDialog } from './SaveMyPartDialog.js';
import {
  catalogueDifferences, clusterCountPatch, detachPatch, isBundledPreset, KIND_FOR_TYPE, linkedPresetMatch, loadPresets, presetPatch,
  type CatalogueDifference, type Preset,
} from '../services/presets.js';
import { limitPatch, POSITION_LIMIT } from '../tree/sanitize.js';
import { includedMotorFigures, retireIncludedMotorFigure } from '../services/statedLaunchWeight.js';
import { FIN_NO_AREA_NOTE, FIN_SEATED_NOTE, finCutNote, FIN_TEMPLATE_DPI, finTemplatePixelSize, finTemplateSvg } from '../services/finTemplate.js';
import { svgToImage } from '../services/schematicExport.js';
import { rasterLimitProblem, withDpi } from '../services/rasterDpi.js';
import { FinTemplateMenu, type FinTemplateFormat } from './FinTemplateMenu.js';
import { TubeWrapMenu } from './TubeWrapMenu.js';
import { FinAlignmentJigMenu } from './FinAlignmentJigMenu.js';
import { TUBE_HOLE_ADVICE } from '../tree/tubeHoles.js';
import { WRAP_FINS } from '../services/tubeWrapGuide.js';
import { rocketDisplayName, safeName } from '../services/fileName.js';
import { captureExportDownloadFallback, downloadBlob, downloadBlobWithOutcome } from '../services/saveFile.js';
import { MOTOR_PICKER_LABEL } from '../services/motorPickerLabel.js';
import { builtInMaterial, designMaterials, MATERIAL_UNITS, materialCaption, materialNameKey, type MaterialKind } from '../services/designMaterials.js';
import { loadUserMaterials, materialProblem, readUserMaterials, USER_MATERIALS_BACKED_UP, USER_MATERIALS_BACKUP_FAILED, USER_MATERIALS_PARTLY_BACKED_UP, USER_MATERIALS_LIMIT, USER_MATERIALS_UNREADABLE, userMaterialKey, writeUserMaterials } from '../services/userMaterials.js';
import { useUserMaterials } from './useUserMaterials.js';
import { MATERIAL_EXPORT_ADVICE, MATERIAL_STORAGE_FAILURE, MyMaterialsDialog } from './MyMaterialsDialog.js';

/**
 * Schema fields are authored in "legacy" units (mm/deg/g/m/s/kg·m⁻³ — what the
 * app displayed before user-selectable units). Each legacy unit maps to a
 * preference quantity; conversion is legacy → SI → user's unit. The engine
 * side of the boundary stays SI/radians.
 */
const LEGACY: Record<FieldDef['unit'], { quantity: Quantity | null; toSI: number }> = {
  mm: { quantity: 'length', toSI: 0.001 },
  m: { quantity: 'altitude', toSI: 1 },
  deg: { quantity: 'angle', toSI: Math.PI / 180 },
  g: { quantity: 'mass', toSI: 0.001 },
  'kg/m3': { quantity: 'density', toSI: 1 },
  s: { quantity: null, toSI: 1 },
  count: { quantity: null, toSI: 1 },
  none: { quantity: null, toSI: 1 },
};

/** The printable profile finds a clipped end within 0.1 mm axially; a smaller clamp than this is that search, not a limit. */
const MESH_CLAMP_TOLERANCE_M = 1e-5;
const PLAIN_SUFFIX: Partial<Record<FieldDef['unit'], string>> = { s: 's' };

/**
 * The kernel RailButton constructor's own dimensions in metres
 * (RailButton.java:58-64), used ONLY to grey a "default: …" placeholder into an
 * empty box. Every other layer falls back to these same numbers — the .ork
 * reader, the .ork writer, the engine bridge and all three drawings — so a
 * button that states nothing reads, saves, draws and flies as one part.
 */
const RAILBUTTON_DEFAULTS: Record<string, number> = {
  outerDiameter: 0.0097, totalHeight: 0.0097, innerDiameter: 0.008,
  baseHeight: 0.002, flangeHeight: 0.002, screwHeight: 0,
};

/**
 * What to call the component that is overriding this one. Three copies of this
 * fallback chain existed, and they did not agree on the last resort ("a part
 * above this one" / "a part above").
 */
const blockerName = (n: ComponentNode): string =>
  noteField(nameOr(n, DISPLAY_NAME[n.type] || 'a part above this one'));

/**
 * "Your drag number is not reaching the flight" — shared by the protuberance
 * and camera-shroud figures.
 *
 * It was copy-pasted between the two panels, differing in one phrase, and this
 * commit exists partly because a fix to one of that pair was not applied to
 * the other. `replaces` is the only thing that ever legitimately differed.
 */
function CdBlockedNotice({ blocker, replaces }: { blocker: ComponentNode; replaces: string }) {
  return (
    <>
      {' '}<strong>None of it is reaching the flight right now:</strong>{' '}
      “{blockerName(blocker)}”
      {' '}has a drag-coefficient override with <em>Use instead of everything
      inside</em> ticked, so its figure replaces {replaces}. Clear that override to
      fly the number above.
    </>
  );
}

/**
 * Slider synced with a numeric value (display units). The range grows to
 * include an out-of-range typed value, and is frozen for the duration of a
 * drag so the handle doesn't chase its own updates.
 *
 * The freeze ends on pointerup, AND on pointercancel and lostpointercapture,
 * and it is void once `min`/`max` change under it (audit 2026-09-22). Released
 * on pointerup alone, a touch the browser cancelled — a scroll gesture taking
 * over — left the slider on a stale range until the next complete drag, and a
 * unit switch meanwhile left a millimetre range on an inch slider (1000 in).
 */
function ValueSlider({ value, min, max, step, onChange, ariaLabel, dragEdit }: {
  value: number;
  min: number;
  max: number;
  step: number;
  /**
   * `pointer` is true while a pointer holds the handle, false for the
   * keyboard (arrows, Page Up/Down, Home/End) — so a caller that snaps can
   * snap a DRAG without trapping the arrow keys at every snap point.
   */
  onChange: (ui: number, pointer: boolean) => void;
  dragEdit?: Pick<NumFieldTransaction, 'onEditStart' | 'onEditEnd'>;
  /**
   * REQUIRED, even though the type says otherwise for the one caller that has
   * no field label. A `<label>` names ONE control, and each `.field` label is
   * wired to its typed box (htmlFor), so the slider beside it is named by
   * nothing else: before this, on a body tube a screen-reader user met five or
   * six controls all announced as "slider" with a bare number and no clue
   * which dimension they were about to change — and these write straight into
   * the flight model.
   */
  ariaLabel?: string;
}) {
  /** Set while a pointer holds the handle: the range it froze, and the props it froze from. */
  const [held, setHeld] = useState<{ min: number; max: number; ofMin: number; ofMax: number; started?: boolean } | null>(null);
  const live = { min: Math.min(min, value), max: Math.max(max, value) };
  const range = held !== null && held.ofMin === min && held.ofMax === max ? held : live;
  const release = () => {
    if (held?.started) dragEdit?.onEditEnd();
    setHeld(null);
  };
  return (
    <input
      type="range"
      className="field-slider"
      aria-label={ariaLabel}
      min={range.min}
      max={range.max}
      step={step}
      value={value}
      onPointerDown={() => setHeld({ ...range, ofMin: min, ofMax: max })}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
      onChange={(e) => {
        // The preceding field's blur may still be pending at pointerdown.
        if (held && !held.started && dragEdit) {
          dragEdit.onEditStart();
          setHeld({ ...held, started: true });
        }
        onChange(Number(e.target.value), held !== null);
      }}
    />
  );
}

/**
 * THE CONFLICT MARKER, tier (b) — the design Eric approved on 2026-09-07
 * (docs/testing/response-2026-09-03b.md §3): "a small ≠ chip next to the
 * value, its tooltip naming the catalogue's figure, and a one-click 'use 12'
 * beside it. It sits there indefinitely without demanding anything." Not an
 * alert, so nothing to dismiss and nothing stored: the chip goes when the
 * value matches the catalogue again (this button, or typing it) or when the
 * part is detached — real edits, which persist like any other.
 *
 * The button is the accessible part — a real <button> in the tab order whose
 * name says what it does ("Use catalogue value 12 for Line count"); the ≠ is
 * its visual twin and is hidden from screen readers so the figure is not read
 * twice. `onUse` is the caller's: each field takes the figure through the same
 * commit a typed or picked value takes, so the limits table applies and one
 * undo takes it back.
 */
function CatalogueChip({ figure, label, tip, focusId, onUse }: {
  /** The catalogue's figure as this field shows values: "12", "914.4 mm", "Ripstop nylon". */
  figure: string;
  /** The field's own label, for the button's accessible name. */
  label: string;
  /** Names the row, its figure and the part's, for the mouse. */
  tip: string;
  focusId: string;
  onUse: () => void;
}) {
  return (
    <span className="catalogue-diff">
      <span className="catalogue-diff-mark" title={tip} aria-hidden="true">≠</span>
      <button type="button" className="finish-all-btn" title={tip}
        aria-label={`Use catalogue value ${figure} for ${label}`} onClick={event => {
          handoffFocusAfterCommit(event.currentTarget, onUse, () => document.getElementById(focusId));
        }}>
        use {figure}
      </button>
    </span>
  );
}

/** A field label as a running name: "Drag coefficient (blank = auto)" → "Drag coefficient". */
const plainLabel = (label: string): string => label.replace(/\s*\([^)]*\)\s*$/, '');

/** A marker's figure as a number, where it is one (catalogueDifferences carries finite ones only). */
const markerNumber = (v: CatalogueDifference['have']): number | undefined => numOpt({ v }, 'v');

/**
 * Named-material dropdown (desktop material database). Picking one writes the
 * name + density into the node; "Custom" clears the name and keeps whatever
 * density is set. Densities: bulk kg/m³, surface kg/m², line kg/m.
 *
 * A material the node NAMES but this list does not hold still shows its own
 * name and density as this part's own option.
 * Reported 2026-09-01a: "anytime you pull
 * in a part from the database, it marks the material as Custom, even if the
 * database clearly shows the material."
 *
 * That was exactly right, and it was a display bug rather than a data one —
 * `presetPatch` writes both `materialName` and `density`, so the flight physics
 * was always correct. The dropdown simply had no option matching the name and
 * fell back to the empty value, which renders as "Custom". Measured on the
 * shipped catalogue: 4,697 of 4,723 rows carry a material, they use 145
 * distinct names, and only 18 of those are in this list — so 3,977 rows, 84 %
 * of the database, read "Custom" after being applied.
 *
 * "Custom" now means what it says: no name at all.
 */
function MaterialSelect({ label, list, nameKey, densityKey, node, tree, onPatch, catalogue, foreignSource }: {
  label: string;
  list: MaterialDef[];
  nameKey: string;
  densityKey: string;
  foreignSource?: string;
  node: ComponentNode;
  tree?: RocketTree;
  onPatch: (patch: Partial<ComponentNode>) => void;
  /** The conflict marker for this material, when the part's catalogue row names another. */
  catalogue?: { diff: CatalogueDifference; row: string; onUse: () => void };
}) {
  const current = node[nameKey];
  const named = typeof current === 'string' && current !== '' ? current : null;
  const kind: MaterialKind = densityKey === 'surfaceDensity' ? 'surface' : densityKey === 'lineDensity' ? 'line' : 'bulk';
  const foreignDensity = numOpt(node, densityKey);
  const effectiveDensity = foreignDensity === undefined || (kind === 'bulk' && foreignDensity <= 0)
    ? KERNEL_DEFAULT_MATERIALS[kind].density : foreignDensity;
  // Unit conversions in file formats can move a density by a few ULPs.
  const known = named !== null && list.some(m => m.name === named
    && Math.abs(m.density - effectiveDensity) <= 1e-12 * m.density);
  // The node names a material this list has never heard of — a catalogue part's
  // own material, almost always. Offer it, selected, with the density the node
  // is actually flying, rather than silently calling it Custom.
  const foreign = named !== null && !known ? named : null;
  const displayName = (name: string) => noteField(materialCaption(kind, name));
  // A non-finite density is no density (audit row 522): the option would read "(NaN kg/m³)".
  const id = useId();
  const selectRef = useRef<HTMLSelectElement>(null);
  const restoringNameFocus = useRef(false);
  const { prefs } = usePrefs();
  const densityUnit = kind === 'bulk' ? prefs.units.density : MATERIAL_UNITS[kind];
  const densityLabel = (si: number) => {
    const value = densityUnit === MATERIAL_UNITS[kind] ? si
      : fmtFieldValue(siToUi('density', densityUnit, si), prefs.fieldPrecision);
    return `${value} ${densityUnit}`;
  };
  const { materials } = useUserMaterials();
  const [message, setMessageText] = useState('');
  const setMessage = (text: string, tier: NoteTier = 'caution') => { setMessageText(text); setMessageTier(tier); };
  const [messageTier, setMessageTier] = useState<NoteTier>('caution');
  const [draft, setDraft] = useState('');
  const [managing, setManaging] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => { setPicked(null); }, [node.id, nameKey]);
  useEffect(() => { setDraft(''); setMessage(''); }, [node.id, nameKey, named]);
  const allDesign = useMemo(() => designMaterials(tree ?? { components: [node] }, kind), [tree, node, kind]);
  const mine = materials.filter(m => m.kind === kind);
  // Internal values must never equal a real material name, including an imported one.
  const names = [...list, ...allDesign, ...mine].map(m => m.name).concat(named ?? []);
  let prefix = `${id}:`;
  while (names.some(name => name.startsWith(prefix))) prefix += ':';
  const foreignValue = foreign !== null && list.some(m => m.name === foreign) ? `${prefix}part` : foreign;
  const groupValue = (source: 'design' | 'mine', m: Pick<MaterialDef, 'name' | 'density'>) => `${prefix}${source}:${JSON.stringify([m.name, m.density])}`;
  const pickedMaterial = allDesign.find(m => groupValue('design', m) === picked)
    ?? mine.find(m => groupValue('mine', m) === picked);
  const keepPicked = pickedMaterial !== undefined && pickedMaterial.name === named && pickedMaterial.density === foreignDensity;
  const inDesign = allDesign.filter(m => keepPicked || m.name !== named || m.density !== foreignDensity);
  // A label is ambiguous only when it stands for two different stored densities.
  const designLabelCounts = new Map<string, Set<number>>();
  const materialOption = (name: string, si: number, shown?: string) => {
    const caption = shown ?? displayName(name);
    const density = densityLabel(si);
    const labelKey = JSON.stringify([caption, density]);
    designLabelCounts.set(labelKey, (designLabelCounts.get(labelKey) ?? new Set<number>()).add(si));
    return { caption, density, labelKey, si };
  };
  const designOptions = inDesign.map(m => ({ m, ...materialOption(m.name, m.density) }));
  const listOptions = list.map(m => ({ m, ...materialOption(m.name, m.density, m.displayName ?? m.name) }));
  const mineOptions = mine.map(m => ({ m, ...materialOption(m.name, m.density) }));
  const foreignOption = foreign !== null && !keepPicked && foreignDensity !== undefined
    ? materialOption(foreign, foreignDensity) : null;
  const optionDensity = ({ density, labelKey, si }: ReturnType<typeof materialOption>) => (
    (designLabelCounts.get(labelKey)?.size ?? 0) > 1 ? `${density} · ${si} ${MATERIAL_UNITS[kind]}` : density
  );
  const sourceLabel = foreignSource ?? "this part's material";
  const saveProblem = materialProblem({ kind, name: foreign, density: foreignDensity ?? NaN }, prefs.units);
  const saved = named ? mine.find(m => materialNameKey(m.name) === materialNameKey(named)) : undefined;
  const value = keepPicked ? picked! : foreignValue ?? named ?? '';
  const commitName = (restoreFocus: boolean) => {
    const name = draft.trim();
    if (!name) { setDraft(''); return; }
    if (name.length > 80) { setMessage('Material name must contain at most 80 characters'); return; }
    if (materialNameKey(name) === 'custom') { setMessage('Custom is reserved for unnamed materials. Choose another name.'); return; }
    if (builtInMaterial(kind, name)) { setMessage(`${name} is in the built-in list — pick it from the list`); return; }
    onPatch({ [nameKey]: name,
      ...(foreignDensity === undefined || (kind === 'bulk' && foreignDensity <= 0)
        ? { [densityKey]: KERNEL_DEFAULT_MATERIALS[kind].density } : {}) });
    setDraft(''); setMessage('');
    if (restoreFocus) {
      restoringNameFocus.current = true;
      selectRef.current?.focus();
      restoringNameFocus.current = false;
    }
  };
  return (
    <div className="field">
      <div className="field-label-help"><label htmlFor={id}>{label}</label><GlossaryHelp term={fieldTerm(node.type, 'material')} label={label} /></div>
      <select
        ref={selectRef}
        id={id}
        aria-label={label}
        value={value}
        onChange={(e) => {
          const groupMaterial = inDesign.find(m => groupValue('design', m) === e.target.value)
            ?? mine.find(m => groupValue('mine', m) === e.target.value);
          const mat = groupMaterial ?? list.find((m) => m.name === e.target.value);
          setMessage('');
          if (mat) {
            if (kind === 'bulk' && mat.density > MAX_BULK_DENSITY) {
              setMessage(`Bulk material density has a limit of ${noticeQuantity('density', MAX_BULK_DENSITY, prefs.units)}`); return;
            }
            if (kind !== 'bulk' && mat.density > MAX_RECOVERY_DENSITY) {
              setMessage('This material density is beyond the numbers the simulator can handle; it was not applied. Choose another material before simulating.'); return;
            }
            setPicked(groupMaterial ? e.target.value : null);
            onPatch(limitPatch(node, { [nameKey]: mat.name, [densityKey]: mat.density }));
          }
          // The fallback has no reusable density: re-picking it keeps the
          // part's original values, including an absent density.
          else {
            setPicked(null);
            if (e.target.value !== foreignValue) onPatch({ [nameKey]: undefined });
          }
        }}
      >
        <option value="">Custom</option>
        {foreign !== null && !keepPicked && (
          <option value={foreignValue!}>
            {displayName(foreign)}{foreignOption && ` (${optionDensity(foreignOption)})`}
            {` — ${sourceLabel}`}
          </option>
        )}
        {listOptions.map(option => (
          <option key={option.m.name} value={option.m.name}>{option.caption} ({optionDensity(option)})</option>
        ))}
        {inDesign.length > 0 && <optgroup label="In this design">
          {designOptions.map(option => <option key={JSON.stringify([option.m.name, option.m.density])} value={groupValue('design', option.m)}>
            {option.caption} ({optionDensity(option)})
          </option>)}
        </optgroup>}
        {mine.length > 0 && <optgroup label="My materials">
          {mineOptions.map(option => <option key={option.m.name} value={groupValue('mine', option.m)}>
            {option.caption} ({optionDensity(option)})
          </option>)}
        </optgroup>}
      </select>
      {kind === 'line' && elasticCordNote(node[nameKey], numOpt(node, densityKey)) && <p className="prefs-hint">{elasticCordNote(node[nameKey], numOpt(node, densityKey))}</p>}
      {!named && <div className="field">
        <label htmlFor={`${id}-name`}>{label} name</label>
        <input id={`${id}-name`} maxLength={80} value={draft} placeholder="Optional"
          aria-invalid={message ? true : undefined} aria-describedby={`${id}-hint${message ? ` ${id}-message` : ''}`}
          onChange={e => { setDraft(e.target.value); setMessage(''); }}
          // Only Enter keeps focus here (its field unmounts under it). A blur is the user leaving, even to blank space
          // or, in Safari, to a button: moving focus to the select then let a stray arrow key change the material.
          onBlur={() => { if (!restoringNameFocus.current) commitName(false); }}
          onKeyDown={e => {
            if (e.key === 'Enter' && !isComposingKey(e.nativeEvent)) { e.preventDefault(); commitName(true); }
          }} />
        <p id={`${id}-hint`} className="prefs-hint">{kind === 'bulk'
          ? `Typing a ${label === 'Fillet material' ? 'fillet density' : 'density'} afterwards removes the name; set the density first.`
          : `The name applies to this part's current density, ${noticeQuantity(kind === 'surface' ? 'surfaceDensity' : 'lineDensity', foreignDensity ?? KERNEL_DEFAULT_MATERIALS[kind].density, prefs.units)}; to change a canopy or line density, edit a saved entry in My materials, then pick it again from this list.`}</p>
      </div>}
      {foreign !== null && saveProblem === null && <button type="button" className="finish-all-btn"
        aria-label={saved ? saved.density === foreignDensity ? `Saved in My materials: ${label}` : `Update in My materials: ${label}` : `Save to My materials: ${label}`}
        disabled={saved?.density === foreignDensity && saved !== undefined}
        onClick={() => {
          const entry = { kind, name: foreign, density: foreignDensity ?? NaN };
          const problem = materialProblem(entry, prefs.units);
          if (problem) { setMessage(problem); return; }
          const key = userMaterialKey(entry);
          const current = loadUserMaterials();
          const latest = current.find(m => userMaterialKey(m) === key);
          if (latest?.name !== saved?.name || latest?.density !== saved?.density) {
            setMessage('This material changed in another tab. Try again after checking the entry in My materials.'); return;
          }
          const next = current.filter(m => userMaterialKey(m) !== key);
          if (next.length >= USER_MATERIALS_LIMIT) { setMessage('My materials has a limit of 500 entries. Delete an entry before saving another.'); return; }
          const written = writeUserMaterials([...next, entry]);
          if (written === 'unreadable' || written === 'failed' || written === 'backup-write-failed') {
            const failure = written === 'unreadable' ? USER_MATERIALS_UNREADABLE
              : written === 'backup-write-failed' ? USER_MATERIALS_BACKUP_FAILED : MATERIAL_STORAGE_FAILURE;
            const advice = readUserMaterials().available ? ` ${MATERIAL_EXPORT_ADVICE}` : '';
            setMessage(failure + advice);
            return;
          }
          setMessage(written === 'saved' ? 'Saved in My materials.'
            : written === 'partly-backed-up' ? `Saved in My materials. ${USER_MATERIALS_PARTLY_BACKED_UP}`
            : `Saved in My materials. ${USER_MATERIALS_BACKED_UP}`, written === 'saved' ? 'information' : 'caution');
          selectRef.current?.focus();
        }}>
        {saved ? saved.density === foreignDensity ? 'Saved in My materials' : 'Update in My materials' : '☆ Save to My materials'}
      </button>}
      <button type="button" className="finish-all-btn" aria-label={`My materials for ${label}`} onClick={() => setManaging(true)}>My materials…</button>
      <div role="status" className={message ? undefined : 'sr-only'}>{message && <Note as="p" tier={messageTier} id={`${id}-message`}>{message}</Note>}</div>
      {managing && <MyMaterialsDialog onClose={() => setManaging(false)} />}
      {catalogue && (() => {
        const { diff, row, onUse } = catalogue;
        const name = diff.patch[nameKey];
        // Canopy and line densities in the preferred unit first; only these two selects carry a marker.
        const density = (v: CatalogueDifference['have']) => {
          const n = markerNumber(v);
          return n === undefined ? `${String(v)} ${densityUnit}` : noticeQuantity(kind === 'surface' ? 'surfaceDensity' : 'lineDensity', n, prefs.units);
        };
        const figure = `${typeof name === 'string' && name ? `${displayName(name)}, ` : ''}${density(diff.want)}`;
        const mine = `${named ? `${displayName(named)}, ` : ''}${density(diff.have)}`;
        return (
          <CatalogueChip figure={figure} label={label} onUse={onUse} focusId={id}
            tip={`${row} in the catalogue: ${figure}. This part: ${mine}.`} />
        );
      })()}
    </div>
  );
}

/** Component types the 🖨 print-STL button supports (tree/solidMesh.ts). */
const PRINTABLE = new Set([
  'nosecone', 'transition', 'bodytube', 'innertube', 'tubecoupler',
  'centeringring', 'bulkhead', 'engineblock', 'launchlug', 'tubefinset',
  'trapezoidfinset', 'ellipticalfinset', 'freeformfinset',
]);

/**
 * Containers with no mass, CG or drag of their own (ComponentAssembly:
 * getComponentMass() = 0, isMassive() = false).
 *
 * An UNTICKED override on one of these describes a PHANTOM POINT MASS the
 * container contributes: the mass override gives that point its weight, the CG
 * override gives it its station, and Cd simply sums because drag is not
 * mass-weighted. Measured 2026-08-23 and pinned in orkEngine.test.ts:
 *   stage mass 1 kg unticked          -> base + 1 kg   (adds, does not set)
 *   stage Cd 1.0 unticked             -> base + 1.0    (0.60236 -> 1.60236)
 *   stage CG 0.1 m unticked, no mass  -> NO CHANGE — it is positioning 0 kg
 *   stage CG 0.1 m + mass 1 kg        -> exactly the point-mass average,
 *                                        (m0*cg0 + 1*0.1) / (m0 + 1)
 *
 * That last pair is the correction. This copy used to say an unticked CG "does
 * nothing at all", which is what it looks like on its own and is why the owner
 * reported it twice — but it is a no-op only while there is no mass to
 * position. One rule explains all three quantities instead of three unrelated
 * behaviours.
 */
const CONTAINER_TYPES = new Set(['stage', 'podset', 'parallelstage']);

/**
 * "Use instead of everything inside" for one override, plus the notice that
 * says when an ANCESTOR'S flag is suppressing this one.
 *
 * Relabelled 2026-08-23 (owner ruling): the old "…and everything inside" read
 * as though the contents were being added in, when ticking is precisely what
 * makes them stop counting.
 *
 * The semantics, measured against the kernel rather than assumed (2026-08-23):
 * an override always stands in for the component's OWN computed value — it does
 * not add to it. The flag widens that to the whole subtree, and everything
 * below then stops contributing, INCLUDING its own overrides. An earlier
 * description of the unticked case as "adds" was wrong for anything with
 * geometry: it is only true of a stage, which has no drag or mass of its own.
 *
 * The suppression notice matters more than it looks. Without it a user sets a
 * mass on a body tube, watches nothing change, and has nothing on screen
 * telling them a stage above is standing in for the lot — exactly the
 * "confusion up and down the hierarchical stack" the owner flagged.
 */
function SubcomponentsToggle({ tree, node, quantity, valueKey, flagKey, onPatch, fmtValue, disabled = false }: {
  tree: RocketTree;
  node: ComponentNode;
  quantity: string;
  valueKey: string;
  flagKey: string;
  onPatch: (patch: Partial<ComponentNode>) => void;
  /** Formats the ancestor's figure, so the note states the value that FLIES (D7 §5, P01). */
  fmtValue?: (v: number) => string;
  disabled?: boolean;
}) {
  // suppressingAncestor's own reading of an override (audit row 522).
  const active = numOpt(node, valueKey) !== undefined;
  const hasChildren = (node.children?.length ?? 0) > 0;
  const blocker = useMemo(() => node.id ? suppressingAncestor(tree, node.id, flagKey, valueKey) : null,
    [tree, node.id, flagKey, valueKey]);

  if (blocker && !disabled) {
    // Shown whether or not THIS component has a value of its own: its geometry
    // is being stood in for either way, so the explanation is owed regardless.
    return (
      <Note as="p" tier="caution" className="override-suppressed" role="note">
        Not in use — <strong>{blockerName(blocker)}</strong>
        {' '}stands in for the {quantity} of everything inside it
        {(() => {
          const flown = numOpt(blocker, valueKey);
          return fmtValue && flown !== undefined
            ? <> (flying: its {quantity} <strong>{fmtValue(flown)}</strong>)</> : null;
        })()}. Untick its
        “Use instead of everything inside” to use this.
      </Note>
    );
  }
  if (!active || !hasChildren) return null;
  return (
    <div className="field-label-help"><label className="override-subs">
      <input
        type="checkbox"
        disabled={disabled}
        checked={node[flagKey] === true}
        onChange={(e) => onPatch({ [flagKey]: e.target.checked || undefined })}
        aria-label={`Use this ${quantity} override instead of everything inside this component`}
      />
      Use instead of everything inside
    </label><GlossaryHelp term={fieldTerm(node.type, flagKey)} label={`Use ${quantity} instead of everything inside`} /></div>
  );
}

/**
 * The section a rounded or airfoil fin is drawn and printed with, in words
 * (tree/finSection.ts is the law). A plain Airfoil is drawn as a symmetric
 * NACA 4-digit section, so the hint says which shape the file holds.
 */
function finSectionWords(node: ComponentNode, law: FinSectionLaw): string {
  switch (law) {
    case 'rounded': return 'rounded cross-section';
    case 'naca': return node['airfoilSection'] === 'naca'
      ? 'NACA section'
      : 'airfoil cross-section, as a symmetric NACA 4-digit section thickest at 30% of the chord';
    case 'hexagonal': return 'hexagonal section';
    case 'doublewedge': return 'double-wedge section';
    case 'biconvex': return 'biconvex section';
    case 'hexbluntbase': return 'blunt-base hexagonal section';
    case 'singlewedge': return 'single-wedge section';
    default: return 'cross-section';
  }
}

/** Why the printed fin fell back to the flat prism, as the end of a sentence. */
const PRINT_FALLBACK_WHY: Record<FinPrintFallback, string> = {
  chords: 'its outline has more than one chord at some height, or a step in its leading or trailing edge, which one printed section cannot follow',
  seated: 'as seated on the body, its outline has more than one chord at some height, which one printed section cannot follow',
  thin: 'the stock is no thicker than the printable minimum edge, so no section survives it',
  mesh: 'the shaped fin did not close into a watertight solid',
  'no-planform': 'none of the fin stands clear of the body',
};

const FIN_STL_THICKNESS_NOTE = 'This fin needs stock thickness for an STL. Set Thickness above zero before printing.';

/**
 * What the per-part 🖨 STL of a planar fin set holds (N062 §3–4): the hint
 * under the button. finPrintShape is the print path's own answer, so the
 * words follow what the file holds — no file at all, the section, the flat
 * prism, the flat prism as a stated fallback, or an export refusal. The tab
 * is named only when the fin has one.
 */
function FinPrintScope({ node, lengthSym, shape, tab }: {
  node: ComponentNode; lengthSym: string; shape: FinPrintShape; tab: boolean;
}) {
  const fillets = typeof node['filletRadius'] === 'number' && Number.isFinite(node['filletRadius']) && node['filletRadius'] > 0;
  const withTab = tab ? ' with its tab' : '';
  if (shape.kind === 'refused') {
    const omitted = finMeshOmissionNotice(node);
    if (omitted) return <p className="hint fin-print-scope">{omitted}</p>;
    if (shape.reason === 'thickness') return <p className="hint fin-print-scope">{FIN_STL_THICKNESS_NOTE}</p>;
    if (shape.reason === 'touching-lobes') return <p className="hint fin-print-scope">{TOUCHING_FIN_LOBES_NOTE}</p>;
    if (shape.reason === 'seated') return <p className="hint fin-print-scope">{FIN_SEATED_NOTE}</p>;
    if (shape.reason === 'area' && node.type !== 'freeformfinset') return <p className="hint fin-print-scope">{FIN_NO_AREA_NOTE}</p>;
    return (
      <p className="hint fin-print-scope">
        <strong>This fin cannot be exported as an STL</strong>: its outline crosses itself or encloses no area, so
        there is no solid to print. Fix the outline first.
      </p>
    );
  }
  if (shape.kind === 'shaped') {
    const edge = noticeQuantity('length', shape.minEdge, lengthSym);
    return (
      <p className="hint fin-print-scope">
        The STL is ONE fin{withTab}. The fin carries this fin&rsquo;s <strong>{finSectionWords(node, shape.law)}</strong>,
        with its sharp edges thickened to a printable {edge}{tab ? <>; the tab stays flat at full thickness to fit its slot</> : null}.
        Cant is not baked in{fillets ? <>, and the root fillets are not printed (they are formed on the assembled rocket)</> : null}.
        Check the fit before a long print.
      </p>
    );
  }
  if (shape.kind === 'fallback') {
    return (
      <p className="hint fin-print-scope">
        The STL is ONE fin as a flat prism{withTab}: this fin&rsquo;s <strong>{shape.law === 'rounded' ? 'rounded' : 'airfoil'} cross-section
        is not in it</strong>, because {PRINT_FALLBACK_WHY[shape.reason]}. Shape it by sanding; cant is not baked
        in{fillets ? <>, and the root fillets are not printed</> : null}. Check the fit before a long print.
      </p>
    );
  }
  return (
    <p className="hint fin-print-scope">
      The STL is ONE fin as a flat prism{withTab}; any edge shaping is left to sanding,{' '}
      {fillets ? <>cant is not baked in, and the root fillets are not printed</> : <>and cant is not baked in</>}.
      Check the fit before a long print.
    </p>
  );
}

/** The Supersonic airfoil menu's own labels (tree/schema.ts AIRFOIL_SECTIONS). */
const AIRFOIL_SECTION_LABEL: Readonly<Record<string, string>> = {
  hexagonal: 'Hexagonal',
  naca: 'NACA (round LE)',
  doublewedge: 'Double wedge (diamond)',
  biconvex: 'Biconvex',
  hexbluntbase: 'Hexagonal, blunt base',
  singlewedge: 'Single wedge (blunt base)',
};

/** The Cross section menu's own labels for a fin the drawing keeps on its own section. */
const CROSS_SECTION_LABEL: Readonly<Record<string, string>> = { rounded: 'Rounded', square: 'Square' };

/**
 * Beside the Cross section select (N062 §2, never silent):
 *  - a rounded or airfoil FREEFORM fin with no single chord at some height —
 *    as typed, or as seated on the body — is drawn as a flat
 *    prism. tree/finChords.ts's finSectionFlatReason is the ONE predicate the
 *    3D view and the print ask, on the seat solidContextFor gives (the one
 *    pieces.ts draws).
 *  - a named Supersonic airfoil on a Square or Rounded fin: the flight reads
 *    the named section under the models that read it (the kernel gate,
 *    FinSetCalc:1161, does not check the cross-section), but the drawing and
 *    the print follow Cross section — a named section is drawn only on an
 *    Airfoil (pointed) fin (tree/finSection.ts).
 */
function FinSectionNotes({ tree, node }: { tree: RocketTree; node: ComponentNode }) {
  const flat = useMemo(() => {
    if (node.type !== 'freeformfinset' || finSectionLaw(node) === 'square') return null;
    // An outline the app refuses is not drawn at all; its own error says so.
    if (finOutlineProblem(node['points'] as Parameters<typeof finOutlineProblem>[0]) !== null) return null;
    const ctx = solidContextFor(tree, node);
    return finSectionFlatReason(node, ctx.finMount, ctx.finFront ?? 0);
  }, [tree, node]);
  const cross = typeof node['crossSection'] === 'string' ? node['crossSection'] : 'square';
  const named = typeof node['airfoilSection'] === 'string' ? AIRFOIL_SECTION_LABEL[node['airfoilSection']] : undefined;
  const drawnAs = cross === 'airfoil' ? undefined
    : Object.hasOwn(CROSS_SECTION_LABEL, cross) ? CROSS_SECTION_LABEL[cross] : 'Square';
  return (
    <>
      {flat && (
        <p className="hint fin-section-flat">
          {flat === 'seated' ? 'As seated on the body, this outline' : 'This outline'} crosses some horizontal line more
          than twice, so the 3D view and the OBJ, GLB and shell STL draw these fins as flat prisms, without
          their {cross === 'rounded' ? 'rounded' : 'airfoil'} section.
          The flight uses the section either way.
        </p>
      )}
      {named && drawnAs && (
        <p className="hint fin-section-named">
          {/* Each model by its ONE name (prefs/aeroChoice.ts AERO_NAME), as Preferences and the Aero selector show it. */}
          Under <strong>{AERO_NAME.kbf}</strong>, <strong>{AERO_NAME.auto}</strong>, <strong>{AERO_NAME.supersonic}</strong>{' '}
          and <strong>{AERO_NAME.hybrid}</strong> the flight uses the named <strong>{named}</strong> section, but the 3D view, its
          exports and the 🖨 STL draw the <strong>{drawnAs}</strong> cross-section you picked: a named section is drawn
          only on an <strong>Airfoil (pointed)</strong> fin.
        </p>
      )}
    </>
  );
}

/** Quick palette for the display color (the owner: basic colors one click away). */
const COLOR_PRESETS = [
  '#ffffff', '#1c1c1c', '#e34948', '#f5871f', '#f2c230',
  '#3fa34d', '#2a78d6', '#8e5bd1', '#9a978f', '#7a4a2b',
];

// Its render plans a wrap by walking the tree. Roll changes neither prop;
// context updates (such as units) still reach the menu through React.memo.
const MemoTubeWrapMenu = memo(TubeWrapMenu);

export function ScopedSurfaceFinish({ nodes, onChange }: {
  nodes: readonly ComponentNode[];
  onChange: (finish: string) => void;
}) {
  const id = useId();
  const finishes = surfaceFinishes(nodes);
  const empty = finishes.size === 0;
  const mixed = finishes.size > 1;
  const value = mixed ? '' : finishes.values().next().value ?? '';
  const custom = value !== '' && Number.isFinite(Number(value));
  return (
    <div className="field">
      <label htmlFor={id}>Surface finish (all parts)</label>
      <select id={id} aria-describedby={`${id}-hint`} value={value} disabled={empty}
        onChange={(e) => onChange(e.currentTarget.value)}>
        {(empty || mixed) && <option value="" disabled>{mixed ? 'Mixed' : '—'}</option>}
        {custom && <option value={value} disabled>Custom</option>}
        {FINISH.options.map(([finish, label]) => <option key={finish} value={finish}>{label}</option>)}
      </select>
      <p id={`${id}-hint`} className="hint">{empty
        ? 'There are no parts with a surface finish here.'
        : `Sets skin-friction roughness for every part with a surface finish here. Choosing a preset replaces any custom values. ${SURFACE_FINISH_HELP}`}</p>
    </div>
  );
}

/** The note of a preset pick goes when a value it can speak about is edited. */
const PRESET_NOTE_KEYS = ['outerRadius', 'innerRadius', 'presetPartNo', 'packedLength', 'packedRadius'] as const;

export function PropertyPanel({ tree, node, info, massWithChildrenKg, rocketInfo, completeLoadout = true, unresolvedLoadout, flight, onPatch, onCommitPatch = onPatch,
  numericEdit, onNumericEditBefore, onNumericPatch = (patch, _editing, discrete) => (discrete ? onCommitPatch : onPatch)(patch),
  onPatchAll, onApplyFinish, onAutoAlignFins }: {
  tree: RocketTree;
  node: ComponentNode;
  /**
   * Deployment, separation and nozzle exit are shown READ-ONLY here and edited
   * on Motors & Configuration (CFG-SPEC B1/A4, ruling D2a); this carries the
   * active owner's overrides and the links there.
   */
  flight?: DesignFlightContext;
  /** Engine-computed stats for THIS component (null while a build is broken). */
  info?: ComponentInfo | null;
  massWithChildrenKg?: number | null;
  /**
   * Whole-rocket StaticInfo (null while a build is broken). Carried for the
   * controls that place a part against ROCKET quantities — the rail-button
   * auto-place needs the CG and the overall length, neither of which any
   * per-component figure can supply.
   */
  rocketInfo?: StaticInfo | null;
  /** Whether whole-rocket placement figures include every assigned motor. */
  completeLoadout?: boolean;
  unresolvedLoadout?: string | null;
  onPatch: (patch: Partial<ComponentNode>) => void;
  onCommitPatch?: (patch: Partial<ComponentNode>) => void;
  numericEdit?: NumFieldTransaction;
  onNumericEditBefore?: (keys: readonly string[]) => Partial<ComponentNode> | undefined;
  onNumericPatch?: (patch: Partial<ComponentNode>, editing: boolean, discrete?: boolean) => void | boolean;
  /** Applies a patch to every component carrying those fields (bulk finish). */
  onPatchAll?: (patch: Partial<ComponentNode>) => void;
  onApplyFinish?: (finish: string) => void;
  /** Rotates overlapping sibling fin sets apart (tree/finAlign.ts). */
  onAutoAlignFins?: (parentId: string) => void;
}) {
  const { prefs } = usePrefs();
  /**
   * Every field's `<label htmlFor>` points at its own control through these
   * ids (audit 2026-09-22). Without one, a label names its first labelable
   * DESCENDANT — the unit chip's <select> on every field that shows a unit,
   * and on Surface finish the "→ all" button, so clicking the words "Surface
   * finish" rewrote the finish, and so the skin-friction drag, of every
   * component in the rocket.
   */
  const uid = useId();
  const idFor = (key: string) => key === 'overrideMass' && node.id ? `design-override-mass-${node.id}` : `${uid}-${key}`;
  // Shown only while the part still holds the value it speaks about (Undo, a later edit).
  const [roughnessNotice, setRoughnessNotice] = useState<{ text: string; value: number; cap: number } | null>(null);
  useEffect(() => { setRoughnessNotice(null); }, [node.id]);
  const [showPresets, setShowPresets] = useState(false);
  const [saveMyPart, setSaveMyPart] = useState(false);
  const [savedPartNote, setSavedPartNote] = useState<string | null>(null);
  const [savedPartTier, setSavedPartTier] = useState<NoteTier>('information');
  // All three part exports share this alert. Only the current design snapshot
  // and the newest attempt may write to it.
  const exportSnapshot = useMemo(() => ({ node, tree, units: prefs.units }), [node, tree, prefs.units]);
  const [exportNote, beginExport] = useExportFeedback<string | { caution: string }>(exportSnapshot);
  // What the limits table repaired in the last preset pick, and for WHICH
  // component — scoped like the export note above, for the same reason. The
  // picker has closed by the time the patch lands, so the panel says it.
  const [presetNoteFor, setPresetNoteFor] = useState<{
    id: string | undefined; text: string; values: Record<string, unknown>;
  } | null>(null);
  // Undo or a later edit can replace this part without changing its id.
  const presetNote = presetNoteFor !== null && presetNoteFor.id === node.id
    && PRESET_NOTE_KEYS.every(key => node[key] === presetNoteFor.values[key]) ? presetNoteFor.text : null;
  useEffect(() => { setPresetNoteFor(null); }, [node.id]);
  const showPresetNote = (part: ComponentNode, text: string) => {
    setPresetNoteFor(text ? { id: node.id, text,
      values: Object.fromEntries(PRESET_NOTE_KEYS.map(key => [key, part[key]])) } : null);
  };
  /**
   * A preset pick, held to the limits table on its way in (seam review of audit
   * 2026-09-22). The table was enforced by the typed commit below and by the
   * load boundary's sanitize pass, and a pick went through neither: the shipped
   * SEMROC HTC-11 stored a -10.668 mm wall and a CSV canopy of a million lines
   * a 540 kg chute, which a restored session then repaired with no word said.
   */
  const applyPreset = (patch: Partial<ComponentNode>, notes: string[] = []) => {
    const limited = limitPatch(node, patch, notes, prefs.units);
    const picked = { ...node, ...limited };
    const wroteDiameter = limited['outerRadius'] !== undefined || limited['innerRadius'] !== undefined;
    if (node.id && wroteDiameter) {
      const pickedTree = updateNode(tree, node.id, limited);
      const fit = ringFitFor(pickedTree, picked, {
        outside: limited['outerRadius'] !== undefined,
        inside: limited['innerRadius'] !== undefined && !couplerRingFitNote(pickedTree, picked, prefs.units),
      }, prefs.units);
      notes.push(...fit.notes);
    }
    onCommitPatch(limited);
    showPresetNote(picked, notes.join(' '));
  };

  /*
   * THE CONFLICT MARKER, tiers (b) and (c) (approved 2026-09-07; tier (a), the
   * import note, shipped in v0.115). A part linked to the parts catalogue — by
   * a pick, or by a file that named it — is held against its row, field by
   * field, under the one table in services/presets.ts (`catalogueDifferences`);
   * a field that differs by enough to matter gets a ≠ chip with a one-click
   * "use", and the part gets a Catalogue line naming the row, with Detach.
   * Nothing is stored about any of it. The catalogue (~1.3 MB, lazy) is fetched
   * only for a part that is linked, so a design with no links never loads it.
   */
  const linkPartNo = typeof node['presetPartNo'] === 'string' && node['presetPartNo'] !== ''
    ? node['presetPartNo'] : null;
  const linkMfr = typeof node['presetManufacturer'] === 'string' ? node['presetManufacturer'] : '';
  const linked = linkPartNo !== null && KIND_FOR_TYPE[node.type] !== undefined;
  /**
   * The catalogue is read again each time the preset picker closes: its CSV
   * import is the one place this browser's catalogue grows while the panel is
   * open, and a pick closes it too (wave 3 verifier: read once, the row the
   * user had just imported and picked was "not in this browser's catalogue",
   * with no markers, until the part was selected again). Only the first read
   * fetches the bundle; after it a read is the user's own presets, from
   * localStorage.
   */
  const [pickerCloses, setPickerCloses] = useState(0);
  const [read, setRead] = useState<{ after: number; presets: readonly Preset[] | null; chunkFailed?: boolean } | null>(null);
  const needsCatalogue = linked || (node.type === 'innertube' && numOpt(node, 'overrideMass') !== undefined);
  useEffect(() => {
    if (!needsCatalogue || read?.after === pickerCloses) return;
    // The `live` flag of every lazy catalogue load (PresetPicker, the recovery
    // panel): this panel is keyed by the part, and a selection can move on
    // before the bundle arrives.
    let live = true;
    loadPresets().then(
      presets => { if (live) setRead({ after: pickerCloses, presets }); },
      (error: unknown) => { if (live) setRead({ after: pickerCloses, presets: null, chunkFailed: isChunkLoadError(error) }); },
    );
    return () => { live = false; };
  }, [needsCatalogue, pickerCloses, read]);
  // The last read stands until the next arrives, so the markers do not blink;
  // but only a read made since the picker last closed may say a row is missing.
  const catalogue = read?.presets ?? null;
  const catalogueIsCurrent = read !== null && read.after === pickerCloses;
  const catalogueFailed = catalogueIsCurrent && catalogue === null;
  const catalogueChunkFailed = catalogueFailed && read.chunkFailed;
  const match = useMemo(
    () => (linked && catalogue ? linkedPresetMatch(node, catalogue) : undefined),
    [linked, catalogue, node],
  );
  const row = match?.preset;
  const diffs = useMemo(() => (row ? catalogueDifferences(node, row) : []), [row, node]);
  const catalogueMaterial = row ? presetPatch(node.type, row) : null;
  const materialSource = (nameKey: string, densityKey: string) =>
    catalogueMaterial && typeof catalogueMaterial[nameKey] === 'string'
      && node[nameKey] === catalogueMaterial[nameKey]
      && numOpt(node, densityKey) !== undefined
      && numOpt(node, densityKey) === numOpt(catalogueMaterial, densityKey)
      ? 'from the parts database' : undefined;
  const diffFor = (key: string): CatalogueDifference | undefined => diffs.find((d) => d.key === key);
  const rowName = row ? `${row.manufacturer} ${row.partNo}` : `${linkMfr} ${linkPartNo ?? ''}`.trim();
  // Capture the node produced by Detach. Earlier unlinked versions can have the same id.
  const [detachNoteFor, setDetachNoteFor] = useState<{ node: ComponentNode; pending: boolean; text: string } | null>(null);
  if (detachNoteFor && detachNoteFor.node !== node) {
    setDetachNoteFor(detachNoteFor.pending && !linked && detachNoteFor.node.id === node.id
      ? { ...detachNoteFor, node, pending: false } : null);
  }
  const [railButtonNoteFor, setRailButtonNoteFor] = useState<{ values: ComponentNode; text: string } | null>(null);
  // Undo can restore different dimensions on the same selected button.
  const railButtonNote = railButtonNoteFor !== null && railButtonNoteFor.values.id === node.id
    && RAIL_BUTTON_DIMENSIONS.every(key => node[key] === railButtonNoteFor.values[key]) ? railButtonNoteFor.text : null;
  const detachNote = !linked && detachNoteFor?.node === node && !detachNoteFor.pending ? detachNoteFor.text : null;
  /**
   * Tier (c)'s Detach: the link goes, through one ordinary tree edit (so one
   * undo puts it back), every value on the part stays, and the panel says so —
   * the markers vanish with the link, and a vanished marker should never be
   * mistaken for a part that now matches.
   */
  const detach = () => {
    onCommitPatch(detachPatch());
    setPresetNoteFor(null);
    setDetachNoteFor({
      node,
      pending: true,
      text: `Detached from ${rowName}. This part keeps every value it has; it is no longer compared `
        + 'with the catalogue, and a file saved from here no longer names that part. Undo puts the link back.',
    });
  };
  /**
   * The other half of a catalogue fact (a canopy's spill hole beside its Cd, a
   * material's name beside its density), or a figure with no box of its own,
   * held to the limits table a typed value meets — and a vent to its canopy,
   * the ceiling the spill-hole box applies (tree/canopyVent.ts).
   */
  const numericEditBefore = (editing: boolean, keys: readonly string[]) => editing ? onNumericEditBefore?.(keys) : undefined;
  const limitCatalogue = (patch: Partial<ComponentNode>, editing = false): Partial<ComponentNode> => {
    const notes: string[] | undefined = node.type === 'railbutton' && railButtonDimensionEdit(patch) ? [] : undefined;
    const coupled = notes ? RAIL_BUTTON_COUPLED_FIELDS
      : node.type === 'parachute' && 'diameter' in patch ? ['spillHoleDiameter'] : undefined;
    // Reapply the limit to the original companion after every new value.
    const before = coupled && numericEditBefore(editing, coupled);
    const out = limitPatch(node, before ? { ...before, ...patch } : patch, notes, prefs.units);
    const next = { ...node, ...out };
    if (notes) setRailButtonNoteFor(notes.length ? { values: next, text: notes.join(' ') } : null);
    const vent = next['spillHoleDiameter'];
    const cap = typeof vent === 'number' && node.type === 'parachute' ? ventLimit(next)?.maxHole : undefined;
    return cap !== undefined && (vent as number) > cap ? { ...out, spillHoleDiameter: cap } : out;
  };
  /** A canopy's or a line's material marker: the select's own edit, name and density together. */
  const materialMarker = (key: string) => {
    const d = diffFor(key);
    return d ? { diff: d, row: rowName, onUse: () => onCommitPatch(limitCatalogue(d.patch)) } : undefined;
  };
  /** A length as the length boxes show one. */
  const lengthFigure = (si: number): string => `${fmtFieldValue(siToUi('length', prefs.units.length, si), prefs.fieldPrecision)} ${prefs.units.length}`;
  /**
   * The tooltip for a marker. A canopy's Cd and spill hole are one figure (the
   * maker's Cd is measured against the vented canopy), so either half's marker
   * names both and its "use" sets both.
   */
  const catalogueTip = (d: CatalogueDifference, figure: string, have: string): string => {
    if (node.type === 'parachute' && (d.key === 'cd' || d.key === 'spillHoleDiameter')) {
      const vent = (v: number | undefined) => (v !== undefined && v > 0 ? `a ${lengthFigure(v)} spill hole` : 'no spill hole');
      const cdNow = numOpt(node, 'cd');
      return `${rowName} in the catalogue: Cd ${fmtFieldValue(d.patch['cd'] as number, prefs.fieldPrecision)} with `
        + `${vent(numOpt(d.patch, 'spillHoleDiameter'))}. This part flies `
        + `${cdNow === undefined ? 'the automatic Cd' : `Cd ${fmtFieldValue(cdNow, prefs.fieldPrecision)}`} with `
        + `${vent(numOpt(node, 'spillHoleDiameter'))}. In the catalogue the Cd and the spill hole `
        + 'belong together: “use” sets both, not the diameter.';
    }
    return `${rowName} in the catalogue: ${figure}. This part: ${have}.`;
  };
  const deploymentCharge = isDeploymentCharge(node);
  const chargeLink = deploymentCharge ? chargePlan(tree).links.get(node) : undefined;
  const fields = FIELDS[node.type] ?? [];
  // Reflect the kernel's existing Cardboard fallback without writing
  // defaults on selection. A custom density keeps the Custom option.
  // Keep the synthetic node stable for MaterialSelect's design inventory memo.
  const filletNode = useMemo(() => FIELDS[node.type]?.some(f => f.key === 'filletDensity')
    && numOpt(node, 'filletDensity') === undefined && !node['filletMaterialName']
    ? { ...node, filletMaterialName: 'Cardboard' } : node, [node]);
  /**
   * The fields this panel draws a box for, where a conflict marker sits beside
   * the value; a difference anywhere else (a coupler's outside diameter, a
   * lug's material) is marked on the Catalogue line instead.
   */
  const placed = new Set<string>([...fields.map((f) => f.key), 'overrideMass']);
  if (node.type === 'parachute' || node.type === 'streamer') placed.add('surfaceDensity');
  if (node.type === 'parachute' || node.type === 'shockcord') placed.add('lineDensity');
  const parent = useMemo(() => findParent(tree, node.id!), [tree, node.id]);
  const drawnSurfaceParent = useMemo(() => {
    const finOnTransition = parent && parent !== 'stage' && parent.type === 'transition' && node.type.endsWith('finset');
    return node.type === 'fairing' || finOnTransition ? findParent(resolveTransitionRadii(tree), node.id!) : parent;
  }, [tree, node.id, node.type, parent]);
  const fairingArea = useMemo(() => node.type === 'fairing' ? fairingFrontalArea(tree, node) : 0, [tree, node]);
  const deliveredFairingCd = useMemo(() => node.type === 'fairing' ? fairingDeliveredCd(tree, node) : 0, [tree, node]);
  const fairingCdBlocker = useMemo(() => node.type === 'fairing' && node.id
    ? suppressingAncestor(tree, node.id, 'overrideSubcomponentsCD', 'overrideCD') : null, [tree, node.id, node.type]);
  const protuberanceCdBlocker = useMemo(() => (node.type as string) === 'protuberance' && node.id
    ? suppressingAncestor(tree, node.id, 'overrideSubcomponentsCD', 'overrideCD') : null, [tree, node.id, node.type]);
  const deliveredProtuberanceCd = useMemo(() => (node.type as string) === 'protuberance'
    ? protuberanceDeliveredCd(tree, node) : 0, [tree, node]);
  const dragCopies = node.type === 'fairing' || (node.type as string) === 'protuberance'
    ? enclosingCopyCount(tree, node.id) : 1;
  const dragCopyText = dragCopies > 1 ? ` (in all, ${dragCopies} copies)` : '';
  // The helper caches measured bodies only. Reuse an unmeasured probe here
  // until the tree changes, and defer it until the selected part needs it.
  const needsBodyReference = node.type === 'fairing' || ((node.type as string) === 'protuberance'
    && protuberanceExplicitCd(node) === null
    && (protuberanceClass(node) === 'streamlined' || protuberanceClass(node) === 'streamlinedbase'));
  const panelBody = useMemo(() => needsBodyReference ? bodyDragReference(tree) : null, [tree, needsBodyReference]);
  const selectedProtuberanceCd = useMemo(() => (node.type as string) === 'protuberance'
    ? protuberanceCd(tree, node) : 0, [tree, node]);
  // Keep these walks behind the same picker/field gates as their consumers.
  const presetParentRadius = useMemo(() => showPresets && node.type === 'parachute' && node.id
    ? massObjectParentRadius(tree, node.id) : undefined, [tree, node.id, node.type, showPresets]);
  const motorRoom = useMemo(() => node['motorMount'] === true && node.id
    && FIELDS[node.type]?.some(f => f.key === 'maxMotorLength') ? measureMotorRoom(tree, node.id) : null, [tree, node]);
  const tabFit = useMemo(() => (node.type === 'trapezoidfinset' || node.type === 'freeformfinset'
    || node.type === 'ellipticalfinset') ? finTabFit(node, parent) : null, [node, parent]);
  const wrapTube = node.type === 'bodytube' ? node
    : WRAP_FINS.has(node.type) && parent && parent !== 'stage' && parent.type === 'bodytube' ? parent : null;
  const positionable = POSITIONABLE.has(node.type) && parent !== 'stage';
  // Where the kernel flies it: a part with no position is NOT at Top, 0.
  const pos = positionOf(node);
  // The kernel's length (axialLength), as the drag and the snap ladder read
  // it — a cleared tube is its type's 300 mm, not 200 (audit 2026-09-30).
  const parentLenSi = parent && parent !== 'stage' ? axialLength(parent) : 0.2;

  /**
   * What the 🖨 button offers for this component: its caption, the one line
   * under it, and — only when the part does not fit the configured printer —
   * the segments to pack into a zip. With no printer configured this is the
   * untouched single-STL offer, which is the compatibility guarantee.
   *
   * Memoised because it plans the split and clips the profile; cheap in
   * absolute terms, but this panel re-renders on every keystroke in the fields
   * below and nothing here changes unless the node, the tree or the printer
   * does — the tree, because a ring's size comes from the tube it sits in
   * and that tube's own ancestors (tree/solidContext.ts).
   */
  const printer = prefs.printer;
  const couplerFitNote = useMemo(() => couplerRingFitNote(tree, node, prefs.units), [tree, node, prefs.units]);
  const noParentBore = useMemo(() => (node.type === 'bulkhead' || node.type === 'centeringring'
    || node.type === 'engineblock' || node.type === 'tubecoupler')
    && numOpt(node, 'outerRadius') === undefined
    && solidContextFor(tree, node).parentInnerRadius === 0, [tree, node]);
  const noBoreNote = 'The parent has no bore at this position, so the app cannot size this part. '
    + 'No cut or print file can be made from an automatic diameter here. Move the part to a hollow section or fabricate it separately using measured dimensions.';
  const offAxisRingNote = 'The app cannot lay out this mount’s holes because one centred opening would not fit. Lay out the holes by hand.'
    + (numOpt(node, 'innerRadius') !== undefined ? ' The ring’s stated ID cannot place off-axis holes.' : '');
  const offer = useMemo(
    () => (PRINTABLE.has(node.type)
      ? printOffer(node, solidContextFor(tree, node), toPrinterVolume(printer), printerName(printer), prefs.units)
      : null),
    [tree, node, printer, prefs.units],
  );
  const finPrint = useMemo(() => {
    if (!node.type.endsWith('finset') || node.type === 'tubefinset') return null;
    const ctx = solidContextFor(tree, node);
    const shape = finPrintShape(node, ctx);
    return {
      shape,
      tab: shape.kind === 'shaped' ? shape.tab : finTabSpan(node, finRootChord(node), ctx.tabMaxDepth) !== null,
    };
  }, [tree, node]);

  const lengthSym = prefs.units.length;
  const automaticShoulderEnds = useMemo(() => node.type === 'transition' && (
    num(node, 'foreShoulderLength', 0) > 0 || num(node, 'aftShoulderLength', 0) > 0
  ) && (
    numOpt(node, 'foreRadius') === undefined || numOpt(node, 'aftRadius') === undefined
  ) ? solidContextFor(tree, node) : null, [tree, node]);
  const lenToUi = (si: number) => {
    const value = siToUi('length', lengthSym, si);
    return Math.abs(value) <= 1e-10 ? 0 : value;
  };
  const roundedLenToUi = (si: number) => Number(lenToUi(si).toFixed(6));
  const lenFromUi = (ui: number) => uiToSi('length', lengthSym, ui);
  const massSym = prefs.units.mass;

  // Dec21:S3a-b1: the warning follows the launch figures still awaiting their motor.
  const statedLaunch = includedMotorFigures(node);

  /**
   * The wording of the stated-launch-weight banner below, which depends on
   * WHICH of the two overrides the file actually landed (2026-09-08, from
   * review — the banner said "the launch mass and CG" on the mark alone).
   *
   * The mark follows whichever override landed, not both: `rasaeroFile.ts`
   * writes the mass and the CG on separate paths, and either can be skipped on
   * its own — a stage stating a CG and no usable weight gets the CG alone, and
   * a stage whose CG works out to a place outside its own extent gets the mass
   * alone. Naming a figure that is not on screen sends the reader looking for
   * a blank field.
   */
  // The two overrides as the Overrides fields below show them, and as the
  // kernel reads them: a non-finite value is none (audit row 522).
  const massOverride = numOpt(node, 'overrideMass');
  const cgOverride = numOpt(node, 'overrideCGX');
  const statedMass = statedLaunch?.massKg !== undefined;
  const statedCg = statedLaunch?.cgM !== undefined;
  const statedLaunchCopy = statedMass && statedCg
    ? {
      lead: 'These came from the RASAero file, with the motor still in them.',
      figures: 'They are the launch mass and CG the file states for this stage, and they still include the weight of',
      load: 'and the app takes its weight back out first, and any other motor loaded on this stage clears these figures instead',
      enter: 'Enter what the stage weighs or where it balances with no motor in it. The other figure still includes the motor until you edit it too.',
    }
    : {
      lead: 'This came from the RASAero file, with the motor still in it.',
      figures: `It is the launch ${statedMass ? 'mass' : 'CG'} the file states for this stage, and it still includes${statedMass ? ' the weight of' : ''}`,
      // Without a weight there is nothing to divide by: that motor clears the figure like any other.
      load: statedMass ? 'and the app takes its weight back out first, and any other motor loaded on this stage clears this figure instead'
        : 'or any other on this stage, and the app clears this figure, because it cannot correct it without a stated weight',
      enter: statedMass
        ? 'To replace this figure, enter what the stage weighs with no motor in it.'
        : 'To replace this figure, enter where the stage balances with no motor in it.',
    };

  // Tube-fin collision geometry: N tubes around a body of radius R touch at
  // r = R·sin(π/N)/(1−sin(π/N)). The kernel enforces that only in auto mode
  // (blank radius); explicit values get the same ceiling here so neither the
  // slider nor typing can push the tubes into each other.
  const tubeFinBodyR = node.type === 'tubefinset' && parent && parent !== 'stage'
    && kernelNum(parent, 'outerRadius') > 0
    ? kernelNum(parent, 'outerRadius')
    : null;
  const tubeFinDefaultRadius = node.type === 'tubefinset' && parent && parent !== 'stage' && parent.type === 'bodytube'
    ? tubeFinRadius(node, kernelNum(parent, 'outerRadius')) : undefined;
  const tubeFinDefaultWall = tubeFinDefaultRadius !== undefined && parent && parent !== 'stage'
    ? tubeFinWall(node, tubeFinDefaultRadius,
      kernelNum(parent, parent['filled'] === true ? 'outerRadius' : 'thickness')) : undefined;
  const blankFor = (key: string) => key === 'thickness' && tubeFinDefaultWall !== undefined
    ? tubeFinDefaultWall : blankValue(node.type, key);

  /**
   * Where "in line with a fin" and "between two fins" actually are, for THIS
   * part on THIS parent — or null when the parent carries no fin set and the
   * question has no answer.
   *
   * Buttons, not a persistent snap MODE. Eric asked for "toggles", and a
   * sticky snap is the obvious reading, but it fights the field it sits on: the
   * angle is also a typed number and a slider, and a mode that quietly rewrites
   * what you type is the kind of control people turn off and never turn on
   * again. A one-shot button says exactly what it did, leaves the value
   * editable, and matches what the panel already does elsewhere ("→ all" on
   * finish, the fit-tab button, "🧭 Auto-align fin sets").
   *
   * Candidates include the inline stack and centered pods and boosters, in
   * the same angular frame as the rail and wake checks.
   */
  const snapTargets = useMemo(() => {
    if (typeof parent === 'string' || !parent || !node.id) return null;
    const targets = finSnapAngles(tree, node.id, num(node, 'angleOffset', 0));
    if (!targets) return null;
    const show = (rad: number) => {
      const sym = prefs.units.angle;
      return `${Number(siToUi('angle', sym, rad).toFixed(2))} ${sym}`;
    };
    return {
      ...targets,
      inlineTitle: `Put this in line with the nearest fin (${show(targets.inline)}). A camera shroud here has the fin in shot, and puts that fin in a wake the app does not model; a rail button here fouls the rail.`,
      betweenTitle: targets.between === null ? undefined
        : `Put this midway between two fins (${show(targets.between)}).`,
    };
  }, [tree, node, parent, prefs.units.angle]);

  const definition = (key: string, label: string) => <GlossaryHelp term={fieldTerm(node.type, key)} label={label} />;

  const renderNumeric = (f: FieldDef) => {
    const legacy = LEGACY[f.unit];
    const quantity = legacy.quantity;
    const symbol = quantity ? prefs.units[quantity] : null;
    const asDiameter = f.radius === true && prefs.radiusMode === 'diameter';
    const geomFactor = asDiameter ? 2 : 1; // SI radius ↔ displayed diameter

    const toDisplay = (si: number) => quantity && symbol
      ? siToUi(quantity, symbol, si * geomFactor)
      : si * geomFactor;
    const fromDisplay = (ui: number) => (quantity && symbol
      ? uiToSi(quantity, symbol, ui)
      : ui) / geomFactor;

    // The stored value, if it is one the rocket can fly: a NaN or infinite one
    // shows as blank, with the default it flies in its place (the kernel reads
    // it as absent), rather than as "—" in the box and NaN or Infinity on the
    // slider (audit row 522).
    const raw = numOpt(node, f.key);
    const value = raw !== undefined ? toDisplay(raw) : undefined;

    const { maxSi, maxCount, autoRadiusSi, shapeDefault, limit } = numericFieldRules(node, f, tubeFinBodyR);
    let autoPlaceholder: string | undefined;
    // The exact SI base is converted separately from its rounded display label.
    let autoValue: number | undefined;
    if (autoRadiusSi !== undefined) {
      autoValue = toDisplay(autoRadiusSi);
      autoPlaceholder = `auto: ${fmtSig(autoValue, 3, 3)}`;
    }
    if (shapeDefault !== undefined) autoPlaceholder = `default: ${shapeDefault}`;
    if (node.type === 'tubefinset' && f.key === 'thickness' && raw === undefined) {
      const host = parent && parent !== 'stage' ? parent : undefined;
      const radius = host ? kernelNum(host, 'outerRadius') : 0.012;
      const wall = tubeFinWall(node, tubeFinRadius(node, radius),
        host?.['filled'] === true ? radius : host ? kernelNum(host, 'thickness') : undefined);
      autoValue = toDisplay(wall);
      autoPlaceholder = `auto: ${fmtSig(autoValue, 3, 3)}`;
    }
    // A rail button's five geometry dimensions did not exist as fields before
    // v0.103, so a button in a design saved earlier carries none of them and
    // these boxes come up empty. Empty must not read as "zero": the engine
    // falls back to the kernel constructor (RailButton.java:58-64) exactly as
    // the .ork reader and writer do, and it is that value the rocket is flying.
    // Same idiom as the shape-parameter default above.
    if (node.type === 'railbutton' && raw === undefined) {
      const dflt = f.key === 'innerDiameter'
        ? Math.min(RAILBUTTON_DEFAULTS['innerDiameter']!, railButtonCoupledBounds(node).innerDiameter)
        : RAILBUTTON_DEFAULTS[f.key];
      if (dflt !== undefined) {
        autoValue = toDisplay(dflt);
        autoPlaceholder = `default: ${fmtSig(autoValue, 3, 3)}`;
      }
    }
    // Every other blank that flies ONE known value — a new fin set's cant (0), a
    // new canopy's lines (6), a set saved with no fin count (3) — shows it and
    // steps from it the same way (seam review of audit 2026-09-22; schema.ts
    // `blankValue`). A blank with no such figure keeps no base, so NumField's
    // spinner stays inert on it, as the audit made it.
    if (raw === undefined && autoValue === undefined && autoPlaceholder === undefined) {
      const blank = blankFor(f.key);
      if (blank !== undefined) {
        autoValue = toDisplay(blank);
        autoPlaceholder = `default: ${fmtSig(autoValue, 3, 3)}`;
      }
    }
    // NumField rejects typed values above max — round the display cap up a
    // hair so typing the limit as NumField shows it (three decimals, or three
    // figures below 0.1) still lands; the commit clamp below keeps the stored
    // SI value exactly at the ceiling.
    const inputMaxSi = maxSi ?? (limit?.kind === 'density' ? limit.hmax : undefined);
    const maxUi = f.unit === 'count'
      ? maxCount
      : inputMaxSi !== undefined ? Math.ceil(toDisplay(inputMaxSi) * 1e4) / 1e4 : undefined;
    // Keep the exact rail-button floor: NumField recognizes its displayed
    // minimum and focus seed without admitting other below-minimum drafts.
    const minUi = f.unit === 'count' ? (f.smin ?? 1)
      : ((node.type === 'railbutton' && f.key === 'totalHeight') || f.key === 'radialPosition') && limit
        ? toDisplay(limit.hmin) : undefined;

    const label = asDiameter
      ? f.label.replace(/radius/gi, (m) => (m[0] === 'R' ? 'Diameter' : 'diameter'))
      : f.label;
    /** The accessible name for BOTH controls in this field. The visible
     *  `<label>` is wired to the typed box only — a label names one control —
     *  so the slider needs this, and it begins with the label's own words. */
    const fieldName = quantity ? `${label} (${symbol ?? ''})`.trim() : label;
    const inputId = idFor(f.key);
    const plainSuffix = PLAIN_SUFFIX[f.unit];

    // Step/range are authored in legacy units — convert, then snap the step
    // to a 1-2-5 value so spinners feel sane in any unit.
    const legacyToDisplay = (v: number) => quantity && symbol
      ? siToUi(quantity, symbol, v * legacy.toSI * geomFactor)
      : v * geomFactor;
    // `|| 1`, not `?? 1`: a schema step of ZERO must fall back too. `??`
    // substitutes only for undefined/null, so the one field that declares 0 —
    // schema.ts's `lenMM('spillHoleDiameter', …, 0, 500)` — reached
    // `niceStep(0)`, which returns 1 for any non-positive input. That 1 is in
    // the DISPLAY unit, not the field's legacy mm: with Preferences → Rocket
    // dimensions (`prefs.units.length`) set to m the slider ran 0…0.5 in steps of 1 (one reachable
    // position, no vent settable at all) and one press of ▴ committed a 1 m
    // hole; with 'in' the step was 25.4 mm, with 'ft' 305 mm.
    const step = f.unit === 'count' ? 1 : niceStep(legacyToDisplay(f.step || 1));

    /**
     * One value for this field, in SI, held to every limit a typed value meets.
     * `partner` is the rest of a catalogue fact the conflict marker's "use"
     * takes with it (a canopy's spill hole with its Cd, a material's name with
     * its density) — empty for typing, the slider and the one-shot buttons.
     */
    const commitSi = (si: number, partner: Partial<ComponentNode> = {},
      applyPatch: (patch: Partial<ComponentNode>) => void | boolean = onPatch, editing = false) => {
      let next = f.unit === 'count' ? Math.max(f.smin ?? 1, Math.round(si)) : si;
      if (f.unit === 'count' && maxCount !== undefined) next = Math.min(next, maxCount);
      if (f.unit !== 'count' && maxSi !== undefined) next = Math.min(next, maxSi);
      // Last, so it wins over the cross-field caps above: a tube-fin count the
      // radius caps at 0 is still the kernel's minimum of 1.
      if (limit) next = applyFieldLimit(limit, next);
      // A finite entry can still convert to an infinite one: 1e306 g/cm³ is
      // 1e309 kg/m³, which is Infinity, and applyFieldLimit passes a non-finite
      // value through. Stored, the kernel flew the default density while a
      // saved .ork said density="Infinity" (claim check of the v0.141 notes).
      // NumField's validate check also flags the refused draft (register:
      // "Typed one key at a time, an overflowing density...").
      if (!Number.isFinite(next) || ((f.key === 'density' || f.key === 'filletDensity') && next <= 0)) return false;
      const patch: Partial<ComponentNode> = limitCatalogue({ ...partner, [f.key]: next }, editing);
      // A hand-typed density is no longer the named material's density.
      if (f.key === 'density' && !('materialName' in partner)) patch['materialName'] = undefined;
      if (f.key === 'filletDensity') {
        patch['filletMaterialName'] = undefined;
        patch['filletMaterialGroup'] = undefined;
      }
      if (f.key === 'filletRadius') {
        const before = numericEditBefore(editing, ['filletRadius', 'filletDensity', 'filletMaterialName']);
        return applyPatch({ ...before, ...filletMaterialPatch({ ...node, ...before }, next, patch) });
      }
      return applyPatch(patch);
    };
    // A count's display value IS its SI value (no unit, never a radius).
    const commit = (ui: number, editing: boolean) => commitSi(f.unit === 'count' ? ui : fromDisplay(ui), {},
      patch => onNumericPatch(patch, editing), editing);
    const dragEdit = (node.type === 'parachute' && f.key === 'diameter') || f.key === 'filletRadius'
      || (node.type === 'railbutton' && railButtonDimensionEdit({ [f.key]: undefined })) ? numericEdit : undefined;

    // The conflict marker on this field (tier b), when its catalogue row says otherwise.
    const diff = diffFor(f.key);
    const shownFigure = (si: number): string => (f.unit === 'count'
      ? String(si)
      : `${fmtFieldValue(toDisplay(si), prefs.fieldPrecision)}${symbol ? ` ${symbol}` : plainSuffix ? ` ${plainSuffix}` : ''}`);
    // The figure "use" writes: the row's, as this field flies it. Not the edit's
    // own value for the field, which is blank where the row's figure is the
    // field's blank — an unvented row's spill hole, the shape of 188 shipped
    // canopy rows — and a blank there drew no chip at all for a difference
    // catalogueDifferences had found. Typed, that figure is "0 = none".
    const want = diff ? markerNumber(diff.want) : undefined;
    const catalogueChip = diff && want !== undefined && (() => {
      const figure = shownFigure(want);
      const haveNum = markerNumber(diff.have);
      const have = diff.have === undefined ? 'the automatic value'
        : haveNum !== undefined ? shownFigure(haveNum) : String(diff.have);
      // A material density is named with its material, which "use" takes too.
      const named = (n: unknown, v: string) => (typeof n === 'string' && n ? `${n}, ${v}` : v);
      const tip = f.key === 'density'
        ? catalogueTip(diff, named(diff.patch['materialName'], figure), named(node['materialName'], have))
        : catalogueTip(diff, figure, have);
      const partner = Object.fromEntries(Object.entries(diff.patch).filter(([k]) => k !== f.key));
      return (
        <CatalogueChip figure={figure} label={plainLabel(label)} tip={tip} focusId={inputId}
          onUse={() => commitSi(want, partner, onCommitPatch)} />
      );
    })();

    // Negative input is valid only where the schema's slider dips below zero
    // (sweep, cant angle) — dimensions and counts reject a typed minus sign.
    const allowNegative = f.smin !== undefined && f.smin < 0;

    // K15 (open-items.md): blank still flies zero; this is a one-shot edit,
    // through the typed field's limits and undo path. Solid parts have no wall.
    const shoulderLengthKey = f.key === 'shoulderThickness'
      ? 'shoulderLength'
      : f.key === 'foreShoulderThickness' || f.key === 'aftShoulderThickness'
        ? f.key.replace('Thickness', 'Length') : undefined;
    const emptyShoulder = shoulderLengthKey !== undefined && (raw === undefined || raw === 0)
      && num(node, shoulderLengthKey, 0) > 0 && node['filled'] !== true;
    const wall = numOpt(node, 'thickness') ?? blankFor('thickness') ?? 0;
    const wallLabel = noticeQuantity('length', wall, prefs.units);

    let shoulderNotice;
    if (raw !== undefined && (f.key === 'shoulderRadius' || f.key === 'foreShoulderRadius' || f.key === 'aftShoulderRadius')) {
      const end = f.key === 'foreShoulderRadius' ? 'fore' : 'aft';
      const prefix = f.key === 'shoulderRadius' ? '' : end;
      const length = num(node, f.key.replace('Radius', 'Length'), 0);
      const shoulderWall = num(node, f.key.replace('Radius', 'Thickness'), 0);
      // OpenRocket 24.12 Transition.MINFEATURE. Either end can enable both
      // caps, but only an end longer than this contributes its own wall.
      const minimumFlightLength = 0.001;
      const otherLength = node.type === 'transition'
        ? num(node, end === 'fore' ? 'aftShoulderLength' : 'foreShoulderLength', 0) : 0;
      // ComponentFactory clamps shoulders before attaching the part, when an
      // automatic transition end still uses the default radius. The printable STL
      // resolves the neighbours before applying its own clamp.
      const flightLimit = node.type === 'nosecone' ? kernelNum(node, 'aftRadius') : displayTransitionEnds(node)[end];
      const capUsesRadius = otherLength > minimumFlightLength && shoulderWall < Math.min(raw, flightLimit)
        && node[f.key.replace('Radius', 'Capped')] === true;
      const usesFlightRadius = shoulderWall > 0 && (length > minimumFlightLength || capUsesRadius);
      const meshLimit = length > 0 ? printableShoulderEndRadius(node, automaticShoulderEnds ?? {}, prefix) : undefined;
      const flightClamped = usesFlightRadius && raw > flightLimit && !noticeEqual(raw, flightLimit);
      const meshClamped = meshLimit !== undefined && raw - meshLimit > MESH_CLAMP_TOLERANCE_M;
      if (flightClamped || meshClamped) {
        const size = asDiameter ? 'diameter' : 'radius';
        const printedRadius = meshLimit === undefined ? undefined : printableShoulderRadius(node, prefix, meshLimit);
        shoulderNotice = <Note as="p" tier="caution" id={idFor(`${f.key}-shoulder-limit`)}>
          {flightClamped && <>The simulation uses a {lengthFigure(flightLimit * geomFactor)} {size} to calculate this shoulder’s mass and balance.{' '}</>}
          {printedRadius === undefined
            ? <>The STL for printing export leaves out this shoulder.{' '}</>
            : !meshClamped
              ? <>The STL for printing export keeps the entered shoulder size.{' '}</>
              : flightClamped && noticeEqual(printedRadius, flightLimit)
              ? <>The STL for printing export uses the same limit.{' '}</>
              : <>The STL for printing export limits the shoulder’s {size} to {lengthFigure(printedRadius * geomFactor)}.{' '}</>}
          The design keeps the entered value. Check the actual shoulder and tube before building.
        </Note>;
      }
    }
    const bulk = KERNEL_DEFAULT_MATERIALS.bulk;
    const densityHint = raw !== undefined && raw <= 0 && massOverride === undefined
      && (f.key === 'density' || (f.key === 'filletDensity' && num(node, 'filletRadius', 0) > 0))
      && !(node.id && suppressingAncestor(tree, node.id, 'overrideSubcomponentsMass', 'overrideMass'))
      ? `A density of ${noticeNumber(siToUi('density', prefs.units.density, raw))} cannot be flown: the simulation uses ${noticeNumber(siToUi('density', prefs.units.density, bulk.density))} ${prefs.units.density} (${bulk.name}).`
      : undefined;
    const describedBy = [
      (emptyShoulder || f.help) && idFor(`${f.key}-hint`),
      shoulderNotice && idFor(`${f.key}-shoulder-limit`),
      densityHint && idFor(`${f.key}-fallback`),
    ].filter(Boolean).join(' ') || undefined;

    const fieldLabel = (
      <div className="field-label-help"><label htmlFor={inputId}>
        {label}
        {quantity ? <> <UnitChip quantity={quantity} /></> : plainSuffix && ` (${plainSuffix})`}
      </label>{definition(f.key, plainLabel(label))}</div>
    );

    return (
      <div className="field" key={f.key}>
        {/* The snap buttons sit BESIDE the label, never inside it: a button
            inside a label is that label's control, so a click on the words
            would press it (see `uid`). */}
        {f.key === 'angleOffset' && snapTargets ? (
          <div>
            {fieldLabel}
            {' '}
            <button className="finish-all-btn" title={snapTargets.inlineTitle}
              onClick={() => onCommitPatch({ angleOffset: snapTargets.inline })}>
              ▲ on a fin
            </button>
            {' '}
            {snapTargets.between !== null && (
              <button className="finish-all-btn" title={snapTargets.betweenTitle}
                onClick={() => onCommitPatch({ angleOffset: snapTargets.between })}>
                ⟂ between fins
              </button>
            )}
          </div>
        ) : fieldLabel}
        <NumField
          {...numericEdit}
          id={inputId}
          ariaLabel={fieldName}
          describedBy={describedBy}
          value={value}
          step={step}
          allowNegative={allowNegative}
          integer={f.unit === 'count'}
          min={minUi}
          max={maxUi}
          validate={(v) => {
            const si = fromDisplay(v);
            return Number.isFinite(si) && ((f.key !== 'density' && f.key !== 'filletDensity') || si > 0);
          }}
          clampToMax={f.unit === 'count'}
          // A blank shoulder wall flies as zero: the box SAYS the effective
          // zero rather than leaving a blank and a footnote (D7 §5, P04).
          placeholder={emptyShoulder && raw === undefined ? 'flies as 0' : autoPlaceholder}
          autoValue={autoValue}
          // Only a field whose blank MEANS something can be cleared; on any
          // other, an emptied box commits nothing and reverts on blur
          // (FieldDef.optional).
          nullable={f.optional === true}
          onCommit={(v, editing) => {
            if (v === null) {
              const clear = { [f.key]: undefined };
              const rail = node.type === 'railbutton';
              return onNumericPatch(rail ? limitCatalogue(clear, editing) : clear, editing, rail);
            }
            return commit(v, editing);
          }}
        />
        {catalogueChip}
        {shoulderNotice}
        {densityHint && <p className="hint" id={idFor(`${f.key}-fallback`)}>{densityHint}</p>}
        {f.help && <p className="hint" id={idFor(`${f.key}-hint`)}>{f.help}</p>}
        {emptyShoulder && (
          <p className="hint" id={idFor(`${f.key}-hint`)}>
            Blank flies as 0 — this shoulder weighs nothing.
            {wall > 0 && <> A shoulder’s wall is usually the part’s wall thickness ({wallLabel}).{' '}
              <button type="button" className="finish-all-btn"
                onClick={event => {
                  handoffFocusAfterCommit(event.currentTarget, () => commitSi(wall, {}, onCommitPatch), () => document.getElementById(inputId));
                }}>Use {wallLabel}</button>
            </>}
          </p>
        )}
        {f.smin !== undefined && f.smax !== undefined && value !== undefined && (
          <ValueSlider
            ariaLabel={fieldName}
            value={value}
            min={f.unit === 'count' ? f.smin : legacyToDisplay(f.smin)}
            max={Math.min(
              f.unit === 'count' ? f.smax : legacyToDisplay(f.smax),
              maxUi ?? Infinity,
            )}
            step={step}
            dragEdit={dragEdit}
            onChange={(ui, pointer) => commit(ui, pointer && dragEdit !== undefined)}
          />
        )}
      </div>
    );
  };

  const ringCopies = node.type === 'centeringring' || node.type === 'bulkhead' ? lineInstanceCount(node) : 1;
  return (
    <div className="panel">
      <h2 className="field-label-help">{DISPLAY_NAME[node.type]} <GlossaryHelp term={componentTerm(node.type)} label={DISPLAY_NAME[node.type]} /></h2>
      {info && (
        <p className="comp-stats">
          this component: {fmtSi('length', lengthSym, info.length, 3)} {lengthSym}
          {' · '}{fmtSi('mass', massSym, info.mass)} {massSym}
          {node.type.endsWith('finset') ? ' (all fins)' : ''}
          {ringCopies > 1 ? ` (all ${ringCopies} copies)` : ''}
          {massWithChildrenKg != null && (
            <>{' \u00b7 '}{fmtSi('mass', massSym, massWithChildrenKg)} {massSym} with children</>
          )}
          {' · '}CG {fmtSi('length', lengthSym, info.cgX, 3)} {lengthSym} from its front
          {' · '}starts {fmtSi('length', lengthSym, info.positionX, 3)} {lengthSym} from nose
        </p>
      )}
      <div className="field">
        {/* The label is wired by htmlFor, and the explicit aria-label stays:
            these two were once announced as a bare "edit text" and "color
            picker", and every other control in the panel carries one. */}
        <div className="field-label-help"><label htmlFor={idFor('name')}>Name</label>{definition('name', 'Name')}</div>
        <input id={idFor('name')} aria-label="Component name"
          readOnly={!!chargeLink} aria-describedby={deploymentCharge ? idFor('charge-help') : undefined}
          value={node.name ?? ''} onChange={(e) => { if (!chargeLink) onPatch({ name: e.target.value }); }} />
        {deploymentCharge && <p className="hint" id={idFor('charge-help')}>{chargeLink
          ? `Named after its ${chargeLink.device.type}. Change its weight, altimeter and note in Recovery on Motors & Configuration. To give it to another ${chargeLink.device.type}, remove it there and add a new one.`
          : 'Assign this charge in Recovery on Motors & Configuration.'}</p>}
      </div>
      <div className="field" style={{ marginTop: 8 }}>
        <label htmlFor={idFor('comment')}>Comment</label>
        <textarea id={idFor('comment')} aria-label="Part comment"
          rows={Math.max(4, Math.min(16, typeof node['comment'] === 'string' ? node['comment'].split('\n').length : 4))}
          value={typeof node['comment'] === 'string' ? node['comment'] : ''}
          onChange={(e) => onPatch({ comment: e.target.value || undefined })} />
        <p className="hint">Saved with this part in .ork. Comments do not affect a flight.</p>
      </div>
      {CONTAINER_TYPES.has(node.type) && onApplyFinish && <ScopedSurfaceFinish nodes={[node]} onChange={onApplyFinish} />}
      {KIND_FOR_TYPE[node.type] && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
        <button className="file-btn" style={{ flex: '1 1 230px' }}
          onClick={() => setShowPresets(true)}>
          📦 Choose from preset database…
        </button>
        <button className="file-btn" style={{ flex: '1 1 160px' }} onClick={() => setSaveMyPart(true)}>☆ Save as My part…</button>
        </div>
      )}
      {saveMyPart && <SaveMyPartDialog node={node} onSaved={(name, note) => {
        setSavedPartTier(note ? 'caution' : 'information');
        setSavedPartNote(`Saved ${noteField(name)} in this browser.${note ? ` ${note}` : ''}`);
      }} onClose={() => {
        setSaveMyPart(false);
        setPickerCloses((n) => n + 1);
      }} />}
      {(linked || detachNote) && (
        <>
          {/* Tier (c): the row this part is linked to, with Detach — and the
              marker for any figure that has no box of its own in this panel
              (a coupler's outside diameter, a lug's material). */}
          {linked && (
            <div className="catalogue-line">
              <span>
                Catalogue: <strong>{rowName}</strong>
                {catalogueIsCurrent && !catalogueFailed && !row && (match
                  ? (match.customCollision
                    ? ' — this part number has several definitions in My parts. Give them different part numbers to tell them apart.'
                    : ' — this part number has several sizes or shapes. Check the actual part dimensions before using catalogue values.')
                  : ' — not in this browser’s catalogue, so nothing here is compared with it')}
              </span>
              <span role="status">{catalogueFailed && 'The parts catalogue could not be loaded, so nothing here is compared with it.'}
                {catalogueChunkFailed && ` ${CHUNK_LOAD_GUIDANCE}`}</span>
              {catalogueFailed && !catalogueChunkFailed && <button type="button" className="finish-all-btn" onClick={event => {
                handoffFocusAfterCommit(event.currentTarget, () => setRead(null), () => document.getElementById(idFor('detach')));
              }}>Retry</button>}
              <button type="button" className="finish-all-btn" id={idFor('detach')} onClick={event => {
                handoffFocusAfterCommit(event.currentTarget, detach, () => document.getElementById(idFor('name')));
              }}
                aria-label={`Detach from the catalogue: ${rowName}`}
                title="Unlink this part from its catalogue row. Every value stays as it is; the part is no longer compared with the catalogue.">
                Detach
              </button>
              {diffs.filter((d) => !placed.has(d.key)).map((d) => {
                const radius = /Radius$/.test(d.key);
                const asDia = radius && prefs.radiusMode === 'diameter';
                const words = asDia ? d.words.replace(/radius/g, 'diameter') : d.words;
                const fig = (v: unknown): string => {
                  if (typeof v !== 'number') return String(v);
                  if (d.key === 'density') {
                    return `${fmtFieldValue(siToUi('density', prefs.units.density, v), prefs.fieldPrecision)} ${prefs.units.density}`;
                  }
                  return /Radius$|^length$|Length$|^thickness$/.test(d.key) ? lengthFigure(asDia ? v * 2 : v) : fmtFieldValue(v, prefs.fieldPrecision);
                };
                const figure = fig(d.want);
                const warning = d.key === 'outerRadius' && row?.kind === 'CenteringRing' && isBundledPreset(row)
                  ? ringDiameterWarning(row, prefs.units.length) : undefined;
                return (
                  <span key={d.key} className="catalogue-diff-item">
                    {words}:{' '}
                    <CatalogueChip figure={figure} label={words} focusId={idFor('detach')}
                      tip={catalogueTip(d, figure, d.have === undefined ? 'nothing stated' : fig(d.have))}
                      onUse={() => {
                        if (warning) {
                          showPresetNote(node, warning);
                          return;
                        }
                        onCommitPatch(limitCatalogue(d.patch));
                      }} />
                  </span>
                );
              })}
            </div>
          )}
          {/* Mounted while the part is linked, so Detach's sentence lands in a
              live region that already exists (PresetPicker's note, for why). */}
          <div role="status" className={detachNote ? undefined : 'sr-only'}>
            {detachNote && <p className="print-note">{detachNote}</p>}
          </div>
        </>
      )}
      <div role="status">{savedPartNote && <Note as="p" tier={savedPartTier} className="hint">{savedPartNote}</Note>}</div>
        <Note as="p" tier={presetNote ? 'caution' : 'information'} className={presetNote ? 'print-note print-note-warn' : 'sr-only'} role="status">
          {presetNote}
        </Note>
      {(node.type === 'trapezoidfinset' || node.type === 'ellipticalfinset'
        || node.type === 'freeformfinset') && (
        <FinTemplateMenu onPick={async (format: FinTemplateFormat) => {
          const setExportNote = beginExport();
          // The exporters' context, so the paper tab is clamped to the body
          // radius exactly as the ✂ and 🖨 files clamp theirs.
          let svg: string;
          try {
            svg = finTemplateSvg(node, rocketDisplayName(tree.name), solidContextFor(tree, node),
              format === 'svg-transparent' ? 'transparent' : 'white', prefs.units, tree);
          } catch {
            setExportNote(finCutNote(node, solidContextFor(tree, node))
              ?? 'Could not export this fin template. Check the outline in the fin editor before exporting.');
            return;
          }
          const stem = `${safeName(node.name ?? 'fin', 'fin')}-template`;
          if (format === 'svg-white' || format === 'svg-transparent') {
            try {
              await downloadBlob(new Blob([svg], { type: 'image/svg+xml' }),
                `${stem}${format === 'svg-transparent' ? '-transparent' : ''}.svg`, 'SVG cut template');
            } catch (e) {
              setExportNote(`SVG export failed: ${noteText(e instanceof Error ? e.message : String(e))}`);
            }
            return;
          }
          // The raster is the WHITE svg drawn on svgToImage's white canvas, at
          // a width that puts FIN_TEMPLATE_DPI pixels in every inch of the
          // page, with that resolution written into the file (rasterDpi.ts)
          // and its name, so an import at that resolution is 1:1.
          let sizeContext = '';
          const receiveFallback = captureExportDownloadFallback();
          try {
            const { width, height } = finTemplatePixelSize(svg);
            if (rasterLimitProblem(width, height)) {
              sizeContext = ` (at ${width} x ${height} px it is above 16 million pixels in total or 8192 pixels on either side, which many browsers cannot draw at 300 dpi)`;
            }
            const img = await svgToImage(svg, width, format, height);
            const bytes = withDpi(new Uint8Array(await img.arrayBuffer()), format, FIN_TEMPLATE_DPI);
            await downloadBlob(new Blob([bytes as BlobPart], { type: `image/${format}` }),
              `${stem}-${FIN_TEMPLATE_DPI}dpi.${format === 'png' ? 'png' : 'jpg'}`,
              `${format === 'png' ? 'PNG' : 'JPG'} cut template`, receiveFallback);
          } catch (e) {
            setExportNote(`Could not draw the fin template as an image: ${noteText(e instanceof Error ? e.message : String(e))}${sizeContext}`
              + ' — the SVG options still work.');
          }
        }} />
      )}
      {wrapTube && (
        <MemoTubeWrapMenu key={node.id} tree={tree} tube={wrapTube} />
      )}
      {wrapTube && WRAP_FINS.has(node.type) && (
        <FinAlignmentJigMenu key={`jig-${node.id ?? ''}`} tree={tree} tube={wrapTube} fin={node} />
      )}
      {couplerFitNote && (
        <Note as="p" tier="caution" className="print-note print-note-warn">
          {couplerFitNote}
        </Note>
      )}
      {PAPER_TEMPLATE_TYPES.has(node.type) && <PaperTemplateButton key={node.id} tree={tree} node={node} />}
      {DXF_CUTTABLE.has(node.type) && (
        // Scissors, NOT the 📐 the fin-template button above already owns. The
        // two sit adjacent, and with a shared glyph a user scanning for the
        // laser export stops at the print-and-trace template instead.
        <button className="file-btn" style={{ marginTop: 6, width: '100%' }}
          // audit 2026-10-11, CR-3/CR-5: use the dialog label and drawing-unit word.
          title={`Flat 1:1 cut profile as R12 DXF in ${dxfUnitWord(dxfUnitFor(prefs.units.length))} — it follows your ${QUANTITY_LABEL.length} unit (Preferences → Units of measure): inches for in or ft, millimetres otherwise. For laser/router/waterjet CAM and Fusion 360 sketch import. Fin sets export ONE fin with one closed contour per disconnected region; a through-the-wall tab joins regions only where it touches them (airfoil shaping, cant and sweep-into-the-tube are NOT represented); rings, bulkheads and couplers take their own stated diameter, else the bore of the tube, coupler, nose or transition they sit in (the label says so when neither can be found), and a centering ring's bore from its own stated ID, else the motor mount. Cut geometry is on the CUT layer only — REFERENCE (root chord, centre marks) and TEXT are guides; switch them off before cutting.`}
          onClick={() => { void (async () => {
            const setExportNote = beginExport();
            try {
              const omitted = finMeshOmissionNotice(node);
              if (omitted) { setExportNote(omitted); return; }
              const dxf = componentDxf(node, solidContextFor(tree, node), rocketDisplayName(tree.name),
                dxfUnitFor(prefs.units.length), tree);
              // Report the same contour refusal as the print button, along with
              // the ring-specific reasons for a missing DXF.
              if (!dxf) {
                const ctx = solidContextFor(tree, node);
                setExportNote(unusableStatedRingBore(node, ctx) ? UNUSABLE_RING_BORE_NOTE
                  : node.type === 'centeringring' && centeringRingBore(node, ctx, ringOuterRadius(node, ctx).r) === null
                  ? ctx.mountCouplerTooWide
                    ? ctx.mountOuterRadius !== undefined
                      ? "No DXF: a tube held in a coupler is wider than the ring's direct mount tube. The app cannot lay out the holes for this ring. Lay out the holes by hand before cutting."
                      : "No DXF: a tube held in a coupler is wider than this ring's hole. The tube cannot pass through it. Check the tube and hole dimensions before cutting."
                    : offAxisRingNote
                  : noParentBore ? noBoreNote
                  : finCutNote(node, ctx) ?? 'Nothing to cut for this component.');
                return;
              }
              await downloadBlob(new Blob([dxf.text], { type: DXF_MIME }),
                `${safeName(node.name ?? dxf.label, safeName(dxf.label))}-cut.dxf`, 'DXF cut profile');
            } catch (e) {
              setExportNote(`DXF export failed: ${noteText(e instanceof Error ? e.message : String(e))}`);
            }
          })(); }}>
          ✂ DXF (CNC/laser, 1:1)
        </button>
      )}
      {PRINTABLE.has(node.type) && (
        <>
          <button className="file-btn" style={{ marginTop: 6, width: '100%' }}
            title={offer?.kind === 'split'
              ? 'This part is taller than your printer, so it exports as a ZIP: one STL per segment plus a README with the print orientation, the glue, and the shrinkage rule that decides whether the halves fit each other. Each cut adds a tapered spigot and a flat land — the land sets the assembled length, so nothing is lost at the joint.'
              : finPrint?.shape.kind === 'refused' && finPrint.shape.reason === 'touching-lobes'
                ? TOUCHING_FIN_LOBES_NOTE
                : `Watertight solid STL in millimetres, ready to slice. Hollow noses/transitions include shoulders and end caps at your wall thickness (one with no usable shoulder wall is left out, as the note under this button says); fin sets export ONE fin with its tab — a rounded or airfoil fin carries its cross-section with sharp edges thickened to a printable ${noticeQuantity('length', 0.0004, prefs.units)} and a flat tab, except that a printable outline with more than one chord at some height (a W or hook, as drawn or as seated on the body), a step in its leading or trailing edge, or stock no thicker than ${noticeQuantity('length', 0.0004, prefs.units)} prints as the flat prism, as the note under this button says; a square fin is a flat prism, and neither bakes in cant or prints root fillets; rings, bulkheads and couplers take their own stated diameter, else the bore of the tube, coupler, nose or transition they sit in (a warning appears under this button when neither can be found). Verify fit before a long print.`}
            // eslint-disable-next-line @typescript-eslint/no-misused-promises -- every await is inside the try below, whose catch reports into exportNote, so the promise React drops cannot reject
            onClick={async () => {
              const setExportNote = beginExport();
              const omitted = finMeshOmissionNotice(node);
              if (omitted) { setExportNote(omitted); return; }
              // Every await below can reject — the mesher, the print-pack
              // builder, a lazily loaded chunk offline — and a rejection here
              // was unhandled: the same silently dead button the null case
              // below exists to prevent. It says why, in the same note
              // (audit 2026-09-22).
              const receiveFallback = captureExportDownloadFallback();
              try {
                // Split path: a zip of segments. Everything else — no printer, a
                // part that fits, a part that cannot be split — takes the single
                // STL path below, byte-for-byte and filename-for-filename what
                // this button has always produced.
                if (offer?.kind === 'split' && offer.split) {
                  const vol = toPrinterVolume(printer);
                  if (!vol) return;
                  const name = nameOr(node, offer.split.label);
                  const pack = await buildPrintPack(offer.split, name, vol, printerName(printer), prefs.units);
                  await downloadBlob(new Blob([pack.bytes as BlobPart], { type: ZIP_MIME }),
                    pack.filename, 'ZIP of printable segments', receiveFallback);
                } else {
                  const ctx = solidContextFor(tree, node);
                  const solid = await componentSolid(node, ctx);
                  // componentSolid now returns null for a fin whose planform is
                  // unusable as well as for a type that is not printable, and a
                  // button that silently does nothing reads as a broken button.
                  if (!solid) {
                    const loop = componentLoop(node, ctx);
                    const fin = finPrintShape(node, ctx);
                    setExportNote(unusableStatedRingBore(node, ctx) ? UNUSABLE_RING_BORE_NOTE
                      : node.type === 'centeringring' && centeringRingBore(node, ctx, ringOuterRadius(node, ctx).r) === null
                      ? ctx.mountCouplerTooWide
                        ? ctx.mountOuterRadius !== undefined
                          ? "No STL: a tube held in a coupler is wider than the ring's direct mount tube. The app cannot lay out the holes for this ring. Lay out the holes by hand before printing."
                          : "No STL: a tube held in a coupler is wider than this ring's hole. The tube cannot pass through it. Check the tube and hole dimensions before printing."
                        : offAxisRingNote
                      : noParentBore ? noBoreNote
                      : node.type === 'tubefinset' && numOpt(node, 'outerRadius') === 0
                      ? `This tube-fin set has an Outer ${prefs.radiusMode} of 0, so there is nothing to print — `
                        + `clear the field for automatic sizing or enter a ${prefs.radiusMode}.`
                      : loop && !hasPrintableRevolvedVolume(loop.loop) ? NO_PRINTABLE_VOLUME_NOTE
                      : fin.kind === 'refused' && fin.reason === 'thickness' ? FIN_STL_THICKNESS_NOTE
                      : fin.kind === 'refused' && fin.reason === 'touching-lobes' ? TOUCHING_FIN_LOBES_NOTE
                      : finCutNote(node, ctx) ?? 'Nothing to export for this component.');
                    return;
                  }
                  // Loaded on click: stlExport imports the whole three.js
                  // namespace, and this panel renders on the design screen.
                  const { solidToStl, STL_MIME } = await import('../services/stlExport.js');
                  const stl = solidToStl(solid.mesh, nameOr(node, solid.label));
                  const outcome = await downloadBlobWithOutcome(new Blob([stl as BlobPart], { type: STL_MIME }),
                    `${safeName(node.name ?? solid.label, safeName(solid.label))}-print.stl`, 'STL 3D print', receiveFallback);
                  if (outcome.kind !== 'cancelled' && node.type.endsWith('finset') && node.type !== 'tubefinset') {
                    const points = finPlanformPoints(node);
                    const mounted = node.type === 'freeformfinset' && ctx.finMount;
                    const rooted = points && Math.abs(points[0]![1]) <= 1e-7 && Math.abs(points.at(-1)![1]) <= 1e-7;
                    const tab = mounted || rooted ? finTabSpan(node, finRootChord(node), ctx.tabMaxDepth) : null;
                    const caution = finTabCutNote(node, tab, prefs.units.length, ctx.tabMaxDepth);
                    if (caution) setExportNote({ caution });
                  }
                }
              } catch (e) {
                setExportNote(isChunkLoadError(e)
                  ? `The export code could not be downloaded. ${CHUNK_LOAD_GUIDANCE}`
                  : `Couldn't export this part: ${noteText(e instanceof Error ? e.message : String(e))}`);
              }
            }}>
            {offer?.button ?? SINGLE_BUTTON}
          </button>
          {noParentBore && <p className="print-note print-note-warn">{noBoreNote}</p>}
          {offer?.note && (
            <p className={offer.tone === 'warn' ? 'print-note print-note-warn' : 'print-note'}>
              {offer.note}
            </p>
          )}
          {/* What the fin print holds sits WITH the export choice, readable,
              not only in the button's tooltip (D7 §5, P11): the section it
              carries and its printable edge, the flat-prism fallback, or the
              reason the export was refused (N062 §3). */}
          {finPrint && (
            <FinPrintScope node={node} lengthSym={lengthSym} {...finPrint} />
          )}
          {/* Always mounted (audit 2026-09-22): an alert inserted with its text
              already in place is announced unreliably. */}
          <div className="part-export-alert" role="alert">
            {exportNote && (
              <Note as="p" tier={typeof exportNote === 'string' ? 'danger' : 'caution'} className="print-note print-note-warn">
                {typeof exportNote === 'string' ? exportNote : exportNote.caution}
              </Note>
            )}
          </div>
        </>
      )}
      {onAutoAlignFins && node.type.endsWith('finset') && parent && parent !== 'stage'
        && (parent.children ?? []).filter((c) => c.type.endsWith('finset')).length >= 2 && (
        <button className="file-btn" style={{ marginTop: 6, width: '100%' }}
          title="Rotates this tube's overlapping fin sets when a turn improves clearance"
          onClick={() => onAutoAlignFins(parent.id!)}>
          🧭 Auto-align fin sets
        </button>
      )}
      {(() => {
        if (node.type !== 'launchlug' && node.type !== 'railbutton' && !node.type.endsWith('finset')) return null;
        const notice = surfaceOmissionNotice(node, drawnSurfaceParent === 'stage' ? undefined : drawnSurfaceParent ?? undefined);
        return notice && <Note as="p" tier="caution">{notice}</Note>;
      })()}
      {node.type === 'railbutton' && (() => {
        // One-shot AUTO-PLACE: the pair across the CG and an inch off the
        // tail — the rule is services/railButtonPlacement.ts; the words are here.
        if (!completeLoadout || unresolvedLoadout) return <button className="file-btn" style={{ marginTop: 6, width: '100%' }} disabled
          title={`Auto-place unavailable: ${unresolvedLoadout ?? 'motor omitted from build'}, so the loaded CG is unavailable. Keep the current placement or place the buttons by hand. Resolve the motor before using Auto-place.`}>
          📍 Auto-place rail buttons
        </button>;
        if (!rocketInfo || !info || !parent || parent === 'stage') return null;
        if (!hasLoadedCg(rocketInfo)) return <button className="file-btn" style={{ marginTop: 6, width: '100%' }} disabled
          title={rocketInfo.mass === 0
            ? 'A design with zero loaded mass has no CG. Place the buttons by hand.'
            : 'The loaded CG is unavailable. Place the buttons by hand.'}>
          📍 Auto-place rail buttons
        </button>;
        const at = railButtonPlacement(node, {
          rocketLength: rocketInfo.length, cg: rocketInfo.cg, positionX: info.positionX, parentLength: parentLenSi,
        });
        const mm = (m: number, parenthesized = false) => noticeQuantity('length', m, prefs.units, { parenthesized });
        const [fwd, start] = noticeComparison('length', at.fwdX, at.parentStart, prefs.units, { parenthesized: true });
        const [aft, end] = noticeComparison('length', at.aftX, at.parentEnd, prefs.units, { parenthesized: true });
        return (
          <button className="file-btn" style={{ marginTop: 6, width: '100%' }}
            disabled={!at.feasible}
            title={at.feasible
              ? `Places two buttons: forward one at the CG (${mm(at.fwdX, true)} — the loaded CG when a motor is loaded), aft one ${mm(RAIL_BUTTON_AFT_GAP)} from the aft end. Press again after the CG moves; typed values always win afterwards.`
              : !at.fits
                ? `The button pair does not fit this tube (they want ${fwd.startsWith('just ') ? at.fwdX < at.parentStart ? 'just before this tube' : 'just inside this tube' : fwd}–${aft.startsWith('just ') ? at.aftX > at.parentEnd ? 'just after this tube' : 'just inside this tube' : aft} from the nose; this tube spans ${start}–${end}). Move the rail button to the tube that spans the CG and the aft end, or place them by hand.`
                : `The CG is too close to the aft button, placed ${noticeQuantity('length', RAIL_BUTTON_AFT_GAP, prefs.units, { defined: { value: 1, symbol: 'in' } })} from the aft end. The gap between button centers must exceed the button's outside diameter and ${mm(RAIL_BUTTON_MIN_SPACING)}. Place them by hand.`}
            onClick={() => onCommitPatch(at.patch as Partial<ComponentNode>)}>
            📍 Auto-place rail buttons
          </button>
        );
      })()}
      {showPresets && (
        <PresetPicker type={node.type} node={node}
          parentRadius={presetParentRadius}
          onApply={applyPreset} onClose={() => {
          setShowPresets(false);
          // Its CSV import may have added the very row this part names.
          setPickerCloses((n) => n + 1);
        }} />
      )}
      {/* N045 construction marks use fixed black ink on white backing, rather than a paint colour. */}
      {(node.type as string) !== 'tubehole' && <div className="field" style={{ marginTop: 6 }}>
        <div className="field-label-help"><label htmlFor={idFor('color')}>Color (2D/3D display)</label>{definition('color', 'Color')}</div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <input type="color" id={idFor('color')} aria-label="Component color" style={{ width: 44, padding: 2, height: 26 }}
            value={typeof node['color'] === 'string' ? (node['color'] as string) : '#d5d2cb'}
            onChange={(e) => onPatch({ color: e.target.value })} />
          {COLOR_PRESETS.map((c) => (
            <button key={c} className="color-swatch" style={{ background: c }}
              title={c} aria-label={`Set color ${c}`}
              onClick={() => onPatch({ color: c })} />
          ))}
          {typeof node['color'] === 'string' && (
            <button className="file-btn" onClick={event => {
              handoffFocusAfterCommit(event.currentTarget, () => onPatch({ color: undefined }), () => document.getElementById(idFor('color')));
            }}>reset</button>
          )}
        </div>
      </div>}
      {(node.type as string) === 'tubehole' && (
        <Note as="p" tier="information" className="hint">{TUBE_HOLE_ADVICE} Saved as app data in .ork. Desktop OpenRocket ignores these marks and may drop them when saving.</Note>
      )}
      <div className="field-grid" style={{ marginTop: 8 }}>
        {fields.map((f) => {
          const restoredRadial = (node.type === 'podset' || node.type === 'parallelstage')
            && (node['radiusMethod'] === 'surface' || node['radiusMethod'] === 'coaxial');
          if (f.key === 'radiusOffset' && restoredRadial) return null;
          if (f.key === 'maxMotorLength') {
            // Edited ONLY here, on the physical mount, with its Estimate
            // (CFG-SPEC A4); the motor card shows it read-only.
            return node['motorMount'] === true ? <MotorLengthField key={f.key}
              definition={definition(f.key, 'Max motor length')}
              inputId={node.id ? `design-motor-length-${node.id}` : undefined}
              mountName={mountName(node)} value={motorLengthLimit(node)}
              room={motorRoom} noBore={noBoreReason(node)}
              numericEdit={numericEdit}
              onCommit={(value, editing) => onNumericPatch(limitPatch(node, { maxMotorLength: value }), editing === true)}
              onEstimate={(value) => onCommitPatch(limitPatch(node, { maxMotorLength: value }))} /> : null;
          }
          // Where these are edited moved to Motors & Configuration (ruling
          // D2a); the data, schema and file formats are unchanged.
          if (f.key === 'deployEvent' || f.key === 'separationEvent') {
            return <DesignFlightSetting key={f.key} tree={tree} node={node} context={flight} />;
          }
          if (FLIGHT_SETTING_KEYS.has(f.key)) return null;
          if (f.key === 'nozzleExitDiameter') {
            return <DesignNozzleSetting key={f.key} node={node} context={flight} />;
          }
          // Conical and ellipsoid profiles have no shape parameter.
          if (f.key === 'shapeParameter'
              && !shapeUsesParameter(String(node['shape'] ?? (node.type === 'transition' ? 'conical' : 'ogive')))) {
            return null;
          }
          // A plate angle only means anything for the inclined-flat-plate class.
          if (f.key === 'plateAngle' && protuberanceClass(node) !== 'plate') {
            return null;
          }
          if (f.bool) {
            // Sub-minimum only makes sense on a tube that already IS a mount.
            if (f.key === 'caseAirframe' && node['motorMount'] !== true) return null;
            const bdiff = diffFor(f.key);
            return (
              <div className="field" key={f.key} style={{ justifyContent: 'flex-end' }}>
                <div className="field-label-help"><label title={f.key === 'caseAirframe'
                  ? 'Sub-minimum build: the motor case IS the outer airframe (fins bond straight to the case, or propellant is cast into this tube). The motor browser then fits motors to this tube’s OUTER diameter. The motor file’s weight should include the case; keep the wall at 0 unless this tube adds real structure on top of it.'
                  : undefined}>
                  <input
                    type="checkbox"
                    id={idFor(f.key)}
                    // `f.dflt` is what an ABSENT key means. Without it a
                    // default-ON flag reads as OFF for every file saved before
                    // the field existed — the box says one thing and the
                    // drawing does another. See schema.FieldDef.dflt.
                    checked={node[f.key] === undefined ? f.dflt === true : node[f.key] === true}
                    onChange={(e) => onCommitPatch({ [f.key]: e.target.checked })}
                    style={{ width: 'auto', marginRight: 6 }}
                  />
                  {f.label}
                </label>
                {definition(f.key, f.label)}</div>
                {/* Beside the label, never inside it: a button inside a label
                    is that label's control (see `uid`). */}
                {bdiff && typeof bdiff.want === 'boolean' && (() => {
                  const want = bdiff.want;
                  const word = (v: unknown) => (f.key === 'filled' ? (v ? 'solid' : 'hollow') : v ? 'on' : 'off');
                  return (
                    <CatalogueChip figure={word(want)} label={plainLabel(f.label)} focusId={idFor(f.key)}
                      tip={catalogueTip(bdiff, word(want), word(bdiff.have))}
                      onUse={() => onCommitPatch({ [f.key]: want })} />
                  );
                })()}
              </div>
            );
          }
          if (f.options) {
            const selectLabel = <div className="field-label-help"><label htmlFor={idFor(f.key)}>{f.label}</label>{definition(f.key, f.label)}</div>;
            const sdiff = diffFor(f.key);
            const isFinish = f.key === FINISH.key;
            const roughnessParent = parent === 'stage' ? undefined : parent ?? undefined;
            const roughness = isFinish ? surfaceRoughnessOf(node, roughnessParent) : undefined;
            const maxRoughness = isFinish ? customSurfaceRoughnessLimit(node, roughnessParent) : 0;
            const storedRoughness = numOpt(node, 'surfaceRoughness');
            const roughnessOverLimit = storedRoughness !== undefined && storedRoughness > maxRoughness;
            const tabOffsets = f.key === 'tabOffsetMethod' && num(node, 'tabHeight', 0) > 0 && num(node, 'tabLength', 0) > 0 ? (() => {
              // Dec21:A0930:35. Subtract each reference's zero-offset station
              // from the current front. An unrepresentable choice would move the tab.
              // Without a tab there is no place to keep: only the reference changes.
              const chord = finRootChord(node);
              const front = finTabFront(node, chord);
              const limit = fieldLimit(node.type, 'tabOffset')!;
              return new Map(f.options!.map(([method]) => {
                const offset = front - finTabFront({ ...node, tabOffsetMethod: method, tabOffset: 0 }, chord);
                return [method, Number.isFinite(offset) && offset === applyFieldLimit(limit, offset) ? offset : undefined] as const;
              }));
            })() : undefined;
            const selectValue = roughness !== undefined ? 'custom' : String(RESOLVE_SELECT[f.key]?.(node) ?? node[f.key] ?? f.dflt ?? f.options[0]![0]);
            return (
              <Fragment key={f.key}>
              <div className="field">
                {/* "→ all" sits BESIDE the label. Inside it, the button was the
                    label's control, and a click on the words "Surface finish"
                    rewrote the finish of every component (audit 2026-09-22). */}
                {isFinish && onPatchAll ? (
                  <div>
                    {selectLabel}
                    {' '}
                    <button className="finish-all-btn"
                      title="Apply this finish to every part in the rocket"
                      onClick={() => onPatchAll({ finish: node['finish'] ?? FINISH.dflt, surfaceRoughness: roughness })}>
                      → all
                    </button>
                  </div>
                ) : selectLabel}
                <select
                  id={idFor(f.key)}
                  aria-label={f.label}
                  disabled={!!chargeLink && f.key === 'massComponentType'}
                  aria-describedby={isFinish ? idFor('finish-help') : undefined}
                  // An unset select shows what the READERS fall back to, never
                  // options[0]. Those two disagreed until v0.088: unset finish
                  // means the engine's 'normal' (regular paint) but showed
                  // "Rough", and an unset camera-shroud shape showed
                  // "Streamlined" while every drawing and the physics used
                  // half-round.
                  //
                  // `f.dflt` covers the plain case. RESOLVE_SELECT covers the
                  // case where the value is not a plain default but a
                  // MIGRATION: a pre-v0.088 shroud carries one `fairingShape`
                  // and no per-end key, and the answer for the dropdown is
                  // whatever `shroudEnds` migrates it to — which is the same
                  // function the drawing, the physics and the writer use. The
                  // resolver exists so there is still exactly one declaration.
                  value={selectValue}
                  onChange={(e) => {
                    const next = e.target.value;
                    if (tabOffsets) {
                      const offset = tabOffsets.get(next);
                      if (next !== selectValue && offset !== undefined) onCommitPatch({ tabOffsetMethod: next, tabOffset: offset });
                      return;
                    }
                    onPatch(f.key === 'shape' ? { shape: next, shapeParameter: undefined }
                      // Before the lazy catalogue arrives (or if it fails), keep the existing total.
                      : f.key === 'cluster' && node.type === 'innertube'
                        ? limitPatch(node, clusterCountPatch(node, next, catalogue))
                        : isFinish ? { finish: next, surfaceRoughness: undefined } : { [f.key]: next });
                  }}
                >
                  {f.key === 'radiusMethod' && restoredRadial && (
                    <option value={String(node['radiusMethod'])} disabled>
                      {node['radiusMethod'] === 'surface' ? 'Touching parent surface (restored)' : 'On parent centerline (restored)'}
                    </option>
                  )}
                  {roughness !== undefined && <option value="custom" disabled>Custom</option>}
                  {f.options.map(([v, l]) => (
                    <option key={v} value={v} disabled={tabOffsets !== undefined && v !== selectValue && tabOffsets.get(v) === undefined}>{l}</option>
                  ))}
                </select>
                {isFinish && <p className="hint" id={idFor('finish-help')}>{SURFACE_FINISH_HELP}</p>}
                {isFinish && supportsCustomSurfaceRoughness(node.type) && <div>
                  <label htmlFor={idFor('surfaceRoughness')}>Custom roughness (µm)</label>
                  <NumField id={idFor('surfaceRoughness')} value={roughness === undefined ? undefined : roughness / METRES_PER_MICROMETRE}
                    {...numericEdit}
                    ariaLabel="Custom roughness (µm)" nullable min={0} max={maxRoughness / METRES_PER_MICROMETRE}
                    step={1} placeholder="Use preset" clampToBounds
                    describedBy={roughnessOverLimit ? `${idFor('roughness-limit')} ${idFor('roughness-fallback')}` : idFor('roughness-limit')}
                    autoValue={presetSurfaceRoughness(String(node['finish'] ?? FINISH.dflt)) / METRES_PER_MICROMETRE}
                    onClamp={(requested, flown) => setRoughnessNotice({ cap: maxRoughness, value: Math.min(maxRoughness, flown * METRES_PER_MICROMETRE),
                      text: `Entered ${requested} µm. The app uses ${Number(flown.toPrecision(12))} µm instead.` })}
                    onCommit={(value, editing) => {
                      setRoughnessNotice(null);
                      if (value === null) return onNumericPatch({ surfaceRoughness: undefined, ...numericEditBefore(editing, ['finish']) }, editing);
                      const surfaceRoughness = Math.min(maxRoughness, value * METRES_PER_MICROMETRE);
                      return onNumericPatch({ surfaceRoughness, finish: nearestFinish(surfaceRoughness) }, editing);
                    }} />
                  <span id={idFor('roughness-limit')} className="hint">Range 0 to {Number((maxRoughness / METRES_PER_MICROMETRE).toPrecision(12))} µm.</span>
                  {roughnessOverLimit && <p className="hint" id={idFor('roughness-fallback')}>
                    Custom roughness {surfaceRoughnessLabel(storedRoughness)} is not used: with this bore the limit is {surfaceRoughnessLabel(maxRoughness)}. The part flies {surfaceFinishPresetLabel(node)}.
                  </p>}
                  <div role="status">{roughnessNotice && !roughnessOverLimit && storedRoughness === roughnessNotice.value
                    && roughnessNotice.cap === maxRoughness && <Note as="p" tier="caution">{roughnessNotice.text}</Note>}</div>
                </div>}
                {sdiff && typeof sdiff.want === 'string' && (() => {
                  // A catalogue shape comes with its default parameter, as a
                  // pick does: its "use" sets both (catalogueDifferences).
                  const named = (v: unknown) => f.options!.find(([o]) => o === v)?.[1] ?? String(v);
                  const figure = named(sdiff.want);
                  return (
                    <CatalogueChip figure={figure} label={plainLabel(f.label)} focusId={idFor(f.key)}
                      tip={catalogueTip(sdiff, figure, named(sdiff.have))}
                      onUse={() => onCommitPatch(limitCatalogue(sdiff.patch))} />
                  );
                })()}
                {f.key === 'crossSection' && <FinSectionNotes tree={tree} node={node} />}
              </div>
              </Fragment>
            );
          }
          if (f.key === 'density') {
            return (
              <Fragment key={f.key}>
                <MaterialSelect label="Material" list={BULK_MATERIALS}
                  nameKey="materialName" densityKey="density"
                  node={node} tree={tree} onPatch={onPatch} foreignSource={materialSource('materialName', 'density')} />
                {renderNumeric(f)}
              </Fragment>
            );
          }
          if (f.key === 'filletDensity') {
            return (
              <Fragment key={f.key}>
                <MaterialSelect label="Fillet material" list={BULK_MATERIALS}
                  nameKey="filletMaterialName" densityKey="filletDensity"
                  foreignSource="from this design" node={filletNode} tree={tree}
                  onPatch={(patch) => onPatch({
                    ...(numOpt(node, 'filletDensity') === undefined ? { filletDensity: 680 } : {}),
                    ...patch, filletMaterialGroup: undefined,
                  })} />
                {renderNumeric(f)}
              </Fragment>
            );
          }
          // Wall thickness and inner diameter are two views of one dimension
          // — editing either updates the other. Tubes reference outerRadius;
          // nose cones reference their base (aft) radius, so OD/ID/wall stay
          // in sync with the body tube behind them. Finite values only (audit
          // row 522): with a NaN radius the box read "—", and a diameter typed
          // into it committed a NaN wall. A SOLID part (Solid (filled)) has no
          // bore, so no inner diameter: it flies no wall (BodyTube
          // .getInnerRadius is 0 when filled), and the box showed the stated
          // wall's bore — 38 mm on a solid 40 mm rod with a 1 mm wall.
          const outerR = numOpt(node, 'outerRadius')
            ?? (node.type === 'nosecone' ? numOpt(node, 'aftRadius') ?? kernelDefault('nosecone', 'aftRadius') : tubeFinDefaultRadius)
            ?? kernelDefault(node.type, 'outerRadius');
          const wall = numOpt(node, 'thickness') ?? blankFor('thickness');
          if (f.key === 'thickness' && outerR !== undefined && wall !== undefined && node['filled'] !== true) {
            const innerSi = Math.max(0, outerR - wall) * 2;
            const idQuantity: Quantity = 'length';
            const idSym = prefs.units[idQuantity];
            return (
              <Fragment key={f.key}>
                {renderNumeric(f)}
                <div className="field">
                  <div className="field-label-help"><label htmlFor={idFor('innerDiameter')}>
                    {node.type === 'nosecone' ? 'Base inner diameter' : 'Inner diameter'}
                    {' '}<UnitChip quantity="length" />
                  </label>{definition('innerDiameter', 'Inner diameter')}</div>
                  <NumField
                    {...numericEdit}
                    id={idFor('innerDiameter')}
                    ariaLabel={node.type === 'nosecone' ? 'Base inner diameter' : 'Inner diameter'}
                    value={siToUi(idQuantity, idSym, innerSi)}
                    step={niceStep(siToUi(idQuantity, idSym, 0.001))}
                    max={siToUi(idQuantity, idSym, outerR * 2)}
                    onCommit={(v, editing) => {
                      if (v === null) return;
                      const idSi = uiToSi(idQuantity, idSym, v);
                      return onNumericPatch(limitPatch(node, { thickness: Math.max(0, outerR - idSi / 2) }), editing);
                    }}
                  />
                </div>
              </Fragment>
            );
          }
          return renderNumeric(f);
        })}
        {(node.type === 'parachute' || node.type === 'streamer') && (
          <MaterialSelect label="Canopy material" list={SURFACE_MATERIALS}
            nameKey="surfaceMaterialName" densityKey="surfaceDensity"
            node={node} tree={tree} onPatch={onPatch} catalogue={materialMarker('surfaceDensity')}
            foreignSource={materialSource('surfaceMaterialName', 'surfaceDensity')} />
        )}
        {(node.type === 'parachute' || node.type === 'shockcord') && (
          <MaterialSelect label={node.type === 'parachute' ? 'Line material' : 'Cord material'}
            list={LINE_MATERIALS}
            nameKey="lineMaterialName" densityKey="lineDensity"
            node={node} tree={tree} onPatch={onPatch} catalogue={materialMarker('lineDensity')}
            foreignSource={materialSource('lineMaterialName', 'lineDensity')} />
        )}
      </div>
      {/* Say what the coefficient IS. The two streamlined classes are not
          constants any more — RASAero's Streamlined Protuberance method makes
          the drag per unit frontal area equal to the rocket BODY's own, so the
          Cd shown is this design's measured body CD (see treeModel
          .bodyDragReference). A user who cannot see where 0.354 came from
          cannot check us, so the sentence names the method, prints BOTH body
          CDs it measured, and says which Mach they were taken at. */}
      {/* Shared by the protuberance and shroud blocks below. Both synthesize
          their whole physics as an `overrideCD` at the engine boundary, and the
          kernel DISCARDS a component's CD when an ancestor overrides Cd with
          "Use instead of everything inside" ticked — so both must say when the
          figure they print is not reaching the flight. Fixing only one of them
          is how the same defect survives in the other. */}
      {(node.type as string) === 'protuberance' && (() => {
        // Both rules come from treeModel, so the panel cannot explain a Cd the
        // engine did not use: resolving the class here with String(...) gave a
        // class protuberanceClass never returns whenever dragClass was present
        // but not a string, and the explanation below was then skipped.
        const cls = protuberanceClass(node);
        const explicit = protuberanceExplicitCd(node) !== null;
        // A typed 0 is not an override (protuberanceExplicitCd) — but the field
        // still shows the 0, so the sentence has to account for it.
        const zeroed = !explicit && node['cdFrontal'] === 0;
        const streamlined = !explicit && (cls === 'streamlined' || cls === 'streamlinedbase');
        const body = streamlined ? panelBody : null;
        const cdBlocker = protuberanceCdBlocker;
        const meshNotice = surfaceOmissionNotice(node);
        return (
          <p className="comp-stats" style={{ marginTop: 6 }}>
            {meshNotice && <><strong>{meshNotice}</strong><br /></>}
            {noticeQuantity('area', protuberanceFrontalArea(node), prefs.units)} frontal
            {' × '}Cd {selectedProtuberanceCd.toFixed(3)}
            {dragCopies > 1 && ` × ${dragCopies} copies`}
            {' ÷ '}{noticeQuantity('area', referenceArea(tree), prefs.units)} rocket reference area ={' '}
            <strong>+{(deliveredProtuberanceCd * dragCopies).toFixed(5)}</strong> on the
            rocket&rsquo;s CD{dragCopyText}
            {/* "at every Mach" is TRUE for the flat classes and FALSE for the
                two streamlined ones since v0.103: those hand the kernel the area
                ratio and it re-evaluates them against the body CD at the Mach
                being flown, so this figure is the Mach 0.3 reading, not the
                whole flight's. `body` is non-null exactly when that is the case
                (streamlined class AND no typed Cd), so it is the right test. */}
            {body ? <> at Mach {body.mach}.</> : ', at every Mach.'}
            {explicit && ' The Cd is the one you typed — a fixed number at every Mach.'}
            {zeroed && ' A typed 0 is not an override — blank and 0 both mean “from the class”.'}
            {body && (
              <>
                {' '}The Cd is not a table value: RASAero&rsquo;s Streamlined
                Protuberance method sets a streamlined bump&rsquo;s drag per unit
                frontal area equal to the rocket <em>body</em>&rsquo;s, so this is
                your own body&rsquo;s CD{' '}
                {cls === 'streamlined' ? 'excluding' : 'including'} base drag
                {body.measured
                  ? <> at Mach {body.mach} (body CD {body.noBase.toFixed(3)} without
                      base drag, {body.withBase.toFixed(3)} with).</>
                  : <> — but the kernel could not evaluate this design, so a
                      placeholder body CD ({body.noBase.toFixed(3)} /{' '}
                      {body.withBase.toFixed(3)}) is standing in.</>}
                {' '}In flight it is re-evaluated at every Mach against your
                body&rsquo;s own CD, so the bump&rsquo;s drag rises through the
                transonic peak and falls away above it exactly as the airframe
                does — the figure above is the Mach {body.mach} reading, not a
                constant the whole flight is charged. Type a Cd above only if you
                want it pinned to a fixed number instead.
              </>
            )}
            {cdBlocker && <CdBlockedNotice blocker={cdBlocker} replaces="this one" />}
            {' '}Drag only — a protuberance adds no normal force and does not
            move the CP, the same as RASAero.
            {' '}For real rail buttons prefer the <em>Rail button</em> component:
            it gets OpenRocket&rsquo;s own Mach- and boundary-layer-dependent model.
          </p>
        );
      })()}

      {/* A shroud's drag was computed on every keystroke and shown nowhere —
          the same shape of gap that let the rotational-inertia fault survive
          two years (v0.088). v0.090 both CHANGED this number and put it on
          screen, in that order where it could not be: the sentence names the
          area, the coefficient and the delivered CD, and says the area is
          measured from the tube rather than from the shroud's own flat base,
          because that is the part a reader cannot derive from the fields
          above. Every figure comes from treeModel, so the panel cannot print
          an area the kernel did not use. */}
      {node.type === 'fairing' && (() => {
        // Read as fairingFrontalArea reads them (audit row 522), so the flat
        // part and the crescent split the area it returns.
        const W = num(node, 'width', 0.025);
        const H = num(node, 'height', 0.02);
        const area = fairingArea;
        const flat = Math.max(0, W) * Math.max(0, H);
        const drawnParent = drawnSurfaceParent;
        const bodyR = drawnParent && drawnParent !== 'stage' ? drawnRadius(drawnParent) : 0;
        const meshNotice = surfaceOmissionNotice(node) ?? shroudWidthNotice(node, bodyR, prefs.units);
        const crescent = area - flat;
        const body = panelBody!;
        const followsBody = body.measured && Number.isFinite(body.withBase) && body.withBase > 1e-9;
        // An ancestor with "Use instead of everything inside" ticked on its Cd
        // replaces this component's contribution wholesale — the kernel skips a
        // covered component in the friction, pressure and base loops alike. So
        // the figure below is what the shroud WOULD add, not what the rocket is
        // flying, and saying "+0.03593 on the rocket's CD, at every Mach" with
        // no qualifier is exactly the kind of number-stated-as-fact this panel
        // has printed wrongly before.
        const cdBlocker = fairingCdBlocker;
        return (
          <p className="comp-stats" style={{ marginTop: 6 }}>
            {meshNotice && <><strong>{meshNotice}</strong><br /></>}
            {noticeQuantity('area', area, prefs.units)} frontal
            {' × '}Cd {fairingCd(node).toFixed(3)}
            {dragCopies > 1 && ` × ${dragCopies} copies`}
            {' ÷ '}{noticeQuantity('area', referenceArea(tree), prefs.units)} rocket reference area ={' '}
            <strong>+{(deliveredFairingCd * dragCopies).toFixed(5)}</strong> on the
            rocket&rsquo;s CD{dragCopyText}{followsBody ? <> at Mach {body.mach}. In flight the shroud’s drag scales with the body’s Mach curve.</> : ', at every Mach.'}
            {crescent > 1e-12 && bodyR > 0 ? (
              <>
                {' '}The area is measured from the <em>tube surface</em>, not from the
                shroud&rsquo;s own base: {noticeQuantity('area', flat, prefs.units)} of shroud plus{' '}
                {noticeQuantity('area', crescent, prefs.units)} of the gap its flat underside leaves
                over a {noticeQuantity('length', bodyR * 2, prefs.units)} tube, which the flow is blocked by
                either way. Conformal or not makes no difference to this — a conformal
                shroud fills that gap with material instead of dead air.
              </>
            ) : (
              <>
                {' '}The area is measured from the tube surface; with no body radius to
                read here it falls back to width × height.
              </>
            )}
            {' '}The coefficient is a Hoerner surface-protuberance value for the two end
            shapes, and it has no wind-tunnel anchor of its own — treat the shroud&rsquo;s
            drag as an estimate with a stated method, not a measurement.
            {cdBlocker && <CdBlockedNotice blocker={cdBlocker} replaces="this shroud’s" />}
          </p>
        );
      })()}

      {(node.type === 'trapezoidfinset' || node.type === 'freeformfinset' || node.type === 'ellipticalfinset')
        && finTabClipsLength(node) && (
        <p className="muted">
          The fin tab extends past the root chord. The schematic, fin template, DXF and STL show only the portion
          along the root. The calculated fin mass and centre of gravity still count the entered tab length (a mass or CG override replaces them).
        </p>
      )}

      {(node.type === 'trapezoidfinset' || node.type === 'freeformfinset'
        || node.type === 'ellipticalfinset') && (() => {
        // Tab depth to the fitted tube or the wall; a new tab 60 % of the root
        // chord (tree/fitHelpers.ts).
        const tab = tabFit;
        if (!tab) return null;
        if ('reason' in tab) return <>
          <button className="file-btn" style={{ marginTop: 6 }} disabled aria-describedby={`${uid}-fin-tab-refusal`}>Fit fin tab</button>
          <p id={`${uid}-fin-tab-refusal`} className="field-hint">{tab.reason}</p>
        </>;
        return (
          <button
            className="file-btn"
            style={{ marginTop: 6 }}
            title={tab.toTube
              ? `Set the estimated tab depth for the fitted tube (${roundedLenToUi(tab.depth)} ${lengthSym})`
              : `No reachable tube at the tab. Set tab depth to the body tube wall (${roundedLenToUi(tab.depth)} ${lengthSym})`}
            onClick={() => onCommitPatch(tab.patch)}
          >
            {tab.toMount ? 'Fit tab to motor tube' : tab.toTube ? 'Fit tab to inner tube' : 'Fit tab to body wall'}
          </button>
        );
      })()}

      {node.type === 'nosecone' && (() => {
        // The shoulder into the tube behind the nose — ahead of a tail cone
        // (tree/fitHelpers.ts). A SOLID tube has no bore: the button stays,
        // greyed, and says why, as Auto-place rail buttons does.
        const shoulder = shoulderFit(tree, node, parent);
        if (!shoulder) return null;
        const shown = prefs.radiusMode === 'diameter' ? shoulder.innerR * 2 : shoulder.innerR;
        return (
          <button
            className="file-btn"
            style={{ marginTop: 6 }}
            disabled={shoulder.solid}
            title={shoulder.solid
              ? 'The adjacent tube is solid (filled), so it has no bore for a shoulder to fit into.'
              : `Set the shoulder to the adjacent tube's inner ${prefs.radiusMode} (${roundedLenToUi(shown)} ${lengthSym})`}
            onClick={() => onCommitPatch(shoulder.patch)}
          >
            Fit shoulder to tube ⌀
          </button>
        );
      })()}

      {node.type === 'freeformfinset' && (
        <FinPointsEditor
          points={(node['points'] as FinPoint[] | undefined) ?? []}
          numericEdit={numericEdit}
          onChange={(points, editing) => editing === undefined ? onPatch({ points }) : onNumericPatch({ points }, editing)}
        />
      )}

      {node.type === 'innertube' && (
        <div className="field" style={{ marginTop: 8 }}>
          <div className="field-label-help"><label>
            <input
              type="checkbox"
              checked={node['motorMount'] === true}
              onChange={(e) => {
                const patch: Partial<ComponentNode> = { motorMount: e.target.checked };
                // A tube that becomes a motor mount takes the conventional name
                // (only when the user hasn't renamed it).
                if (e.target.checked
                    && (!node.name || node.name === DISPLAY_NAME.innertube)) {
                  patch.name = 'Motor Mount Tube';
                } else if (!e.target.checked && node.name === 'Motor Mount Tube') {
                  patch.name = DISPLAY_NAME.innertube;
                }
                onCommitPatch(patch);
              }}
              style={{ width: 'auto', marginRight: 6 }}
            />
            Acts as motor mount
          </label>
          {definition('motorMount', 'Acts as motor mount')}</div>
        </div>
      )}

      {/* No Overrides block for a protuberance: its whole physics IS a Cd
          override synthesized at the engine boundary, and its mass is a mass
          override. A typed override would be overwritten while looking live
          and surviving a .ork round-trip (findings-2026-08-22-import-fidelity.md
          item 8). Its Cd escape hatch is "Cd on frontal area" above. Camera
          shrouds also synthesize overrides; allow clearing legacy stored ones. */}
      {node.type === 'fairing' && (
        <div>
          {/* The explanation links the control that really sets the mass (D7 §5, P05). */}
          <p className="hint">
            Use the shroud’s Mass (as built) field to set its mass.{' '}
            Mass, CG and Cd overrides do not apply to camera shrouds and do not reach the flight.{' '}
            <button type="button" className="finish-all-btn"
              onClick={() => document.getElementById(idFor('mass'))?.focus()}>Go to Mass (as built)</button>
          </p>
          {['overrideMass', 'overrideCGX', 'overrideCD'].some((key) => node[key] != null) && (
            <button type="button" className="file-btn" onClick={event => {
              handoffFocusAfterCommit(event.currentTarget, () => onCommitPatch({
                overrideMass: undefined, overrideCGX: undefined, overrideCD: undefined,
                overrideSubcomponentsMass: undefined, overrideSubcomponentsCG: undefined, overrideSubcomponentsCD: undefined,
              }), () => document.getElementById(idFor('mass')));
            }}>Clear stored overrides</button>
          )}
        </div>
      )}
      {(node.type as string) !== 'protuberance' && (node.type as string) !== 'tubehole' && node.type !== 'fairing' && (
      <div style={{ marginTop: 10 }}>
        <h3 style={{ marginTop: 0 }}>
          Overrides (blank = calculated)
          {node.type === 'stage' ? ' — whole stage' : ''}
        </h3>
        {node.type === 'tubefinset' && tubeFinDefaultRadius === 0 && (numOpt(node, 'overrideCD') ?? 0) > 0
          && !suppressingAncestor(tree, node.id!, 'overrideSubcomponentsCD', 'overrideCD') && (
          <Note as="p" tier="caution">The Cd override still applies once per tube at zero diameter. Clear it to remove this drag.</Note>
        )}
        {statedLaunch && (
          <Note as="p" tier="caution" className="override-inert override-stated-launch" role="note">
            <strong>{statedLaunchCopy.lead}</strong>
            {' '}{statedLaunchCopy.figures} the
            “{noteField(statedLaunch.motor)}” it names — that
            motor matched no motor in the motor database when the file was imported, so nothing
            could take it out. Load a motor of that name {statedLaunchCopy.load}; “{MOTOR_PICKER_LABEL}” on
            Motors &amp; Configuration imports your motor file. {statedLaunchCopy.enter}
          </Note>
        )}
        <div className="field-grid">
          <div className="field">
            <div className="field-label-help"><label htmlFor={idFor('overrideMass')}>Mass{node.type.endsWith('finset') ? ' (all fins combined)' : ''} <UnitChip quantity="mass" /></label>{definition('overrideMass', 'Mass override')}</div>
            <NumField
              {...numericEdit}
              id={idFor('overrideMass')}
              ariaLabel={`Mass override${node.type.endsWith('finset') ? ' (all fins combined)' : ''}`}
              value={massOverride !== undefined ? siToUi('mass', massSym, massOverride) : undefined}
              step={niceStep(siToUi('mass', massSym, 0.0001))}
              nullable
              placeholder={info ? fmtSi('mass', massSym, info.mass) : undefined}
              // The spinner steps from the computed figure itself, not from the
              // placeholder's rounding of it: in kg a 4.5 g part reads "0.004",
              // and ▴ committed 4.1 g (audit 2026-09-22, as `autoValue` above).
              autoValue={info ? siToUi('mass', massSym, info.mass) : undefined}
              onCommit={(v, editing) => onNumericPatch(v === null
                ? { overrideMass: undefined, overrideSubcomponentsMass: undefined, ...retireIncludedMotorFigure(node, 'mass') }
                : { ...limitPatch(node, { overrideMass: uiToSi('mass', massSym, v) }), ...retireIncludedMotorFigure(node, 'mass'),
                  ...numericEditBefore(editing, ['overrideSubcomponentsMass']) }, editing)}
            />
            {(() => {
              // A mass this part states against the one its catalogue row
              // publishes, or an obsolete catalogue override it has retired.
              const md = diffFor('overrideMass');
              const want = md ? numOpt(md.patch, 'overrideMass') : undefined;
              if (!md) return null;
              const fig = (v: number) => `${fmtFieldValue(siToUi('mass', massSym, v), prefs.fieldPrecision)} ${massSym}`;
              const have = markerNumber(md.have);
              const figure = want === undefined ? 'computed mass' : fig(want);
              return (
                <CatalogueChip figure={figure} label="Mass" focusId={idFor('overrideMass')}
                  tip={catalogueTip(md, figure, have !== undefined ? fig(have) : String(md.have))}
                  onUse={() => onCommitPatch({ ...limitCatalogue(md.patch), ...retireIncludedMotorFigure(node, 'mass') })} />
              );
            })()}
            <SubcomponentsToggle
              tree={tree}
              node={node}
              quantity="mass"
              valueKey="overrideMass"
              flagKey="overrideSubcomponentsMass"
              onPatch={onCommitPatch}
              fmtValue={(v) => `${fmtSi('mass', massSym, v)} ${massSym}`}
            />
          </div>
          <div className="field">
            <div className="field-label-help"><label htmlFor={idFor('overrideCGX')}>CG from component top <UnitChip quantity="length" /></label>{definition('overrideCGX', 'CG override')}</div>
            <NumField
              {...numericEdit}
              id={idFor('overrideCGX')}
              ariaLabel="CG override, from component top"
              value={cgOverride !== undefined ? lenToUi(cgOverride) : undefined}
              step={niceStep(siToUi('length', lengthSym, 0.001))}
              allowNegative
              nullable
              placeholder={info ? fmtSi('length', lengthSym, info.cgX, 3) : undefined}
              autoValue={info ? lenToUi(info.cgX) : undefined}
              // Through the limits table, as a schema field's commit is: typed
              // 5000 m it stored and flew 5000 m until a reload's sanitize pass
              // cut it to 1 km (audit 2026-09-30).
              onCommit={(v, editing) => onNumericPatch(v === null
                ? { overrideCGX: undefined, overrideSubcomponentsCG: undefined, ...retireIncludedMotorFigure(node, 'cg') }
                : { ...limitPatch(node, { overrideCGX: lenFromUi(v) }), ...retireIncludedMotorFigure(node, 'cg'),
                  ...numericEditBefore(editing, ['overrideSubcomponentsCG']) }, editing)}
            />
            <SubcomponentsToggle
              tree={tree}
              node={node}
              quantity="CG"
              valueKey="overrideCGX"
              flagKey="overrideSubcomponentsCG"
              onPatch={onCommitPatch}
              fmtValue={(v) => `${fmtSi('length', lengthSym, v, 3)} ${lengthSym} from its top`}
            />
            {/* The one case where a typed number provably changes nothing and
                the panel would otherwise stay silent: a CG on a container, with
                no mass override to position and the flag off. Reported twice by
                the owner, which is once more than it should have taken. */}
            {CONTAINER_TYPES.has(node.type)
              && cgOverride !== undefined
              && node['overrideSubcomponentsCG'] !== true
              && massOverride === undefined && (
              <p className="override-inert" role="note">
                <strong>CG not applied: no mass.</strong> A
                {' '}{DISPLAY_NAME[node.type]?.toLowerCase() ?? 'container'} has
                no mass of its own, so unticked this CG is positioning nothing.
                Tick the box to set the balance point of the whole assembly, or
                add a mass override for it to place.
                <button
                  type="button"
                  className="override-inert-fix"
                  onClick={event => {
                    handoffFocusAfterCommit(event.currentTarget, () => onCommitPatch({ overrideSubcomponentsCG: true }),
                      () => document.getElementById(idFor('overrideCGX')));
                  }}
                >Use instead of everything inside</button>
              </p>
            )}
          </div>
          <div className="field">
            {/* A fin set's Cd override is multiplied by the fin COUNT (the
                kernel's instanceCount), while its MASS override covers the
                whole set — measured, not assumed: Cd 0.5 contributes 1.5 / 2.0
                / 3.0 on 3 / 4 / 6 fins. That asymmetry has to be on the label
                or it silently triples someone's drag. */}
            <div className="field-label-help"><label htmlFor={idFor('overrideCD')}>
              Drag coefficient (Cd){node.type.endsWith('finset') ? ' — per fin' : ''}
            </label>{definition('overrideCD', 'Cd override')}</div>
            <fieldset disabled={['innertube', 'tubecoupler', 'centeringring', 'bulkhead', 'engineblock', 'masscomponent', 'parachute', 'streamer', 'shockcord'].includes(node.type)}
              style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            <NumField
              {...numericEdit}
              id={idFor('overrideCD')}
              ariaLabel={`Drag coefficient (Cd) override${node.type.endsWith('finset') ? ' — per fin' : ''}`}
              value={numOpt(node, 'overrideCD')}
              step={0.05}
              max={MAX_OVERRIDE_CD}
              nullable
              placeholder="auto"
              onCommit={(v, editing) => onNumericPatch(v === null
                ? { overrideCD: undefined, overrideSubcomponentsCD: undefined }
                : { ...limitPatch(node, { overrideCD: v }), ...numericEditBefore(editing, ['overrideSubcomponentsCD']) }, editing)}
            />
            </fieldset>
            <SubcomponentsToggle
              tree={tree}
              node={node}
              quantity="Cd"
              disabled={['innertube', 'tubecoupler', 'centeringring', 'bulkhead', 'engineblock', 'masscomponent', 'parachute', 'streamer', 'shockcord'].includes(node.type)}
              valueKey="overrideCD"
              flagKey="overrideSubcomponentsCD"
              onPatch={onCommitPatch}
              fmtValue={(v) => fmtSig(v, 3, 3)}
            />
            {['innertube', 'tubecoupler', 'centeringring', 'bulkhead', 'engineblock', 'masscomponent', 'parachute', 'streamer', 'shockcord'].includes(node.type) && <p className="hint">
              This internal part&rsquo;s Cd override does not affect flight. Set the Cd on an outside part or stage to change aerodynamic drag.
            </p>}
          </div>
        </div>
        <p className="hint">
          An override never deletes anything — this component keeps its own
          numbers, and they come straight back when you clear the field.
          {' '}<strong>Ticked</strong>, your figure is used instead of this
          component <em>and everything in it</em>; nothing below contributes any
          more, including its own overrides. <strong>Unticked</strong>, it
          stands in for <em>this component&rsquo;s own figure only</em>, and
          everything inside it still counts on its own.
        </p>
        {CONTAINER_TYPES.has(node.type) && (
          <p className="hint">
            <strong>On a stage, pod set or booster, tick the box.</strong> These
            are containers with no mass, CG or drag of their own. Unticked, your
            figure describes a <em>point mass the container adds</em> rather than
            replacing anything: a mass of {noticeQuantity('mass', 1, prefs.units)} makes the rocket {noticeQuantity('mass', 1, prefs.units)} heavier, a
            Cd of 1.0 adds 1.0 to its drag, and a CG says <em>where</em> that
            added mass sits — so a CG on its own moves nothing, because it is
            positioning zero kilograms. Ticked, your figure sets that quantity
            for the whole assembly, which is how you set one Cd, or one weighed
            mass, for the entire rocket.
          </p>
        )}
      </div>
      )}

      {node.type === 'railbutton' && (() => {
        const effective = effectiveRailButtonHeights(node);
        const waist = numOpt(node, 'innerDiameter');
        const maxWaist = railButtonCoupledBounds(node).innerDiameter;
        const heightsConflict = !noticeEqual(effective.total, num(node, 'totalHeight', 0.0097))
          || !noticeEqual(effective.base, num(node, 'baseHeight', 0.002)) || !noticeEqual(effective.flange, num(node, 'flangeHeight', 0.002));
        const waistConflict = waist !== undefined && waist > maxWaist && !noticeEqual(waist, maxWaist);
        return <>
          <div role="status">{railButtonNote && <p className="hint">{railButtonNote}</p>}</div>
          {(heightsConflict || waistConflict) && <p className="hint">
            The stored dimensions conflict.{' '}
            {heightsConflict && <>The simulation uses total height {noticeQuantity('length', effective.total, prefs.units)}, base height {noticeQuantity('length', effective.base, prefs.units)} and flange height {noticeQuantity('length', effective.flange, prefs.units)}.{' '}</>}
            {waistConflict && <>The simulation uses a waist diameter of {noticeQuantity('length', maxWaist, prefs.units)}.{' '}</>}
            Check these fields before flying.
          </p>}
        </>;
      })()}
      {positionable && (
        <div style={{ marginTop: 10 }}>
          <h3 style={{ marginTop: 0 }}>Position (in parent)</h3>
          <div className="field-grid">
            <div className="field">
              <div className="field-label-help"><label htmlFor={idFor('positionMethod')}>Relative to</label>{definition('positionMethod', 'Relative to')}</div>
              <select
                id={idFor('positionMethod')}
                aria-label="Position relative to"
                value={pos.method}
                onChange={(e) => {
                  // A new way of MEASURING the same station: the offset is
                  // recomputed so the part stays put, as desktop's
                  // setAxialMethod does (RocketComponent.java:1384-1387). It
                  // used to keep the offset, so a fin set at Top +0.25 m on a
                  // 0.30 m tube became Bottom +0.25 m, its trailing edge 0.25 m
                  // past the tube's end (audit 2026-09-30). Both lengths are the
                  // kernel's — axialLength is what 'middle' and 'bottom' measure
                  // against when it builds, which `parentLenSi` is not for a
                  // tube saved with no length. ('absolute' never gets here:
                  // normalizeTree rewrites it at every load boundary.)
                  const next = e.target.value as ComponentPosition['method'];
                  if (next === pos.method || !parent) return;
                  const cLen = axialLength(node);
                  const pLen = axialLength(parent);
                  const start = startFromPosition(pos, cLen, pLen);
                  onPatch({ position: { method: next, offset: applyFieldLimit(POSITION_LIMIT, offsetForStart(next, start, cLen, pLen)) } });
                }}
              >
                <option value="top">Top of parent</option>
                <option value="middle">Middle of parent</option>
                <option value="bottom">Bottom of parent</option>
              </select>
            </div>
            <div className="field">
              <div className="field-label-help"><label htmlFor={idFor('positionOffset')}>Offset <UnitChip quantity="length" /></label>{definition('positionOffset', 'Offset')}</div>
              <NumField
                {...numericEdit}
                id={idFor('positionOffset')}
                ariaLabel="Position offset"
                value={lenToUi(pos.offset)}
                step={niceStep(siToUi('length', lengthSym, 0.001))}
                allowNegative
                onCommit={(v, editing) => {
                  // The load boundary's ±1 km, as the CG override above.
                  if (v !== null) return onNumericPatch({ position: { ...pos, offset: applyFieldLimit(POSITION_LIMIT, lenFromUi(v)) } }, editing);
                }}
              />
              <ValueSlider
                ariaLabel="Position offset"
                value={roundedLenToUi(pos.offset)}
                min={roundedLenToUi(-parentLenSi)}
                max={roundedLenToUi(parentLenSi)}
                step={niceStep(siToUi('length', lengthSym, 0.001))}
                onChange={(v, pointer) => {
                  // The keyboard steps exactly: snapping an arrow press put it
                  // straight back on the anchor it had just left (1 mm against
                  // a 1.5 % window), so the slider stuck at every tube end
                  // (audit 2026-09-22). Only a pointer drag is magnetic.
                  if (!pointer) {
                    onPatch({ position: { ...pos, offset: applyFieldLimit(POSITION_LIMIT, lenFromUi(v)) } });
                    return;
                  }
                  // Magnetic slider: snap to structural anchors (tube/sibling ends).
                  // `parent` is a ComponentNode here — positionable excludes 'stage'.
                  // Same frame as the 2D drag (hooks/useAxialDrag's move) and the
                  // drawings — axialLength, the kernel's length: zero for a
                  // rail button, the root chord for a freeform fin — and the
                  // anchor ladder is built in that frame too.
                  const cLen = axialLength(node);
                  const start = startFromPosition({ ...pos, offset: lenFromUi(v) }, cLen, parentLenSi);
                  const snapped = snapStart(start,
                    anchorStarts(parent as ComponentNode, node),
                    parentLenSi * 0.015);
                  onPatch({ position: { ...pos, offset: applyFieldLimit(POSITION_LIMIT, offsetForStart(pos.method, snapped, cLen, parentLenSi)) } });
                }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
