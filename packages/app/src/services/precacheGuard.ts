import { fetchLatestVersion } from './versionCheck.js';
import { isReloadHeld, swUpdate, trackWorkerQuestion } from './swUpdate.js';

/**
 * Compatibility safeguard for workers predating the offline repair protocol.
 *
 * Seen ONCE on the live site (2026-09-15) and not reproduced: Cache Storage
 * was empty while the service worker was still registered and controlling.
 * That strands the app offline, and it does not heal. workbox answers a
 * precached file missing from its cache from the network, and puts it back
 * only for an entry with an SRI hash, which this build's manifest does not
 * carry; the cache is filled when a worker INSTALLS, and an unchanged worker
 * never installs again. So two online reloads and an explicit
 * `registration.update()` left it empty, and only unregistering restored it:
 * the next load installs a fresh worker, which fills the cache.
 *
 * On a load where a legacy worker's cache is empty, it unregisters and reloads
 * — online only, with the server answering (nothing could be fetched again
 * otherwise, and unregistering would make an offline page worse), at most once
 * a tab session, and never in dev, which has no worker. Main.tsx runs it on
 * every registration.
 */

/** sessionStorage: rolled back if unregistering fails. */
export const PRECACHE_GUARD_KEY = 'online-openrocket.precache-guard.v1';

/**
 * The cache workbox precaches into for a worker at `scope`: workbox-core's
 * `cacheNames.getPrecacheName()` — its prefix, `precache-v2`, and the
 * registration's scope. vite.config.ts sets no `cacheId`, which would replace
 * the prefix (precacheGuard.test.ts holds both to the installed workbox).
 */
export function precacheCacheName(scope: string): string {
  return `workbox-precache-v2-${scope}`;
}

/** While an update takes over, the old worker must stay idle: see trackWorkerQuestion. A check for updates alone needs no silence. */
export const updateTakesOver = () => {
  const { applying, checking } = swUpdate.getSnapshot();
  return applying && !checking;
};

// Workers that have answered the questions below. A later silence is a busy worker, never one from before the protocol.
const answered = new WeakSet<ServiceWorker>();

/** The answer of the worker in charge: is every file there (null: it cannot tell), and is it downloading missing ones just now? */
export interface PrecacheAnswer { ready: boolean | null; repairing: boolean }

/** undefined means no answer in time. Both questions are answered at once; the second one also starts a download of missing files. */
function askPrecache(worker: ServiceWorker, type: 'MMR_PRECACHE_READY' | 'MMR_PRECACHE_REPAIR', timeout: number): Promise<PrecacheAnswer | undefined> {
  if (updateTakesOver() || typeof worker.postMessage !== 'function') return Promise.resolve(undefined);
  return trackWorkerQuestion(new Promise(resolve => {
    let channel: MessageChannel | undefined;
    const finish = (answer: PrecacheAnswer | undefined) => {
      clearTimeout(timer);
      channel?.port1.close();
      channel?.port2.close();
      resolve(answer);
    };
    const timer = setTimeout(() => finish(undefined), timeout);
    try {
      channel = new MessageChannel();
      channel.port1.onmessage = (event: MessageEvent<{ ready?: unknown; repairing?: unknown }>) => {
        const ready = event.data?.ready;
        if (typeof ready !== 'boolean' && ready !== null) { finish(undefined); return; }
        answered.add(worker);
        finish({ ready, repairing: event.data.repairing === true });
      };
      channel.port1.onmessageerror = () => finish(undefined);
      worker.postMessage({ type }, [channel.port2]);
    } catch { finish(undefined); }
  }));
}

export const askPrecacheReady = async (worker: ServiceWorker, timeout = 1000) => (await askPrecache(worker, 'MMR_PRECACHE_READY', timeout))?.ready;
/** How long a worker must stay silent before it is taken away: a slow device can need more than a second to start one. */
const SILENT_WORKER_MS = 5000;
/** Asks for the files and, with a connection, for a download of missing ones. */
export const lookAtPrecache = (worker: ServiceWorker) =>
  askPrecache(worker, globalThis.navigator?.onLine === false ? 'MMR_PRECACHE_READY' : 'MMR_PRECACHE_REPAIR', 1000);

