import { useSyncExternalStore } from 'react';
import { pageActivity } from './pageActivity.js';
import { isSavingFile } from './saveFile.js';

export type SwUpdateState = {
  kind: 'idle' | 'downloading' | 'ready' | 'failed'; applying: boolean;
  readyVersion?: string; reloadRequired?: boolean; checking?: boolean; repairFailed?: boolean;
};
export interface SwUpdateDeps {
  container: ServiceWorkerContainer;
  initialController: ServiceWorker | null;
  reload: () => void;
  now: () => number;
  otherTabsOpen: () => Promise<boolean>;
  stopRepair?: () => Promise<unknown>;
  isUntouched: () => boolean;
  workerVersion?: (worker: ServiceWorker) => Promise<string | null>;
}

/** Ask the waiting worker for its baked-in build version. */
export function waitingWorkerVersion(worker: ServiceWorker): Promise<string | null> {
  return new Promise(resolve => {
    let channel: MessageChannel | undefined;
    const finish = (version: string | null) => {
      clearTimeout(timer);
      channel?.port1.close();
      channel?.port2.close();
      resolve(version);
    };
    const timer = setTimeout(() => finish(null), 1000);
    try {
      channel = new MessageChannel();
      channel.port1.onmessage = (event: MessageEvent<{ version?: unknown }>) => {
        const version = event.data?.version;
        finish(typeof version === 'string' && /^\d+(\.\d+)+$/.test(version) ? version : null);
      };
      channel.port1.onmessageerror = () => finish(null);
      worker.postMessage({ type: 'MMR_VERSION' }, [channel.port2]);
    } catch { finish(null); }
  });
}

/** The worker sees frozen and busy windows that cannot answer a page ping. */
export function otherTabsOpen(reg: ServiceWorkerRegistration): Promise<boolean> {
  return new Promise(resolve => {
    if (!reg.active) { resolve(true); return; }
    let channel: MessageChannel | undefined;
    const finish = (others: boolean) => {
      clearTimeout(timer);
      channel?.port1.close();
      channel?.port2.close();
      resolve(others);
    };
    const timer = setTimeout(() => finish(true), 1000);
    try {
      channel = new MessageChannel();
      channel.port1.onmessage = (event: MessageEvent<{ windows?: unknown }>) => {
        const count = event.data?.windows;
        finish(typeof count !== 'number' || !Number.isFinite(count) || count < 1 || count > 1);
      };
      channel.port1.onmessageerror = () => finish(true);
      reg.active.postMessage({ type: 'MMR_COUNT_WINDOWS' }, [channel.port2]);
    } catch { finish(true); }
  });
}

/**
 * Questions that this page has open with the worker in charge (services/precacheGuard.ts). A browser hands over to the new worker
 * only when the old one is idle. A question that reaches the old one after SKIP_WAITING starts it again, and Chrome then hands over
 * at the next navigation and loses that request: "Updating…" for six seconds and a second click (measured 24 December 2026).
 * So the hand-over waits for open questions, and nothing is asked while `applying` stands.
 */
const openQuestions = new Set<Promise<unknown>>();
export function trackWorkerQuestion<T>(question: Promise<T>): Promise<T> {
  openQuestions.add(question);
  const done = () => { openQuestions.delete(question); };
  void question.then(done, done);
  return question;
}
const questionsAnswered = () => Promise.allSettled([...openQuestions]);
const QUESTION_WAIT_MS = 1000;

/**
 * Ends a repair of the offline copy in the worker in charge, in whichever tab it began: the new version brings a copy of its own.
 * Settles when that worker has nothing left to do, or after a second (one from before v0.259 does not know the message).
 */
export function stopRepair(reg: ServiceWorkerRegistration): Promise<void> {
  return new Promise(resolve => {
    let channel: MessageChannel | undefined;
    const finish = () => {
      clearTimeout(timer);
      channel?.port1.close();
      channel?.port2.close();
      resolve();
    };
    const timer = setTimeout(finish, QUESTION_WAIT_MS);
    try {
      channel = new MessageChannel();
      channel.port1.onmessage = finish;
      reg.active!.postMessage({ type: 'MMR_PRECACHE_STOP' }, [channel.port2]);
    } catch { finish(); }
  });
}

