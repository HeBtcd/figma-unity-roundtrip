# Contributing

- Read [AGENTS.md](AGENTS.md) before editing; every change must preserve the 5-map boundary (`apply ∘ μ ∘ κ ∘ (λ × ρ)`).
- Keep guard files (`AGENTS.md`, `CLAUDE.md`, `package.json`, `.github/`, `scripts/`, `core/guardrails.test.mjs`, `core/reconcile.laws.test.mjs`, `unity/Check~/`) in guard-only commits separate from code/doc commits (`npm run check:guards -- origin/main`).
- Keep all source and test files comment-free and free of unit mocks; verify changes with `npm test` and `npm run check:editor`.
