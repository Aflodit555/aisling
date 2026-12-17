import type { ToolDefinition } from './provider'
import type { ImageInput } from './vision'

/**
 * Minimal tool domain: a `Tool` is a named capability the character can invoke
 * (web search, desktop perception, read-only workspace files). It is NOT an agent framework —
 * there is no planning, memory, or multi-agent loop here.
 */

export interface ToolExecutionContext {
  readonly signal?: AbortSignal
  readonly supportsImages?: boolean
}

/** Structured factual observation produced by a perception tool (separate from character expression). */
export interface ToolObservation {
  readonly kind: 'desktop' | 'media'
  readonly observedAt: number
  readonly app: string
  readonly title: string
  readonly artist?: string
  readonly excerpt?: string
  readonly sourceStamp?: string
}

export interface ToolResult {
  readonly content: string
  /** Request-only visual attachments for this turn's continuation; never persisted. */
  readonly images?: readonly ImageInput[]
  /** Marks the tool output as carrying authorized desktop evidence (enforces redirect: 'error' and desktop lease). */
  readonly desktopEvidence?: true
  /** Distinguishes live environment evidence kinds for historical staleness provenance. */
  readonly evidenceKind?: 'desktop' | 'media'
  /** Pure factual observation metadata eligible for authorized observation memory formation. */
  readonly observation?: ToolObservation
}

export interface Tool {
  readonly name: string
  readonly description: string
  readonly parameters: Readonly<Record<string, unknown>>
  run(args: Readonly<Record<string, unknown>>, context?: ToolExecutionContext): Promise<string | ToolResult>
}

/** The character's ability to use tools. */
export interface ToolCapability {
  readonly kind: 'tool'
  readonly tools: readonly Tool[]
}

/** Maps a domain `Tool` onto the chat provider's wire declaration. */
export function toToolDefinition(tool: Tool): ToolDefinition {
  return { name: tool.name, description: tool.description, parameters: tool.parameters }
}
