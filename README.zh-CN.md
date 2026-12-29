<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/hero-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="assets/hero-light.svg">
  <img alt="figma-unity-roundtrip" src="assets/hero-dark.svg" width="100%">
</picture>

# figma-unity-roundtrip

[Read in English](README.md)

Figma Unity Roundtrip 将设计稿生成 Unity 的 uGUI Prefab。设计稿更新后，可以直接同步到已有的 Prefab，保留脚本引用和由 Unity 维护的属性。

同步时，工具按稳定标识匹配节点，再根据规则决定每个字段由哪一侧维护。如果同一字段的最高优先级规则给出了不同的值，工具会报告冲突，停止写入该字段。缺失的共享 Prefab 会生成在 `Components` 下，嵌套实例中仍然适用的属性覆盖会保留。

## 第一次同步

在 Figma 桌面端打开设计文件，从「插件」菜单进入「开发」，选择「从 manifest 导入插件」，打开 [FigmaPlugin/manifest.json](FigmaPlugin/manifest.json)。把 `code.js` 留在清单旁边。只使用插件无需安装 Node.js。

如果以前从 `node_modules` 导入过插件，请先移除旧版本。以后拉取更新后，关闭并重新运行插件即可。

选中画框，运行 Figma Unity Roundtrip，导出 Roundtrip ZIP。在 Unity 2022.3 或更高版本中准备好 uGUI 和 TextMesh Pro，通过 Package Manager 添加本地包 [unity/package.json](unity/package.json)。

在 Unity 的 Window 菜单打开 Figma Unity Roundtrip，载入 ZIP，选择 Generate Prefab。下次修改设计稿后，导入新导出的 ZIP，选择 Sync All。

## 验证同步结果

[端到端测试](e2e/closed-loop.mjs)用 [unity-editor-simulator](https://github.com/HeBtcd/unity-editor-simulator) 驱动模拟窗口。测试把 Prefab 中的字号改为 12，同步后检查它是否恢复为设计稿指定的 20。再同步一次，测试会比较两次的结果和 Prefab 结构摘要，确认没有新的变化。

使用 Node.js 22.15 或更高版本运行核心测试。

```sh
npm ci --ignore-scripts && npm run check:adapter
node --test core/reconcile.laws.test.mjs core/lowering.laws.test.mjs core/slot-algebra.test.mjs
```

安装 .NET 8 后，运行 `npm run check:editor && npm test` 检查编辑器集成并执行测试。更新适配器时，依次运行 `npm run sync:plugin` 和 `npm run check:adapter`，将插件目录和依赖变更一起提交。

## 设计数据如何进入 Unity

[figma-format](https://github.com/HeBtcd/figma-format) 读写离线 .fig 文件中的 Kiwi 数据。[figma-adapter](https://github.com/HeBtcd/figma-adapter) 将离线文件和插件导出包转换为相同的设计模型。需要矢量渲染时，[figma-graph](https://github.com/HeBtcd/figma-graph) 负责生成填充和描边网格。

[同步内核](CORE.md)支持通过 `--serve` 处理 JSON 请求，也可生成离线渲染所需的中间表示。`plan-export` 会列出转换中无法保留的属性。如需通过 MCP 直接查询或编辑 Figma 文档，可单独使用 [figma-headless](https://github.com/HeBtcd/figma-headless)。

本项目采用 [MIT 许可证](LICENSE)。
