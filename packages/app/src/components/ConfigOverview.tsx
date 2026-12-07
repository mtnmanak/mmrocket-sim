import { mountNamesOf } from '../services/designDerivation.js';
import { useMemo } from 'react';
import type { ComponentNode } from '@online-openrocket/engine';
import { savedConfigLabel, type FlightTree, type SavedConfig } from '../model/design.js';
import { sortConfigurations } from '../prefs/configurationSort.js';
import { motorMounts, nameOr, stages } from '../tree/treeModel.js';
import { DISPLAY_NAME } from '../tree/schema.js';
import { deploymentTuple } from '../services/foreignConfigLayers.js';
import { describeIgnitionTuple, separationTuple } from '../services/flightOverrideText.js';
import { describeFlownDeployment, describeFlownSeparation } from '../services/flightOverrideSummary.js';
import { usePrefs } from '../prefs/PrefsContext.js';
import { overrideFor } from '../services/flightState.js';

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
  tree: FlightTree, unit: string) {
  const { node, family } = part;
  const id = node.id!;
  if (family === 'ignition') {
    const motor = overrideFor(config.motors, id);
    const ref = overrideFor(config.unmatchedRefs, id);
    if (!motor) return { text: ref ? `${ref.designation} (not loaded)` : 'No motor', override: false };
    return { text: `${motor.label} · ${describeIgnitionTuple(overrideFor(config.ignitions, id) ?? overrideFor(tree.ignitionDefaults, id) ?? motor.ignition, 'warning')}`,
      override: !!overrideFor(config.ignitions, id) };
  }
  const tuple = family === 'recovery' ? overrideFor(config.deployments, id) : overrideFor(config.separations, id);
  const effectiveNode = { ...node, ...tuple };
  return { text: family === 'recovery' ? describeFlownDeployment(deploymentTuple(effectiveNode), unit)
    : describeFlownSeparation(separationTuple(effectiveNode), unit), override: !!tuple };
}

export function ConfigOverview({ configs, activeConfigId, tree, onApply, onShowPart, configurationLoading = false }: {
  configs: SavedConfig[]; activeConfigId: string | null; tree: FlightTree;
  configurationLoading?: boolean;
  onApply: (config: SavedConfig) => void;
  onShowPart: (id: string, family: Part['family']) => void;
}) {
  const { prefs } = usePrefs();
  const mountNames = useMemo(() => mountNamesOf(motorMounts(tree)), [tree]);
  const partName = (part: Part) => part.family === 'ignition' ? mountNames[part.node.id!] ?? 'a removed mount' : nameOr(part.node, DISPLAY_NAME[part.node.type]);
  const parts = useMemo(() => configurationParts(tree), [tree]);
  const configLabels = useMemo(() => new Map(configs.map(config => [config, savedConfigLabel(config, tree)])), [configs, tree]);
  const displayed = sortConfigurations(configs, prefs.configurationSort, c => configLabels.get(c)!);
  return <details className="panel config-overview">
    <summary>All configurations</summary>
    {configs.length === 0 ? <p className="comp-stats">No saved configurations.</p> :
      <div className="config-table-scroll" role="region" aria-label="All configurations" tabIndex={0}>
        <table className="config-table">
          <caption className="sr-only">Effective settings for every saved flight configuration</caption>
          <thead><tr><th scope="col">Configuration</th>{parts.map(p => <th key={p.node.id} scope="col">
            {partName(p)}<br />{p.family === 'ignition' ? 'Motor · ignition' : p.family === 'recovery' ? 'Recovery' : 'Separation'}
          </th>)}</tr></thead>
          <tbody>{displayed.map(config => {
            // The active configuration is already applied. Re-applying it resets
            // Undo and replaces the notice bar, so its row only navigates: its
            // name is not a button, and a cell goes to that part's row (review
            // of b9-int, finding 2). The choosers never re-apply it either.
            const active = config.id === activeConfigId;
            const label = configLabels.get(config)!;
              const ordinal = configs.indexOf(config) + 1;
            return <tr key={config.id} aria-current={active ? 'true' : undefined}>
              <th scope="row">{active ? <span>{label}</span>
                : <button className="file-btn" aria-label={`Apply ${label} — configuration ${ordinal}`}
                  disabled={configurationLoading} title={configurationLoading ? 'Wait for the motor to finish loading' : undefined}
                  onClick={() => onApply(config)}>{label}</button>}
                {config.isDefault && <span> — file default</span>}
                {active && <span className="config-active-tag"> — active</span>}
              </th>
              {parts.map(part => {
                const value = partValue(part, config, tree, prefs.units.altitude);
                const what = `${partName(part)}: ${value.text}${value.override ? ' — override' : ''}`;
                return <td key={part.node.id}><button className="file-btn" onClick={() => {
                  if (!active && configurationLoading) return;
                  if (!active) onApply(config);
                  onShowPart(part.node.id!, part.family);
                }}
                  disabled={!active && configurationLoading}
                  title={!active && configurationLoading ? 'Wait for the motor to finish loading' : undefined}
                  aria-label={active ? `Show ${what} — ${label}, the active configuration`
                    : `Apply ${label} — configuration ${ordinal}; ${what}`}>
                  {value.text}{value.override && <strong> — override</strong>}
                </button></td>;
              })}
            </tr>;
          })}</tbody>
        </table>
      </div>}
  </details>;
}
