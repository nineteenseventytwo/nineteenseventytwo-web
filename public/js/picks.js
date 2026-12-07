// What goes in each section of the Gigs page.
//
// Every gig gets one shape before anything is chosen - { live, vibe, why,
// tags, by } - from the model's verdict when verdicts.json has one for it
// (events/src/judge.mjs), or estimated from the keyword rules when it does
// not. So a week the judge did not run, or the new listings it has not seen
// yet, fall back gracefully rather than switching the whole page to a
// different ranking.
//
// The page is for planning: "what can I see this week? next week?" So it is
// three windows of the calendar, each in date order:
//
//   This week  today to Sunday        picks, plus every venue at least once
//   Next week  Monday to Sunday       picks, plus every venue at least once
//   Upcoming   the two weeks after    picks only - things to look out for
//
// Weeks run Monday to Sunday in London, so the page always covers the
// current and the next week whichever day it is read.
//
// A pick is a live act that is a favourite or scores PICK_VIBE or more, at
// most PER_VENUE per venue per week - otherwise one venue with a matching
// house style (Vortex, where nearly every line-up has a saxophone) fills the
// week. Favourites are outside the cap. Then, in the two weekly sections,
// any venue with a live act that week and no pick gets its best one, however
// little the model knows about it, so every venue shows what is on.
// Shared by gigs.js and the tests.

export const PER_VENUE = 2;
export const PICK_VIBE = 6;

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

// ---- calendar, on YYYY-MM-DD strings (the listings' own format) ----

/** Today's date in London as YYYY-MM-DD. */
export function londonToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(now);
}

export function addDays(ymd, n) {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The Monday on or before ymd. */
export function mondayOf(ymd) {
  const dow = new Date(`${ymd}T12:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(ymd, -((dow + 6) % 7));
}

const byDate = (a, b) => a.date.localeCompare(b.date) || (a.time ?? '').localeCompare(b.time ?? '');
const byMerit = (a, b) => isFavourite(b) - isFavourite(a) || b.judged.vibe - a.judged.vibe || byDate(a, b);

/** Picks (pick: true) and, if coverVenues, each other venue's best act (pick: false); date order. */
function choose(events, { coverVenues, perVenue }) {
  const ranked = [...events].sort(byMerit);
  const chosen = [];
  const used = new Map(); // venue -> picks counted against the cap
  for (const e of ranked) {
    const venue = e.venue || '(unknown)';
    const n = used.get(venue) ?? 0;
    if (isFavourite(e)) {
      chosen.push({ ...e, pick: true });
      used.set(venue, n); // marks the venue covered without using a slot
    } else if (e.judged.vibe >= PICK_VIBE && n < perVenue) {
      chosen.push({ ...e, pick: true });
      used.set(venue, n + 1);
    }
  }
  if (coverVenues) {
    // Still in merit order, so the first one seen is the venue's best.
    for (const e of ranked) {
      const venue = e.venue || '(unknown)';
      if (!used.has(venue)) {
        chosen.push({ ...e, pick: false });
        used.set(venue, 0);
      }
    }
  }
  return chosen.sort(byDate);
}

/**
 * The page's three sections. Each is { from, to, gigs } with `to` inclusive;
 * gigs are live acts with `judged` and `pick` attached, in date order.
 * `quiet` lists venues with nothing live this week or next.
 */
export function weekSections(events, verdicts = null, { today = londonToday(), perVenue = PER_VENUE } = {}) {
  const live = judge(events, verdicts).filter((e) => e.judged.live);
  const monday = mondayOf(today);
  const windows = {
    thisWeek: { from: today, to: addDays(monday, 6) },
    nextWeek: { from: addDays(monday, 7), to: addDays(monday, 13) },
    upcoming: { from: addDays(monday, 14), to: addDays(monday, 27) },
  };
  const within = ({ from, to }) => live.filter((e) => e.date >= from && e.date <= to);

  const sections = {};
  for (const [name, w] of Object.entries(windows)) {
    sections[name] = { ...w, gigs: choose(within(w), { coverVenues: name !== 'upcoming', perVenue }) };
  }

  const covered = new Set([...sections.thisWeek.gigs, ...sections.nextWeek.gigs].map((e) => e.venue));
  sections.quiet = [...new Set(events.map((e) => e.venue).filter(Boolean))]
    .filter((v) => !covered.has(v))
    .sort((a, b) => a.localeCompare(b));
  return sections;
}
