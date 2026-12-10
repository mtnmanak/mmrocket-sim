import { useState } from 'react';
import { NumField } from './NumField.js';

export function FixedMotorDelayPicker({ id, name, delay, choices, onDelay }: {
  id: string; name: string; delay: number;
  choices: readonly { delay: number; label: string }[];
  onDelay: (delay: number) => void;
}) {
  const [editingCustom, setEditingCustom] = useState(false);
  const sold = choices.some(choice => choice.delay === delay);
  const custom = editingCustom || !sold;
  return <>
    <select id={id} aria-label={`Ejection delay for ${name}`} value={custom ? 'custom' : String(delay)}
      onChange={event => {
        const value = event.target.value;
        setEditingCustom(value === 'custom');
        if (value !== 'custom') onDelay(Number(value));
      }}>
      {choices.map(choice => <option key={choice.delay} value={choice.delay}>{choice.label}</option>)}
      <option value="custom">Custom (simulation){!sold && delay === Infinity ? ' (plugged)' : ''}</option>
    </select>
    {custom && <NumField value={Number.isFinite(delay) ? delay : undefined} step={1} max={60}
      ariaLabel={`Custom delay (s) for ${name}`} onCommit={value => {
        if (value === null) return;
        setEditingCustom(!choices.some(choice => choice.delay === value));
        onDelay(value);
      }} />}
  </>;
}
