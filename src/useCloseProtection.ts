import { useCallback, useEffect, useRef, useState } from 'react';

export type EditState = { dirty: boolean; busy: boolean };
type ProtectedWork = 'changes' | 'draft';
const pendingOwners = new Map<symbol, ProtectedWork>();
const onReleased = new Set<() => void>();

function publishProtection() {
  window.opengeoDesktop?.setDraftProtectionPending(pendingOwners.size > 0);
  if (!pendingOwners.size) for (const release of onReleased) release();
}

/** One listener covers setup, forms and dialogs, even when the user quits from the tray. */
export function useDeferredQuit() {
  const [reason, setReason] = useState<ProtectedWork | null>(null);
  useEffect(() => {
    if (!window.opengeoDesktop) return;
    const clear = () => setReason(null);
    onReleased.add(clear);
    const unsubscribe = window.opengeoDesktop.onQuitDeferred(() => {
      setReason([...pendingOwners.values()].includes('draft') ? 'draft' : 'changes');
    });
    return () => { unsubscribe(); onReleased.delete(clear); };
  }, []);
  return { reason, close: () => setReason(null) };
}

/** A form must not clear another editor's desktop restart protection. */
export function useCloseProtection(pending: boolean, work: ProtectedWork = 'changes') {
  const owner = useRef(Symbol());
  const update = useCallback((value: boolean) => {
    if (value) pendingOwners.set(owner.current, work); else pendingOwners.delete(owner.current);
    publishProtection();
  }, [work]);
  useEffect(() => {
    const id = owner.current;
    const guard = (event: BeforeUnloadEvent) => {
      if (pendingOwners.has(id)) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('beforeunload', guard);
    return () => {
      window.removeEventListener('beforeunload', guard);
      pendingOwners.delete(id);
      publishProtection();
    };
  }, []);
  // Keep protection continuously registered while edits move between saving
  // and dirty states. Only unmount can release this owner's listener.
  useEffect(() => update(pending), [pending, update]);
  return update;
}
