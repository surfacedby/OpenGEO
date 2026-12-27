import './loading.css';

type Shape = 'summary' | 'lines' | 'rows' | 'panel' | 'field';

/** Only reserve space on a first read. A refresh keeps its last confirmed content visible. */
export function Loading({ label, shape = 'lines' }: {label: string; shape?: Shape}) {
  return <div role="status" className={'loading-placeholder loading-' + shape}>
    <span className="visually-hidden">{label}</span>
    {Array.from({length: shape === 'field' ? 2 : shape === 'rows' ? 5 : 4}, (_, i) =>
      <span key={i} className="loading-block" aria-hidden="true"/>)}
  </div>;
}
