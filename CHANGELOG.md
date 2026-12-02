# Changelog

## 0.2.0

- Single reconciliation kernel `core/reconcile.mjs` (`κ`) with pure-E2E conformance (`core/kernel.test.mjs`, `core/unity-sync.test.mjs`, `core/spec.test.mjs`, `core/regressions.test.mjs`) and seeded property laws (`core/reconcile.laws.test.mjs`).
- Stratified pipeline across `frontend/figma/`, `backend/unity/`, `shell/`, `render/`, and Unity 2022.3 `F2U.Editor` (`unity/Editor/`).
- Separated Ax10 guard checks (`scripts/check-guard-commits.mjs`, `core/guardrails.test.mjs`, `unity/Check~/`).
