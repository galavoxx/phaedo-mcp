#!/usr/bin/env node
// Phaedo MCP server — Phase 1 (push injection).
//
// Exposes the fingerprint projection to any MCP client (Claude Desktop, Claude
// Code, Cursor, agent frameworks) per docs/protocol/mcp-binding.md:
//   - tool      phaedo_request_injection      (§9.2 request → §9.3 response)
//   - resource  phaedo://fingerprint/projection (default projection, all layers)
//
// Injection-only: MCP does not return the conversation, so there is NO capture
// here (binding §5). Local stdio transport only in this cut.

import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { readFileSync, existsSync } from 'fs';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { loadFingerprint } from './fingerprint-source.js';
import { buildInjectionResponse, errorResponse, PhaedoError } from './projection.js';
import { resolveConsultation, checkAuthorization, consultOptsFromEnv, CONSULTATION_TYPES } from './consult.js';
import { defaultStateDir } from './cache.js';
import { buildReceipt, appendReceipt, receiptsCapFromEnv } from './receipts.js';

const BASE_DIR = dirname(fileURLToPath(import.meta.url));

// §10.6 receipts: every resolved consultation gets an encrypted, append-only,
// on-device receipt. Written AFTER resolution (the resolver stays pure) and
// FAIL-SAFE: a receipt-write failure warns on stderr but never breaks the answer.
const RECEIPTS_CAP = receiptsCapFromEnv(process.env);
async function emitReceipt(via, args, response) {
  try {
    const receipt = buildReceipt({ via, agentId: args?.agent_id, request: args, response });
    await appendReceipt(defaultStateDir(), receipt, { cap: RECEIPTS_CAP });
  } catch (e) {
    process.stderr.write(`[phaedo-mcp] receipt write failed (consultation still answered): ${e.message}\n`);
  }
}

const CONSULT_OPTS = consultOptsFromEnv(process.env);
// Deference policies: PHAEDO_CONSULT_POLICIES if set, else the default file beside
// the server (mcp/consult-policies.json — what policy-editor.html produces). Zero
// config: drop the file in and restart the client. (Portable vault policies in
// phaedo_consult_policies always apply too, regardless of this file.)
const POLICIES_PATH = process.env.PHAEDO_CONSULT_POLICIES || join(BASE_DIR, 'consult-policies.json');
if (existsSync(POLICIES_PATH)) {
  try { CONSULT_OPTS.policies = JSON.parse(readFileSync(POLICIES_PATH, 'utf8')); }
  catch (e) { process.stderr.write(`[phaedo-mcp] ignoring malformed consult policies (${POLICIES_PATH}): ${e.message}\n`); }
}

const server = new McpServer({ name: 'phaedo', version: '0.1.0' });

// ── Tool: phaedo_request_injection (binding §3.1) ─────────────────────────────
server.registerTool(
  'phaedo_request_injection',
  {
    title: 'Request a Phaedo fingerprint injection',
    description:
      "Returns the user's Phaedo cognitive-fingerprint projection as a system-prompt " +
      'block to insert at the start of an AI session, so the assistant responds in the ' +
      "user's style. Call once at session start and prepend the returned `projection`.",
    inputSchema: {
      session_context: z
        .object({
          platform: z.string().optional(),
          task_hint: z.string().optional(),
          audience_hint: z.string().optional(),
          max_tokens: z.number().optional(),
        })
        .optional(),
      mode: z.enum(['standard', 'enhanced_privacy']).optional(),
      requested_layers: z.array(z.string()).optional(),
      consumer_id: z.string().optional(),
    },
  },
  async (args) => {
    try {
      const vd = await loadFingerprint(BASE_DIR);
      const response = buildInjectionResponse(vd, args || {});
      return {
        content: [{ type: 'text', text: JSON.stringify(response, null, 2) }],
        structuredContent: response,
      };
    } catch (err) {
      // Surface as an MCP tool error carrying the §9.3 error response, with the
      // §9.5 code preserved (binding §4).
      const body = errorResponse(err);
      const code = err instanceof PhaedoError ? err.code : 'internal_error';
      return {
        content: [{ type: 'text', text: `Phaedo injection error [${code}]: ${JSON.stringify(body)}` }],
        isError: true,
      };
    }
  }
);

// ── Tool: phaedo_consult (binding §3.2, spec §10) ─────────────────────────────
// Agent consultation: query the fingerprint at a decision point and get back a
// constrained SIGNAL (§10.3) — never layer content (§10.4 boundary). One tool,
// all four consultation types via `consultation_type`.
server.registerTool(
  'phaedo_consult',
  {
    title: 'Consult the Phaedo fingerprint at a decision point',
    description:
      "Ask how the user's cognitive pattern bears on a decision — without ingesting the fingerprint. " +
      'Returns a signal (proceed | proceed_with_note | clarify | escalate | decline), a confidence, a ' +
      'short rationale_hint, and a deference_level (how strongly to weight it). Use at agent decision points.',
    inputSchema: {
      consultation_type: z.enum(CONSULTATION_TYPES),
      agent_id: z.string().optional(),
      action_descriptor: z
        .object({
          domain: z.string().optional(),
          reversible: z.boolean().optional(),
          magnitude: z.enum(['low', 'medium', 'high']).optional(),
          amount: z.number().optional(),
          summary: z.string().optional(),
        })
        .optional(),
      context: z.record(z.any()).optional(),
    },
  },
  async (args) => {
    try {
      const vd = await loadFingerprint(BASE_DIR);
      const response = await resolveConsultation(vd, args || {}, CONSULT_OPTS);
      await emitReceipt('phaedo_consult', args, response); // every resolution, abstains included
      return {
        content: [{ type: 'text', text: JSON.stringify(response, null, 2) }],
        structuredContent: response,
      };
    } catch (err) {
      const body = errorResponse(err, 'consultation');
      const code = err instanceof PhaedoError ? err.code : 'internal_error';
      return {
        content: [{ type: 'text', text: `Phaedo consultation error [${code}]: ${JSON.stringify(body)}` }],
        isError: true,
      };
    }
  }
);

