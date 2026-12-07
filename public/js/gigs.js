// Renders "Coming up" on /events/ from /events.json (written weekly by the
// gig job) and /verdicts.json (the model's verdicts, written by the cluster
// job after it - optional: without it every gig falls back to the rules). Plain DOM: every value from the file is set with textContent and
// links are http(s) only - the data comes from scraped venue pages, so none
// of it is ever treated as HTML. No inline styles (CSP): classes only.

import { judge, PICK_VIBE, weekSections } from './picks.js';

const STALE_DAYS = 9; // weekly job, plus a little slack

const root = document.getElementById('gigs');
const status = document.getElementById('gigs-status');

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function safeUrl(url) {
  try {
    const u = new URL(url, location.href);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

function fmtDate(ymd) {
  return new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-GB', {
    weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC',
  });
}

function fmtDay(ymd) {
  return new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-GB', {
    weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC',
  });
}

function fmtRange(from, to) {
  const opts = { day: 'numeric', month: 'short', timeZone: 'UTC' };
  const f = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', opts);
  return `${f(from)} - ${f(to)}`;
}

function daysAgo(iso) {
  return Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
}

function gigItem(e, { detailed, showVenue = true }) {
  const j = e.judged;
  const li = el('li', 'gig' + (j && j.live && j.vibe >= PICK_VIBE ? ' gig--pick' : ''));
  li.append(el('span', 'gig__when', fmtDate(e.date) + (e.time ? ` ${e.time}` : '')));

  const title = el('span', 'gig__title');
  const href = e.url && safeUrl(e.url);
  if (href) {
    const a = el('a', null, e.title);
    a.href = href;
    a.rel = 'noopener';
    title.append(a);
  } else {
    title.textContent = e.title;
  }
  li.append(title);

  const where = [showVenue && e.venue, j && !j.live && 'not live'].filter(Boolean).join(' · ');
  if (where) li.append(el('span', 'gig__venue', where));

  const tags = j?.tags ?? [];
  if (e.reasons?.length || tags.length) {
    const chips = el('span', 'gig__chips');
    for (const r of e.reasons ?? []) chips.append(el('span', r.startsWith('favourite') ? 'chip chip--fav' : 'chip', r.replace(/^favourite: /, '★ ')));
    for (const t of tags) chips.append(el('span', 'chip chip--tag', t));
    li.append(chips);
  }

  // The model's one line says why it is here; the venue's blurb says what it is.
  if (detailed && j?.why) li.append(el('p', 'gig__why', j.why));
  if (detailed && e.description) li.append(el('p', 'gig__desc', e.description));
  return li;
}

function titleNode(e) {
  const href = e.url && safeUrl(e.url);
  if (!href) return el('span', 'gig__title', e.title);
  const a = el('a', 'gig__title', e.title);
  a.href = href;
  a.rel = 'noopener';
  return a;
}

// One row per gig under a header row per day: "what's on Thursday?" is read
// straight down the page. Picks get the badge; the rest are each venue's best.
function weekTable(gigs) {
  const table = el('table', 'gigtable');
  const head = el('thead');
  const hr = el('tr');
  hr.append(el('th', 'gigtable__venue', 'Where'), el('th', null, 'Who'));
  head.append(hr);
  table.append(head);
  const body = el('tbody');
  let day = null;
  for (const e of gigs) {
    if (e.date !== day) {
      day = e.date;
      const dr = el('tr', 'gigtable__day');
      const th = el('th', null, fmtDay(day));
      th.colSpan = 2;
      th.scope = 'colgroup';
      dr.append(th);
      body.append(dr);
    }
    const tr = el('tr', e.pick ? 'gigtable__row gigtable__row--pick' : 'gigtable__row');
    tr.append(el('td', 'gigtable__venue', e.venue + (e.time ? ` ${e.time}` : '')));
    const who = el('td');
    if (e.pick) who.append(el('span', 'hot blink', 'HOT PICK!'), ' ');
    who.append(titleNode(e));
    const tags = e.judged?.tags ?? [];
    const favs = (e.reasons ?? []).filter((r) => r.startsWith('favourite'));
    if (favs.length || tags.length) {
      const chips = el('span', 'gig__chips');
      for (const r of favs) chips.append(el('span', 'chip chip--fav', r.replace(/^favourite: /, '★ ')));
      for (const t of tags) chips.append(el('span', 'chip chip--tag', t));
      who.append(chips);
    }
    if (e.judged?.why) who.append(el('p', 'gig__why', e.judged.why));
    tr.append(who);
    body.append(tr);
  }
  table.append(body);
  return table;
}

