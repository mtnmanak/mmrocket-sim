import { useEffect, useRef } from 'react';

/** Publish a filter result after typing pauses, even if an intermediate count is unchanged. */
export function useSettledStatus(message: string, search?: string) {
  const status = useRef<HTMLSpanElement>(null);
  const publishedSearch = useRef<string | undefined>(undefined);
  useEffect(() => {
    const node = status.current;
    const timer = setTimeout(() => {
      if (!node) return;
      if (node.textContent !== message || (message && publishedSearch.current !== search)) {
        node.replaceChildren(message);
      }
      publishedSearch.current = search;
    }, 300);
    return () => clearTimeout(timer);
  }, [message, search]);
  return status;
}
