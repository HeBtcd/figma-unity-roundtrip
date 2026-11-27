# figma-unity-roundtrip

**figma-unity-roundtrip** is an open-source, table-driven Figma-to-Unity UI generation and non-destructive roundtrip sync umbrella repository for Unity 2022.3+ (uGUI, TextMeshPro, and Prefabs). Unlike one-way importers that rebuild and overwrite hierarchies on every re-import, it maps Figma nodes and fields to your existing Unity prefabs and components through declarative JSON **rule tables**—so design updates **sync** in place without breaking scripts, bindings, or prefab structure.

## Capabilities

| Mode | What it does |
|---|---|
| **Generate** | Turns unbound Figma frames into Unity uGUI/TextMeshPro GameObjects or nested Prefab instances with deterministic fileIDs, tracking ownership in a separate records file. |
| **Sync** | Updates text, layout, transforms, visibility, and fills in place on paired scene objects or Prefab instances (as explicit `PropertyModification` overrides), preserving prefab internals and engineering scripts. |
| **Preview** | Renders deterministic Figma visual previews inside the Unity Editor (`render/figma-render.mjs`) and optionally transpiles Figma intermediate representation (IR) into UIToolkit C# (`render/ir-to-uitk.mjs`). |

## Quick Start (3 Minutes)

**Requirements:** Unity 2022.3+ (`com.unity.ugui`, `com.unity.textmeshpro`), Node.js 22+.

### 1. Clone and install via Unity Package Manager (UPM)

```bash
git clone --recursive https://github.com/HeBtcd/figma-unity-roundtrip.git
```

In Unity, open **Window → Package Manager → `+` → Add package from disk...** and select `figma-unity-roundtrip/unity/package.json`.

> **Why `--recursive`?** The Unity Editor runs sibling scripts in `core/`, `figma-adapter/` (submodule), and `render/` through Node.js. If `node` is not on your editor's `PATH`, set the `Roundtrip.Node` `EditorPrefs` key to your Node binary path.

### 2. Run the built-in demo

1. Open **Window → Roundtrip** (first launch copies `unity/Templates/default.json` to `Assets/Roundtrip/default.json`).
2. In the toolbar document menu, click **Default** to open the bundled sample archive (`unity/Templates/default.zip`).
3. Select a frame in the left tree and click **Generate Prefab** (prefab icon) to create it, or **Sync** (refresh icon) to push updates.

### 3. Export your own designs from Figma Desktop

1. In Figma Desktop, open **Plugins → Development → Import plugin from manifest...** and pick `figma-adapter/plugin/manifest.json` (**Roundtrip Export**).
2. Select one or more frames, run **Roundtrip Export**, and click **Export** to save a plugin-exported `.zip` (`design.json`, images, and optional `selection.fig`). Bare `.fig` files are not accepted directly.
3. Open the `.zip` in Unity via **Window → Roundtrip → Open...**.

## Rule Table Format

A **rule table** is a JSON file whose `"pairs"` array holds 4-string rows: `[figmaKey, field, unityTarget, property]`. Whole-object or component-type rows leave `field` and `property` empty (`""`).

```json
{
  "pairs": [
    ["TEXT", "", "type:114:f4688fdb7df04437aeb418b961361dc5", ""],
    ["TEXT", "textData.characters", "type:114:f4688fdb7df04437aeb418b961361dc5", "m_text"],
    ["FRAME", "size.x", "type:224", "m_SizeDelta.x"]
  ]
}
```

Project tables layer on top of `default.json` without modifying the kernel. See [spec/SPEC.md](spec/SPEC.md) for rule precedence, field-domain encapsulation, and identity contracts.

## Repository Layout

### Core Pipeline

| Directory | Purpose |
|---|---|
| `unity/` | Unity UPM package (`com.roundtrip`): Editor window, Inspector/Preview panes, Prefab write path, and `Templates/` (`default.zip`, `default.json`). |
| `core/` | Dependency-free Node ESM kernel (`cli.mjs`): `.zip` ingestion, Unity YAML/GlobalObjectId resolution, rule evaluation, generation, and sync planning. |
| `figma-adapter/` | Submodule ([HeBtcd/figma-adapter](https://github.com/HeBtcd/figma-adapter)): Figma Desktop export plugin (`plugin/manifest.json`) and `.fig`/design JSON translator (`translator/translator.bundle.mjs`). |
| `render/` | Deterministic Figma-to-IR renderer (`figma-render.mjs`) and IR-to-UIToolkit C# transpiler (`ir-to-uitk.mjs`). |
| `spec/` | Public technical specification ([spec/SPEC.md](spec/SPEC.md)). |

### Companion Submodules

| Submodule | Upstream | Purpose |
|---|---|---|
| `figma-headless/` | [HeBtcd/figma-headless](https://github.com/HeBtcd/figma-headless) | Zero-dependency headless Figma CLI and deterministic lossless parser suite for Wasm, ASAR, JS, Kiwi, `.fig`, PNG, and CDP pipes. |
| `figma-layers-uitk/` | [HeBtcd/figma-layers-uitk](https://github.com/HeBtcd/figma-layers-uitk) | Measurement-driven pipeline generating Unity UI Toolkit C# views from live Figma layers-tree and inspector captures. |
| `live-graph/` | [HeBtcd/live-graph](https://github.com/HeBtcd/live-graph) | Engine-free C# Unity package (`com.roundtrip.live-graph`) implementing deterministic vector meshing, paint, mask, and layers-panel rules. |
| `okdiff/` | [HeBtcd/okdiff](https://github.com/HeBtcd/okdiff) | Zero-dependency Zig SIMD PNG diff and perceptual Oklab pixel-measurement CLI for visual regression pipelines. |
| `pantograph/` | [HeBtcd/pantograph](https://github.com/HeBtcd/pantograph) | Unity 6 UI Toolkit conversion workspace and reference map for Unity Editor Console, Hierarchy, and Inspector panels. |
| `simulator/` | [HeBtcd/unity-editor-simulator](https://github.com/HeBtcd/unity-editor-simulator) | Unity 2022.3 package (`com.hebtcd.editor-simulator`) inspecting live EditorWindow UI Toolkit trees and injecting deterministic input gestures. |
| `tsx2y/` | [HeBtcd/tsx2y](https://github.com/HeBtcd/tsx2y) | Rust CLI/library frontend parsing TypeScript/TSX components and embedded CSS templates into deterministic JSON IR. |

## Tests

```bash
npm test
```

## License

[MIT](LICENSE)
