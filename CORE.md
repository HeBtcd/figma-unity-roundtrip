# FUR 的内核与双向翻译

## 规则由谁决定

| 位置 | 负责的知识 |
| --- | --- |
| Figma、Unity 适配器 | 组件属性及实际引用它的图层、实例和成员的身份、资源与目标值的读写 |
| builtin | 未定制时的通用转换约定。当前工作区选用的表决定默认行为 |
| 项目和文档 | 哪个组件用哪个模板、哪些属性跟随设计稿、本次要排除哪条共享规则 |
| `shell/` | 展开本次请求的有效表，给出根与成员角色，绑定宿主地址后计算实际效果 |
| `core/` | 校验结构、匹配身份、组合声明、检查所有权、裁决冲突并输出计划 |

### 一次生成混用默认、项目与文档规则

Agent 可在 CLI 请求的 `pairs` 中按原顺序传表。某张表需要局部例外时，该位置也接受与 `patch-rules` 相同的参数。以下变量均由调用方提供。

~~~js
const pairs = [
  documentRows,
  builtinRows,
  { rows: projectRows, remove: [[componentKey, '', prefabId, '']] }
]
~~~

`remove` 精确匹配四列，只作用于这张表。保留其他组件到同一 Prefab 的映射、同一组件的其他属性、记录和手工接管。若还有其他合格规则就继续正常裁决。没有修改共享配置文件。用 `patch-rules` 单独检查时，失败会返回输入表和诊断，成功才返回有效变更。旧编辑器按 GUID 过滤的输入仍可直接传入。

Figma 实例有公开的 TEXT 属性时，可用 `componentProperties.<完整属性键>.value` 取值。对应的 `.fillPaints` 仅在唯一文本层通过 `componentPropertyReferences.characters` 引用该键时提供。保留原始属性键中的点和编号。旧的 `soleLabel` 和 `soleLabelPaints` 优先指向唯一公开文本属性。存在多个文本属性时须明确选键。只有未公开文本属性的旧数据会退回唯一可见文本层。

### 直接调用内核

组件名使用 `{ key, reach: 'comp', role: 'member' }` 或 `role: 'root'`。旧输入省略角色时，非根源节点的组件名仍可作为成员候选。身份字符串的格式由适配层解释。先按名序、再按表序选择，最高优先级有多个不同成员目标时报告 `conflict`。

父节点已绑定为 A，新的子节点 s 需要创建在 A 的已有后代 B 下时，可在 `reconcile` 的内部规则中传入 `['s', '', '^B', '']`，或在 `planFragments` 传入 `mounts = { s: 'B' }`。拒绝跨分支、缺失和本轮替换将移除的挂点，已有配对不会被移动。这里的 `^B` 属于内核输入，编辑器中的资产地址仍按各自端点协议解析。

## C 与改造前工作树的差量和裁决

基准为交付实验 phase2/C 和本次开始前的工作树，包含先前未提交的 compose、planFragments 和收集／裁决拆分。只比较 Git 提交 738d82f 会把这些已有能力误算为本次新增。C 在两组映射上共用一个不变的执行内核。本次采用这项分工，生产实现继续兑现下表中的存量承诺。

