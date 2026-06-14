# EXTRACTION — Nessie agent-core lifted as the deep.agent base

> **⚠️ Extracted base from Nessie — NOT yet generalised.**
> Everything under `extracted/` is Nessie's production code copied verbatim. It still
> carries Nessie's Prisma/Postgres store, its channel/thread/message/Slack product shape,
> and the `@nessie/*` package names. **Do not ship `extracted/` as the SDK.** Build the
> clean `@deep/{agent,memory,identity,gate,tools}` packages *from* this material —
> see [docs/implementation.md](docs/implementation.md) for the port-vs-pattern plan and
> [docs/architecture.md](docs/architecture.md) for the target package model. This file is
> the provenance record + the map from `extracted/*` to the target packages.

## Provenance

- **Source:** the Nessie repo (`UnlikeOtherAI/nessie`), an agentic-Slack platform.
- **Commit:** `b29241f05e8d88db8b880b53d25ec513e2e537e4` (`b29241f`, 2026-06-14).
- **Lifted:** 2026-06-15.
- **Method:** **copy-only.** Nessie was not modified, moved, or deleted — it is a live
  product and must keep working. Build artifacts (`node_modules`, `dist`, `.turbo`,
  `*.tsbuildinfo`, `coverage`) were excluded.
- **Licence:** MIT / first-party (UnlikeOtherAI). See [`extracted/NESSIE-LICENSE`](extracted/NESSIE-LICENSE).
- **Totals:** 218 TypeScript files, **37,376** lines of `.ts` (plus each package's
  `package.json` / `tsconfig*.json`, one `README.md`, and a `nessie-schema.prisma` snapshot).

### Mapping back to Nessie paths

| `extracted/…` | copied from `nessie/…` |
|---------------|------------------------|
| `extracted/packages/{runtime,memory,retrieval,schemas,mcp-client,db}` | `packages/{runtime,memory,retrieval,schemas,mcp-client,db}` |
| `extracted/worker-run/` | `worker/src/run/` (the agent loop + tools) |
| `extracted/api-services/` | `api/src/services/` — **curated 30-file subset** (agent-core only) |
| `extracted/api-lib/` | `api/src/lib/` (full) |
| `extracted/nessie-schema.prisma` | the Prisma schema snapshot (reference for the memory/governance tables) |
| `extracted/NESSIE-LICENSE` | `LICENSE` |

## Inventory

Line counts are `.ts` only (`find … -name '*.ts' | xargs wc -l`). Reuse rating:
**as-is** = port with only the `@nessie/*`→`@deep/*` rename · **decouple** = port the logic
but cut a product/storage coupling first · **reference** = read for behaviour, do not port the file.

| Area | `.ts` lines | Files | Purpose | Reuse |
|------|------------:|------:|---------|-------|
| `packages/runtime` | 6,708 | 44 | Provider-neutral **model client**, **budget**, **ledger**, **queue** (`QueueProvider` over Postgres/Pub-Sub/in-mem), **realtime** (LISTEN/NOTIFY), inference connectors, storage/GCS, builtin tools, URL-safety, `orchestrator`. | mixed — see notes |
| `packages/memory` | 3,064 | 18 | The memory pipeline: `captureThought` (embed + dedup/fingerprint) → `extractReasoning` / `extract-metadata` → `consolidate` (episodic→semantic) → `search` (pgvector) → `recalls` / lifecycle / scopes. | **decouple** (back with remember.ninja) |
| `packages/retrieval` | 976 | 9 | pgvector candidate fetch + rank fusion + scoped-content + recall ledger that `memory.search` sits on. | **decouple** (folds into remember.ninja recall) |
| `packages/schemas` | 3,393 | 24 | Zod schemas: `memory`, `access-context`, `governance`, `ledger`, `identity`, `tools`, `mcp`, `jobs`, `sandbox`, ids/primitives — **and** product schemas (`messaging`, `push`, `devices`). | mixed — see notes |
| `packages/mcp-client` | 1,884 | 17 | MCP client: transport, discovery, manager, backoff/reconnect, typed errors. | **as-is** |
| `packages/db` | 47 | 1 | The `@nessie/db` Prisma client shim (`PrismaClient` export). | **reference** (the wiring we replace) |
| `worker-run/` | 11,912 | 68 | The agent run: `agentic-loop`, `error-classification`, `circuit-breaker`, `context-management`, `tool-dispatch`/`tool-http`/`tool-mcp`/`tool-policy`/`tool-util`, `delegate` (sub-agents), `inference`, `mcp-toolset`, `memory-consolidation` — **plus** product loops (`orchestrate`, `channel-*`, `content-tools`, `schedule-tools`, `workflows`, `pa-tools`, `plans`). | mixed — see notes |
| `api-services/` | 8,088 | 30 | Agent-core services: `approvals`, `audit`, `policy`, `token-ledger`, `resource-locks`, `secret-resolver`, `realtime-events`, the **MCP** suite (`mcp-catalog`/`-credentials`/`-instances`/`-oauth`/`-security`), `tools`/`tool-bundles`/`tool-grants`/`tool-dispatch`, `triggers`/`trigger-*`, `thoughts`/`thought-audiences`, and **`uoa-auth` + `auth`/`external-auth`/`refresh-token`** (the SSO client). | mixed — see notes |
| `api-lib/` | 1,304 | 7 | API helpers: `api`, `server-context`, `request-helpers`, `refresh-cookie`, `markdown`, `gravatar`, `zip`. | **decouple** (a few are HTTP-server-shaped) |

