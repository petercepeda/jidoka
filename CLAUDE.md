# Working on Jidoka

Jidoka is a desktop workbench where agents do the reading, drafting and checking and the person decides what goes out under their name. Read `docs/design-essence.md` before changing behaviour: its principles (IDs like D2, E1, H1) are cited in code comments and tests, and they win over convenience.

## Commands

```
npm install
npm run typecheck          # whole repo, strict
npm test                   # core + adapters, node --import tsx --test
npm run dev -w @jidoka/app
npm run build -w @jidoka/app
```

Run typecheck, tests and the app build before every commit. Node 22.5+ (built-in `node:sqlite`).

## Layout

- `packages/core`: pure TypeScript, no UI, no I/O of its own. Work items, runs, prompts, review and reply drafts, risk, store, the RunService.
- `packages/adapters`: everything that touches the outside world (gh, git worktrees, the agent CLI), behind interfaces defined in core.
- `packages/app`: Electron main, preload bridge (`window.jidoka`), React renderer.

## Rules that are easy to break

- Anything that shells out goes through the injectable `Exec` / `Spawn`, so it is tested with fakes and no real git or network. New adapters get the same.
- Lookups return `found | absent | unavailable`. Unavailable is never treated as empty or as a guess. Degrade, never break.
- Numbers shown to the person are counted by software, not written by the agent (E1). The agent writes prose.
- The renderer may import only `@jidoka/core` subpaths (`/inbox`, `/review`, `/replies`, `/composition`, ...), never the index, and only types or pure helpers.
- Electron: contextIsolation and sandbox stay on. New IPC goes through the `IPC` constants, the preload and `shared/api.ts` together.
- Text that goes to GitHub passes `safeMarkdown` (no bare HTML, no live @mentions). Review comments must sit on lines the PR diff shows.
- Builds branch from a freshly fetched `origin/<base>`, never from local main. A failed fetch stops a build.
- Nothing is submitted for the person: a new review stays pending, and approving, requesting changes and resolving stay theirs. Replies to threads they chose are the one thing posted automatically, with the byline.
- Tracker writes keep the original text (H1). Ask before changing that.

## Keep out of the repo

Never commit: databases (`*.db`, `-wal`, `-shm`), `runs/*.jsonl`, `.env` files, tokens, or anything under the app's userData folder. Never put an employer's name, internal tool names, or real ticket content in code, tests, fixtures, docs or commit messages: fixtures use invented projects and `DEMO-n` keys. A local pre-commit hook blocks the known patterns; do not bypass it.

## Git

Commit in small, described steps. Ask before pushing, and never force-push. Use the user's name and email already in the history.

## How the person likes to work

Start small and keep it simple. The product is about streamlining and removing unnecessary steps, so prefer fewer clicks over more confirmation, and let selecting what to act on be the safety. Show results the person can look at (a screenshot, a table) rather than describing effort. When something changes behaviour they will notice, say so in one line.

## Likely next

Run history tab on a work item (the logs from past builds, reviews and address runs, read from `runs/*.jsonl`, loaded when a row is opened). Jira as a second ticket provider. Issue write-back, which needs the H1 confirmation. A repo picker in Settings.
