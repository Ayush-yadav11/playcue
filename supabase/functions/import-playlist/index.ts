// Import a Spotify or Apple Music playlist into Songless.
// A browser cannot read either site cross-origin, so the page is fetched here.
// Both sites ship the track list as JSON inside the page, so no scraping of
// rendered markup is needed: Spotify's embed page carries trackList in
// __NEXT_DATA__, and Apple's playlist page carries items in
// serialized-server-data.

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';
const MAX_TRACKS = 120;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const scriptJson = (html: string, id: string) => {
  const re = new RegExp('<script[^>]*id="' + id + '"[^>]*>([\\s\\S]*?)<\\/script>');
  const m = html.match(re);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
};

const walk = (node: any, hit: (o: any) => boolean, out: any[] = []) => {
  if (!node) return out;
  if (Array.isArray(node)) { for (const v of node) walk(v, hit, out); return out; }
  if (typeof node === 'object') {
    if (hit(node)) out.push(node);
    for (const k in node) walk(node[k], hit, out);
  }
  return out;
};

type Pair = { title: string; artist: string; explicit?: boolean };

const clean = (s: string) => String(s || '').replace(/\s+/g, ' ').trim();

function spotifyPairs(html: string): Pair[] {
  const data = scriptJson(html, '__NEXT_DATA__');
  if (!data) return [];
  const list = walk(data, (o) => Array.isArray(o.trackList))
    .map((o) => o.trackList)[0] || [];
  return list.map((t: any) => ({
    title: clean(t.title || t.name),
    artist: clean(String(t.subtitle || '').split(',')[0]),
    explicit: !!t.isExplicit,
  }));
}

function applePairs(html: string): Pair[] {
  const data = scriptJson(html, 'serialized-server-data');
  if (!data) return [];
  const items = walk(data, (o) => typeof o.title === 'string' && typeof o.artistName === 'string');
  return items.map((t: any) => ({ title: clean(t.title), artist: clean(t.artistName) }));
}

const slugify = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'playlist';

async function lookup(pair: Pair) {
  const term = encodeURIComponent(pair.artist + ' ' + pair.title);
  const url = 'https://itunes.apple.com/search?term=' + term + '&entity=song&media=music&limit=5';
  const res = await fetch(url, { headers: { 'User-Agent': 'songless/1.0' } });
  if (!res.ok) return null;
  const data = await res.json();
  const rows: any[] = data.results || [];
  const wantT = pair.title.toLowerCase();
  const wantA = pair.artist.toLowerCase();
  let best: any = null;
  let bestScore = 0;
  for (const r of rows) {
    if (!r.previewUrl) continue;
    const t = String(r.trackName || '').toLowerCase();
    const a = String(r.artistName || '').toLowerCase();
    let score = 0;
    if (t === wantT) score += 6; else if (t.includes(wantT) || wantT.includes(t)) score += 3;
    if (a === wantA) score += 4; else if (a.includes(wantA) || wantA.includes(a)) score += 4;
    if (score > bestScore) { bestScore = score; best = r; }
  }
  if (!best || bestScore < 5) return null;
  const r = best;
  return {
    id: 'it' + r.trackId,
    title: clean(r.trackName),
    artist: clean(r.artistName),
    artist_key: clean(String(r.artistName || '').split(',')[0]),
    year: Number(String(r.releaseDate || '0').slice(0, 4)) || 0,
    genre: String(r.primaryGenreName || 'other').toLowerCase().replace(/\s+/g, ''),
    popularity: 50,
    artwork: String(r.artworkUrl100 || '').replace('100x100bb', '300x300bb'),
    preview: r.previewUrl,
    explicit: r.trackExplicitness === 'explicit',
    explicit_source: 'itunes',
  };
}

async function resolveAll(list: Pair[]) {
  const out: any[] = [];
  const seen = new Set<string>();
  let i = 0;
  const worker = async () => {
    while (i < list.length) {
      const pair = list[i++];
      const song = await lookup(pair).catch(() => null);
      if (song && !seen.has(song.id)) { seen.add(song.id); out.push(song); }
      await new Promise((r) => setTimeout(r, 80));
    }
  };
  await Promise.all(Array.from({ length: 6 }, () => worker()));
  return out;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const body = await req.json().catch(() => ({}));
    const link = String(body.url || '').trim();
    const spotify = link.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?playlist\/([A-Za-z0-9]+)/);
    const apple = link.match(/music\.apple\.com\/[a-z-]*\/?playlist\/[^/]*\/(pl\.[A-Za-z0-9]+)/);
    if (!spotify && !apple) return json({ error: 'Paste a Spotify or Apple Music playlist link.' }, 400);

    let page: Response;
    if (spotify) {
      page = await fetch('https://open.spotify.com/embed/playlist/' + spotify[1], { headers: { 'User-Agent': UA } });
    } else {
      page = await fetch(link, { headers: { 'User-Agent': UA, 'Accept-Language': 'en' } });
    }
    if (!page.ok) return json({ error: 'That link did not open (' + page.status + ').' }, 400);
    const html = await page.text();

    let name = '';
    const titleTag = html.match(/<title[^>]*>([^<]+)<\/title>/i);
    if (titleTag) name = clean(titleTag[1].replace(/\s*[|·-]\s*(Spotify|Apple Music).*$/i, ''));
    // Apple's title tag carries a left-to-right mark and a " - Playlist" tail
    name = name.replace(/[\u200e\u200f\u202a-\u202e]/g, '').replace(/\s*-\s*playlist\s*$/i, '').trim();
    if (!name || name.length > 80) name = 'Imported playlist';

    const pairs = (spotify ? spotifyPairs(html) : applePairs(html))
      .filter((p) => p.title && p.artist)
      .slice(0, MAX_TRACKS);
    if (!pairs.length) return json({ error: 'Could not read any tracks from that link. It may be private.' }, 400);

    const songs = await resolveAll(pairs);
    if (songs.length < 5) {
      return json({ error: 'Only ' + songs.length + ' of ' + pairs.length + ' tracks had a preview, not enough for a round.' }, 400);
    }

    const slug = slugify(name) + '-' + Math.random().toString(36).slice(2, 6);
    const row = { slug, name, source: spotify ? 'spotify' : 'apple', source_url: link, songs };
    const url = Deno.env.get('SUPABASE_URL')!;
    const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const saved = await fetch(url + '/rest/v1/playlists', {
      method: 'POST',
      headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify(row),
    });
    if (!saved.ok) {
      const text = await saved.text();
      return json({ error: 'Imported ' + songs.length + ' tracks but could not save them: ' + text.slice(0, 120) }, 500);
    }
    return json({ slug, name, kept: songs.length, found: pairs.length, total: pairs.length });
  } catch (err) {
    return json({ error: 'Import failed: ' + String(err).slice(0, 160) }, 500);
  }
});
