#!/usr/bin/env node
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { argv, cwd, env, execPath, platform } from 'node:process'

const sha = argv[2]
assert.match(sha ?? '', /^[a-f0-9]{40}$/, 'Pass an already pushed exact commit')
mkdirSync(resolve(cwd(), '.artifacts'), { recursive: true })
const fixture = mkdtempSync(resolve(cwd(), '.artifacts', `git-consumer-${sha}-`))
const { packageManager } = JSON.parse(readFileSync(resolve(cwd(), 'package.json'), 'utf8'))
writeFileSync(resolve(fixture, 'package.json'), JSON.stringify({
  name: 'deep-agent-external-consumer', private: true, type: 'module', packageManager,
  dependencies: { '@deep/agent': `git+ssh://git@github.com/UnlikeOtherAI/deep.agent.git#${sha}&path:packages/agent` },
}, null, 2))
// This is an independent consumer, not a member of the surrounding worktree.
writeFileSync(resolve(fixture, 'pnpm-workspace.yaml'), "packages:\n  - '.'\n")
const run = (command, args) => {
  const result = spawnSync(command, args, { cwd: fixture, stdio: 'inherit',
    env: { ...env, NODE_OPTIONS: '--max-old-space-size=2048' },
    windowsHide: true })
  if (result.error) throw result.error
  assert.equal(result.status, 0, `${command} failed`)
}
// Windows installs pnpm as a .cmd shim. The shell command is fixed; no
// revision, path or caller argument is interpolated into command text.
if (platform === 'win32') run(env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', 'pnpm install --child-concurrency=1'])
else run('pnpm', ['install', '--child-concurrency=1'])
assert.doesNotMatch(readFileSync(resolve(fixture, 'pnpm-lock.yaml'), 'utf8'), /workspace:/)
run(execPath, ['--input-type=module', '-e', `
  import assert from 'node:assert/strict';
  import { RememberLearningClient, distilLearning, verifyLearning, LEARNING_DOCUMENT_ROLES,
    createContextManifest, assembleContextManifest, applyManagedContextEdit } from '@deep/agent';
  assert.equal(typeof distilLearning, 'function');
  assert.equal(typeof verifyLearning, 'function');
  assert.equal(typeof createContextManifest, 'function');
  assert.equal(typeof assembleContextManifest, 'function');
  assert.equal(typeof applyManagedContextEdit, 'function');
  assert(LEARNING_DOCUMENT_ROLES.includes('preference'));
  assert(LEARNING_DOCUMENT_ROLES.includes('constraint'));
  const client = new RememberLearningClient({ baseUrl: 'https://api.remember.ninja',
    headers: async () => ({}), fetch: async () => Response.json({ status: 'success', data: { acknowledged: true } }) });
  assert.deepEqual(await client.call('health', {}), { acknowledged: true });
  assert.deepEqual(await client.call('writeHealth', {}), { acknowledged: true });
`])
