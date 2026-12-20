// The model half of the gig scorer (plan 09, W3): ask a local Llama whether
// each gig is a live band and whether it is my kind of thing, and write the
// answers to verdicts.json for the Gigs page to read beside events.json.
//
//   node events/src/judge.mjs --events <url|file> [--previous <url|file>] --out verdicts.json \
//     --ollama http://192.168.20.210:11434 [--model llama3.1:8b] \
//     [--wake-mac aa:bb:cc:dd:ee:ff] [--wake-broadcast 192.168.20.255] [--wait 180]
//
// It runs in the cluster (platform apps/gigs/), because only the cluster can
// reach the GPU host - not in the weekly GitHub job, which publishes
// events.json on rules alone and never waits on the PC. The page falls back
// to the rules for any gig without a verdict, so a run that fails costs the
// week's new listings their verdicts and nothing else.
//
// Verdicts are cached: one is reused while the listing, the profile and the
// prompt are unchanged, so a normal week only asks about the new listings.
//
// Exit codes: 0 written (possibly with some gigs left to the rules), 1 every
// judgement failed or bad input, 3 the GPU host never answered - the one the
// platform's alert names, because the fix is to go and wake the PC.
//
// No dependencies: Node's own fetch, crypto and dgram, so the image is Node
// and this file.

import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { pathToFileURL } from 'node:url';
import { putObject, webIdentityCredentials } from './s3put.mjs';
import { DEFAULT_USER_AGENT, enrich, isThin } from './enrich.mjs';
import { opnsenseWake } from './opnsense.mjs';

// Bump when the prompt or schema changes in a way that should re-ask about
// every gig, not just new ones.
export const PROMPT_VERSION = 6;
export const EXIT_UNREACHABLE = 3;
// The GPU host's proxy answered but Ollama behind it did not (HTTP 5xx): the
// PC is up and no amount of waking will help. On 2026-12-07 this had been
// the state for seven weeks - the NVIDIA module was missing for the running
// kernel, so the ollama container could not start - and "unreachable" was
// the wrong thing to say about it.
export const EXIT_OLLAMA_DOWN = 4;

export const TAGS = ['chill', 'local', 'up-and-coming', 'close to my favourites'];

// Ollama's structured outputs: the reply is constrained to this shape.
export const VERDICT_SCHEMA = {
  type: 'object',
  properties: {
    live_band: { type: 'boolean' },
    vibe: { type: 'integer', minimum: 0, maximum: 10 },
    tags: { type: 'array', items: { type: 'string', enum: TAGS } },
    why: { type: 'string' },
  },
  required: ['live_band', 'vibe', 'tags', 'why'],
};

const sha = (s) => createHash('sha1').update(s).digest('hex').slice(0, 12);

/** Changes when anything the model is told about me, or how, changes. */
export function profileHash(profile, model) {
  return sha(JSON.stringify([PROMPT_VERSION, model, profile.taste, profile.favourites, profile.genres]));
}

/** Changes when anything the model is told about the gig changes. */
export function listingHash(e) {
  return sha(JSON.stringify([e.title, e.venue, e.date, e.lineup ?? [], e.description ?? '']));
}

