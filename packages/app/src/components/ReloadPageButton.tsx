import { useState } from 'react';
import { isRequestedReloadHeld, updateImportHeld } from '../services/swUpdate.js';

/** Download failures must not bypass the update hold protecting this tab. */
export function ReloadPageButton() {
  const [saveFirst, setSaveFirst] = useState(false);
  const [heldForOpen, setHeldForOpen] = useState(false);
  const reload = (confirmed = false) => {
    if (updateImportHeld()) { setHeldForOpen(true); return; }
    setHeldForOpen(false);
    if (!confirmed && isRequestedReloadHeld()) { setSaveFirst(true); return; }
    window.location.reload();
  };
  return <>
    <button className="file-btn" onClick={() => reload()}>↻ Reload the page</button>
    <span role="status">{heldForOpen ? ' Finish or cancel the pending open before reloading.'
      : saveFirst && <> This tab has work to keep. Save this tab&rsquo;s
      design as an .ork file before choosing Reload anyway, or finish or cancel the pending open.
      Saving does not clear an autosave conflict or storage failure. Reloading can lose
      this tab&rsquo;s design because another tab may have replaced the shared autosave.</>}</span>
    {saveFirst && <button className="file-btn" onClick={() => reload(true)}>Reload anyway</button>}
  </>;
}
