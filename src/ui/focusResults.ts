/** Move a reader to the requested results without scrolling past the workspace toolbar. */
export function focusResults(target: HTMLElement | null, focus: HTMLElement | null = target) {
  if (!target) return;
  focus?.focus({ preventScroll: true });
  const viewport = target.closest('dialog, main');
  if (viewport) viewport.scrollBy({ top: target.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 12 });
}