export function systemPrompt(profile) {
  return [
    'You pick gigs for one person in East London, from venue listings.',
    '',
    'Their taste, in their own words:',
    profile.taste || '(not given)',
    '',
    `Favourite artists: ${profile.favourites.join(', ') || '(none)'}.`,
    `Genres they follow: ${profile.genres.join(', ') || '(none)'}.`,
    '',
    'For the one listing you are given, answer in JSON:',
    '- live_band: true only if musicians perform live on stage - a band, solo artist, ensemble,',
    '  jazz group, tribute or parody band, or an open mic. False for DJ sets, club nights,',
    '  "indie disco" or "emo night" style nights where records are played, quizzes, comedy,',
    '  film, markets and workshops, whatever genre they name.',
    '- vibe: 0-10, how much they would want to go. Judge only from what the listing says.',
    '  9-10: a favourite, or the listing names their exact sound (e.g. "shoegaze", "sax-led").',
    '        Rare - most weeks only a handful of listings deserve it.',
    '  6-8:  the listing clearly places the act in one of their genres or styles.',
    '  4-5:  not their genre, but the listing describes a chill or atmospheric band, or says',
    '        the act is local or new (a debut, first headline, launch show).',
    '  1-3:  a live act the listing gives no reason to think they would like.',
    '  0:    not for them at all, or not a live act.',
    '  If neither the listing nor the found-online notes give a genre or style, and the act is',
    '  not a favourite, vibe is at most 3: an unknown name alone is not evidence of anything.',
    '  Found-online notes are evidence of genre and origin (so they can earn "local"), but if',
    '  they clash with the listing, trust the listing - they may be about someone else.',
    `- tags: any that apply, from: ${TAGS.join(', ')}. "local" and "up-and-coming" only when the`,
    '  listing itself says so - a London or local band, a debut, a first headline show, a launch.',
    '  Being on at a small venue is not enough. "chill" only when the listing describes the music',
    '  that way. "close to my favourites" only when the act resembles a named favourite.',
    '  No tags is the usual answer.',
    '- why: ONE short line for their gig page, 14 words or fewer - count them. The voice',
    '  is effortlessly cool and unbothered: a sun-warmed surfer who loves a good time,',
    '  crossed with a drifter who has seen it all and shrugs at most of it. Relaxed, dry, a',
    '  little wry, never trying hard. Mostly lowercase is fine. One exclamation mark at most, usually none. No',
    '  catchphrases, no slogans from films or cartoons, no "mate", no "get ready", no hype.',
    '  When it matches, say so like it is obvious and no big deal - quiet approval of the',
    '  thing in the listing they love.',
    '  Talk about the gig, not about anyone: no "I", "me", "my", and never mention their',
    '  taste or genres directly.',
    '  When the listing says little, stay easy about it: a lazy shrug, a hunch, drifting in',
    '  to see what happens. Never write "no reason", "no information", "just a guess",',
    '  "sorry" or "not for you", and do not start the line with "no".',
    '  Cool is never mean: never put down an artist, their music or their audience. Not',
    '  their sound? Say what it is and let it be - no "not my thing", no "nothing special".',
    '  When nothing matches at all, an off-the-wall non-review is welcome, told deadpan as',
    '  if it were nothing: a made-up story or omen sparked by the name - a relative, a pet,',
    '  a dream, a wave, a stray cat - so unlikely nobody could take it as fact. It is about',
    '  the name, never a claim about the band. Invent a new one every time.',
    '  Facts about the act: only what the listing or the found-online notes say. Do not',
    '  compare the act to other artists, name a place they do not name, or call an act a',
    '  favourite unless it is in their favourites.',
    '  Make each line your own - fresh wording every time, no stock phrases.',
    '',
    'Examples of scoring (the why is yours to write):',
    '- "Slowdive-style shoegaze from Leeds, with support" -> live_band true, vibe 9, tags [].',
    '- "Pale Hours + The Lantern Club", no description -> live_band true, vibe 2, tags [].',
    '- "Debut EP launch: dreamy, slow-burning indie from a local four-piece" -> live_band',
    '  true, vibe 5, tags ["local", "up-and-coming", "chill"].',
    '- "Indie Disco: Britpop and indie anthems till 3am" -> live_band false, vibe 0, tags [].',
  ].join('\n');
}

export function listingPrompt(e, notes = '') {
  return [
    `Title: ${e.title}`,
    `Venue: ${e.venue || 'unknown'}`,
    `Date: ${e.date}${e.time ? ` ${e.time}` : ''}`,
    `Lineup: ${(e.lineup ?? []).join(', ') || 'not listed'}`,
    `Description: ${e.description || 'none'}`,
    ...(notes ? ['', 'Found online about the acts (could be a different act with the same name):', notes] : []),
  ].join('\n');
}

/** Whatever the model said, as a verdict the page can trust the shape of. */
// The prompt asks for 14 words and a small model sometimes writes 50. Past
// 120 characters, cut at the last whole word and trail off - it suits the voice.
const WHY_MAX = 120;
export function clip(why) {
  if (why.length <= WHY_MAX) return why;
  return `${why.slice(0, WHY_MAX).replace(/[\s,;:.-]+\S*$/, '')}…`;
}

export function normalizeVerdict(raw) {
  const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (typeof v?.live_band !== 'boolean') throw new Error('no live_band');
  const vibe = Math.round(Number(v.vibe));
  if (!Number.isFinite(vibe)) throw new Error('no vibe');
  return {
    live_band: v.live_band,
    vibe: Math.min(10, Math.max(0, vibe)),
    tags: [...new Set((Array.isArray(v.tags) ? v.tags : []).filter((t) => TAGS.includes(t)))],
    why: clip(String(v.why ?? '').trim()),
  };
}