function section(title, { from, to, gigs }, blurb, empty) {
  const box = el('section', 'gigweek');
  const h = el('h3', 'gigweek__title', `★ ${title} ★`);
  box.append(h, el('p', 'gigweek__range', `${fmtRange(from, to)} · ${blurb}`));
  box.append(gigs.length ? weekTable(gigs) : el('p', 'gigweek__empty', empty));
  return box;
}

function render([data, verdictFile]) {
  const age = daysAgo(data.generated_at);
  const updated = new Date(data.generated_at).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' });
  status.textContent = `Updated ${updated} (${age === 0 ? 'today' : age === 1 ? 'yesterday' : `${age} days ago`}).`;
  if (age > STALE_DAYS) {
    status.classList.add('gigs__status--stale');
    status.textContent += ' That is older than it should be - the weekly refresh may be failing, so check venue sites before you go.';
  }

  const failed = (data.sources ?? []).filter((s) => !s.ok);
  if (failed.length) {
    root.append(el('p', 'gigs__note', `Couldn't read this week: ${failed.map((s) => s.name).join(', ')}. Their gigs are missing below.`));
  }

  const events = data.events ?? [];
  if (events.length === 0) {
    root.append(el('p', null, 'Nothing listed right now.'));
    return;
  }

  const verdicts = verdictFile?.verdicts ?? null;
  const judgedCount = verdicts ? events.filter((e) => verdicts[e.id]).length : 0;
  status.textContent +=
    judgedCount === events.length
      ? ` Picked by ${verdictFile.model}.`
      : judgedCount > 0
        ? ` Picked by ${verdictFile.model}; ${events.length - judgedCount} newer listings by keyword until it catches up.`
        : ' Picked by keyword this week - the model has not judged this list.';

  const weeks = weekSections(events, verdicts);
  root.append(
    section('This week', weeks.thisWeek, 'my picks, plus the best of every venue', 'Nothing live left this week.'),
    section('Next week', weeks.nextWeek, 'my picks, plus the best of every venue', 'Nothing live listed yet.'),
    section('Upcoming', weeks.upcoming, 'picks to look out for', 'No picks yet - venues are still announcing.'),
  );
  if (weeks.quiet.length) {
    root.append(el('p', 'gigs__more', `Nothing live this week or next at: ${weeks.quiet.join(', ')}.`));
  }

  const details = el('details', 'gigs__all');
  details.append(el('summary', null, `Everything at my venues (${events.length})`));
  const ul = el('ul', 'gigs');
  for (const e of judge(events, verdicts)) ul.append(gigItem(e, { detailed: false }));
  details.append(ul);
  root.append(details);
}

// Verdicts are optional: any failure there means rules only, never no page.
const verdictsReq = root.dataset.verdicts
  ? fetch(root.dataset.verdicts, { cache: 'no-cache' })
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null)
  : Promise.resolve(null);

const eventsReq = fetch(root.dataset.src, { cache: 'no-cache' }).then((res) => {
  if (res.status === 404) throw new Error('none');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
});

Promise.all([eventsReq, verdictsReq])
  .then(render)
  .catch((err) => {
    status.textContent =
      err.message === 'none'
        ? 'No gig data yet - the weekly refresh has not run.'
        : "Couldn't load the gig list right now.";
    status.classList.add('gigs__status--stale');
  });
