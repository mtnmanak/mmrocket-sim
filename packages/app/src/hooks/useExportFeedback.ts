import { useLayoutEffect, useRef, useState } from 'react';

/** Completion still belongs to the input snapshot and the newest attempt. */
export function useExportAttempt(snapshot: object) {
  const attempt = useRef(0);
  useLayoutEffect(() => () => { attempt.current++; }, [snapshot]);
  return () => {
    const id = ++attempt.current;
    return () => id === attempt.current;
  };
}

/** Associate local feedback with the snapshot that produced it. */
export function useExportFeedback<T>(snapshot: object) {
  const start = useExportAttempt(snapshot);
  const [feedback, setFeedback] = useState<{ snapshot: object; value: T } | null>(null);
  const begin = (initial?: T) => {
    const current = start();
    setFeedback(initial === undefined ? null : { snapshot, value: initial });
    return (value: T) => {
      if (current()) setFeedback({ snapshot, value });
    };
  };
  return [feedback?.snapshot === snapshot ? feedback.value : undefined, begin] as const;
}