| 主题 | 本次开始前 | C 实验 | 决定与原因 |
| --- | --- | --- | --- |
| 规则入口 | translate(source, recipe, env) 只接收平铺片段。四列表另有入口 | translate(mapping, input)，按项目／方向选普通函数 | 增加独立的 /kernel 导出。保留 /core 的参数顺序，避免靠猜测函数类型重载。两类规则一次求值后共用组合和裁决 |
| 构树 | 显式 id、parent、order，多根，重复声明可以合并 | node 声明有序孩子，按先序产生父边 | 新增嵌套声明降为片段。先序编号留住孩子次序；同一嵌套树中重复身份报错。平铺片段保留多来源合并、原排序和多根 |
| 项目与内核 | 内置规则自己组装反向根树 | 反向和正向共用组装，项目决定节点含义 | 根树组装移入内核，保留原 designOf 出口。尺寸、颜色、选组件和可接受损失留在项目 |
| 引用 | 单键 $ref 支持节点和部件、复合值及环，校验悬空 | ref(key) 延迟绑定，嵌套值可引用，原型会放过不存在的 key | 沿用已有引用验证，区分普通字符串、节点和部件。新建快照要求逻辑键与实际 ID 一一对应，拒绝碰撞，部件物理地址继续由 planFragments 解析 |
| 反向读取 | 项目自建索引 | read(id, part, parent) | 提供带类型和父级约束的读取。重复物理 ID 不再后者覆盖前者。哪个引用应当属于哪一行由项目给出 |
| 轻量再生成 | 主要返回变更计划 | 旧 key 绑定实际 id，重建受管节点，追加手工节点 | 只给显式 old 快照模式这项行为，保留实验的 manual/ 约定及可替换判断。删除父级导致手工节点失去挂点时阻断。禁止将此模式当作真实资产的隐式删除许可 |
| 人工保护 | claims 按物理地址保护写入 | key + field，保护标量及空串、零、假值 | 快照模式校验目标与旧值，先保护再裁决。旧计划继续按物理地址保护。引用与数组不开放为标量编辑 |
| 排名与冲突 | 完整效果、双级 rank、来源、多重集、继承让位 | 单整数 rank，最终最优同级不等才报冲突 | 将覆盖和默认值分层编码进已有 rank，复用 resolveSlots，避免第二套竞争算法。保持胜者覆盖低等级冲突 |
| 复杂更新 | records、owns、模板派生、作用域、替换、插入游标、物理别名 | 没有等价实现 | 完整保留 collect → finish 与 planFragments。将声明直接交给计划入口，禁止先在逻辑地址裁决再绑定 |
| 缺失与清除 | 区分省略、unset、null，有来源、抑制和 needs | 只有标量改写与短错误码 | 详细报告与清除保留在片段接口。快捷入口只捕获显式规则错误，编程异常继续抛出，loss 单列，失败不给半棵树 |
| 执行范围 | 独立端点和旧 add/sync 外壳 | 固定测试项目选择表 | 不把样题、组件名、项目路由或宿主 I/O 写入 core。保持端点独立和既有同步链，实验共享内核负责标准树翻译，不接管编辑器 |

## 新项目怎样调用共享内核

`figma-unity-roundtrip/kernel` 暴露 C 的签名 `translate(mapping, input)`。映射函数只写项目语义，下例先合并两段文字，再用一个逻辑引用连接标题。反向从独立快照读回当前文字，无法恢复原分段。

~~~js
import { node, ref, translate } from 'figma-unity-roundtrip/kernel';

function forward(lines, { policy, loss }) {
  if (lines.length > 1) loss.push('segments');
  return node('main', 'Main', { box: { title: ref('label') } }, [
    node('label', 'Title', { text: { value: lines.join(policy.separator) } }),
  ]);
}
function reverse(records, { read }) {
  const root = records.find(r => r.parent === null);
  const title = read(root.parts.box.title, 'text', root.id);
  return node(root.id, root.name, { characters: title.parts.text.value });
}
const fresh = translate(forward, {
  direction: 'forward', source: ['Play', 'now'], policy: { separator: ' ' },
});
const back = translate(reverse, { direction: 'reverse', source: fresh.nodes });
console.log(fresh.loss, back.tree.characters); // ['segments'], 'Play now'
~~~

- 正向返回 `{nodes, loss}`，每个节点是 `{key, id, parent, name, parts}`。key 是规则给的稳定身份，id 是本次快照中的对象身份。ref(key) 绑定为实际 id，ref(key, part) 绑定为带部件选择器的 {id, part}。把普通字符串当作常量。对象只含一个 $ref 键时保留为引用语法。
- 反向输入是节点数组，可独立构造，按实际 id 查找。read(id, part, parent) 验证部件及父级，返回对应记录。项目决定哪些对象必须属于同一父级。反向返回 `{tree, loss}`。check(false, code) 或内核拒绝返回 `{error: code}`，没有可误用的局部产物。映射函数里的非预期异常继续抛出。
- 轻量再生成显式传入 old 数组。按 key 保持已配对 id，未再次声明的受管节点退出结果。手工作品默认按 manual/ 前缀识别，可传 isManual(record) 更换，按原顺序追加。禁止新对象占用被删除对象的 id。claims 中每个 {key, field} 接管已有标量，field 如 text.value。overrides 中每个 {key, field, rank, value} 覆盖默认值，最小整数 rank 优先。布尔、字符串和有限数字须保持类型。引用和数组不接受此类覆盖。
- 这是一份逻辑快照，不含磁盘操作或宿主资源解析。对于需要多个逻辑角色合写、模板派生及原有物理部件地址的资产，将 `fragmentsOf(declaration)` 直接传给 `planFragments`。旧调用者继续使用 `figma-unity-roundtrip/core`。旧接口 translate(source, recipe, environment) 与新模块的 translateFragments 是同一函数。
- `core/kernel.mjs` 提供可选的轻量快照入口。生产路径直接使用 `core/composition.mjs` 的树转换、结构校验、引用验证、排名和裁决。`core/reconcile.mjs` 负责实体配对、授权、派生和变更计划。内置 uGUI 正向用 lowerTree 生成带兄弟顺序的声明，反向从已排好序的平铺片段组装多根树。

