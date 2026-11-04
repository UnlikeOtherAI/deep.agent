# Public web gathering

`createAgent()` includes one `web_gather` tool by default. It reads public HTTP
pages, converts HTML to clean text with links, and returns source URLs, status,
fetch time, a SHA-256 content hash and an explicit response truncation flag.
There is no crawler service, browser or inference call inside the reader.

Disable the default with `createAgent({ ...config, web: false })`. This removes
the tool from both discovery and dispatch. Explicit `ToolRegistry` instances
remain restricted to their supplied tools; they never acquire defaults.
Supplying a custom `web_gather` requires disabling the default to avoid a name
collision.

## Search and multiple pages

A host can supply `web: { search }`. The adapter receives the original query,
cancellation signal and invocation context, and owns provider credentials,
authorization and metering. Only then does the advertised action enum include
`search`. Search results are discovery evidence; the model reads chosen source
URLs with `read`, follows useful links and cites the pages it actually read.

The model chooses relevance and follow-up work. There is no keyword classifier,
second planner, automatic paid escalation or promise of exhaustive site coverage.
HTTP reading does not render JavaScript. The existing `createCrawlerTool` and
Crawl4AI client remain explicit integrations, separate from this default: a
browser crawler needs its own tested public-egress policy, including redirects
and subrequests, before it can become an automatic option. Scrapling is not a
new dependency or running service.

## Evidence lifetime and limits

Each run creates its own session and disposes it in `finally`, including failure
and cancellation. Results are retained as JSON in memory, bound to the run and
principal. A response contains `sourceId`, `content`, `offset`, `nextOffset` and
`totalChars`; call `evidence` with the returned ID and next offset until it is
null. Offsets refer to the serialized JSON envelope, not just the page text.
Range reads make no network call. The buffer holds at most two million
characters, evicts oldest results explicitly and rejects expired handles.
Nothing is persisted or shared between concurrent runs.

Each HTTP read has a 15-second deadline, a 512,000-byte body cap and at most
five redirects. Requests accept identity encoding; unsupported compressed
responses fail rather than bypassing the byte cap. URL credentials, local and
special-use addresses are rejected. Every connection pins validated DNS answers;
redirect destinations are validated again. HTML cleanup removes navigation,
scripts and structurally hidden elements while retaining article headers,
footnotes, caveats and whole-page form containers. Contact links retain their
`mailto:` and `tel:` targets as evidence; transport still accepts only HTTP(S). It cannot infer relevance or detect every form of visual
boilerplate. Non-HTML text retains its original text format; binary types fail.

## Host-owned runners

`gatherWeb` and `readWebPage` return the full available result for products with
their own runner, grants, metering and evidence store. `createWebGatheringSession`
exports the same default tool for a host that needs its run-local buffer; create
one per run and call `close()` in `finally`. A trusted transport adapter must
enforce public egress, redirects, cancellation and byte limits itself. Models
cannot supply transport, credentials or policy options.

Nessie uses its existing runner, so constructor defaults alone do not integrate
it. Its adapter must preserve Ledger search, existing operation grants and
retained-evidence readback while reusing this implementation.

## Validation

`web-gathering.test.ts` covers automatic discovery, disable behavior, the actual
advertised schema, source fidelity, status/type errors, public-address admission,
cancellation, long-result readback without refetching and evidence isolation.
These deterministic checks prove plumbing and data handling, not a model's
research quality or live browser capability.
