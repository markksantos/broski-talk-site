// Serves the pages built from live show data, so new uploads appear with no redeploy:
//   /episodes/            every episode
//   /episodes/<n>/        one episode: player, chapters, email-gated links, its shorts
//   /shorts/              every short
//   /api/show.json        compact data the home page reads for "latest episode" and shorts
import { loadShow, listChannel, readLatest, store } from "../lib/show.mjs";
import { episodePage, episodesPage, shortsPage, newsletterPage, showJson, fillHome, shell } from "../lib/render.mjs";
import { HOSTS, aboutPage, hostPage, mdAbout, mdHost } from "../lib/hosts.mjs";
import { SITE } from "../lib/show.mjs";
import { rssFeed } from "../lib/feed.mjs";
import { configured as w369Configured, allSubscriberIds } from "../lib/w369.mjs";
import { mdHome, mdEpisodes, mdEpisode, mdShorts, mdNewsletter, mdFree, llmsTxt, llmsFull, aiTxt, mdResponse, textResponse } from "../lib/agent.mjs";

const DESCRIBEDBY = ["llms.txt", "llms-full.txt", "ai.txt"].map((f) => `<${SITE}/${f}>; rel="describedby"; type="text/plain"`).join(", ");

// The markdown twin of an HTML page, or null if the page has none.
function markdownFor(htmlPath, show) {
  if (htmlPath === "/") return mdHome(show);
  if (htmlPath === "/episodes/") return mdEpisodes(show);
  if (htmlPath === "/shorts/") return mdShorts(show);
  if (htmlPath === "/newsletter/") return mdNewsletter(show);
  if (htmlPath === "/free/12-skills/") return mdFree(show);
  if (htmlPath === "/about/") return mdAbout();
  const hm = htmlPath.match(/^\/about\/(mark|simon)\/$/);
  if (hm) return mdHost(HOSTS[hm[1]]);
  const m = htmlPath.match(/^\/episodes\/([^/]+)\/$/);
  const ep = m && show.episodes.find((e) => e.slug === m[1] || e.id === m[1]);
  return ep ? mdEpisode(ep, show) : null;
}

const html = (body, status = 200) => new Response(body, {
  status,
  headers: {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "public, max-age=0, must-revalidate",
    // The CDN keeps a copy for 5 minutes and serves the old one while it refreshes.
    "Netlify-CDN-Cache-Control": "public, durable, s-maxage=300, stale-while-revalidate=86400",
    "Netlify-Cache-Tag": "show",
    // Same URL serves markdown to `Accept: text/markdown`, so caches must key on Accept.
    "Vary": "Accept",
    "Netlify-Vary": "header=Accept",
    // netlify.toml headers don't reach function responses, so the agent-file links are set here too.
    "Link": DESCRIBEDBY,
  },
});