export const incompleteOfflineCopy = 'Some files needed for the complete offline copy are missing or invalid.';

/** Older or silent workers retain the original scope-cache count check. `answer: undefined`: no news, what is shown stays. */
export async function inspectPrecache(worker: ServiceWorker, scope: string, caches: PrecacheGuardEnv['caches']) {
  if (updateTakesOver()) return { answer: undefined, legacy: false } as const;
  const answer = await lookAtPrecache(worker);
  if (answer || answered.has(worker) || updateTakesOver()) return { answer, legacy: false } as const;
  return { ...await countPrecache(scope, caches), legacy: true } as const;
}

async function countPrecache(scope: string, caches: PrecacheGuardEnv['caches']) {
  const store = caches();
  if (!store) throw new Error('Cache Storage is unavailable.');
  const name = precacheCacheName(scope);
  // open() creates a missing cache.
  if (!(await store.keys()).includes(name)) return { ready: false, detail: 'Precache missing.' };
  const entries = (await (await store.open(name)).keys()).length;
  const ready = entries > 0;
  return { ready, detail: ready ? `${entries} precache entries in ${name}.` : 'Precache empty.' };
}

/** Why the worker is left alone, or `stranded`: act, once the server answers. */
export type PrecacheVerdict = 'dev' | 'already-tried' | 'no-worker' | 'precache-ok' | 'offline' | 'stranded';

/** The decision. Pure; the checks run in order, so the first reason found is the one given. */
export function precacheVerdict(f: {
  dev: boolean;
  /** This tab acted already — or cannot keep the flag that says so. */
  alreadyTried: boolean;
  /** The registration has an installed, activated worker. */
  activeWorker: boolean;
  precacheReady: boolean;
  online: boolean;
}): PrecacheVerdict {
  if (f.dev) return 'dev';
  if (f.alreadyTried) return 'already-tried';
  // A worker still installing fills its cache as it goes: empty or missing is
  // then the install, not a fault. Only an ACTIVE worker serves offline loads.
  if (!f.activeWorker) return 'no-worker';
  if (f.precacheReady) return 'precache-ok';
  if (!f.online) return 'offline';
  return 'stranded';
}

/** The browser the guard acts in, injectable so the steps can be tested without a worker. */
export interface PrecacheGuardEnv {
  dev: boolean;
  online: () => boolean;
  /** sessionStorage. Reading the property itself throws where storage is blocked. */
  session: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  caches: () => Pick<CacheStorage, 'keys' | 'open'> | undefined;
  /** version.json reached the real server (it is never precached). */
  serverAnswers: () => Promise<boolean>;
  reload: () => void;
}

const browser: PrecacheGuardEnv = {
  dev: import.meta.env.DEV,
  online: () => navigator.onLine !== false,
  session: () => window.sessionStorage,
  caches: () => globalThis.caches,
  serverAnswers: async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10_000);
    try {
      return (await fetchLatestVersion(ctrl.signal)) !== null;
    } finally {
      clearTimeout(timer);
    }
  },
  reload: () => location.reload(),
};

export type PrecacheGuardOutcome = PrecacheVerdict | 'no-registration' | 'unknown' | 'server-silent' | 'held' | 'reloaded';

