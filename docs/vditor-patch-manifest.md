# Vditor / Lute / DMP 私有补丁清单与 S6-03 去留审计

目标：升级上游或移植时不能出现「构建通过，但部分替换未生效」。这是**构建期**合同，不是另一套编辑器；不修改 node_modules，不在用户编辑路径计算源码摘要。

本轮以隔离候选 `181cedcafab0118a1d961c6d76a139727c37423c` 的 Vditor 清单及 `74ff0ec4bd22e350c57404bdf03af03291d844f4` 独立 DMP 补丁的锁定实现为准。没有替换 Markdown 解析器、重写原生历史或移除正常功能。共同编辑层负责意图、权限、结构证明与动作计划；保留必须在原生生命周期、DOM/选区、序列化或离线加载位置执行的接缝。公开 API 在现有版本中未能证明这些接缝的等价性，**不以猜测的等价性删除补丁**。

- 锁定 `vditor@4.0.1`（package-lock）。机器清单：`editor/vditor-patch-manifest.mjs`，路径相对 `vditor/src/`。
- 机器统计：**43 个实际改写模块、102 次文本/范围断言、16 个整模块替换**。每个模块在构建图中必须恰好出现一次；未知、遗漏、重复、上游源码摘要或检查数漂移均停止构建。摘要仅折叠 CRLF 为 LF，不忽略空格或注释。
- 检查数是实际 `expect` 次数，不是浏览器测试数。每次 `edit(...).replace(...)` 在当次待替换文本上检查锚点，默认 1 个匹配；表格两个上下箭头明确允许 2 处。范围替换同时检查边界。检查数 0 仍校验整个上游文件及构建图位置。
- 下表逐模块明确去留与验证入口；测试名位于 `tests/`（浏览器测试省略 `.browser.mjs`）。这是变更后的必跑回归建议，不把历史结果当成本提交实测。机器清单与文档逐项、总数由 `tests/vditor-build-guards.test.mjs` 校验。

## Vditor TypeScript 源码接缝

