import type { SourceRow } from '../server/presentation';
import { displayPlatformKey } from '../server/platforms';

export type PlatformSources = {
  platform: string;
  ids: string[];
  links: { site: SourceRow; ids: string[] }[];
};

/** Include uncited answers in reach. Each answer can contribute to several domains, once per domain. */
export function platformSources(answers: { id: string; platform: string }[], sites: SourceRow[]): PlatformSources[] {
  const byPlatform = new Map<string, PlatformSources>();
  const byAnswer = new Map<string, PlatformSources>();
  for (const { id, platform: savedPlatform } of answers) {
    if (byAnswer.has(id)) continue;
    const platform = displayPlatformKey(savedPlatform);
    const group: PlatformSources = byPlatform.get(platform) ?? { platform, ids: [], links: [] };
    group.ids.push(id);
    byPlatform.set(platform, group);
    byAnswer.set(id, group);
  }
  for (const site of sites) {
    const byGroup = new Map<PlatformSources, string[]>();
    for (const id of new Set(site.observationIds)) {
      const group = byAnswer.get(id);
      if (!group) continue;
      const ids = byGroup.get(group) ?? [];
      ids.push(id);
      byGroup.set(group, ids);
    }
    for (const [group, ids] of byGroup) group.links.push({ site, ids });
  }
  for (const group of byPlatform.values()) group.links.sort((a, b) => b.ids.length - a.ids.length || a.site.key.localeCompare(b.site.key));
  return [...byPlatform.values()];
}

/** Both ends use the same units per answer. Split a node's band in the opposite column's display order. */
export function sourceFlow(groups: PlatformSources[], sites: SourceRow[]) {
  const height = Math.max(3, groups.length, sites.length) * 60;
  // A platform's denominator includes uncited answers. Its drill-down must follow only visible bands.
  const visible = groups.map(group => {
    const bySite = new Map(group.links.map(link => [link.site.key, link.ids]));
    return sites.map(site => bySite.get(site.key) ?? []);
  });
  const answerIds = visible.map(row => [...new Set(row.flat())]);
  const counts = visible.map(row => row.map(ids => ids.length));
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
  const left = counts.map(sum);
  const right = sites.map((_, i) => sum(counts.map(row => row[i])));
  const unit = Math.min(...[left, right].map(totals => (height / Math.max(1, totals.length) - 16) / Math.max(1, ...totals)));
  const starts = (totals: number[]) => totals.map((n, i) => (i + .5) * height / totals.length - unit * n / 2);
  const origin = starts(left), destination = starts(right);
  const bands = counts.flatMap((row, i) => row.flatMap((count, j) => {
    if (!count) return [];
    const y = origin[i], end = destination[j];
    origin[i] += unit * count;
    destination[j] += unit * count;
    return [{ i, j, count, path: `M0 ${y} C45 ${y} 55 ${end} 100 ${end} V${destination[j]} C55 ${destination[j]} 45 ${origin[i]} 0 ${origin[i]} Z` }];
  }));
  return { height, left, right, bands, answerIds, total: sum(left) };
}
