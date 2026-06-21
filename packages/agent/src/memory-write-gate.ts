import {
  DEFAULT_MEMORY_SOURCE,
  isVerifiedObservationProvenance,
  type MemoryDerivation,
  type MemorySource,
  type Provenance,
} from '@deep/memory'

/**
 * The memory-WRITE provenance gate (U6 — Flow 1 of the prompt-mgmt blind-spot
 * deep-dive).
 *
 * The write seam (`agent.run`'s `input.remember`) persists a free-form,
 * caller-assembled string with a CALLER-ASSERTED provenance that the store only
 * enum-validates, never verifies. Without this gate a model-INFERRED claim —
 * including one that absorbed a poisoned tool/report body — can be stored as
 * `observed-from-source` and, on recall, injected with full authority across
 * sessions and (within a team) users. This gate makes provenance a *derived*,
 * clamped property instead of an honour-system label, and tags every write with
 * the taint marker the recall fence (U1) honours.
 *
 * It is purely a WRITE-side concern: it owns the trust LABEL on the stored
 * record. It does not touch recall assembly (U1's seam).
 */

/** Signals about the run, used to derive an upper bound on the write's trust. */
export type RunTrustSignals = {
  /**
   * True when the run consumed output from any tool. deep.agent's reusable core
   * cannot know which product tools are trustworthy, so — fail-safe — ANY tool
   * output is treated as untrusted-derived. A model-authored memory from such a
   * run may be at most `inferred-by-model`.
   */
  consumedToolOutput: boolean
  /**
   * True when this run RECALLED at least one tainted memory record (a prior
   * `untrusted-derived` write). Taint must propagate through recall→write: a
   * later no-tool run that reasoned over tainted recalled memory is itself
   * untrusted-derived, so its write cannot be laundered back to
   * `first-party-trusted`. Defaults false (fail-safe). See agent.ts write seam.
   */
  consumedTaintedMemory?: boolean
  /**
   * True only when the content the caller wants to persist was literally
   * confirmed by the user in this turn (not merely produced by the model). Lets
   * a genuine `confirmed-by-user` write through; defaults false (fail-safe).
   */
  userConfirmedContent?: boolean
}

/** What the caller asked to remember (mirrors `RunInput.remember`, trust-relevant fields). */
export type RequestedProvenance = {
  provenance?: Provenance
  source?: MemorySource
  derivedFrom?: MemoryDerivation
}

/** How an over-asserted provenance is handled. */
export type OverAssertionPolicy = 'downgrade' | 'reject'

export type ProvenanceGateConfig = {
  /**
   * `downgrade` (default, fail-safe): clamp an over-asserted write to the
   * highest provenance the run substantiates, and record it tainted.
   * `reject`: throw {@link MemoryProvenanceError} instead of silently storing.
   */
  onOverAssertion?: OverAssertionPolicy
}

/** The trust label the gate decided for a write, plus whether it clamped it. */
export type GatedProvenance = {
  /** The provenance that may actually be persisted (clamped if needed). */
  provenance: Provenance
  /** The derived trust label of the content (never caller-upgraded). */
  source: MemorySource
  /** The taint trail to persist (passed through). */
  derivedFrom?: MemoryDerivation
  /** True when the requested provenance was lowered to satisfy the gate. */
  downgraded: boolean
  /** The provenance the caller asked for (for audit / logging). */
  requestedProvenance: Provenance
}

/** Raised when an over-asserted write is rejected (strict policy). */
export class MemoryProvenanceError extends Error {
  override readonly name = 'MemoryProvenanceError'
  constructor(
    public readonly requested: Provenance,
    public readonly maxAllowed: Provenance,
    reason: string,
  ) {
    super(
      `Memory write asserts provenance "${requested}" but the run only substantiates "${maxAllowed}": ${reason}`,
    )
  }
}

/** The provenance a caller falls back to when none is asserted (the dangerous class). */
const DEFAULT_REQUESTED_PROVENANCE: Provenance = 'inferred-by-model'

