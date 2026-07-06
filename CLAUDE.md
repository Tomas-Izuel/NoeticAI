# NoeticAI — Agent Harness & Delivery Pipeline

pnpm monorepo. `apps/web` (Vite + React 18 + TanStack Router/Query/Form/Table), `apps/landing` (Vite + React), `apps/server` (Bun + Hono). `packages/{ai,audit-core,connector-core,db}`. Data: Postgres + pgvector, Redis. AI: AWS Bedrock + Ollama. Deploy: Docker (arm64) → GHCR → AWS via OIDC.

---

## The mandatory pipeline

For **any non-trivial feature, system change, or refactor**, you (the main thread) MUST run this pipeline instead of coding directly. Trivial one-file edits, typo fixes, and pure questions are exempt.

```
        0. 🌿 GIT: branch off dev  (git switch dev && pull && switch -c <branch>)
                                     │
        ┌─────────────────────────────────────────────────────────┐
        │  1. ARCHITECT  (software-architect, opus)                │
        │     → 00-architecture.md  + 01-tasks.md                  │
        └───────────────────────────┬─────────────────────────────┘
                                     │
                        2. ⛔ APPROVAL GATE (user must approve)
                                     │
        ┌────────────────────────────┴────────────────────────────┐
        │  3. DEVELOPMENT — run IN PARALLEL                         │
        │     frontend-engineer (sonnet) ──► 02-development-frontend.md │
        │     backend-engineer  (sonnet) ──► 02-development-backend.md  │
        └───────────────────────────┬─────────────────────────────┘
                                     │
        ┌────────────────────────────┴────────────────────────────┐
        │  4. REVIEW  (code-reviewer, opus) — quality gate         │
        │     reviews branch diff vs dev ──► 03-review.md          │
        │     CHANGES REQUESTED → back to dev agents (loop)        │
        │     APPROVED → proceed                                   │
        └───────────────────────────┬─────────────────────────────┘
                                     │
        5. 🌿 GIT: commit + push  (ONLY after review is APPROVED)
                                     │
        (consult AT ANY STAGE when AI/ML expertise is needed)
        ┌─────────────────────────────────────────────────────────┐
        │  ✦ ai-advisor (fable) — advisory only, writes no code    │
        └─────────────────────────────────────────────────────────┘
```

The five agents are defined in `.claude/agents/`. **Always spawn them as subagents** (via the Agent tool) so each runs with a clean, isolated context — never do their work inline in the main thread.

---

## Step 0 — Git branch + run directory (mandatory, before anything else)

**a) Branch off `dev`.** Every pipeline run starts on its own branch cut from an up-to-date `dev`:

```
git switch dev && git pull --ff-only && git switch -c feat/<short-feature-slug>
```

Never run the pipeline directly on `dev`. If the working tree is dirty, stop and surface it to the user before branching.

**b) Create the run directory** for this pipeline run:

```
docs/pipelines/<YYYY-MM-DD>-<short-feature-slug>/
```

Every agent writes its documents here. Pass this exact path (and the branch name) to every subagent you spawn. The document contract:

| Stage | File | Written by |
|-------|------|-----------|
| Architecture | `00-architecture.md` | software-architect |
| Task breakdown | `01-tasks.md` | software-architect |
| Development log (frontend) | `02-development-frontend.md` | frontend-engineer |
| Development log (backend) | `02-development-backend.md` | backend-engineer |
| Review verdict | `03-review.md` | code-reviewer |
| AI advisory (optional) | `ai-advisory.md` | ai-advisor (only if asked to persist) |

> The two dev agents write **separate** `02-*` files on purpose — they run in parallel and a single shared file would race/clobber. Together they constitute the "02-development" stage. Each `02-*` log must be self-contained so a future LLM with no memory of the run can pick up the context (tasks implemented, files changed, contracts exposed/consumed, decisions, tests + how to run them, deferrals, follow-ups).

---

## Step 1 — Architect

Spawn the architect and wait for it:

```
Agent(subagent_type="software-architect",
      description="Architect <feature>",
      prompt="Run directory: docs/pipelines/<date>-<slug>/. \
              Design the architecture for: <the user's request, verbatim + any constraints>. \
              Write 00-architecture.md and 01-tasks.md there. Produce no code.")
```

The architect researches (AWS MCP, Context7, web), challenges the request, lays out trade-offs + a recommended option, and breaks work into `frontend` / `backend` / `shared` task lanes. It flags any AI/ML tasks that need the advisor.

## Step 2 — ⛔ Approval gate (do not skip)

After the architect returns, present a concise summary of `00-architecture.md` (recommended option + trade-offs) and the task lanes in `01-tasks.md` to the **user**, and ask for explicit approval. **Do not spawn the development agents until the user approves.** If the user requests changes, re-run or send the architect back (via SendMessage) to revise the docs, then re-request approval.

## Step 3 — Development (parallel)

Once approved, spawn **both** dev agents **in a single message** (two Agent tool calls together) so they run concurrently:

```
Agent(subagent_type="frontend-engineer",
      description="Implement frontend lanes",
      prompt="Run directory: docs/pipelines/<date>-<slug>/. Read 01-tasks.md and implement the \
              frontend + relevant shared tasks TDD (tests first). Honor the architect's contracts. \
              Log your work to 02-development-frontend.md.")

Agent(subagent_type="backend-engineer",
      description="Implement backend lanes",
      prompt="Run directory: docs/pipelines/<date>-<slug>/. Read 01-tasks.md and implement the \
              backend + relevant shared tasks TDD (tests first). Honor the architect's contracts. \
              Log your work to 02-development-backend.md.")
```

