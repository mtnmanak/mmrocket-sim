import { useState } from 'react';
import { NumField } from './NumField.js';

export function FixedMotorDelayPicker<T>({ id, name, delay, autoDelay, choices, allowCustom, onDelay, restore,
  onEditStart, editContext, describedBy }: {
  id: string; name: string; delay: number;
  autoDelay: boolean;
  choices: readonly { delay: number; label: string }[];
  allowCustom: boolean;
  onDelay: (delay: number) => void;
  restore?: { value: T; apply: (previous: T) => void };
  onEditStart?: () => void;
  editContext?: string | null;
  describedBy?: string;
}) {
  const [customEditMode, setCustomEditMode] = useState<boolean | null>(null);
  // A mode change ends an open Custom edit. Its committed delay still comes
  // back from the mount when the user switches off Auto.
  if (customEditMode !== null && customEditMode !== autoDelay) setCustomEditMode(null);
  const sold = choices.some(choice => choice.delay === delay);
  const unknown = !Number.isFinite(delay) && delay !== Infinity;
  const custom = customEditMode === autoDelay || (!autoDelay && !sold && !unknown);
  return <>
    <select id={id} aria-label={`Ejection delay for ${name}`} aria-describedby={describedBy}
      value={custom ? 'custom' : autoDelay ? 'auto' : unknown ? 'unknown' : String(delay)}
      onChange={event => {
        const value = event.target.value;
        setCustomEditMode(value === 'custom' ? autoDelay : null);
        if (value !== 'custom') onDelay(Number(value));
      }}>
      {autoDelay && <option value="auto" disabled>Auto (optimal)</option>}
      {choices.map(choice => <option key={choice.delay} value={choice.delay}>{choice.label}</option>)}
      {unknown && <option value="unknown" disabled>Unknown delay</option>}
      {allowCustom ? <option value="custom">Custom (simulation){!sold && delay === Infinity ? ' (plugged)' : ''}</option>
        : custom && <option value="custom" disabled>Custom (simulation), {delay} s</option>}
    </select>
    {allowCustom && custom && <NumField value={Number.isFinite(delay) ? delay : undefined} step={1} max={60}
      ariaLabel={`Custom delay (s) for ${name}`}
      onEditStart={onEditStart}
      editContext={editContext}
      describedBy={describedBy}
      restore={restore}
      onEditEnd={() => setCustomEditMode(null)}
      onCommit={(value, focused) => {
        if (value === null) return;
        setCustomEditMode(focused ? false : null);
        onDelay(value);
      }} />}
  </>;
}
