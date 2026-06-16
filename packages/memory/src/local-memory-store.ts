import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

import { z } from 'zod'

import { rankMemoryRecords, samePrincipal } from './recall.js'
import {
  MemoryReadSchema,
  MemoryRecordSchema,
  MemoryWriteSchema,
} from './store.js'
import type {
  MemoryQuery,
  MemoryRead,
  MemoryRecord,
  MemorySearchHit,
  MemoryStore,
  MemoryWrite,
} from './store.js'

export const DEFAULT_LOCAL_MEMORY_PATH = '.deep-agent/memory.json'

export type LocalMemoryStoreConfig = {
  /** JSON file path. Relative paths are resolved from the current process cwd. */
  path?: string
  /** Test hook for stable freshness timestamps. */
  now?: () => Date
}

const LocalMemoryFileSchema = z.object({
  version: z.literal(1),
  records: z.array(MemoryRecordSchema),
})

type LocalMemoryFile = z.infer<typeof LocalMemoryFileSchema>

const emptyFile = (): LocalMemoryFile => ({ version: 1, records: [] })

/**
 * Local JSON-backed `MemoryStore` for current product builds that should not
 * call remember.ninja yet. It is intentionally small, durable and principal
 * scoped; consumers can swap it for `RememberNinjaStore` without changing the
 * agent loop.
 */
export class LocalMemoryStore implements MemoryStore {
  private readonly filePath: string
  private readonly now: () => Date
  private writeChain: Promise<void> = Promise.resolve()

  constructor(config: LocalMemoryStoreConfig = {}) {
    this.filePath = resolve(config.path ?? DEFAULT_LOCAL_MEMORY_PATH)
    this.now = config.now ?? (() => new Date())
  }

  async write(write: MemoryWrite): Promise<MemoryRecord> {
    const parsed = MemoryWriteSchema.parse(write)
    const task = this.writeChain.then(async () => {
      const file = await this.loadFile()
      const now = this.now().toISOString()
      const record: MemoryRecord = {
        id: randomUUID(),
        namespace: parsed.namespace,
        principal: parsed.principal,
        content: parsed.content,
        classification: parsed.classification,
        provenance: parsed.provenance,
        freshness: { writtenAt: now, lastVerifiedAt: null },
        importance: parsed.importance ?? 0.5,
        metadata: parsed.metadata ?? {},
      }
      file.records.push(record)
      await this.saveFile(file)
      return record
    })
    this.writeChain = task.then(
      () => undefined,
      () => undefined,
    )
    return task
  }

  async read(input: MemoryRead): Promise<MemoryRecord | null> {
    const parsed = MemoryReadSchema.parse(input)
    await this.writeChain
    const file = await this.loadFile()
    const record = file.records.find((candidate) => candidate.id === parsed.id)
    if (
      !record ||
      record.namespace !== parsed.namespace ||
      !samePrincipal(record.principal, parsed.principal)
    ) {
      return null
    }
    return record
  }

  async search(query: MemoryQuery): Promise<MemorySearchHit[]> {
    await this.writeChain
    const file = await this.loadFile()
    return rankMemoryRecords(file.records, query)
  }

  private async loadFile(): Promise<LocalMemoryFile> {
    try {
      const raw = await readFile(this.filePath, 'utf8')
      return LocalMemoryFileSchema.parse(JSON.parse(raw))
    } catch (error) {
      if (isMissingFile(error)) return emptyFile()
      throw error
    }
  }

  private async saveFile(file: LocalMemoryFile): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true })
    const tempPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`
    await writeFile(tempPath, `${JSON.stringify(file, null, 2)}\n`, 'utf8')
    await rename(tempPath, this.filePath)
  }
}

const isMissingFile = (error: unknown): boolean =>
  error instanceof Error &&
  'code' in error &&
  (error as NodeJS.ErrnoException).code === 'ENOENT'
