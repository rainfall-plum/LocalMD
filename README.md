# LocalMD

Windows 上的本地 Markdown 编辑器。Node.js 负责读写已有文档并监听目录，默认浏览器运行隔离的 Vditor。只监听 127.0.0.1。

## 开始使用

当前工作区已经准备好依赖和构建产物。双击 [start.bat](./start.bat)，保留服务窗口。默认浏览器会打开最新的文档。第一次使用可以直接修改 [欢迎使用.md](./notes/欢迎使用.md)，按 **Ctrl+S** 写回原文件。

把已有文档或整个文件夹放进项目里的 **notes** 目录，左侧的目录树和最近修改会自动更新。新文件沿用磁盘修改时间，拖进来的旧文件可能排在下方。按 Ctrl+K 可按文件名或路径搜索。

侧栏可收起，也可拖动右边缘调整宽度。左下角「设置」可选浅色、深色或跟随系统，并调整编辑工具栏。右上角「更多」提供阅读模式、全宽显示、文档大纲、文档图片和快捷键说明。编辑时双击图片进入预览，阅读时单击即可。主题和界面偏好保存在同一浏览器中，不会写进 Markdown 或 YAML。

需要更换目录时，双击 [stop.bat](./stop.bat)，用记事本编辑 [localmd.yaml](./localmd.yaml)，再运行 start.bat。下面这段可替换配置中的 roots，保留其他字段。单引号里的反斜杠不用转义。

```yaml
roots:
  - id: notes
    path: 'D:\我的笔记'
    access: edit
  - id: reference
    path: 'E:\参考资料'
    access: read
```

- id 要唯一，避免随意改动。历史和草稿关联根目录身份、id 和相对路径。移动或重命名后不会自动转移历史。目录必须互不包含，图片库和状态库也要放在文档根以外。
- 只使用本机普通目录和文件。应用拒绝目录联接、符号链接、硬链接等路径。未对网络驱动器和云同步占位文件做兼容保证。
- 初始设置只通过 Ctrl+S 或保存按钮改动原件。将 save 下的 mode 设为 auto 可在停笔 3 秒后自动写入。两种模式都保存独立草稿。看到“草稿已保存”只表示可以恢复编辑内容。
- ui.mode 可选 wysiwyg、ir、sv。进入文档后也可点击工具栏切换。富文本转换可能改变源码，出现提示时可切换分屏直接编辑原文。跨模式不保留撤销栈。已支持的带语言代码块及常见行内/块级公式可离线显示，不能排版的公式保留源码，非 PlantUML 的扩展图表未启用。
- 重复运行启动脚本会请求原实例再打开一个页面。直接复制地址给其他浏览器不会带上启动票据。只有一个标签可以编辑同一文档，其他标签可查看或接管。浏览器窗口关闭后服务仍运行，用 stop.bat 或服务窗口的 Ctrl+C 停止。

## 文件和恢复

| 内容 | 默认位置或规则 |
| --- | --- |
| 正文 | 原路径。应用不创建、重命名、删除或移动用户 Markdown |
| 草稿与版本索引 | %LOCALAPPDATA%\LocalMD\state.sqlite，使用 SQLite WAL |
| 原件历史 | %LOCALAPPDATA%\LocalMD\objects，按 SHA-256 去重 |
| 图片 | 项目下 .localmd\images，按内容去重。迁移项目时需一并复制 |
| 图表 | vendor\plantuml\plantuml.jar 与本地 Java，缓存位于状态目录 cache |
| 实际配置 | localmd.yaml。示例值和注释见 [localmd.example.yaml](./localmd.example.yaml) |

未修改时外部编辑会自动刷新。双方都有修改时先看差异，再采用磁盘版本、保留编辑内容或手动合并。合并期间磁盘再变时，先点「已核对最新磁盘版」，合并稿不会被清空。恢复历史会再次备份当前原件，并按原版本字节恢复 UTF-8 BOM 和换行。保存前先完成集中备份和事务记录，再用同目录临时文件通过 Windows File.Replace 替换原件。备份失败会阻止写入。历史记录 LocalMD 有效写入前的内容及能核对的冲突版本，无法记录所有外部中间版本。

原件被移走后不会自动重建。先复制尚未提交的文本，再用资源管理器恢复到原路径。若出现未决保存，停止继续写入，保留同目录 .localmd-*.tmp 和 .bak 以及整个状态目录，重启后程序会复核。如果仍为只读，请先把有关文件复制到其他目录，分别检查内容再决定如何恢复。备份状态库前先停止服务。异盘备份请同时包含原件、图片库和状态库。

图片可通过粘贴、拖入编辑区或工具栏添加。读取旧文档图片时按需归档，不批量修改原文。右上角「更多 → 文档图片」可检查和迁移常见内联、引用式图片，预览变更后再保存。跨盘使用 LocalMD 专用引用，其他编辑器可能无法展示，建议选择同盘图片库。历史保存 Markdown 字节，尚未迁移的原路径图片发生变化时，旧版文档可能显示新图。集中库不会自动清空。

## 在新工作区准备

Windows x64，使用 Node.js 24.11 或更新的 24.x、npm、Windows PowerShell、Chrome 或 Edge。离线图表建议 Java 17，检查 JAVA_HOME 指向 JDK 根目录。需要特殊布局时可在 plantuml.dot 中指定已安装的 Graphviz。首次运行 [setup.bat](./setup.bat) 联网下载锁定 npm 依赖和通过 SHA-256 校验的 PlantUML，构建应用、检查图表并生成缺失的配置。不会覆盖已有 localmd.yaml。系统运行时由本机提供。日常启动无下载步骤。

```powershell
.\setup.ps1
.\start.ps1
# 另一个终端中停止
.\stop.ps1
```

启动失败请查看窗口提示。端口占用可修改 server.port。没有图表时检查 Java、jar、dot 配置以及原始围栏语言 plantuml 或 puml。禁止远程资源、预处理指令和外部引用，每块一张图。仅支持白名单图片类型与本地图表，不加载 Vditor 的其他在线插件。当前 Node 版本可能显示 SQLite 实验性提示。

## 开发与测试

- npm run check 检查 TypeScript。npm run build 构建 dist/server 和 dist/web，并校验 Vditor 离线补丁。
- npm test 运行 Windows 文件与服务测试。需先构建，因为集成测试使用真实静态资源和 CSP 摘要。
- npm run test:browser 使用本机 Chrome 进行无头浏览器验证。如需 Edge，先执行 `$env:BROWSER_CHANNEL='msedge'`。
- npm run verify 依次执行上述步骤，使用临时测试目录和回环端口 19672、19673。无须联网下载浏览器。
- [DESIGN.md](./DESIGN.md) 记录目标规格。当前采用单进程 SQLite 和串行写入队列，图表超时用 Windows 进程树终止。大于默认 8 MiB 的文件只显示受限内容，非 UTF-8 或混合换行文件只读。文件锁只约束本应用，外部程序仍可改写原件。

本轮验收见 [测试报告](./docs/TEST_REPORT.md)、[变更记录](./docs/CHANGELOG.md) 与 [开发状态](./docs/DEVELOPMENT_STATUS.md)。Windows 批量验证可在开发环境运行 `node tests/windows-workload.mjs`，只创建临时文档。日常用户无需运行测试。