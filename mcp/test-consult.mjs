#!/usr/bin/env node
// Self-tests for the §10 consultation engine (consult.js) — hardened: realistic
// interview-text fixtures (keyword scan), relevance scoping, coverage→deference,
// validation, the §10.4 boundary, AND the model-judge path (mocked) + fallback.
// Run: node test-consult.mjs   (or npm run smoke:consult)

import assert from 'assert';
import { buildConsultationResponse, resolveConsultation, consultOptsFromEnv, CONSULTATION_TYPES } from './consult.js';
import { PhaedoError } from './projection.js';

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); pass++; };

// ── Fixtures (interview-answer TEXT, the realistic shape — no clean dimension id) ─
const cautious = { phaedo_fingerprint: { persona_strength: 0.7, layers: {
  decision_and_risk: { responses: [
    { answer: 'Quality over speed' },
    { answer: 'Accuracy over speed; Thoroughness over simplicity' },
    { answer: 'For decisions I cannot undo I get much more cautious and seek more input' },
  ], summary: 'Evidence bar: high' },
  behavioral: { responses: [
    { answer: 'Make sure I have covered the main risks before committing' },
    { answer: 'Ask a clarifying question before doing anything' },
  ] },
} } };

const fast = { phaedo_fingerprint: { persona_strength: 0.6, layers: {
  decision_and_risk: { responses: [
    { answer: 'Speed over quality' },
    { answer: 'For decisions I cannot undo my style is consistent regardless' },
  ] },
  behavioral: { responses: [
    { answer: 'Act on the best signal available and adjust as I learn' },
    { answer: 'Make a reasonable assumption silently and proceed' },
  ] },
} } };

// Also prove the §4.2 signals[].field path (not just text scan).
const cautiousSignals = { phaedo_fingerprint: { persona_strength: 0.6, layers: {
  decision_and_risk: { signals: [
    { field: 'reversible_vs_irreversible', value: 'more_cautious', polarity: 'positive' },
    { field: 'speed_vs_quality', value: 'quality over speed', polarity: 'positive' },
  ] },
  behavioral: { signals: [{ field: 'decision_threshold', value: 'cover_risks', polarity: 'positive' }] },
} } };

const sparse = { phaedo_fingerprint: { persona_strength: 0.3, layers: { surface: { responses: [] } } } };

const RESPONSE_KEYS = ['phaedo_response_version', 'request_type', 'consultation_type', 'signal', 'confidence', 'rationale_hint', 'deference_level'].sort();
const SIGNALS = ['proceed', 'proceed_with_note', 'clarify', 'escalate', 'decline', 'insufficient_signal'];

function assertShape(r, type) {
  ok(Object.keys(r).sort().join(',') === RESPONSE_KEYS.join(','), `${type}: response keys are exactly §10.3 (got ${Object.keys(r).join(',')})`);
  ok(r.request_type === 'consultation' && r.consultation_type === type, `${type}: type echoed`);
  ok(SIGNALS.includes(r.signal), `${type}: signal in enum (${r.signal})`);
  ok(typeof r.confidence === 'number' && r.confidence >= 0 && r.confidence <= 1, `${type}: confidence in [0,1]`);
  ok(['high', 'medium', 'low'].includes(r.deference_level), `${type}: deference in enum`);
  ok(typeof r.rationale_hint === 'string' && r.rationale_hint.length > 0 && r.rationale_hint.length <= 280, `${type}: rationale_hint short string`);
}

// ── Rule engine over realistic TEXT (the hardening) ───────────────────────────
console.log('\nkeyword-scan over interview text');
const irreversibleHighEv = { consultation_type: 'action_approval', action_descriptor: { domain: 'financial', reversible: false, magnitude: 'high' }, context: { evidence_provided: ['invoice', 'po_match'] } };
const r1 = buildConsultationResponse(cautious, irreversibleHighEv);
assertShape(r1, 'action_approval');
ok(r1.signal === 'escalate', `cautious(text) + irreversible/high + evidence → escalate (got ${r1.signal})`);
ok(r1.deference_level === 'high', `full coverage + strong persona → high deference (got ${r1.deference_level})`);
ok(buildConsultationResponse(cautious, { consultation_type: 'action_approval', action_descriptor: { reversible: false, magnitude: 'high' }, context: {} }).signal === 'clarify', 'cautious + irreversible/high + THIN evidence → clarify');
ok(buildConsultationResponse(fast, { consultation_type: 'action_approval', action_descriptor: { reversible: true, magnitude: 'low' } }).signal === 'proceed', 'fast(text) + reversible/low → proceed');
ok(buildConsultationResponse(cautious, { consultation_type: 'action_approval', action_descriptor: { reversible: true, magnitude: 'low' } }).signal === 'proceed_with_note', 'cautious + reversible/low → proceed_with_note');
ok(buildConsultationResponse(fast, irreversibleHighEv).signal === 'proceed_with_note', 'fast + irreversible/high → proceed_with_note (flag, not block)');

