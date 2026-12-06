# figma-unity-roundtrip

`figma-unity-roundtrip` is a table-driven Figma-to-Unity UI generation and non-destructive roundtrip sync toolset for Unity uGUI and Prefabs (`MIT` license, Node.js `>= 22.15`).

## Architecture

| Path | Role |
| --- | --- |
| `core/` | Pure domain-free reconciliation kernel (`reconcile.mjs`) and rule-table parser (`rows.mjs`) |
| `shell/` | Command dispatcher (`cli.mjs`), workspace/project context (`context.mjs`, `model.mjs`), field flattening (`mu.mjs`), and sync orchestration (`unity-sync.mjs`) |
| `backend/unity/` | Unity YAML, GlobalObjectId (`ids.mjs`), cell, value, and project view modules (`unityfile.mjs`, `view.mjs`) |
| `frontend/figma/` | Figma document session, identity, declarations, and zip handling |
| `render/` | Deterministic `figma-render/1` IR normalizer (`figma-render.mjs`, accepts `.json` or `.zip`) |
| `node_modules/figma-adapter/` | Standalone npm package (`HeBtcd/figma-adapter@v0.3.0`) supplying the `.fig`/design translator (`translator/translator.bundle.mjs`) and restore runtime |
| `unity/` | Unity Editor/Runtime C# package (`unity/package.json`, optional `https://github.com/HeBtcd/figma-graph.git#v0.3.0` for `F2U_FIGMA_GRAPH` runtime vector/fill/stroke/effect assemblies) and `unity/Check~/F2UCheck.csproj` wire transcript verifier |
| `e2e/` | Black-box CLI process tests (`cli-process.test.mjs`) and simulator-driven closed-loop tests (`closed-loop.mjs`, `closed-loop.test.mjs`, `e2e/simulator-driver/`) |
| `scripts/` | Adapter bundle relocatability check (`check-adapter-bundle.mjs`), Ax10 commit guard check (`check-guard-commits.mjs`), and wire transcript generator (`wire-transcript.mjs`) |

## CLI Usage

`shell/cli.mjs` reads one JSON request from `stdin`, optionally loads an adapter module via `--adapter <path>` or `F2U_ADAPTER`, executes one command (`status`, `tree`, `fields`, `sync`, `add`, `preview`), and writes one JSON response line to `stdout`:

```sh
node shell/cli.mjs --adapter node_modules/figma-adapter/translator/translator.bundle.mjs
```

## Setup & Verification

To enable `F2U_FIGMA_GRAPH` runtime assemblies (`F2U.Paints`, `F2U.Vector`, `F2U.Stroke`, `F2U.Fill`, `F2U.Effect`) in a Unity project, add `"com.roundtrip.figma-graph": "https://github.com/HeBtcd/figma-graph.git#v0.3.0"` to the host project's `Packages/manifest.json`. Without it, `com.roundtrip` compiles cleanly with those optional assemblies constrained off.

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
| `npm run check:editor` | Emits `.work/wire.json` and verifies it (plus `MirrorLaws`) with `dotnet run -c Release --project unity/Check~` (.NET SDK 8.0) |
| `npm run check:guards -- <base-ref>` | Verifies commits in `<base-ref>..HEAD` do not mix guard files with code files |
