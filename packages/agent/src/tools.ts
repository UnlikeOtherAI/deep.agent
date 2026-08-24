import { z } from 'zod'

import type { Principal } from '@deep/identity'

import type { ToolSchemaDescriptor } from './model.js'
import type { ParentRunInvocation } from './run-identity.js'
import type { RunIdentity } from './run-identity.js'
import type { DelegationAuditEdge } from './delegation-audit.js'

/**
 * Effect classification (docs/tools.md): every tool is classified by effect so
 * the orchestrator + governance can decide what needs approval and show the
 * blast radius. `read`/`draft` are low-stakes; `write`/`commit` move toward the
 * propose→approve→act path.
 */
export type ToolEffect = 'read' | 'draft' | 'write' | 'commit'

/** Context handed to a tool's `run` — its principal, objective and identity. */
export type ToolContext = {
  principal: Principal
  objective?: string
  /** A fresh identifier generated for this enclosing agent run. */
  runId: string
  /** The exact provider-issued id for this tool invocation. */
  toolCallId: string
  /** Opaque parent link a tool can pass into a child run via `childRunInput`. */
  invocation: ParentRunInvocation
  /** Opaque identity for this run; use it to construct a sealed child audit edge. */
  runIdentity?: RunIdentity
  /** The exact per-run cancellation signal. It does not cancel paid work already dispatched. */
  abortSignal?: AbortSignal
}

export type ToolRunResult = string | {
  output: string
  delegationAudit?: DelegationAuditEdge
}

/**
 * A product-supplied tool (docs/tools.md): a typed capability the orchestrator
 * can invoke. `input` is a Zod schema; `run` receives parsed, validated args.
 * Tools are data the product registers, not code changes in `@deep/agent`.
 *
 * This is the **public, erased element type**: `input` is `z.ZodTypeAny` and
 * `run`'s `args` is `unknown`, so any tool — however its schema is narrowed — is
 * assignable to `ToolDefinition` and a heterogeneous `ToolDefinition[]` /
 * `readonly ToolDefinition[]` type-checks. Per-tool argument typing is recovered
 * by {@link defineTool} (see below); the authoritative validation is the Zod
 * `safeParse` at dispatch.
 *
 * Why erase: a schema-narrowed `ToolDefinition<ZodObject<…>>` is **not**
 * assignable to `ToolDefinition` under `strict`/`strictFunctionTypes` — `input`
 * is an invariant field position (a `ZodObject` value is not a `ZodTypeAny`
 * value at the field level), so `tools: [toolA, toolB]` with per-tool schemas
 * would force a cast. Keeping the array element erased removes that footgun.
 */
export type ToolDefinition = {
  name: string
  description: string
  input: z.ZodTypeAny
  effect?: ToolEffect
  run: (args: unknown, context: ToolContext) => Promise<ToolRunResult> | ToolRunResult
}

/**
 * Author-facing tool spec: `run`'s `args` is **strongly typed** as
 * `z.infer<Schema>` for the narrowed `Schema` you pass, so `args.<field>` is
 * fully typed inside `run`. {@link defineTool} returns the erased
 * {@link ToolDefinition} so the result drops straight into a `tools: [...]`
 * array alongside other tools with different schemas.
 */
export type ToolSpec<Schema extends z.ZodTypeAny> = {
  name: string
  description: string
  input: Schema
  effect?: ToolEffect
  run: (args: z.infer<Schema>, context: ToolContext) => Promise<ToolRunResult> | ToolRunResult
}

/**
 * Define a tool with a per-tool Zod schema. The callback's `args` is inferred
 * from `def.input` (so `args.<field>` is typed), while the **declared return
 * type is the erased {@link ToolDefinition}** — so `defineTool(a)` and
 * `defineTool(b)` with different schemas are assignable to the same
 * `ToolDefinition[]` element type with no cast at the call site. The widening
 * from `ToolSpec<Schema>` to the erased element is sound because dispatch always
 * validates with `input.safeParse` before invoking `run` (see
 * {@link ToolRegistry.dispatch}).
 */
