# Jidoka

Automation with a human touch. Jidoka is a desktop workbench for the part of
software work that is still yours: deciding what to build, judging what an AI agent
produced, and choosing what goes out under your name.

Agents read, draft, run and check. You decide. Jidoka puts the right decision, with the
right context, in front of you, and makes the agent's work cheap to inspect.

See `docs/design-essence.md` for the principles and `docs/architecture.md` for how it is built.

## Layout

- `packages/core`: pure TypeScript, no UI. Work items, runs, scoring, risk, ticket providers, store.
- `packages/app` (planned): the desktop shell.

## Develop

```
npm install
npm run typecheck
npm test
```

Requires Node 22.5 or newer (uses the built-in `node:sqlite`).

## Running the desktop app

Install dependencies on the machine that will run the app (do not sync `node_modules` between machines: it holds platform-specific binaries), then:

```
npm install
npm run dev -w @jidoka/app      # opens the app with hot reload
npm run build -w @jidoka/app    # production build
npm test                        # core and adapter tests
```

With nothing in it yet, the inbox points to the first step: set up repositories in Settings, then add work.

## Installing on a Mac

Build it on the Mac that will run it. It is then never marked as downloaded, so it opens without a warning; it is signed for that computer only.

```
npm install
npm run install-app -w @jidoka/app    # builds Jidoka.app and puts it in /Applications
```

Run the same line again to update. `npm run package -w @jidoka/app` builds it into `packages/app/release` without installing (on Windows too).

Opened from the Dock, an app does not get the PATH your Terminal has, so Jidoka asks your login shell for it at start. That way `claude`, `gh` and Homebrew's `git` are found as they are in Terminal. Sign in to each once, in Terminal: `claude` and `gh auth login`.

The installed app keeps its data in the same folder as `npm run dev`, so settings and history carry over.

## GitHub Enterprise

Put your company's GitHub host (like `github.example.com`) in Settings, under GitHub host, and log in to it once with `gh auth login --hostname github.example.com`. Every GitHub call, the agent's included, then goes there, and links to any other GitHub are refused by name.
