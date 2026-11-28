# Working in this repo

Verbatim is a take-home assignment with a fixed design and a hard deadline. Read these before changing anything:

1. `docs/spec.md` — what to build. Section 13 lists the build blocks and the check that ends each one.
2. `DECISIONS.md` — why each choice was made. If the spec and this file disagree, this file wins and the spec gets fixed.
3. `.impeccable.md` — design context for any screen work.
4. `README.md` — its Tested section says what has been run, and where.

## Commands

```sh
pnpm install
pnpm turbo run build lint typecheck test   # must pass before any commit
pnpm format                                # biome, writes fixes
docker compose up                          # the stack; LLM_MODE=fake for no key
node scripts/e2e.mjs                       # the end-to-end check, fake LLM, writes verify-report.txt
docker compose --profile test run --rm tests   # integration tests (test:int) only
```

Tests that need Postgres and Redis run against the compose services, on the `verbatim_test` database and Redis database 1.

## How to work

- **One block at a time.** Start by saying what the block will create and how it will be checked, then wait for a go. Stop at the end of the block.
- **Finish means checked.** Run the block's check from the spec. If something could not be run, say so plainly.
- **Smallest thing that meets the spec.** No abstraction with one user, no code for later.
- **Say why.** Every line has to be explained in an interview, so give the reason for each choice that is not obvious, in a comment or in the reply.
- **Keep the README true.** When a test run changes what is proven, update its Tested section and the results at the end of `docs/testing.md`.
- **Check docs before pinning.** Prisma, BullMQ, unpdf and the Anthropic SDK change often. Pin exact versions.

## Hard rules

- **The session logs are published.** No secrets, and nothing about other projects or machines, in any session.
- **The LLM key is typed into `.env` by hand.** Never ask for it, print it, or put it in a file that is tracked.
- **Git.** Check `git config user.email` is the owner's personal address before the first commit on a new machine. Commit only when asked. Work on a branch and merge to `main` when the block's check passes.
- **Do not commit session logs.** They go in a gist, per the brief.

## Outside the repo

- Requirement checklist: `claude.ai/artifact/UqUYNAtqFW7Tmu2ct2T2rF`
- Design: `.impeccable.md` for the direction, `apps/web/src/styles.css` for the theme. Component docs: `beui.dev/r/{slug}.md`.
- The brief: `github.com/Lomi-Labs/take-home-assignment`
