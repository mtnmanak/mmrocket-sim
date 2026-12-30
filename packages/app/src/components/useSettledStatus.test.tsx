// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useSettledStatus } from './useSettledStatus.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('S3d-b7 publishes a new live-region node for a different query with the same count', () => {
  function Results({ search }: { search: string }) {
    const ref = useSettledStatus('1 match', search);
    return <span role="status" ref={ref} />;
  }
  const host = document.createElement('div'), root = createRoot(host);
  const draw = (search: string) => act(() => root.render(<Results search={search} />));
  vi.useFakeTimers();
  try {
    draw('first part');
    const status = host.querySelector('[role="status"]')!;
    act(() => { vi.advanceTimersByTime(300); });
    const original = status.firstChild;
    expect(original?.textContent).toBe('1 match');
    draw('second part');
    act(() => { vi.advanceTimersByTime(299); });
    expect(status.firstChild).toBe(original);
    act(() => { vi.advanceTimersByTime(1); });
    expect(host.querySelector('[role="status"]')).toBe(status);
    expect(status.firstChild).not.toBe(original);
    expect(status.textContent).toBe('1 match');
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
  }
});