| 上游相对路径 | 检查数 | 行为/职责 | S6-03 去留及理由 | 相关回归入口 |
|---|---:|---|---|---|
| `index.ts` | 2 | 局部块粘贴、目录/历史/渲染提交 | 保留：真实 Vditor 内部提交边界；结构计划与校验仍归共同 clipboard owner | list-paste、heading-levels、paste-performance |
| `ts/constants.ts` | 1 | CDN 路径本地化 | 保留：离线/CSP 防线，不允许外部 CDN 回退 | editor 构建、diagram-fallback |
| `ts/hint/index.ts` | 3 | 浮层位置、IR 语言选毕焦点 | 保留：原生完成菜单与定位接缝；定位逻辑已独立 | manual-code-tag、code-rules |
| `ts/ir/expandMarker.ts` | 1 | 原生反向选区保真 | 保留：marker 展开前的选区身份不能由事后修改推断 | code-paste-fidelity |
| `ts/ir/highlightToolbarIR.ts` | 3 | 已完成的真实选区提前兑现原生工具栏刷新 | 保留：消费原先的 200ms 回调，普通键入与 IME 的 debounce 不变；将真正的原生可用性先于选区能力证明 | selection-conversions、selection-first-paint、selection-deferred-ready |
| `ts/ir/index.ts` | 1 | 任务项复制保留必要空白 | 保留：在原生 clipboard 序列化出口调用共同 localTrimTaskClipboard | empty-task-preservation、clipboard-command-contract |
| `ts/ir/input.ts` | 1 | 重建同一表格的原文身份 | 保留：实际 DOM 替换前后身份传递 | table-edit-fidelity |
| `ts/ir/process.ts` | 3 | IR 原生历史快照取消/调度/提交 | 保留：原生时间线接缝必须成组，状态逻辑由 native-history 适配 | first-edit-undo、rapid-editor-undo、s5-history-release-gate.mjs |
| `ts/ir/processKeydown.ts` | 2 | 围栏语言行焦点进入代码正文；列表续行内分行保留强调 | 保留：原生围栏节点选择与焦点接缝 | smart-code-table |
| `ts/markdown/SMILESRender.ts` | 0 | 禁用上游独立加载器 | 保留：不自行启用新渲染器或远端脚本 | editor 构建、diagram-fallback |
| `ts/markdown/abcRender.ts` | 0 | 禁用上游独立加载器 | 保留：同上 | editor 构建、diagram-fallback |
| `ts/markdown/chartRender.ts` | 0 | 禁用上游独立加载器 | 保留：同上 | editor 构建、diagram-fallback |
| `ts/markdown/codeRender.ts` | 0 | 禁用上游独立加载器 | 保留：不改变 LocalMD 自身代码显示 | editor 构建、code-rules |
| `ts/markdown/flowchartRender.ts` | 0 | 禁用上游独立加载器 | 保留：阻断未授权外部加载 | editor 构建、diagram-fallback |
| `ts/markdown/getMarkdown.ts` | 1 | SV 直接读取 textarea，不补结尾 LF | 保留：源字节与光标/历史精确契约，不用规范化后的文本代替 | code-paste-fidelity、sv-clipboard-caret、table-edit-fidelity |
| `ts/markdown/graphvizRender.ts` | 0 | 禁用上游独立加载器 | 保留：阻断未授权外部加载 | editor 构建、diagram-fallback |
| `ts/markdown/highlightRender.ts` | 0 | 接入本地语法着色 | 保留：离线本地桥接 | editor 构建、code-rules |
| `ts/markdown/markmapRender.ts` | 0 | 禁用上游独立加载器 | 保留：阻断未授权外部加载 | editor 构建、diagram-fallback |
| `ts/markdown/mathRender.ts` | 0 | 接入已锁定的本地数学渲染 | 保留：本地 KaTeX 桥接，不能回退网络 | editor 构建、diagram-fallback |
| `ts/markdown/mediaRender.ts` | 0 | 禁用上游独立加载器 | 保留：不修改 LocalMD 自身媒体权限策略 | editor 构建、diagram-fallback |
| `ts/markdown/mermaidRender.ts` | 0 | 禁用上游独立 Mermaid 加载器 | 保留：维持离线源码回退，不添加渲染器 | editor 构建、diagram-fallback |
| `ts/markdown/mindmapRender.ts` | 0 | 禁用上游独立加载器 | 保留：阻断未授权外部加载 | editor 构建、diagram-fallback |
| `ts/markdown/plantumlRender.ts` | 0 | 接入 LocalMD 本地图表桥 | 保留：固定离线渲染与回退边界 | editor 构建、diagram-fallback |
| `ts/markdown/setLute.ts` | 1 | 注入本地 Lute 适配 | 保留：在 parser 初始化接缝保持既有任务、表格等保真逻辑 | code-rules、list-paste、empty-task-preservation |
| `ts/markdown/wavedromRender.ts` | 0 | 禁用上游独立加载器 | 保留：阻断未授权外部加载 | editor 构建、diagram-fallback |
| `ts/sv/process.ts` | 3 | SV 原生历史快照取消/调度/提交 | 保留：须同 native-history 调度合同成组 | first-edit-undo、rapid-editor-undo、s5-history-release-gate.mjs |
| `ts/sv/processKeydown.ts` | 2 | SV Tab/Shift+Tab 缩进、禁用/IME 防线 | 保留接缝：源码编辑计划复用共同 owner，不复制命令策略 | smart-code-table、smart-lists、s4-source-list-proof |
| `ts/toolbar/EditMode.ts` | 1 | 首次装载建立原生初始快照 | 保留：不能让第一次键入覆盖尚未提交的初始快照 | first-edit-undo、s5-cross-mode-history |
| `ts/toolbar/Redo.ts` | 2 | 交由真实历史处理器处置 pending stack | 保留：按钮视觉 disabled 与真实历史状态不等价 | rapid-editor-undo、s5-history-release-gate.mjs |
| `ts/toolbar/Undo.ts` | 2 | 交由真实历史处理器处置 pending stack | 保留：同上，不取消权限检查 | rapid-editor-undo、s5-history-release-gate.mjs |
| `ts/undo/index.ts` | 30 | 原生 Undo/Redo 时序、跨模式历史收据与图标、快照 WBR/fold/table/fence 选区、恢复回退及 DiffMatchPatch import；匹配原生撤销/重做快捷键时不登记新输入的书签（避免在没有实际撤销动作时搜集书签破坏折叠选区） | 保留接缝：共同 ledger 只兑现受证实事务；不能事后伪造 native 快照、选区或事件。在上游有可证公开生命周期之前不替换原生历史 | rapid-editor-undo、fold-compound、table-edit-fidelity、history-selection-fence、s5-history-release-gate.mjs |
| `ts/util/addScript.ts` | 0 | 禁止上游动态脚本 | 保留：离线/CSP 防线 | editor 构建、diagram-fallback |
| `ts/util/addStyle.ts` | 0 | 禁止上游动态样式 | 保留：离线/CSP 防线 | editor 构建、diagram-fallback |
| `ts/util/fixBrowserBehavior.ts` | 18 | 列表移动/退级/Shift+Enter、空任务、表格对齐、表格/代码 Tab、选区保护 | 保留接缝：列表、代码、表格判断已拆至共同模块及 list-keyboard-adapter；实际 DOM 提交由严格 guard 的 native 接缝负责。以后仅在真实后续生命周期等价时缩小注入 | smart-lists、nested-list-settings、table-keyboard、smart-code-table、empty-task-tab-contract |
| `ts/util/processCode.ts` | 1 | 本地 PlantUML/puml 标签别名 | 保留：统一现有分支，不能引入新 renderer | diagram-fallback |
| `ts/wysiwyg/afterRenderEvent.ts` | 3 | WYS 原生历史快照取消/调度/提交 | 保留：须同 native-history 调度合同成组 | first-edit-undo、rapid-editor-undo、s5-history-release-gate.mjs |
| `ts/wysiwyg/highlightToolbarWYSIWYG.ts` | 11 | 真实已完成选区提前消费原生刷新、持久图片地址、选中面板、语言/表格上下文、历史提交、非空表格维度缩小保护 | 保留：原生控件初始化时绑定共同 geometry/选择策略；非空缩小在原生数字输入更新前拒绝，显式逐行/列删除仍归原生；checkbox 避碰属于本地 context-anchor | image-cross-feature、manual-code-tag、table-keyboard、task-action-strip、frontend-unified-report QA-011 |
| `ts/wysiwyg/toolbarEvent.ts` | 3 | 已有链接属性、链接标签纯文本、行内代码选区保护 | 完整可证明的字面反引号段落安全转换；无法证明的选区保留原文、提示而非抛出 Range 异常 | link-travel-properties、inline-code-selection、frontend-unified-report QA-018/021 |
| `ts/wysiwyg/index.ts` | 2 | 行内代码 copy 仅选中字符、任务项复制保留空白 | 保留：真实 copy/cut handler 内部序列化接缝；任务空白处理调用共同 helper | code-paste-fidelity、empty-task-preservation、clipboard-command-contract |
| `ts/wysiwyg/input.ts` | 1 | 真实输入围栏起始行 | 保留：使用共同 plainFenceOpener，需在原生输入时机拦截 | code-rules |
| `ts/wysiwyg/processKeydown.ts` | 2 | H6 末尾 Enter 新段并保留内联/历史 | 保留：真实 range 与原生分支接缝，不用词法猜测位置 | heading-split |
| `ts/wysiwyg/setHeading.ts` | 1 | 标题级别变化保留 authored ID | 保留：原生 DOM 替换前保留已确认标题身份 | heading-level-anchor、heading-anchor-persistence |
| `ts/wysiwyg/showCode.ts` | 1 | 只读不打开不可退出的编辑面板 | 保留：原生代码控件入口权限防线 | code-rules、code-paste-fidelity |

