# 编辑上下文识别（S2）

本阶段只抽取上下文识别，不接管输入或注册新的事件处理器。Markdown 仍是唯一正文，Vditor/Lute 和源模式原生 textarea 仍拥有自己的编辑、撤销与序列化。富文本只读解析器不调用 Lute、不缓存 DOM，不承诺源码映射；命令决策在后续 S3 实现。

## 事件所有者与顺序

以下为事件传播关系与调用点。相同阶段/节点按监听器注册顺序执行；并非所有条件都会命中。宿主 React 及 iframe 不是同一个事件路径。保留所有既有所有者，不能将 root 或 pane 处理器搬到 window 提前抢键。

| 阶段 | 所有者 | 目标/职责 |
| --- | --- | --- |
| window capture keydown（先） | `native-popovers.ts`（标题选择器 Esc），`action-tooltip.ts`（观察），`document-anchors.ts`（观察 Ctrl/Meta），`presentation.ts` | 工具栏、搜索、退出模式；代码/提示/预览未关闭时不夺权 |
| window capture keydown（后） | `sandbox.ts`：上传意图、`writing.ts`/ `slash-commands.ts`、保存、标题 Enter、`image-selection.ts`、TOC、mixed fence、soft line | 保留上传/选区边界及已验证的本地行为 |
| root capture keydown | `native-popovers.ts`、`context-anchor.ts`、`fold-editing.ts`、`writing.ts` | 菜单、属性、补全、折叠保护/移动光标、搜索高亮 |
| pane keydown | Vditor `util/editorCommonEvent.ts:hotkeyEvent` | WYS：fixList→fixTable→fixCodeBlock；IR：fixList→fixCodeBlock→fixTable；SV：原生代码/列表 Tab 适配；随后其他快捷键 |
| window beforeinput | `sandbox.ts` | 记录原生 `>` 及标题分割意图、TOC 边界/mixed fence 保护 |
| root beforeinput | `fold-editing.ts`、`writing.ts` | 隐藏折叠选区保护、Enter/删除；清除搜索高亮 |
| window input → pane input | `sandbox.ts`（字面引用保护、标题分割、flush 微任务）、Vditor WYS/IR/SV 原生监听 | 先保护真实输入意图，再保留原生解析、撤销、序列化顺序 |
| window paste/drop | `sandbox.ts` | 原生属性输入框、SV 原生纯文本 drop 优先；其余依次权限、mixed fence/fold、drop caret、图片 upload、代码/表格风险、列表/段落、回退 |
| window/root copy/cut | `sandbox.ts`、`fold-editing.ts`、`fence-caret.ts`、`list-literal-quote.ts`、Vditor | 保护跨代码/折叠，copy MIME 保真，原生 cut 保留 |

原生 WYS/IR 根节点都是 PRE（Vditor `wysiwyg/index.ts` / `ir/index.ts` 初始化）。只在有明确 code-block 祖先的内部代码区认定真实 fence，不能从根 PRE 推断是代码。

## 类型与边界

- `edit-context.ts`：模式、kind/外至内祖先链、confidence、owner、capability、guard、保护状态、选区方向。源码 selection 以 UTF-16 半开区间，富文本以本次事件中的临时 DOM 点；`range` 在富文本恒为 null。docId、sourceRevision、epoch 仅由调用者提供，不能把 DOM 位置或服务器 baseRev 猜成源码 revision。
- `edit-context-rich.ts`：沿选区两端的祖先到 pane（不包括 pane）。`startKind/endKind` 保留两端识别结果；`kind` 在跨结构时保守为 unknown。列表内引用、代码、表格仍保留 listChild 祖先；外层引用内的 LI 可保持 listMain。同一 LI 的主段、后续段、子列表有不同层次。折叠只识别已经标记的可见结构；未装饰但疑似首个代码标记仅返回 ambiguous，不扫描子树；未知 PRE/数学/原生 HTML 不误判为行内代码；hidden/painted preview/syntax marker 明确区分。独立图片的 exact node selection 可由父节点两个相邻偏移发现，但是否可删除仍由现有 image-selection 裁决。
- `protectedSelection='clear'` 仅指本地端点没发现风险，不是全选区安全证明。跨节点/结构、未可靠识别的上下文可以为 unknown；hidden fold body、painted/noneditable、不同 fence 端点提供 known witness。现有 fold/mixed fence/图片/代码/表格保护始终优先于新描述；不准把 unknown 当作普通文本。guard composing 由调用者同时考虑宿主 IME 状态、event.isComposing 与 keyCode 229。工具栏/属性字段若持有焦点，滞留的编辑器 selection 不可使用。
- `richListItemAt` 和 `richListPrimaryLabel` 分别抽取 `list-keyboard.ts:moveListSelection` 与 `list-literal-quote.ts:labelAt` 内的原有谓词，保持同一节点身份/relative owner 判断。后者仍保留 offset/前缀/checkbox/当前 Range 的旧逻辑。两者与一般 ContextKind 有意不强制等价：例如列表项标题可获得 heading，但列表移动原有谓词仍允许该 LI 进入原生后续条件。无需给所有按键运行完整 resolver，无新增事件、DOM/源编辑、序列化或文件写入。

## 回归要求

- 真实 Chrome DOM fixture 的旧/新谓词逐节点身份比较，覆盖空/普通、嵌套、主/子段、引用内列表/列表内引用、任务、代码/表格、折叠、图片、IR marker、原生字段、只读与失效选区。
- 应用原生鼠标/键盘：WYS、IR 实际 Markdown 渲染，反向选区，普通方向键，判断结果及 BOM/CRLF/no-write。
- 旧智能列表及 native `>`/paste/copy fixtures 应继续通过，保存必须实际成功 PUT、对比原文件、undo/reopen；纯导航 no-op 不写入。同一执行器的独立测试不能替代全模式门禁。测试不声称模拟 IME 等于真实 Windows 输入法。

## S2-03 native endpoint evidence

- The existing rich text paste/drop handler resolves context once after its selection guards and drop caret positioning. Its code/table handlers borrow only the exact historical DOM ancestor selectors (`closest('code')`, `closest('td,th')`), not semantic kind/capability. `nativeRangeEvidence` verifies the same pane, mode, selection direction/endpoints and offsets. Native-field/preview owners, projected image selections and mismatches fall back to the original live DOM lookup. This is a synchronous witness; never retain it across a DOM mutation or asynchronous operation.
- Fold selection protection uses `richInlineBlockAt` (the original inline-container selector, including its PRE-root exemption at the call site). It does not run the full context resolver on ordinary keypresses or replace protected-span/hidden-fold checks. Other command-specific protections remain unchanged.
