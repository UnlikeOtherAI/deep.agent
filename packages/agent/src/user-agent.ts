import { StaticIdentityProvider, type Principal } from '@deep/identity'
import {
  LocalMemoryStore,
  type LocalMemoryStoreConfig,
  type MemoryStore,
} from '@deep/memory'

import { createAgent } from './agent.js'
import type { CreateAgentConfig, RunInput, RunResult } from './agent.js'

export type UserRunInput = Omit<RunInput, 'principal' | 'token'>

export type CreateUserAgentConfig = Omit<
  CreateAgentConfig,
  'identity' | 'memory' | 'memoryScope'
> & {
  /** The one user this agent is bound to. */
  principal: Principal
  /** Override the default local store, mainly for tests or hosted adapters. */
  memory?: MemoryStore
  /** Config for the default local JSON memory store. */
  localMemory?: LocalMemoryStoreConfig
}

export interface UserAgent {
  readonly principal: Principal
  readonly memory: MemoryStore
  run(input: UserRunInput): Promise<RunResult>
}

const defaultUserMemoryPath = (product: string | undefined, principal: Principal): string =>
  `.deep-agent/${encodeURIComponent(product ?? 'deep')}/${encodeURIComponent(principal.user)}/memory.json`

export const createUserAgent = (config: CreateUserAgentConfig): UserAgent => {
  const { principal, memory, localMemory, ...agentConfig } = config
  const localConfig: LocalMemoryStoreConfig = {
    ...localMemory,
    path: localMemory?.path ?? defaultUserMemoryPath(agentConfig.product, principal),
  }
  const memoryStore = memory ?? new LocalMemoryStore(localConfig)
  const agent = createAgent({
    ...agentConfig,
    identity: new StaticIdentityProvider(principal),
    memory: memoryStore,
    memoryScope: 'user',
  })

  return {
    principal,
    memory: memoryStore,
    run: (input) => agent.run({ ...input, principal }),
  }
}
