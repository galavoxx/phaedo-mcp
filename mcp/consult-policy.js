// Phaedo §10.5 consultation — standing authorizations / deference policies
// (user-authored guardrails).
//
// Lets the user PRE-DECIDE how consultation resolves for given domains / magnitudes
// / reversibility / numeric thresholds — e.g. "escalate any irreversible financial
// action over $5,000", "decline autonomous external email", "auto-proceed low-stakes
// writing". These are AUTHORED standing rules (§5-style: subject-confirmed, applied
// verbatim, not inferred), so a matched FORCE rule is an authorization: it OVERRIDES
// the inferred base signal and resolves the decision deterministically at
// confidence 1.0 / deference high — more authoritative than the inferred pattern.
// This is what makes consultation trustworthy enough to delegate. (Per the A→B fork
// decision, these live in the fingerprint — `phaedo_fingerprint.consult_policies` —
// for v0.1; the §5 User-Configuration home is the v0.2 destination. Extraction MUST
// NOT write this structure — locked by scripts/test_consult_policies_invariant.mjs.)
//
// Deterministic + local. PORTABLE: policies ride the vault as
// `phaedo_consult_policies` and travel with the user (authoring UI is a follow-up;
// a local JSON via PHAEDO_CONSULT_POLICIES works today for testing). §10.3 response
// shape is preserved — policy provenance goes in `rationale_hint` for transparency.

const MAG = { low: 0, medium: 1, high: 2 };
const LADDER = ['proceed', 'proceed_with_note', 'clarify', 'escalate']; // bold → cautious
// "Force" effects set the signal outright (the user's hard pre-decision) — these are
// the authorizations. (bias_* effects are soft nudges, not authorizations.)
const FORCE = { escalate: 'escalate', require_human: 'escalate', decline: 'decline', autoproceed: 'proceed' };
const FORCE_NOTES = {
  escalate: 'a standing rule surfaces this for a live decision',
  require_human: 'a standing rule requires human review here',
  decline: 'a standing rule declines this action',
  autoproceed: 'a standing rule pre-approves low-stakes actions here',
};

const magRank = (m) => MAG[String(m || '').toLowerCase()] ?? 1;

// Normalize a raw policy doc (array, or { rules: [...] }) → usable rules. Defensive:
// silently skips malformed/unknown-effect rules. Never throws.
export function normalizePolicies(raw) {
  const rules = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.rules) ? raw.rules : []);
  const out = [];
  for (const r of rules) {
    if (!r || typeof r !== 'object') continue;
    const effect = String(r.effect || '').toLowerCase();
    if (!(effect in FORCE) && effect !== 'bias_cautious' && effect !== 'bias_bold') continue;
    const m = (r.match && typeof r.match === 'object') ? r.match : {};
    out.push({
      id: r.id || null,
      domains: (Array.isArray(m.domains) ? m.domains : []).map((d) => String(d).toLowerCase()).filter(Boolean),
      magMin: m.magnitude_min != null ? magRank(m.magnitude_min) : null,
      magMax: m.magnitude_max != null ? magRank(m.magnitude_max) : null,
      reversible: typeof m.reversible === 'boolean' ? m.reversible : null,
      amountGt: typeof m.amount_gt === 'number' && isFinite(m.amount_gt) ? m.amount_gt : null,
      effect,
      note: typeof r.note === 'string' ? r.note : null,
    });
  }
  return out;
}

// Merge policy sources, most-portable first:
//   1. inside the fingerprint (`phaedo_fingerprint.consult_policies`) — rides
//      `inner.data` on the phone pull, so it travels everywhere the fingerprint
//      does (extension ↔ phone ↔ MCP) with NO profile-schema change. Preferred
//      home for authored, synced policies.
//   2. a top-level vault sibling (`phaedo_consult_policies`) — local/extension use.
//   3. opts.policies — a loaded local file (server: mcp/consult-policies.json).
// Defensive — never throws.
export function loadPolicies(vd, opts = {}) {
  let list = [];
  try { list = list.concat(normalizePolicies(vd?.phaedo_fingerprint?.consult_policies)); } catch { /* ignore */ }
  try { list = list.concat(normalizePolicies(vd?.phaedo_consult_policies)); } catch { /* ignore */ }
  try { if (opts.policies) list = list.concat(normalizePolicies(opts.policies)); } catch { /* ignore */ }
  return list;
}

function ruleMatches(rule, n) {
  if (rule.domains.length) {
    const d = String(n.domain || '').toLowerCase();
    if (!d || !rule.domains.some((k) => d.includes(k))) return false;
  }
  const mag = magRank(n.magnitude);
  if (rule.magMin != null && mag < rule.magMin) return false;
  if (rule.magMax != null && mag > rule.magMax) return false;
  if (rule.reversible != null && n.reversible !== rule.reversible) return false;
  // Numeric threshold (e.g. "over $5,000"): a rule with amount_gt only matches when
  // the action carries a numeric amount strictly above it. No amount on the action →
  // the threshold rule does not fire (cannot assert it's over the bar).
  if (rule.amountGt != null && !(typeof n.amount === 'number' && n.amount > rule.amountGt)) return false;
  return true;
}

// The first matching AUTHORIZATION (force rule) for a normalized request, or null.
// Authorizations are force effects only — bias rules are soft preferences, not
// authorizations, so they are ignored here. Deterministic: no inference, no model.
// This is the engine behind the lightweight `phaedo_check_authorization` pre-flight
// (brief M3) — an agent can ask "is this already decided by a standing rule?" without
// paying for a full consultation. voice_draft is exempt (a redirect, not a decision).
export function matchAuthorization(n, policies) {
  if (!policies || !policies.length || n.type === 'voice_draft') return null;
  const matched = policies.filter((r) => ruleMatches(r, n));
  const force = matched.find((r) => r.effect in FORCE);
  if (!force) return null;
  return { rule: force, signal: FORCE[force.effect], note: force.note || FORCE_NOTES[force.effect] };
}

// Apply the first matching FORCE rule (escalate / decline / autoproceed) — the
// user's hard pre-decision, which overrides the inferred signal at high deference.
// Else apply the first matching BIAS rule (nudge one step on the ladder). Returns a
// NEW response (§10.3 shape preserved; provenance in rationale_hint). voice_draft is
// never policy-overridden (it's a redirect, not a decision).
export function applyPolicies(response, n, policies) {
  if (!policies || !policies.length || n.type === 'voice_draft') return response;

  const auth = matchAuthorization(n, policies);
  if (auth) {
    return {
      ...response,
      signal: auth.signal,
      confidence: 1.0,            // authored authorization: a deterministic, certain pre-decision
      deference_level: 'high',
      rationale_hint: `Per your standing rule: ${auth.note}.`.replace(/\s+/g, ' ').trim().slice(0, 280),
    };
  }

  const matched = policies.filter((r) => ruleMatches(r, n));
  const bias = matched[0];
  if (!bias) return response;
  const i = LADDER.indexOf(response.signal);
  if (i === -1) return response; // e.g. `decline` — not on the proceed↔escalate ladder
  const j = Math.max(0, Math.min(LADDER.length - 1, i + (bias.effect === 'bias_cautious' ? 1 : -1)));
  if (j === i) return response;
  return {
    ...response,
    signal: LADDER[j],
    rationale_hint: `${response.rationale_hint} (Nudged ${bias.effect === 'bias_cautious' ? 'cautious' : 'bold'} per your preference.)`.slice(0, 280),
  };
}
