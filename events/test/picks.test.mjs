import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, judge, londonToday, mondayOf, weekSections } from '../../public/js/picks.js';

let n = 0;
const ev = (venue, score, date, reasons = ['saxophone'], extra = {}) => ({
  id: `e${n++}`, venue, score, date, reasons, title: `${venue} ${date}`, ...extra,
});
const verdict = (live_band, vibe, why = '') => ({ hash: 'x', live_band, vibe, tags: [], why });

// A Wednesday. This week is Mon 7 - Sun 13 Dec, next week 14-20, upcoming 21 Dec - 3 Jan.
const today = '2026-12-09';
const titles = (s) => s.gigs.map((e) => e.title);
const picks = (s) => s.gigs.filter((e) => e.pick).map((e) => e.title);

// ---- calendar ----

test('weeks run Monday to Sunday', () => {
  assert.equal(mondayOf('2026-12-09'), '2026-12-07'); // Wed
  assert.equal(mondayOf('2026-12-07'), '2026-12-07'); // Mon
  assert.equal(mondayOf('2026-12-13'), '2026-12-07'); // Sun belongs to the week before it
  assert.equal(addDays('2026-12-28', 7), '2027-01-04');
  // 23:30 UTC on 31 Oct is still 31 Oct in London (GMT) ...
  assert.equal(londonToday(new Date('2026-10-31T23:30:00Z')), '2026-10-31');
  // ... and 23:30 UTC in July is already tomorrow there (BST).
  assert.equal(londonToday(new Date('2026-07-10T23:30:00Z')), '2026-07-11');
});

test('three windows: the rest of this week, next week, the two weeks after', () => {
  const s = weekSections([], null, { today });
  assert.deepEqual([s.thisWeek.from, s.thisWeek.to], ['2026-12-09', '2026-12-13']);
  assert.deepEqual([s.nextWeek.from, s.nextWeek.to], ['2026-12-14', '2026-12-20']);
  assert.deepEqual([s.upcoming.from, s.upcoming.to], ['2026-12-21', '2027-01-03']);
});

test('each gig lands in its week, in date order; past days and far-off gigs are left out', () => {
  const events = [
    ev('Oslo', 3, '2026-12-12'), ev('Oslo', 3, '2026-12-10'),
    ev('EartH', 3, '2026-12-08'), // Tuesday - already gone
    ev('EartH', 3, '2026-12-15'),
    ev('Vortex', 3, '2026-12-28'),
    ev('Vortex', 3, '2027-01-04'), // past the upcoming window
  ];
  const s = weekSections(events, null, { today });
  assert.deepEqual(titles(s.thisWeek), ['Oslo 2026-12-10', 'Oslo 2026-12-12']);
  assert.deepEqual(titles(s.nextWeek), ['EartH 2026-12-15']);
  assert.deepEqual(titles(s.upcoming), ['Vortex 2026-12-28']);
});

// ---- picks and venue cover ----

test('weekly sections: picks capped per venue, then every other venue at least once', () => {
  const events = [
    ev('Vortex', 3, '2026-12-10'), ev('Vortex', 3, '2026-12-11'), ev('Vortex', 3, '2026-12-12'),
    ev('Oslo', 1, '2026-12-13'), ev('Oslo', 0, '2026-12-09'),
    ev('EartH', 0, '2026-12-11', []), // nothing the rules can say about it - still shown
  ];
  const s = weekSections(events, null, { today });
  // score 3 -> vibe 6 picks, two at most from Vortex
  assert.deepEqual(picks(s.thisWeek), ['Vortex 2026-12-10', 'Vortex 2026-12-11']);
  // Oslo's better act and EartH's only one cover their venues; all in date order
  assert.deepEqual(titles(s.thisWeek), ['Vortex 2026-12-10', 'Vortex 2026-12-11', 'EartH 2026-12-11', 'Oslo 2026-12-13']);
  assert.deepEqual(s.quiet, []);
});

test('upcoming: picks only, no venue cover', () => {
  const events = [ev('Vortex', 3, '2026-12-22'), ev('Oslo', 1, '2026-12-23')];
  const s = weekSections(events, null, { today });
  assert.deepEqual(titles(s.upcoming), ['Vortex 2026-12-22']);
});