### Per-area notes

- **`packages/runtime`** — `model.ts`, `budget.ts`, `ledger.ts`, `queue.ts`, `usage.ts`,
  `url-safety.ts`, `secret-crypto.ts` are **as-is** (rename only). `realtime.ts` is
  **decouple** → put behind an event-emitter interface. `orchestrator.ts`, the `inference/`
  connectors, `gcs-storage.ts`/`storage/`, and the `builtin-*-tools` are **reference/decouple**
  (Nessie product wiring + provider specifics). Every file that imports `@prisma/client`
  (51 across `extracted/`) or `pg` (16) is on the decouple list.
- **`packages/schemas`** — `memory.ts`, `access-context.ts`, `governance.ts`, `ledger.ts`,
  `identity.ts`, `tools.ts`, `mcp.ts`, `jobs.ts`, `sandbox.ts`, `ids.ts`,
  `schema-primitives.ts` are **as-is** and become `@deep/*` schema seeds. `messaging.ts`,
  `push.ts`, `devices.ts`, `realtime.ts`, `agent-activity.ts` are **reference-only**
  (product surface).
- **`worker-run`** — **as-is/decouple core:** `agentic-loop.ts`, `error-classification.ts`,
  `circuit-breaker.ts`, `context-management.ts`, `tool-dispatch.ts`, `tool-http.ts`,
  `tool-mcp.ts`, `tool-policy.ts`, `tool-types.ts`, `tool-util.ts`, `delegate.ts`,
  `subtask-tools.ts`, `mcp-toolset.ts`, `inference.ts`. `agentic-loop.ts` itself is clean
  (no Prisma, no channels — only budget/error/context/breaker). **reference-only (product):**
  `orchestrate.ts`, `channel-slugs.ts`, `channel-tools.test.ts`, `content-tools.ts`,
  `schedule-tools.ts`, `workflows.ts`/`workflow-builtin-tools.ts`, `plans.ts`, `pa-tools.ts`,
  `pa-tools/`, `memory-consolidation.ts` (Nessie's run→memory glue; the *pipeline* lives in
  `packages/memory`).
- **`api-services`** — `uoa-auth.ts` (393 lines, full OIDC client for
  `authentication.unlikeotherai.com`) + `auth.ts`/`external-auth.ts`/`refresh-token.ts` seed
  `@deep/identity`. `approvals.ts`/`policy.ts`/`tool-grants.ts`/`tool-bundles.ts` seed
  `@deep/tools` governance. `audit.ts`/`secret-resolver.ts`/`token-ledger.ts` seed `@deep/gate`.
  The `mcp-*` suite + `tools.ts`/`tool-dispatch.ts` seed `@deep/tools`. All are
  HTTP-service-shaped and import `@prisma/client` → **decouple**.
- **`api-lib`** — `server-context.ts`/`request-helpers.ts`/`refresh-cookie.ts` are
  HTTP-server-shaped (**reference/decouple**); `markdown.ts`/`gravatar.ts`/`zip.ts` are
  small pure utilities (**as-is** if needed).

## Generalisation TODO (extracted → clean `@deep/*` SDK)

1. **Memory → remember.ninja (remove direct Postgres/Prisma).** `packages/memory` +
   `packages/retrieval` talk to Postgres/pgvector via `pg` `Pool` (raw SQL, 16 files) and
   the schema in `nessie-schema.prisma`. Keep the **pipeline** (`captureThought` →
   `extractReasoning` → `consolidate` → `searchThoughts` → `recordRecallSignal` /
   `recordOutcome`) but re-implement the store behind the **remember.ninja API**
   ([docs/memory.md](docs/memory.md)). Drop `packages/db` and every `@prisma/client` import
   (51 files) — the SDK has no database. `retrieval`'s candidate-fetch + fusion mostly
   folds into remember.ninja's recall.
2. **Strip the channel/thread/message/Slack product coupling from the loop.** 77 files
   reference `channelId`/`threadId`/`messageId`/`slack`/`mention`. The interaction surface
   becomes `agent.run({ principal, objective, input })` / `agent.propose` / MCP — **not**
   channels. Port `agentic-loop.ts` (already clean) and the tool/error/breaker/context modules;
   leave `orchestrate.ts`, `channel-*`, `content-tools`, `pa-tools`, `workflows`, `plans`,
   `schedule-tools` behind as **reference-only**. Remove `channelId`/`threadId` from
   `CaptureThoughtInput` and the memory `visibility` enum's channel tier; collapse to the
   classification wall (PUBLIC / LICENSED / TENANT / RESTRICTED).
