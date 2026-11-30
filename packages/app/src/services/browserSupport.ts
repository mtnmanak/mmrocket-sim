/** Checked before any application module evaluates. */
export function supportsBrowserRuntime(): boolean {
  return globalThis.isSecureContext !== false
    && typeof Object.hasOwn === 'function' && typeof Array.prototype.at === 'function'
    && typeof globalThis.structuredClone === 'function'
    && typeof globalThis.crypto?.randomUUID === 'function';
}

export const BROWSER_REQUIREMENTS = 'The app needs Safari 15.4, Firefox 95, Chrome 98 or Edge 98 or later. Update your browser to open the app.';

export const INSECURE_CONTEXT_REQUIREMENTS = 'The app needs a secure connection. Serve this page over HTTPS or from localhost to open the app.';

export function browserRequirementMessage(): string {
  return globalThis.isSecureContext === false ? INSECURE_CONTEXT_REQUIREMENTS : BROWSER_REQUIREMENTS;
}
