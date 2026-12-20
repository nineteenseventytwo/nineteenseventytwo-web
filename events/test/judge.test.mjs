import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  askOllama, listingHash, listingPrompt, magicPacket, normalizeVerdict, plan, profileHash, systemPrompt,
  waitForOllama, VERDICT_SCHEMA,
} from '../src/judge.mjs';
import { clip } from '../src/judge.mjs';

const profile = { taste: 'Shoegaze, not DJs.', favourites: ['Nothing'], genres: ['shoegaze', 'goth'] };
const event = {
  id: 'a1', title: 'Dance Yourself Clean', venue: 'Oslo', date: '2026-12-05', time: '22:00',
  lineup: ['Dance Yourself Clean'], description: 'Indie and alt bangers all night.',
};

test('prompts carry the profile and the listing, nothing invented', () => {
  const sys = systemPrompt(profile);
  assert.match(sys, /Shoegaze, not DJs\./);
  assert.match(sys, /Favourite artists: Nothing\./);
  assert.match(sys, /Genres they follow: shoegaze, goth\./);
  const user = listingPrompt(event);
  assert.match(user, /^Title: Dance Yourself Clean$/m);
  assert.match(user, /^Date: 2026-12-05 22:00$/m);
  assert.match(user, /^Lineup: Dance Yourself Clean$/m);
  assert.match(listingPrompt({ ...event, lineup: [], description: '' }), /Lineup: not listed\nDescription: none/);
});

test('normalizeVerdict clamps, rounds, drops unknown tags and rejects nonsense', () => {
  assert.deepEqual(
    normalizeVerdict('{"live_band":true,"vibe":11.6,"tags":["chill","banger","chill"],"why":"  ok  "}'),
    { live_band: true, vibe: 10, tags: ['chill'], why: 'ok' },
  );
  assert.equal(normalizeVerdict({ live_band: false, vibe: -2, tags: null, why: '' }).vibe, 0);
  assert.throws(() => normalizeVerdict({ vibe: 5 }), /live_band/);
  assert.throws(() => normalizeVerdict({ live_band: true, vibe: 'lots' }), /vibe/);
  assert.throws(() => normalizeVerdict('not json'));
});

test('plan keeps a verdict only for an unchanged listing under the same profile', () => {
  const pHash = profileHash(profile, 'llama3.1:8b');
  const other = { ...event, id: 'b2', title: 'Some Band' };
  const previous = {
    profile_hash: pHash,
    verdicts: {
      a1: { hash: listingHash(event), live_band: false, vibe: 3 },
      b2: { hash: 'stale', live_band: true, vibe: 8 },
      gone: { hash: 'x', live_band: true, vibe: 8 },
    },
  };
  const { keep, ask } = plan([event, other], previous, pHash);
  assert.deepEqual(Object.keys(keep), ['a1']); // b2's listing changed, "gone" is no longer listed
  assert.deepEqual(ask.map((a) => a.event.id), ['b2']);

  // a new taste, a new model or a new prompt asks again about everything
  assert.equal(plan([event], previous, profileHash({ ...profile, taste: 'Jazz.' }, 'llama3.1:8b')).ask.length, 1);
  assert.notEqual(profileHash(profile, 'llama3.1:8b'), profileHash(profile, 'qwen3:8b'));
  assert.equal(plan([event], null, pHash).ask.length, 1);
});

test('askOllama sends the schema at temperature 0 and parses the reply', async () => {
  let sent;
  const fetchImpl = async (url, init) => {
    sent = { url: String(url), body: JSON.parse(init.body) };
    return { ok: true, json: async () => ({ message: { content: '{"live_band":false,"vibe":2,"tags":[],"why":"A club night."}' } }) };
  };
  const v = await askOllama({ base: 'http://gpu:11434', model: 'llama3.1:8b', profile, event, fetchImpl });
  assert.deepEqual(v, { live_band: false, vibe: 2, tags: [], why: 'A club night.' });
  assert.equal(sent.url, 'http://gpu:11434/api/chat');
  assert.deepEqual(sent.body.format, VERDICT_SCHEMA);
  assert.equal(sent.body.options.temperature, 0);
  assert.equal(sent.body.stream, false);
  assert.deepEqual(sent.body.messages.map((m) => m.role), ['system', 'user']);

  const failing = async () => ({ ok: false, status: 502 });
  await assert.rejects(askOllama({ base: 'http://gpu:11434', model: 'm', profile, event, fetchImpl: failing }), /HTTP 502/);
});

test('waitForOllama: up once /api/tags answers, else why not at the deadline', async () => {
  let calls = 0;
  const wakesUp = async (url) => {
    assert.equal(String(url), 'http://gpu:11434/api/tags');
    if (++calls < 3) throw new Error('ECONNREFUSED');
    return { ok: true, status: 200 };
  };
  assert.equal(await waitForOllama('http://gpu:11434', { waitMs: 1000, everyMs: 1, fetchImpl: wakesUp }), 'up');
  assert.equal(calls, 3);

  const never = async () => { throw new Error('EHOSTUNREACH'); };
  assert.equal(await waitForOllama('http://gpu:11434', { waitMs: 20, everyMs: 5, fetchImpl: never }), 'unreachable');

  // The proxy is up but Ollama is not: waking cannot fix that, so say so.
  const badGateway = async () => ({ ok: false, status: 502 });
  assert.equal(await waitForOllama('http://gpu:11434', { waitMs: 20, everyMs: 5, fetchImpl: badGateway }), 'down');
});

test('magicPacket is 6 x FF then the MAC 16 times', () => {
  const p = magicPacket('aa:bb:cc:dd:ee:ff');
  assert.equal(p.length, 102);
  assert.deepEqual([...p.subarray(0, 6)], Array(6).fill(0xff));
  assert.equal(p.subarray(6, 12).toString('hex'), 'aabbccddeeff');
  assert.equal(p.subarray(96).toString('hex'), 'aabbccddeeff');
  assert.equal(magicPacket('AA-BB-CC-DD-EE-FF').toString('hex'), p.toString('hex'));
  assert.throws(() => magicPacket('aa:bb'), /not a MAC/);
});

test('clip: a run-on why is cut at a whole word and trails off', () => {
  assert.equal(clip('roella has a sax up front'), 'roella has a sax up front');
  const long = 'imagine a jazz club in a 70s film, where the musicians are all cool and detached, and the saxophone player\'s cat wanders onto the stage';
  const cut = clip(long);
  assert.ok(cut.length <= 121, cut);
  assert.ok(cut.endsWith('…'));
  assert.ok(long.startsWith(cut.slice(0, -1)));
  assert.doesNotMatch(cut, /[\s,]…$/);
});
