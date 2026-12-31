# Codex Luma

在 Codex 内直接看懂额度、用量、上下文和缓存；按需开启桌面主题增强。

Codex Luma 是面向 Windows Codex 桌面端的非官方社区辅助工具。现在包含两个可独立安装的模块：原生用量分析插件和可选托盘主题增强。它不替代 Codex，不增加账户可用额度。

## 原生插件（推荐）

[**Luma Native Plugin 0.2.2：安装及功能说明**](native-plugin/README.md)

- Codex 左侧栏原生用量总览与会话侧边面板，不依赖桌面调试端口。
- 五小时／每周额度、用量节奏和估算、Token 与缓存、模型及项目分布、热力图、请求记录、API 参考费用。
- 在对话里通过本地 MCP 查询额度，支持本地设置；读取本机统计数据，不上传会话内容。
- 与可选托盘版共享统计库，托盘运行时避免重复扫描与写库；插件可独立使用。
- 自带中性月亮图案，不附带私人壁纸与真实账户数据。壁纸和输入框统计条由以下托盘模块提供。

## 可选托盘主题模块（原有版本）

## 截图

![主题管理页：内置月下藤主题与实时预览](docs/screenshots/theme.png)

截图来自公开版实际运行的主题管理页，展示内置壁纸与可调参数；中心区域为工具自带的模拟预览，不包含个人壁纸、对话或账号数据。

## 功能

- **主题与壁纸**：本地图片、视频壁纸、自定义前景与遮罩，收藏主题，窗口重新加载时恢复已选主题，也可一键恢复原生界面。
- **额度监控**：显示五小时及每周使用窗口、重置时间、用量历史；优先从本机 Codex 会话记录读取 rate_limits，数据过旧时由本地 App Server 查询。
- **用量估算**：根据实际 Token 与额度变化推算剩余可用 Token、消耗速度和每周使用节奏，处理周期重置、延迟扣减和部分外部用量。
- **成本参考**：将本机 Token 按维护的 API 价格表换算为等价成本。它不是订阅账单，也不是精确的服务器配额。
- **独立模式**：无需为 Codex 开启调试端口即可使用托盘统计；此模式不提供换肤与输入框注入。

## 环境与运行

目前面向 Windows、Microsoft Store 版 OpenAI.Codex、Node.js 24.2+ 和 Windows .NET Framework 4.x C# 编译器。请先正常安装并登录 Codex。项目无内置账号与订阅。

源码构建：在项目目录运行 `powershell -NoProfile -File .\build.ps1`。构建生成 `CodexLuma.exe` 和本机 `node.path`，不需要全局安装 npm 包。之后运行 `Codex.cmd` 或 `CodexLuma.exe --open`。托盘菜单可切换独立模式，打开主题管理页或恢复原生界面。若 Codex 正由普通入口运行，换肤模式会在检查本地回合空闲后询问是否正常重启；不要在正在执行任务时强制切换。

`Start.cmd` 打开本地主题管理页，`Restore.cmd` 恢复原生界面。主题管理页支持导入自有授权素材；公开版内仅提供新生成的中性默认主题。

## 隐私与安全边界

- 本地状态保存在 `%LOCALAPPDATA%\LumaSkin`；统计读取本机 Codex 会话及用量记录，保存统计数据库、窗口状态和日志。程序不需要用户提供 API 密钥。
- 本机账户读数可能来自其他设备，Token 估算存在误差；尤其是换账号、跨设备共享额度、延迟统计和定价变化。没有足够样本时会显示低置信度或缺少估计。
- 换肤依赖 Codex 桌面端本机调试接口，监听 127.0.0.1，但同一电脑上的其他程序也可能访问。对调试端口有安全顾虑时使用独立模式。桌面内部接口、DOM 和数据库结构变化可能导致兼容性问题。
- 主题服务器绑定 loopback，采用随机端口与请求校验。请勿将它或调试端口公开到网络。
- 公开版不包含私人壁纸、真实账户历史、凭据、个人配置、本机 Node 路径或备份；原私用版中临时 Skydive 促销试用查询已从公开版移除（不再读取认证文件或直接调用该接口）。基础 Codex 用量监控保留。
- 本项目不是 OpenAI 官方产品，与 OpenAI 无隶属或认可关系。

## 测试

`node --test stats/test/estimate.test.mjs stats/test/pricing.test.mjs` 运行纯逻辑回归测试。已在 Windows x64、Node.js 26.13.1 环境运行原版 `build.ps1`，成功构建托盘程序（.NET Framework C# 编译器）；14 项逻辑测试及 17 个 JavaScript 模块语法检查通过。已用隔离状态验证托盘与独立统计窗口标题、主题服务的默认主题与收藏接口，并实际打开主题管理页确认预览及内置壁纸切换。尚未在全新登录账号或其他 Windows 设备完成桌面注入的端到端验证；请根据实际 Codex 版本反馈兼容性问题。

## 致谢与第三方授权

- [Codex Dynamic Skin](https://github.com/CCDawn/Codex-Dynamic-Skin)（固定来源提交 31a3727c5890c16c04910600fcd8b0ed5d701a4a）与 [Codex Dream Skin](https://github.com/Fei-Away/Codex-Dream-Skin)：渲染方案，MIT，保留原许可。
- [OpenChatGPTSkin](https://github.com/u2bo/OpenChatGPTSkin)：分层、纯数据主题设计参考，不带其角色素材。
- [Codex Desktop Usage Monitor for Windows](https://github.com/JiaYang-BUAA/Codex-Desktop-Usage-Monitor-Windows)：界面与会话统计方案参考，保留 MIT 说明。
- [agy-powertools 2.20.23](https://github.com/WhiteBr1ck/agy-powertools/releases/tag/v2.20.23)：额度读取、估算、重置和延迟扣减方案参考，MIT。
- 保留 `core/LICENSE` 与 `licenses/` 内现存第三方许可及历史通知。项目自有部分采用 [MIT 许可证](LICENSE)，第三方内容保留各自的许可和版权通知。

## English

Codex Luma is an unofficial Windows desktop companion: a native Codex usage analytics plugin with dashboard, session side panel, quota pacing, token/cache statistics and API-equivalent cost, plus an optional tray-based theme and composer enhancement. The two modules can be installed separately. No account data or personal wallpapers are distributed. Standalone mode does not enable the debug endpoint; in-app theming needs loopback debugging. Estimates are illustrative and compatibility depends on the Codex desktop version.
