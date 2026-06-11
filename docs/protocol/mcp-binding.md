# Phaedo MCP Binding (draft)

Status: draft. Binds Phaedo Protocol v0.1.1 (Sections 9 and 10) to the Model
Context Protocol (MCP).
Companion to: `v0.1.md` (core protocol), `../roadmap/mcp-server.md` (delivery plan).

## 1. Purpose

The Phaedo core protocol is transport-agnostic: Sections 9 and 10 of `v0.1.md`
define message shapes, not how messages travel. This document specifies how the
Injection API (core spec Section 9) and the Agent Consultation API (core spec
Section 10) are carried over MCP.

MCP is the de facto standard by which AI clients (the Claude desktop app, Claude
Code, Cursor, and others) and agent frameworks (OpenAI Agents SDK, Google ADK)
connect to external context and tool providers. Binding Phaedo to MCP makes the
fingerprint reachable from every MCP-capable client through one integration,
with no per-client code.

## 2. The Phaedo MCP server

A local process on the user's working device. It pairs with the vault device
for key material exactly as the reference Chrome extension does (core spec
Sections 7.4–7.5), decrypts within a session-scoped boundary, and exposes the
injection and consultation surface to the connected MCP client. It holds no
plaintext at rest — the same boundary every Phaedo consumer observes.

Transport: stdio for local clients (default); HTTP/SSE permitted for remote
configurations.

## 3. Surface mapping

| Core protocol | MCP primitive | Name |
|---|---|---|
| Injection (Section 9) | tool | `phaedo_request_injection` |
| Injection — default projection | resource | `phaedo://fingerprint/projection` |
| Injection — one-click | prompt | `phaedo` |
| Consultation (Section 10) | tool | `phaedo_consult` |
| Authorization check (Section 10.5) | tool | `phaedo_check_authorization` |

The **`phaedo` prompt** surfaces in clients as a user-invokable command (e.g. a `/phaedo` slash command) and inserts the projection as a conversation message — near-automatic injection without a tool call. (Reference clients also ship a Claude Code SessionStart hook for fully-automatic injection; both render via the same projection as the tool/resource. These are delivery conveniences, not separate protocol surfaces.)

### 3.1 Injection

`phaedo_request_injection` accepts the Section 9.2 Injection Request as its tool
arguments and returns the Section 9.3 Injection Response. The MCP client calls it
at session start and inserts the returned `projection` as context.

For clients that consume resources but not tools, the server also exposes
`phaedo://fingerprint/projection` — a producer-selected default projection (all
layers, standard mode). Parameterized injection (task hints, layer selection,
enhanced privacy mode) requires the tool.

### 3.2 Consultation

`phaedo_consult` accepts the Section 10.2 Consultation Request and returns the
Section 10.3 Consultation Response. One tool serves all four consultation types;
the type is the `consultation_type` argument. The consultation boundary of
Section 10.4 holds unchanged: the tool never returns full fingerprint or layer
content, only signals.

`phaedo_check_authorization` is a **deterministic-only pre-flight** over the Section
10.5 standing authorizations (the force-effect policy rules). It takes an
`action_descriptor` (`domain`, `reversible`, `magnitude`, `amount`) and reports whether
a standing authorization already decides the action — **without** running inferred
evaluation or the optional model judge. It returns a small fixed shape
(`spec/schemas/authorization-check-response.schema.json`): `authorization_matched`, the
authorized `signal` (`escalate | decline | proceed`, or `null`), the `rule_id`, and a
`rationale_hint`. A match is the subject's deterministic pre-decision (confidence 1.0,
deference high, by definition); on no match the agent falls back to `phaedo_consult` or
its own default. The Section 10.4 boundary holds — only the rule's decision and
provenance cross, never layer content. This is a fast path for agents that want to
short-circuit on a hard guardrail before paying for a full consultation.

## 4. Errors

Section 9.5 error responses are returned as MCP tool errors with the
`error.code` value preserved. The six v0.1 error codes map one-to-one.

## 5. What MCP does not cover

MCP is an injection and consultation transport only. It does not hand the
conversation back to the server, so it provides **no capture signal** — neither
Path A delta capture nor Path B extraction. Capture on MCP-only clients remains
an open problem addressed by the desktop helper track
(`../roadmap/desktop-app-support.md`).

## 6. Conformance

An implementation of this binding is an MCP-transport realization of the core
spec's Injector and Agent Consultant profiles (core spec Section 11.1). It MUST
conform to those profiles' core requirements; this binding adds only the
transport mapping. Folding transport bindings formally into Section 11 is
tracked as core-spec open question 14.

## 7. Open items

- Resource vs tool default for clients that support both — currently tool-first.
- Pairing and unlock UX when the MCP client and the vault device differ.
- Whether enhanced privacy mode (Stained Glass) is offered over the resource
  surface or tool-only.
- Authentication model for a remote (HTTP/SSE) server.

---
*Draft — tracks core protocol v0.1.1. Will be revised to normative alongside
protocol v0.2.*
