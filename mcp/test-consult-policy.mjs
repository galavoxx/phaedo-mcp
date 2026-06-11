#!/usr/bin/env node
// Self-tests for per-domain deference policies (consult-policy.js) + their
// integration into the consult engine. Run: node test-consult-policy.mjs
// (or npm run smoke:policy)

import assert from 'assert';
import { normalizePolicies, applyPolicies, matchAuthorization } from './consult-policy.js';
import { buildConsultationResponse, checkAuthorization } from './consult.js';

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); pass++; };

const base = (signal = 'proceed', deference = 'medium') => ({
  phaedo_response_version: '0.1', request_type: 'consultation', consultation_type: 'action_approval',
  signal, confidence: 0.5, rationale_hint: 'base hint', deference_level: deference,
});
const n = (over = {}) => ({ type: 'action_approval', domain: undefined, magnitude: 'medium', reversible: undefined, ...over });
const KEYS = ['phaedo_response_version', 'request_type', 'consultation_type', 'signal', 'confidence', 'rationale_hint', 'deference_level'].sort();

// ── normalizePolicies ─────────────────────────────────────────────────────────
console.log('\nnormalizePolicies');
const norm = normalizePolicies({ rules: [
  { id: 'a', match: { domains: ['Financial', 'LEGAL'], reversible: false }, effect: 'escalate', note: 'x' },
  { effect: 'bogus_effect' },                 // skipped (unknown effect)
  'not an object',                            // skipped
  { match: { magnitude_max: 'medium' }, effect: 'autoproceed' },
] });
ok(norm.length === 2, `skips malformed/unknown (got ${norm.length})`);
ok(norm[0].domains.join(',') === 'financial,legal', 'domains lowercased');
ok(norm[0].reversible === false, 'reversible parsed');
ok(norm[1].magMax === 1, 'magnitude_max → rank');
ok(normalizePolicies([{ match: {}, effect: 'decline' }]).length === 1, 'accepts array form');
ok(normalizePolicies(null).length === 0 && normalizePolicies('x').length === 0, 'garbage → []');

// ── applyPolicies: FORCE effects override the inferred signal ─────────────────
console.log('\napplyPolicies — force');
const escalateRule = normalizePolicies([{ match: { domains: ['financial', 'legal'], reversible: false }, effect: 'escalate', note: 'Always surface irreversible money/legal' }]);
let r = applyPolicies(base('proceed'), n({ domain: 'financial', magnitude: 'high', reversible: false }), escalateRule);
ok(r.signal === 'escalate' && r.deference_level === 'high', 'escalate rule forces escalate@high over inferred proceed');
ok(/standing rule/i.test(r.rationale_hint) && /money\/legal/.test(r.rationale_hint), 'rationale_hint carries policy provenance');
ok(Object.keys(r).sort().join(',') === KEYS.join(','), 'response keeps exactly the §10.3 shape (no leaked fields)');

const autoRule = normalizePolicies([{ match: { domains: ['writing', 'draft', 'email'], magnitude_max: 'medium', reversible: true }, effect: 'autoproceed' }]);
r = applyPolicies(base('clarify'), n({ domain: 'draft email', magnitude: 'low', reversible: true }), autoRule);
ok(r.signal === 'proceed' && r.deference_level === 'high', 'autoproceed forces proceed@high on low-stakes writing (even over a cautious base)');

const declineRule = normalizePolicies([{ match: { domains: ['crypto'] }, effect: 'decline', note: 'No speculative crypto' }]);
ok(applyPolicies(base('proceed'), n({ domain: 'crypto trade' }), declineRule).signal === 'decline', 'decline rule forces decline');

// authored authorization → confidence 1.0 (deterministic pre-decision)
ok(applyPolicies(base('proceed'), n({ domain: 'financial', magnitude: 'high', reversible: false }), escalateRule).confidence === 1.0, 'force effect sets confidence 1.0 (authored authorization)');

// ── numeric threshold (amount_gt) — "escalate spend over $5,000" ──────────────
console.log('\namount_gt (numeric authorization)');
const overFiveK = normalizePolicies([{ match: { domains: ['financial', 'spend'], reversible: false, amount_gt: 5000 }, effect: 'escalate', note: 'Big irreversible spend goes to a human' }]);
ok(normalizePolicies([{ match: { amount_gt: 5000 }, effect: 'escalate' }])[0].amountGt === 5000, 'amount_gt parsed onto the rule');
ok(applyPolicies(base('proceed'), n({ domain: 'financial', reversible: false, amount: 12000 }), overFiveK).signal === 'escalate', 'amount over threshold → escalate');
ok(applyPolicies(base('proceed'), n({ domain: 'financial', reversible: false, amount: 2000 }), overFiveK).signal === 'proceed', 'amount under threshold → no match (inferred stands)');
ok(applyPolicies(base('proceed'), n({ domain: 'financial', reversible: false }), overFiveK).signal === 'proceed', 'no amount on the action → threshold rule does not fire');
ok(applyPolicies(base('proceed'), n({ domain: 'financial', reversible: false, amount: 5000 }), overFiveK).signal === 'proceed', 'amount equal to threshold → not strictly greater → no match');