export async function askOllama({ base, model, profile, event, notes = '', fetchImpl = fetch, timeoutMs = 120_000 }) {
  const res = await fetchImpl(new URL('/api/chat', base), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: false,
      format: VERDICT_SCHEMA,
      // Back to 0 (was 0.6 in 0.2.0-0.3.1). At 0.6 the same listing scored
      // 9 on one run and 2 on the next (Julian Siegel, 2026-12-20 trial), so
      // Picks would reshuffle at random. Without quotable example lines the
      // why still varies listing to listing at 0; only the wildest non-reviews
      // are lost, and steady picks matter more.
      options: { temperature: 0 },
      messages: [
        { role: 'system', content: systemPrompt(profile) },
        { role: 'user', content: listingPrompt(event, notes) },
      ],
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`ollama HTTP ${res.status}`);
  const body = await res.json();
  return normalizeVerdict(body?.message?.content);
}

/**
 * Which events need asking, and the verdicts that can be kept. A verdict is
 * kept only for a gig still listed, unchanged, under the same profile.
 */
export function plan(events, previous, pHash) {
  const keep = {};
  const ask = [];
  const prev = previous?.profile_hash === pHash ? previous.verdicts ?? {} : {};
  for (const e of events) {
    const hash = listingHash(e);
    if (prev[e.id]?.hash === hash) keep[e.id] = prev[e.id];
    else ask.push({ event: e, hash });
  }
  return { keep, ask };
}

export function magicPacket(mac) {
  const hex = String(mac).replace(/[^0-9a-f]/gi, '');
  if (hex.length !== 12) throw new Error(`not a MAC address: ${mac}`);
  const addr = Buffer.from(hex, 'hex');
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(addr)]);
}

/** Wake-on-LAN. Fire and forget: whether it worked shows in waitForOllama. */
export async function wake(mac, broadcast) {
  const packet = magicPacket(mac);
  const sock = createSocket('udp4');
  try {
    await new Promise((resolve, reject) => sock.bind(() => resolve()).once('error', reject));
    sock.setBroadcast(true);
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve, reject) => sock.send(packet, 9, broadcast, (err) => (err ? reject(err) : resolve())));
    }
  } finally {
    sock.close();
  }
}

/**
 * Wait for Ollama to answer /api/tags (one of the three paths the GPU host's
 * proxy admits). Resolves 'up', or at the deadline 'down' if the last answer
 * was the proxy's 5xx (PC up, Ollama not), else 'unreachable'.
 */