export default async (req) => {
  const url = new URL(req.url);
  const p = url.pathname.replace(/\/+$/, "/");
  if (p === "/api/watch-status") {
    // Public read-only health check. The whole answer is cached for 5 minutes in Blobs, so hitting this URL
    // can't run up YouTube quota or Workspace369 Tokens, and it reports ok/failed only: no error text,
    // no approval links, no subscriber data beyond a count.
    const hdrs = { "Content-Type": "application/json", "Cache-Control": "public, max-age=60", "X-Robots-Tag": "noindex", "Referrer-Policy": "strict-origin-when-cross-origin" };
    const cached = await store().get("status-cache", { type: "json" }).catch(() => null);
    if (cached && Date.now() - Date.parse(cached.at) < 5 * 60e3) return new Response(JSON.stringify(cached, null, 1), { headers: hdrs });
    const channel = { apiKeySet: !!Netlify.env.get("YOUTUBE_API_KEY") };
    try { const { source, items: f } = await readLatest(Netlify.env.get("YOUTUBE_API_KEY")); channel.latest = { ok: true, source, entries: f.length, newest: f[0] && { id: f[0].id, title: f[0].title, published: f[0].published, seconds: f[0].seconds ?? null } }; }
    catch { channel.latest = { ok: false }; }
    try { const c = await listChannel(); channel.pages = { ok: true, videos: c.videos.length, shorts: c.shorts.length }; }
    catch { channel.pages = { ok: false }; }
    let w369 = { configured: w369Configured() };
    if (w369.configured) {
      try { w369 = { configured: true, ok: true, subscribers: (await allSubscriberIds()).length }; }
      catch { w369 = { configured: true, ok: false }; }
    }
    channel.w369 = w369;
    channel.newEpisodeEmails = Netlify.env.get("NEW_EPISODE_EMAILS") === "on" ? "on" : "off";
    let lastRuns = [], notifiedEpisodes = 0;
    try {
      lastRuns = ((await store().get("watch-log", { type: "json" })) || []).slice(0, 5).map((r) => ({ at: r.at, source: r.source, ok: !(r.errors || []).length, added: (r.added || []).length, emailed: (r.emailed || []).filter((x) => !String(x.status || "").startsWith("waiting")).length }));
      notifiedEpisodes = Object.keys((await store().get("notified", { type: "json" })) || {}).length;
    } catch {}
    const out = { at: new Date().toISOString(), channel, lastRuns, notifiedEpisodes };
    await store().setJSON("status-cache", out).catch(() => {});
    return new Response(JSON.stringify(out, null, 1), { headers: hdrs });
  }

  const show = await loadShow();

  if (p === "/llms.txt") return textResponse(llmsTxt(show));
  if (p === "/llms-full.txt") return textResponse(llmsFull(show));
  if (p === "/ai.txt") return textResponse(aiTxt());
  if (p.endsWith(".md")) {
    const htmlPath = p === "/index.md" ? "/" : p.slice(0, -3) + "/";
    const md = markdownFor(htmlPath, show);
    return md ? mdResponse(md, htmlPath) : mdResponse(`# Not found\n\nNo markdown page at ${p}. Start at ${SITE}/llms.txt\n`, "/", 404);
  }
  if (/text\/markdown/.test(req.headers.get("accept") || "")) {
    const htmlPath = p.endsWith("/") ? p : p + "/";
    const md = markdownFor(htmlPath, show);
    if (md) { const r = mdResponse(md, htmlPath); r.headers.set("Netlify-Vary", "header=Accept"); return r; }
  }

  if (p === "/api/show.json") {
    return new Response(JSON.stringify(showJson(show)), { headers: {
      "Content-Type": "application/json", "Cache-Control": "public, max-age=60",
      "Netlify-CDN-Cache-Control": "public, durable, s-maxage=300, stale-while-revalidate=86400", "Netlify-Cache-Tag": "show" } });
  }
  const short = p.match(/^\/ep\/?(\d+)\/?$/);
  if (short) return Response.redirect(new URL(`/episodes/${short[1]}/`, url), 301);
  if (p === "/") {
    const base = await fetch(new URL("/index.html", url)).then((r) => r.text());
    return html(fillHome(base, show));
  }
  if (p === "/rss.xml" || p === "/feed" || p === "/feed/" || p === "/rss" || p === "/rss/") return Response.redirect(new URL("/feed.xml", url), 301);
  if (p === "/feed.xml") {
    return new Response(rssFeed(show), { headers: {
      "Content-Type": "application/rss+xml; charset=utf-8", "Cache-Control": "public, max-age=300",
      "Netlify-CDN-Cache-Control": "public, durable, s-maxage=300, stale-while-revalidate=86400", "Netlify-Cache-Tag": "show" } });
  }
  if (p === "/sitemap.xml") {
    const urls = ["/", "/episodes/", "/shorts/", "/newsletter/", "/free/12-skills/", "/about/", "/about/mark/", "/about/simon/", ...show.episodes.map((e) => e.path)];
    const last = (path) => (show.episodes.find((e) => e.path === path)?.published) || show.episodes[0]?.published;
    // Episode pages also carry video entries (Google video sitemaps; a YouTube /embed/ URL is a valid player_loc, checked 2026-12-01).
    const x = (t = "") => String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);
    const video = (u) => { const e = show.episodes.find((ep) => ep.path === u); if (!e) return "";
      return `<video:video><video:thumbnail_loc>https://i.ytimg.com/vi/${e.id}/maxresdefault.jpg</video:thumbnail_loc><video:title>${x(`Ep ${e.num}: ${e.cleanTitle}`)}</video:title><video:description>${x((e.summary || e.cleanTitle).slice(0, 2000))}</video:description><video:player_loc>https://www.youtube.com/embed/${e.id}</video:player_loc>${e.seconds ? `<video:duration>${e.seconds}</video:duration>` : ""}<video:publication_date>${e.at || e.published + "T12:00:00Z"}</video:publication_date></video:video>`; };
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">\n${urls.map((u) => `  <url><loc>${SITE}${u}</loc><lastmod>${last(u)}</lastmod>${video(u)}</url>`).join("\n")}\n</urlset>\n`;
    return new Response(xml, { headers: { "Content-Type": "application/xml", "Netlify-CDN-Cache-Control": "public, durable, s-maxage=3600", "Netlify-Cache-Tag": "show" } });
  }
  if (p === "/episodes" || p === "/episodes/") return html(episodesPage(show));
  if (p === "/shorts" || p === "/shorts/") return html(shortsPage(show));
  if (p === "/newsletter" || p === "/newsletter/") return html(newsletterPage(show));
  if (p === "/about" || p === "/about/") return p.endsWith("/") ? html(aboutPage(show, shell)) : Response.redirect(new URL("/about/", url), 301);
  const ab = p.match(/^\/about\/(mark|simon)\/?$/);
  if (ab) return p.endsWith("/") ? html(hostPage(HOSTS[ab[1]], show, shell)) : Response.redirect(new URL(`/about/${ab[1]}/`, url), 301);

  const m = p.match(/^\/episodes\/([^/]+)\/?$/);
  if (m) {
    const ep = show.episodes.find((e) => e.slug === m[1] || e.id === m[1]);
    if (ep) {
      if (!p.endsWith("/")) return Response.redirect(new URL(ep.path, url), 301);
      return html(episodePage(ep, show));
    }
  }
  const nf = await fetch(new URL("/404.html", url)).then((r) => r.text()).catch(() => "Not found");
  return html(nf, 404);
};

export const config = {
  // GET/HEAD only: a POST (a form submission) must fall through to Netlify Forms.
  method: ["GET", "HEAD"],
  path: ["/", "/sitemap.xml", "/feed.xml", "/rss.xml", "/feed", "/feed/", "/rss", "/rss/", "/ep*", "/episodes", "/episodes/", "/episodes/*", "/shorts", "/shorts/", "/newsletter", "/newsletter/", "/about", "/about/", "/about/*", "/api/show.json", "/api/watch-status",
    "/llms.txt", "/llms-full.txt", "/ai.txt", "/index.md", "/episodes.md", "/shorts.md", "/newsletter.md", "/free/12-skills.md", "/*.md"],
};
