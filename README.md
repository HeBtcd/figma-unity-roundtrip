# figma-unity-roundtrip

`figma-unity-roundtrip` provides Figma-to-Unity UI generation, non-destructive sync and two independent, lossy tree translations (`MIT` license, Node.js `>= 22.15`).

See [Core algebra and translation](CORE.md) for the programmatic API, compatibility policies and supported fields.

## Architecture

| Path | Role |
| --- | --- |
| `core/` | Pure tree composition, binding and slot resolution (`reconcile.mjs`), rule-table parser (`rows.mjs`), and tests including `override-oracle.test.mjs` (reads adapter path from `F2U_ADAPTER`, defaulting to `node_modules/figma-adapter/translator/translator.bundle.mjs`) |
| `shell/recipes/` | Directional static uGUI and Figma mappings and an offline reader for self-contained Prefab YAML |
| `shell/` | Command dispatcher (`cli.mjs`), workspace/project context (`context.mjs`, `model.mjs`), field flattening (`mu.mjs`), and sync orchestration (`unity-sync.mjs`) |
| `backend/unity/` | Unity YAML, GlobalObjectId (`ids.mjs`), cell, value, and project view modules (`unityfile.mjs`, `view.mjs`) |
| `frontend/figma/` | Figma document session, identity, declarations, and zip handling |
| `render/` | Deterministic `figma-render/1` IR normalizer (`figma-render.mjs`, accepts `.json` or `.zip`) |
| `node_modules/figma-adapter/` | Standalone npm package (`HeBtcd/figma-adapter`) supplying the `.fig`/design translator (`translator/translator.bundle.mjs`) and restore runtime |
| `unity/` | Unity Editor/Runtime C# package (`unity/package.json`), optional `F2U.FigmaGraph` (`unity/Runtime/FigmaGraph/F2U.FigmaGraph.asmdef`, requires `https://github.com/HeBtcd/figma-graph.git` for `F2U_FIGMA_GRAPH`), optional `F2U.Editor.Simulator` (`unity/Editor/SimulatorBridge/F2U.Editor.Simulator.asmdef`, requires `com.hebtcd.editor-simulator` for `F2U_EDITOR_SIMULATOR`), and `unity/Check~/F2UCheck.csproj` wire transcript verifier |
| `e2e/` | Black-box CLI process tests (`cli-process.test.mjs`), simulator-driven closed-loop tests (`closed-loop.mjs`, `closed-loop.test.mjs`, `e2e/simulator-driver/`), external tool pinning (`tool-pins.mjs`), and synthetic closed-loop demo renderer (`render-demo.mjs`) |
| `scripts/` | Adapter bundle relocatability check (`check-adapter-bundle.mjs`), Ax10 commit guard check (`check-guard-commits.mjs`), wire transcript generator (`wire-transcript.mjs`), and env-driven simulator scripts (`check-sim-isolation.mjs`, `provision-sim-shell.mjs`) |

## CLI Usage

See [rule ownership and examples](CORE.md) for document overrides, component text properties and nested placement.

`shell/cli.mjs` reads one JSON request from `stdin`, optionally loads an adapter module via `--adapter <path>` or `F2U_ADAPTER`, executes one command (`translate`, `status`, `tree`, `fields`, `sync`, `add`, `preview`, `render-ir`), and writes one JSON response line to `stdout`.

```sh
node shell/cli.mjs --adapter node_modules/figma-adapter/translator/translator.bundle.mjs
```

## Export a screen with component slots

Use the Figma development plugin at `node_modules/figma-adapter/plugin/manifest.json` from this checkout. Export the screen frames as a Roundtrip ZIP. The plugin captures the live children of slotted instances, including empty slots, and retains the component IDs for prefab and property bindings. Open the ZIP in the Unity Roundtrip window, load the project's mapping table, then generate the selected frames. Keep the generated records alongside the prefabs for subsequent syncs.

### Generate nested prefabs from a ZIP

With **Built-in Default** enabled, **Generate Prefab** discovers the definitions needed by the selected frames. A configured project prefab takes priority. For other instances with a stable component key and a definition in the ZIP, the editor creates shared assets in the output's `Components` folder, in dependency order. Records store the bindings for reuse in this document. Keep the generated prefabs, their Unity metadata and Records together. Reopen the source and use **Sync All** to update linked results.

A new shared prefab includes the defaults from its Figma definition. The editor compares member identity, source and sibling order at each placement. Matching children inherit. A change can remove a default and add a nested instance as native prefab overrides. Records keep these changes in `prefabOverrides` so Sync All can restore inheritance when the design returns to the default. The editor checks object references before applying a structural edit and stops if a safe redirect cannot be determined.

