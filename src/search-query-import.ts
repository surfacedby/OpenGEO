import type { SearchQuery } from '../server/search-console';

/** Google exports separate report tables. Require query headers so a Pages.csv cannot become tracked prompts. */
export function importSearchQueries(csv: string): SearchQuery[] {
  if (csv.length > 2_000_000) throw new Error('Choose a Queries.csv under 2 MB.');
  const records: string[][] = [];
  let row: string[] = [], field = '', quoted = false, afterQuote = false;
  for (const c of csv.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n') + '\n') {
    if (quoted) {
      if (c === '"') { quoted = false; afterQuote = true; } else field += c;
    } else if (c === '"' && (afterQuote || !field)) {
      if (afterQuote) field += '"';
      quoted = true; afterQuote = false;
    } else if (c === ',' || c === '\n') {
      row.push(field); field = ''; afterQuote = false;
      if (c === '\n') { if (row.some(cell => cell.trim())) records.push(row); row = []; }
    } else if (afterQuote || c === '"') throw new Error('The CSV contains a malformed quoted field.');
    else field += c;
  }
  if (quoted) throw new Error('The CSV ends inside a quoted field.');
  const headers = records.shift()?.map(cell => cell.trim().toLowerCase()) ?? [];
  const query = headers.findIndex(value => ['top queries', 'queries', 'query'].includes(value));
  const clicks = headers.indexOf('clicks'), impressions = headers.indexOf('impressions');
  if ([query, clicks, impressions].includes(-1)) throw new Error('Choose the English Queries.csv from the Search results report, with Top queries, Clicks and Impressions columns.');
  const number = (value: string) => {
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(value?.trim() ?? '')) throw new Error('A query has an unreadable click or impression count. Export the original report again.');
    const result = Number(value.replaceAll(',', ''));
    if (!Number.isSafeInteger(result)) throw new Error('A count is too large to read accurately.');
    return result;
  };
  const seen = new Set<string>();
  return records.map(cells => {
    const value = cells[query]?.trim() ?? '';
    if (seen.has(value)) throw new Error('This file repeats a query. Choose a single Queries.csv report so its traffic counts are unambiguous.');
    seen.add(value);
    return { query: value, clicks: number(cells[clicks]), impressions: number(cells[impressions]) };
  }).filter(row => row.query);
}
