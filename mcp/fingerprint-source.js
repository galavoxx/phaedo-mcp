// Fingerprint source for the Phaedo MCP server. The server depends only on
// loadFingerprint()'s return shape, so the source swaps without touching the
// tool/resource code. Two modes, auto-selected:
//
//   Phase 1b (phone): if a pairing record is configured (PHAEDO_PAIRING or
//     mcp/pairing.json), authorize → pull /v1/profile → unwrap the §7.2 envelope
//     from the paired phone (phone-source.js). Spec-faithful; no plaintext at rest.
//   Phase 1a (local): otherwise read a local vault-payload JSON (or the shipped
//     sample) — the decoupled stand-in that runs out of the box.

import { readFile } from 'fs/promises';
import { resolve } from 'path';
import { hasPairingRecord, loadPairingRecord, loadFingerprintFromPhone, PhoneError } from './phone-source.js';
import { defaultStateDir, writeCache, readCache, clearCache } from './cache.js';

// Resolution order for the local fixture (1a):
//   1. PHAEDO_FINGERPRINT env var (absolute or cwd-relative path)
//   2. ./fingerprint.json next to the server
//   3. ./sample-fingerprint.json (shipped demo fixture)
function resolveSourcePath(baseDir) {
  if (process.env.PHAEDO_FINGERPRINT) return resolve(process.cwd(), process.env.PHAEDO_FINGERPRINT);
  return resolve(baseDir, 'fingerprint.json');
}

// Returns the vault payload:
//   { phaedo_fingerprint, phaedo_behavioral_signals, phaedo_linguistic_profile,
//     phaedo_session_metrics }
// Throws on unreadable/invalid source — the tool layer maps that to
// decryption_failed (the §9.5 "couldn't obtain plaintext fingerprint" case).
export async function loadFingerprint(baseDir) {
  // Explicit local source wins over phone pairing: if PHAEDO_FINGERPRINT names a
  // file, honor it and skip the phone entirely. Pointing at a concrete fingerprint
  // is an unambiguous "use THIS" — it lets a user force a local file and makes the
  // server hermetic for tests on a phone-paired dev machine (where pairing.json +
  // an isolated state dir would otherwise pull from an unreachable phone with no
  // cache to fall back to).
  if (!process.env.PHAEDO_FINGERPRINT && hasPairingRecord(baseDir)) {
    // Phase 1b: a configured pairing record means pull the live fingerprint from
    // the paired phone over the encrypted boundary (no plaintext at rest). On
    // success, refresh the encrypted at-rest cache; if the phone is unreachable,
    // serve the cache so the server still works phone-absent (frictionless default).
    const rec = await loadPairingRecord(baseDir);
    const stateDir = defaultStateDir();
    try {
      const vd = await loadFingerprintFromPhone(rec);
      await writeCache(stateDir, vd);
      return vd;
    } catch (err) {
      // A 4xx means the phone REACHED us and rejected this client (revoked /
      // invalid credentials / failed handshake). Revocation must be effective:
      // purge the at-rest cache and fail, so a revoked agent can't keep serving a
      // cached copy. Only a transient/unreachable failure (network, timeout, 5xx)
      // falls back to the cache — the phone-absent design (1b-iii).
      if (err instanceof PhoneError && err.status >= 400 && err.status < 500) {
        await clearCache(stateDir);
        throw err;
      }
      const cached = await readCache(stateDir);
      if (cached) return cached.vault; // phone unreachable → encrypted cache (may be stale)
      throw err;                        // no phone + no cache → cannot serve
    }
  }

  const path = resolveSourcePath(baseDir);
  let raw;
  try {
    raw = await readFile(path, 'utf8');
  } catch {
    // Fall back to the shipped sample so a fresh checkout runs out of the box.
    raw = await readFile(resolve(baseDir, 'sample-fingerprint.json'), 'utf8');
  }
  const vd = JSON.parse(raw);
  if (!vd || typeof vd !== 'object' || !vd.phaedo_fingerprint) {
    throw new Error(`Fingerprint source at ${path} is missing phaedo_fingerprint.`);
  }
  return vd;
}
