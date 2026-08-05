#!/usr/bin/env node
// Run the TypeScript compiler through Node instead of the `tsc` command shim.
//
// `prepare` builds this package when it is installed as a git dependency, and
// pnpm prepares each such package in its own temp clone — concurrently when a
// consumer asks for more than one of them. Those parallel installs race in the
// shared pnpm store: the `node_modules/.bin/tsc` shim can be reached before its
// executable bit is in place, and the build dies with
// `sh: …/node_modules/.bin/tsc: Permission denied` (exit 126). Resolving the
// compiler entry with Node and spawning it as an argument needs read access
// only, so the race cannot bite. Arguments are forwarded to tsc.

import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { argv, execPath, exit } from 'node:process'

const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc')
const { status, error } = spawnSync(execPath, [tsc, ...argv.slice(2)], { stdio: 'inherit' })
if (error) throw error
exit(status ?? 1)