console.log('\n§4.2 signals path');
ok(buildConsultationResponse(cautiousSignals, irreversibleHighEv).signal === 'escalate', 'cautious(signals) + irreversible/high + evidence → escalate');

console.log('\nother types');
const dr = buildConsultationResponse(cautious, { consultation_type: 'domain_risk_check', action_descriptor: { domain: 'immigration' } });
assertShape(dr, 'domain_risk_check');
ok(dr.signal === 'clarify' && /immigration/.test(dr.rationale_hint), 'domain_risk_check: high-bar → clarify, names domain');
ok(buildConsultationResponse(fast, { consultation_type: 'domain_risk_check' }).signal === 'proceed', 'domain_risk_check: fast → proceed');
const ed = buildConsultationResponse(cautious, { consultation_type: 'escalation_default' });
assertShape(ed, 'escalation_default');
ok(ed.signal === 'clarify', 'escalation_default: ask_first → clarify');

console.log('\nvoice_draft (redirect)');
const vdr = buildConsultationResponse(cautious, { consultation_type: 'voice_draft' });
assertShape(vdr, 'voice_draft');
ok(vdr.signal === 'clarify' && vdr.deference_level === 'low' && /phaedo_request_injection/.test(vdr.rationale_hint), 'voice_draft → low-conf redirect to injection');

// ── §10.4 boundary ────────────────────────────────────────────────────────────
console.log('\nboundary (§10.4)');
for (const type of CONSULTATION_TYPES) {
  const blob = JSON.stringify(buildConsultationResponse(cautious, { consultation_type: type, action_descriptor: { reversible: false, magnitude: 'high' } }));
  ok(!/"layers"|"signals"|phaedo_fingerprint|persona_strength|"polarity"|covered the main risks|much more cautious/.test(blob), `${type}: no raw layer/fingerprint content`);
}

// ── calibration / scoping ─────────────────────────────────────────────────────
console.log('\ncalibration (relevant coverage → deference)');
const cov = buildConsultationResponse(cautious, { consultation_type: 'action_approval', action_descriptor: { reversible: true, magnitude: 'low' } });
ok(cov.deference_level !== undefined && cov.signal === 'proceed_with_note', 'covered fingerprint → real signal (not abstain)');

// ── abstain floor (§10.3 insufficient_signal, proposal 0001) ──────────────────
console.log('\nabstain floor (insufficient_signal)');
const sp = buildConsultationResponse(sparse, { consultation_type: 'action_approval', action_descriptor: { reversible: true, magnitude: 'low' } });
assertShape(sp, 'action_approval');
ok(sp.signal === 'insufficient_signal' && sp.deference_level === 'low', 'zero-coverage fingerprint → insufficient_signal @ low deference');
// abstain even when the action is structurally risky — structural safety is an
// authored-policy concern, not a fabricated pattern (the next test proves policy wins).
const spRisky = buildConsultationResponse(sparse, { consultation_type: 'action_approval', action_descriptor: { domain: 'financial', reversible: false, magnitude: 'high' }, context: { evidence_provided: ['x'] } });
ok(spRisky.signal === 'insufficient_signal', 'no coverage + irreversible/high → abstains (does not fabricate escalate)');
// fingerprint present but no decision/risk layer → abstain (empty-layers case)
const emptyLayers = { phaedo_fingerprint: { persona_strength: 0.5, layers: {} } };
ok(buildConsultationResponse(emptyLayers, { consultation_type: 'domain_risk_check', action_descriptor: { domain: 'legal' } }).signal === 'insufficient_signal', 'empty layers → domain_risk_check abstains');
// voice_draft never abstains (it is a redirect, not a decision)
ok(buildConsultationResponse(sparse, { consultation_type: 'voice_draft' }).signal === 'clarify', 'voice_draft never abstains (redirect)');
// authored policy overrides an abstain — a standing guardrail wins even with no signal
const forceEscalate = [{ id: 'irrev-spend', match: { domains: ['financial'], reversible: false }, effect: 'escalate', note: 'Irreversible money goes to a human' }];
const ov = buildConsultationResponse({ phaedo_fingerprint: { ...sparse.phaedo_fingerprint, consult_policies: forceEscalate } }, { consultation_type: 'action_approval', action_descriptor: { domain: 'financial', reversible: false, magnitude: 'high' } });
ok(ov.signal === 'escalate' && ov.deference_level === 'high' && /standing rule/i.test(ov.rationale_hint), 'authored policy overrides abstain → escalate @ high');
// the abstain response leaks no layer/fingerprint content (§10.4)
ok(!/"layers"|persona_strength|phaedo_fingerprint/.test(JSON.stringify(sp)), 'abstain response leaks no layer content');