验证可运行 `node --test core/mapping.test.mjs` 或 `npm test`。前者覆盖两种更新路径和公共包入口。

## 既有片段与更新契约

同一份规则产生的声明可以直接生成一棵树，也可以绑定已有对象并保留人工接管的属性。独立规则可以分批计算。以下推导确定哪些步骤可以重排，哪些必须保留求值顺序。

### 从 Agent 调用开始

一次调用选择一个方向。命令行用 `node shell/cli.mjs`，从标准输入读取一条 JSON 消息。以下两个例子可独立运行。

~~~json
{"command":"translate","direction":"figma-to-unity","source":{"id":"t","type":"TEXT","textData":{"characters":"Play"},"size":{"x":120,"y":30}}}
~~~

~~~json
{"command":"translate","direction":"unity-to-figma","source":{"nodes":[{"id":"v","attrs":{"name":"Title","active":true},"parts":{"TMP":{"m_text":"Play","m_fontSize":24}}}]}}
~~~

正向接受带 children 的设计节点或带 document 的导出。反向接受逻辑 Unity 树，或将一份自包含 uGUI Prefab 的 YAML 正文放进 source 字符串。需要额外参数时使用 `"environment":{"scale":2,"viewport":{"x":1920,"y":1080}}`。scale 为正数，表示每个设计单位对应的目标单位。viewport 是根节点父容器的实际尺寸，单位与 Unity 输入一致。

`tree.nodes` 是平铺的逻辑目标，parent 和 order 决定层级与同级顺序。反向还提供嵌套的 `roots`。缺必需输入会返回 needs，冲突返回 faults。两者任一非空，整棵 tree 为 null。调用方必须检查 ok。CLI 不执行请求携带的代码。

内置 `ugui-static/1` 处理身份、层级、顺序、名称、局部激活、TMP 文字、字号和能从锚点及父尺寸求出的静态矩形。正向优先读取已知子节点锚点和轴心，也支持 Figma 的 MIN、MAX、CENTER、STRETCH、SCALE，在翻转纵轴时按父尺寸换算位置和尺寸差。根节点、自动布局管理的子项、无有效约束或几何不足的节点沿用左上角回退。反向将非文本对象投影为 FRAME，并为可精确表达的子节点写入两轴约束。任意轴心和带额外偏移的比例锚点无法保证往返还原。缺少父尺寸时可能丢失部分几何信息，见 omitted。绘制、资源、动态布局、行为、模板身份、旋转等超出该配置的范围。未展开实例和缺少 RectTransform 的 YAML 会被拒绝。可由外部适配器提供展开后的逻辑树。此接口计算节点树，未写回 Figma 文件或 Prefab。原有 add、sync 路径仍然负责对接生成与同步。

## Agent 如何定义规则

~~~js
import { translate, compose, planFragments } from 'figma-unity-roundtrip/core'