export const AUTO_APPLY_WINDOW_MS = 5 * 60_000;
export const SAVE_BEFORE_RELOAD = 'Wait for the save to finish before reloading.';
const UPDATE_CHECK_MS = 20_000;
const REPAIR_ATTEMPT_MS = 20_000;

type ReloadAuthorization = () => boolean;
type ReloadRepair = (authorize?: ReloadAuthorization) => Promise<'retry' | 'continue' | 'held' | 'reloaded'>;
type CheckResult = 'checked' | 'failed' | 'expired';
type UpdateAttempt = { worker: ServiceWorker | null; pending: boolean };

export function createSwUpdateStore() {
  let state: SwUpdateState = { kind: 'idle', applying: false };
  let registered = false;
  const listeners = new Set<() => void>();
  let apply = (authorize: ReloadAuthorization) => {
    if (authorize()) publish('failed');
    return Promise.resolve();
  };
  let controllerChanged = () => {};
  let recheckAutoApply = () => {};
  let recheckHeldReload = () => {};
  let refreshUpdateState = () => publish('idle');
  let continueReload = async (authorize?: ReloadAuthorization) => {
    if (authorize) await apply(authorize);
    else recheckHeldReload();
  };
  let pendingReload: ReloadRepair | undefined;
  let repairing = false;
  let cancelRepair: (() => void) | undefined;
  let repairFailed = false;
  let repairNeedsClick = false;
  let stop = () => {};
  const publish = (kind: SwUpdateState['kind'], applying = false, readyVersion?: string, reloadRequired = false, checking = false) => {
    if (pendingReload || repairing) {
      kind = 'ready';
      applying = repairing;
      reloadRequired = true;
      checking = false;
    }
    if (state.kind === kind && state.applying === applying && state.readyVersion === readyVersion
      && state.reloadRequired === reloadRequired && !!state.checking === checking
      && !!state.repairFailed === repairFailed) return;
    state = { kind, applying, readyVersion, reloadRequired,
      ...(checking ? { checking } : {}), ...(repairFailed ? { repairFailed } : {}) };
    listeners.forEach((listener) => listener());
  };
  const resumeReload = async (authorize?: ReloadAuthorization) => {
    if (!pendingReload || repairing || (authorize && !authorize())) return;
    const repair = pendingReload;
    repairing = true;
    repairFailed = false;
    publish('ready');
    let live = true;
    let cancel!: () => void;
    const cancelled = new Promise<'retry'>(resolve => {
      cancel = () => { live = false; resolve('retry'); };
    });
    cancelRepair = cancel;
    const deadline = setTimeout(cancel, REPAIR_ATTEMPT_MS);
    let outcome: Awaited<ReturnType<ReloadRepair>>;
    try {
      outcome = await Promise.race([repair(() => live && pendingReload === repair
        && (authorize ? authorize() : !isReloadHeld())), cancelled]);
    } catch { outcome = 'retry'; }
    // A failed repair or cancelled beforeunload leaves this document alive.
    // Keep the same repair (including its unregister state) for the next click.
    finally {
      live = false;
      clearTimeout(deadline);
    }
    if (cancelRepair !== cancel) return;
    cancelRepair = undefined;
    repairing = false;
    const continued = pendingReload === repair && outcome === 'continue';
    if (continued) pendingReload = undefined;
    else if (pendingReload === repair && (authorize || outcome === 'retry')) {
      repairFailed = outcome === 'retry';
      repairNeedsClick = outcome !== 'reloaded';
    }
    if (pendingReload) publish('ready');
    else refreshUpdateState();
    if (continued) await continueReload(authorize);
  };

  function start(reg: ServiceWorkerRegistration, deps: SwUpdateDeps): () => void {
    stop();
    registered = true;
    const registeredAt = deps.now();
    const activeAtStart = reg.active;
    const workers = new Map<ServiceWorker, { atLoad: boolean; waited: boolean }>();
    let stopped = false;
    let reloaded = false;
    let applying = false;
    let checking = false;
    let manuallyChecked = false;
    let reloadInterrupted = false;
    let reloadAuthorization: ReloadAuthorization | undefined;
    let applyingWorker: ServiceWorker | undefined;
    let checkingAttempt: UpdateAttempt | undefined;
    let expiredCheck: UpdateAttempt | undefined;
    let readyWorker: ServiceWorker | undefined;
    let readyVersion: string | undefined;
    let controllerSwitched = !!deps.initialController && deps.container.controller !== deps.initialController;
    const publishUpdate = (kind: SwUpdateState['kind']) => {
      publish(kind, applying || checking, readyVersion, controllerSwitched || reloadInterrupted, checking);
    };
    let fallback: ReturnType<typeof setTimeout> | undefined;
    let recovery: ReturnType<typeof setTimeout> | undefined;
    let cancelCheck: ((result: 'expired' | 'failed') => void) | undefined;
    const reloadOnce = () => {
      if (stopped || reloaded || reloadInterrupted) return;
      applyingWorker = undefined;
      if (reloadAuthorization ? !reloadAuthorization() : isReloadHeld()) {
        reloadInterrupted = reloadAuthorization !== undefined;
        reloadAuthorization = undefined;
        applying = false;
        clearTimeout(fallback);
        publishUpdate('ready');
        return;
      }
      reloaded = true;
      applying = true;
      clearTimeout(fallback);
      publishUpdate(state.kind);
      // A cancelled beforeunload leaves this document and its timers alive.
      recovery = setTimeout(() => {
        reloaded = false;
        applying = false;
        reloadAuthorization = undefined;
        publishUpdate(reg.waiting || controllerSwitched ? 'ready' : state.kind);
      }, 1000);
      deps.reload();
    };
    recheckHeldReload = () => {
      if (controllerSwitched && !applying && !checking) reloadOnce();
    };
    refreshUpdateState = () => publishUpdate(reg.waiting || controllerSwitched ? 'ready'
      : reg.installing ? 'downloading' : 'idle');
    continueReload = async authorize => {
      if (!authorize) { recheckHeldReload(); return; }
      if (!authorize()) return;
      if (reg.waiting || controllerSwitched) { await apply(authorize); return; }
      reloadInterrupted = false;
      reloadAuthorization = authorize;
      reloadOnce();
    };
    // Reload when the controller is switched, including an uncontrolled hard
    // reload with an older active worker; a true first claim stays on the page.
    // Tracked per change, not only at load: a page that began as a first
    // visit is controlled after its first claim, and a later update must
    // still reload it.
    let previousController = deps.container.controller;
    const onControllerChange = () => {
      const previous = previousController;
      const controller = deps.container.controller;
      previousController = controller;
      if (controller && (previous || activeAtStart) && controller === expiredCheck?.worker) {
        controllerSwitched = true;
        reloadInterrupted = true;
        publishUpdate('ready');
        return;
      }
      // A different update can still make this page old after the late claim.
      if (controller && previous && previous === expiredCheck?.worker) {
        expiredCheck = undefined;
        reloadInterrupted = false;
      }
      if (previous || applying || (activeAtStart && controller && controller !== activeAtStart)) {
        controllerSwitched = true;
        reloadOnce();
      } else if (controller && !activeAtStart && state.kind === 'downloading') {
        publishUpdate('idle');
      }
    };
    controllerChanged = onControllerChange;

    const applyWaiting = (authorize?: ReloadAuthorization) => {
      const worker = reg.waiting;
      if (!worker || applying || checking || stopped || reloadInterrupted || (authorize && !authorize())) return;
      watch(worker, false, false);
      applyingWorker = worker;
      reloadAuthorization = authorize;
      applying = true;
      publishUpdate('ready');
      fallback = setTimeout(() => {
        if (worker.state === 'redundant') inspect(worker);
        else reloadOnce();
      }, 5000);
      const takeOver = () => {
        if (stopped || applyingWorker !== worker) return;
        try { worker.postMessage({ type: 'SKIP_WAITING' }); }
        catch { /* The fallback still reloads if the worker disappeared. */ }
      };
      if (deps.stopRepair) void trackWorkerQuestion(deps.stopRepair());
      if (!openQuestions.size) takeOver();
      else void Promise.race([questionsAnswered(), new Promise(resolve => { setTimeout(resolve, QUESTION_WAIT_MS); })]).then(takeOver);
    };
    // "A fresh open": a page applies an update by itself only within this long
    // of loading — enough for a slow download (~6 MB at ~0.2 Mbit/s), and never
    // hours later in a tab left open, when another tab closes and it is alone.
    const fresh = () => {
      const elapsed = deps.now() - registeredAt;
      return elapsed >= 0 && elapsed <= AUTO_APPLY_WINDOW_MS;
    };
    const autoApply = async (worker: ServiceWorker) => {
      if (manuallyChecked || !workers.get(worker)?.atLoad || !fresh() || !deps.isUntouched() || isReloadHeld()) return;
      try {
        const others = await trackWorkerQuestion(deps.otherTabsOpen());
        // Recheck after the worker answers: work may have started meanwhile, or a click has applied the update.
        if (!stopped && !manuallyChecked && reg.waiting === worker && !others && fresh() && deps.isUntouched() && !isReloadHeld()) applyWaiting();
      } catch { /* Uncertain tab presence leaves the prompt visible. */ }
    };
    // App may mount after an existing waiting worker was inspected. One attempt
    // per predicate registration, with the same load/untouched/presence guards.
    recheckAutoApply = () => {
      const worker = reg.waiting;
      if (!stopped && worker && workers.get(worker)?.waited) void autoApply(worker);
    };
    const inspect = (worker: ServiceWorker) => {
      if (stopped) return;
      if (worker === applyingWorker && worker.state === 'redundant') {
        applyingWorker = undefined;
        applying = false;
        reloadAuthorization = undefined;
        clearTimeout(fallback);
        const replacement = reg.waiting === worker ? null : reg.waiting;
        if (readyWorker !== replacement) {
          readyWorker = undefined;
          readyVersion = undefined;
        }
        if (replacement) {
          watch(replacement, false, false);
          inspect(replacement);
          publishUpdate('ready');
        } else publishUpdate(reg.installing ? 'downloading' : 'failed');
        return;
      }
      // An UPDATE is a new worker while an older one is active. A first
      // install (no active worker yet) is not an update and shows nothing.
      const older = reg.active ?? deps.container.controller;
      // A click that ran out of time during a first install shows its download. When that install fails, nothing follows it.
      if (!older && !applying && !checking && state.kind === 'downloading' && worker.state === 'redundant'
        && (!reg.installing || reg.installing === worker)) {
        publishUpdate('failed');
        return;
      }
      if (applying || !older || reg.active === worker || deps.container.controller === worker) return;
      const tracked = workers.get(worker)!;
      if (reg.waiting === worker) {
        if (!tracked.waited) {
          tracked.waited = true;
          readyWorker = worker;
          readyVersion = undefined;
          publishUpdate('ready');
          void (deps.workerVersion ?? waitingWorkerVersion)(worker).then(version => {
            if (stopped || readyWorker !== worker || reg.waiting !== worker) return;
            readyVersion = version ?? undefined;
            publishUpdate('ready');
          }).catch(() => { /* Unknown version keeps the generic ready label. */ });
          void autoApply(worker);
        }
      } else if (reg.waiting) {
        // A newer worker may be installing while another is already ready.
        watch(reg.waiting, false);
      } else if (worker.state === 'installing') publishUpdate('downloading');
      else if (worker.state === 'redundant' && !tracked.waited) {
        if (!controllerSwitched && (!reg.installing || reg.installing === worker)) {
          reloadInterrupted = false;
          cancelCheck?.('failed');
        }
        publishUpdate('failed');
      }
    };
    const watch = (worker: ServiceWorker, atLoad: boolean, inspectNow = true) => {
      if (workers.has(worker)) return;
      workers.set(worker, { atLoad, waited: false });
      worker.addEventListener('statechange', onStateChange);
      if (inspectNow) inspect(worker);
    };
    function onStateChange(event: Event) { inspect(event.target as ServiceWorker); }
    const updateFound = () => {
      const elapsed = deps.now() - registeredAt;
      if (!reg.installing) return;
      if (checkingAttempt) checkingAttempt.worker = reg.installing;
      if (expiredCheck?.pending && !expiredCheck.worker) expiredCheck.worker = reg.installing;
      watch(reg.installing, elapsed >= 0 && elapsed <= 60_000);
    };
    deps.container.addEventListener('controllerchange', onControllerChange);
    reg.addEventListener('updatefound', updateFound);
    publishUpdate('idle');
    if (reg.waiting) watch(reg.waiting, true);
    if (reg.installing) watch(reg.installing, true);

    apply = async authorize => {
      if (applying || checking || stopped || !authorize()) return;
      reloadInterrupted = false;
      expiredCheck = undefined;
      if (controllerSwitched) { reloadAuthorization = authorize; reloadOnce(); return; }
      if (reg.waiting) { applyWaiting(authorize); return; }
      const priorKind = state.kind;
      const attempt: UpdateAttempt = { worker: reg.installing, pending: true };
      checkingAttempt = attempt;
      checking = true;
      manuallyChecked = true;
      reloadAuthorization = authorize;
      publishUpdate(state.kind);
      // Keep the current session on failure, and say the check failed: a
      // rejected check must not fall through to the no-controller reload.
      let deadline: ReturnType<typeof setTimeout> | undefined;
      const interrupted = new Promise<CheckResult>(resolve => {
        cancelCheck = resolve;
        deadline = setTimeout(() => resolve('expired'), UPDATE_CHECK_MS);
      });
      let result: CheckResult;
      try {
        const update = reg.update().then(() => 'checked' as const).finally(() => {
          attempt.pending = false;
          if (expiredCheck === attempt) attempt.worker ??= reg.installing ?? reg.waiting;
        });
        result = await Promise.race([update, interrupted]);
      }
      catch { result = 'failed'; }
      clearTimeout(deadline);
      cancelCheck = undefined;
      checkingAttempt = undefined;
      if (stopped) return;
      checking = false;
      if (result === 'expired') {
        // Keep watching worker events. This click can no longer apply or reload.
        reloadAuthorization = undefined;
        attempt.worker = reg.waiting ?? reg.installing ?? attempt.worker;
        expiredCheck = attempt;
        if (reg.waiting) watch(reg.waiting, false);
        publishUpdate(reg.waiting || controllerSwitched ? 'ready' : reg.installing ? 'downloading' : 'failed');
        return;
      }
      const checkFailed = result === 'failed';
      if (controllerSwitched) {
        reloadOnce();
        publishUpdate('ready');
        return;
      }
      reloadAuthorization = undefined;
      if (!authorize()) {
        // With no new worker, only a successful check on an uncontrolled
        // page has a fallback reload to finish.
        if (!reg.waiting && !reg.installing && (checkFailed || deps.container.controller)) {
          publishUpdate(checkFailed || state.kind === 'failed' ? 'failed' : priorKind);
          return;
        }
        reloadInterrupted = true;
        if (reg.waiting) watch(reg.waiting, false);
        else if (reg.installing) watch(reg.installing, false);
        refreshUpdateState();
        return;
      }
      if (reg.waiting) {
        publishUpdate('ready');
        applyWaiting(authorize);
      }
      else if (reg.installing) { watch(reg.installing, false); inspect(reg.installing); }
      else if (!checkFailed && !deps.container.controller) { reloadAuthorization = authorize; reloadOnce(); }
      else publishUpdate('failed');
    };
    stop = () => {
      stopped = true;
      pendingReload = undefined;
      cancelRepair?.();
      cancelRepair = undefined;
      repairing = false;
      repairFailed = false;
      repairNeedsClick = false;
      clearTimeout(fallback);
      clearTimeout(recovery);
      cancelCheck?.('expired');
      deps.container.removeEventListener('controllerchange', onControllerChange);
      reg.removeEventListener('updatefound', updateFound);
      workers.forEach((_value, worker) => worker.removeEventListener('statechange', onStateChange));
      applying = false;
      checking = false;
      publishUpdate(state.kind);
    };
    if (controllerSwitched) reloadOnce();
    return stop;
  }
  return {
    start,
    registrationUnavailable: (reload: () => void) => {
      if (registered) return;
      // Install only after registration definitively failed, never during its race.
      apply = authorize => { if (authorize()) reload(); return Promise.resolve(); };
    },
    applyUpdate: (authorize?: ReloadAuthorization) => {
      const canReload = () => !isSavingFile() && !updateImportHeld() && (authorize?.() ?? true);
      return pendingReload ? resumeReload(canReload) : apply(canReload);
    },
    deferReload: (repair: ReloadRepair) => {
      pendingReload = repair;
      repairFailed = false;
      repairNeedsClick = false;
      publish('ready', false, undefined, true);
    },
    reloadOnControllerChange: () => controllerChanged(),
    recheckAutoApply: () => recheckAutoApply(),
    recheckHeldReload: () => {
      if (pendingReload) return isReloadHeld() || repairNeedsClick ? Promise.resolve() : resumeReload();
      recheckHeldReload();
      return Promise.resolve();
    },
    getSnapshot: () => state,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

export const swUpdate = createSwUpdateStore();
// Before App knows what was restored, keep the page. On a crash/unmount,
// retain its last answer unless App supplies a live crash-panel check.
const initialReloadHold = () => true;
let reloadHold = initialReloadHold;
export const isReloadHeld = () => isSavingFile() || reloadHold();
let requestedReloadHold = initialReloadHold;
let openInProgress = () => false;
export const updateImportHeld = () => openInProgress() || pageActivity.importsInProgress() > 0;
/** Explicit fallback reloads may close their own error modal. */
export const isRequestedReloadHeld = () => isSavingFile() || requestedReloadHold();
/** A first-render crash has no App predicate to replace the startup hold. */
export function setCrashReloadHold(check: () => boolean): () => void {
  return reloadHold === initialReloadHold ? setReloadHold(check) : () => {};
}
export function setReloadHold(check: () => boolean, afterUnmount?: () => boolean, requested = check, opening = () => false): () => void {
  reloadHold = check;
  requestedReloadHold = requested;
  openInProgress = opening;
  void swUpdate.recheckHeldReload();
  return () => {
    if (reloadHold === check) {
      const held = check();
      reloadHold = afterUnmount ?? (() => held);
      requestedReloadHold = reloadHold;
      openInProgress = () => false;
    }
  };
}
/** App calls once after the mount-time saved-mark seed/migrations have rendered. */
export async function settleReloadHold(): Promise<void> {
  await swUpdate.recheckHeldReload();
  swUpdate.recheckAutoApply();
}
let untouched = () => false;
export function setIsUntouched(check: () => boolean): () => void {
  untouched = check;
  swUpdate.recheckAutoApply();
  return () => { if (untouched === check) untouched = () => false; };
}
export const isPageUntouched = () => pageActivity.isUntouched() && untouched();
export const startSwUpdate = swUpdate.start;
export const applyUpdate = swUpdate.applyUpdate;
export function useSwUpdate(): SwUpdateState {
  return useSyncExternalStore(swUpdate.subscribe, swUpdate.getSnapshot);
}
