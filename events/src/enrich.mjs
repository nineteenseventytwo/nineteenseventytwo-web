// What the web knows about an act whose listing says almost nothing.
//
// Most venue listings are a name and a ticket link: on 2026-12-15, 214 of
// 272 had under 160 characters of description, and the model can only say
// "who knows!" about those. Before asking about a thin listing, the judge
// looks each act up:
//
//   MusicBrainz  genre tags, where they are from, band or person
//   Wikipedia    the first lines of their article
//
// Both are free and keyless. Both are searched by name, and a band name is
// often someone else's too, so a hit counts only when it is the same name
// and clearly a musician - and the prompt still calls it "found online, may
// be a different act". A miss, a timeout or an error is just no notes:
// enrichment can make a verdict better, never make the run fail.

export const THIN_CHARS = 160;
// Both services ask API clients to say who they are and how to reach them;
// Wikimedia rate-limits anonymous ones hard (HTTP 429 on 2026-12-15). Set
// ENRICH_USER_AGENT to "name/version (contact URL or email)" where it runs.
export const DEFAULT_USER_AGENT = 'gig-judge/0.3';
const MAX_ACTS = 3;
const MB_GAP_MS = 1100; // MusicBrainz asks for at most one request a second
const MUSIC = /\b(band|musician|singer|rapper|songwriter|group|duo|trio|quartet|quintet|ensemble|choir|DJ|producer|composer|saxophonist|guitarist|pianist|drummer|bassist|vocalist|album|EP)\b/i;

export const isThin = (e) => (e.description ?? '').trim().length < THIN_CHARS;

const norm = (s) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/^the\s+/, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** The acts worth looking up: the lineup, minus "special guests" and friends. */
export function actNames(e) {
  const names = (e.lineup?.length ? e.lineup : [e.title])
    .map((n) => String(n).replace(/\(.*?\)/g, '').replace(/\b(special guests?|support|tbc|tba)\b/gi, '').trim())
    .filter((n) => n.length >= 2 && n.length <= 60);
  return [...new Set(names)].slice(0, MAX_ACTS);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One request a second per service, as both ask of API clients.
function pacer(gapMs) {
  let last = 0;
  return async () => {
    const wait = last + gapMs - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
  };
}
const mbThrottle = pacer(MB_GAP_MS);
const wikiThrottle = pacer(MB_GAP_MS);

// Both services answer "slow down" with 503 (MusicBrainz) or 429
// (Wikimedia); one patient retry, then give up on this act.
async function getJson(url, { fetchImpl, userAgent, throttle }) {
  for (let attempt = 1; ; attempt++) {
    await throttle();
    const res = await fetchImpl(url, { headers: { 'user-agent': userAgent, accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
    if (res.ok) return res.json();
    if (attempt === 1 && (res.status === 429 || res.status === 503)) {
      await sleep(3000);
      continue;
    }
    throw new Error(`${new URL(url).host} HTTP ${res.status}`);
  }
}

/** { area, type, disambiguation, tags } for an exact-name artist, or null. */
export async function musicBrainz(name, { fetchImpl = fetch, userAgent, throttle = mbThrottle } = {}) {
  const q = new URLSearchParams({ query: `artist:"${name.replace(/"/g, '')}"`, fmt: 'json', limit: '3' });
  const body = await getJson(`https://musicbrainz.org/ws/2/artist/?${q}`, { fetchImpl, userAgent, throttle });
  const hit = (body.artists ?? []).find((a) => a.score >= 95 && norm(a.name) === norm(name));
  if (!hit) return null;
  const tags = (hit.tags ?? []).sort((a, b) => b.count - a.count).slice(0, 6).map((t) => t.name);
  const area = hit['begin-area']?.name ?? hit.area?.name ?? null;
  if (!tags.length && !hit.disambiguation && !area) return null;
  return { area, type: hit.type ?? null, disambiguation: hit.disambiguation ?? null, tags };
}

/** The first sentences of the act's Wikipedia article, or null. */
export async function wikipedia(name, { fetchImpl = fetch, userAgent, throttle = wikiThrottle } = {}) {
  const q = new URLSearchParams({
    action: 'query', list: 'search', srsearch: `"${name.replace(/"/g, '')}" music`, srlimit: '3', format: 'json',
  });
  const found = await getJson(`https://en.wikipedia.org/w/api.php?${q}`, { fetchImpl, userAgent, throttle });
  // Same name, allowing Wikipedia's "(band)" / "(musician)" suffixes.
  const title = (found.query?.search ?? []).map((r) => r.title).find((t) => norm(t.replace(/\s*\(.*\)$/, '')) === norm(name));
  if (!title) return null;
  const page = await getJson(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`, { fetchImpl, userAgent, throttle });
  const text = String(page.extract ?? '');
  if (page.type === 'disambiguation' || !MUSIC.test(text)) return null;
  return text.length > 300 ? `${text.slice(0, 300).replace(/\s+\S*$/, '')}…` : text;
}

async function lookup(name, { fetchImpl, userAgent, throttle }) {
  const [mb, wiki] = await Promise.all([
    musicBrainz(name, { fetchImpl, userAgent, throttle }).catch(() => null),
    wikipedia(name, { fetchImpl, userAgent, throttle }).catch(() => null),
  ]);
  const bits = [];
  if (mb?.tags.length) bits.push(`tagged ${mb.tags.join(', ')}`);
  if (mb?.area) bits.push(`from ${mb.area}`);
  if (mb?.disambiguation) bits.push(mb.disambiguation);
  if (wiki) bits.push(`Wikipedia: ${wiki}`);
  return bits.length ? `- ${name}: ${bits.join('; ')}` : null;
}

/**
 * Notes for the prompt about each act, one line each; '' when nothing was
 * found. A name like "Ben Watt and Tracey Thorn" that finds nothing whole is
 * tried as its parts - but whole first, because "Sly & The Family Drone" is
 * one band.
 */
export async function enrich(e, { fetchImpl = fetch, userAgent = DEFAULT_USER_AGENT, throttle } = {}) {
  const lines = [];
  for (const name of actNames(e)) {
    const whole = await lookup(name, { fetchImpl, userAgent, throttle });
    if (whole) {
      lines.push(whole);
      continue;
    }
    const parts = name.split(/\s+(?:&|and|\+|x)\s+/i).filter((p) => p.length >= 2);
    if (parts.length > 1) {
      for (const part of parts.slice(0, 2)) {
        const line = await lookup(part, { fetchImpl, userAgent, throttle });
        if (line) lines.push(line);
      }
    }
  }
  return lines.join('\n');
}
