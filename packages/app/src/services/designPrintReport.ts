import { recordedSafetyLimits } from './safetyLimits.js';
import type { ComponentInfo, RocketTree } from '@online-openrocket/engine';
import { fmtFieldValue, fmtSi, type Quantity, type UnitSelection } from '../prefs/units.js';
import { layoutSchematic, schematicFrame, type SchematicShape } from '../tree/schematicLayout.js';
import { COMPONENT_MASS_SCOPE, COMPONENT_OWN_FLIGHT_SETTING, componentTable, type ComponentFlightSettings } from './componentTable.js';
import { motorMounts, mountName, nameOr } from '../tree/treeModel.js';
import { CHARGE_ROLES, chargePlan, chargeRoleLabel, deploymentChargeDetails, recoveryDeviceNames } from '../tree/deploymentCharges.js';
import { deploymentTuple } from './foreignConfigLayers.js';
import { describeFlownDeployment } from './flightOverrideSummary.js';
import { solidContextFor } from '../tree/solidContext.js';
import { resolveAbsolutePositions } from '../tree/position.js';
import { resolveTransitionRadii } from '../tree/transitionRadii.js';
import { FIN_DRAWING_OMISSION_NOTE, hasOversizedFinOutline, kernelFinPoints, oversizedFinOutline } from '../tree/finOutline.js';
import { finRootChord, finTabSpan } from '../tree/finTab.js';
import { finOutline } from './finTemplate.js';
import { finTabCutNote } from './finTabCutNote.js';
import { paperRingDimensions, paperRingOuterRadius } from './paperTemplates.js';
import { catalogueDelayAdvice, validDelayResolution } from './autoDelaySolver.js';
import { guideExitValueSources } from './guideExitValues.js';
import { windReserveHelp, windReserveText, windReserveUsesKbf } from './windAngleReserve.js';
import { finishComparisonText, type FinishComparison } from './finishComparison.js';
import { formatWarning } from './simWarnings.js';
import { loadoutBatch, recordedConfiguration, runConfigurationHeading } from './runConfiguration.js';
import { dataHeader, displayMaxDiameter, exportSvgAttribute } from './schematicExport.js';
import { surfaceOmissionNotes } from './meshExportNotes.js';
import { aeroModelLabel, commentsOf, formatRunStability, formatRunWhenProse, describeRunChanges, isStabilityCaution, missedDeploymentWithUnavailableSpeed, runSafetyLimitsDisclosure, withoutUnavailableSafetyComments,
  displayRunLoadout, LEGACY_RUN_MATCH_UNCHECKED, reconcileRunStability, runDisplayManufacturer, runLabelText, runStabilityState,
  storedDeploymentSpeedLabel, branchEndingText, deploymentSpeedBasisLabel,
  type DesignStaticInfo, type DeploymentReport, type SimRun, type StabilityUnit,
  mainFlightStoppedClimbing } from './simReport.js';
import { stabilityReadout } from '../components/stabilityWording.js';
import { escapeXml } from './xmlUtil.js';
import { printDocument } from './printDocument.js';
import { couplerRingFitNote } from '../components/ringFit.js';
import { noteText } from './noteField.js';
import { runMotorName, batchMotorConfigLabel, completeFlightMotorCount, delayReportMotorNames, flownLoadoutText, missingLaunchLoadoutDelayText, motorCountScope, mountDidNotIgnite, nonFlightDelayLabels, recordedScalarIgnition, unavailableBatchDelayText, validBatchMounts } from './batchLoadout.js';
import { formatDelayAverage, formatDelayBand, publishedDelayAverage, publishedDelayBand, PRINTED_AVERAGE_NOTE, PUBLISHED_DELAYS_URL } from './publishedDelays.js';
import { rocketDisplayName } from './fileName.js';
import { flownCd, flownCurveDisplay, formatMach, formatThrustToWeight } from './runDisplay.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { validRunExportContext } from './runExportContext.js';
import { weatherCreditHtml } from '../components/WeatherCredit.js';
import { validWeatherSnapshot, weatherReceiptText } from './weatherSnapshot.js';

