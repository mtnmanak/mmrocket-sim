import { useMemo } from 'react';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { usePrefs } from '../prefs/PrefsContext.js';
import { noticeQuantity } from '../prefs/units.js';
import { paperTemplateGeometry, paperTemplatePages } from '../services/paperTemplates.js';
import { rocketDisplayName } from '../services/fileName.js';
import { openPrintDocument, printDocument } from '../services/printDocument.js';
import { solidContextFor } from '../tree/solidContext.js';
import { nameOr } from '../tree/treeModel.js';
import { Note } from './Note.js';
import { useExportFeedback } from '../hooks/useExportFeedback.js';

export function PaperTemplateButton({ tree, node }: { tree: RocketTree; node: ComponentNode }) {
  const { prefs } = usePrefs();
  const snapshot = useMemo(() => ({ tree, node }), [tree, node]);
  const [error, beginExport] = useExportFeedback<string>(snapshot);
  const curved = (node.type === 'nosecone' || node.type === 'transition')
    && (node['shape'] ?? (node.type === 'nosecone' ? 'ogive' : 'conical')) !== 'conical';
  return <>
    <button type="button" className="file-btn" style={{ marginTop: 6, width: '100%' }} onClick={() => {
      const setError = beginExport();
      try {
        const geometry = paperTemplateGeometry(node, solidContextFor(tree, node), prefs.units, tree);
        const pages = paperTemplatePages(geometry, rocketDisplayName(tree.name), prefs.units);
        openPrintDocument(printDocument(`${nameOr(node, node.type)} — paper template`,
          `<main class="template-scroll">${pages.map(p => `<section class="template-page">${p.svg}</section>`).join('')}</main>`, true));
      } catch (e) { setError(`Could not prepare this template: ${e instanceof Error ? e.message : String(e)}`); }
    }}>Paper template (1:1)…</button>
    <Note as="p" tier="information" className="hint">Print at 100%, no fit to page. Check the ruler on every sheet: {noticeQuantity('length', prefs.units.length === 'in' || prefs.units.length === 'ft' ? 0.0508 : 0.05, prefs.units.length === 'in' || prefs.units.length === 'ft' ? 'in' : prefs.units.length)}. Larger parts use overlapping pages.</Note>
    <Note as="p" tier={curved ? 'caution' : 'information'} className="hint">
      {curved ? 'Curved parts give a sampled side profile and station table, not a flat wrap. ' : ''}
      {node.type === 'bulkhead' || node.type === 'centeringring'
        ? 'No cutting allowance or invented drilling holes. A ring opening fits the stated ID or overlapping mount tube OD.'
        : 'Wraps cover the exterior surface only; shoulders, wall thickness, seam tabs and cutting allowance are omitted.'}
    </Note>
    {/* Always mounted (audit 2026-09-22): an alert inserted with its text already in place is announced unreliably. */}
    <div className="paper-template-alert" role="alert">{error && <Note as="p" tier="caution" className="hint">{error}</Note>}</div>
  </>;
}
