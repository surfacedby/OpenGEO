import { ChevronDown } from 'lucide-react';
import type { HistoryPoint } from '../server/presentation';
import { dateTime, percent } from './format';

/** Use the plotted values so a missing classification never becomes a zero in the table. */
export function CheckRateTable({ caption, first, second, rows }: {
  caption: string;
  first: string;
  second: string;
  rows: { point: HistoryPoint; value: number | null; comparison: number | null }[];
}) {
  return <details className="chart-data">
    <summary>View chart data <ChevronDown size={14} /></summary>
    <div className="table-wrap">
      <table>
        <caption className="visually-hidden">{caption}</caption>
        <thead><tr><th>Check</th><th>{first}</th><th>{second}</th><th>Coverage</th></tr></thead>
        <tbody>
          {rows.map(({ point, value, comparison }) => (
            <tr key={point.jobId}>
              <td><time dateTime={point.at}>{dateTime(point.at)}</time>{point.topic && <small>Topic check: {point.topic}</small>}</td>
              <td>{percent(value)}</td>
              <td>{percent(comparison)}</td>
              <td>{point.collected} / {point.requested}{point.missing ? ' (incomplete)' : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </details>;
}
