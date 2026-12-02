// Which gigs become Picks, and which one per venue is Noteworthy.
//
// Every gig gets one shape before anything is chosen - { live, vibe, why,
// by } - from the model's verdict when verdicts.json has one for it
// (events/src/judge.mjs), or estimated from the keyword rules when it does
// not. So a week the judge did not run, or the new listings it has not seen
// yet, fall back gracefully rather than switching the whole page to a
// different ranking.
//
// Picks: live acts only, best first (favourites, then vibe, then soonest), at
// most MAX_PICKS, at most PER_VENUE from any one venue - otherwise one venue
// with a matching house style (Vortex, where nearly every line-up has a
// saxophone) fills the list. Favourites are outside the per-venue cap: they
// neither need a slot nor use one. Shared by gigs.js and the tests.
//
// Noteworthy: for each venue, the one live act closest to my taste that did
// not make Picks - so every venue I follow says what is worth a look there,
// even in a week with nothing squarely my sound. Venues A-Z.

export const MAX_PICKS = 10;
export const PER_VENUE = 2;
export const PICK_VIBE = 6;
export const NOTEWORTHY_VIBE = 1;

const isFavourite = (e) => (e.reasons ?? []).some((r) => r.startsWith('favourite'));

// Rules scores run 0-10ish (a favourite is 10, a genre 1-3). Capped below the
// model's top marks, so a gig the model rates 9 outranks a keyword hit.
// Older events.json files have no `format`; treat those as bands.
function fromRules(e) {
  return {
    live: e.format !== 'dj',
    vibe: isFavourite(e) ? 10 : Math.min(8, e.score * 2),
    why: '',
    tags: [],
    by: 'rules',
  };
}

function fromVerdict(v) {
  return { live: v.live_band, vibe: v.vibe, why: v.why ?? '', tags: v.tags ?? [], by: 'llama' };
}

/** Each event with its judgement attached as `judged`. */
export function judge(events, verdicts = null) {
  return events.map((e) => {
    const v = verdicts?.[e.id];
    return { ...e, judged: v ? fromVerdict(v) : fromRules(e) };
  });
}

export function choosePicks(events, verdicts = null, { max = MAX_PICKS, perVenue = PER_VENUE } = {}) {
  const ranked = judge(events, verdicts)
    .filter((e) => e.judged.live)
    .sort(
      (a, b) =>
        isFavourite(b) - isFavourite(a) ||
        b.judged.vibe - a.judged.vibe ||
        a.date.localeCompare(b.date) ||
        (a.time ?? '').localeCompare(b.time ?? ''),
    );

  const picks = [];
  const best = new Map(); // venue -> its best live act that is not a pick
  const perVenueCount = new Map();
  for (const e of ranked) {
    const venue = e.venue || '(unknown)';
    const used = perVenueCount.get(venue) ?? 0;
    const fav = isFavourite(e);
    if (picks.length < max && (fav || (e.judged.vibe >= PICK_VIBE && used < perVenue))) {
      picks.push(e);
      if (!fav) perVenueCount.set(venue, used + 1);
    } else if (!best.has(venue) && e.judged.vibe >= NOTEWORTHY_VIBE) {
      // Still in ranked order, so the first one seen is the venue's closest.
      best.set(venue, e);
    }
  }

  const noteworthy = [...best.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([venue, event]) => ({ venue, event }));
  return { picks, noteworthy };
}
