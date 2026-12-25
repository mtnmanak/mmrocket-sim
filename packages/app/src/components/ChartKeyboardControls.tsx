import { useId, useRef, useState, type MutableRefObject, type RefObject } from 'react';
import type uPlot from 'uplot';
import { panWindow, xDataExtent, zoomWindow, type XWindow } from '../chartPanZoom.js';
import { formatReadout } from '../chartTooltip.js';

export function ChartKeyboardControls({ title, plotRef, peers, formatX, cursorSampleIndex, seriesToggle }: {
  title: string;
  plotRef: RefObject<uPlot>;
  peers?: Set<uPlot>;
  formatX: (x: number) => string;
  cursorSampleIndex?: MutableRefObject<number | null>;
  seriesToggle?: boolean;
}) {
  const helpId = useId();
  const [readout, setReadout] = useState('');
  const sample = useRef<{ plot: uPlot; index: number } | null>(null);

  const setWindow = (plot: uPlot, window: XWindow) => {
    for (const peer of peers ?? [plot]) peer.setScale('x', window);
  };

  const explore = (key?: string, pan = false) => {
    const plot = plotRef.current;
    const min = plot?.scales['x']?.min;
    const max = plot?.scales['x']?.max;
    if (!plot || min == null || max == null || !plot.data[0].length) return;
    const [first, last] = xDataExtent(plot);
    const middle = min + (max - min) / 2;
    const direction = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0;
    if (key === '+' || key === '=' || key === '-' || (pan && direction)) {
      if (!(last > first)) return;
      const window = pan && direction
        ? panWindow(min, max, direction * (max - min) / 4, first, last)
        : zoomWindow(min, max, middle, key === '-' ? 2 : 0.5, first, last);
      setWindow(plot, window);
      sample.current = null;
      setReadout(`Window from ${formatX(window.min)} to ${formatX(window.max)}.`);
      return;
    }

    const end = plot.data[0].length - 1;
    const current = sample.current?.plot === plot ? sample.current.index : plot.valToIdx(middle);
    const index = key === 'Home' ? 0 : key === 'End' ? end : Math.max(0, Math.min(end, current + direction));
    const x = plot.data[0][index]!;
    sample.current = { plot, index };
    if (x < min || x > max) {
      setWindow(plot, panWindow(min, max, x - middle, first, last));
    }

    let anchor: { value: number; scale: string } | undefined;
    let hasRecordedValue = false;
    const values = (plot.series?.slice(1) ?? []).flatMap((series, i) => {
      const value = plot.data[i + 1]?.[index];
      if (value == null || !Number.isFinite(value)) return [];
      hasRecordedValue = true;
      if (series.show === false) return [];
      anchor ??= { value, scale: series.scale ?? 'y' };
      const label = typeof series.label === 'string' ? series.label : series.label?.textContent ?? '';
      const formatted = typeof series.value === 'function' ? series.value(plot, value, i + 1, index) : formatReadout(value);
      return `${label} ${formatted}`;
    });
    const empty = hasRecordedValue ? 'No visible values at this sample.' : 'No recorded values at this sample.';
    setReadout(`${formatX(x)}. ${values.length ? values.join('. ') : empty}`);
    // uPlot applies setScale in its queued commit. Place the cursor in the settled window.
    queueMicrotask(() => {
      if (plotRef.current !== plot || sample.current?.plot !== plot || sample.current.index !== index) return;
      // setCursor resolves data indices synchronously. Only this call uses the keyboard index.
      if (cursorSampleIndex) cursorSampleIndex.current = index;
      try {
        plot.setCursor({ left: plot.valToPos(x, 'x'), top: anchor ? plot.valToPos(anchor.value, anchor.scale) : 0 });
      } finally {
        if (cursorSampleIndex) cursorSampleIndex.current = null;
      }
    });
  };

  const series = seriesToggle ? plotRef.current?.series?.slice(1) : undefined;
  return <div className="chart-keyboard-controls">
    <button type="button" className="chart-btn" aria-label={`Explore chart: ${title}`} aria-describedby={helpId}
      onClick={() => explore()}
      onBlur={() => { sample.current = null; setReadout(''); }}
      onKeyDown={event => {
        if (event.altKey || event.ctrlKey || event.metaKey
          || !['+', '=', '-', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        explore(event.key, event.shiftKey);
      }}>Explore chart</button>
    {' '}<span className="chart-keyboard-help comp-stats" id={helpId}>
      + or − zoom. Shift + left or right pans. Left or right reads samples. Home or End jumps to the first or last sample.
      {series && ' Tab to the series buttons to show or hide lines.'}
    </span>
    {series && <div className="chart-series-controls">
      {series.map(({ label, show }, index) => <button key={index} type="button" className="chart-btn" aria-pressed={show !== false}
        onClick={() => {
          const plot = plotRef.current;
          const line = plot?.series?.[index + 1];
          if (plot && line) plot.setSeries(index + 1, { show: line.show === false });
        }}>
        {typeof label === 'string' ? label : label?.textContent}
      </button>)}
    </div>}
    <div role="status" className="comp-stats">{readout}</div>
  </div>;
}
