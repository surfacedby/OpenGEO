import { readFile } from 'node:fs/promises';
import { createSign } from 'node:crypto';
import { z } from 'zod';
import { ProviderError } from './contracts.js';
import { readLimited } from './network.js';

const origin = 'https://www.googleapis.com/webmasters/v3/sites';
const tokenUrl = 'https://oauth2.googleapis.com/token';
const scope = 'https://www.googleapis.com/auth/webmasters.readonly';
export type SearchQuery = { query: string; clicks: number; impressions: number };
const fail = (message: string) => new ProviderError('search_console', message);

/** Keep queries from sibling properties out of this project's prompt suggestions. */
export function matchingProperty(property: string, domain: string) {
  const canonical = (host: string) => host.toLowerCase().replace(/^www\./, '');
  if (property.startsWith('sc-domain:')) return canonical(property.slice(10)) === canonical(domain);
  try {
    const url = new URL(property);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && canonical(url.hostname) === canonical(domain);
  } catch { return false; }
}

async function google(url: string, init: RequestInit) {
  const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw fail(response.status === 429 ? 'Google reached its request limit. Try again later.'
    : response.status === 401 || response.status === 403 ? 'Check that the Search Console API is enabled and the service account has read access to this property.'
    : 'Google could not complete this request. Check the connection and try again.');
  return JSON.parse(await readLimited(response, 2_000_000));
}

/** Only the local operator can choose the key file. No key, token or property list enters a backup. */
async function accessToken() {
  const file = process.env.OPENGEO_SEARCH_CONSOLE_KEY_FILE;
  if (!file) throw fail('Import a Queries.csv export, or configure the Search Console connection on this computer.');
  const key = z.object({ type: z.literal('service_account'), client_email: z.string().email(), private_key: z.string() }).parse(JSON.parse(await readFile(file, 'utf8')));
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const assertion = encode({ alg: 'RS256', typ: 'JWT' }) + '.' + encode({ iss: key.client_email, scope, aud: tokenUrl, iat: now, exp: now + 600 });
  const signature = createSign('RSA-SHA256').update(assertion).sign(key.private_key, 'base64url');
  const result = await google(tokenUrl, { method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: assertion + '.' + signature }) });
  return z.object({ access_token: z.string().min(1) }).parse(result).access_token;
}

export async function searchConsoleProperties(domain: string) {
  if (!process.env.OPENGEO_SEARCH_CONSOLE_KEY_FILE) return { configured: false, properties: [] };
  const result = await google(origin, { headers: { Authorization: 'Bearer ' + await accessToken() } });
  const { siteEntry } = z.object({ siteEntry: z.array(z.object({ siteUrl: z.string(), permissionLevel: z.string() })).default([]) }).parse(result);
  return { configured: true, properties: siteEntry.filter(site => matchingProperty(site.siteUrl, domain) &&
    ['siteOwner', 'siteFullUser', 'siteRestrictedUser'].includes(site.permissionLevel)).map(site => site.siteUrl) };
}

export async function searchConsoleQueries(domain: string, property: string, now = new Date()) {
  if (!matchingProperty(property, domain)) throw fail('Choose a Search Console property for this website.');
  // Search Console reports dates in Pacific time. Leave the latest three days for data to settle.
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const offset = (days: number) => new Date(Date.parse(day + 'T00:00:00Z') - days * 86400000).toISOString().slice(0, 10);
  const startDate = offset(30), endDate = offset(3);
  const data = await google(origin + '/' + encodeURIComponent(property) + '/searchAnalytics/query', { method: 'POST',
    headers: { Authorization: 'Bearer ' + await accessToken(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ startDate, endDate, dimensions: ['query'], type: 'web', dataState: 'final', rowLimit: 1000,
      dimensionFilterGroups: [{ filters: [{ dimension: 'page', operator: 'includingRegex',
        expression: '^https?://(www\\.)?' + domain.toLowerCase().replace(/^www\./, '').replaceAll('.', '\\.') + '(:[0-9]+)?/' }] }] }) });
  const { rows } = z.object({ rows: z.array(z.object({ keys: z.tuple([z.string()]), clicks: z.number().nonnegative(), impressions: z.number().nonnegative() })).default([]) }).parse(data);
  return { property, startDate, endDate, queries: rows.map(row => ({ query: row.keys[0], clicks: row.clicks, impressions: row.impressions })) };
}