// ── per-signal confidence (track b): confidence VARIES with signal strength ───
console.log('\nper-signal confidence (signal strength → confidence)');
const mkDR = (sigs, behav) => ({ phaedo_fingerprint: { persona_strength: 0.7, layers: {
  decision_and_risk: sigs, behavioral: behav,
} } });
const strongObs = mkDR(
  { signals: [
    { field: 'reversible_vs_irreversible', value: 'more_cautious', polarity: 'positive', confidence: 0.9, source: 'extraction' },
    { field: 'evidence_bar', value: 'accuracy over speed', polarity: 'positive', confidence: 0.88, source: 'extraction' },
  ] },
  { signals: [{ field: 'decision_threshold', value: 'cover_risks', polarity: 'positive', confidence: 0.85, source: 'extraction' }] },
);
const weakObs = mkDR(
  { signals: [
    { field: 'reversible_vs_irreversible', value: 'more_cautious', polarity: 'positive', confidence: 0.32, source: 'extraction' },
    { field: 'evidence_bar', value: 'accuracy over speed', polarity: 'positive', confidence: 0.3, source: 'extraction' },
  ] },
  { signals: [{ field: 'decision_threshold', value: 'cover_risks', polarity: 'positive', confidence: 0.3, source: 'extraction' }] },
);
const textOnly = mkDR(
  { responses: [{ answer: 'For decisions I cannot undo I get much more cautious and seek more input' }, { answer: 'Accuracy over speed; Thoroughness over simplicity' }] },
  { responses: [{ answer: 'Make sure I have covered the main risks before committing' }] },
);
const cStrong = buildConsultationResponse(strongObs, irreversibleHighEv);
const cWeak = buildConsultationResponse(weakObs, irreversibleHighEv);
const cText = buildConsultationResponse(textOnly, irreversibleHighEv);
ok(cStrong.signal === 'escalate' && cWeak.signal === 'escalate' && cText.signal === 'escalate', 'same signal across the three (only confidence should differ)');
ok(cStrong.confidence > cText.confidence, `strong observed > text-only (${cStrong.confidence} > ${cText.confidence})`);
ok(cText.confidence > cWeak.confidence, `text-only > weak observed (${cText.confidence} > ${cWeak.confidence})`);
ok(cStrong.confidence > cWeak.confidence + 0.15, 'strong vs weak signals move confidence materially (not pinned)');
ok(cStrong.deference_level === cWeak.deference_level, 'deference_level stays breadth-driven (unchanged by per-signal confidence)');

// ── purity: the core does no network/IO (call it with fetch removed) ──────────
console.log('\npurity (core is synchronous, no network)');
{
  const savedFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('core must not touch the network'); };
  try {
    const pr = buildConsultationResponse(cautious, irreversibleHighEv);
    ok(pr.signal === 'escalate', 'resolveConsultationCore resolves with global fetch disabled (pure)');
  } finally { globalThis.fetch = savedFetch; }
}

// ── validation / normalization (§10.2) ────────────────────────────────────────
console.log('\nvalidation / normalization');
ok(buildConsultationResponse(cautious, { consultation_type: 'action_approval', action_descriptor: { reversible: false, magnitude: 'HIGH' }, context: { evidence_provided: ['x'] } }).signal === 'escalate', 'magnitude is case-insensitive');
let threw = null; try { buildConsultationResponse(cautious, { consultation_type: 'action_approval', action_descriptor: { magnitude: 'huge' } }); } catch (e) { threw = e; }
ok(threw instanceof PhaedoError && threw.code === 'request_malformed', 'bad magnitude → request_malformed');
ok(buildConsultationResponse(cautious, { consultation_type: 'action_approval' }).signal !== undefined, 'missing action_descriptor still resolves');
threw = null; try { buildConsultationResponse(cautious, { consultation_type: 'nope' }); } catch (e) { threw = e; }
ok(threw instanceof PhaedoError && threw.code === 'request_malformed', 'unknown type → request_malformed');
threw = null; try { buildConsultationResponse({}, { consultation_type: 'action_approval' }); } catch (e) { threw = e; }
ok(threw instanceof PhaedoError && threw.code === 'decryption_failed', 'no fingerprint → decryption_failed');