export interface DesignPrintInput {
  tree: RocketTree; info: DesignStaticInfo | null; units: UnitSelection;
  radiusMode: 'radius' | 'diameter'; stabilityUnit?: StabilityUnit;
  withMotors: boolean; appVersion: string;
  maxDiameterM?: number | null;
  currentLoadout?: string;
  componentFlightSettings?: ComponentFlightSettings;
  motorFailures?: readonly { mountId: string; text: string }[];
  infoFor?: (id: string) => ComponentInfo | null;
  run: SimRun | null; changedSince: readonly string[] | null;
  finishComparison?: FinishComparison;
  windReservePending?: boolean;
}
const e = (value: unknown) => escapeXml(String(value));
const p = (s: string) => `<p>${e(s)}</p>`;
const note = (s: string, tier: 'information' | 'caution' | 'danger' = 'information') =>
  `<p class="note ${tier}">${tier === 'information' ? '' : `${tier === 'caution' ? 'Caution' : 'Danger'}: `}${e(s)}</p>`;

function deploymentChargeTable({ tree, componentFlightSettings, units }: DesignPrintInput): string {
  const plan = chargePlan(tree);
  if (plan.links.size === 0 && plan.unassigned.length === 0) return '';
  const names = recoveryDeviceNames(tree, plan);
  const effective = componentFlightSettings ? chargePlan(componentFlightSettings.tree).byDevice : plan.byDevice;
  const row = (device: string, opens: string, charge: string, part: Parameters<typeof deploymentChargeDetails>[0]) => {
    const { grams, altimeter, note } = deploymentChargeDetails(part);
    return `<tr>${[device, opens, charge, grams === 0 ? 'Weight not entered' : `${fmtFieldValue(grams)} g`, altimeter, note]
      .map(cell => `<td>${e(cell)}</td>`).join('')}</tr>`;
  };
  const rows = [...plan.byDevice.values()].flatMap(entry => {
    if (!entry.primary && !entry.backup) return [];
    const { device } = entry;
    const flown = effective.get(device.id!)?.device ?? device;
    const opens = describeFlownDeployment(deploymentTuple(flown), units.altitude);
    return CHARGE_ROLES.flatMap(role => {
      const part = entry[role];
      return part ? [row(names.get(device.id!)!, opens, chargeRoleLabel(role), part)] : [];
    });
  });
  for (const part of plan.unassigned) rows.push(row('Unassigned', '', nameOr(part, 'Deployment charge'), part));
  return '<h2>Deployment charges (current design)</h2><table><thead><tr>'
    + ['Device', 'Opens', 'Charge', 'Weight', 'Altimeter', 'Note'].map(label => `<th scope="col">${e(label)}</th>`).join('')
    + `</tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

function schematic(tree: RocketTree): string {
  const frame = schematicFrame(tree, { cw: 900, chPx: 120, maxHeight: 120, rulers: false,
    rollW: 0, rollBar: 0, lanes: false, topReserve: 0 });
  const layout = layoutSchematic(tree, { ...frame, roll: 0, idPrefix: 'print' });
  const shape = (s: SchematicShape): string => {
    const attrs = Object.entries(s.attrs).filter(([, v]) => typeof v === 'string' || typeof v === 'number')
      .map(([k, v]) => {
        const name = k.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`);
        return `${name}="${e(exportSvgAttribute(name, String(v)))}"`;
      }).join(' ');
    return `<${s.tag} ${attrs}>${s.text === undefined ? '' : e(s.text)}${(s.children ?? []).map(shape).join('')}</${s.tag}>`;
  };
  const clips = layout.clips.map(c => `<clipPath id="${e(c.id)}"><rect x="-100000" y="-100000" width="200000" height="${c.top + 100000}"/>
<rect x="-100000" y="${c.bottom}" width="200000" height="100000"/></clipPath>`).join('');
  return `<svg class="schematic" aria-label="Current design schematic" role="img" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${frame.w} ${frame.h}"><defs>
<pattern id="bulkhead-hatch" patternUnits="userSpaceOnUse" width="5" height="5"><path d="M0 5 L5 0" stroke="#66748c" stroke-width="0.9"/></pattern>${clips}</defs>${layout.shapes.map(shape).join('')}</svg>`;
}

