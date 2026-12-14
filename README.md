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

    npm install
    npm run typecheck
    npm test

Requires Node 22.5 or newer (uses the built-in `node:sqlite`).

## Running the desktop app

Install dependencies on the machine that will run the app (do not sync `node_modules` between machines: it holds platform-specific binaries), then:

```
npm install
npm run dev -w @jidoka/app      # opens the app with hot reload
npm run build -w @jidoka/app    # production build
npm test                        # core and adapter tests
```

With an empty store the inbox offers "Load sample data".
