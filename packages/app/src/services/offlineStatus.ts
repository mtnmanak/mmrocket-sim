import { useSyncExternalStore } from 'react';
import type { registerSW } from 'virtual:pwa-register';
import { guardPrecache, incompleteOfflineCopy, inspectPrecache, lookAtPrecache, type PrecacheAnswer } from './precacheGuard.js';

type Register = typeof registerSW;
type Registered = NonNullable<NonNullable<Parameters<Register>[0]>['onRegisteredSW']>;
export type OfflineStatus =
  | { kind: 'unknown' }
  | { kind: 'ready'; detail: string }
  | { kind: 'unavailable'; reason: string; detail: string };

export function offlineStatusText(status: OfflineStatus): string {
  if (status.kind === 'unknown') return '';
  if (status.kind === 'ready') return 'Offline copy ready';
  return status.reason === 'unsupported'
    ? 'Offline copy not available in this browser'
    : `Offline copy not available — ${status.reason}`;
}

function errorText(error: unknown): string {
  try { return error instanceof Error ? error.message : String(error); }
  catch { return 'Unknown browser error'; }
}

/**
 * While files are missing the app looks again, and each look asks the worker to download them. Most downloads take a moment, some take minutes;
 * a worker that is not downloading has just failed, so the next tries come less and less often.
 */
const LOOK_AGAIN_MS = { repairing: [500, 1000, 2000, 5000], waiting: [10_000, 30_000, 60_000, 300_000] };

