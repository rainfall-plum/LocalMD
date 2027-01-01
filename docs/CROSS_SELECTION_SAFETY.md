# 跨区选中与浮动工具栏安全契约

> 2027-01-01 更新：悬浮工具栏及跨区编辑的现行操作范围、格式清除优先级、列表转换和验收规则统一见 [SELECTION_TOOLBAR_RULES.md](SELECTION_TOOLBAR_RULES.md)。本页保留原 P0/P1/P2 安全架构和历史背景，若具体操作可用范围存在差异，以新规则为准；权限、选区、源码保真、完整 AST 证明及原子撤销要求仍然有效。

本专项依据 `cf3963a` 跨区架构审计实施。修改范围为编辑器 iframe 与测试，不改变 Markdown 原件存储、租约、后端保存或双窗几何规则。

## 结构操作（P0）

原生属性/移动窗在自动显示前先证明有效范围属于同一逻辑单元：同段（包括 CSS 视觉折行）、同标题、同列表直接内容、同表格单元格。跨段、跨项、跨格、跨标题或隐藏/歧义范围拒绝。显式链接、图片、代码语言属性保留原有入口。自动开关独立于选区工具栏。

`native-structural-range.ts` 提供有界的 DOM 端点与对象见证；`native-popovers.ts` 验证生成和执行时的授权，包括旧按钮、原生同步快捷键、实际目标、表格行列和编辑权限。拒绝错误目标时不改变文档或历史。`context-anchor.ts` 保留单窗几何定位及双窗避让原有逻辑。

## 统一选区格式（P1）

浮动栏、顶部工具栏和 Ctrl/Cmd+B/I/D 共享命令判定。已证普通单块保留快路径；跨区必须按完整源范围逐段规划，一次提交与撤销，否则拒绝；不因分段规划失败再回退到危险原生命令。按下状态由全部目标字符决定，未完成能力检查时禁用危险动作。

`selection-conversion.ts` 与 `selection-table-slots.ts` 支持规范 ATX H1–H6、可证的正文/列表标签、规整矩形 GFM 表格。表格实际源单元边界、行列、对齐、分隔线和 NodeTable.Data 均参与校验。原文、非选部分、目标标记、容器及选区方向均需获证。`selection-plain-window.ts` 只为已有独立证明的普通段落长文兼容建立有界窗口，不扩大通用模型预算。`sandbox.ts` 复用已有授权、视图投影、历史事务及写入保护。

## 保守边界（P2）

- 无法唯一映射的松列表、复杂引用、嵌套/畸形表格和其他保护节点，拒绝未经证明的跨区格式。
- 富文本中原件 `[x]` 曾可规范化为 `[X]`；在无法保证后续任意编辑保真前，拒绝存在这种投影差异的分段操作。分屏源路径保留 `[x]`，不放宽原始打开保护。两种拼写及真实勾选状态必须独立验证。
- 跨区链接与行内代码不允许原生包裹；富文本表格单元格的原生非折叠 link/code 也不开放（旧行为会重排整张表的源码）。已有链接属性编辑保持；分屏可证明的单格纯文本精确范围继续可用。普通单叶保真边界仍遵守既有保护。
- 无法证明安全时保持原文、选区及复制能力，不允许部分成功或隐式放宽 AST 验证。

## 回归入口

运行 `npm run check`、`npm run build`、`npm test -- --maxWorkers=1`。以下浏览器专项使用真实打包编辑器及临时文档，避免访问实际用户笔记；按顺序执行以限制本机负载。

- `node tests/native-structural-range.browser.mjs`
- `node tests/cross-selection-safety.browser.mjs smoke` / `special` / `matrix` / `switches` / `safety` / `history` / `toggle` / `closed` / `boundaries`，详见脚本参数及可恢复分批环境变量。
- `node tests/cross-selection-persistence.browser.mjs`（独立临时配置、状态库、回环端口）。
- `node tests/cross-selection-timing.browser.mjs`，分别设置 `LOCALMD_EDITOR_OUT_DIR` 与 `QA_CROSS_REPORT` 对照同机已知基线和候选；再使用 `node tests/cross-selection-timing-compare.mjs <baseline.json> <candidate.json> <report.json>`。短文首显 P95≤80ms、首显前解析0、跨区误窗帧0、普通旧能力P95不超过10%或一帧、SV长文热选全文解析0。
- 原有 `npm run test:selection-interactions`、`npm run test:selection:latency`，以及链接、图片、块操作、表格等关联回归。

性能区分首次可见帧、能力可用时刻与显式命令执行；禁止用禁用按钮的旧时刻作为新开能力的性能对照。
## 既有兼容保护

- 保持普通单块的原生格式路径：编辑器根 `<pre>` 不是内容中的代码块。真正的内层代码/链接仍受独立保护。保持连续标记顺序、工具栏立即 pressed 和选区方向。
- WYS 同格 L/C/R 对齐快捷键直接复用原有表格对齐语义，通过实时同格见证执行，避免点击旧窗保存的选区。U/D/X 同步键盘例外仅限确证的原生 Text 分裂事件；异步或旧按钮仍不能执行。
- `<reference-gap.ts>` 只对允许转换的 WYS、长度≤32768 的唯一单行引用定义投影，证明一个丢失 LF 与对应明确的 AST 投影；实际顶层定义和唯一源锚点保持时恢复该原件分隔。失证进入原有差异保护。跨区分段依然拒绝该特殊投影。初始证明成本不进入每次输入的 AST 路径。

新增验证：`node tests/native-table-alignment-safety.browser.mjs`、`node tests/reference-gap.browser.mjs`、`npm run test -- --maxWorkers=1`。旧版已有的 133804 字源文档浮动栏镜像上限，以及精确选择转义反引号的旧测试手势失败应独立记录，不混入通过计数。