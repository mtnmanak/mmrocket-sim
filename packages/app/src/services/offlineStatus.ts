import { useSyncExternalStore } from 'react';
import type { registerSW } from 'virtual:pwa-register';
import { askPrecacheReady, askPrecacheRepair, guardPrecache, incompleteOfflineCopy, inspectPrecache, updateTakesOver } from './precacheGuard.js';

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

/** A return to the tab asks for a repair again, but not at once after one that failed: some returns bring two events. */
const REPAIR_PAUSE_MS = 5000;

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

  const repairs = new WeakMap<ServiceWorker, ReturnType<typeof askPrecacheRepair>>();
  // A load, an install, a reconnect and a return to the tab ask for the repair. A newer probe (pageshow comes with every load) can overtake
  // the one that asked, so the request stays until a repair has started or the copy is complete. A running repair answers it too.
  let repairWanted = false;
  let repairEnded = -Infinity;
  // The connection came back while a repair was running: that one may fail, so one more follows it.
  let repairAgain = false;
  async function publishWorker(sw: ServiceWorkerContainer, controller: ServiceWorker, ticket: number,
    ready: boolean | null | undefined): Promise<void> {
    const current = () => ticket === generation && sw.controller === controller;
    // No answer this time from a worker that has answered before: what is shown stays.
    if (!current() || ready === undefined) return;
    publish(workerStatus(controller, ready));
    if (ready) {
      repairWanted = false;
      repairAgain = false;
    }
    if (ready !== false) return;
    let repair = repairs.get(controller);
    if (!repair && repairWanted && navigator.onLine !== false && !updateTakesOver()) {
      repairWanted = false;
      repairAgain = false;
      repair = askPrecacheRepair(controller).finally(() => {
        repairs.delete(controller);
        repairEnded = Date.now();
      });
      repairs.set(controller, repair);
    }
    const repaired = await repair;
    if (repaired === undefined || !current()) return;
    if (repaired === false && repairAgain) {
      repairWanted = true;
      await publishWorker(sw, controller, ticket, false);
    } else publish(workerStatus(controller, repaired));
  }

  // registerSW has no general "controlling" callback. Its onNeedReload is an
  // update-only reload override; leave that alone and use controllerchange.
  async function recheck(onChecked?: (status: OfflineStatus, empty?: ServiceWorkerRegistration) => void,
    repairMissing = false): Promise<void> {
    const ticket = ++generation;
    let next: OfflineStatus;
    let empty: ServiceWorkerRegistration | undefined;
    try {
      const sw = navigator.serviceWorker;
      if (!sw) {
        next = unavailable('unsupported', 'Service workers are unavailable in this browser context.');
      } else {
        const controller = sw.controller;
        if (!(controller && repairs.has(controller)) && (repairMissing || Date.now() - repairEnded >= REPAIR_PAUSE_MS)) repairWanted = true;
        const reg = controller ? await sw.getRegistration() : undefined;
        if (!controller || !reg || reg.active?.scriptURL !== controller.scriptURL) {
          next = registrationError
            ? unavailable('registration failed', registrationError)
            : { kind: 'unknown' };
        } else {
          const copy = await inspectPrecache(controller, reg.scope, () => globalThis.caches);
          // Do not publish evidence from a worker that lost control while awaiting storage.
          if (sw.controller !== controller) return;
          if (!copy.legacy) return await publishWorker(sw, controller, ticket, copy.ready);
          next = copy.ready ? readyStatus(controller, copy.detail) : downloadMissing(controller, copy.detail);
          if (!copy.ready) empty = reg;
        }
      }
    } catch (error) {
      next = unavailable('could not verify', errorText(error));
    }
    // An install callback or a newer probe is stronger than an older async result.
    if (ticket !== generation) return;
    onChecked?.(next, empty);
    publish(next);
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
    const checkStatus = (allowLifecycleRetry: boolean) => recheck((status, reg) => {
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
    }, !allowLifecycleRetry);
    const check = () => { void checkStatus(false); };
    const reconnect = () => {
      reconnectRequested = true;
      repairAgain = true;
      check();
    };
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
          reconnectRequested = false;
          repairWanted = true;
          registrationError = '';
          const installed = { kind: 'ready', detail: 'The service worker reported that the offline download finished. Rehearse in airplane mode before field use.' } as const;
          const container = sw;
          const controller = container?.controller;
          if (!container || !controller) { publish(installed); return; }
          void askPrecacheReady(controller).then(async ready => {
            if (ticket !== generation || container.controller !== controller) return;
            if (ready === undefined) publish(installed);
            else await publishWorker(container, controller, ticket, ready);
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
