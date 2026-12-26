import { useId } from 'react';
import { ArrowRight, LoaderCircle, PauseCircle } from 'lucide-react';

/** Persistent, compact progress stays visible when a user leaves the screen that started work. */
export function ActivityNotice({ title, detail, paused, open }: { title: string; detail: string; paused: boolean; open: () => void }) {
  const Icon = paused ? PauseCircle : LoaderCircle;
  const id = useId();
  return <aside className="activity-notice" aria-label="Current activity" data-state={paused ? 'paused' : 'running'}>
    <Icon size={17} className={paused ? '' : 'loading-spin'} aria-hidden="true" />
    <div id={id}><strong>{title}</strong><span role="status">{detail}</span></div>
    <button className="text-button" aria-describedby={id} onClick={open}>{paused ? 'Review' : 'View progress'}<ArrowRight size={14} /></button>
  </aside>;
}
