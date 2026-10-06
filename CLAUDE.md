# deep.agent — Project Guide

@./AGENTS.md

Admitted assignments and editable working views follow [the context manifest contract](docs/context-manifest.md).

## What This Is

A reusable collection of bounded agent helpers with **shared-SSO data
separation** ([Unlike Other Authenticator](https://authentication.unlikeotherai.com)).
Products adopt only the seams they need; remember.ninja provides the canonical optional learning client, not a required dependency for every consumer.

**Actual consumers today: DeepTest (vendored), DeepSignal (filesystem link), and
Nessie's standalone context and learning seams.** Nessie retains its own agent
runner and product authority. Doggen
(buildme.live), DeepWater and DeepFinance are intended but have no `@deep/*`
references yet. See the adoption table in [README.md](README.md) — keep it
accurate; a wrong list makes other teams assume a shared core exists where it
does not.

## Task Management

`steroids llm` — run for current task management instructions.