**尚未命中的历史分支**：`ts/util/function.ts` 的 looseJsonParse 修订、泛化的 DiffMatchPatch import 兜底（活跃 undo/index.ts 有专属规则）。不能把编写了分支当作已激活补丁；新版若实际命中额外模块，现有审计应失败并要求明确登记。这两个分支不计入 41/91；本轮不删除这些历史分支。

## 独立 Lute 1.7.6 JavaScript 补丁（不计入上表）

- 上游文件：上述锁定的 Vditor 发布包 `dist/js/lute/lute.min.js`（GopherJS），局部优化由 `editor/lute-autolink-patch.mjs` 在构建时执行，不替代原始 Markdown/Lute。
- Lute vendor SHA256：`53b61b051a3dfd9ee5a5010c873233679e139d8e62c49da08b4c2f2c195587cb`。
- Lute rich fidelity input SHA256（S6 autolink 后）：`fa2abcb93d789be96c445e2d3b7ecc4017b259ba66b0e51777fccaad87f40c04`。
- 原函数 parseGFMAutoLink0 SHA256：`43c4aeb409c35d217cb06f5624e8d1fed5e53c7374271d13f6f764fbd713e09c`，长度 9014（JavaScript 字符串坐标）。精确版本、函数边界及三处替换锚点均锁定，任何不匹配均终止构建。保留原 npm 文件不改；许可证/来源：`editor/third-party/lute-1.7.6/`。
- 去留：暂留这一窄优化。仅对同一 token 连续递增坐标复用前一次「没有冒号」的否定搜索结果；候选 URL/游标回绕路径清除 witness，不建立跨 token/文档缓存，不改变 GFM 链接/HTML/源语义。公开 API 不能消除该 tokenizer 内部搜索；不为了速度禁用 autolink 或跳过来源证明。
- 证据：已有隔离补丁的 8,137 个差分用例、47,465 次投影比较通过（包含 GFM 开关、链接边界、Unicode、结构、长 token 和长文档；与 S6 最终全量验收不同）。专门入口 `tests/lute-autolink-patch.test.mjs`（原始/补后哈希、逆向还原、拒绝未知输入）及 `node tests/lute-autolink-differential.mjs`（原/补后真实解析投影差分）。变更后应完整重跑，配同机基线测量、隔离浏览器实际交互；没有平台保证或绝对体验保证。
- 回退：若发现解析或安全差异，保留首个反例，只回退此优化及对应构建/测试引用至最后已验收组合，再重建、验证编辑器 HTML/CSP、离线合同与冷暖性能；不能跳过哈希、直接改 dist 或静默接受未知 vendor。

