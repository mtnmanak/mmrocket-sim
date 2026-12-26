import { flushSession } from './services/session.js';

/** After unmount, finish the debounced write before the next storage clear. */
export function flushTestAutosave(): void {
  flushSession();
}
