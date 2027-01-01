/** In-memory draft state with subscriptions confined to its editor. */
export function createDraftStore<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  const set = (next: T) => {
    if (Object.is(value, next)) return;
    value = next;
    for (const listener of listeners) listener();
  };
  return {
    getSnapshot: () => value,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    set,
  };
}

export type DraftStore<T> = ReturnType<typeof createDraftStore<T>>;