test('favourites always make it and sit outside the per-venue cap', () => {
  const events = [
    ev('EartH', 3, '2026-12-10'), ev('EartH', 3, '2026-12-11'), ev('EartH', 3, '2026-12-12'),
    ev('EartH', 10, '2026-12-13', ['favourite: Anamanaguchi']),
  ];
  const s = weekSections(events, null, { today });
  assert.deepEqual(picks(s.thisWeek), ['EartH 2026-12-10', 'EartH 2026-12-11', 'EartH 2026-12-13']);
});

test('DJ nights never appear, and a venue with nothing live is listed as quiet', () => {
  const events = [
    ev('Shacklewell', 10, '2026-12-10', ['favourite: Boy Harsher'], { format: 'dj' }),
    ev('EartH', 3, '2026-12-10', ['hardcore & punk'], { format: 'band' }),
    ev('Oslo', 3, '2026-12-11'), // no format (older events.json): a band
  ];
  const s = weekSections(events, null, { today });
  assert.deepEqual(titles(s.thisWeek), ['EartH 2026-12-10', 'Oslo 2026-12-11']);
  assert.deepEqual(s.quiet, ['Shacklewell']);
});

// ---- with verdicts ----

test('verdicts: a club night the rules called a band never appears', () => {
  const dyc = ev('Oslo', 4, '2026-12-12', ['hardcore & punk'], { title: 'Dance Yourself Clean', format: 'band' });
  const band = ev('Oslo', 0, '2026-12-13', [], { title: 'Some Shoegaze Band' });
  const verdicts = { [dyc.id]: verdict(false, 7, 'An indie club night - records, not a band.'), [band.id]: verdict(true, 8) };
  const s = weekSections([dyc, band], verdicts, { today });
  assert.deepEqual(titles(s.thisWeek), ['Some Shoegaze Band']);
});

test('verdicts: a venue with no pick shows its closest act, even one the model knows little about', () => {
  const events = [
    ev('Cafe OTO', 0, '2026-12-10', [], { title: 'Free improv trio' }),
    ev('Cafe OTO', 0, '2026-12-11', [], { title: 'Ambient duo, debut' }),
    ev('Blondies', 0, '2026-12-12', [], { title: 'Unknown band, no description' }),
  ];
  const verdicts = {
    [events[0].id]: verdict(true, 2),
    [events[1].id]: verdict(true, 5, 'Chill, and their first London show.'),
    [events[2].id]: verdict(true, 0, 'Nothing in the listing to go on.'),
  };
  const s = weekSections(events, verdicts, { today });
  assert.deepEqual(s.thisWeek.gigs.map((e) => [e.title, e.pick, e.judged.why]), [
    ['Ambient duo, debut', false, 'Chill, and their first London show.'],
    ['Unknown band, no description', false, 'Nothing in the listing to go on.'],
  ]);
});

test('verdicts: a gig with no verdict yet falls back to the rules', () => {
  const judged = ev('EartH', 0, '2026-12-10', [], { title: 'Judged 9' });
  const fresh = ev('Oslo', 6, '2026-12-11', ['goth', 'metal'], { title: 'New listing, keyword hit' });
  const s = weekSections([judged, fresh], { [judged.id]: verdict(true, 9) }, { today });
  assert.deepEqual(s.thisWeek.gigs.map((e) => [e.title, e.judged.by, e.pick]), [
    ['Judged 9', 'llama', true],
    ['New listing, keyword hit', 'rules', true], // 6 * 2 capped at 8
  ]);
});

test('judge() attaches one shape whatever the source', () => {
  const a = ev('Oslo', 3, '2026-12-01', ['goth']);
  const b = ev('Oslo', 0, '2026-12-02', [], { format: 'dj' });
  const [ja, jb] = judge([a, b], { [a.id]: { hash: 'x', live_band: true, vibe: 7, tags: ['chill'], why: 'Goth duo.' } });
  assert.deepEqual(ja.judged, { live: true, vibe: 7, why: 'Goth duo.', tags: ['chill'], by: 'llama' });
  assert.deepEqual(jb.judged, { live: false, vibe: 0, why: '', tags: [], by: 'rules' });
});
