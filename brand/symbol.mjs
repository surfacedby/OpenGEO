/** One quotation shape keeps the sign-in page, browser and installer in sync. */
export function symbolBody(identity, color = identity.primary) {
  return `<g fill="${color}"><path d="${identity.quote}"/><path transform="translate(50)" d="${identity.quote}"/></g>`;
}
