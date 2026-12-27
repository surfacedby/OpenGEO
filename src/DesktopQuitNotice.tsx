import { Dialog } from './ui/Dialog';
import { useDeferredQuit } from './useCloseProtection';

export function DesktopQuitNotice() {
  const { reason, close } = useDeferredQuit();
  if (!reason) return null;
  return <Dialog title="Save your changes before quitting" close={close}>
    <p>{reason === 'draft'
      ? 'Your edits have not finished saving locally. Save or export the draft before quitting.'
      : 'AsCited stayed open to protect your changes. Save or discard your edits, then choose Quit again.'}</p>
    <div className="button-row"><button className="primary" onClick={close}>Return to editing</button></div>
  </Dialog>;
}
