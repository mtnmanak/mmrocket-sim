import { useEffect, useRef } from 'react';

/** Publish a filter result after typing pauses, even if an intermediate count is unchanged. */
export function useSettledStatus(message: string, search?: string) {
  const status = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const node = status.current;
    const timer = setTimeout(() => {
      if (node && node.textContent !== message) node.textContent = message;
    }, 300);
    return () => clearTimeout(timer);
  }, [message, search]);
  return status;
}
