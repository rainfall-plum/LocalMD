---
name: localmd
description: 在 LocalMD 仓库中配置、运行、排查或修改 Windows 本地 Markdown 编辑器；适用于文库模板、原件保存、编辑租约、历史、离线渲染和局域网只读阅读。
---

# 接手 LocalMD

LocalMD 管理磁盘上的 Markdown，不以浏览器或 SQLite 中的副本替代原件。Node.js/TypeScript 提供索引、监听、保存与恢复；React 工作区在 `web/`；Vditor 的 DOM、选区和弹层位于独立 iframe，见 `editor/`。查后端从 `src/` 开始，回归入口看 `package.json` 和 `tests/`。

## 运行与改配置

- 在仓库根目录操作。首次在 Windows x64 运行 `setup.bat`，按 [README](../../../README.md) 检查 Node 24.x、Java 和图表依赖；安装阶段可下载，日常运行不应依赖网络。
- `start.bat` 打开应用；用脚本打开的地址进入本机编辑页。用 `status.bat` 查看状态，`stop.bat` 正常停服，源码更新后用 `restart.bat -Build`。不要误杀占用端口的其他进程。[运维说明](../../../docs/OPERATIONS.md) 列出独立配置、清构建和日志轮转。
- 在用户授权的情况下修改实际 `localmd.yaml` 的 `roots`，设置唯一 `id`、绝对本地路径和 `access: edit` 或 `read`。重启后生效。不要修改已有根 ID 来“修复”历史；文档根、状态库和图片库不可互相包含。
- 新笔记可以在已配置的可编辑目录中创建 UTF-8 的 `.md` 文件；监听器自动收录，Ctrl+K 按名称或路径找到它。模板源在 `templates/zh-CN/`，首次初始化复制到 `notes/文档模板/`；已有工作区可执行 `node scripts/init.mjs --templates` 补齐缺项。把需要的模板**复制并改名**到文档根，再在界面中编辑副本。
- Ctrl+Shift+F 查找已保存正文。左下角“文库”提供启动偏好、模板、回收站和存储检查。右键文档操作文件，同根移动后核对相对链接。目录图钉只固定显示顺序。恢复时确认作用范围。
- Ctrl+S 写回原件；“草稿已保存”只代表可恢复。遇到其他标签占用、外部修改或只读文件，使用接管／比较／恢复界面，不绕过租约或直接覆盖文件。不了解格式是否能无损往返时使用分屏源码模式。

## 界面改动与验收

- 工作区（右键菜单、侧栏、设置）在 `web/`；折叠列表按钮及文档中的展开三角在 `editor/`，两者不能混为一个控件。保留键盘路径、实际点击区域、内容与原件格式。
- 设置包含偏好和只读配置两页，桌面共用宽高，窄屏按内容和视口适配，长内容只在弹窗内部滚动。针对设置跑 `npm run test:settings`、`npm run test:settings:desktop`；窗口尺寸、鼠标和键盘都要实际验证。

## 共享、测试与诊断

- 本机编辑服务与局域网访客服务独立。打开 LAN 服务不等于公开文件。通过本机菜单开放明确的文件；目录范围由独立的共享名单决定。不要扩大开放范围、绑定公网或把访问票据粘贴到报告。[局域网说明](../../../docs/LAN_ACCESS.md) 给出格式与撤销规则。
- 先 `npm run check` 和 `npm run build`，再 `npm test`；变更界面后，浏览器测试使用构建后的资源，不是源文件。按范围跑 `npm run test:browser`、`test:links`、`test:undo`、`test:lan` 或 `test:stress`（后四者也通过 `npm run`）。从用户实际使用的页面／脚本复验，区分已实测和未验证。
- 测试使用临时文档根、独立 `LOCALMD_CONFIG`、状态库、图片库和随机回环端口。不要用真实 `notes`、草稿或共享名单生成夹具；不要把笔记、登录票据、真实配置、运行数据库或日志提交到 Git。
- 页面没变化先核对运行实例、配置与构建；找不到文件先看根目录、扩展名和排除规则；只读先区分访问策略、编辑租约、格式和冲突状态；图表不显示再查本机 Java、JAR 与日志。不要为通过测试关闭访问检查或清空恢复数据。

查产品边界和保存契约看 [DESIGN](../../../DESIGN.md)；接手前读 [开发状态](../../../docs/DEVELOPMENT_STATUS.md)、[变更记录](../../../docs/CHANGELOG.md) 和 [实测报告](../../../docs/TEST_REPORT.md)。
