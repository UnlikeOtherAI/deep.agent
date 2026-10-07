#!/usr/bin/env node
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { argv, cwd, env, execPath, platform } from 'node:process'

const sha = argv[2]
assert.match(sha ?? '', /^[a-f0-9]{40}$/, 'Pass an already pushed exact commit')
mkdirSync(resolve(cwd(), '.artifacts'), { recursive: true })
const fixture = mkdtempSync(resolve(cwd(), '.artifacts', `git-consumer-${sha.slice(0, 8)}-`))
const { packageManager } = JSON.parse(readFileSync(resolve(cwd(), 'package.json'), 'utf8'))
writeFileSync(resolve(fixture, 'package.json'), JSON.stringify({
  name: 'deep-agent-external-consumer', private: true, type: 'module', packageManager,
  dependencies: { '@deep/agent': `git+ssh://git@github.com/UnlikeOtherAI/deep.agent.git#${sha}&path:packages/agent` },
}, null, 2))
// This is an independent consumer, not a member of the surrounding worktree.
writeFileSync(resolve(fixture, 'pnpm-workspace.yaml'), "packages:\n  - '.'\n")
// Prove the consumer needs no Remember access, even on a developer's machine
// whose SSH key can read it. Fresh package stores also prevent a warm-cache pass.
// Keep the store beside the fixture: nesting it inside the commit-named fixture
// pushes Git-prepare lifecycle working directories past Windows' path limit.
const installEnv = { ...env, NODE_OPTIONS: '--max-old-space-size=2048',
  npm_config_store_dir: mkdtempSync(resolve(cwd(), '.artifacts', 'store-')) }
let configCount = Number(env.GIT_CONFIG_COUNT ?? '0')
assert(Number.isSafeInteger(configCount) && configCount >= 0)
const blockedRemember = pathToFileURL(resolve(fixture, 'unavailable-remember-repository')).href
for (const url of [
  'ssh://git@github.com/UnlikeOtherAI/remember.ninja',
  'git@github.com:UnlikeOtherAI/remember.ninja',
  'https://github.com/UnlikeOtherAI/remember.ninja',
  'https://git@github.com/UnlikeOtherAI/remember.ninja',
]) {
  installEnv[`GIT_CONFIG_KEY_${configCount}`] = `url.${blockedRemember}.insteadOf`
  installEnv[`GIT_CONFIG_VALUE_${configCount++}`] = url
}
installEnv.GIT_CONFIG_COUNT = String(configCount)
const run = (command, args) => {
  const result = spawnSync(command, args, { cwd: fixture, stdio: 'inherit',
    env: installEnv,
    windowsHide: true })
  if (result.error) throw result.error
  assert.equal(result.status, 0, `${command} failed`)
}
// Windows installs pnpm as a .cmd shim. The shell command is fixed; no
// revision, path or caller argument is interpolated into command text.
if (platform === 'win32') run(env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', 'pnpm install --child-concurrency=1'])
else run('pnpm', ['install', '--child-concurrency=1'])
assert.doesNotMatch(readFileSync(resolve(fixture, 'pnpm-lock.yaml'), 'utf8'), /workspace:/)
assert.doesNotMatch(readFileSync(resolve(fixture, 'pnpm-lock.yaml'), 'utf8'), /remember[.-]ninja/)
run(execPath, ['--input-type=module', '-e', `
  import assert from 'node:assert/strict';
  import { distilLearning, verifyLearning, LEARNING_DOCUMENT_ROLES,
    admitContextBlock, assembleContextManifest, createContextManifest,
    applyManagedContextEdit, inspectManagedContext } from '@deep/agent';
  assert.equal(typeof distilLearning, 'function');
  assert.equal(typeof verifyLearning, 'function');
  assert.equal(typeof createContextManifest, 'function');
  assert.equal(typeof assembleContextManifest, 'function');
  assert.equal(typeof applyManagedContextEdit, 'function');
  assert(LEARNING_DOCUMENT_ROLES.includes('preference'));
  assert(LEARNING_DOCUMENT_ROLES.includes('constraint'));
  const scope = { principal: 'fixture-person', team: 'fixture-team', work: 'fixture-work' };
  const task = admitContextBlock({ id: 'task', kind: 'assignment', trust: 'user',
    retention: 'protected', scope, sources: [], messages: [{ role: 'user', content: 'Keep α-42 🦕 exact.' }] });
  const manifest = createContextManifest({ revision: 0, strategy: 'agent_managed',
    policyRevision: 'fixture:1', scope, blocks: [task] });
  assert.equal(inspectManagedContext(manifest).blocks[0].id, 'task');
  const next = applyManagedContextEdit({ manifest, edit: { expectedRevision: 0, blocks: [] },
    invocationSources: [], admittedTexts: [], archivedBlockIds: new Set(), maxNoteBytes: 100, maxBlocks: 2 });
  assert.equal(next.protectedHash, manifest.protectedHash);
  assert.equal(assembleContextManifest({ manifest: next, isSourceAllowed: () => true,
    inputTokens: 100, schemaTokens: 0 }).messages[0].content, task.messages[0].content);
`])
