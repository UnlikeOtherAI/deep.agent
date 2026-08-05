#!/usr/bin/env node
// Pack-time pin for internal `workspace:*` dependencies.
//
// A consumer installing a subdirectory of this repo as a git dependency
// (`pnpm add "<git-url>#<commit>&path:packages/agent"`) gets a tarball packed
// from that subdirectory. pnpm clones the whole repo and packs the subdir, so
// `@deep/agent`'s `"@deep/memory": "workspace:*"` would reach the consumer
// verbatim — and outside this workspace there is no `@deep/memory` to resolve
// (the packages are `private`, version `0.0.0`, never published to a registry).
//
// `prepack` runs inside that prepared clone, where git still knows the exact
// commit and the URL the consumer fetched from. So we rewrite each internal
// `workspace:*` spec into the same git spec, pinned to the same commit and
// pointing at that package's subdirectory. The consumer then resolves
// `@deep/memory` / `@deep/identity` from the very commit it asked for.
//
// `--restore` (wired as `postpack`) puts the working copy back, so a local
// `pnpm pack` does not leave a rewritten package.json behind.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { argv, cwd } from 'node:process'

const BACKUP = 'package.json.prepack-backup'
const DEP_FIELDS = ['dependencies', 'optionalDependencies', 'peerDependencies']

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function findRepoRoot(from) {
  let dir = resolve(from)
  for (;;) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir
    const parent = dirname(dir)
    if (parent === dir) throw new Error(`pin-workspace-deps: no pnpm-workspace.yaml above ${from}`)
    dir = parent
  }
}

// package name -> path relative to the repo root, for every package in packages/*.
function workspacePackageDirs(repoRoot) {
  const dirs = new Map()
  for (const entry of readdirSync(join(repoRoot, 'packages'), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const manifestPath = join(repoRoot, 'packages', entry.name, 'package.json')
    if (!existsSync(manifestPath)) continue
    const name = readJson(manifestPath).name
    if (typeof name === 'string') dirs.set(name, `packages/${entry.name}`)
  }
  return dirs
}

function git(args, dir) {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
}

// pnpm understands `git+<protocol>://…`; normalise whatever `origin` happens to
// be (scp-style ssh, https, file, a bare path) into that form.
function normalizeGitUrl(remote) {
  if (remote.startsWith('git+')) return remote
  if (/^(https?|ssh|git|file):\/\//.test(remote)) return `git+${remote}`
  const scp = /^([^@/\s]+@[^:/\s]+):(.+)$/.exec(remote)
  if (scp) return `git+ssh://${scp[1]}/${scp[2]}`
  if (remote.startsWith('/')) return `git+file://${remote}`
  throw new Error(`pin-workspace-deps: cannot turn origin URL into a git spec: ${remote}`)
}

function workspaceDepNames(manifest) {
  return DEP_FIELDS.flatMap((field) =>
    Object.entries(manifest[field] ?? {})
      .filter(([, spec]) => String(spec).startsWith('workspace:'))
      .map(([name]) => name),
  )
}

function pin(packageDir) {
  const manifestPath = join(packageDir, 'package.json')
  const manifest = readJson(manifestPath)
  const pending = workspaceDepNames(manifest)
  if (pending.length === 0) return

  const repoRoot = findRepoRoot(packageDir)
  const dirs = workspacePackageDirs(repoRoot)
  let pinnedRepo
  try {
    const commit = git(['rev-parse', 'HEAD'], packageDir)
    pinnedRepo = `${normalizeGitUrl(git(['remote', 'get-url', 'origin'], packageDir))}#${commit}`
  } catch (error) {
    throw new Error(
      `pin-workspace-deps: ${manifest.name} depends on ${pending.join(', ')} via workspace:, ` +
        'which only resolves inside this monorepo. Packing needs a git checkout with an "origin" ' +
        `remote so those can be pinned to a commit. Underlying error: ${error.message}`,
    )
  }

  for (const field of DEP_FIELDS) {
    const deps = manifest[field]
    if (!deps) continue
    for (const [name, spec] of Object.entries(deps)) {
      if (!String(spec).startsWith('workspace:')) continue
      const dir = dirs.get(name)
      if (!dir) throw new Error(`pin-workspace-deps: ${name} is not a package in ${repoRoot}/packages`)
      deps[name] = `${pinnedRepo}&path:${dir}`
    }
  }

  renameSync(manifestPath, join(packageDir, BACKUP))
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
}

function restore(packageDir) {
  const backupPath = join(packageDir, BACKUP)
  if (existsSync(backupPath)) renameSync(backupPath, join(packageDir, 'package.json'))
}

const packageDir = cwd()
if (argv.includes('--restore')) restore(packageDir)
else pin(packageDir)
