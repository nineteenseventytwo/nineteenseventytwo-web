import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { putObject, sigv4, webIdentityCredentials } from '../src/s3put.mjs';

// AWS's published SigV4 examples for S3 ("Signature Calculations for the
// Authorization Header: Transferring Payload in a Single Chunk").
const example = {
  region: 'us-east-1',
  service: 's3',
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
};

test('sigv4 matches AWS\'s GET Object example', () => {
  const payloadHash = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
  const auth = sigv4({
    ...example,
    method: 'GET',
    path: '/test.txt',
    payloadHash,
    headers: {
      host: 'examplebucket.s3.amazonaws.com',
      range: 'bytes=0-9',
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': '20130524T000000Z',
    },
  });
  assert.equal(
    auth,
    'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, ' +
      'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, ' +
      'Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
  );
});

test('sigv4 matches AWS\'s PUT Object example, path encoding included', () => {
  const payloadHash = '44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072';
  const auth = sigv4({
    ...example,
    method: 'PUT',
    path: '/test$file.text',
    payloadHash,
    headers: {
      host: 'examplebucket.s3.amazonaws.com',
      date: 'Fri, 24 May 2013 00:00:00 GMT',
      'x-amz-date': '20130524T000000Z',
      'x-amz-storage-class': 'REDUCED_REDUNDANCY',
      'x-amz-content-sha256': payloadHash,
    },
  });
  assert.match(auth, /Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd$/);
});

test('webIdentityCredentials trades the token file for credentials', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'judge-'));
  const tokenFile = join(dir, 'token');
  await writeFile(tokenFile, 'eyJ.token.sig\n');
  let asked;
  const fetchImpl = async (url) => {
    asked = new URL(url);
    return {
      ok: true,
      text: async () =>
        '<AssumeRoleWithWebIdentityResponse><Credentials><AccessKeyId>ASIAX</AccessKeyId>' +
        '<SecretAccessKey>s3cr3t</SecretAccessKey><SessionToken>tok</SessionToken></Credentials></AssumeRoleWithWebIdentityResponse>',
    };
  };
  const creds = await webIdentityCredentials({ region: 'eu-west-2', roleArn: 'arn:aws:iam::1:role/cluster/x', tokenFile, fetchImpl });
  assert.deepEqual(creds, { accessKeyId: 'ASIAX', secretAccessKey: 's3cr3t', sessionToken: 'tok' });
  assert.equal(asked.host, 'sts.eu-west-2.amazonaws.com');
  assert.equal(asked.searchParams.get('Action'), 'AssumeRoleWithWebIdentity');
  assert.equal(asked.searchParams.get('WebIdentityToken'), 'eyJ.token.sig');
});

test('putObject sends one signed PUT and surfaces S3\'s error', async () => {
  const credentials = { accessKeyId: 'ASIAX', secretAccessKey: 's3cr3t', sessionToken: 'tok' };
  let sent;
  const ok = async (url, init) => {
    sent = { url, init };
    return { ok: true, text: async () => '' };
  };
  await putObject({
    bucket: 'site', key: 'verdicts.json', body: '{}', region: 'eu-west-2',
    contentType: 'application/json', cacheControl: 'public,max-age=300', credentials, fetchImpl: ok,
    now: new Date('2026-12-15T07:00:00.123Z'),
  });
  assert.equal(sent.url, 'https://site.s3.eu-west-2.amazonaws.com/verdicts.json');
  assert.equal(sent.init.method, 'PUT');
  assert.equal(sent.init.headers['x-amz-date'], '20261215T070000Z');
  assert.equal(sent.init.headers['x-amz-security-token'], 'tok');
  assert.equal(sent.init.headers['cache-control'], 'public,max-age=300');
  assert.match(sent.init.headers.authorization, /SignedHeaders=cache-control;content-type;host;x-amz-content-sha256;x-amz-date;x-amz-security-token,/);
  assert.equal(sent.init.headers.host, undefined);

  const denied = async () => ({ ok: false, status: 403, text: async () => '<Error><Code>AccessDenied</Code><Message>nope</Message></Error>' });
  await assert.rejects(
    putObject({ bucket: 'site', key: 'events.json', body: '{}', region: 'eu-west-2', contentType: 'x', cacheControl: 'x', credentials, fetchImpl: denied }),
    /S3 PUT events\.json: 403 AccessDenied nope/,
  );
});
