import type { SavedConfig } from '../model/design.js';
import type { Preferences } from './preferences.js';

export function sortConfigurations(configs: SavedConfig[], sort: Preferences['configurationSort'],
  label: (config: SavedConfig) => string): SavedConfig[] {
  if (!sort || sort === 'creation') return configs;
  const motorLabel = (c: SavedConfig) => [...Object.values(c.motors).map(m => m.label), ...(c.unmatched ?? [])].join(', ') || 'No motors';
  const key = sort.startsWith('motor') ? motorLabel : label;
  // A stable sort keeps file order for ties and leaves the saved array alone.
  return [...configs].sort((a, b) => {
    const compared = key(a).localeCompare(key(b), undefined, { numeric: true, sensitivity: 'base' });
    return sort.endsWith('-desc') ? -compared : compared;
  });
}
