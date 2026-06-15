/** Ported verbatim from Nessie `worker-run/circuit-breaker.ts` (no coupling). */
export const CIRCUIT_BREAKER_THRESHOLD = 3

/**
 * Disables a tool after a run of consecutive failures so a flapping tool cannot
 * burn the whole budget. Per-tool, reset on any success.
 */
export class ToolCircuitBreaker {
  private readonly consecutiveErrors = new Map<string, number>()

  recordSuccess(toolName: string): void {
    this.consecutiveErrors.delete(toolName)
  }

  recordError(toolName: string): { tripped: boolean; count: number } {
    const count = (this.consecutiveErrors.get(toolName) ?? 0) + 1
    this.consecutiveErrors.set(toolName, count)
    return { tripped: count >= CIRCUIT_BREAKER_THRESHOLD, count }
  }

  isTripped(toolName: string): boolean {
    return (this.consecutiveErrors.get(toolName) ?? 0) >= CIRCUIT_BREAKER_THRESHOLD
  }

  trippedErrorMessage(toolName: string): string {
    return `Tool "${toolName}" disabled after ${CIRCUIT_BREAKER_THRESHOLD} consecutive failures`
  }

  reset(): void {
    this.consecutiveErrors.clear()
  }
}