/**
 * Derive the content's trust label from the run, NEVER from the caller's
 * assertion. Fail-safe: a run that consumed any tool output OR recalled any
 * tainted memory, or a caller who did not prove the content is first-party,
 * yields `untrusted-derived`. A caller cannot upgrade to `first-party-trusted`;
 * only the run's own signals can.
 */
const deriveSource = (
  signals: RunTrustSignals,
  userConfirmed: boolean,
): MemorySource => {
  // User-confirmed content is first-party even if tools also ran this turn:
  // the user vouched for the exact string being stored.
  if (userConfirmed) return 'first-party-trusted'
  // Untrusted input taints the conclusion the model may have drawn: either tool
  // output in this run, OR tainted memory recalled into it (taint propagates
  // through recall→write so a later no-tool run cannot launder it clean).
  if (signals.consumedToolOutput || signals.consumedTaintedMemory === true) {
    return DEFAULT_MEMORY_SOURCE
  }
  // No tools, no tainted recall, no user confirmation: a pure model turn is
  // still an inference, but it consumed no untrusted body — treat as first-party
  // (system-authored).
  return 'first-party-trusted'
}

/**
 * The highest provenance a write may carry, given its derived source and whether
 * the user confirmed the content. This is the UPPER BOUND the caller's assertion
 * is clamped to.
 */
const maxAllowedProvenance = (
  source: MemorySource,
  userConfirmed: boolean,
): Provenance => {
  // Untrusted-derived content can NEVER be a verified observation.
  if (source === 'untrusted-derived') return 'inferred-by-model'
  // First-party + user literally confirmed → may stand as a user confirmation.
  if (userConfirmed) return 'confirmed-by-user'
  // First-party but only model-authored → still an inference, not an observation.
  return 'inferred-by-model'
}

/**
 * Whether `requested` exceeds `ceiling` on the trust ladder. Only verified-
 * observation provenances (`observed-from-source`, `confirmed-by-user`) are
 * "higher" than an inference; `imported` is a sideways class (externally
 * provided, not self-asserted) and is left untouched here.
 */
const exceeds = (requested: Provenance, ceiling: Provenance): boolean => {
  if (requested === ceiling) return false
  if (!isVerifiedObservationProvenance(requested)) return false
  // `requested` is a verified-observation class; it exceeds the ceiling unless
  // the ceiling is itself that same (or a higher verified) class.
  if (ceiling === 'confirmed-by-user') return false // top of the ladder
  if (ceiling === 'observed-from-source') {
    // observed-from-source is allowed; only confirmed-by-user would exceed it.
    return requested === 'confirmed-by-user'
  }
  return true
}

/**
 * Gate a memory write's provenance against what the run actually substantiates.
 *
 * - Derives the content's trust label (`source`) from the run, never the caller.
 * - Clamps an over-asserted provenance down to the run's upper bound (default),
 *   or rejects it ({@link MemoryProvenanceError}) under the `reject` policy.
 * - Untrusted-derived content is always recorded tainted and can be at most
 *   `inferred-by-model`.
 *
 * Pure and side-effect-free so it is unit-testable in isolation.
 */
export const gateMemoryProvenance = (
  requested: RequestedProvenance,
  signals: RunTrustSignals,
  config: ProvenanceGateConfig = {},
): GatedProvenance => {
  const userConfirmed = signals.userConfirmedContent === true
  const requestedProvenance = requested.provenance ?? DEFAULT_REQUESTED_PROVENANCE
  const source = deriveSource(signals, userConfirmed)
  const ceiling = maxAllowedProvenance(source, userConfirmed)

  if (exceeds(requestedProvenance, ceiling)) {
    if (config.onOverAssertion === 'reject') {
      throw new MemoryProvenanceError(
        requestedProvenance,
        ceiling,
        source === 'untrusted-derived'
          ? 'the run consumed untrusted tool/report output, so a model-authored memory cannot be a verified observation'
          : 'the content was not confirmed by the user',
      )
    }
    return {
      provenance: ceiling,
      source,
      derivedFrom: requested.derivedFrom,
      downgraded: true,
      requestedProvenance,
    }
  }

  return {
    provenance: requestedProvenance,
    source,
    derivedFrom: requested.derivedFrom,
    downgraded: false,
    requestedProvenance,
  }
}
