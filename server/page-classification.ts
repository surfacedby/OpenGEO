import type { PageSummary } from './contracts.js';

export const pageTypeLabels = {
  home: 'Home', product: 'Products', pricing: 'Pricing', article: 'Articles',
  documentation: 'Help and documentation', company: 'Company', legal: 'Policies', other: 'Other pages',
} as const;
export type PageType = keyof typeof pageTypeLabels;

/** Tracking tags do not identify a different cited page; meaningful query parameters still do. */
export function pageIdentity(value: string): string {
  try {
    const url = new URL(value);
    for (const name of [...url.searchParams.keys()]) if (name.toLowerCase().startsWith('utm_')) url.searchParams.delete(name);
    return url.hostname.replace(/^www\./, '') + url.pathname.replace(/\/+$/, '') + url.search;
  } catch { return value; }
}

/** Some security gateways serve an interstitial with HTTP 200. Match whole titles
 * so a support article about an access error still contributes evidence. */
export function isAccessGate(title: string): boolean {
  return /^(?:access denied|just a moment|checking your browser|verify (?:that )?you(?: are|'re) (?:a )?human|attention required!\s*\|\s*cloudflare|loading[.,\s]+please wait)[.!…]*$/i.test(title.trim());
}

export function pageAvailable(page: Pick<PageSummary, 'status'> & Partial<Pick<PageSummary, 'title'>>): boolean {
  return page.status >= 200 && page.status < 300 && !isAccessGate(page.title ?? '');
}

function pagePath(url: string) {
  const parts = new URL(url).pathname.toLowerCase().split('/').filter(Boolean);
  if (/^(en|fr|de|es|it|pt|nl|ja|ko|zh|ar|ru|pl|tr|sv|no|fi|da|cs|el|he|th|vi|id|ms|uk|ro|hu|sk|bg|hr)(?:-[a-z]{2})?$/.test(parts[0] ?? '')) parts.shift();
  return parts;
}

/** Strong document declarations precede URL conventions; a product under /plugins remains a product. */
export function pageType(page: PageSummary): PageType {
  const types = page.schemaTypes.map(type => type.replace(/^https?:\/\/schema\.org\//i, '').toLowerCase());
  // The schema inventory includes nested items. A review can describe a product.
  const product = types.includes('product');
  const article = types.some(type => ['article', 'blogposting', 'newsarticle', 'techarticle'].includes(type));
  if (product !== article) return product ? 'product' : 'article';
  const [first] = pagePath(page.url);
  if (!first) return 'home';
  if (/^(pricing|plans)$/.test(first)) return 'pricing';
  if (/^(blog|news|articles|insights)$/.test(first)) return 'article';
  if (/^(docs|documentation|help|support|guides|knowledge-base)$/.test(first)) return 'documentation';
  if (/^(products?|shop)$/.test(first)) return 'product';
  if (/^(about|contact|company|team|careers)$/.test(first)) return 'company';
  if (/^(privacy|privacy-policy|terms|terms-of-service|legal|refund-policy|policies)$/.test(first)) return 'legal';
  return 'other';
}

export function isSignInPageUrl(url: string): boolean {
  return /^(?:(?:wp-login\.php|wp-admin|account\/login)(?:\/|$)|(?:log-?in|sign-?in)$)/.test(pagePath(url).join('/'));
}

/** Intentional exclusions stay visible without being presented as content that must be made public. */
export function pageSearchExclusion(page: PageSummary): string | null {
  if (page.status === 401) return 'Sign-in required';
  if (isSignInPageUrl(page.url)) return 'Account or sign-in page';
  // A security screen or error document only describes its own indexing policy.
  if (page.noindex && pageAvailable(page)) return 'Excluded from search by noindex';
  return null;
}

/** All evidence workflows use the same public-page eligibility as the inventory. */
export function publicResearchPage(page: PageSummary): boolean {
  return pageAvailable(page) && pageSearchExclusion(page) === null;
}

export function pageFolder(page: PageSummary): string {
  const parts = new URL(page.url).pathname.split('/').filter(Boolean);
  return parts.length > 1 ? '/' + parts[0] + '/' : 'Top-level pages';
}
