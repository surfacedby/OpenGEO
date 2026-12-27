// Keep one indexable origin, even for old shared links containing query strings.
export default {
  fetch(request, env) {
    const url = new URL(request.url);
    if (url.protocol !== 'https:' || url.hostname !== 'ascited.com') {
      url.protocol = 'https:';
      url.host = 'ascited.com';
      url.port = '';
      return Response.redirect(url.href, 301);
    }
    return env.ASSETS.fetch(request);
  },
};
