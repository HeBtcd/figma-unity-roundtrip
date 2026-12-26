# figma-unity-roundtrip

[English](README.md) / [简体中文](README.zh-CN.md)

把 Figma 设计增量同步到 Unity UGUI Prefab，美术改稿时原地更新设计字段，保留 Unity 脚本引用和手调覆盖。

* 将 Figma 组件关联到现有项目 Prefab 后，后续改稿直接同步到原对象，不用重建
* 按字段级所有权拆开管理：只更新设计侧文案、布局与样式，不碰程序挂的脚本绑定
* 映射规则表按优先级生效，遇到同优先级冲突直接报错停下，不会悄悄盖掉数据
* 缺的组件会自动在 `Components` 下建共享 Prefab，保留嵌套覆盖，反复同步零差异（幂等）
* 自带无头 JSON CLI（`--serve`）、`plan-export` 损失预检与离线渲染 IR，E2E 测试跑在 [`unity-editor-simulator`](https://github.com/HeBtcd/unity-editor-simulator) 上

![Figma 到 Unity 增量同步演示](media/closed-loop/roundtrip-closed-loop.gif)

## 快速开始

需要 Node.js 22.15+ 与 Unity 2022.3+（uGUI + TextMesh Pro）。

```sh
npm ci --ignore-scripts && npm run check:adapter
node --test core/reconcile.laws.test.mjs core/lowering.laws.test.mjs core/slot-algebra.test.mjs
```

1. 在 Unity 中以本地包引入 [`unity/package.json`](unity/package.json)，在 Figma 中加载开发插件 `node_modules/figma-adapter/plugin/manifest.json`。
2. 将画框导出为 Roundtrip ZIP，在 **Window → Figma Unity Roundtrip** 中执行 **Generate Prefab** / **Sync All**。

规则表与插槽语义见 [`CORE.md`](CORE.md)，完整 E2E（.NET 8）运行 `npm run check:editor && npm test`。相关仓库：[`figma-format`](https://github.com/HeBtcd/figma-format)、[`figma-adapter`](https://github.com/HeBtcd/figma-adapter)、[`figma-graph`](https://github.com/HeBtcd/figma-graph)。[MIT](LICENSE)。
