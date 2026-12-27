import './outcomes.css';

type Outcome<T extends string> = { value: T; label: string; count: number; tone?: 'green' | 'blue' | 'purple' | 'amber' };

/** These counts can overlap. Separate bars use the same base and never imply parts of a pie. */
export function OutcomeStrip<T extends string>({ label, options, total, value, select }: {
  label: string; options: Outcome<T>[]; total: number; value: T; select: (key: T) => void;
}) {
  return <div className="outcome-strip" role="group" aria-label={label}>
    {options.map(row => <button type="button" key={row.value} aria-pressed={value === row.value}
      data-tone={row.tone} onClick={() => select(row.value)}>
      <span>{row.label}</span>
      <strong>{row.count.toLocaleString()}</strong>
      <span className="outcome-track" aria-hidden="true"><span style={{width: (total ? row.count / total * 100 : 0) + '%'}}/></span>
    </button>)}
  </div>;
}