/** C-A6: the selected flight never borrows figures from today's build. */
export function designPrintHtml(input: DesignPrintInput): string {
  const { tree, info, units: u } = input;
  const name = rocketDisplayName(tree.name);
  const run = input.run ? { ...input.run } : null;
  if (run) reconcileRunStability(run);
  const val = (q: Quantity, v: number | null | undefined, digits?: number) =>
    v === null || v === undefined || !Number.isFinite(v) ? 'Unknown' : `${fmtSi(q, u[q], v, digits)} ${u[q]}`;
  const sec = (v: number | null | undefined) => v == null || !Number.isFinite(v) ? 'Unknown' : `${Number(v.toFixed(3))} s`;
  const table = componentTable(tree, input, input.infoFor, input.componentFlightSettings);
  const massScopeColumn = table.headers.indexOf(COMPONENT_MASS_SCOPE);
  const ownFlightColumn = table.headers.indexOf(COMPONENT_OWN_FLIGHT_SETTING);
  let resolvedRings: RocketTree | undefined;
  let positionedRings: Parameters<typeof couplerRingFitNote>[3];
  const cells = table.rows.map((row, index) => {
    const dimensions = table.dimensionColumns
      .filter(i => row[i] !== '').map(i => `${String(table.headers[i])}: ${String(row[i])}`).join('; ');
    const n = table.nodes[index];
    const finDimensions: string[] = [];
    let tabCaution = '';
    if (n && oversizedFinOutline(n)) {
      finDimensions.push(FIN_DRAWING_OMISSION_NOTE);
    } else if (n?.type.endsWith('finset')) {
      const cut = finTabCutNote(n, finTabSpan(n, finRootChord(n), undefined), u.length);
      if (cut) tabCaution = note(cut, 'caution');
    }
    if (n?.type === 'freeformfinset') {
      const points = kernelFinPoints(finOutline(n).map(({ x, y }) => [x, y]));
      let fore = Infinity;
      let aft = -Infinity;
      let span = -Infinity;
      for (const [x, y] of points) {
        fore = Math.min(fore, x);
        aft = Math.max(aft, x);
        span = Math.max(span, y);
      }
      finDimensions.push(`Root chord: ${val('length', finRootChord({ ...n, points }), 3)}`,
        `Span from root: ${val('length', span, 3)}`,
        `Axial extent: ${val('length', aft - fore, 3)}`);
    }
    const ringDimensions: string[] = [];
    let ringCaution = '';
    if (n && (n.type === 'centeringring' || n.type === 'bulkhead')) {
      try {
        resolvedRings ??= resolveTransitionRadii(tree);
        const ctx = solidContextFor(tree, n, 'fabrication', resolvedRings);
        const outer = paperRingOuterRadius(n, ctx);
        ringDimensions.push(`Outside diameter: ${val('length', 2 * outer, 3)}`);
        const { bore } = paperRingDimensions(n, ctx);
        if (bore !== undefined) ringDimensions.push(`Opening diameter: ${val('length', 2 * bore, 3)}`);
        if (n.type === 'centeringring' && n.id) {
          if (!positionedRings) {
            const positioned = resolveAbsolutePositions(tree);
            let resolved = positioned === tree ? resolvedRings : undefined;
            positionedRings = { positioned, resolveRadii: () => {
              resolved ??= resolveTransitionRadii(positioned);
              return resolved;
            } };
          }
          const advice = couplerRingFitNote(tree, n, u, positionedRings);
          if (advice) ringCaution = note(advice, 'caution');
        }
      } catch (error) {
        if (!ringDimensions.length) ringDimensions.push('Outside diameter: Unknown');
        if (n.type === 'centeringring') ringDimensions.push('Opening diameter: Unknown');
        ringCaution = note(`${error instanceof Error ? error.message : 'Ring dimensions unavailable.'} Do not cut from unresolved dimensions.`, 'caution');
      }
    }
    const materials = [`Material density (${u.density})`, 'Surface density (kg/m²)', 'Line material', 'Line density (kg/m)',
      'Fillet material', `Fillet material density (${u.density})`]
      .map(label => ({ label, value: row[table.headers.indexOf(label)] }))
      .filter(({ label, value }) => value !== '' && value !== undefined && !(label === 'Line material' && n?.type === 'shockcord'))
      .map(({ label, value }) => `${label}: ${String(value)}`);
    const settings = table.flightColumns.filter(i => row[i] !== '').map(i => `${String(table.headers[i])}: ${String(row[i])}`);
    const ownSetting = row[ownFlightColumn];
    const flightSettings = settings.length ? `<br>${e(`Setting for flight: ${settings.join('; ')}`)}` : '';
    const mass = row[8] === '' ? row[table.coveredMassColumn] : row[8];
    // A stage, a pod set or a strap-on is made of its parts: it has no material or size of its own to be missing.
    const none = n && ['stage', 'parallelstage', 'podset'].includes(n.type) ? '—' : 'Unknown';
    return `<tr><td>${e(row[0])}<br>${e(row[1])}<br>${e(row[2])}</td><td>${[e(row[4] || none), ...materials.map(e)].join('<br>')}</td>
<td>${e([dimensions, ...finDimensions, ...ringDimensions].filter(Boolean).join('; ') || none)}${flightSettings}${ownSetting ? `<br>${e(`${COMPONENT_OWN_FLIGHT_SETTING}: ${ownSetting}`)}` : ''}${tabCaution}${ringCaution}</td>
<td>${e(row[7])}</td><td>${e(mass === '' ? 'Unknown' : mass)}${row[massScopeColumn] ? `<br>${e(row[massScopeColumn])}` : ''}</td></tr>`;
  }).join('');
  const { lines: header, stability: designStability } = dataHeader({ name, info, units: u, stabilityUnit: input.stabilityUnit ?? 'cal', withMotors: input.withMotors,
    appVersion: input.appVersion, omittedFins: hasOversizedFinOutline(tree.components), surfaceOmissions: surfaceOmissionNotes(tree).details,
    maxDiameterM: input.maxDiameterM === undefined && info ? displayMaxDiameter(tree, info.refDiameter) : input.maxDiameterM });
  const failures = input.motorFailures ?? [];
  const omitted = (id: string) => `${mountName(table.nodes.find(n => n.id === id))} (${id})`;
  // C-A6: a partial build is valid, but cannot describe the complete assigned loadout.
  if (info && failures.length) {
    header[2] = `Dry mass ${val('mass', info.massEmpty)}; loaded mass for the complete assigned loadout: Unknown`;
    header[3] = 'CG, CP and stability for the complete assigned loadout: Unknown';
  }
  const headerLines = header.slice(1).map(p);
  if (designStability && !failures.length) {
    headerLines[designStability.index - 1] = `<p class="${designStability.tier}">${e(header[designStability.index]!)}</p>`;
  }
  const body = [`<main class="report"><h1>${e(name)}</h1><h2>Current design</h2>`,
    ...headerLines,
    ...(failures.length ? [note(`The current build omits motors on ${failures.map(f => omitted(f.mountId)).join('; ')}. Its mass, CG and stability do not describe the complete assigned loadout. With all assigned motors, the rocket can have more mass and less stability margin.`, 'caution')] : []),
    p(`Current configuration and motor assignments: ${noteText(input.currentLoadout ?? 'Unknown')}`),
    ...failures.map(f => note(`Motor omitted from build on ${omitted(f.mountId)}: ${f.text}`, 'caution')),
    ...(info ? [] : [note('Design summary unavailable: the current design has no completed build.', 'caution')]),
    schematic(tree), p('Schematic is fitted to the report, not a 1:1 cutting template.'),
    '<h2>Parts in the current design</h2>', p('Mass counts all copies of each part, including all fins of a fin set. An override can include everything inside a part or stage. Skip rows marked “Already counted” when adding masses. Unknown means no computed figure is available.'),
    ...(input.componentFlightSettings ? [p(`Deployment and separation settings for flight configuration: ${noteText(input.componentFlightSettings.name)}.`)] : []),
    `<table><thead><tr><th scope="col">Part / type / stage</th><th scope="col">Material</th><th scope="col">Dimensions</th><th scope="col">Copies</th><th scope="col">Mass (${e(u.mass)})</th></tr></thead><tbody>${cells}</tbody></table>`,
    ...[deploymentChargeTable(input)].filter(Boolean),
    '<h2>Selected flight / range card</h2>'];
  if (!run) body.push(p('No flight selected. Open a saved simulation or launch a flight, then print again.'));
  else {
    const safetyDisclosure = runSafetyLimitsDisclosure(run, u);
    if (safetyDisclosure) body.push(p(safetyDisclosure));
    const missedDeployment = missedDeploymentWithUnavailableSpeed(run);
    if (missedDeployment) body.push(p(missedDeployment));
    const stabilityVerdict = runStabilityState(run);
    const stability = formatRunStability(run, input.stabilityUnit, stabilityVerdict);
    const stabilityText = stability.unit ? `${stability.value} ${stability.unit}` : stability.value;
    const stabilityTier = stabilityVerdict === 'under' ? 'danger' : isStabilityCaution(stabilityVerdict) ? 'caution' : null;
    const stabilityRow = stabilityVerdict && stabilityTier
      ? `<p class="${stabilityTier}">Launch stability: ${e(stabilityReadout(stabilityVerdict, stabilityText))}</p>`
      : p(`Launch stability: ${stabilityText}`);
    const displayedRun = displayRunLoadout(run);
    const namedLaunchLoadout = run.batch !== true && displayedRun.batchMounts !== run.batchMounts;
    const countScope = run.importedSummary ? 'scope not recorded' : motorCountScope(run);
    const installed = validBatchMounts(run.batchMounts)
      ? run.batchMounts.filter(m => m.role !== 'empty') : null;
    const unlit = installed?.filter(mountDidNotIgnite).reduce((sum, m) => sum + m.count, 0) ?? 0;
    const motorConfig = batchMotorConfigLabel(run);
    const motorConfigSuffix = motorConfig ? ` (${motorConfig})` : '';
    body.push(p(flightCardHeader(displayedRun)), p(`Run ID: ${run.id}`),
      // A batch row that records its flown loadout says it once, in the heading (closure review r4).
      ...(loadoutBatch(run) ? [p(`${runConfigurationHeading(run, u.altitude)}${motorConfigSuffix}`)]
        : [p(`Configuration: ${noteText(recordedConfiguration(run) ?? 'Unknown')}${motorConfigSuffix}`),
          p(runConfigurationHeading(run, u.altitude))]),
      p(`Motor count (${countScope}): ${run.motorCount ?? 'Unknown'}`),
      p(installed ? `Complete flight motor count: ${installed.reduce((sum, m) => sum + m.count, 0)} (installed, including ${unlit} that did not ignite).`
        : completeFlightMotorCount(run) && Number.isFinite(run.motorCount)
          ? `Complete flight motor count: ${run.motorCount!} (installed). Mount breakdown unavailable.`
          : 'Complete flight motor count: Unknown (not recorded).'),
      ...(namedLaunchLoadout || (loadoutBatch(run) && installed) ? [] : (run.boosterMotors ?? []).map(m => p(`Other motor: ${m}`))),
      p(`Aerodynamics: ${aeroModelLabel(run.aeroModel, run.rogersKbf)}`));
    for (const curve of Array.isArray(displayedRun.flownCurves) ? displayedRun.flownCurves : []) {
      const { label, impulse, detail } = flownCurveDisplay(curve);
      body.push(p(`${label} ${impulse}${detail}`));
    }
    if (run.importedSummary) body.push(note('Imported summary. Design match and safety are unknown; only the file’s recorded predictions are shown.', 'caution'));
    else if (input.changedSince === null) body.push(note('Design match unknown. These stored results cannot establish a match with the current design.', 'caution'));
    else if (input.changedSince.length) {
      const earlier = input.changedSince.includes(LEGACY_RUN_MATCH_UNCHECKED) ? '' : ' Its results describe the earlier rocket and conditions.';
      body.push(note(`${describeRunChanges(input.changedSince, 'since this flight')}.${earlier}`, 'caution'));
    }
    else body.push(p('This flight matches the current design, motors, conditions and model.'));
    const unavailableDelay = unavailableBatchDelayText(run) ?? missingLaunchLoadoutDelayText(run);
    if (unavailableDelay) body.push(note(unavailableDelay, 'caution'));
    else if (validDelayResolution(run.delayResolution)) {
      const motorNames = delayReportMotorNames(run.delayResolution.mounts, displayedRun, motorMounts(tree).map(m => m.id!));
      const excluded = nonFlightDelayLabels(run);
      const bands = run.delayResolution.mounts.map(m => excluded.has(m.mountId) ? null : publishedDelayBand(m.motorIdentity, m.flownDelay));
      const averages = run.delayResolution.mounts.map((m, i) => excluded.has(m.mountId) || bands[i] ? null : publishedDelayAverage(m.motorIdentity, m.flownDelay));
      const anyBand = bands.some(b => b !== null);
      const anyAverage = averages.some(a => a !== null);
      const anyPublished = anyBand || anyAverage;
      const rows = run.delayResolution.mounts.map((m, i) => {
        const mount = `<tr><th scope="row">${e(`${m.mountName} (${m.mountId})`)}</th><td>${e(noteText(motorNames?.get(m.mountId) ?? '—'))}</td>`;
        const ignition = excluded.get(m.mountId);
        if (ignition) return `${mount}<td>${e(m.motorIdentity)}</td><td>—</td><td>${e(m.mode)}</td><td>Unavailable</td><td>Unavailable</td><td>${e(ignition)}</td>${anyPublished ? '<td>—</td>' : ''}</tr>`;
        const flown = m.flownDelay === 'plugged' ? 'plugged — no ejection charge' : sec(m.flownDelay);
        const marks = (m.exception === 'plugged-on-charge' ? ' · hypothetical charge (motor sold plugged)' : '')
          + (m.mode === 'auto' && m.rawOptimum !== null && m.rawOptimum < 0 ? ' · limited by burnout' : '')
          + (m.customDelay ? ' · Custom simulation' : '');
        return `${mount}<td>${e(m.motorIdentity)}</td>
<td>${e(m.branchName === null || m.branchId === null ? 'Unknown' : `${m.branchName} (${m.branchId})`)}</td>
<td>${e(m.exception ? 'Auto (hypothetical charge)' : m.mode)}</td><td>${e(m.rawOptimum === null ? 'Unavailable' : sec(m.rawOptimum))}</td>
<td>${e(catalogueDelayAdvice(m) ?? (m.recommendedDelay === null ? 'Unavailable' : sec(m.recommendedDelay)))}</td><td>${e(flown + marks)}${m.caution ? note(m.caution, 'caution') : ''}</td>${anyPublished ? `<td>${e(bands[i] ? formatDelayBand(bands[i]) : averages[i] ? formatDelayAverage(averages[i]) : '—')}</td>` : ''}</tr>`;
      }).join('');
      body.push(p('Auto targets each mount’s recovery-free branch apogee and applies its motor delay policy.'),
        `<table aria-label="Per-mount ejection delays"><caption>Ejection delays by mount — selected flight</caption>
<thead><tr><th scope="col">Mount</th><th scope="col">Motor</th><th scope="col">Recorded motor identity</th><th scope="col">Branch</th><th scope="col">Mode</th>
<th scope="col">Ballistic optimum</th><th scope="col">Recommended</th><th scope="col">Flown delay</th>${anyPublished ? '<th scope="col">Published test delays</th>' : ''}</tr></thead><tbody>${rows}</tbody></table>`);
      if (run.delayResolution.mounts.some(m => m.pluggedOnly)) {
        body.push(p('A motor sold only plugged has no charge to time, so it gets no delay advice.'));
      }
      if (run.delayResolution.mounts.some(m => !m.pluggedOnly && m.mode !== 'auto' && m.rawOptimum === null)) {
        body.push(p('Fixed-delay advice needs an established ballistic optimum and one known burnout on the main carrier. A single-mount flight can keep this advice without landing. Multi-mount advice also needs a completed flight with burnout before apogee. A separated carrier or an ambiguous burnout needs its own ballistic flight; the main carrier’s optimum cannot set its charge.'));
      }
      if (anyBand) body.push(p('Published test delays: the shortest and longest delay measured when that motor was fired at that delay setting in its certification tests, and how many motors were fired. The flight fires the charge at exactly the flown delay. A real charge can fire anywhere in that range, and the tests are a small sample of motors, not a guarantee: it can fire outside it too.'));
      if (anyAverage) body.push(`<p>${e(PRINTED_AVERAGE_NOTE)} Source: <a href="${e(PUBLISHED_DELAYS_URL)}" target="_blank" rel="noopener noreferrer">AeroTech’s certification documents</a>.</p>`);
    } else {
      const scalarState = recordedScalarIgnition(run);
      body.push(note(run.delayResolution === undefined
        ? 'Legacy scalar delay evidence. Other mounts’ delays are not recorded. The summary optimum is not established as a primary-mount charge delay.'
        : 'Per-mount delay evidence is invalid or incomplete. Other mounts’ delays cannot be established. The summary optimum is not established as a primary-mount charge delay.', 'caution'));
      if (scalarState) body.push(p(`Primary motor ejection delay: ${scalarState}`));
      else body.push(p(`Primary motor ejection delay flown: ${run.delayS === Infinity ? 'plugged — no ejection charge' : sec(run.delayS)}`),
        p(`${run.delayS === Infinity ? 'Hypothetical motor-eject recommendation (primary motor has no ejection charge). ' : ''}Legacy summary optimum: ${sec(run.optimumDelayS)}; recommended drill-to-fit delay: ${sec(run.recommendedDelayS)}`));
    }
    const results = [
      p(mainFlightStoppedClimbing(run) ? `Highest recorded altitude: ${val('altitude', run.maxAltitude)}; the flight stopped before apogee`
        : `Apogee: ${val('altitude', run.maxAltitude)}; time to apogee: ${sec(run.timeToApogee)}`),
      p(`Peak ground speed: ${val('velocity', run.maxVelocity)}; Mach: ${formatMach(run.maxMach, 'Unknown')}`),
      p(`Peak acceleration: ${val('acceleration', run.maxAcceleration)}`),
      p(`Launch mass: ${val('mass', run.launchMass)}; recovery mass: ${val('mass', run.burnoutMass)}`),
      p(`Launch CG: ${val('length', run.launchCG, 3)}; launch CP: ${val('length', run.launchCP, 3)}`),
      p(`Guide-exit value sources: ${guideExitValueSources(run)}`),
      stabilityRow,
      ...(run.windAngleReserve ? [p(windReserveText(run.windAngleReserve, u)),
        p(windReserveHelp(windReserveUsesKbf(run), run, u))] : []),
      ...(input.windReservePending && !run.windAngleReserve
        ? [p('Wind-angle reserve: still being computed — print again in a moment to include it')] : []),
      ...(input.finishComparison ? [p(finishComparisonText(input.finishComparison, u.altitude))] : []),
      p(`Guide exit speed: ${val('velocity', run.rodExitVelocity)}; thrust : weight: ${formatThrustToWeight(run.thrustToWeightAtRod, 'Unknown')}`),
      p(`Wind: ${val('windspeed', run.windAvg)}; density altitude: ${val('altitude', run.densityAltitudeM)}`),
      p(`Descent rate at landing: ${val('velocity', run.landingRate)}; impact ground speed: ${val('velocity', run.groundHitVelocity)}`),
      p(`Flight time: ${sec(run.totalFlightTime)}; landing distance: ${val('distance', run.landingDistanceM)}`),
    ];
    body.push(`<div class="summary">${results.join('')}</div>`);
    const context = run.exportContext;
    const receipt = validRunExportContext(context) ? weatherReceiptText(context.launch, validWeatherSnapshot(context.weather), { activeOnly: true })
      : weatherReceiptText({ ...DEFAULT_CONDITIONS, windLevels: run.windLevels, windProfileSource: run.windProfileSource }, null);
    if (receipt) {
      const credit = weatherCreditHtml(receipt.geoNames);
      body.push(`<p>${e(receipt.text)} — ${credit}</p>`);
    }
    body.push('<h2>Recovery</h2>');
    const deployment = (d: DeploymentReport) => {
      const cd = flownCd(d, u.length, 'Unknown');
      const basis = deploymentSpeedBasisLabel(d);
      return p(`${d.device}: opens at ${sec(d.time)}, ${val('altitude', d.altitude)}; opening speed ${val('velocity', d.velocityAtDeployment)}${basis ? ` (${basis})` : ''}; descent ${val('velocity', d.descentRate)}; ground speed ${val('velocity', d.groundSpeed)}; Cd ${cd}; diameter ${val('length', d.diameter, 3)}.`);
    };
    if (run.deployments?.length) body.push(...run.deployments.map(deployment));
    else if (run.importedSummary) body.push(p(`${storedDeploymentSpeedLabel(run)}: ${val('velocity', run.velocityAtDeployment)}.${run.storedDeploymentBasis === 'unknown' || run.lastDeploymentGroundSpeed === undefined ? " This cannot establish a device's air-relative opening speed." : ''}`));
    else body.push(p(`Recovery device details unavailable. First recorded deployment: ${val('altitude', run.altitudeAtDeployment)}; opening speed ${val('velocity', run.velocityAtDeployment)}.`));
    for (const branch of run.branches ?? []) {
      const ending = branchEndingText(branch) ?? `landing descent ${val('velocity', branch.landingRate)}`;
      body.push(p(`${branch.name}: ${branch.motorLabel ?? 'motor unknown'}; apogee ${val('altitude', branch.apogee)}; recovery mass ${val('mass', branch.recoveryMass)}; ${ending}${branch.tumbles ? '; tumble recovery' : ''}.`),
        ...branch.deployments.map(deployment));
    }
    body.push(...commentsOf(withoutUnavailableSafetyComments(run)).map(c => note(c.text, c.level === 'warning' ? 'danger' : c.level === 'caution' ? 'caution' : 'information')));
    for (const warning of run.simWarnings ?? []) {
      const w = formatWarning(warning, u, recordedSafetyLimits(run.safetyLimits));
      body.push(note(`${w.label}${w.detail ? ` — ${w.detail}` : ''} (${w.code})`, w.tier));
    }
    body.push(note('These are simulated predictions, not flight measurements or certification. Check the built rocket and launch conditions before flight.'));
  }
  body.push(p('MMRocket Sim uses the OpenRocket 24.12 core; GPL-3.0-or-later. mmrsim.mountainmanrockets.com'), '</main>');
  return printDocument(`${name} — design and flight report`, body.join('\n'));
}

/**
 * The card's first line. A stored run can lack rocket, manufacturer or motor
 * (loadRuns blanks them only when present), and the card printed "undefined —
 * undefined undefined" (closure audit of v0.194, row E). The screen labels'
 * fallbacks: a missing rocket is left out (formatRunLabel), and a missing
 * motor reads "Unknown motor". A complete run prints exactly as before.
 */
function flightCardHeader(run: SimRun): string {
  const text = runLabelText;
  const motorName = text(runMotorName(run));
  const named = (run.motorConfig ?? '').startsWith('mixed')
    && text(run.manufacturer).split('+').every(m => motorName.includes(`${m} `));
  const motor = (run.batch !== true ? flownLoadoutText(run) : null)
    ?? ([named ? '' : runDisplayManufacturer(run), motorName].filter(Boolean).join(' ') || 'Unknown motor');
  return [text(run.rocket), motor, `flown ${formatRunWhenProse(run.when)}`].filter(Boolean).join(' — ');
}
