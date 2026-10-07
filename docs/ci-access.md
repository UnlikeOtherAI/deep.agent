# CI access to this private repo

`@deep/*` installs from a pinned commit of this repository, which is private. A
consumer's CI therefore needs read access before `pnpm install` can resolve
`@deep/agent`. This is the whole setup.

Two mechanisms work. Pick by whether the consumer already uses SSH.

---

## The rule that governs both

**The credential is a repository secret. It is never written into a workflow file,
a `.npmrc`, a `package.json`, a lockfile, or any tracked file.**

A token pasted into a workflow is committed to git history, and history is readable
by everyone with repo access and survives deletion of the line. A leaked token with
`repo` scope can read every private repository the account can reach — which, for
this org, is all of them. Rotating it afterwards does not un-leak the commits it was
in.

If you find a token in a tracked file anywhere in the estate, treat it as
compromised: **rotate it first, then remove it.** Removing it without rotating just
hides it.

---

## Option A — fine-grained PAT over HTTPS (recommended)

Best when the consumer's CI has no SSH agent, which is the default for
`actions/checkout` + `pnpm/action-setup`.

### 1. Mint the token

GitHub → Settings → Developer settings → **Fine-grained personal access tokens**.

| Field | Value |
|---|---|
| Resource owner | `UnlikeOtherAI` |
| Repository access | **Only select repositories** → `deep.agent` |
| Permissions | **Contents: Read-only** |
| Expiration | 90 days, calendared for rotation |

Do not use a classic PAT. A classic token's `repo` scope grants **write** to **every**
repository the account can reach; this needs read on exactly one.

### 2. Store it as a secret in the consumer repo

Run this yourself — it prompts for the value and never puts it on the command line
or in shell history:

```bash
gh secret set DEEP_AGENT_READ_TOKEN --repo UnlikeOtherAI/<consumer-repo>
```

### 3. Consume it in the workflow

Rewrite the SSH URL to an authenticated HTTPS one for the duration of the job, so
the pinned `git+ssh://` URLs in `package.json` resolve without being edited:

```yaml
      - name: Authorize @deep/* fetch
        env:
          DEEP_AGENT_READ_TOKEN: ${{ secrets.DEEP_AGENT_READ_TOKEN }}
        run: |
          git config --global url."https://x-access-token:${DEEP_AGENT_READ_TOKEN}@github.com/UnlikeOtherAI/deep.agent".insteadOf \
                                  "ssh://git@github.com/UnlikeOtherAI/deep.agent"
          git config --global url."https://x-access-token:${DEEP_AGENT_READ_TOKEN}@github.com/UnlikeOtherAI/deep.agent".insteadOf \
                                  "git@github.com:UnlikeOtherAI/deep.agent"

      - name: Install
        run: pnpm install --frozen-lockfile
```

Notes that matter:

- The rewrite is scoped to **this one repository path**, not to `github.com`. A
  blanket `url."https://…@github.com/".insteadOf "git@github.com:"` sends the token
  to every GitHub fetch in the job, including any third-party dependency.
- `git config --global` writes to the runner's `$HOME/.gitconfig`, which is
  ephemeral. It is never in the workspace and cannot be committed.
- Runners mask registered secrets in logs automatically. Do not `echo` the token to
  defeat that, and do not pass it as a CLI argument, where it can surface in process
  listings.

---

## Option B — deploy key over SSH

Best when the consumer already runs an SSH agent in CI.

Generate an Ed25519 keypair, add the **public** half to `deep.agent` → Settings →
Deploy keys with **write access unchecked**, and store the **private** half as a
secret in the consumer repo:

```bash
ssh-keygen -t ed25519 -C "ci@<consumer-repo>" -f deep-agent-ci -N ""
gh repo deploy-key add deep-agent-ci.pub --repo UnlikeOtherAI/deep.agent --title "<consumer-repo> CI"
gh secret set DEEP_AGENT_DEPLOY_KEY --repo UnlikeOtherAI/<consumer-repo> < deep-agent-ci
rm -f deep-agent-ci deep-agent-ci.pub
```

```yaml
      - uses: webfactory/ssh-agent@v0.9.0
        with:
          ssh-private-key: ${{ secrets.DEEP_AGENT_DEPLOY_KEY }}
```

A deploy key is scoped to one repository by construction, which is why it needs no
permission tuning. The trade-off is that it is per-repository to provision.

---

## Pinning policy

`pnpm install` resolves `#<sha>`, so a consumer is pinned to one commit of this repo
and nothing here can change its build until it chooses to move. That is the point.

- Bump the SHA in a **deliberate PR**, never automatically. The diff between two
  commits of an agent core is a behaviour change, not a version bump.
- The agent manifest pins memory and identity to already pushed immutable
  revisions. When a product also imports one directly, use the **same revision
  and URL form as the agent manifest** to avoid duplicate module identities.
  Internal packages need not share the agent's SHA; their manifests must resolve
  before preparation. See [usage.md](usage.md#install).
- Standalone helpers do not install the Remember service SDK. A product that
  explicitly imports `@remember-ninja/learning` must provision separate scoped
  access for that dependency; never broaden `DEEP_AGENT_READ_TOKEN` implicitly.
- Record which consumer is on which SHA. When a defect is found here, that list is
  what tells you who is exposed.

---

## Local development

No token needed. Use the filesystem link or the vendored copy — see
[usage.md](usage.md#install). A sibling `link:` checkout is fine for hacking on both
repos at once and unsuitable for CI, because the sibling does not exist on a runner.
