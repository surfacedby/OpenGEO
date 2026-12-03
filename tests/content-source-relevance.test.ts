import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePage } from '../server/audit.js';
import { contentSources, evidenceBatches } from '../server/evidence-context.js';

test('evidence batches retain whole Unicode records at exact serialized boundaries', () => {
  const records = [{ text: 'é中文🙂\n"quoted"' }, { text: 'Second complete answer' }, { text: 'è中文🙂\n"quoted"' }];
  const limit = Buffer.byteLength(JSON.stringify(records.slice(0, 2)), 'utf8');
  assert.deepEqual(evidenceBatches(records, limit), [records.slice(0, 2), records.slice(2)]);
  assert.deepEqual(evidenceBatches(records, limit - 1), records.map(record => [record]));
  assert.throws(() => evidenceBatches(records, 2), /more room/);
  assert.deepEqual(evidenceBatches([], 2), []);
});

test('large evidence lists preserve every record once within the byte ceiling', () => {
  const records = Array.from({ length: 20000 }, (_, id) => ({ id, text: 'Saved answer ' + id + ' 中文' }));
  const batches = evidenceBatches(records, 65000);
  assert.deepEqual(batches.flat(), records);
  for (const batch of batches) assert.ok(Buffer.byteLength(JSON.stringify(batch), 'utf8') <= 65000);
});

const page = (path: string, title: string, text: string) => parsePage('https://example.com/' + path, 200,
  '<title>' + title + '</title><h1>' + title + '</h1><p>' + text + '</p>');

test('sign-in screens are excluded from both ranked sources and required draft targets', () => {
  const login = page('account/login', 'Booking', 'Booking information for signed-in accounts.');
  const guide = page('public-guide', 'Booking guide', 'Learn about booking.');
  assert.deepEqual(contentSources([login, guide], 'booking', 65000).sources.map(source => source.id), [guide.id]);
  assert.throws(() => contentSources([login, guide], 'booking', 65000, [login.url]), /not available/i);
  const managed = [login, guide].map(({ id, url, title, text, fetchedAt }) =>
    ({ id, url, title, text, fetchedAt, jobId: 'check', provenance: 'managed_public_page' as const }));
  assert.deepEqual(contentSources(managed, 'booking', 65000).sources.map(source => source.id), [guide.id]);
});

test('content retrieval favors distinguishing subject words over shared headings and navigation', () => {
  const common = 'How can I find the right equipment for my workshop and make it work? ';
  const unrelated = Array.from({ length: 25 }, (_, index) => page('accessory-' + index,
    'Equipment for my workshop and how it can work', common + 'Accessories and storage. '.repeat(100)));
  const relevant = page('vibration', 'Diagnose lathe vibration', common + 'Measure lathe vibration and tool alignment. '.repeat(100));
  const selected = contentSources([...unrelated, relevant], 'How can I find what is causing my lathe vibration?', 7000);
  assert.equal(selected.sources[0].id, relevant.id);
  assert.ok(Buffer.byteLength(JSON.stringify(selected.sources)) <= 7000);
});

test('content retrieval uses whole words and applies corpus weighting outside English', () => {
  const common = 'Comment choisir et utiliser un outil pour une équipe ? ';
  const unrelated = Array.from({ length: 12 }, (_, index) => page('outil-' + index,
    'Comment choisir un outil pour une équipe', common + 'Gestion des équipes et organisation. '.repeat(100)));
  const relevant = page('sauvegarde', 'Restaurer une sauvegarde chiffrée', common + 'Une sauvegarde chiffrée protège les données. '.repeat(100));
  const selected = contentSources([...unrelated, relevant], 'Comment restaurer ma sauvegarde chiffrée ?', 6000);
  assert.equal(selected.sources[0].id, relevant.id);
  const substring = page('tracking', 'Improve tracking', 'Tracking configuration. '.repeat(100));
  const exact = page('rack', 'Rack maintenance', 'Check the rack. '.repeat(100));
  assert.equal(contentSources([substring, exact], 'rack', 3000).sources[0].id, exact.id);
});

test('several questions each bring their best page before a broad page that mentions every subject', () => {
  const broad = page('partners', 'Partner program', 'Deposits, analytics, product builders and checkout security for partners. '.repeat(60));
  const deposits = page('deposits', 'Deposits and payment plans', 'Take a deposit and charge the remaining balance to the saved card later. '.repeat(60));
  const analytics = page('analytics', 'Purchase analytics', 'Send paid orders to analytics from the server when the thank-you page is skipped. '.repeat(60));
  const questions = ['How do I take a deposit and charge the balance later?', 'How can analytics count paid orders when the thank-you page is skipped?'];
  const selected = contentSources([broad, deposits, analytics], questions, 2600, [], 1000);
  assert.deepEqual(selected.sources.map(source => source.id), [deposits.id, analytics.id], 'each question keeps its own page; excerpts are sized at what is sent');
  assert.ok(selected.sources.every(source => source.text.length <= 1000));
});
