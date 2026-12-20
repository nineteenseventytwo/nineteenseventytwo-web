// Wake the GPU host through OPNsense's Wake-on-LAN API (os-wol plugin).
//
// A magic packet broadcast from a pod never reached the PC: the broadcast
// does not leave the pod network as an Ethernet broadcast (platform
// ADR-0023, 2026-12-07). OPNsense has a leg on VLAN 20 and sends a real one.
// The API key belongs to an OPNsense user whose only privilege is
// "Services: Wake on LAN", so a leaked key can wake machines and nothing else.
//
// TLS: the firewall's web certificate is usually self-signed and issued to a
// hostname the pod does not use, so ordinary verification would fail and
// switching it off would trust anyone on the path. Instead the certificate
// itself is given (OPNSENSE_CA, a PEM file) and is the only one trusted; the
// hostname check is skipped because that exact certificate is the identity.

import { readFile } from 'node:fs/promises';
import { request } from 'node:https';

/** POST /api/wol/wol/set - OPNsense sends the magic packet out of `iface`. */
export async function opnsenseWake({ url, key, secret, iface, mac, caFile, requestImpl = request, timeoutMs = 10_000 }) {
  const ca = caFile ? await readFile(caFile, 'utf8') : undefined;
  const body = JSON.stringify({ wake: { interface: iface, mac } });
  const target = new URL('/api/wol/wol/set', url);
  return new Promise((resolve, reject) => {
    const req = requestImpl(
      target,
      {
        method: 'POST',
        auth: `${key}:${secret}`,
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
        timeout: timeoutMs,
        ...(ca ? { ca, checkServerIdentity: () => undefined } : {}),
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (text += c));
        res.on('end', () => {
          if (res.statusCode !== 200) return reject(new Error(`OPNsense wake: HTTP ${res.statusCode} ${text.slice(0, 200)}`));
          // os-wol answers with a small JSON status. Anything naming an
          // error is one; otherwise the packet went, and the answer is
          // returned for the log.
          let parsed = null;
          try { parsed = JSON.parse(text); } catch { /* not JSON: judged by status code alone */ }
          if (/error|fail/i.test(String(parsed?.status ?? parsed?.result ?? ''))) {
            return reject(new Error(`OPNsense wake: ${text.slice(0, 200)}`));
          }
          resolve(text.trim());
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('OPNsense wake: timed out')));
    req.on('error', reject);
    req.end(body);
  });
}
