# figma-unity-roundtrip

Node.js ESM reconciliation engine and Unity 2022.3 C# Editor plugin (`F2U.Editor`) for deterministic, non-destructive Figma-to-Unity UI and Prefab roundtrip synchronization (`apply ∘ μ ∘ κ ∘ (λ × ρ)`).

## Architecture

| Stage | Purpose | Location |
|---|---|---|
| λ Frontend lowering | Figma `.json`/`.zip`/`.fig` normalization into `SourceIR` | `frontend/figma/`, `figma-adapter/` |
| ρ Target adapter | Unity YAML & scene index into `TargetIR` | `backend/unity/` (`unityfile.mjs`, `view.mjs`, `yaml.mjs`, `cells.mjs`, `ids.mjs`) |
| κ Reconciliation kernel | Domain-free pairing, ownership, precedence, and fault planner | `core/reconcile.mjs`, `core/rows.mjs` |
| μ Backend & Editor apply | Value codecs, coordinate transforms, canonical diff, and Inspector apply | `backend/unity/value.mjs`, `shell/mu.mjs`, `unity/Editor/` (`F2U.Editor`) |
| Shell CLI | Single-process JSON command dispatcher (`status`, `tree`, `fields`, `sync`, `add`, `preview`) | `shell/cli.mjs`, `shell/context.mjs`, `shell/unity-sync.mjs` |
| Render | Standalone document-to-IR normalizer (`figma-render.mjs`) | `render/` |

## Commands

- Run kernel, guardrails, laws, adapter, and render tests:
  ```bash
  npm test
  ```
- Compile engine-free C# 9 editor sources and replay wire transcript:
  ```bash
  npm run check:editor
  ```
- Verify committed adapter bundle parity (requires `esbuild@0.28.2` in `figma-adapter/`):
  ```bash
  npm run check:adapter
  ```
- Check Ax10 commit separation against base ref:
  ```bash
  npm run check:guards -- origin/main
  ```
- Dispatch one JSON request over stdin:
  ```bash
  node shell/cli.mjs < request.json
  ```

## Requirements & Docs

- **Host requirements**: Node.js `>= 20` (CI runs Node 22); `.NET 8+` SDK for `unity/Check~` (`check:editor`); Unity `2022.3+` Editor for full `F2U.Editor` package UI & AssetDatabase apply; `figma-adapter/` uses `esbuild@0.28.2` when rebuilding bundles.
- **Contracts**: [AGENTS.md](AGENTS.md) defines the 5-map axioms (Ax1–Ax10) and guard boundaries; [spec/SPEC.md](spec/SPEC.md) defines the wire protocol and invariants.
