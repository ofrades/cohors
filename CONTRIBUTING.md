# Contributing

## Development setup

```bash
# Clone
 git clone <repo-url> cohors
 cd cohors

# Install tracker dependencies
 cd tracker && bun install

# Configure
 cp .env.example .env
 cp tracker/thread-sources.example.json tracker/thread-sources.json
 # Edit .env and tracker/thread-sources.json with your paths

# Run tests
 bun test
```

## Running tests

```bash
cd tracker && bun test
```

All 127 tests must pass before submitting a PR.

## Code style

- TypeScript with strict mode
- Effect.ts for async orchestration in workflows
- Bun APIs where available (`Bun.file`, `Bun.write`)
- No `any` types — use `unknown` and narrow

## Pull request process

1. Fork the repo
2. Create a feature branch
3. Make your changes
4. Run tests: `cd tracker && bun test`
5. Submit PR with a clear description

## Reporting issues

Open an issue with:
- What you expected to happen
- What actually happened
- Steps to reproduce
- Your environment (OS, T3 Code version, Bun version)
