# figma-unity-roundtrip

[English](README.md) / [简体中文](README.zh-CN.md)

第一次导入 Figma 后，Unity 中的 Prefab 仍可继续编辑。先将设计组件映射到项目 Prefab，生成界面。后续改稿时，工具直接更新原有对象。例如，标签文案可跟随设计稿变化，脚本引用仍由程序维护。

[查看演示视频](media/closed-loop/roundtrip-closed-loop.mp4)或[打开 GIF](media/closed-loop/roundtrip-closed-loop.gif)。画面来自合成测试样例，展示编辑、建立绑定和重复同步。

## 生成界面并同步一次改稿

使用 Node.js 22.15 或更高版本、Unity 2022.3 或更高版本。请保留完整仓库目录。[Unity 包](unity/package.json) 依赖 uGUI 和 TextMesh Pro，还会调用上级目录的 Node.js 代码。

```sh
npm ci --ignore-scripts
npm run check:adapter
node -e "console.log(JSON.stringify({command:'capabilities'}))" | node shell/cli.mjs
```

最后一条命令应返回 `ok: true`、两个转换方向和 `halfDuplex: true`。每次请求只选一个方向。将 Prefab 导回设计文档时，缺少对应表达的属性可能丢失。可先用 `plan-export` 检查损失。

1. 在测试工程中将 `unity/package.json` 添加为本地包，确认 Unity 可以启动 Node.js。在 Figma 中将 `node_modules/figma-adapter/plugin/manifest.json` 导入为开发插件。
2. 将界面画框导出为 Roundtrip ZIP，包含引用的组件定义、图片和预览图。打开 **Window → Figma Unity Roundtrip**，选择 ZIP。
3. 启用 **Built-in Default** 或加载项目映射表。选中画框，点击 **Generate Prefab**。生成的资源、对应的 `.meta` 文件和文档的 Records 需要一起保存。仅打开 ZIP 不会创建 Prefab。
4. 在 Figma 中修改一处已映射的文案，重新导出同一画框，执行 **Sync All**。检查文案是否更新、无关的 Unity 引用是否保持原样。输入不变时再同步一次，检查是否仍有待执行的修改。

## 控制同步范围

[同步逻辑](core/reconcile.mjs) 根据已记录的节点配对和字段归属判断可写范围。项目显式指定的 Prefab 优先使用。如果 ZIP 中含稳定组件标识和对应定义，工具会在 `Components` 目录中按依赖生成缺少的共享 Prefab。实例差异记录为覆盖值。设计恢复默认值时，可恢复继承关系。结构变更后若无法确定对象引用应指向哪里，编辑器会停止操作。

靠前的规则表优先级更高。同优先级规则写入不同值时，该字段会报告冲突。手动接管的字段不会被覆盖或清空。[规则示例](CORE.md) 包括文档级例外、嵌套位置和属性映射。[测试](core/reconcile.laws.test.mjs) 展示冲突处理、撤销写入和重复同步。

旧版导出包若缺少插槽内的子节点，可使用[插槽恢复脚本](scripts/restore-export-slots.mjs)。恢复需要同一份文件、同一版本的 Figma 本地副本。

## 离线验证

第一条命令可在 Unity 外验证同步规则。编辑器接口检查需要 .NET 8。完整测试还需要特定版本的[模拟器](https://github.com/HeBtcd/unity-editor-simulator)。下载命令会管理并可能重置 `.work/tools/unity-editor-simulator`，仅在新的测试副本中执行，并确保未设置 `F2U_SIMULATOR_DIR`。

```sh
node --test core/reconcile.laws.test.mjs core/lowering.laws.test.mjs core/slot-algebra.test.mjs
npm run check:editor
node e2e/tool-pins.mjs --fetch unity-editor-simulator
npm test
```

[命令行接口](shell/cli.mjs) 从标准输入读取一条 JSON 请求，添加 `--serve` 可逐行处理多条请求。通过 `--adapter` 或 `F2U_ADAPTER` 指定转换器。无界面测试的依赖和样例见[版本清单](e2e/tool-pins.mjs)及[闭环测试](e2e/closed-loop.test.mjs)。Unity 可选装 [figma-graph](https://github.com/HeBtcd/figma-graph) 处理矢量图形，或安装模拟器包执行编辑器手势。实际截帧可另用 [okdiff](https://github.com/HeBtcd/okdiff) 比较。