// ── matching constraints ──────────────────────────────────────────────────────
console.log('\nmatching');
ok(applyPolicies(base('proceed'), n({ domain: 'cooking' }), escalateRule).signal === 'proceed', 'no domain match → passthrough');
ok(applyPolicies(base('proceed'), n({ domain: 'financial', reversible: true }), escalateRule).signal === 'proceed', 'reversible mismatch → no match');
ok(applyPolicies(base('proceed'), n({ domain: 'writing', magnitude: 'high', reversible: true }), autoRule).signal === 'proceed', 'magnitude_max excludes high → no match (base unchanged)');
ok(applyPolicies(base('proceed'), n({ domain: 'writing', magnitude: 'high', reversible: true }), autoRule).signal === 'proceed', 'over-magnitude writing not auto-proceeded');

// ── bias (nudge one step) ─────────────────────────────────────────────────────
console.log('\nbias');
const biasC = normalizePolicies([{ match: { domains: ['email'] }, effect: 'bias_cautious' }]);
ok(applyPolicies(base('proceed'), n({ domain: 'email' }), biasC).signal === 'proceed_with_note', 'bias_cautious nudges proceed → proceed_with_note');
const biasB = normalizePolicies([{ match: { domains: ['email'] }, effect: 'bias_bold' }]);
ok(applyPolicies(base('escalate'), n({ domain: 'email' }), biasB).signal === 'clarify', 'bias_bold nudges escalate → clarify');
ok(applyPolicies(base('decline'), n({ domain: 'email' }), biasC).signal === 'decline', 'bias does not move decline (off-ladder)');

// ── voice_draft never overridden ──────────────────────────────────────────────
console.log('\nvoice_draft guard');
ok(applyPolicies(base('clarify'), n({ type: 'voice_draft', domain: 'financial', reversible: false }), escalateRule).signal === 'clarify', 'voice_draft never policy-overridden');

// ── empty / no policies ───────────────────────────────────────────────────────
ok(applyPolicies(base('proceed'), n({ domain: 'financial', reversible: false }), []).signal === 'proceed', 'no policies → passthrough');

// ── integration: portable vault policies via buildConsultationResponse ────────
console.log('\nintegration (portable vault policies)');
// A "fast" fingerprint that would infer proceed on a reversible/low action…
const fastFp = { phaedo_fingerprint: { persona_strength: 0.6, layers: {
  decision_and_risk: { responses: [{ answer: 'Speed over quality' }] },
  behavioral: { responses: [{ answer: 'Act on the best signal available and adjust as I learn' }] },
} } };
// …but a portable standing rule forces escalate on irreversible spend.
fastFp.phaedo_consult_policies = { version: '0.1', rules: [
  { id: 'spend', match: { domains: ['spend', 'payment', 'financial'], reversible: false }, effect: 'escalate', note: 'Surface irreversible spend' },
] };
const ir = buildConsultationResponse(fastFp, { consultation_type: 'action_approval', action_descriptor: { domain: 'payment', reversible: false, magnitude: 'high' } });
ok(ir.signal === 'escalate', `vault policy overrides inferred signal end-to-end (got ${ir.signal})`);
ok(/standing rule/i.test(ir.rationale_hint), 'integration hint shows policy provenance');
// without the matching domain, the inferred (fast → proceed) stands
const rev = buildConsultationResponse(fastFp, { consultation_type: 'action_approval', action_descriptor: { domain: 'cooking', reversible: true, magnitude: 'low' } });
ok(rev.signal === 'proceed', 'non-matching action keeps the inferred signal');

// portability: policies INSIDE the fingerprint (phaedo_fingerprint.consult_policies)
// ride inner.data on the phone pull → reach the MCP server with no mobile change.
const inFp = { phaedo_fingerprint: { persona_strength: 0.6, consult_policies: { version: '0.1', rules: [
  { id: 'in-fp', match: { domains: ['legal'], reversible: false }, effect: 'escalate', note: 'irreversible legal → human' },
] }, layers: { decision_and_risk: { responses: [{ answer: 'Speed over quality' }] } } } };
const inFpR = buildConsultationResponse(inFp, { consultation_type: 'action_approval', action_descriptor: { domain: 'legal', reversible: false, magnitude: 'high' } });
ok(inFpR.signal === 'escalate', 'policy carried INSIDE the fingerprint applies (portable, no mobile change)');