// ── vd contract guard (M0.4): breach → structured error; weird-but-valid → resolves ─
console.log('\nvd contract guard (M0.4)');
// Type BREACHES of the documented vd shape are producer bugs → a structured
// PhaedoError naming the field, never a silent partial resolution (brief M0.3/0.4).
for (const [breach, field] of [
  [{ phaedo_fingerprint: { layers: null } }, 'layers'],
  [{ phaedo_fingerprint: { persona_strength: 'nan', layers: {} } }, 'persona_strength'],
  [{ phaedo_fingerprint: { layers: { surface: 'nope' } } }, 'layer "surface"'],
  [{ phaedo_fingerprint: { layers: {} }, phaedo_session_metrics: 5 }, 'phaedo_session_metrics'],
]) {
  let e = null; try { buildConsultationResponse(breach, { consultation_type: 'action_approval' }); } catch (x) { e = x; }
  ok(e instanceof PhaedoError && e.code === 'internal_error' && e.message.includes(field), `vd breach → internal_error naming "${field}"`);
}
// Weird-but-CONFORMING content (odd signal values, empty objects) still resolves —
// the guard rejects type breaches of the contract, not strange-but-legal data.
const weirdOk = { phaedo_fingerprint: { layers: { decision_and_risk: { signals: [{ value: null }], responses: [{}] } } } };
const rw = buildConsultationResponse(weirdOk, { consultation_type: 'action_approval', action_descriptor: { reversible: false, magnitude: 'high' } });
ok(SIGNALS.includes(rw.signal) && rw.deference_level === 'low', 'conforming-but-weird content → valid signal, low deference');
// The async wrapper guards too (before the model judge would see the payload).
{
  let e = null;
  try { await resolveConsultation({ phaedo_fingerprint: { layers: null } }, { consultation_type: 'action_approval' }, { model: 'x', modelUrl: 'http://localhost:1' }); } catch (x) { e = x; }
  ok(e instanceof PhaedoError && e.code === 'internal_error', 'async wrapper rejects a vd breach before the model judge');
}

// ── model judge (mocked) + fallback ───────────────────────────────────────────
console.log('\nmodel judge (mocked) + fallback');
const realFetch = globalThis.fetch;
const opts = { model: 'test-judge', modelUrl: 'http://localhost:11434', timeoutMs: 2000 };

globalThis.fetch = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: 'Here you go: {"signal":"decline","confidence":0.9,"rationale_hint":"Pattern opposes this action.","deference_level":"high"}' } }] }) });
let mr = await resolveConsultation(cautious, irreversibleHighEv, opts);
assertShape(mr, 'action_approval');
ok(mr.signal === 'decline' && mr.deference_level === 'high', 'model judge result used (parsed from noisy output)');
ok(!/"layers"|persona_strength/.test(JSON.stringify(mr)), 'model judge response leaks no layer content');

globalThis.fetch = async () => ({ ok: false, status: 500, json: async () => ({}) });
mr = await resolveConsultation(cautious, irreversibleHighEv, opts);
ok(mr.signal === 'escalate', 'model endpoint 5xx → falls back to rule engine (escalate)');

globalThis.fetch = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: 'no json here' } }] }) });
mr = await resolveConsultation(cautious, irreversibleHighEv, opts);
ok(mr.signal === 'escalate', 'unparseable model output → rule fallback');

globalThis.fetch = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: '{"signal":"banana","confidence":2,"rationale_hint":"x","deference_level":"high"}' } }] }) });
mr = await resolveConsultation(cautious, irreversibleHighEv, opts);
ok(mr.signal === 'escalate', 'invalid model signal → rule fallback');

// no model configured → rule path
mr = await resolveConsultation(cautious, irreversibleHighEv, { model: null });
ok(mr.signal === 'escalate', 'no model configured → rule engine');
globalThis.fetch = realFetch;

console.log('\nconsultOptsFromEnv');
ok(consultOptsFromEnv({}).model === null && consultOptsFromEnv({}).modelUrl.includes('11434'), 'default: model off, local Ollama url');
ok(consultOptsFromEnv({ PHAEDO_CONSULT_MODEL: 'llama3.1:8b' }).model === 'llama3.1:8b', 'PHAEDO_CONSULT_MODEL opts in');

console.log(`\n✓ consult: ${pass} checks passed`);
