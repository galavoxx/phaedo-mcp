# Changelog — phaedo-mcp

## 0.1.1 (2026-06-10)

- **`PHAEDO_FINGERPRINT` now takes precedence over phone pairing.** Pointing the
  env var at a fingerprint file is an unambiguous "use THIS source" — it forces a
  local file even on a phone-paired machine. (Also makes the smoke suite hermetic
  on paired dev boxes.)
- Registry alignment: `mcpName` → `io.github.galavoxx/phaedo-mcp`, matching the
  public repo (github.com/galavoxx/phaedo-mcp).
- README: documents the npm install path (`npx phaedo-mcp` / global install).
- Ship this CHANGELOG.

## 0.1.0 (2026-06-10)

Initial publish. Reference Phaedo MCP server: session-start injection
(`phaedo_request_injection`, `/phaedo` prompt, resource), agent consultation
(`phaedo_consult`, spec §10) with deference policies (§10.5), deterministic
pre-flight (`phaedo_check_authorization`), encrypted consultation receipts
(§10.6) + agreement metric, phone pairing with encrypted at-rest cache and
revocation, one-click client installers. Apache-2.0.
