<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/hero-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="assets/hero-light.svg">
  <img alt="figma-unity-roundtrip" src="assets/hero-dark.svg" width="100%">
</picture>

# figma-unity-roundtrip

[简体中文](README.zh-CN.md)

Figma Unity Roundtrip turns Figma frames into Unity uGUI prefabs. When the design changes, sync it into the existing prefab without losing script references or values that Unity owns.

The sync matches nodes by stable ID and uses rules to decide which side owns each field. If the highest-priority rules disagree on a value, it reports the conflict and skips that field. It creates missing shared prefabs under `Components` and preserves applicable overrides on nested instances.

## Your first sync

Open a design in Figma Desktop. From the Plugins menu, choose Development, then Import plugin from manifest. Select [FigmaPlugin/manifest.json](FigmaPlugin/manifest.json) and keep `code.js` beside it. The plugin runs without Node.js or npm.

If you previously imported the plugin from `node_modules`, remove that copy first. After future updates, close and rerun the plugin.

Select your frames and run Figma Unity Roundtrip to export a Roundtrip ZIP. In Unity 2022.3 or later with uGUI and TextMesh Pro, use Package Manager to add [unity/package.json](unity/package.json) as a local package.

Open Figma Unity Roundtrip from the Window menu, load the ZIP and choose Generate Prefab. When the design changes, load the new export and choose Sync All.

## Checking the result

The [end-to-end test](e2e/closed-loop.mjs) uses [unity-editor-simulator](https://github.com/HeBtcd/unity-editor-simulator) to drive a simulated window. It sets the font size in the prefab to 12 and checks that syncing restores the design value of 20. A second pass compares the sync results and prefab digests to make sure nothing else changes.

Run the core tests with Node.js 22.15 or later.

```sh
npm ci --ignore-scripts && npm run check:adapter
node --test core/reconcile.laws.test.mjs core/lowering.laws.test.mjs core/slot-algebra.test.mjs
```

With .NET 8 installed, run `npm run check:editor && npm test` to check the editor integration and run the test suite. When updating the adapter, run `npm run sync:plugin` followed by `npm run check:adapter`. Commit the plugin directory alongside the dependency update.

## How design data reaches Unity

[figma-format](https://github.com/HeBtcd/figma-format) reads and writes Kiwi data in offline .fig files. [figma-adapter](https://github.com/HeBtcd/figma-adapter) converts those files and plugin exports to the same design model. For vector rendering, [figma-graph](https://github.com/HeBtcd/figma-graph) builds meshes for fills and strokes.

The [sync core](CORE.md) accepts JSON requests through `--serve` and can produce an intermediate representation for offline rendering. Use `plan-export` to see which properties the conversion cannot preserve. To inspect or edit a Figma document directly through MCP, use [figma-headless](https://github.com/HeBtcd/figma-headless) separately.

Released under the [MIT license](LICENSE).
