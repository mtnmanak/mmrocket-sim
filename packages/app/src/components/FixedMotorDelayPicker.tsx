import { useState } from 'react';
import { NumField } from './NumField.js';

export function FixedMotorDelayPicker({ id, name, delay, autoDelay, choices, onDelay }: {
  id: string; name: string; delay: number;
  autoDelay: boolean;
  choices: readonly { delay: number; label: string }[];
  onDelay: (delay: number) => void;
}) {
  const [customEditMode, setCustomEditMode] = useState<boolean | null>(null);
  // A mode change ends an open Custom edit. Its committed delay still comes
  // back from the mount when the user switches off Auto.
  if (customEditMode !== null && customEditMode !== autoDelay) setCustomEditMode(null);
  const sold = choices.some(choice => choice.delay === delay);
  const custom = customEditMode === autoDelay || (!autoDelay && !sold);
  return <>
    <select id={id} aria-label={`Ejection delay for ${name}`} value={custom ? 'custom' : autoDelay ? 'auto' : String(delay)}
      onChange={event => {
        const value = event.target.value;
        setCustomEditMode(value === 'custom' ? autoDelay : null);
        if (value !== 'custom') onDelay(Number(value));
      }}>
      {autoDelay && <option value="auto" disabled>Auto (optimal)</option>}
      {choices.map(choice => <option key={choice.delay} value={choice.delay}>{choice.label}</option>)}
      <option value="custom">Custom (simulation){!sold && delay === Infinity ? ' (plugged)' : ''}</option>
    </select>
    {custom && <NumField value={Number.isFinite(delay) ? delay : undefined} step={1} max={60}
      ariaLabel={`Custom delay (s) for ${name}`} onCommit={value => {
        if (value === null) return;
        setCustomEditMode(null);
        onDelay(value);
      }} />}
  </>;
}
