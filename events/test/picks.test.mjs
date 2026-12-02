import { test } from 'node:test';
import assert from 'node:assert/strict';
import { choosePicks, judge } from '../../public/js/picks.js';

let n = 0;
const ev = (venue, score, date, reasons = ['saxophone'], extra = {}) => ({
  id: `e${n++}`, venue, score, date, reasons, title: `${venue} ${date}`, ...extra,
});
const verdict = (live_band, vibe, why = '') => ({ hash: 'x', live_band, vibe, tags: [], why });

// ---- rules only (no verdicts.json) ----

test('rules: at most 2 per venue; noteworthy is the best of the rest, one per venue', () => {
  const events = [
    ev('Vortex', 3, '2026-10-21'), ev('Vortex', 3, '2026-10-22'), ev('Vortex', 3, '2026-10-23'),
    ev('Vortex', 2, '2026-10-20'), ev('Oslo', 2, '2026-10-25'), ev('EartH', 0, '2026-10-26'),
  ];
  const { picks, noteworthy } = choosePicks(events);
  // score 3 -> vibe 6 picks; score 2 -> vibe 4 does not
  assert.deepEqual(picks.map((e) => e.title), ['Vortex 2026-10-21', 'Vortex 2026-10-22']);
  assert.deepEqual(noteworthy.map((g) => [g.venue, g.event.title]), [
    ['Oslo', 'Oslo 2026-10-25'],
    ['Vortex', 'Vortex 2026-10-23'],
  ]);
  // an unscored gig is neither: the rules cannot say it is close to anything
  assert.ok(!noteworthy.some((g) => g.venue === 'EartH'));
});

test('never more than 10 picks', () => {
  const events = Array.from({ length: 30 }, (_, i) => ev(`Venue ${i}`, 3, `2026-11-${String((i % 28) + 1).padStart(2, '0')}`));
  const { picks, noteworthy } = choosePicks(events);
  assert.equal(picks.length, 10);
  assert.equal(noteworthy.length, 20);
});

test('favourites lead and sit outside the per-venue cap', () => {
  const events = [
    ev('EartH', 3, '2026-10-21'), ev('EartH', 3, '2026-10-22'), ev('EartH', 3, '2026-10-23'),
    ev('EartH', 10, '2026-11-01', ['favourite: Anamanaguchi']),
    ev('EartH', 10, '2026-11-02', ['favourite: The Darkness']),
  ];
  const { picks, noteworthy } = choosePicks(events);
  assert.deepEqual(picks.map((e) => e.date), ['2026-11-01', '2026-11-02', '2026-10-21', '2026-10-22']);
  assert.deepEqual(noteworthy.map((g) => g.event.date), ['2026-10-23']);
});

test('rules: DJ nights are neither Picks nor Noteworthy, however well they score', () => {
  const events = [
    ev('Shacklewell', 10, '2026-10-31', ['favourite: Boy Harsher'], { format: 'dj' }),
    ev('Paper Dress', 3, '2026-11-13', ['hardcore & punk'], { format: 'dj' }),
    ev('EartH', 3, '2026-11-13', ['hardcore & punk'], { format: 'band' }),
    ev('Oslo', 3, '2026-11-01'), // no format (older events.json): a band
  ];
  const { picks, noteworthy } = choosePicks(events);
  assert.deepEqual(picks.map((e) => e.venue), ['Oslo', 'EartH']);
  assert.deepEqual(noteworthy, []);
});

// ---- with verdicts ----

test('verdicts: a club night the rules called a band never makes Picks', () => {
  const dyc = ev('Oslo', 4, '2026-12-05', ['hardcore & punk'], { title: 'Dance Yourself Clean', format: 'band' });
  const band = ev('Oslo', 0, '2026-12-06', [], { title: 'Some Shoegaze Band' });
  const verdicts = { [dyc.id]: verdict(false, 7, 'An indie club night - records, not a band.'), [band.id]: verdict(true, 8) };
  const { picks, noteworthy } = choosePicks([dyc, band], verdicts);
  assert.deepEqual(picks.map((e) => e.title), ['Some Shoegaze Band']);
  assert.deepEqual(noteworthy, []);
});

test('verdicts: noteworthy is each venue\'s closest live act outside Picks, even outside my genres', () => {
  const events = [
    ev('Cafe OTO', 0, '2026-12-01', [], { title: 'Free improv trio' }),
    ev('Cafe OTO', 0, '2026-12-02', [], { title: 'Ambient duo, debut' }),
    ev('Blondies', 0, '2026-12-03', [], { title: 'Local indie four-piece' }),
    ev('Blondies', 0, '2026-12-04', [], { title: 'Not for me at all' }),
  ];
  const verdicts = {
    [events[0].id]: verdict(true, 2),
    [events[1].id]: verdict(true, 5, 'Chill, and their first London show.'),
    [events[2].id]: verdict(true, 4),
    [events[3].id]: verdict(true, 0),
  };
  const { picks, noteworthy } = choosePicks(events, verdicts);
  assert.deepEqual(picks, []);
  assert.deepEqual(noteworthy.map((g) => [g.venue, g.event.title, g.event.judged.why]), [
    ['Blondies', 'Local indie four-piece', ''],
    ['Cafe OTO', 'Ambient duo, debut', 'Chill, and their first London show.'],
  ]);
});

test('verdicts: a gig with no verdict yet falls back to the rules, ranked below top model marks', () => {
  const judged = ev('EartH', 0, '2026-12-10', [], { title: 'Judged 9' });
  const fresh = ev('EartH', 6, '2026-12-01', ['goth', 'metal'], { title: 'New listing, keyword hit' });
  const { picks } = choosePicks([judged, fresh], { [judged.id]: verdict(true, 9) });
  assert.deepEqual(picks.map((e) => [e.title, e.judged.by]), [
    ['Judged 9', 'llama'],
    ['New listing, keyword hit', 'rules'], // 6 * 2 capped at 8
  ]);
});

test('judge() attaches one shape whatever the source', () => {
  const a = ev('Oslo', 3, '2026-12-01', ['goth']);
  const b = ev('Oslo', 0, '2026-12-02', [], { format: 'dj' });
  const [ja, jb] = judge([a, b], { [a.id]: { hash: 'x', live_band: true, vibe: 7, tags: ['chill'], why: 'Goth duo.' } });
  assert.deepEqual(ja.judged, { live: true, vibe: 7, why: 'Goth duo.', tags: ['chill'], by: 'llama' });
  assert.deepEqual(jb.judged, { live: false, vibe: 0, why: '', tags: [], by: 'rules' });
});
