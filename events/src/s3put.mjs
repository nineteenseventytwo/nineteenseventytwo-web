// One S3 PutObject, with no SDK: the judge's image stays one Node runtime and
// two files with no dependencies (platform ADR-0023).
//
// In the cluster the pod-identity webhook gives the pod a projected service
// account token and AWS_ROLE_ARN / AWS_WEB_IDENTITY_TOKEN_FILE. The token is
// exchanged for temporary credentials with STS AssumeRoleWithWebIdentity -
// a call that is itself unsigned - and those sign one request with SigV4.
// The role can do exactly this one thing (cloud repo, cluster-gig-judge).
//
// Why not the aws-cli image: on 2026-12-15 the newest release old enough to
// pin (ADR-0022) carried 39 fixable HIGH findings in its OS packages, for a
// job that needs one HTTP request.

import { createHash, createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();

// RFC 3986, as SigV4 wants it: encodeURIComponent leaves !'()* alone.
const uriEncode = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * SigV4 for one request. Returns the Authorization header value. `headers`
 * must include host and x-amz-date, and every header named is signed.
 * Query strings are not supported - nothing here sends one.
 */
export function sigv4({ method, path, headers, payloadHash, region, service, accessKeyId, secretAccessKey }) {
  const amzDate = headers['x-amz-date'];
  const day = amzDate.slice(0, 8);
  const names = Object.keys(headers).map((h) => h.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
  const canonical = [
    method,
    path.split('/').map(uriEncode).join('/'),
    '',
    ...names.map((h) => `${h}:${lower[h]}`),
    '',
    names.join(';'),
    payloadHash,
  ].join('\n');
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), region), service), 'aws4_request');
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  return `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`;
}

const tag = (xml, name) => xml.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1] ?? null;

/** Temporary credentials for the pod's role, from its projected token. */
export async function webIdentityCredentials({ region, roleArn, tokenFile, fetchImpl = fetch }) {
  const token = (await readFile(tokenFile, 'utf8')).trim();
  const q = new URLSearchParams({
    Action: 'AssumeRoleWithWebIdentity',
    Version: '2011-06-15',
    RoleArn: roleArn,
    RoleSessionName: 'gig-judge',
    WebIdentityToken: token,
    DurationSeconds: '900',
  });
  const res = await fetchImpl(`https://sts.${region}.amazonaws.com/?${q}`, { signal: AbortSignal.timeout(20_000) });
  const xml = await res.text();
  if (!res.ok) throw new Error(`STS ${res.status}: ${tag(xml, 'Message') ?? xml.slice(0, 200)}`);
  const creds = {
    accessKeyId: tag(xml, 'AccessKeyId'),
    secretAccessKey: tag(xml, 'SecretAccessKey'),
    sessionToken: tag(xml, 'SessionToken'),
  };
  if (!creds.accessKeyId || !creds.secretAccessKey || !creds.sessionToken) throw new Error('STS: no credentials in the response');
  return creds;
}

/** PUT one object. Throws with S3's own message on failure. */
export async function putObject({ bucket, key, body, region, contentType, cacheControl, credentials, fetchImpl = fetch, now = new Date() }) {
  const host = `${bucket}.s3.${region}.amazonaws.com`;
  const path = `/${key}`;
  const payloadHash = sha256(body);
  const headers = {
    host,
    'content-type': contentType,
    'cache-control': cacheControl,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''),
    'x-amz-security-token': credentials.sessionToken,
  };
  const authorization = sigv4({ method: 'PUT', path, headers, payloadHash, region, service: 's3', ...credentials });
  const { host: _host, ...sent } = headers; // fetch sets Host itself
  const res = await fetchImpl(`https://${host}${path}`, {
    method: 'PUT',
    headers: { ...sent, authorization },
    body,
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    const xml = await res.text();
    throw new Error(`S3 PUT ${key}: ${res.status} ${tag(xml, 'Code') ?? ''} ${tag(xml, 'Message') ?? ''}`.trim());
  }
}