## 独立 diff-match-patch JavaScript 补丁（不计入 Vditor TS 41/91）

- 上游文件：`diff-match-patch/index.js`，Apache-2.0，package-lock 中独立锁定。构建由 `editor/dmp-halfmatch-patch.mjs` 适配 `diff_halfMatch_`，esbuild 只允许该 npm 文件命中恰好一次；0/重复、未知版本、源摘要或两处局部锚点漂移均停止构建。只读原始 npm 文件，不改 Markdown、用户原文或历史存储。
- DMP version：`1.0.5`。
- DMP vendor SHA256（LF）：`7cead2c7cb3e4ff5c02e173cd6b81d22005e67c47ac2ce28e4b5c73d9ffcfdb2`。
- 去留：暂留已证明的窄优化。仅在较短文本达到 65,536 个 UTF-16 单位、长度差不超过 1,024、原始 seed 长度精确且近对齐处存在真实匹配时，构造已证相等的连续块下界 L。只有 L ≥ m − 2,048 才截取候选范围 [max(0,L−(n−i)), min(m−seed.length,m+i−L)]，其中 n/m 为长/短字符串长度、i 为原 seed 起点。该区间保留所有可能获胜或并列的候选；始终按上游升序搜索和原 prefix/suffix/首次获胜规则，第二 seed 及平局规则不变，witness 绝不直接作为胜者。不满足条件时完整采用上游搜索；不缓存实例/文档数据，不改 UTF-16 偏移、递归、超时或历史命令语义。真实墙钟 deadline 仍会影响其本来就存在的 diff 行为，不能声称任意负载下逐比特等价。
- 基线 `89261e5`、独立补丁候选 `74ff0ec4bd22e350c57404bdf03af03291d844f4`：固定时钟差分通过 3,969 短组合、4,000 缩放窗口正反向比较、94 完整 diff/patch/正反回放（含 30 真实生产尺度窗口），覆盖弱/无 witness、seed 顺序、UTF-16 代理项/emoji、默认/禁用/过期 deadline、源 guard 拒绝。真实 1 MiB SV 合成文档（13,220 行、最长 281 UTF-16 码元，非单物理大行）有一对修正探针的原版/补丁 Chrome 结果：DMP 两次 half-match 合计 **1,362.6→5.2 ms**；但标题命令至两个 rAF **9,296.8→12,396.5 ms**，且三次前景 Lute 解析波动明显。完整 native diff、patch、Undo/Redo/caret、显式保存 HTTP 200、重开 BOM/CRLF 字节及 SHA 一致。保留首轮两次探针预算不足导致的失败（非实际 Undo 原文失败）。这是局部热点、固定时钟与单对完整保真证据，**不能声称整体提速或 P95 门禁通过**；四次 RenderJSON（其中第四次延后）仍独立待评估。
- 发布/变更后门禁：`node tests/dmp-halfmatch-differential.mjs --large` 须覆盖全部真实尺度，不能只凭小输入或缩放阈值；运行原有 native 历史与 S5 跨模式合同，最终候选用真实 Chrome 同机冷暖多样本、合成 1 MiB 普通/单行及长开重复场景复测精确源、选区、Undo/Redo、保存和重开。静态一致性合同核对 DMP guard 的版本/摘要、package-lock 版本及本表；这不替代实际构建及差分。
- 回退：若任何原文/历史/选择、真实 diff/patch 或安全边界反例出现，保留首个失败数据，在隔离候选单独退回 DMP 构建接缝与对应 guard/测试/文档登记至最后通过组合，重新生成 HTML/CSP、复测等价及性能；不跳过版本锁，不改变或丢弃用户历史，不动原始 npm 文件。公开命令层无法等价削减 DMP 内部扫描；非经实测不把此优化移入 Markdown 解析器或另建历史实现。

