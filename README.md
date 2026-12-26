# figma-unity-roundtrip

[English](README.md) / [简体中文](README.zh-CN.md)

Incremental sync from Figma to Unity UGUI Prefabs that keeps script references and manual overrides intact when designs change.

* Maps Figma components to existing project prefabs once, then syncs later design edits back into the same Unity objects
* Field-level ownership updates design copy and visuals while leaving developer script bindings untouched
* Priority-ordered mapping tables stop on equal-priority conflicts rather than silently overwriting values
* Creates missing shared prefabs under `Components` and tracks nested overrides, with idempotent zero-diff repeat syncs
* Includes a headless JSON CLI (`--serve`), `plan-export` loss preview, offline rendering IR, and E2E runs via [`unity-editor-simulator`](https://github.com/HeBtcd/unity-editor-simulator)

![Figma to Unity incremental sync](media/closed-loop/roundtrip-closed-loop.gif)

## Getting Started

Requires Node.js 22.15+ and Unity 2022.3+ (uGUI + TextMesh Pro).

```sh
npm ci --ignore-scripts && npm run check:adapter
node --test core/reconcile.laws.test.mjs core/lowering.laws.test.mjs core/slot-algebra.test.mjs
```

1. Add [`unity/package.json`](unity/package.json) as a local UPM package in Unity and load `node_modules/figma-adapter/plugin/manifest.json` as a Figma dev plugin.
2. Export frames as a Roundtrip ZIP, then run **Generate Prefab** / **Sync All** under **Window → Figma Unity Roundtrip**.

Rule tables and slot semantics: [`CORE.md`](CORE.md). Full E2E (`.NET 8`): `npm run check:editor && npm test`. Related: [`figma-format`](https://github.com/HeBtcd/figma-format), [`figma-adapter`](https://github.com/HeBtcd/figma-adapter), [`figma-graph`](https://github.com/HeBtcd/figma-graph). [MIT](LICENSE).