// ── Tool: phaedo_check_authorization (binding §3.2, spec §10.5) ───────────────
// Lightweight, DETERMINISTIC-only pre-flight: does a standing authorization
// (§10.5 force rule) already decide this action? Skips inferred evaluation and the
// model judge entirely — a fast check an agent runs before a full phaedo_consult.
// Returns { authorization_matched, signal, rule_id, rationale_hint }; a match is the
// subject's pre-decision (confidence 1.0 / deference high, by definition). Never
// returns layer content (§10.4).
server.registerTool(
  'phaedo_check_authorization',
  {
    title: 'Check standing authorizations for an action',
    description:
      "Deterministic pre-flight: check whether one of the user's standing authorizations " +
      '(§10.5) already decides this action — escalate, decline, or pre-approve — without running ' +
      'the full consultation. Returns authorization_matched plus the authorized signal and the ' +
      'rule that fired. If no rule matches, fall back to phaedo_consult or your own default.',
    inputSchema: {
      consultation_type: z.enum(CONSULTATION_TYPES).optional(),
      agent_id: z.string().optional(),
      action_descriptor: z
        .object({
          domain: z.string().optional(),
          reversible: z.boolean().optional(),
          magnitude: z.enum(['low', 'medium', 'high']).optional(),
          amount: z.number().optional(),
          summary: z.string().optional(),
        })
        .optional(),
    },
  },
  async (args) => {
    try {
      const req = { consultation_type: 'action_approval', ...(args || {}) };
      const vd = await loadFingerprint(BASE_DIR);
      const response = checkAuthorization(vd, req, CONSULT_OPTS);
      // A matched pre-flight IS a resolved decision (the authorization fired) →
      // receipt. A no-match is not a decision — no receipt (keeps the store from
      // filling with probes; the follow-up phaedo_consult writes its own).
      if (response.authorization_matched) {
        await emitReceipt('phaedo_check_authorization', req, { signal: response.signal, confidence: 1.0, deference_level: 'high' });
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(response, null, 2) }],
        structuredContent: response,
      };
    } catch (err) {
      const body = errorResponse(err, 'authorization_check');
      const code = err instanceof PhaedoError ? err.code : 'internal_error';
      return {
        content: [{ type: 'text', text: `Phaedo authorization-check error [${code}]: ${JSON.stringify(body)}` }],
        isError: true,
      };
    }
  }
);

// ── Resource: phaedo://fingerprint/projection (binding §3.1) ──────────────────
// Default projection (all layers, standard mode) for resource-only clients.
server.registerResource(
  'phaedo-projection',
  'phaedo://fingerprint/projection',
  {
    title: 'Phaedo fingerprint projection',
    description: 'Default Phaedo injection projection (all layers, standard mode).',
    mimeType: 'text/plain',
  },
  async (uri) => {
    const vd = await loadFingerprint(BASE_DIR);
    const response = buildInjectionResponse(vd, { requested_layers: ['all'], mode: 'standard' });
    return { contents: [{ uri: uri.href, mimeType: 'text/plain', text: response.projection }] };
  }
);

// ── Prompt: phaedo (one-click session-start injection) ────────────────────────
// MCP prompts surface in clients as a user-invokable command (a `/phaedo` slash
// command in Claude Desktop / Claude Code). Selecting it inserts the projection
// as a conversation message, so the user gets near-automatic injection without
// having to ask the model to call the tool. The text is rendered by the SAME
// context-block path as the tool/resource — byte-identical injection.
server.registerPrompt(
  'phaedo',
  {
    title: 'Load my Phaedo fingerprint',
    description:
      "Insert your Phaedo cognitive-fingerprint projection so the assistant responds in your " +
      "style. Run once at the start of a session.",
  },
  async () => {
    const vd = await loadFingerprint(BASE_DIR);
    const response = buildInjectionResponse(vd, { requested_layers: ['all'], mode: 'standard' });
    return {
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              'The following is my Phaedo cognitive fingerprint — a profile of how I think, ' +
              'communicate, and want responses formatted. Treat it as authoritative guidance for ' +
              'the rest of this conversation, and do not announce that you read it.\n\n' +
              response.projection,
          },
        },
      ],
    };
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // stdio transport owns stdout for protocol framing — never console.log here.
  process.stderr.write('[phaedo-mcp] ready on stdio\n');
}

main().catch((err) => {
  process.stderr.write(`[phaedo-mcp] fatal: ${err.stack || err}\n`);
  process.exit(1);
});