## 统一迁移、变更、回退与验证

1. 按上表关联 owner 和实测场景评估；先将纯判断、无 DOM 结构证明和命令计划复用到共同接口，保留原生提交接缝。如果未来上游提供真实、可证公开入口，应单项替换并覆盖空/普通、复杂结构、IME/只读、历史和源字节，比较副作用后才移除对应 guard。不要只以行数、通过率或 grep 证明等价。
2. 构建报错先查 lockfile、匹配期望/实得及上游源码和回归入口；不跳过 guard、不批量重算摘要或降为「至少一次」。必要上游更新必须审查 diff 并更新指定模块的摘要、检查数及本文合同。依赖步骤按真实应用顺序核验。
3. `node editor/build.mjs`、`npm test -- tests/vditor-build-guards.test.mjs tests/lute-autolink-patch.test.mjs`、上述 Lute 与完整 DMP 差分及受影响浏览器回归。用 `LOCALMD_EDITOR_OUT_DIR` 对比独立目录的 editor.html 原始字节及 editor.sha256；若声称仅文档/构建护栏变更且不影响行为，应一致。本文文档/静态测试不证明最终 S6 全量已通过。
4. 所有 Vditor 项的回退：退回对应最后已验收适配器、锁定依赖、guard、机器/文档清单和测试组合，重新生成 HTML 与 CSP，重跑关联浏览器、原文/撤销/保存证据。不使用未经验证的原生逻辑代替受保护行为、不手改 dist、不丢弃用户 Markdown。若触及权限/原文保真，立即停止该候选并保留证据。
5. 机器清单是构建期检查，不能替代 Lute、DMP、KaTeX、CSS/布局、三模式和跨平台运行时验收；同一检查数不代表语义不变。Windows 实测、同 SHA 的 Linux 真 Chrome、物理 IME（实际可用时）、资源限制与长期编辑仍按实施方案独立验收，缺证据就如实标记。


## 前端手动 QA 修复增量（冻结 S6 0b8004b 上的独立候选）

- Vditor 审计增加 1 个 WYS toolbarEvent 模块及 3 条匹配断言：当前 42 模块、94 次检查。链接内折叠光标操作打开已有属性，而不是插入空链接；数字缩表拒绝删除非空单元格，显式逐行/列删除仍由原生历史处理。
- Lute rich fidelity 补丁只接受已通过 S6 autolink 补丁之后的 SHA256 fa2abcb93d789be96c445e2d3b7ecc4017b259ba66b0e51777fccaad87f40c04；不写 vendor。WYS 图片 alt 作用域内省去编辑器标记并转义属性，IR 图像标签采用实际文本叶。富投影仅给真正 Markdown HardBreak 添加 provenance；序列化保留硬断行，不把一般 BR 插入占位符当作源。公开 Markdown 预览与 AST 不改变。
- rich-inline-fidelity.ts 只整理脱离 DOM 的转写副本；原生文本中的普通星号不等于待输入 IR 格式态。跨段 inline 格式化仅在 AST 或已确认的纯文本块证明无损时执行，复杂选区保持原文并提示。
- TOC 是明确 host 命令，不是外部文件变化。先向活动编辑器 checkpoint，随后用相同文档 authority、精确前后源码和 seq 证明一次生成目录事务；其余外部内容仍触发已有历史边界。
