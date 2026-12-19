#!/usr/bin/env node
// Generates a VAPID key pair for Web Push (P-256). Run:  npm run vapid
import { generateKeyPairSync } from 'node:crypto';

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const pub = publicKey.export({ format: 'jwk' });
const priv = privateKey.export({ format: 'jwk' });
// Public key = uncompressed EC point (0x04 || X || Y), base64url. Private key = the 32-byte scalar D, base64url.
const publicB64 = Buffer.concat([Buffer.from([4]), Buffer.from(pub.x, 'base64url'), Buffer.from(pub.y, 'base64url')]).toString('base64url');
console.log(`
VAPID keys generated. Keep the PRIVATE key secret and never commit it.

1) Public key  ->  js/config.js
   export const VAPID_PUBLIC_KEY = '${publicB64}';

2) Private key ->  Supabase secrets (run once, from this folder)
   supabase secrets set VAPID_PUBLIC_KEY='${publicB64}' VAPID_PRIVATE_KEY='${priv.d}' VAPID_SUBJECT='mailto:you@example.com'
`);
