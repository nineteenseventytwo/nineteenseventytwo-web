import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actNames, enrich, isThin, musicBrainz, wikipedia } from '../src/enrich.mjs';
import { listingPrompt } from '../src/judge.mjs';

const noWait = async () => {};
const json = (body) => ({ ok: true, json: async () => body });

// One fake web: MusicBrainz and Wikipedia answers by URL.
function fakeWeb({ mb = [], search = [], summary = null } = {}) {
  const seen = [];
  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    seen.push({ host: u.host, ua: init?.headers?.['user-agent'] });
    if (u.host === 'musicbrainz.org') return json({ artists: mb });
    if (u.pathname === '/w/api.php') return json({ query: { search: search.map((title) => ({ title })) } });
    if (u.pathname.startsWith('/api/rest_v1/page/summary/')) return json(summary ?? {});
    throw new Error(`unexpected ${url}`);
  };
  return { fetchImpl, seen };
}

test('thin means under 160 characters of description', () => {
  assert.equal(isThin({ description: '' }), true);
  assert.equal(isThin({}), true);
  assert.equal(isThin({ description: 'x'.repeat(160) }), false);
});

test('actNames: the lineup, without guests, parentheses or repeats, at most three', () => {
  assert.deepEqual(actNames({ lineup: ['Osian (Single Launch)', 'Dog Radio', 'Special Guests', 'Dog Radio', 'Meat Strap', 'Sly'] }), ['Osian', 'Dog Radio', 'Meat Strap']);
  assert.deepEqual(actNames({ title: 'Boston Manor' }), ['Boston Manor']);
});

test('musicBrainz: an exact-name, high-score artist only', async () => {
  const { fetchImpl } = fakeWeb({
    mb: [
      { name: 'Boston Manor Pub Band', score: 100, tags: [{ name: 'covers', count: 9 }] },
      { name: 'Boston Manor', score: 98, type: 'Group', 'begin-area': { name: 'Blackpool' }, disambiguation: 'UK emo band', tags: [{ name: 'pop punk', count: 3 }, { name: 'emo', count: 7 }] },
    ],
  });
  assert.deepEqual(await musicBrainz('Boston Manor', { fetchImpl, throttle: noWait }), {
    area: 'Blackpool', type: 'Group', disambiguation: 'UK emo band', tags: ['emo', 'pop punk'],
  });
  const lowScore = fakeWeb({ mb: [{ name: 'Golden Toad', score: 80, tags: [{ name: 'folk', count: 1 }] }] });
  assert.equal(await musicBrainz('Golden Toad', { fetchImpl: lowScore.fetchImpl, throttle: noWait }), null);
});

test('wikipedia: same name (a "(band)" suffix is fine), and about music', async () => {
  const band = fakeWeb({ search: ['Desperate Journalist'], summary: { type: 'standard', extract: 'Desperate Journalist are an English post-punk band from London.' } });
  assert.equal(await wikipedia('Desperate Journalist', { fetchImpl: band.fetchImpl }), 'Desperate Journalist are an English post-punk band from London.');

  const suffixed = fakeWeb({ search: ['Sly (band)'], summary: { type: 'standard', extract: 'Sly are a noise rock trio.' } });
  assert.equal(await wikipedia('Sly', { fetchImpl: suffixed.fetchImpl }), 'Sly are a noise rock trio.');

  // A town that shares the band's name is not the band.
  const town = fakeWeb({ search: ['Boston Manor'], summary: { type: 'standard', extract: 'Boston Manor is a Jacobean mansion in Brentford, west London.' } });
  assert.equal(await wikipedia('Boston Manor', { fetchImpl: town.fetchImpl }), null);

  const other = fakeWeb({ search: ['Golden Toad (amphibian)', 'Toad'] });
  assert.equal(await wikipedia('Golden Toad', { fetchImpl: other.fetchImpl }), null);
});

test('enrich: one line per act it knows something about; errors are just no notes', async () => {
  const { fetchImpl, seen } = fakeWeb({
    mb: [{ name: 'Desperate Journalist', score: 100, 'begin-area': { name: 'London' }, tags: [{ name: 'post-punk', count: 5 }] }],
    search: ['Desperate Journalist'],
    summary: { type: 'standard', extract: 'Desperate Journalist are an English post-punk band.' },
  });
  const notes = await enrich({ lineup: ['Desperate Journalist'] }, { fetchImpl, userAgent: 'test/1', throttle: noWait });
  assert.equal(notes, '- Desperate Journalist: tagged post-punk; from London; Wikipedia: Desperate Journalist are an English post-punk band.');
  assert.ok(seen.every((r) => r.ua === 'test/1'));

  // A pair that finds nothing whole is tried as its parts.
  const pair = fakeWeb({ mb: [{ name: 'Tracey Thorn', score: 100, tags: [{ name: 'electronic', count: 4 }] }] });
  assert.equal(
    await enrich({ lineup: ['Ben Watt and Tracey Thorn'] }, { fetchImpl: pair.fetchImpl, throttle: noWait }),
    '- Tracey Thorn: tagged electronic',
  );

  const down = async () => { throw new Error('ENOTFOUND'); };
  assert.equal(await enrich({ lineup: ['Anyone'] }, { fetchImpl: down, throttle: noWait }), '');
});

test('the prompt carries the notes, marked as possibly someone else', () => {
  const e = { title: 'Boston Manor', venue: 'The Garage', date: '2026-12-17', lineup: ['Boston Manor'] };
  assert.doesNotMatch(listingPrompt(e), /Found online/);
  assert.match(listingPrompt(e, '- Boston Manor: tagged emo'), /Found online about the acts \(could be a different act with the same name\):\n- Boston Manor: tagged emo/);
});
