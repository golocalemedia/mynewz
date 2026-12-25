// MyNewz build: India's top Google searches + category headlines -> one static page.
// Run: node build.mjs   (Node 18+; no packages needed). Writes dist/index.html and dist/rss.xml.
import fs from 'node:fs';
const cfg = JSON.parse(fs.readFileSync(new URL('./feeds.json', import.meta.url)));
const dec = s => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, '')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/\s+/g, ' ').trim();
const tag = (x, n) => { const m = x.match(new RegExp(`<${n}[^>]*>([\\s\\S]*?)</${n}>`, 'i')); return m ? dec(m[1]) : ''; };
const blocks = (x, n) => x.match(new RegExp(`<${n}[\\s>][\\s\\S]*?</${n}>`, 'gi')) || [];
const get = async url => (await fetch(url, { headers: { 'user-agent': 'MyNewzBot/1.0' }, signal: AbortSignal.timeout(15000) })).text();
const okUrl = u => /^https:\/\//.test(u);
const catOf = text => { const s = ' ' + text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ') + ' ';
  for (const [c, words] of Object.entries(cfg.keywords)) if (words.some(w => s.includes(' ' + w))) return c; return 'general'; };
// picture for a story: media/enclosure tags in RSS, only https and only when images are switched on
const imgOf = x => { if (cfg.showImages === false) return ''; const m = x.match(/<(?:media:content|media:thumbnail|enclosure)[^>]*url="([^"]+)"/i); const u = m ? m[1].replace(/&amp;/g, '&') : ''; return okUrl(u) ? u : ''; };
// betting and gambling filter: Google restricts this content on ad-supported sites
const BET_WORDS = /\b(bet|bets|betting|bettor|odds|wager\w*|gambl\w*|casino\w*|sportsbook\w*|bookmaker\w*|bookie\w*|satta|matka|lotter(y|ies)|jackpot|poker|roulette|slot machines?)\b/i;
const BET_SITES = /(sportsgambler|oddschecker|betway|bet365|1xbet|parimatch|dafabet|stake\.com|fairplay|lotus365|mostbet|10cric|4rabet|melbet|betfair|casino|gambl|betting|lottery)/i;
const isBet = (...xs) => xs.some(x => x && (BET_WORDS.test(x) || BET_SITES.test(x)));
// free stock pictures (Unsplash License) used when publisher photos are off: picked by topic, then by section
const SI = cfg.stockImages;
const stockFor = (c, title) => {
  if (!SI) return '';
  const s = ' ' + title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ') + ' ';
  const t = (SI.byTopic || []).find(x => x.words.some(w => s.includes(' ' + w + ' ')));
  const ids = (t && t.ids) || (SI.byCategory || {})[c] || [];
  if (!ids.length) return '';
  const h = [...title].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7);
  return SI.base + ids[h % ids.length] + SI.params;
};
const key = t => t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '').slice(0, 60);

// 1. Google Trends India: each item is a trending search with its volume and linked news
const trends = [];
try {
  const xml = await get(cfg.trends.url);
  for (const it of blocks(xml, 'item').slice(0, cfg.trends.max)) {
    const term = tag(it, 'title'); if (!term || isBet(term)) continue;
    const vol = parseInt(tag(it, 'ht:approx_traffic').replace(/[^0-9]/g, '')) || 0;
    const since = new Date(tag(it, 'pubDate') || Date.now());
    const hours = Math.max(1, Math.round((Date.now() - since) / 36e5));
    const news = blocks(it, 'ht:news_item').map(n => [tag(n, 'ht:news_item_title'), tag(n, 'ht:news_item_source'), tag(n, 'ht:news_item_url')])
      .filter(n => n[0] && okUrl(n[2]) && !isBet(n[0], n[1], n[2])).slice(0, 4);
    const pics = [...blocks(it, 'ht:news_item').map(n => tag(n, 'ht:news_item_picture')), tag(it, 'ht:picture')].filter(okUrl);
    const tc = catOf(term + ' ' + news.map(n => n[0]).join(' '));
    trends.push([term, vol, hours, tc, news, cfg.showImages === false ? stockFor(tc, term + ' ' + (news[0] ? news[0][0] : '')) : (pics[0] || '')]);
  }
} catch (e) { console.error('trends feed failed', e.message); }