export const defineTool = <Schema extends z.ZodTypeAny>(
  def: ToolSpec<Schema>,
): ToolDefinition => def

/**
 * Minimal Zod → JSON-schema-ish descriptor. The model only needs a name +
 * description + a rough parameter shape to decide a call; the authoritative
 * validation is the Zod `parse` at dispatch. Avoids a JSON-schema dependency
 * for the first slice (a full converter can replace this later).
 */
const describeSchema = (schema: z.ZodTypeAny): Record<string, unknown> => {
  if (schema instanceof z.ZodObject) {
    const shape = schema.shape as Record<string, z.ZodTypeAny>
    const properties: Record<string, unknown> = {}
    const required: string[] = []
    for (const [key, value] of Object.entries(shape)) {
      properties[key] = describeSchema(value)
      if (!value.isOptional()) required.push(key)
    }
    return { type: 'object', properties, required }
  }
  if (schema instanceof z.ZodString) return { type: 'string' }
  if (schema instanceof z.ZodNumber) return { type: 'number' }
  if (schema instanceof z.ZodBoolean) return { type: 'boolean' }
  if (schema instanceof z.ZodArray) {
    return { type: 'array', items: describeSchema(schema.element as z.ZodTypeAny) }
  }
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) {
    return describeSchema(schema.unwrap() as z.ZodTypeAny)
  }
  if (schema instanceof z.ZodDefault) {
    return describeSchema(schema.removeDefault() as z.ZodTypeAny)
  }
  if (schema instanceof z.ZodEnum) {
    return { type: 'string', enum: schema.options as string[] }
  }
  return {}
}

const toDescriptor = (tool: ToolDefinition): ToolSchemaDescriptor => ({
  toolName: tool.name,
  description: tool.description,
  inputSchema: describeSchema(tool.input),
})

export type ToolDispatchOutcome = {
  output: string
  success: boolean
  delegationAudit?: DelegationAuditEdge
}

/**
 * Holds the product's tools, exposes their descriptors to the model, and
 * dispatches a model-issued call: validate args with the tool's Zod schema, run
 * it, and normalise the result for the loop. Tool metadata is treated as
 * untrusted (docs/tools.md): names must be unique and are the only dispatch key.
 */
export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>()

  constructor(tools: readonly ToolDefinition[] = []) {
    for (const tool of tools) {
      this.register(tool)
    }
  }

  register(tool: ToolDefinition): void {
    if (this.tools.has(tool.name)) {
      throw new Error(`Duplicate tool name: ${tool.name}`)
    }
    this.tools.set(tool.name, tool)
  }

  has(name: string): boolean {
    return this.tools.has(name)
  }

  /**
   * The code-owned effect classification for a registered tool
   * (docs/tools.md). This is the ONLY source of an action claim's effect —
   * never the model's input. `null` for an unregistered (unknown) tool; an
   * undeclared effect defaults to `'write'` (fail-safe: an unclassified tool
   * is treated as effectful, not as a benign read).
   */
  effectFor(name: string): ToolEffect | null {
    const tool = this.tools.get(name)
    if (!tool) return null
    return tool.effect ?? 'write'
  }

  descriptors(): ToolSchemaDescriptor[] {
    return [...this.tools.values()].map(toDescriptor)
  }

  async dispatch(
    name: string,
    args: Record<string, unknown>,
    context: ToolContext,
  ): Promise<ToolDispatchOutcome> {
    const tool = this.tools.get(name)
    if (!tool) {
      return { output: `Unknown tool: ${name}`, success: false }
    }
    const parsed = tool.input.safeParse(args)
    if (!parsed.success) {
      return {
        output: `Invalid arguments for ${name}: ${parsed.error.issues[0]?.message ?? 'schema mismatch'}`,
        success: false,
      }
    }
    const result = await tool.run(parsed.data, context)
    if (typeof result === 'string') return { output: result, success: true }
    return { output: result.output, success: true, delegationAudit: result.delegationAudit }
  }
}