// ── checkAuthorization: deterministic-only pre-flight (M3) ────────────────────
console.log('\ncheckAuthorization (deterministic pre-flight)');
const AC_KEYS = ['phaedo_response_version', 'request_type', 'consultation_type', 'authorization_matched', 'signal', 'rule_id', 'rationale_hint'].sort();
const acReq = (over = {}) => ({ consultation_type: 'action_approval', action_descriptor: over });
// a fingerprint with policies inside it + a CAUTIOUS pattern (would infer escalate)
const acFp = (rules) => ({ phaedo_fingerprint: { persona_strength: 0.7, consult_policies: { version: '0.1', rules },
  layers: { decision_and_risk: { responses: [{ answer: 'For decisions I cannot undo I get much more cautious and seek more input' }, { answer: 'Accuracy over speed; Thoroughness over simplicity' }] } } } });

const spendRule = [{ id: 'spend5k', match: { domains: ['financial', 'spend'], reversible: false, amount_gt: 5000 }, effect: 'escalate', note: 'Big irreversible spend goes to me' }];
let ac = checkAuthorization(acFp(spendRule), acReq({ domain: 'financial', reversible: false, amount: 12000 }));
ok(Object.keys(ac).sort().join(',') === AC_KEYS.join(','), 'auth-check has exactly its fixed shape (no leaked fields)');
ok(ac.request_type === 'authorization_check', 'auth-check request_type');
ok(ac.authorization_matched === true && ac.signal === 'escalate' && ac.rule_id === 'spend5k', 'matched authorization → escalate + rule_id');
ok(/standing rule/i.test(ac.rationale_hint), 'matched → provenance hint');

// DETERMINISTIC: same cautious fingerprint, NO policies → no authorization (it does
// NOT run inference, even though a full consult on this fingerprint would escalate).
ac = checkAuthorization(acFp([]), acReq({ domain: 'financial', reversible: false, amount: 12000 }));
ok(ac.authorization_matched === false && ac.signal === null && ac.rule_id === null, 'no policy → no authorization (skips inference)');
ok(/phaedo_consult/.test(ac.rationale_hint), 'no match → tells the agent to fall back to a full consult');
// prove the contrast: a full consult on that SAME fingerprint DOES infer escalate
// (with evidence provided) — so check_authorization returning no-match proves it skipped inference.
ok(buildConsultationResponse(acFp([]), { consultation_type: 'action_approval', action_descriptor: { domain: 'financial', reversible: false, amount: 12000, magnitude: 'high' }, context: { evidence_provided: ['x'] } }).signal === 'escalate', 'control: full consult infers escalate on the same fingerprint (so check_authorization truly skipped inference)');

// amount threshold respected (under → no match)
ok(checkAuthorization(acFp(spendRule), acReq({ domain: 'financial', reversible: false, amount: 2000 })).authorization_matched === false, 'under amount_gt → no authorization');
// bias rules are NOT authorizations
ok(checkAuthorization(acFp([{ match: { domains: ['financial'] }, effect: 'bias_cautious' }]), acReq({ domain: 'financial' })).authorization_matched === false, 'a bias rule is not an authorization');
// decline authorization
ok(checkAuthorization(acFp([{ id: 'no-email', match: { domains: ['email'] }, effect: 'decline', note: 'no autonomous email' }]), acReq({ domain: 'outbound email' })).signal === 'decline', 'decline authorization → signal decline');
// voice_draft is exempt
ok(checkAuthorization(acFp(spendRule), { consultation_type: 'voice_draft', action_descriptor: { domain: 'financial', reversible: false, amount: 12000 } }).authorization_matched === false, 'voice_draft is exempt from authorizations');
// §10.4 boundary: no layer/fingerprint content in the auth-check response
ok(!/"layers"|persona_strength|phaedo_fingerprint|cautious and seek/.test(JSON.stringify(ac)), 'auth-check leaks no layer content');
// matchAuthorization unit: returns the force rule (ignores bias precedence)
const ma = matchAuthorization({ type: 'action_approval', domain: 'financial', reversible: false, magnitude: 'high', amount: 9000 }, normalizePolicies(spendRule));
ok(ma && ma.signal === 'escalate' && ma.rule.id === 'spend5k', 'matchAuthorization returns the matched force rule');

console.log(`\n✓ consult-policy: ${pass} checks passed`);
