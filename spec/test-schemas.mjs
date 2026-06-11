#!/usr/bin/env node
// Ties the published JSON Schemas to the reference implementation: the consult
// engine's real output must satisfy the response schema, and the shipped sample
// policy must satisfy the policy schema. No JSON-Schema engine (zero deps) — a
// focused check of the contract (required keys, enums, bounds) that would actually
// drift. Run: node spec/test-schemas.mjs

import assert from 'assert';
import { readFileSync, existsSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import { buildConsultationResponse, checkAuthorization } from '../mcp/consult.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const load = (p) => JSON.parse(readFileSync(resolve(HERE, p), 'utf8'));
let pass = 0;
const ok = (c, m) => { assert.ok(c, m); pass++; };
const enumOf = (schema, path) => path.split('.').reduce((o, k) => o[k], schema).enum;

// ── consultation-response.schema.json ↔ live engine output ────────────────────
console.log('\nconsultation-response schema ↔ engine');
const respSchema = load('schemas/consultation-response.schema.json');
const required = respSchema.required;
const signalEnum = enumOf(respSchema, 'properties.signal');
const defEnum = enumOf(respSchema, 'properties.deference_level');
ok(signalEnum.join(',') === 'proceed,proceed_with_note,clarify,escalate,decline,insufficient_signal', 'response signal enum is the 6 §10.3 signals (incl. insufficient_signal abstain)');
// the engine can actually emit the abstain signal (a zero-coverage fingerprint)
const abstain = buildConsultationResponse({ phaedo_fingerprint: { persona_strength: 0.3, layers: {} } }, { consultation_type: 'action_approval', action_descriptor: { domain: 'x', reversible: false, magnitude: 'high' } });
ok(abstain.signal === 'insufficient_signal' && signalEnum.includes(abstain.signal), 'engine emits insufficient_signal and it ∈ schema enum');

const fp = { phaedo_fingerprint: { persona_strength: 0.6, layers: {
  decision_and_risk: { responses: [{ answer: 'Quality over speed' }, { answer: 'much more cautious and seek more input' }] },
  behavioral: { responses: [{ answer: 'covered the main risks' }, { answer: 'ask a clarifying question' }] },
} } };
for (const t of ['action_approval', 'domain_risk_check', 'escalation_default', 'voice_draft']) {
  const r = buildConsultationResponse(fp, { consultation_type: t, action_descriptor: { domain: 'finance', reversible: false, magnitude: 'high' } });
  ok(required.every((k) => k in r), `${t}: response has all required keys`);
  ok(Object.keys(r).every((k) => respSchema.properties[k]), `${t}: response has no keys outside the schema (additionalProperties:false)`);
  ok(signalEnum.includes(r.signal), `${t}: signal ∈ schema enum`);
  ok(defEnum.includes(r.deference_level), `${t}: deference ∈ schema enum`);
  ok(typeof r.confidence === 'number' && r.confidence >= 0 && r.confidence <= 1, `${t}: confidence in [0,1]`);
  ok(typeof r.rationale_hint === 'string' && r.rationale_hint.length <= respSchema.properties.rationale_hint.maxLength, `${t}: rationale_hint within maxLength`);
}

// ── consultation-policy.schema.json ↔ shipped sample ──────────────────────────
console.log('\nconsultation-policy schema ↔ sample');
const polSchema = load('schemas/consultation-policy.schema.json');
const effectEnum = polSchema.properties.rules.items.properties.effect.enum;
ok(effectEnum.join(',') === 'escalate,require_human,decline,autoproceed,bias_cautious,bias_bold', 'policy effect enum matches the engine');
ok('amount_gt' in polSchema.properties.rules.items.properties.match.properties, 'policy schema defines the amount_gt numeric threshold (§10.5 authorizations)');
const sample = load('../mcp/consult-policies.sample.json');
ok(Array.isArray(sample.rules) && sample.rules.length > 0, 'sample policy has rules');
ok(sample.rules.some((r) => typeof (r.match || {}).amount_gt === 'number'), 'sample includes a numeric-threshold authorization (amount_gt)');
const magEnum = polSchema.properties.rules.items.properties.match.properties.magnitude_max.enum;
for (const r of sample.rules) {
  ok('effect' in r, `rule ${r.id || '?'}: has required 'effect'`);
  ok(effectEnum.includes(r.effect), `rule ${r.id || '?'}: effect ∈ enum (${r.effect})`);
  const m = r.match || {};
  if (m.magnitude_min) ok(magEnum.includes(m.magnitude_min), `rule ${r.id}: magnitude_min ∈ enum`);
  if (m.magnitude_max) ok(magEnum.includes(m.magnitude_max), `rule ${r.id}: magnitude_max ∈ enum`);
  if ('reversible' in m) ok(typeof m.reversible === 'boolean', `rule ${r.id}: reversible is boolean`);
  if ('amount_gt' in m) ok(typeof m.amount_gt === 'number', `rule ${r.id}: amount_gt is a number`);
}

// ── authorization-check-response.schema.json ↔ live engine output (M3) ────────
console.log('\nauthorization-check-response schema ↔ engine');
const acSchema = load('schemas/authorization-check-response.schema.json');
const acReq = acSchema.required;
const acFp = (rules) => ({ phaedo_fingerprint: { persona_strength: 0.6, consult_policies: { version: '0.1', rules },
  layers: { decision_and_risk: { responses: [{ answer: 'much more cautious and seek more input' }] } } } });
const acRule = [{ id: 'spend', match: { domains: ['financial'], reversible: false, amount_gt: 5000 }, effect: 'escalate', note: 'big spend' }];
for (const [label, ac] of [
  ['matched', checkAuthorization(acFp(acRule), { consultation_type: 'action_approval', action_descriptor: { domain: 'financial', reversible: false, amount: 12000 } })],
  ['no-match', checkAuthorization(acFp([]), { consultation_type: 'action_approval', action_descriptor: { domain: 'cooking' } })],
]) {
  ok(acReq.every((k) => k in ac), `auth-check ${label}: has all required keys`);
  ok(Object.keys(ac).every((k) => acSchema.properties[k]), `auth-check ${label}: no keys outside schema (additionalProperties:false)`);
  ok(acSchema.properties.signal.enum.includes(ac.signal), `auth-check ${label}: signal ∈ schema enum (incl. null)`);
  ok(ac.rationale_hint.length <= acSchema.properties.rationale_hint.maxLength, `auth-check ${label}: rationale_hint within maxLength`);
}

// ── consultation-request.schema.json sanity ───────────────────────────────────
console.log('\nconsultation-request schema');
const reqSchema = load('schemas/consultation-request.schema.json');
ok(reqSchema.required.includes('consultation_type'), 'request requires consultation_type');
ok(enumOf(reqSchema, 'properties.consultation_type').length === 4, 'request consultation_type enum has the 4 types');

// ── consultation-receipt.schema.json ↔ the real buildReceipt (M4, §10.6) ──────
console.log('\nconsultation-receipt schema ↔ engine');
{
  const rSchema = load('schemas/consultation-receipt.schema.json');
  const { buildReceipt } = await import('../mcp/receipts.js');
  const receipt = buildReceipt({
    via: 'phaedo_consult', agentId: 'spec-test',
    request: { consultation_type: 'action_approval', action_descriptor: { domain: 'financial', reversible: false, magnitude: 'high', amount: 12000, summary: 'x' } },
    response: { signal: 'escalate', confidence: 0.78, deference_level: 'high' },
  });
  ok(rSchema.required.every((k) => k in receipt), 'receipt has all required keys');
  ok(Object.keys(receipt).every((k) => rSchema.properties[k]), 'receipt has no keys outside the schema (additionalProperties:false)');
  ok(rSchema.properties.via.enum.includes(receipt.via), 'via ∈ schema enum');
  ok(receipt.user_action === null && rSchema.properties.user_action.enum.includes(null), 'user_action null at write, null ∈ enum');
  ok(Object.keys(receipt.response).sort().join(',') === rSchema.properties.response.required.sort().join(','), 'response carries exactly the signal fields');
  ok(!JSON.stringify(receipt).includes('rationale'), 'receipt stores no rationale/hint text');
}

// ── vault-data.schema.json ↔ the runtime guards (M0.2, informative) ───────────
console.log('\nvault-data schema ↔ runtime guards');
const vdSchema = load('schemas/vault-data.schema.json');
const VD_KEYS = ['phaedo_fingerprint', 'phaedo_behavioral_signals', 'phaedo_linguistic_profile', 'phaedo_session_metrics'];
ok(Object.keys(vdSchema.properties).sort().join(',') === [...VD_KEYS].sort().join(','), 'vd schema documents exactly the 4 wrapper keys');
ok(!vdSchema.required, 'vd schema has no required keys (an empty vault is legitimate)');
ok(/INFORMATIVE/.test(vdSchema.title), 'vd schema is marked INFORMATIVE (not a wire artifact)');
{
  const { validateVaultShape } = await import('../mcp/consult-core.js');
  const { readdirSync } = await import('fs');
  // The snapshot fixture corpus lives in the (private) monorepo's scripts/; in the
  // public phaedo-mcp repo, validate the guard + the shipped sample instead.
  const fixDir = resolve(HERE, '..', 'scripts', 'fixtures', 'context-block');
  if (existsSync(fixDir)) {
    const fixtures = readdirSync(fixDir).filter((f) => f.endsWith('.vd.json'));
    ok(fixtures.length >= 5, 'fixture corpus present (≥5 payloads)');
    for (const f of fixtures) {
      const vd = JSON.parse(readFileSync(resolve(fixDir, f), 'utf8'));
      ok(validateVaultShape(vd).length === 0, `${f}: conforms to the vd contract`);
      ok(Object.keys(vd).every((k) => VD_KEYS.includes(k)), `${f}: uses only documented wrapper keys`);
    }
  } else {
    const sample = load('../mcp/sample-fingerprint.json');
    ok(validateVaultShape(sample).length === 0, 'shipped sample conforms to the vd contract');
    ok(Object.keys(sample).every((k) => VD_KEYS.includes(k)), 'sample uses only documented wrapper keys');
  }
  ok(validateVaultShape({ phaedo_fingerprint: { layers: null } }).length > 0, 'guard rejects a type breach (layers: null)');
}

// ── decision-risk-signal.schema.json ↔ what extraction emits (0002, §4.2.7) ───
// The producer side lives in the (private) extraction pipeline — present in the
// monorepo, absent in the public phaedo-mcp repo. Skip the producer↔schema tie
// when extraction/ isn't checked out; the schema itself is still validated above.
if (existsSync(resolve(HERE, '../extraction/fingerprint-update.js'))) {
  console.log('\ndecision-risk-signal schema ↔ extraction emission');
  const drSchema = load('schemas/decision-risk-signal.schema.json');
  const { buildFingerprintUpdate } = await import('../extraction/fingerprint-update.js');
  const u = buildFingerprintUpdate([
    { layer: 'decision_and_risk', field: 'evidence_threshold', polarity: 'positive', value: 0.8, confidence: 0.7, source: 'extraction' },
  ], { sessionId: 's', now: '2026-06-10T00:00:00Z' });
  const sig = u.decision_and_risk.signals[0];
  ok(drSchema.required.every((k) => k in sig), 'emitted D&R signal has all required 0002 keys');
  ok(sig.dimension === 'evidence_threshold' && sig.field === sig.dimension, 'dimension == field');
  ok(drSchema.properties.evidence_basis.enum.includes(sig.evidence_basis), 'evidence_basis ∈ schema enum');
  ok(drSchema.properties.polarity.enum.includes(sig.polarity), 'polarity ∈ schema enum');
  ok(typeof sig.confidence === 'number' && sig.confidence >= 0 && sig.confidence <= 1, 'confidence in [0,1]');
}

// ── fingerprint.schema.json sanity ────────────────────────────────────────────
console.log('\nfingerprint schema');
const fpSchema = load('schemas/fingerprint.schema.json');
ok(fpSchema.required.includes('phaedo_fingerprint'), 'fingerprint schema requires phaedo_fingerprint');
ok(fpSchema.properties.phaedo_fingerprint.properties.layers, 'fingerprint schema defines layers');
ok(!!fpSchema.$defs.signal && !!fpSchema.$defs.layer, 'fingerprint schema defines layer + signal');

console.log(`\n✓ spec schemas: ${pass} checks passed`);
