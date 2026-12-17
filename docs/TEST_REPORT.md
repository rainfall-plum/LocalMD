# LocalMD 实测报告

## 环境与边界

Windows（用户连接桌面）、Node.js v24.11.1、Vditor 4.0.1、Chrome Playwright、Node 内置 SQLite。使用独立临时 YAML、临时文档、状态和图片目录，正式配置和真实文档未用于测试。Windows 替换行为参照 [Microsoft ReplaceFileW 文档](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-replacefilew)；错误返回不一定意味着磁盘毫无变化。

| 项目 | 命令或方法 | 实测 |
|---|---|---|
| 原版基线 | `npm.cmd run verify` | 类型检查、生产构建、12 项自动化和三组浏览器验证通过 |
| 类型与生产构建 | `npm.cmd run check` / `npm.cmd run build` | 通过；生产 Vditor 脚本继续本地打包 |
| 自动化 | `npm.cmd test` | 19 项，5 个测试文件，含两种未决事务、Windows 明确冲突与不明结果、配置诊断以及媒体队列与缓存 |
| 浏览器 | `npm.cmd run test:browser` | Vditor 三模式、保存、表格、离线图表/图片；手动及自动保存；二次外改冲突；历史字节、编辑权接管、保存期间继续输入、模拟中文组词时的外部修改与 70 个本地预览资源的缓存释放；三种桌面窗口尺寸（1366×768、1920×1080、2560×1440）无整页横向溢出；实际 Fastify CSP 下 MathML 与 JS 高亮渲染，三种编辑模式切换与富文本改标题后 Markdown 回写逐字一致 |
| 中文 PlantUML 类图 | 本机 Java 生成 PNG 和读缓存 | 3,036 字节，首次 872 ms、缓存 4 ms；缺 JAR 返回 UML_OFF |
| 启停 | `node tests/windows-workload.mjs` | 临时配置分别走实际 Windows PS1 与 BAT 入口，重复启动复用、停止并释放端口；测试不打开日常浏览器 |
| 大量文件 | 同上，真实 catalog 接口 | 10,020 项、ID 唯一、按 mtime 降序、整目录移入自动发现、根目录暂时移走后复归自动恢复到 10,021 项。一次实测索引与移入合计 1,294 ms，另一次 1,317 ms；启动到健康分别 1,654 ms / 1,649 ms。单机样本，不是性能 SLA |
| 长时负载 | `$env:LOCALMD_SOAK_SECONDS='3600'; node tests/windows-workload.mjs` | 一小时回归已启动、待最终退出日志。从 14:46 UTC 的候选启动，模拟外部修改和健康检查，不覆盖之后所有改动，也非手动交互性能压测 |

## 离线渲染与构建证据

`dist/web/editor.html` 使用 Vditor 自带的本地 Highlight.js，以及锁定的 [KaTeX 0.19.1](https://github.com/KaTeX/KaTeX/releases/tag/v0.19.1)。公式用 [MathML 输出](https://katex.org/docs/options)，不拉取在线字体、CDN 或图表服务；保留原 iframe 隔离与 CSP。实际 Fastify 页面阻断外部请求后，编辑、公式、代码和 PlantUML 的相应用例通过。非 PlantUML 的其他扩展图表本轮未启用。

## 不应视为通过

没有实测物理断网、真实中文输入法、原生 Windows DPI、任务管理器强杀每一阶段、物理磁盘耗尽、持续人工编辑和复杂图表；没有完成独立渗透或安全审计。隔离浏览器阻断外部来源并记录尝试，已通过的用例未发现外发请求，但这不是物理断网认证。10,020 个小文件的结果不覆盖所有长文档、硬件或真实目录组合。
