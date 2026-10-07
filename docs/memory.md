# Memory integration

Remember.ninja owns canonical learned Markdown, revision state, source lineage and erasure. Products using that service install and import its canonical `@remember-ninja/learning` SDK directly. `@deep/memory` supplies the runner's memory types, classification rules and local development store; it has no service SDK dependency. There are no parallel wire DTOs, static bearer credentials, or guessed memory endpoints.

```ts
import { RememberLearningClient } from '@remember-ninja/learning'
const client = new RememberLearningClient({
  baseUrl: 'https://api.remember.ninja',
  headers: async ({ endpoint, operation, body }) => brokerHeaders({ endpoint, operation, body }),
})
await client.call('discover', { query: 'export report', limit: 5, mode: 'production' })
```

The consuming product supplies the request-bound header broker, current source authorization, a `beforeResult` callback that rechecks original authority after the full response body is parsed, historical human attribution, destination scope, verification trials and approvals. The client validates canonical endpoint schemas; it cannot grant access. Both personal and shared cohorts require exact UOA organisation/team/agent references. Personal additionally names its original subject within that team; null-team personal memories are refused. Source graphs retain private subject restrictions as well as team containment. A classifier cannot broaden audience or turn a saved actor tuple into execution authority. Titles, snippets and complete procedures remain permission-first.

The canonical client is separate from the runner's local `MemoryStore` interface. `InMemoryStore` remains a development utility, not a durable learned authority. The previous disabled `RememberNinjaStore` and its optional enabled/static-bearer path have been removed; consumers migrate explicitly to the canonical client and product broker.

Saved instructions, independently supported evidence, and activation are separate. Complete materialisation, use outcomes, source invalidation, suppression and erasure are Remember operations. A client call or helper verifier result is not live deployment proof, an access grant, or a successful execution trial.

Migration: the earlier `RememberLearningClient`, `RememberLearningError`,
`LearningEndpoint`, `LearningInput` and `LearningOutput` re-exports from
`@deep/memory` and `@deep/agent` are removed. Service consumers change those
imports to `@remember-ninja/learning` and pin that dependency explicitly, with
read access scoped to the Remember repository. Context-only and local-store
consumers require access only to deep.agent. The client implementation and its
service-contract tests remain owned by Remember; this package does not wrap or
duplicate them. Pure `distilLearning`/`verifyLearning` helpers remain available
without the service. Git consumers keep immutable, pushed package revisions;
upgrading memory also updates the agent's exact memory dependency revision.