/** No stored flag: readiness belongs to this browser/container and this load. */
export function createOfflineStatusStore() {
  let state: OfflineStatus = { kind: 'unknown' };
  const listeners = new Set<() => void>();
  let generation = 0;
  let registrationError = '';
  const publish = (next: OfflineStatus) => {
    state = next;
    listeners.forEach((listener) => listener());
  };
  const unavailable = (reason: string, detail: string): OfflineStatus => ({ kind: 'unavailable', reason, detail });
  const downloadMissing = (controller: ServiceWorker, detail: string) => unavailable('download missing',
    `Service worker ${controller.state}. ${detail} Reconnect, or reopen the app with a connection.`);
  const readyStatus = (controller: ServiceWorker, detail: string): OfflineStatus => ({
    kind: 'ready', detail: `Service worker ${controller.state}. ${detail}`
      + (registrationError ? ` Registration check failed: ${registrationError}` : ''),
  });
  const workerStatus = (controller: ServiceWorker, ready: boolean | null) => ready === null
    ? unavailable('could not verify', 'The service worker could not read Cache Storage.')
    : ready ? readyStatus(controller, 'The complete offline copy is cached.') : downloadMissing(controller, incompleteOfflineCopy);

  let nextLook: ReturnType<typeof setTimeout> | undefined;
  let looks = { repairing: 0, waiting: 0 };
  /** A silent worker gets a second local readiness check even while offline. */
  function lookLater(phase: keyof typeof LOOK_AGAIN_MS, silent = false): void {
    clearTimeout(nextLook);
    if (navigator.onLine === false && !silent) return;
    if (phase === 'waiting') looks.repairing = 0;
    const delays = LOOK_AGAIN_MS[phase];
    nextLook = setTimeout(() => { void recheck(); }, delays[Math.min(looks[phase]++, delays.length - 1)]);
  }
  function publishWorker(sw: ServiceWorkerContainer, controller: ServiceWorker, ticket: number, answer: PrecacheAnswer | undefined): void {
    if (ticket !== generation || sw.controller !== controller) return;
    // No answer this time from a worker that has answered before: what is shown stays.
    if (answer) publish(workerStatus(controller, answer.ready));
    if (state.kind !== 'ready') lookLater(answer?.repairing ? 'repairing' : 'waiting');
  }

  // registerSW has no general "controlling" callback. Its onNeedReload is an
  // update-only reload override; leave that alone and use controllerchange.
  async function recheck(onChecked?: (status: OfflineStatus, empty?: ServiceWorkerRegistration) => void): Promise<void> {
    const ticket = ++generation;
    clearTimeout(nextLook);
    let next: OfflineStatus;
    let empty: ServiceWorkerRegistration | undefined;
    let again = false;
    let silent = false;
    try {
      const sw = navigator.serviceWorker;
      if (!sw) {
        next = unavailable('unsupported', 'Service workers are unavailable in this browser context.');
      } else {
        const controller = sw.controller;
        const reg = controller ? await sw.getRegistration() : undefined;
        // Stopped, or a newer probe asks already.
        if (ticket !== generation) return;
        if (!controller || !reg || reg.active?.scriptURL !== controller.scriptURL) {
          next = registrationError
            ? unavailable('registration failed', registrationError)
            : { kind: 'unknown' };
        } else {
          const copy = await inspectPrecache(controller, reg.scope, () => globalThis.caches);
          // Do not publish evidence from a worker that lost control while awaiting storage.
          if (sw.controller !== controller) return;
          if (!copy.legacy) {
            publishWorker(sw, controller, ticket, copy.answer);
            return;
          }
          // A worker from before the protocol, or one that was slow with its first answer: ask once more.
          again = looks.waiting === 0;
          silent = true;
          next = copy.ready ? { kind: 'unknown' } : downloadMissing(controller, copy.detail);
          if (!copy.ready) empty = reg;
        }
      }
    } catch (error) {
      again = true;
      next = unavailable('could not verify', errorText(error));
    }
    // An install callback or a newer probe is stronger than an older async result.
    if (ticket !== generation) return;
    onChecked?.(next, empty);
    publish(next);
    if (again) lookLater('waiting', silent);
  }

  function start(register: Register, onRegisteredSW: Registered,
    updateCallbacks: Pick<NonNullable<Parameters<Register>[0]>, 'onNeedReload' | 'onNeedRefresh'> = {}): () => void {
    let sw: ServiceWorkerContainer | undefined;
    let stopped = false;
    let repairPending = false;
    let reconnectRequested = false;
    let silentScope: string | undefined;
    let usedLifecycleRetry = false;
    const repair = (reg: ServiceWorkerRegistration) => {
      if (stopped || repairPending) return;
      repairPending = true;
      void guardPrecache(reg).then(outcome => {
        silentScope = outcome === 'server-silent' || outcome === 'offline' ? reg.scope : undefined;
        if (outcome === 'precache-ok' || outcome === 'already-tried' || outcome === 'held' || outcome === 'reloaded') {
          reconnectRequested = false;
        }
      }).catch(() => { /* Offline diagnostics must not prevent startup. */ })
        .finally(() => {
          repairPending = false;
          if (!stopped && reconnectRequested) check();
        });
    };
    const checkStatus = (allowLifecycleRetry: boolean) => {
      looks = { repairing: 0, waiting: 0 };
      return recheck((status, reg) => {
        if (status.kind === 'ready') reconnectRequested = false;
        if (!reg || repairPending || navigator.onLine === false) return;
        if (reconnectRequested) {
          reconnectRequested = false;
          repair(reg);
        } else if (allowLifecycleRetry && !usedLifecycleRetry && silentScope === reg.scope) {
          // Captive portal sign-in can restore server access without an online event.
          usedLifecycleRetry = true;
          repair(reg);
        }
      });
    };
    const check = () => { void checkStatus(false); };
    const reconnect = () => { reconnectRequested = true; check(); };
    let checkingLifecycle = false;
    const lifecycle = () => {
      if (checkingLifecycle) return;
      checkingLifecycle = true;
      void checkStatus(true).finally(() => { checkingLifecycle = false; });
    };
    const visible = () => { if (document.visibilityState === 'visible') lifecycle(); };
    try {
      sw = navigator.serviceWorker;
      if (!sw) {
        publish(unavailable('unsupported', 'Service workers are unavailable in this browser context.'));
        return () => {};
      }
      sw.addEventListener('controllerchange', check);
      globalThis.window?.addEventListener('pageshow', lifecycle);
      globalThis.window?.addEventListener('online', reconnect);
      globalThis.window?.addEventListener('offline', lifecycle);
      globalThis.document?.addEventListener('visibilitychange', visible);
      check();
      register({
        immediate: true,
        ...updateCallbacks,
        onOfflineReady: () => {
          if (stopped) return;
          const ticket = ++generation;
          clearTimeout(nextLook);
          reconnectRequested = false;
          registrationError = '';
          const installed = { kind: 'ready', detail: 'The service worker reported that the offline download finished. Rehearse in airplane mode before field use.' } as const;
          const container = sw;
          const controller = container?.controller;
          if (!container || !controller) { publish(installed); return; }
          void lookAtPrecache(controller).then(answer => {
            if (ticket !== generation || container.controller !== controller) return;
            if (answer) publishWorker(container, controller, ticket, answer);
            else {
              publish(installed);
              lookLater('waiting');
            }
          });
        },
        onRegisterError: (error: unknown) => {
          if (stopped) return;
          ++generation;
          registrationError = errorText(error);
          // A failed update check need not destroy an existing offline copy.
          publish(unavailable('registration failed', registrationError));
          check();
        },
        onRegisteredSW: (url, reg) => {
          if (stopped) return;
          check();
          onRegisteredSW(url, reg);
          if (reg) repair(reg);
        },
      });
    } catch (error) {
      ++generation;
      publish(unavailable('could not verify', errorText(error)));
    }
    return () => {
      stopped = true;
      ++generation;
      clearTimeout(nextLook);
      try { sw?.removeEventListener('controllerchange', check); } catch { /* browser denied access */ }
      globalThis.window?.removeEventListener('pageshow', lifecycle);
      globalThis.window?.removeEventListener('online', reconnect);
      globalThis.window?.removeEventListener('offline', lifecycle);
      globalThis.document?.removeEventListener('visibilitychange', visible);
    };
  }

  return {
    getSnapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start,
    recheck,
  };
}

export const offlineStatus = createOfflineStatusStore();
export function useOfflineStatus(): OfflineStatus {
  return useSyncExternalStore(offlineStatus.subscribe, offlineStatus.getSnapshot);
}
