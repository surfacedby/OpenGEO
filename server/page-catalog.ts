import type Database from 'better-sqlite3';
import type { Finding, PageEvidence, PageSummary } from './contracts.js';
import { pageAvailable, pageFolder, pageIdentity, pageSearchExclusion, pageType } from './page-classification.js';
import type { PageFocus } from './page-focus.js';

// Match the exact denominators in summary(), including when a page cannot be read.
const focusWhere: Record<PageFocus, string> = {
  missingTitle: 'p.available=1 AND p.has_title=0',
  missingDescription: 'p.available=1 AND p.has_description=0',
  missingSchema: 'p.available=1 AND p.has_schema=0',
  noindex: 'p.available=1 AND p.noindex=1',
  unavailable: 'p.available=0',
};

export type PageQuery = {
  focus?: PageFocus;
  query: string; tab: 'all' | 'attention' | 'unavailable' | 'excluded';
  grouping: 'type' | 'folder' | 'none'; group?: string;
  offset: number; limit: number; groupOffset: number;
};

/** Derived navigation metadata keeps full crawl evidence on disk. Original artifacts remain the backup and audit authority. */
export class PageCatalog {
  constructor(private readonly db: Database.Database) {
    db.transaction(() => {
      db.exec(`CREATE TABLE IF NOT EXISTS page_catalog(
        id TEXT PRIMARY KEY REFERENCES artifacts(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL, job_id TEXT NOT NULL, source_order INTEGER NOT NULL,
        url TEXT NOT NULL, search_text TEXT NOT NULL, page_type TEXT NOT NULL, folder TEXT NOT NULL,
        excluded TEXT, available INTEGER NOT NULL, has_title INTEGER NOT NULL,
        has_description INTEGER NOT NULL, has_schema INTEGER NOT NULL, noindex INTEGER NOT NULL, summary TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS page_catalog_job ON page_catalog(project_id,job_id,source_order DESC);
        CREATE INDEX IF NOT EXISTS page_catalog_url ON page_catalog(project_id,job_id,url);
        CREATE INDEX IF NOT EXISTS artifacts_finding_url ON artifacts(project_id,CAST(json_extract(body,'$.targetUrl') AS TEXT)) WHERE kind='finding';`);
      if (!db.prepare('SELECT version FROM migrations WHERE version=4').get()) {
        // Release each read statement before writing, without loading a historical crawl into memory.
        let after = 0;
        for (;;) {
          const rows = db.prepare("SELECT project_id,job_id,body,rowid FROM artifacts WHERE kind='page' AND rowid>? ORDER BY rowid LIMIT 100").all(after) as { project_id: string; job_id: string; body: string; rowid: number }[];
          if (!rows.length) break;
          for (const row of rows) this.insert(row.project_id, row.job_id, JSON.parse(row.body), row.rowid);
          after = rows[rows.length - 1].rowid;
        }
        db.prepare('INSERT INTO migrations VALUES(4)').run();
      } else if (!db.prepare('SELECT version FROM migrations WHERE version=7').get() ||
                 !db.prepare('SELECT version FROM migrations WHERE version=8').get()) {
        // Upgrade derived labels in bounded batches. Never rewrite the saved audit
        // or its findings, which are also evidence for historical recommendations.
        const read = db.prepare('SELECT rowid,summary FROM page_catalog WHERE rowid>? ORDER BY rowid LIMIT 100');
        const update = db.prepare(`UPDATE page_catalog SET page_type=@type, excluded=@exclusion, available=@available
          WHERE rowid=@id AND (page_type!=@type OR excluded IS NOT @exclusion OR available!=@available)`);
        let after = 0;
        for (;;) {
          const rows = read.all(after) as { rowid: number; summary: string }[];
          if (!rows.length) break;
          for (const row of rows) {
            const page: PageSummary = JSON.parse(row.summary);
            update.run({ id: row.rowid, type: pageType(page), exclusion: pageSearchExclusion(page), available: Number(pageAvailable(page)) });
          }
          after = rows[rows.length - 1].rowid;
        }
      }
      db.prepare('INSERT OR IGNORE INTO migrations VALUES(7),(8)').run();
    })();
  }