const recipe = ({ id, children }, { scale }) => [{
  nodes: [
    { id, parts: ['box'] },
    { id: id + '/label', parent: id, parts: ['text'] }
  ],
  writes: [
    { id, part: 'box', attr: 'width', set: children.reduce((w, n) => w + n.width, 0) * scale,
      origins: children.map(n => [n.id, 'width']).concat([['env', 'scale']]) },
    { id, attr: 'caption', set: { $ref: { id: id + '/label', part: 'text' } } },
    { id: id + '/label', part: 'text', attr: 'value',
      set: children.map(n => n.text).join(' '), origins: children.map(n => [n.id, 'text']) }
  ]
}]
const source = { id: 'B', children: [
  { id: 'L', width: 20, text: 'Play' }, { id: 'R', width: 15, text: 'now' }
] }
const fresh = translate(source, recipe, { scale: 2 })
const fragments = recipe(source, { scale: 2 })
const sameTree = compose(fragments)
const update = planFragments(fragments, { nodes: [
  { id: 'U', parts: { box: 'rect' } },
  { id: 'V', parent: 'U', parts: { text: 'tmp' } }
] }, { records: [['B', 'U'], ['B/label', 'V']], claims: [['tmp', 'value']] })
~~~

例中生成宽度 70。目标已有接管文字时，更新只写宽度和引用。若新建时需要指定挂点，第四个参数传入根逻辑 ID 到已有目标 ID 的映射。尚未配对、未指定挂点的根会报告 unplaced。更新模式不隐式移动已有对象。使用原来的 reconcile 接口可以表达更复杂的继承、显式配对、模板和替换规则。

规则是调用方提供的可信纯函数。外壳负责收集资源、配置和快照。确定性要求调用方固定所有依赖，JS 接口不提供程序沙箱。节点身份由规则决定。重用组件用实例加角色区分，合并时选稳定归属，另用 origins 表示贡献者。缺省 rank 是 [0,0]，按字典序取小。省略写入表示无主张，unset 为 true 表示清除，set 为 null 是一个具体值。属性接受有限 JSON 数据。单键 $ref 保留给逻辑引用，引用可成环，父边不可成环。

## 整个 core 能降到什么

固定一次快照和策略。用有类型的集合表示各阶段的数据，两个纯阶段相等指对每个合法输入产生相同的可观察输出。失败、缺失与成功均进入返回值。旧模式的可观察量包括全部计划、来源、重复次数、顺序和诊断。假定有限无循环 JSON 输入、有效配置、规则终止，忽略机器资源耗尽。

整体可表示为**有类型的纯函数复合**。若要统一为一个带结合律的运算，取所有阶段状态的带标签不交并 S。把每个阶段扩成 S → S 上的函数，约定只处理相应输入标签，其他状态原样传递。用逐点相等、函数复合和恒等函数得到变换幺半群。复合满足结合律且有双侧单位元。它通常不交换，也通常不可逆。这层编码对很多程序都成立，真正限制工程实现的是以下各层的额外定律。

| 假定已经解决的问题 | 还要解什么 | 载体和操作 | 对实现的约束 |
| --- | --- | --- | --- |
| 已知输入格式 | 解析表和优先级 | 规范化后的有序行序列及连接 | 空序列为单位。连接结合。分块前固定表号和名序，同级成员候选换序不改变配对及冲突结果 |
| 已知规则含义 | 组合声明 | 带身份的有限关系和候选多重集 | 对象角色、部件可集合并。独立重复写入按次数累加 |
| 已有结构声明 | 验证父子和派生 | 关系复合、可达闭包、拓扑排序 | 关系的相等按边集合。合法树的并可能成环。保持旧同序兄弟的输入次序 |
| 已知作用域及模板图 | 查最近派生 | 固定图上路径串联加距离，选小值 | 无路为无穷，同距保留全部候选。先剪去已占分支。只在固定图内可缓存 |
| 已知局部候选 | 消解跨分支占用 | 有限封锁集合上的确定性同步迭代 | 一轮内收齐争用，再整轮重算。每次继续至少增加一个封锁，至多源节点数次增加 |
| 配对已定 | 授权、替换和创建 | 成员边可达性、按依赖序的状态变换、按前序的扫描 | 父替换会撤销后代配对。创建的 after 依赖前序。需要保留阶段屏障 |
| 身份与引用已定 | 求出候选效果 | 按实际地址分组，保留清除、来源和完整值 | 不同逻辑地址可能落在同一实际地址，反过来不同引用也可能归于同一实际引用 |
| 候选效果已定 | 决定字段和诊断 | 完整多重集，或仅获胜效果的并半格 | 可按地址并行。只在放弃重复次数和落选诊断时才能使用幂等摘要 |
| 已得每个字段 | 输出树或更新计划 | 全局校验及结果构造 | 外壳读取确定结果并编码，不能把缺失当清除，不能把部分成功冒充整树成功 |