When a design changes, **Sync All** refreshes property values on previously bound members of generated prefabs, starting with their dependencies. Explicit instance rules still take precedence. The first sync of older records records the baseline without changing inherited assets.

An optional rule can map a `ref` field such as `selectOnDown` or `targetGraphic` to a member reference to a child. A trailing question mark permits an absent target. All four directional fields are supported. Configure Explicit navigation on the control if its runtime should follow these links. Unity fills an empty target from a Graphic on the same object during Awake, so a control with an optional graphic link needs a separate raycast surface if it has no artwork of its own. These declarations are an export convention and do not infer links from prototype animations.

For an explicit exception, choose **Document** as the write target, right-click the instance in Layers and select **Use layers for** or **Restore default for**. This affects the next generation for that definition in the document. Existing assets are not rebuilt by this menu action.

For a project template with fixed-size artwork, bind `uniformScaleFactor` to `RectTransform.m_LocalScale.y` alongside the built-in size and rotation mappings. This preserves the local artwork size while scaling the instance, including mirrored instances.

The following explicit recipe is optional.

Opening a ZIP from Open or Recent never creates a prefab. Select a frame and click **Generate Prefab** to create the frame and its configured dependencies. Use the frame address (file key and node ID) and the component key from the ZIP. The following example shows the structure of the two optional sections.

```json
{
  "prefabExports": {
    "fileKey;10:1": { "name": "Store", "auto": true, "components": ["cardKey"] }
  },
  "prefabComponents": {
    "cardKey": [
      ["", "visible", "type:1", "m_IsActive"],
      ["20:3", "size.x", "type:224", "m_SizeDelta.x"]
    ]
  },
  "pairs": []
}
```

Each field row declares the member ID relative to the component (empty for its root), Figma field, Unity component type and serialized property. Nested member IDs use semicolons. The component definition must be present on the ZIP's internal dependencies page. Generation first creates the component prefab and syncs its defaults, then binds its saved members and generates the frame with nested instances. Regular project rules still supply Common prefabs and artwork mappings.

The tool stores the generated Unity IDs under `prefabBindings` in the document's Records file. Keep this file with the outputs. With `"auto": true`, reopening the ZIP syncs a recorded frame only if its prefab still exists. Omit `auto` to sync manually. For a clean build, the source ZIP and project table suffice with the project's existing Common assets.

### Import artwork automatically

For a masked or layered illustration, map the instance's `componentPreview` field to the Sprite property of its Unity image. Include the source component's PNG preview in the Roundtrip ZIP. Generate and Sync use an explicit `asset:<componentKey>` mapping first. Otherwise, for generated objects and their mapped members, Unity imports the component preview as a single Sprite in the configured output folder under `Images/Figma_<sha1>.png`. Equal images share a file. Changed pixels produce a new content hash on the next export and sync. Missing previews are reported. Ordinary `componentId` bindings still require an explicit asset mapping.

### Recover slots from an older export

Older compact ZIPs can omit the inserted children entirely. To recover one, use a local copy saved from the same Figma file and revision. In a working directory outside the Unity Assets folder, extract the original ZIP and run the following from the f2u root:

```sh
node --input-type=module -e "import {fig2design} from './node_modules/figma-adapter/translator/translator.bundle.mjs'; fig2design(process.argv[1], process.argv[2])" "<local-copy.fig>" "<work>/fig/design.json"
node scripts/restore-export-slots.mjs "<extracted>/design.json" "<work>/fig/design.json" "<work>/recovered/design.json"
```

Package the recovered `design.json` at the root of a new ZIP with the source images, rasters and previews. Preserve `_origin.fileKey` so existing mappings still resolve.

## Setup & Verification

To enable the optional `F2U_FIGMA_GRAPH` runtime assembly (`F2U.FigmaGraph`, `unity/Runtime/FigmaGraph/F2U.FigmaGraph.asmdef`) in a Unity project, add `"com.roundtrip.figma-graph": "https://github.com/HeBtcd/figma-graph.git"` to the host project's `Packages/manifest.json`. Without it, `com.roundtrip` compiles cleanly with `F2U.FigmaGraph` constrained off. Likewise, `F2U.Editor.Simulator` (`unity/Editor/SimulatorBridge/F2U.Editor.Simulator.asmdef`) activates only when `com.hebtcd.editor-simulator` is installed.

The OL3 checkout includes its pinned adapter sources and built plugin and translator under `node_modules`. Run the checks against those tracked copies. A fresh `npm ci` installs the upstream adapter version from the lockfile and replaces OL3's adapter changes.

```sh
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
