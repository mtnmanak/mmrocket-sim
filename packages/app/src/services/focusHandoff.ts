/** Move focus from an action that is about to disappear or become disabled. */
export function handoffFocus(from: Element, ...destinations: (HTMLElement | SVGElement | null | undefined)[]): void {
  if (document.activeElement !== from) return;
  for (const destination of destinations) {
    if (!destination) continue;
    destination.focus();
    if (document.activeElement === destination) return;
  }
}
