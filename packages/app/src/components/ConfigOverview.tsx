import { mountNamesOf } from '../services/designDerivation.js';
import { installedMounts } from '../services/flightRunner.js';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ComponentNode } from '@online-openrocket/engine';
import { savedConfigLabel, type FlightTree, type IgnitionTuple, type SavedConfig } from '../model/design.js';
import { sortConfigurations } from '../prefs/configurationSort.js';
import { motorMounts, nameOr, stages } from '../tree/treeModel.js';
import { DISPLAY_NAME } from '../tree/schema.js';
import { deploymentTuple } from '../services/foreignConfigLayers.js';
import { separationTuple } from '../services/flightOverrideText.js';
import { describeFlownDeployment, describeFlownIgnition, describeFlownSeparation, unlitIgnitionText, unlitOverrideReason } from '../services/flightOverrideSummary.js';
import { usePrefs } from '../prefs/PrefsContext.js';
import { overrideFor } from '../services/flightState.js';
import { noteText } from '../services/noteField.js';
import { recoveryDeviceNames } from '../tree/deploymentCharges.js';

type Part = { node: ComponentNode; family: 'recovery' | 'separation' | 'ignition' };

export function configurationParts(tree: FlightTree): Part[] {
  const parts: Part[] = motorMounts(tree).filter(node => node.id).map(node => ({ node, family: 'ignition' }));
  const top = stages(tree)[0];
  const visit = (nodes: ComponentNode[]) => {
    for (const node of nodes) {
      if (node.id && (node.type === 'parachute' || node.type === 'streamer')) parts.push({ node, family: 'recovery' });
      if (node.id && node !== top && (node.type === 'stage' || node.type === 'parallelstage')) parts.push({ node, family: 'separation' });
      visit(node.children ?? []);
    }
  };
  visit(tree.components);
  return parts;
}

function partValue(part: Part, config: Pick<SavedConfig, 'motors' | 'deployments' | 'separations' | 'ignitions' | 'unmatchedRefs'>,
  tree: FlightTree, unit: string, sources: ReturnType<typeof installedMounts>, refusedMountIds?: readonly string[]) {
  const { node, family } = part;
  const id = node.id!;
  if (family === 'ignition') {
    const motor = overrideFor(config.motors, id);
    const ignition = overrideFor(config.ignitions, id);
    const describe = (tuple: IgnitionTuple) => {
      const reason = unlitOverrideReason(tree, id, tuple, sources, config);
      return reason && reason !== 'never' ? `Does ${unlitIgnitionText(reason)}` : describeFlownIgnition(tuple);
    };
    if (!motor) {
      const ref = overrideFor(config.unmatchedRefs, id);
      const status = ref ? `${noteText(ref.designation)} (not loaded)` : 'No motor';
      return {
        text: ignition ? `${status} · ${describe(ignition)} (applies when a motor is loaded)` : status,
        override: !!ignition,
      };
    }
    const status = refusedMountIds?.includes(id) ? 'omitted from build'
      : describe(ignition ?? overrideFor(tree.ignitionDefaults, id) ?? motor.ignition);
    return { text: `${motor.label} · ${status}`, override: !!ignition };
  }
  const tuple = family === 'recovery' ? overrideFor(config.deployments, id) : overrideFor(config.separations, id);
  const effectiveNode = { ...node, ...tuple };
  return { text: family === 'recovery' ? describeFlownDeployment(deploymentTuple(effectiveNode), unit)
    : describeFlownSeparation(separationTuple(effectiveNode), unit), override: !!tuple };
}

type ConfigOverviewProps = {
  configs: SavedConfig[]; activeConfigId: string | null; tree: FlightTree;
  configurationLoading?: boolean;
  refusedMountIds?: readonly string[];
  onApply: (config: SavedConfig) => void;
  onShowPart: (id: string, family: Part['family']) => void;
};

const CONFIGURATIONS_PER_PAGE = 16;
const PARTS_PER_PAGE = 12;

export function ConfigOverview(props: ConfigOverviewProps) {
  const [open, setOpen] = useState(false);
  return <details className="panel config-overview" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>All configurations</summary>
    {open && (props.configs.length > 0 ? <ConfigOverviewTable {...props} /> : <p className="comp-stats">No saved configurations.</p>)}
  </details>;
}

