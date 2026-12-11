// A self-signed TLS certificate for the fake identity provider (`fakeprovider.ts`), made in memory at each start.
// An organisation's entry names an `https` issuer and nothing else (`src/org/entry.ts`), so a provider a test signs
// in against has to speak TLS too: node:crypto signs, and this file writes the few DER structures of an X.509
// certificate around the signature (RFC 5280), so that no dependency and no `openssl` run is needed. The
// certificate names `localhost`, 127.0.0.1 and ::1 only, is its own authority, and is trusted by nobody unless
// handed over: the fake provider's `fetch` trusts it, and a smoke run by hand sets `NODE_EXTRA_CA_CERTS` to it.
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const length = (n: number): Buffer =>
  n < 0x80 ? Buffer.from([n]) : n < 0x100 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 0xff]);
const tlv = (tag: number, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
};
const seq = (...parts: Buffer[]): Buffer => tlv(0x30, ...parts);
function oid(dotted: string): Buffer {
  const [a, b, ...rest] = dotted.split('.').map(Number) as [number, number, ...number[]];
  const out = [40 * a + b];
  for (const n of rest) {
    const bytes = [n & 0x7f];
    for (let m = n >> 7; m; m >>= 7) bytes.unshift((m & 0x7f) | 0x80);
    out.push(...bytes);
  }
  return tlv(0x06, Buffer.from(out));
}
const TRUE = tlv(0x01, Buffer.from([0xff]));
const ECDSA_SHA256 = seq(oid('1.2.840.10045.4.3.2'));
const NAME = seq(tlv(0x31, seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from('coach-aven fake provider')))));
// Fixed and wide: TLS checks the validity against the machine's clock, which no test can give it, so the
// certificate reads no clock at all.
const VALIDITY = seq(tlv(0x17, Buffer.from('000101000000Z')), tlv(0x17, Buffer.from('491231235959Z')));

/** A P-256 key and a self-signed certificate for `localhost`, 127.0.0.1 and ::1, both in PEM. */
export function selfSigned(): { key: string; cert: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const names = seq(
    tlv(0x82, Buffer.from('localhost')),
    tlv(0x87, Buffer.from([127, 0, 0, 1])),
    tlv(0x87, Buffer.from([...Array(15).fill(0), 1])),
  );
  const extensions = tlv(0xa3, seq(
    seq(oid('2.5.29.19'), TRUE, tlv(0x04, seq(TRUE))), // basicConstraints, critical: its own authority
    seq(oid('2.5.29.17'), tlv(0x04, names)), // subjectAltName
  ));
  const serial = tlv(0x02, Buffer.concat([Buffer.from([0x01]), randomBytes(8)]));
  const tbs = seq(tlv(0xa0, tlv(0x02, Buffer.from([2]))), serial, ECDSA_SHA256, NAME, VALIDITY, NAME, publicKey.export({ type: 'spki', format: 'der' }), extensions);
  const der = seq(tbs, ECDSA_SHA256, tlv(0x03, Buffer.from([0]), sign('sha256', tbs, privateKey)));
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    cert: `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`,
  };
}
