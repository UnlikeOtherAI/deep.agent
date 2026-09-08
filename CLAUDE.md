# deep.agent — Project Guide

@./AGENTS.md

## What This Is

A reusable collection of bounded agent helpers with **shared-SSO data
separation** ([Unlike Other Authenticator](https://authentication.unlikeotherai.com)).
Products adopt only the seams they need; remember.ninja is a planned memory
backend, not a required dependency for every consumer.

**Actual consumers today: DeepTest (vendored), DeepSignal (filesystem link), and
Nessie's narrow context-compaction seam.** Nessie has not adopted the agent
runner, remember.ninja memory, or the new learning helpers. Doggen
(buildme.live), DeepWater and DeepFinance are intended but have no `@deep/*`
references yet. See the adoption table in [README.md](README.md) — keep it
accurate; a wrong list makes other teams assume a shared core exists where it
does not.

## Task Management

`steroids llm` — run for current task management instructions.