// 2. Category feeds from publishers: headline + link only
const heads = [];
for (const f of cfg.feeds) {
  if (!okUrl(f.url)) continue;
  try {
    const xml = await get(f.url);
    for (const it of [...blocks(xml, 'item'), ...blocks(xml, 'entry')]) {
      const t = tag(it, 'title'); const u = tag(it, 'link') || (it.match(/<link[^>]*href="([^"]+)"/i) || [])[1] || '';
      const d = new Date(tag(it, 'pubDate') || tag(it, 'published') || tag(it, 'updated') || Date.now());
      if (t && okUrl(u) && !isBet(t, u)) { const c = f.cat || catOf(t); heads.push({ c, t, s: f.source, u, d, img: imgOf(it) || (cfg.showImages === false ? stockFor(c, t) : '') }); }
    }
  } catch (e) { console.error('feed failed', f.source, e.message); }
}
const seen = new Set(); const per = {};
const kept = heads.sort((a, b) => b.d - a.d).filter(x => {
  const k = key(x.t); if (seen.has(k)) return false; seen.add(k);
  per[x.c] = (per[x.c] || 0) + 1; return per[x.c] <= cfg.perCategory;
});

// photos of named public figures: free-licence pictures from Wikimedia Commons, with a credit line
const PP = (cfg.peoplePhotos && cfg.peoplePhotos.people) || [];
const norm = t => ' ' + t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ') + ' ';
const personIn = text => { const s = norm(text); let best = null, at = 1e9;
  for (const p of PP) for (const n of p.names) { const i = s.indexOf(' ' + n + ' '); if (i >= 0 && i < at) { at = i; best = p; } }
  return best; };
const WM_UA = { 'user-agent': 'MyNewzBot/1.0 (https://www.mynewz.in; connect@mynewz.in)' };
const wmJson = async url => (await fetch(url, { headers: WM_UA, signal: AbortSignal.timeout(15000) })).json();
const FREE = /^(cc0|public domain|pd\b|pd-|cc[ -]by(-sa)?[ -]\d)/i;
const strip = h => String(h || '').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();
const photoCache = new Map();
const photoOf = async p => {
  if (photoCache.has(p.wiki)) return photoCache.get(p.wiki);
  let out = null;
  try {
    const w = await wmJson('https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&redirects=1&prop=pageimages&piprop=name&pilicense=free&titles=' + encodeURIComponent(p.wiki));
    const file = w && w.query && w.query.pages && w.query.pages[0] && w.query.pages[0].pageimage;
    if (file) {
      const c = await wmJson('https://commons.wikimedia.org/w/api.php?action=query&format=json&formatversion=2&prop=imageinfo&iiprop=url|extmetadata&iiurlwidth=800&titles=' + encodeURIComponent('File:' + file));
      const ii = c && c.query && c.query.pages && c.query.pages[0] && c.query.pages[0].imageinfo && c.query.pages[0].imageinfo[0];
      const m = (ii && ii.extmetadata) || {};
      const lic = strip(m.LicenseShortName && m.LicenseShortName.value);
      const artist = strip(m.Artist && m.Artist.value).slice(0, 60);
      const nonFree = String(m.NonFree && m.NonFree.value).toLowerCase() === 'true';
      const pd = /^(cc0|public domain|pd)/i.test(lic);
      const url = ii && (ii.thumburl || ii.url);
      if (url && okUrl(url) && !nonFree && FREE.test(lic) && !/\b(nc|nd)\b/i.test(lic) && (artist || pd))
        out = { img: url, cr: 'Photo: ' + (artist ? artist + ', ' : '') + lic + ', Wikimedia Commons' };
    }
  } catch (e) { console.error('people photo failed', p.wiki, e.message); }
  photoCache.set(p.wiki, out); return out;
};
if (cfg.showImages === false && PP.length) {
  for (const x of kept) { const p = personIn(x.t); if (p) { const ph = await photoOf(p); if (ph) { x.img = ph.img; x.cr = ph.cr; } } }
  for (const tr of trends) { const p = personIn(tr[0] + ' ' + (tr[4][0] ? tr[4][0][0] : '')); if (p) { const ph = await photoOf(p); if (ph) { tr[5] = ph.img; tr[6] = ph.cr; } } }
  console.log(`people photos: ${[...photoCache.values()].filter(Boolean).length} of ${photoCache.size} matched names`);
}

// if every source failed, stop so the last good version stays live
if (!trends.length && !kept.length) { console.error('no trends or headlines fetched; keeping the live site as it is'); process.exit(1); }