  insert(projectId: string, jobId: string, page: PageEvidence, order: number) {
    const { text: _text, links: _links, ...summary } = page;
    this.db.prepare('INSERT INTO page_catalog VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
      page.id, projectId, jobId, order, page.url, (page.title + ' ' + page.url).toLowerCase(),
      pageType(page), pageFolder(page), pageSearchExclusion(page), Number(pageAvailable(page)),
      Number(!!page.title.trim()), Number(!!page.description.trim()), Number(!!page.schemaTypes.length),
      Number(page.noindex), JSON.stringify(summary));
  }

  summary(projectId: string, jobId: string) {
    return this.db.prepare(`SELECT COUNT(*) AS pages,
      COALESCE(SUM(available),0) AS available, COALESCE(SUM(available * has_title),0) AS titles,
      COALESCE(SUM(available * has_description),0) AS descriptions,
      COALESCE(SUM(available * has_schema),0) AS structuredData,
      COALESCE(SUM(available * noindex),0) AS noindex
      FROM page_catalog WHERE project_id=? AND job_id=?`).get(projectId, jobId) as {
        pages: number; available: number; titles: number; descriptions: number; structuredData: number; noindex: number;
      };
  }

  suggestions(projectId: string, jobId: string, query: string): PageSummary[] {
    return (this.db.prepare(`SELECT summary FROM page_catalog WHERE project_id=? AND job_id=?
      AND available=1 AND excluded IS NULL AND instr(search_text,?)>0
      GROUP BY url ORDER BY MAX(source_order) DESC LIMIT 40`).all(projectId, jobId, query.trim().toLowerCase()) as { summary: string }[])
      .map(row => JSON.parse(row.summary));
  }

  /** Topic targets need only a few summaries. Scan URL metadata without materializing the entire saved crawl. */
  targets(projectId: string, jobId: string, urls: string[]): PageSummary[] {
    const remaining = new Set(urls.map(pageIdentity)), ids: string[] = [];
    if (!remaining.size) return [];
    const rows = this.db.prepare('SELECT id,url FROM page_catalog WHERE project_id=? AND job_id=? ORDER BY source_order DESC').iterate(projectId, jobId) as Iterable<{ id: string; url: string }>;
    for (const row of rows) {
      if (remaining.delete(pageIdentity(row.url))) ids.push(row.id);
      if (!remaining.size) break;
    }
    return ids.map(id => this.page(projectId, jobId, id)!);
  }

  page(projectId: string, jobId: string, pageId: string): PageSummary | undefined {
    const row = this.db.prepare('SELECT summary FROM page_catalog WHERE project_id=? AND job_id=? AND id=?').get(projectId, jobId, pageId) as { summary: string } | undefined;
    return row ? JSON.parse(row.summary) : undefined;
  }

