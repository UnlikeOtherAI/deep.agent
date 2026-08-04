# deep.agent — Project Guide

@./AGENTS.md

## What This Is

A reusable, **self-improving agent** with **server-side memory** (remember.ninja) and **shared-SSO data separation** ([Unlike Other Authenticator](https://authentication.unlikeotherai.com)). Consuming products add only their own domain (tools, data, surfaces).

**Actual consumers today: DeepTest (vendored) and DeepSignal (filesystem link).** Nessie is the *ancestor* this core was extracted from, not a consumer. Doggen (buildme.live), DeepWater and DeepFinance are intended but have no `@deep/*` references yet. See the adoption table in [README.md](README.md) — keep it accurate; a wrong list makes other teams assume a shared core exists where it does not.

## Task Management

`steroids llm` — run for current task management instructions.