/** Look, decide, and — when the precache is stranded — unregister and reload. Never throws. */
export async function guardPrecache(
  reg: ServiceWorkerRegistration | undefined,
  env: PrecacheGuardEnv = browser,
): Promise<PrecacheGuardOutcome> {
  if (!reg) return 'no-registration';
  if (updateTakesOver()) return 'unknown';
  const worker = reg.active;
  if (worker) {
    const ready = await askPrecacheReady(worker);
    if (worker !== reg.active) return 'unknown';
    if (ready !== undefined) return ready ? 'precache-ok' : 'unknown';
    if (answered.has(worker) || updateTakesOver()) return 'unknown';
  }
  let alreadyTried: boolean;
  try {
    alreadyTried = env.session().getItem(PRECACHE_GUARD_KEY) !== null;
  } catch {
    alreadyTried = true; // no flag, so "once" could not be promised
  }
  const replaced = () => reg.active && reg.active !== worker;
  const readReady = async (): Promise<boolean> => {
    const { ready } = await countPrecache(reg.scope, env.caches);
    if (replaced()) throw new Error('Active worker changed during precache check.');
    return ready;
  };
  let precacheReady: boolean;
  try { precacheReady = await readReady(); }
  catch { return 'unknown'; }
  const verdict = precacheVerdict({
    dev: env.dev, alreadyTried, activeWorker: reg.active !== null, precacheReady, online: env.online(),
  });
  if (verdict !== 'stranded') return verdict;
  // Only a worker from before the protocol is ever unregistered. Newer ones repair their own copy.
  if (worker && (await askPrecacheReady(worker, SILENT_WORKER_MS) !== undefined || updateTakesOver())) return 'unknown';
  if (!(await env.serverAnswers())) return 'server-silent';
  let unregistered = false;
  let unregistering: Promise<boolean> | undefined;
  const repair = async (authorize?: () => boolean, serverChecked = false): Promise<PrecacheGuardOutcome> => {
    const blocked = () => authorize ? !authorize() : isReloadHeld();
    const wasUnregistered = unregistered;
    if (blocked()) return 'held';
    // Another tab may have installed a healthy worker while this repair waited.
    if (replaced()) return 'precache-ok';
    try { if (!unregistered && await readReady()) return 'precache-ok'; }
    catch { return replaced() ? 'precache-ok' : 'unknown'; }
    if (!unregistered) {
      if (!env.online() || (!serverChecked && !(await env.serverAnswers()))) return 'server-silent';
      // The server query may overlap another tab activating a healthy worker.
      try { if (await readReady()) return 'precache-ok'; }
      catch { return replaced() ? 'precache-ok' : 'unknown'; }
      if (blocked()) return 'held';
      // An answer to another question can have arrived during the server check: this worker repairs its own copy.
      // Or an update takes over: its worker belongs to the same registration. (A click that resumes this repair shows as applying too.)
      if ((!authorize && updateTakesOver()) || (worker && answered.has(worker))) return 'unknown';
      // A retry after the UI deadline can join an outstanding unregister.
      if (!unregistered && !unregistering) {
        try {
          // Registration and reconnect can both reach this point after a server probe.
          if (env.session().getItem(PRECACHE_GUARD_KEY) !== null) return 'already-tried';
          env.session().setItem(PRECACHE_GUARD_KEY, '1');
        } catch {
          return 'already-tried';
        }
        console.warn('MMRocket Sim: the offline copy was empty while its service worker was active; '
          + 'unregistering the worker and reloading once, so a fresh one installs.');
        unregistering = (async () => {
          try {
            await reg.unregister();
            unregistered = true;
            return true;
          } catch {
            try { env.session().removeItem(PRECACHE_GUARD_KEY); } catch { /* storage can fail independently */ }
            return false;
          }
        })();
      }
      const pendingUnregister = unregistering;
      if (!unregistered && pendingUnregister && !(await pendingUnregister)) {
        if (unregistering === pendingUnregister) unregistering = undefined;
        return 'unknown';
      }
    }
    // Check for a cache refilled since the last attempt before the reload checks.
    let cacheRefilled = false;
    if (wasUnregistered) {
      try { cacheRefilled = await readReady(); }
      catch { return replaced() ? 'precache-ok' : 'unknown'; }
    }
    // Check the origin after unregistering, including on retries after a
    // cancelled leave prompt. The browser can still report that it is online.
    if (blocked()) return 'held';
    const reachable = env.online() && await env.serverAnswers();
    if (blocked()) return 'held';
    if (!reachable || !env.online()) return serverChecked ? 'held' : 'server-silent';
    if (cacheRefilled) return 'precache-ok';
    env.reload();
    return 'reloaded';
  };
  const outcome = await repair(undefined, true);
  if (outcome === 'held') swUpdate.deferReload(async authorize => {
    const resumed = await repair(authorize);
    if (resumed === 'precache-ok' || resumed === 'already-tried') return 'continue';
    return resumed === 'held' || resumed === 'reloaded' ? resumed : 'retry';
  });
  return outcome;
}
