import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opnsenseWake } from '../src/opnsense.mjs';

// A self-signed certificate for a hostname the client will not use - the
// shape of OPNsense's default web certificate.
function selfSigned(dir, name) {
  const key = join(dir, `${name}.key`);
  const crt = join(dir, `${name}.pem`);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=OPNsense.localdomain', '-keyout', key, '-out', crt], { stdio: 'ignore' });
  return { key: readFileSync(key), cert: readFileSync(crt), file: crt };
}

let haveOpenssl = true;
try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); } catch { haveOpenssl = false; }

async function withServer(tls, handler, fn) {
  const server = createServer(tls, handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    return await fn(`https://127.0.0.1:${server.address().port}`);
  } finally {
    server.close();
  }
}

test('opnsenseWake: posts the interface and MAC with the API key, trusting only the pinned certificate', { skip: !haveOpenssl && 'no openssl' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wol-'));
  const firewall = selfSigned(dir, 'firewall');
  const impostor = selfSigned(dir, 'impostor');

  let seen = null;
  const handler = (req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen = { method: req.method, url: req.url, auth: req.headers.authorization, body: JSON.parse(body) };
      res.setHeader('content-type', 'application/json');
      res.end('{"status":"OK"}');
    });
  };
  const args = { key: 'k3y', secret: 's3cret', iface: 'opt2', mac: 'a8:a1:59:77:91:74' };

  await withServer(firewall, handler, async (url) => {
    // The certificate says OPNsense.localdomain and we dial 127.0.0.1: fine,
    // because it is exactly the pinned certificate.
    assert.equal(await opnsenseWake({ ...args, url, caFile: firewall.file }), '{"status":"OK"}');
    assert.deepEqual(seen, {
      method: 'POST',
      url: '/api/wol/wol/set',
      auth: `Basic ${Buffer.from('k3y:s3cret').toString('base64')}`,
      body: { wake: { interface: 'opt2', mac: 'a8:a1:59:77:91:74' } },
    });

    // Without the pin the self-signed certificate is refused.
    await assert.rejects(opnsenseWake({ ...args, url }), /self.signed|certificate/i);
  });

  // A different certificate is refused even with a pin given.
  await withServer(impostor, handler, async (url) => {
    await assert.rejects(opnsenseWake({ ...args, url, caFile: firewall.file }), /self.signed|certificate|verify/i);
  });
});

test('opnsenseWake: HTTP errors and error statuses are failures', { skip: !haveOpenssl && 'no openssl' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wol-'));
  const firewall = selfSigned(dir, 'firewall');
  const args = { key: 'k', secret: 's', iface: 'opt2', mac: 'a8:a1:59:77:91:74', caFile: firewall.file };

  await withServer(firewall, (req, res) => { res.statusCode = 401; res.end('{"status":401,"message":"Authentication Failed"}'); }, async (url) => {
    await assert.rejects(opnsenseWake({ ...args, url }), /HTTP 401/);
  });
  await withServer(firewall, (req, res) => res.end('{"status":"error"}'), async (url) => {
    await assert.rejects(opnsenseWake({ ...args, url }), /OPNsense wake: \{"status":"error"\}/);
  });
});
