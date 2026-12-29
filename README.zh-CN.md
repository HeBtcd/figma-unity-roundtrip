<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/hero-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="assets/hero-light.svg">
  <img alt="figma-unity-roundtrip" src="assets/hero-dark.svg" width="100%">
</picture>

# figma-unity-roundtrip

[English](README.md) / [简体中文](README.zh-CN.md)

## Figma 插件安装（集成同事）

1. 拉取仓库后，在 Figma 桌面端打开设计文件，选择「插件 → 开发 → 从 manifest 导入插件」（Plugins → Development → Import plugin from manifest）。
2. 选择本目录下的 [FigmaPlugin/manifest.json](FigmaPlugin/manifest.json)。保持同目录的 `code.js` 和清单在一起。无需安装 Node.js 或运行 npm。
3. 选中要导出的画框，从「插件 → 开发」运行 **Figma Unity Roundtrip**，导出 ZIP 后在 Unity Roundtrip 窗口打开。

如果以前从 `node_modules` 导入过，请先移除旧的开发插件，再从新路径导入一次。以后拉取更新后，关闭并重新运行插件即可。

维护者更新适配器后运行 `npm run sync:plugin` 和 `npm run check:adapter`，将插件目录随依赖更新一起提交。

Figma 到 Unity UGUI Prefab 的增量协调器：字段级所有权、优先级冲突中止与嵌套覆盖保留。

* 按稳定标识在 Figma 组件树与既有 Unity Prefab 节点间做增量对齐
* 字段级所有权分离设计属性与 Unity 脚本引用、手动覆盖值
* 优先级规则表遇同优先级取值冲突时中止写入
* 在 `Components` 下生成缺失共享 Prefab，追踪嵌套覆盖，重复同步幂等零差异
* 无头 JSON CLI（`--serve`）、`plan-export` 损失报告、离线渲染 IR，E2E 运行于 [`unity-editor-simulator`](https://github.com/HeBtcd/unity-editor-simulator)

![Figma 到 Unity 增量同步演示](media/closed-loop/roundtrip-closed-loop.gif)

## 快速开始

Node.js 22.15+，Unity 2022.3+（uGUI + TextMesh Pro）：

```sh
npm ci --ignore-scripts && npm run check:adapter
node --test core/reconcile.laws.test.mjs core/lowering.laws.test.mjs core/slot-algebra.test.mjs
```

1. 在 Unity 中以本地 UPM 包引入 [`unity/package.json`](unity/package.json)，在 Figma 加载 `FigmaPlugin/manifest.json`。
2. 导出 Roundtrip ZIP，在 **Window → Figma Unity Roundtrip** 执行 **Generate Prefab** / **Sync All**。

如需通过 MCP 查询或编辑 Figma 文档，可使用独立工具 [figma-headless](https://github.com/HeBtcd/figma-headless)。

[`CORE.md`](CORE.md) · `npm run check:editor && npm test`（.NET 8） · [`figma-format`](https://github.com/HeBtcd/figma-format) · [`figma-adapter`](https://github.com/HeBtcd/figma-adapter) · [`figma-graph`](https://github.com/HeBtcd/figma-graph) · [MIT](LICENSE)
