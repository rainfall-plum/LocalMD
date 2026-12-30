# 本地 Agent 搜索（API v1）

用于回答“文库里哪个脚本/标题提到了 X？”，无需把整篇文档送进模型。它只查当前文库**已保存的 Markdown 原件**，和全文搜索共用经过访问及文件身份复核的缓存。不会读取草稿、历史、回收站、排除文件、自动生成的目录索引或任意磁盘路径，不写笔记。

## 启用与调用

默认关闭。所有者在正在使用的 `localmd.yaml` 加入以下设置，再按正常方式重启服务。取消时设为 `false` 并重启。开启即允许**该 Windows 账户下、可访问当前配置私有控制通道的本地进程**查询该文库里的全部可搜索原件，包括未在局域网共享的文档。不要在不信任当地进程的账户上启用。

```yaml
agentSearch:
  enabled: true
```

推荐本地 Agent 调用桥接命令。在项目目录下，**标准输入**写一个 UTF-8 JSON 对象，**标准输出**是一个 JSON 结果；不要从浏览器复制 Cookie。示例（PowerShell，中文请求在 Windows PowerShell 5.1 请先设 UTF-8）：

```powershell
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
'{"q":"set -euo","section":"code","maxChars":4000,"context":16}' | node dist/server/main.js --agent-search
```

自定义配置继续使用与服务一致的 `LOCALMD_CONFIG`。命令不会启动服务或打开浏览器；未启用、服务未运行或请求失败时返回错误 JSON 和非零退出码。也可以由本地程序直接启动这个子进程，不需要 shell。

桥接读取同一配置的所有者凭据，向既有私有 IPC 请求**仅搜索、30 秒、单次使用**的授权，再调用 `POST http://127.0.0.1:<port>/api/agent/search`，`Content-Type: application/json`、`Authorization: Bearer <单次授权>`。控制密钥不发给 HTTP，票据不放在命令行、响应、URL 或日志中。授权不接受浏览器 Origin、Cookie 替代；不能用来写文件、读整篇文档、获取浏览器会话或调用其他管理接口。访客服务不注册该路由；不应反向代理此接口。

## 查询与返回

| 字段 | 行为 |
|---|---|
| `q` | 必填，1–128 个 UTF-16 单位。逐行搜索，默认忽略大小写、按字面值。 |
| `regex`、`whole`、`caseSensitive` | 正则、全字、大小写区分；均默认 false。全字按 Unicode 字母、数字和下划线的边界，与前端搜索一致。零宽匹配不返回。 |
| `rootId`、`directory`、`docId` | 精确根 ID、根内相对目录（含子目录，须同时给 rootId），或稳定文档 ID；绝对路径不被接受。 |
| `section` | `any`（默认）、`heading`、`code`、`body`。轻量分区识别顶层 ATX 标题和反引号/波浪号围栏（含围栏行），不等于完整 AST。其他行视作 body；`heading` 元数据是最近一个顶层 ATX 标题。 |
| `context` | 匹配前、后各最多多少个同行 UTF-16 单位：0–64，默认 0，不返回上下文。 |
| `maxChars`、`cursor` | 单页**整份 JSON**的字符预算，512–32768，默认 12000。按 JSON 序列化后的 UTF-16 单位计数（JS 的 `String.length`）；包括转义、所有字段名、标点、结果、元数据和游标。CLI 末尾用于分隔消息的换行不计入 JSON。实际命中数随匹配长度变化，不再设置命中条数。继续查询须带回 `nextCursor` 和原查询条件，可调整 maxChars。文档 ID 稳定排序，同一文档按源码位置排序。 |

```json
{"version":1,"documents":[{"docId":"<文档ID>","rootId":"notes","path":"Bash/安全.md","hits":[{"line":8,"column":1,"length":8,"match":"set -euo","section":"code","heading":"错误处理","before":"","after":" pipefail"}]}],"returned":1,"scanned":1,"skipped":0,"longLines":0,"partial":false,"reason":null,"nextCursor":null}
```

行号、列号从 **1** 开始；列和长度按 UTF-16 源码计数。结果按文档分组，每次出现的非空匹配都可定位。同一行可命中多次。`match` 最长 96 单位，裁剪时 `matchTruncated:true`，`length` 仍为实际完整长度。超长展示路径有 `pathTruncated:true`，可用 docId 精确过滤。字符预算较小时，首个命中可进一步缩短展示路径、匹配预览并省略可选标题和上下文（有 `pathTruncated`、`matchTruncated`、`detailTruncated` 标记）；实际文档 ID、行、列、匹配长度保持准确。如果连最简定位项也不能放入预算，则报 `400 MAX_CHARS_TOO_SMALL`，增大 maxChars 后重试，不返回无法前进的空页。没有原文全量返回选项。

- `returned` 是本页返回命中数，**不是总数**。`scanned` 为本页处理的可读文档数（含缓存排除的无命中文档）；`skipped` 为因不可读、过大等未处理文档数。`longLines` 为当前查询分区中跳过的超长行数。分页时指标按页计算，不宜简单求和。
- `partial:true` 表示本次不能声明穷尽。结果/数据/扫描预算产生 `reason:responseBudget|scanBudget|rowBudget` 和续页游标；仅有跳过的项时，reason、nextCursor 都可以为 null。分页不是全库快照；继续命中的文档已变化会报 `409 CURSOR_STALE`，请重新搜索。
- 单条请求不超过 8 KiB；成功响应完整 JSON 不超过 maxChars。UTF-8 字节数与字符预算不同，CLI 按 UTF-8 最多 3 倍 UTF-16 单位接收。服务另有独立的每页 512 命中安全上限（rowBudget，仍可续页），不是用户设置，不限制正常短命中达到几十乃至数百条。单文档最多 2 MiB；单页最多检查 512 篇，约 8 MiB 后在下一文档边界分页。超过 16,384 单位的整行跳过并计数（不会在截断处伪造行末命中）。复杂表达式拒绝；实际匹配在工作线程执行，单篇约 1.5 秒上限，查询约 6 秒的软扫描预算。每服务最多 2 个并发 Agent 搜索。
- 常见错误：`400 REGEX/CURSOR/SCOPE/BAD_REQUEST/MAX_CHARS_TOO_SMALL`、`401 AGENT_AUTH`、`403 AGENT_DISABLED/AGENT_LOCAL`、`408 SEARCH_TIMEOUT`、`409 CURSOR_STALE`、`429 SEARCH_BUSY`。缩小根/目录、简化表达式，或使用游标继续。正则按单行 JS Unicode 语义匹配，不支持跨行检索。
