export const pageFocusKeys = ['missingTitle', 'missingDescription', 'missingSchema', 'noindex', 'unavailable'] as const;
export type PageFocus = typeof pageFocusKeys[number];