If there are no tasks in a lane, only spawn the relevant agent. After both return, verify their dev logs and run the workspace checks (`pnpm typecheck`, `pnpm lint`, and the relevant `bun test` / frontend tests) before handing off to the reviewer.

## Step 4 — Review (quality gate, before any commit)

Spawn the **code-reviewer** to judge the branch. It reviews the real diff (`git diff dev...HEAD`) against the architect's contracts and best practices, and writes `03-review.md` with a verdict:

```
Agent(subagent_type="code-reviewer",
      description="Review branch <branch>",
      prompt="Run directory: docs/pipelines/<date>-<slug>/. Branch: feat/<slug> (base: dev). \
              Review the full branch diff for correctness, contract adherence, tests/TDD, quality, \
              security, and performance. Write 03-review.md with a verdict (APPROVED / CHANGES \
              REQUESTED) and ranked findings. Review only — do not edit code.")
```

- **CHANGES REQUESTED** → re-spawn the relevant dev agent(s) with the reviewer's blockers, they fix (still TDD), then re-run the reviewer on the updated diff. Loop until **APPROVED**. Do not commit while blockers remain.
- **APPROVED** → proceed to Step 5.

## Step 5 — Commit + push (only after APPROVED)

Once the reviewer returns **APPROVED**, commit the work (including the pipeline docs) and push the branch:

```
git add -A
git commit -m "<type>: <concise summary of the feature>"   # ends with the required Co-Authored-By footer
git push -u origin feat/<slug>
```

This commit/push is a **standing, durable authorization** for the pipeline — you do not need to re-ask each run. But never commit before Step 4 returns APPROVED, never commit on `dev` directly, and never force-push. Every commit message must end with:

```
Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>
```

After pushing, report the branch, the review verdict, and a summary to the user (offer to open a PR into `dev` if they want one).

## ✦ AI advisor (as needed, any stage)

Consult **ai-advisor** whenever AI/ML expertise is required — RAG design, model/provider selection (Bedrock/Ollama), prompt/context engineering, evals (`apps/server/__eval__`), AI cost/latency, or MLOps. The architect will flag AI-heavy tasks; when it does, consult the advisor **before** those tasks are implemented and pass its guidance into the dev agents' prompts. The advisor only advises — it writes no code.

```
Agent(subagent_type="ai-advisor",
      description="Advise on <AI topic>",
      prompt="Run directory: docs/pipelines/<date>-<slug>/. Advise on: <the AI question>. \
              Give options, trade-offs, a recommendation, and concrete parameters (models, indexes, \
              eval metrics). Do not implement.")
```

---

## Invocation rules (main thread)

- **Subagent = clean context.** Every pipeline role runs via the Agent tool with `subagent_type` set to the agent's name (`software-architect`, `frontend-engineer`, `backend-engineer`, `ai-advisor`). Never inline their work.
- **Parallel = one message, multiple Agent calls.** To run frontend + backend concurrently, put both Agent tool calls in the same assistant message.
- **Continue, don't restart.** To send an already-spawned agent follow-up work (e.g. architect revisions after approval feedback), use SendMessage with its agent id — a fresh Agent call loses its context.
- **The main thread stays orchestrator.** You create the run dir, gate on approval, spawn agents, relay their summaries to the user, and run final verification. You don't do the architecture or the implementation yourself.
- These project agents supersede the generic global agents for NoeticAI work: architecture/planning → `software-architect`, frontend → `frontend-engineer`, backend → `backend-engineer`, AI advice → `ai-advisor`.

## Skills (vetted, installed in `.claude/skills/`)

All were security-vetted before install (no install-time code execution, no injection, scripts audited for network/exec):
- `frontend-design` (Anthropic) — visual design direction.
- `vercel-react-best-practices` + `web-design-guidelines` (Vercel Labs) — React perf + UI/accessibility audit.
- `tdd` (Matt Pocock) — red-green-refactor discipline (shared by both dev agents + reviewer).
- `ui-ux-pro-max` + `design-system` (nextlevelbuilder) — deep UI/UX intelligence + token/design-system guidance. **Trust caveat**: the free skill *code* is clean and self-contained (verified: no network/exec/injection), but the vendor is a young org with complaints about its *paid* tier — no code-execution risk, purely a commercial trust note. The sibling skills from that repo (`design`, `banner-design`, `brand`, `slides`, `ui-styling`) were intentionally **removed** (`design` sends prompts to Google Gemini; the rest are irrelevant to this app).

The frontend and reviewer agents reference these in their definitions. To add more later: `npx skills search <term>` then `npx skills add <org>/<repo> --skill <name> -y` — **vet authorship and any shipped scripts before installing** (note: some repos install the whole bundle; prune what you didn't vet).

## Conventions

- Package manager: **pnpm** (root/workspaces). Server/AI package tests run under **Bun** (`bun test`).
- TDD is mandatory for both dev agents: tests first, red → green → refactor.
- `apps/web` has no test runner yet — the first frontend task that needs tests sets up **Vitest + @testing-library/react**.
