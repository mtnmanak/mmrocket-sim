import type { MountMotor } from '../model/design.js';
import { motorLabel } from './motorDb.js';
import { delayPolicy, fixedPluggedOnly, policyDelayOptions } from './motorDelayPolicy.js';
import { labelCatalogue, mountedDelayEntry } from './motorLabels.js';

/**
 * WHAT THE MOTOR CARD'S DELAY CONTROLS DO TO A MOUNT'S MOTOR — the typed
 * delay, the plugged box and the auto box. Each rewrites three things that
 * must move together: the delay, the Auto flag and the label, whose suffix
 * ("-14", "-P", " (auto delay)") the pad-mass line and the batch note read.
 * They were written inline in App's JSX, which no test drove (audit
 * 2026-09-30, item 20).
 */

// Use the catalogue-aware motorLabel rule below; the unused string-only
// copy could drift (audit 2026-10-11, S7b-3).

/**
 * A delay chosen or typed into the card. It overrides Auto.
 */
export function withDelay(mm: MountMotor, delay: number): MountMotor {
  const catalogue = labelCatalogue();
  const label = motorLabel(mountedDelayEntry(mm, catalogue), delay, {}, catalogue);
  return {
    ...mm,
    spec: { ...mm.spec, ejectionDelay: delay },
    meta: { ...mm.meta, autoDelay: false, label },
    label,
  };
}

/**
 * The plugged box. Ticked: no ejection charge (removed for electronic
 * deployment, or a factory -P motor). A factory plugged-only motor stays
 * plugged. Otherwise, unticking takes the checked stock setting, the longest
 * listed delay, or 6 s when the motor lists none.
 * Either way the delay is now a fixed one, so Auto goes off.
 */
export function withPlugged(mm: MountMotor, plugged: boolean): MountMotor {
  const entry = mountedDelayEntry(mm);
  const policy = delayPolicy(entry);
  if (plugged || fixedPluggedOnly(policy)) return withDelay(mm, Infinity);
  const checkedOptions = policy.kind === 'fixed' || policy.shippedDelay !== undefined || policy.adjustmentSettings !== undefined;
  const finite = (checkedOptions ? policyDelayOptions(entry) : mm.meta.availableDelays ?? []).filter(Number.isFinite);
  return withDelay(mm, finite[finite.length - 1] ?? 6);
}

/**
 * The auto box. The delay is left as it is — on Auto a flight decides what it
 * flies, and off again the motor goes back to it — and the label says which.
 */
export function withAuto(mm: MountMotor, auto: boolean): MountMotor {
  const catalogue = labelCatalogue();
  const entry = mountedDelayEntry(mm, catalogue);
  if (auto && fixedPluggedOnly(delayPolicy(entry))) return withDelay(mm, Infinity);
  const label = motorLabel(entry, mm.spec.ejectionDelay, { autoDelay: auto }, catalogue);
  return {
    ...mm,
    meta: { ...mm.meta, autoDelay: auto, label },
    label,
  };
}
