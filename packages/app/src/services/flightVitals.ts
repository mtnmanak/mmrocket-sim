import { savedConfigLabel, type SavedConfig } from '../model/design.js';
import type { RocketTree } from '@online-openrocket/engine';
import { noteField, noteText } from './noteField.js';

/**
 * The vitals strip's Flight item (CFG-SPEC B3, ruling D3): which flight
 * configuration Launch flies, then its motor.
 *
 * - `name`: the active configuration's own (user or file) name; "Working
 *   settings" exactly when the chooser shows "Working settings (not saved)"
 *   (`working`, from flightState's isWorkingSettings — with or without saved
 *   configurations beside it; CFG-3 review, finding 5); otherwise null,
 *   because an unnamed configuration's label IS its motor list, which the
 *   motor label already says.
 * - `title`: the configuration's label and every loaded motor.
 */
export function flightVitals({ active, working, motors, tree }: {
  tree?: RocketTree;
  active: SavedConfig | undefined;
  /** The chooser shows "Working settings (not saved)" (isWorkingSettings). */
  working: boolean;
  /** Every loaded motor, primary first: its mount and its tooltip text. */
  motors: readonly { mount: string; text: string }[];
}): { name: string | null; title: string } {
  const own = active?.name?.trim();
  const detached = !active && working;
  const name = own ? noteText(own) : detached ? 'Working settings' : null;
  const config = active
    ? `Flight configuration “${noteField(savedConfigLabel(active, tree))}”`
    : detached ? 'Working settings (not saved as a flight configuration)'
      : 'No saved flight configuration';
  const loaded = motors.length === 0 ? 'no motor loaded'
    : `${motors.length === 1 ? 'motor' : 'motors'}: ${motors.map((m) => `${noteText(m.mount)} — ${noteText(m.text)}`).join('; ')}`;
  return { name, title: `${config} · ${loaded}. Choose or edit it on Motors & Configuration.` };
}