  findingCounts(projectId: string, jobId?: string) {
    return this.db.prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(json_extract(f.body,'$.status')='done'),0) AS done
      FROM artifacts f JOIN jobs j ON j.id=f.job_id WHERE f.project_id=? AND f.kind='finding'
      AND json_extract(j.body,'$.kind')='audit' AND json_extract(f.body,'$.kind')!='visibility'
      AND (f.job_id=? OR json_extract(f.body,'$.status')!='open')`).get(projectId, jobId ?? null) as { total: number; done: number };
  }

  findings(projectId: string, jobId: string, url: string): Finding[] {
    return (this.db.prepare(`SELECT f.body FROM artifacts f JOIN jobs j ON j.id=f.job_id
      WHERE f.project_id=? AND f.kind='finding' AND CAST(json_extract(f.body,'$.targetUrl') AS TEXT)=?
      AND json_extract(j.body,'$.kind')='audit' AND json_extract(f.body,'$.kind')!='visibility'
      AND (f.job_id=? OR json_extract(f.body,'$.status')!='open') ORDER BY f.rowid DESC`).all(projectId, url, jobId) as { body: string }[]).map(row => JSON.parse(row.body));
  }

  /** Count and page against one SQLite snapshot; accepted work from older audits keeps its original URL association. */
  list(projectId: string, jobId: string, input: PageQuery) {
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 50 ||
      !Number.isInteger(input.offset) || input.offset < 0 || !Number.isInteger(input.groupOffset) || input.groupOffset < 0) throw new Error('Invalid page window');
    if (input.focus !== undefined && !Object.hasOwn(focusWhere, input.focus)) throw new Error('Invalid page focus');
    const focus = input.focus === undefined ? '1' : focusWhere[input.focus];
    return this.db.transaction(() => {
      // Keep large headings and structured data out of both temporary tables. Only the
      // visible windows need the original summary, read under this same snapshot.
      const base = `WITH page_counts AS MATERIALIZED (
        SELECT p.rowid AS page_row,p.id,p.source_order,p.available,p.excluded,p.page_type,p.folder,
          instr(p.search_text,?)>0 AS search_match, (SELECT COUNT(*) FROM artifacts f JOIN jobs j ON j.id=f.job_id
        WHERE f.project_id=? AND f.kind='finding' AND json_extract(j.body,'$.kind')='audit'
          AND CAST(json_extract(f.body,'$.targetUrl') AS TEXT)=p.url
          AND json_extract(f.body,'$.kind')!='visibility' AND json_extract(f.body,'$.status')!='done'
          AND (f.job_id=? OR json_extract(f.body,'$.status')!='open')
        ) AS open_checks FROM page_catalog p WHERE p.project_id=? AND p.job_id=? AND ${focus}
      ), pages AS (
        SELECT *, CASE WHEN excluded IS NULL AND (available=0 OR open_checks>0) THEN 1 ELSE 0 END AS attention
        FROM page_counts
      )`;
      const tab = { all: '1', attention: 'attention=1', unavailable: 'available=0', excluded: 'excluded IS NOT NULL' }[input.tab];
      const groupColumn = { type: 'page_type', folder: 'folder', none: "'Pages'" }[input.grouping];
      if (!tab || !groupColumn) throw new Error('Invalid page filter');
      // One materialized snapshot supplies every count and window, rather than repeating the evidence join for each total.
      const rowJson = `json_object('page',json((SELECT summary FROM page_catalog WHERE rowid=page_row)),'openChecks',open_checks)`;
      const result = this.db.prepare(base + `, filtered AS MATERIALIZED (
        SELECT * FROM pages WHERE ${tab} AND search_match
      ), narrowed AS (SELECT * FROM filtered ${input.group === undefined ? '' : `WHERE ${groupColumn}=?`})
      SELECT
        (SELECT json_object('allPages',COUNT(*),'attention',COALESCE(SUM(attention),0),
          'unavailable',COALESCE(SUM(1-available),0),'excluded',COALESCE(SUM(excluded IS NOT NULL),0)) FROM pages) AS counts,
        (SELECT json_group_array(json_object('name',name,'count',count,'rows',json((
          SELECT json_group_array(${rowJson}) FROM (
            SELECT page_row,open_checks FROM filtered WHERE ${groupColumn}=g.name ORDER BY source_order DESC,id LIMIT 10
          ))))) FROM (
          SELECT ${groupColumn} AS name,COUNT(*) AS count FROM filtered GROUP BY ${groupColumn}
          ORDER BY MAX(source_order) DESC,name LIMIT 20 OFFSET ?) g) AS groups,
        (SELECT COUNT(*) FROM (SELECT ${groupColumn} FROM filtered GROUP BY ${groupColumn})) AS groupCount,
        (SELECT COUNT(*) FROM narrowed) AS total,
        (SELECT json_group_array(${rowJson}) FROM (
          SELECT page_row,open_checks FROM narrowed ORDER BY source_order DESC,id LIMIT ? OFFSET ?)) AS rows
      `).get(input.query.trim().toLowerCase(), projectId, jobId, projectId, jobId,
        ...(input.group === undefined ? [] : [input.group]), input.groupOffset, input.limit, input.offset) as {
          counts: string; groups: string; groupCount: number; total: number; rows: string;
        };
      return {
        counts: JSON.parse(result.counts) as { allPages: number; attention: number; unavailable: number; excluded: number },
        groups: JSON.parse(result.groups) as { name: string; count: number; rows: { page: PageSummary; openChecks: number }[] }[], groupCount: result.groupCount,
        total: result.total, offset: input.offset, limit: input.limit,
        rows: JSON.parse(result.rows) as { page: PageSummary; openChecks: number }[],
      };
    })();
  }
}
