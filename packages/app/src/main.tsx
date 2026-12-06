import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { AppRoot } from './root.js';
import { guardPrecache } from './services/precacheGuard.js';
import { setSwRegistration } from './services/versionCheck.js';
import { offlineStatus } from './services/offlineStatus.js';
import { installFatalErrorBar } from './services/fatalErrorBar.js';
import { sessionDebugLog, startSessionDebugCapture } from './services/sessionDebugLog.js';
import { exportDownloadFallbackNote, saveFile } from './services/saveFile.js';
import { startCatalogueAutoCheck } from './services/catalogueAutoCheck.js';
import { isPageUntouched, otherTabsOpen, startSwUpdate, swUpdate } from './services/swUpdate.js';
import { pageActivity } from './services/pageActivity.js';

// Capture before registration: first-install clientsClaim must not reload.
let workerContainer: ServiceWorkerContainer | undefined;
let initialController: ServiceWorker | null = null;
let stopActivity = () => {};
try {
  workerContainer = navigator.serviceWorker;
  initialController = workerContainer?.controller ?? null;
  stopActivity = pageActivity.listen(window);
} catch { workerContainer = undefined; /* Blocked storage must not prevent startup. */ }
let stopSwUpdate = () => {};
let trackedRegistration: ServiceWorkerRegistration | undefined;
const trackRegistration = (reg: ServiceWorkerRegistration) => {
  if (!workerContainer) return;
  setSwRegistration(reg);
  if (trackedRegistration === reg) return;
  trackedRegistration = reg;
  stopSwUpdate = startSwUpdate(reg, {
    container: workerContainer, initialController,
    reload: () => window.location.reload(), now: Date.now,
    otherTabsOpen: () => otherTabsOpen(reg), isUntouched: isPageUntouched,
  });
};
// register() can queue behind an in-flight install; this lookup does not.
try {
  void workerContainer?.getRegistration?.().then(reg => {
    if (reg && !trackedRegistration) trackRegistration(reg);
  }).catch(() => { /* Registration callbacks can still start tracking. */ });
} catch { workerContainer = undefined; /* A synchronous lookup can also be denied. */ }
import.meta.hot?.dispose(() => { stopActivity(); stopSwUpdate(); });

const stopDebugCapture = startSessionDebugCapture();
const stopWorkerDebug = (() => {
  try {
    return navigator.serviceWorker ? sessionDebugLog.watchWorker(navigator.serviceWorker) : () => {};
  } catch (error) {
    sessionDebugLog.record('worker-error', error);
    return () => {};
  }
})();
const stopOfflineDebug = offlineStatus.subscribe(() => {
  const status = offlineStatus.getSnapshot();
  if (status.kind === 'unavailable') {
    swUpdate.registrationUnavailable(() => window.location.reload(), () => {
      try { return !!navigator.serviceWorker?.controller; } catch { return false; }
    });
  }
  if (status.kind === 'unavailable' && status.reason === 'registration failed') {
    sessionDebugLog.record('worker-error', new Error(status.detail));
  }
});
// The running app uses the page lifetime; development reloads remove old listeners.
if (import.meta.hot) import.meta.hot.dispose(() => { stopDebugCapture(); stopWorkerDebug(); stopOfflineDebug(); });

// C-H3 is now integrated: keep the global error action independent of React.
const fatalErrors = installFatalErrorBar({ downloadSessionDebugLog: async () => {
  sessionDebugLog.record('debug-log-download');
  const outcome = await saveFile(sessionDebugLog.text(), {
    suggestedName: 'mmrocket-sim-session-debug.txt', mime: 'text/plain;charset=utf-8',
    extensions: ['.txt'], description: 'Session debug log',
  });
  return exportDownloadFallbackNote(outcome);
} });
import.meta.hot?.dispose(fatalErrors);

// Offline-first. Navigation triggers the browser's update check; registration
// alone does not. The native controller watches even an already-installing
// worker and offers the finished download before activation.
// Every registration also goes past the empty-precache safeguard
// (services/precacheGuard.ts), which does nothing unless the worker's offline
// copy is empty. (Until v0.172 a branch here dismantled the PWA on the
// pre-rename openrocket.* host; that host has 301-redirected here since
// 2026-08-21, so the branch could no longer run and was removed.)
offlineStatus.start(registerSW, (_url, reg) => {
  if (reg) trackRegistration(reg);
  void guardPrecache(reg).catch(() => { /* Offline diagnostics must not prevent startup. */ });
}, {
  onNeedReload: swUpdate.reloadOnControllerChange,
  onNeedRefresh: () => {},
});

// AppBoundary still offers design recovery for render failures. index.html's
// startup painter covers failures before this module can install the handlers.
try {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <AppRoot />
    </StrictMode>,
  );
} catch (e) {
  sessionDebugLog.record('app-error', e);
  fatalErrors.report(e);
}

// The motor catalogue check on load (row 110): once per page, never awaited.
// It waits for App's restore of the stored overlay, which runs in App's mount
// effect after the first render commits (services/catalogueAutoCheck.ts).
void startCatalogueAutoCheck();
