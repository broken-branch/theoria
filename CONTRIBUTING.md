# Contributing

## Code standard

- Make the smallest change that makes the feature work. Avoid abstractions with one caller, unused options, and wrappers around simple libraries. Split files over 500 lines.
- Use names that say what a thing is. Comments explain why. Delete code instead of commenting it out. Do not add TODOs; complete the work or record it on the issue.
- Give user-caused errors a message. For system errors, write one log line and return an honest status code.
- Keep each pull request focused and under about 1,000 changed lines. Split larger work into pull requests that each leave the main branch working, and say what remains for the next change.
- When a request is ambiguous, choose the smaller interpretation and say so in the pull request. Leave out work assigned elsewhere.
- Use one `zod` schema for each structured model output and export. It is both the JSON schema given to the model and the validator for its response. Do not parse model prose with regular expressions.

## Tests

- Tests must fail when the behavior they cover is removed. Before keeping a test, identify the one-line code change that would make it fail; delete tests that cannot fail.
- Test behavior through a public surface such as a command, route, or visible component. Do not mock the code under test or assert that a mock was called. The provider boundary (`ModelClient`) is the one seam tests replace, using recorded fixtures.
- Use one test per behavior. Do not repeat behavior across unit and browser tests. Do not add snapshot tests or coverage metrics.
- Do not make model calls in CI or routine tests. A live-model test runs only with `THEORIA_LIVE_MODEL=1` and otherwise skips with a printed reason. Do not use login state to enable it.

## Develop

Requirements: Node 24 or newer and pnpm.

```sh
pnpm install
pnpm exec playwright install chromium
pnpm check
pnpm build
pnpm tarball
```

`pnpm check` runs typechecking, lint, unit tests, and browser tests. `pnpm build` builds each package's `src/` to `dist/`. `pnpm tarball` creates the installable `theoria-<version>.tgz`, compiling the CLI and its workspace packages into `dist/` and rewriting workspace imports to relative paths.

`theoria calibrate` is a developer command that steps through budget tiers for a briefs file when run with `THEORIA_LIVE_MODEL=1`.