const ist = new Date(Date.now() + 5.5 * 36e5);
const snap = ist.toUTCString().slice(5, 16) + ', ' + ist.toISOString().slice(11, 16) + ' IST';
const js = o => JSON.stringify(o).replace(/</g, '\\u003c');
const data = `const SNAP=${js(snap)};\nconst TR=${js(trends)};\nconst ST=${js(kept.map(x => [x.c, x.t, x.s, x.u, x.img, x.cr || '']))};`;
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// plain list for search engines and readers without JavaScript
const noscript = '<noscript><h2>Trending in India</h2><ul>' + trends.map(t => `<li>${esc(t[0])}${t[4].length ? ': ' + t[4].map(n => `<a href="${esc(n[2])}">${esc(n[0])}</a>`).join('; ') : ''}</li>`).join('') +
  '</ul><h2>Headlines</h2><ul>' + kept.map(x => `<li><a href="${esc(x.u)}">${esc(x.t)}</a> (${esc(x.s)})</li>`).join('') + '</ul></noscript>';
const html = fs.readFileSync(new URL('./template.html', import.meta.url), 'utf8')
  .replace('/*DATA*/', data).replace('/*FEST*/[]', js(cfg.festivals || [])).replace('<div id="feed" aria-live="polite"></div>', '<div id="feed" aria-live="polite">' + noscript + '</div>');
const S = cfg.site, base = S.url.replace(/\/$/, '');
// canonical, Open Graph and RSS links for search engines and social shares
const head = `<link rel="canonical" href="${base}/">
<meta property="og:type" content="website"><meta property="og:site_name" content="${esc(S.name)}">
<meta property="og:title" content="${esc(S.name)}: Live Trending News in India"><meta property="og:url" content="${base}/">
<meta property="og:description" content="${esc(S.tagline)}"><meta name="twitter:card" content="summary">
<link rel="alternate" type="application/rss+xml" title="${esc(S.name)}" href="${base}/rss.xml">`;
// Google Ad Manager (GPT): one slot per ad box; the leaderboard swaps to 320x50 on phones; ads refresh when a reader opens another section
const ads = cfg.ads && /^\d+$/.test(cfg.ads.network || '') ? cfg.ads : null;
const adHead = ads ? `<script async src="https://securepubads.g.doubleclick.net/tag/js/gpt.js" crossorigin="anonymous"></script>
<script>window.googletag=window.googletag||{cmd:[]};googletag.cmd.push(function(){var lb=googletag.sizeMapping().addSize([761,0],[[728,90]]).addSize([0,0],[[320,50]]).build();
${Object.entries(ads.units).map(([id, u]) => { const v = 's_' + id.replace(/\W/g, '_');
  // a unit with "map" only asks for an ad at the screen sizes it lists (gutters: wide desktops only, nothing on phones)
  const sm = u.map ? `googletag.sizeMapping()${u.map.map(([vp, sz]) => `.addSize(${JSON.stringify(vp)},${JSON.stringify(sz)})`).join('')}.build()` : (id === 'ad-leaderboard' ? 'lb' : '');
  return `var ${v}=googletag.defineSlot(${JSON.stringify('/' + ads.network + '/' + u.unit)},${JSON.stringify(u.sizes)},${JSON.stringify(id)});if(${v}){${sm ? `${v}.defineSizeMapping(${sm});` : ''}${v}.addService(googletag.pubads());}`; }).join('\n')}
// an empty gutter hides its 'Advertisement' label instead of leaving a blank column
googletag.pubads().addEventListener('slotRenderEnded',function(e){var el=document.getElementById(e.slot.getSlotElementId()),g=el&&el.closest('.gut');if(g)g.style.visibility=e.isEmpty?'hidden':'visible'});
googletag.pubads().enableSingleRequest();googletag.enableServices();});</script>` : '';
const adBody = ads ? `<script>googletag.cmd.push(function(){${Object.keys(ads.units).map(id => `googletag.display(${JSON.stringify(id)});`).join('')}});addEventListener('hashchange',function(){googletag.cmd.push(function(){googletag.pubads().refresh()})});</script>` : '';
let withAds = html.replace('<!--ADS-HEAD-->', adHead).replace('<!--ADS-BODY-->', adBody);
if (ads) for (const id of Object.keys(ads.units)) withAds = withAds.replace(new RegExp(`(<div class="ad-box [^"]*)" id="${id}">[\\s\\S]*?</div>`), `$1 live" id="${id}"></div>`);
const page = withAds.replace('</title>', '</title>\n' + head)
  .replace(/<a href="#about">How trends are picked<\/a><a href="#about">Advertise with us<\/a><a href="#about">Grievance officer<\/a><a href="#about">Privacy<\/a>/,
    '<a href="/about.html">About and how trends are picked</a><a href="/contact.html">Advertise with us</a><a href="/grievance.html">Grievances</a><a href="/privacy.html">Privacy</a>')
  .replace(/<p class="note" id="about">[\s\S]*?<\/p>/, () => `<p class="note" id="about">© ${new Date().getFullYear()} ${esc(S.name)}, published by ${esc(S.publisher)}. Searches come from Google Trends India, and every headline links to the publisher that reported it. Fitness and skin tips are general reading, not medical advice. Pictures are representative stock photos from Unsplash, or free-licence photos from Wikimedia Commons credited on the photo.</p>`);
