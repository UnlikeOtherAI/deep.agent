import { z } from 'zod'

import type { Principal } from '@deep/identity'

import type { ToolSchemaDescriptor } from './model.js'

/**
 * Effect classification (docs/tools.md): every tool is classified by effect so
 * the orchestrator + governance can decide what needs approval and show the
 * blast radius. `read`/`draft` are low-stakes; `write`/`commit` move toward the
 * propose→approve→act path.
 */
export type ToolEffect = 'read' | 'draft' | 'write' | 'commit'

/** Context handed to a tool's `run` — the run's principal + objective. */
export type ToolContext = {
  principal: Principal
  objective?: string
}

/**
 * A product-supplied tool (docs/tools.md): a typed capability the orchestrator
 * can invoke. `input` is a Zod schema; `run` receives parsed, validated args.
 * Tools are data the product registers, not code changes in `@deep/agent`.
 */
export type ToolDefinition<TInput extends z.ZodTypeAny = z.ZodTypeAny> = {
  name: string
  description: string
  input: TInput
  effect?: ToolEffect
  run: (args: z.infer<TInput>, context: ToolContext) => Promise<string> | string
}

/** Convenience constructor that preserves the input-schema generic. */
export const defineTool = <TInput extends z.ZodTypeAny>(
  tool: ToolDefinition<TInput>,
): ToolDefinition<TInput> => tool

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
    const output = await tool.run(parsed.data as never, context)
    return { output, success: true }
  }
}