function ConfigOverviewTable({ configs, activeConfigId, tree, onApply, onShowPart, refusedMountIds, configurationLoading = false }: ConfigOverviewProps) {
  const { prefs } = usePrefs();
  const mountNames = useMemo(() => mountNamesOf(motorMounts(tree)), [tree]);
  const recoveryNames = useMemo(() => recoveryDeviceNames(tree), [tree]);
  const partName = (part: Part) => {
    if (part.family === 'ignition') return mountNames[part.node.id!] ?? 'a removed mount';
    const recovery = part.family === 'recovery' ? recoveryNames.get(part.node.id!) : undefined;
    return recovery ?? nameOr(part.node, DISPLAY_NAME[part.node.type]);
  };
  const parts = useMemo(() => configurationParts(tree), [tree]);
  const sort = prefs.configurationSort;
  const sortByName = sort === 'name' || sort === 'name-desc';
  const nameSortLabels = useMemo(() => sortByName ? new Map(configs.map(config => [config, savedConfigLabel(config, tree)])) : null,
    [configs, tree, sortByName]);
  const displayed = useMemo(() => sortConfigurations(configs, sort, config => nameSortLabels!.get(config)!),
    [configs, sort, nameSortLabels]);
  const [configPage, setConfigPage] = useState(0);
  const [partPage, setPartPage] = useState(0);
  const configStart = pageStart(configPage, CONFIGURATIONS_PER_PAGE, displayed.length);
  const shownConfigs = useMemo(() => displayed.slice(configStart, configStart + CONFIGURATIONS_PER_PAGE).map(config => ({
    config, label: nameSortLabels?.get(config) ?? savedConfigLabel(config, tree),
  })), [displayed, configStart, nameSortLabels, tree]);
  const partStart = pageStart(partPage, PARTS_PER_PAGE, parts.length);
  const shownParts = parts.slice(partStart, partStart + PARTS_PER_PAGE);
  const region = useRef<HTMLDivElement>(null);
  const activeHeading = useRef<HTMLTableCellElement>(null);
  const headingToFocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (headingToFocus.current !== null && headingToFocus.current === activeConfigId) {
      (activeHeading.current ?? region.current)?.focus();
    }
    headingToFocus.current = null;
  }, [activeConfigId]);
  return <>
      <div className="config-bar">
        <PageSelect label="Configuration page" page={configStart / CONFIGURATIONS_PER_PAGE} size={CONFIGURATIONS_PER_PAGE}
          count={displayed.length} onChange={setConfigPage} />
        <PageSelect label="Part page" page={partStart / PARTS_PER_PAGE} size={PARTS_PER_PAGE} count={parts.length} onChange={setPartPage} />
      </div>
      <div ref={region} className="config-table-scroll" role="region" aria-label="All configurations" tabIndex={0}>
        <table className="config-table">
          <caption className="sr-only">Effective settings for saved flight configurations</caption>
          <thead><tr><th scope="col">Configuration</th>{shownParts.map(p => <th key={p.node.id} scope="col">
            {partName(p)}<br />{p.family === 'ignition' ? 'Motor · ignition' : p.family === 'recovery' ? 'Recovery' : 'Separation'}
          </th>)}</tr></thead>
          <tbody>{shownConfigs.map(({ config, label }) => {
            // The active configuration is already applied. Re-applying it resets
            // Undo and replaces the notice bar, so its row only navigates: its
            // name is not a button, and a cell goes to that part's row (review
            // of b9-int, finding 2). The choosers never re-apply it either.
            const active = config.id === activeConfigId;
            const refused = active ? refusedMountIds : undefined;
            const sources = installedMounts(Object.entries(config.motors), refused);
            const number = configs.indexOf(config) + 1;
            return <tr key={config.id} aria-current={active ? 'true' : undefined}>
              <th scope="row" tabIndex={active ? -1 : undefined} ref={active ? activeHeading : undefined}>{active ? <span>{label}</span>
                : <button className="file-btn" aria-label={`Apply ${label} — configuration ${number}`}
                  disabled={configurationLoading} title={configurationLoading ? 'Wait for the motor to finish loading' : undefined}
                  onClick={() => { headingToFocus.current = config.id; onApply(config); }}>{label}</button>}
                {config.isDefault && <span> — file default</span>}
                {active && <span className="config-active-tag"> — active</span>}
              </th>
              {shownParts.map(part => {
                const value = partValue(part, config, tree, prefs.units.altitude, sources, refused);
                const what = `${partName(part)}: ${value.text}${value.override ? ' — override' : ''}`;
                return <td key={part.node.id}><button className="file-btn" onClick={() => {
                  if (!active && configurationLoading) return;
                  if (!active) onApply(config);
                  onShowPart(part.node.id!, part.family);
                }}
                  disabled={!active && configurationLoading}
                  title={!active && configurationLoading ? 'Wait for the motor to finish loading' : undefined}
                  aria-label={active ? `Show ${what} — ${label}, the active configuration`
                    : `Apply ${label} — configuration ${number}; ${what}`}>
                  {value.text}{value.override && <strong> — override</strong>}
                </button></td>;
              })}
            </tr>;
          })}</tbody>
        </table>
      </div>
  </>;
}

function pageStart(page: number, size: number, count: number): number {
  return Math.min(page, Math.max(0, Math.ceil(count / size) - 1)) * size;
}

function PageSelect({ label, page, size, count, onChange }: {
  label: string; page: number; size: number; count: number; onChange: (page: number) => void;
}) {
  if (count <= size) return null;
  return <label className="config-chooser">{label}
    <select aria-label={label} value={page} onChange={e => onChange(Number(e.target.value))}>
      {Array.from({ length: Math.ceil(count / size) }, (_, i) => <option key={i} value={i}>
        {i * size + 1}–{Math.min((i + 1) * size, count)} of {count}
      </option>)}
    </select>
  </label>;
}