fs.mkdirSync('dist', { recursive: true });
fs.writeFileSync('dist/index.html', page);
// simple text pages: About, Contact, Privacy, Grievance officer (IT Rules 2021). Review with a lawyer before launch.
const shell = (t, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${t} | ${esc(S.name)}</title><link rel="canonical" href="${base}/${t.toLowerCase().split(' ')[0]}.html"><style>body{font:17px/1.6 system-ui,sans-serif;max-width:720px;margin:0 auto;padding:24px;color:#1a1f26;background:#fbfbf9}a{color:#1747c7}@media(prefers-color-scheme:dark){body{color:#e9edf1;background:#12161b}a{color:#8fb0ff}}</style></head><body><p><a href="/">← ${esc(S.name)} home</a></p><h1>${t}</h1>${body}</body></html>`;
const pages = {
  about: ['About', `<p>${esc(S.name)} is published by ${esc(S.publisher)}.</p><p>${esc(S.name)} shows what India is searching for through the day, with the headlines behind each search. We pick searches from Google Trends India and headlines from publishers' public RSS feeds, refreshed every 15 minutes. We publish headlines only; every headline links to the publisher that reported it.</p><p>Fitness and skin care items are general reading, not medical advice.</p><p>Pictures are representative stock photos from Unsplash, used under the Unsplash License. They are not photos of the events in the headlines. Where a headline names a well-known public figure, we may show a free-licence photo of that person from Wikimedia Commons, with the photographer and licence shown on the photo.</p><p>${esc(S.name)} is run by ${esc(S.publisher)}, ${esc(S.city)}.</p>`],
  contact: ['Contact', `<p>For advertising, partnerships or corrections, write to <a href="mailto:${esc(S.contactEmail)}">${esc(S.contactEmail)}</a>.</p>`],
  privacy: ['Privacy', `<p>${esc(S.name)} needs no account. Your browser remembers which headlines you have opened, on your device only. We use advertising partners who may set cookies to show and measure ads; their own privacy policies apply. Questions: <a href="mailto:${esc(S.contactEmail)}">${esc(S.contactEmail)}</a>.</p>`],
  grievance: ['Grievances', `<p>Under the Information Technology (Intermediary Guidelines and Digital Media Ethics Code) Rules, 2021, you can raise a complaint about content on ${esc(S.name)} by writing to us.</p><p>${S.grievanceOfficer ? `<b>Name:</b> ${esc(S.grievanceOfficer)}<br>` : ''}<b>Email:</b> <a href="mailto:${esc(S.contactEmail)}">${esc(S.contactEmail)}</a><br><b>Address:</b> ${esc(S.publisher)}, ${esc(S.city)}</p><p>We acknowledge complaints within 24 hours and resolve them within 15 days.</p>`]
};
for (const [f, [t, b]] of Object.entries(pages)) fs.writeFileSync(`dist/${f}.html`, shell(t, b));
fs.writeFileSync('dist/robots.txt', `User-agent: *\nAllow: /\nSitemap: ${base}/sitemap.xml\n`);
const today = new Date().toISOString().slice(0, 10);
fs.writeFileSync('dist/sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">` +
  ['', ...Object.keys(pages).map(f => f + '.html')].map(u => `<url><loc>${base}/${u}</loc><lastmod>${today}</lastmod></url>`).join('') + '</urlset>');
fs.writeFileSync('dist/ads.txt', (cfg.adsTxt || []).join('\n') + '\n');
const all = [...trends.flatMap(t => t[4].map(n => ({ t: n[0], u: n[2] }))), ...kept];
fs.writeFileSync('dist/rss.xml', `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${esc(cfg.site.name)}</title><link>${cfg.site.url}</link><description>${esc(cfg.site.tagline)}</description>` +
  all.slice(0, 50).map(x => `<item><title>${esc(x.t)}</title><link>${esc(x.u)}</link></item>`).join('') + '</channel></rss>');
console.log(`built ${trends.length} trends and ${kept.length} headlines from ${cfg.feeds.filter(f => okUrl(f.url)).length} feeds`);
