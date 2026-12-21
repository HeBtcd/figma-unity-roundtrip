# figma-unity-roundtrip

`figma-unity-roundtrip` is a table-driven Figma-to-Unity UI generation and non-destructive roundtrip sync toolset for Unity uGUI and Prefabs (`MIT` license, Node.js `>= 22.15`).

## Architecture

| Path | Role |
| --- | --- |
| `core/` | Pure domain-free reconciliation kernel (`reconcile.mjs`), rule-table parser (`rows.mjs`), and tests including `override-oracle.test.mjs` (reads adapter path from `F2U_ADAPTER`, defaulting to `node_modules/figma-adapter/translator/translator.bundle.mjs`) |
| `shell/` | Command dispatcher (`cli.mjs`), workspace/project context (`context.mjs`, `model.mjs`), field flattening (`mu.mjs`), and sync orchestration (`unity-sync.mjs`) |
| `backend/unity/` | Unity YAML, GlobalObjectId (`ids.mjs`), cell, value, and project view modules (`unityfile.mjs`, `view.mjs`) |
| `frontend/figma/` | Figma document session, identity, declarations, and zip handling |
| `render/` | Deterministic `figma-render/1` IR normalizer (`figma-render.mjs`, accepts `.json` or `.zip`) |
| `node_modules/figma-adapter/` | Standalone npm package (`HeBtcd/figma-adapter`) supplying the `.fig`/design translator (`translator/translator.bundle.mjs`) and restore runtime |
| `unity/` | Unity Editor/Runtime C# package (`unity/package.json`), optional `F2U.FigmaGraph` (`unity/Runtime/FigmaGraph/F2U.FigmaGraph.asmdef`, requires `https://github.com/HeBtcd/figma-graph.git` for `F2U_FIGMA_GRAPH`), optional `F2U.Editor.Simulator` (`unity/Editor/SimulatorBridge/F2U.Editor.Simulator.asmdef`, requires `com.hebtcd.editor-simulator` for `F2U_EDITOR_SIMULATOR`), and `unity/Check~/F2UCheck.csproj` wire transcript verifier |
| `e2e/` | Black-box CLI process tests (`cli-process.test.mjs`), simulator-driven closed-loop tests (`closed-loop.mjs`, `closed-loop.test.mjs`, `e2e/simulator-driver/`), external tool pinning (`tool-pins.mjs`), and synthetic closed-loop demo renderer (`render-demo.mjs`) |
| `scripts/` | Adapter bundle relocatability check (`check-adapter-bundle.mjs`), Ax10 commit guard check (`check-guard-commits.mjs`), wire transcript generator (`wire-transcript.mjs`), and env-driven simulator scripts (`check-sim-isolation.mjs`, `provision-sim-shell.mjs`) |

## CLI Usage

`shell/cli.mjs` reads one JSON request from `stdin`, optionally loads an adapter module via `--adapter <path>` or `F2U_ADAPTER`, executes one command (`status`, `tree`, `fields`, `sync`, `add`, `preview`), and writes one JSON response line to `stdout`:

```sh
node shell/cli.mjs --adapter node_modules/figma-adapter/translator/translator.bundle.mjs
```

## Setup & Verification

To enable the optional `F2U_FIGMA_GRAPH` runtime assembly (`F2U.FigmaGraph`, `unity/Runtime/FigmaGraph/F2U.FigmaGraph.asmdef`) in a Unity project, add `"com.roundtrip.figma-graph": "https://github.com/HeBtcd/figma-graph.git"` to the host project's `Packages/manifest.json`. Without it, `com.roundtrip` compiles cleanly with `F2U.FigmaGraph` constrained off. Likewise, `F2U.Editor.Simulator` (`unity/Editor/SimulatorBridge/F2U.Editor.Simulator.asmdef`) activates only when `com.hebtcd.editor-simulator` is installed.

```sh
npm ci --ignore-scripts
npm test
npm run check:adapter
npm run check:editor
```

Scripts in `package.json`:

| Script | Action |
| --- | --- |
| `npm test` | Runs `core/*.test.mjs` and `e2e/*.test.mjs`, plus `node render/figma-render.mjs --selftest` |
| `npm run test:e2e` | Runs `e2e/cli-process.test.mjs` and `e2e/closed-loop.test.mjs` |
| `npm run check:adapter` | Verifies `node_modules/figma-adapter/translator/translator.bundle.mjs` loads and relocates cleanly |
| `npm run check:editor` | Emits `.work/wire.json` and verifies it (plus `MirrorLaws`) with `dotnet run -c Release --project unity/Check~` (.NET SDK 8.0+) |
| `npm run check:guards -- <base-ref>` | Verifies commits in `<base-ref>..HEAD` do not mix guard files with code files |

### Optional Environment-Driven Scripts

- `core/override-oracle.test.mjs` uses `F2U_ADAPTER` (defaulting to `node_modules/figma-adapter/translator/translator.bundle.mjs`).
- `e2e/tool-pins.mjs` pins external `unity-editor-simulator` and `stylus` checkouts under `.work/tools/` (override with `F2U_SIMULATOR_DIR` and `F2U_STYLUS_DIR`).
- `scripts/provision-sim-shell.mjs` requires `F2U_SIMULATOR_DIR` (and optionally `F2U_FIGMA_GRAPH_DIR`) to generate isolated Unity simulator shells.
- `scripts/check-sim-isolation.mjs` requires `UNITY_BIN` plus `F2U_FIXTURE_DOC`, `F2U_FIXTURE_RULES`, and `F2U_DOC_RULES` (or `F2U_FIXTURE_DIR`), and optionally `F2U_ADAPTER`.

## External Visual Verification

Visual regression diffs between captured Unity/reference frame directories are performed with the external [`okdiff`](https://github.com/HeBtcd/okdiff) tool rather than inside this repository. This is separate from `e2e/render-demo.mjs`, which renders a synthetic closed-loop workflow demo driven by `stylus` and does not validate real Figma-to-Unity pixel fidelity.
