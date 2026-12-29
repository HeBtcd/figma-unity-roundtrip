<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/hero-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="assets/hero-light.svg">
  <img alt="figma-unity-roundtrip" src="assets/hero-dark.svg" width="100%">
</picture>

# figma-unity-roundtrip

[English](README.md) / [简体中文](README.zh-CN.md)

## Install the Figma plugin

In Figma Desktop, open a design and choose **Plugins → Development → Import plugin from manifest**. Select [FigmaPlugin/manifest.json](FigmaPlugin/manifest.json) in this checkout. Keep `code.js` beside it. No Node.js or npm setup is needed for the plugin.

If you imported from `node_modules` before, remove that development plugin and import from the new location once. After pulling updates, close and rerun **Figma Unity Roundtrip** from the Development menu.

Maintainers updating the adapter should run `npm run sync:plugin` and `npm run check:adapter`, then commit the plugin directory with the dependency update.

Incremental Figma-to-Unity UGUI Prefab reconciler with field-level ownership, priority conflict stops, and nested override preservation.

* Stable-key node reconciliation between Figma component trees and existing Unity Prefabs
* Field-level ownership partitions design properties from Unity script bindings and manual overrides
* Priority-ordered rule tables halt on equal-priority value conflicts
* Generates missing shared Prefabs under `Components`; tracks nested overrides with idempotent zero-diff repeat sync
* Headless JSON CLI (`--serve`), `plan-export` loss report, offline rendering IR, and E2E suite on [`unity-editor-simulator`](https://github.com/HeBtcd/unity-editor-simulator)

![Figma to Unity incremental sync](media/closed-loop/roundtrip-closed-loop.gif)

## Getting Started

Node.js 22.15+, Unity 2022.3+ (uGUI + TextMesh Pro):

```sh
npm ci --ignore-scripts && npm run check:adapter
node --test core/reconcile.laws.test.mjs core/lowering.laws.test.mjs core/slot-algebra.test.mjs
```

1. Add [`unity/package.json`](unity/package.json) as a local UPM package; load `FigmaPlugin/manifest.json` in Figma.
2. Export frames as a Roundtrip ZIP; run **Generate Prefab** / **Sync All** under **Window → Figma Unity Roundtrip**.

For direct access to Figma documents through MCP, see the standalone [figma-headless](https://github.com/HeBtcd/figma-headless) tool.

[`CORE.md`](CORE.md) · `npm run check:editor && npm test` (.NET 8) · [`figma-format`](https://github.com/HeBtcd/figma-format) · [`figma-adapter`](https://github.com/HeBtcd/figma-adapter) · [`figma-graph`](https://github.com/HeBtcd/figma-graph) · [MIT](LICENSE)