3. **Bind identity to the shared SSO via `uoa-auth.ts`.** `extracted/api-services/uoa-auth.ts`
   is a complete OIDC/SSO client for **Unlike Other Authenticator**
   (`authentication.unlikeotherai.com`) — authorize-URL builder, code exchange, JWKS,
   config-JWT, settings loader. It is the seed of `@deep/identity`: resolve the SSO token →
   `principal { org, team, user, role }`. Generalise the Nessie-specific bits
   (`nessie://auth/callback` desktop redirect, `UOA_*` env names) and pair it with
   `auth.ts`/`external-auth.ts`/`refresh-token.ts`. Products **must not** bring their own
   identity ([docs/identity-and-data-separation.md](docs/identity-and-data-separation.md)).
4. **Rename `@nessie/*` → `@deep/*`.** 9 distinct specifiers in `extracted/`:
   `@nessie/schemas` (61), `@nessie/runtime` (39), `@nessie/memory` (9), `@nessie/config` (6),
   `@nessie/mcp-client` (4), `@nessie/retrieval` (2), `@nessie/knowledge` (2), `@nessie/db` (1),
   `@nessie/connectors` (1). Map onto the target packages below. **Note the dangling deps:**
   `@nessie/config`, `@nessie/knowledge`, `@nessie/connectors` were **not extracted** — every
   import of them must be cut or re-homed when porting.
5. **Map `extracted/*` → `@deep/{agent,memory,identity,gate,tools}`** (target model in
   [docs/architecture.md](docs/architecture.md)):

   | Target package | Lands from `extracted/…` |
   |----------------|--------------------------|
   | **`@deep/agent`** (runtime / orchestrator / self-improving loop) | `worker-run/agentic-loop.ts`, `error-classification.ts`, `circuit-breaker.ts`, `context-management.ts`, `inference.ts`; `packages/runtime/{model,budget,ledger,queue,usage,realtime}.ts`; `packages/schemas/{jobs,ledger}.ts` |
   | **`@deep/memory`** (remember.ninja client) | `packages/memory/*` (pipeline, minus `pg`/`@prisma`), recall logic from `packages/retrieval/*`, `packages/schemas/memory.ts` |
   | **`@deep/identity`** (SSO → principals) | `api-services/{uoa-auth,auth,external-auth,refresh-token}.ts`, `api-lib/refresh-cookie.ts`, `packages/schemas/identity.ts` |
   | **`@deep/gate`** (redaction trust-gate + audit + classification wall) | `api-services/{audit,policy,secret-resolver,token-ledger}.ts`, `worker-run/tool-util.ts` (secret redaction), `packages/runtime/url-safety.ts`, `packages/schemas/{access-context,governance,sandbox}.ts` |
   | **`@deep/tools`** (tool/sub-agent orchestration + propose→approve→act) | `worker-run/{tool-dispatch,tool-http,tool-mcp,tool-policy,tool-types,delegate,subtask-tools,mcp-toolset}.ts`; `packages/mcp-client/*`; `api-services/{approvals,tools,tool-bundles,tool-grants,tool-dispatch,mcp-catalog,mcp-credentials,mcp-instances,mcp-oauth,mcp-oauth-secret-store,mcp-security,tool-enum-mapping,capabilities,resource-locks,realtime-events,triggers,trigger-crud,trigger-dispatch,trigger-dispatch-workflow,trigger-shared,thoughts,thought-audiences}.ts`; `packages/schemas/{tools,mcp}.ts` |

   Start as a single `@deep/agent` re-exporting these modules; split out the sub-packages only
   when a consumer needs one independently (the extract-when-proven rule).

## Skip list — product shape, NOT extracted

These exist in Nessie but were deliberately **left behind** (product surface, not SDK). They
are listed here so the omission is intentional and traceable, not forgotten:

- **Channels / threads / messages / mentions / reactions / DMs** — the chat model itself
  (Nessie services `channels`, `channel-*`, `messages`, `message-reactions`, `channel-dms`,
  `presence`, `mailbox`).
- **Agents-as-product, board, calls, designer, iterations, favorites, feedback, tasks,
  user-statuses / schedules, users, identity-display** — Nessie product services not copied.
- **Workflows / plans / personal-assistant / scheduler** as product features (the *loop*
  primitives are ported; the product orchestration is not).
- **Connectors** — Slack / Discord / GitHub integrations (`@nessie/connectors`, the `github`
  service).
- **Push** — device push credentials / secret store / validation (`@nessie/push`,
  `push-*` services).
- **Admin UI / REST channel-thread-workflow routes / the web client** — not copied at all.
- **`@nessie/config`, `@nessie/knowledge`, `@nessie/client-core`** packages — not extracted
  (knowledge-base + app config + client are product concerns).

deep.agent's interaction surface is `agent.run()` / MCP — a **library**, not a chat platform.