### 为什么结构层不能使用全局无序合并

关系并和关系复合满足布尔关系代数的分配律，可用于固定图可达性。引入选择、排除和争用后，增加一条事实可能撤销已有决定。一个具体反例是 A、D 同时争 X，B 与 A 的子节点 C 同时争 Y。用 H 表示已封锁集合，G(H) 表示加入本轮全部争用者。此例 G(∅)={A,B,C,D}，G({A,D})={A,D}。预先封锁 A 会让 C 失去作用域。G 沿自身轨迹只增，在集合包含序上却不单调。提前逐个处理冲突会改变原结果。同步迭代的终止来自有限且逐轮增加的封锁集合。

### 为什么属性层具有两种不同的代数

固定合格候选域 C。完整批次是有限支撑函数 C → ℕ，相等按每一项的出现次数判定。操作为逐项加法，单位为全零。这是自由交换幺半群。按实际地址分组给出同构，将每个地址的包相加再拼回去与先相加再分组完全一致。JS 数组本身保序。旧接口如需原始代表值和对象键序，也须保留同值首项的出现顺序。新树入口先规范化对象键、负零及数值，比较使用规范 JSON 效果。

只关心获胜效果时，每个地址保留最佳等级和该等级的效果集合。等级按继承清理标志、名称索引、表索引依次取小。合并取较优者，同级取集合并，空摘要为底。令 T 取并列最优集合。若一个候选已被同组更优者压过，增加其他候选也不会令它重新获胜。故 T(T(X) ∪ Y) = T(X ∪ Y)。由集合并的结合、交换、幂等和空集单位律，得到带底并半格。发生冲突的低优先级组仍可能被后续高优先级组整体覆盖，只能在最终读出时判断冲突。

### 第八公理对双向验收的约束

依据[研究公理第八条「信息论」](https://github.com/HeBtcd/axioms/blob/a023e3525912998d3d4f166f3599ae00dfcf4b19/README.md#information-loss)，FUR 分别验证两个方向承诺保留的信息。

给定方向各自的规则 f 和 g。若 x 与 y 不同且 f(x)=f(y)，只看目标的 g 必然对二者给出相同结果。每个方向单独约定可保留投影 P 和独立预期 Q，验证 P(f(x))=Q(x)。反向另验。对于确实承诺往返保留的字段，可以再验证 P(g(f(x)))=P(x)。没有从双向可调用推导出任意往返恒等、三次翻译稳定或两侧同时同步。

## 兼容性和边界

- 四参数 `reconcile(S,T,R,O)` 等于 `finish(collect(S,T,R,O))`。保留原入口、原表解析和原始值的比较。第五参数 `{insertions:true}` 选择扁平分支的插入路径语义。两版对同一输入可能有不同结果。
- `collect` 产生绑定后的候选、结构计划和诊断。可在此处接入目标求值。只有已知绑定、权限、优先级和依赖后才适合归并。新增的 `rankSlots` 选出需要求值的并列最高项。旧 sync 封装对已绑定的并列写入先比较量化的完整效果，解决两个不同旋转共用同一个矩阵首元素的问题。旧建新对象时还没有实际地址的路径仍保留原逻辑。
- `compose` 和 `planFragments` 共享声明。前者直接生成新树，后者把声明降到原配对与保护过程，在实际地址上恢复原始来源和等级并裁决。新入口使用全有或全无的 tree 或 plan。旧 reconcile 仍可同时返回诊断和候选计划。
- 固定身份、名序、规则表、绑定和字段集合，只改变一个普通标量 x，从 3 变到 5。旧规则的匹配和排名不依赖 x，最高级候选只能拷贝原值或常量。要求两次均无冲突且分别输出 6 和 10 时，任一最高级候选都必须同时满足这两次要求。原值和固定常量都做不到。新规则可以直接提交 2x。这给出了严格扩展的见证，前提是输入未预先提供计算结果。

测试见 core/compose.test.mjs、core/plan-fragments.test.mjs、core/slot-algebra.test.mjs 以及 e2e 下的 translate、read-prefab 和 bound-effect 测试。
