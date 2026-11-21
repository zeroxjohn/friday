// Static assets in ./public are served before this code runs.
// The Worker only answers what no asset matches.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/health') {
      return Response.json({ ok: true, environment: env.ENVIRONMENT });
    }
    return env.ASSETS.fetch(request);
  },
};