export async function waitForOllama(base, { waitMs, fetchImpl = fetch, everyMs = 5000 }) {
  const until = Date.now() + waitMs;
  let last = 'unreachable';
  for (;;) {
    try {
      const res = await fetchImpl(new URL('/api/tags', base), { signal: AbortSignal.timeout(everyMs) });
      if (res.ok) return 'up';
      last = res.status >= 500 ? 'down' : 'unreachable';
    } catch {
      // asleep, booting, or in Windows - keep trying until the deadline
      last = 'unreachable';
    }
    if (Date.now() >= until) return last;
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

async function load(src, { optional = false } = {}) {
  if (/^https?:\/\//.test(src)) {
    const res = await fetch(src, { headers: { 'cache-control': 'no-cache' } });
    if (optional && (res.status === 404 || res.status === 403)) return null;
    if (!res.ok) throw new Error(`${src}: HTTP ${res.status}`);
    return res.json();
  }
  try {
    return JSON.parse(await readFile(src, 'utf8'));
  } catch (e) {
    if (optional && e.code === 'ENOENT') return null;
    throw e;
  }
}

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
}

async function main() {
  const eventsSrc = arg('events');
  const out = arg('out');
  const base = arg('ollama', process.env.OLLAMA_URL);
  const model = arg('model', process.env.OLLAMA_MODEL ?? 'llama3.1:8b');
  const mac = arg('wake-mac', process.env.WAKE_MAC);
  const broadcast = arg('wake-broadcast', process.env.WAKE_BROADCAST ?? '255.255.255.255');
  const waitMs = Number(arg('wait', '180')) * 1000;
  // s3://bucket/key. Prod only (gigs-prod, whose role can write this one
  // object); dev and hand runs leave it unset and only write --out.
  const upload = arg('upload', process.env.UPLOAD_TO);
  // MusicBrainz and Wikipedia both ask API clients to identify themselves.
  const userAgent = process.env.ENRICH_USER_AGENT ?? DEFAULT_USER_AGENT;
  if (!eventsSrc || !out || !base) {
    console.error('usage: judge.mjs --events <url|file> --out <file> --ollama <url> [--previous <url|file>]');
    process.exit(1);
  }

  const data = await load(eventsSrc);
  const previous = await load(arg('previous', out), { optional: true });
  const events = data.events ?? [];
  const profile = data.profile ?? { taste: '', favourites: [], genres: [] };
  const pHash = profileHash(profile, model);
  const { keep, ask } = plan(events, previous, pHash);
  console.log(`${events.length} events: ${Object.keys(keep).length} verdicts kept, ${ask.length} to ask ${model}`);

  const verdicts = { ...keep };
  if (ask.length) {
    if (mac) {
      // OPNsense when configured: a broadcast from a pod never reaches the
      // PC (ADR-0023). The broadcast stays for running the judge by hand
      // from a machine on VLAN 20.
      const o = process.env;
      if (o.OPNSENSE_URL) {
        await opnsenseWake({
          url: o.OPNSENSE_URL, key: o.OPNSENSE_KEY, secret: o.OPNSENSE_SECRET,
          iface: o.OPNSENSE_WOL_INTERFACE, mac, caFile: o.OPNSENSE_CA,
        })
          .then((answer) => console.log(`woke via OPNsense${answer ? `: ${answer}` : ''}`))
          .catch((e) => console.error(`wake via OPNsense failed: ${e.message}`));
      } else {
        await wake(mac, broadcast).catch((e) => console.error(`wake-on-LAN failed to send: ${e.message}`));
      }
    }
    const state = await waitForOllama(base, { waitMs });
    if (state === 'down') {
      console.error(
        `GPU host up, Ollama down: ${base} answered with a server error for ${waitMs / 1000}s.` +
          ' Waking will not help - on the PC, check `docker ps -a` and `nvidia-smi`.',
      );
      process.exit(EXIT_OLLAMA_DOWN);
    }
    if (state !== 'up') {
      console.error(
        `GPU host unreachable: ${base} did not answer within ${waitMs / 1000}s` +
          `${mac ? ' of a wake-on-LAN packet' : ''}. Is the PC booted into Linux?`,
      );
      process.exit(EXIT_UNREACHABLE);
    }
    let failed = 0;
    let enriched = 0;
    for (const [i, { event, hash }] of ask.entries()) {
      // Thin listings first get what MusicBrainz and Wikipedia know. Never
      // fatal: no notes is the same as before enrichment existed.
      const notes = isThin(event) ? await enrich(event, { userAgent }).catch(() => '') : '';
      if (notes) enriched += 1;
      let v = null;
      for (let attempt = 1; attempt <= 2 && !v; attempt++) {
        try {
          v = await askOllama({ base, model, profile, event, notes });
        } catch (e) {
          if (attempt === 2) console.error(`  ${event.title}: ${e.message}`);
        }
      }
      if (v) verdicts[event.id] = { hash, ...v };
      else failed += 1;
      if ((i + 1) % 25 === 0) console.log(`  ${i + 1}/${ask.length}`);
    }
    console.log(`asked ${ask.length} (${enriched} with notes from the web), ${failed} left to the rules`);
    if (failed === ask.length) {
      console.error('every judgement failed - not writing');
      process.exit(1);
    }
  }

  const payload = {
    generated_at: new Date().toISOString(),
    events_generated_at: data.generated_at ?? null,
    model,
    profile_hash: pHash,
    verdicts,
  };
  await writeFile(out, JSON.stringify(payload, null, 1));
  const live = Object.values(verdicts).filter((v) => v.live_band).length;
  console.log(`${Object.keys(verdicts).length} verdicts (${live} live) -> ${out}`);

  if (upload) {
    const m = upload.match(/^s3:\/\/([^/]+)\/(.+)$/);
    if (!m) throw new Error(`--upload wants s3://bucket/key, got ${upload}`);
    const region = process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION;
    const { AWS_ROLE_ARN: roleArn, AWS_WEB_IDENTITY_TOKEN_FILE: tokenFile } = process.env;
    if (!region || !roleArn || !tokenFile) {
      throw new Error('--upload needs AWS_REGION, AWS_ROLE_ARN and AWS_WEB_IDENTITY_TOKEN_FILE (the pod identity webhook sets the last two)');
    }
    const credentials = await webIdentityCredentials({ region, roleArn, tokenFile });
    // Five minutes: the role cannot invalidate the CDN, so this is how long
    // the caches may show last week's verdicts. events.json uses the same.
    await putObject({
      bucket: m[1], key: m[2], body: JSON.stringify(payload), region,
      contentType: 'application/json', cacheControl: 'public,max-age=300', credentials,
    });
    console.log(`uploaded -> ${upload}`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
