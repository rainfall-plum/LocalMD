# 本机会话与浏览器访问边界

- LocalMD 的编辑入口只监听 `127.0.0.1`。服务启动后，可在本机任意浏览器（包括 Chrome、Edge、Firefox、其他配置以及隐私窗口）直接访问 `http://127.0.0.1:17680`（使用实际配置端口），不需要先运行授权脚本。默认启动脚本仍只打开一个浏览器，不需要预先打开全部浏览器。
- 这是**信任本机程序**的访问模式，不是浏览器白名单。能在本机运行的程序可通过下述同源 API 会话交换访问 LocalMD 配置范围内的文档。不要在不可信的本机用户或程序环境中运行；不应将服务端口转发给非本机访问者。局域网访客仍使用独立的只读入口、共享文档范围及访问限制。
- `start.bat` 打开默认浏览器，`start-edge.bat` 或 `start.bat -Browser Edge` 可选择 Edge，`start.bat -Browser Chrome` 可选择 Chrome；已运行服务复用。无窗口启动 `-NoBrowser` 保持原行为。兼容原有 `authorize-browser.bat` 和 `-Browser Manual`：通过 Windows 本机私有控制通道生成 30 秒单次票据，页面立即移除地址 fragment，票据不能重用；不过普通本机浏览器不再需要此过程。
- HTTP 客户端可在实际回环地址发起 `POST /api/session`，请求头 `Origin: http://127.0.0.1:实际端口`、`Content-Type: application/json`，请求体 `{}` 或 `{"ticket":""}`。服务返回随机会话 Cookie 与 CSRF，后续请求携带 Cookie，写请求还需准确 Origin 和返回的 `x-csrf-token`；文件权限、租约、冲突检查仍必须通过。不会把无 Cookie、持伪造 Cookie 或未交换会话的 API 请求视为已认证。Agent 搜索独立按原配置/短时能力令牌控制。
- API 核验真实回环连接、精确 Host 与 Origin；浏览器带 `Sec-Fetch-Site: cross-site` 或 `same-site`（不同源，如另一个端口）时拒绝 API 请求。无 CORS，继续禁止外站嵌入页面。不能把本机程序的可信权限误认为来自互联网网页或局域网访客的权限。
- 新会话在每个浏览器配置中使用独立 HttpOnly、SameSite=Strict、Path=/ 会话 Cookie，服务端生成 SID，不接受调用者自选的 SID。不自动创建永久授权；已有真实启动票据签发的恢复记录继续按原来的作用域、Windows 私有 ACL、仅摘要、最多 64 条和固定 7 天恢复期工作，记录损坏/不可读不能恢复旧 SID。普通同源本机启动可建立全新会话；旧会话不迁移其权限。
- 被动会话探测 `POST /api/session` 带 `{"resumeOnly":true}` 时只检查或恢复现有会话，不创建新 SID、不自动替换 Cookie。服务重启或会话变化时，旧活动页停止自动写入；有未保存文字、未确认草稿或未完成操作时保留当前文字，不能自动重载或重放写操作。无未完成工作时可点击“重新连接”，建立新的会话/CSRF、文档租约及事件实例。清除 Cookie 后可重新打开页面，其他浏览器不受影响。
- `POST /api/session/revoke` 仍需有效会话、准确 Origin 与 CSRF。撤销使旧 SID、CSRF 和当前事件流失效，并撤销对应的持久恢复记录（支持 `all:true`）。它是终止当前会话，不是封禁这台电脑；稍后本机程序可以显式建立新会话。仍应按原规则处理未完成编辑、编辑权与租约。
- 专项测试（先构建）：`node tests/owner-session-resume.browser.mjs`、`node tests/document-links.browser.mjs`。使用隔离合成文库、临时状态、随机回环端口及无头浏览器，不打开现有用户配置。可另外使用 `node tests/local-browser-session.browser.mjs chrome`、`edge` 或 `firefox` 验证独立配置首次访问与旧票据；Chrome 专项还验证无票据会话重启后的干净/未保存页面。
