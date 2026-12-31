# Codex Luma · 原生用量插件 0.2.2

面向 Windows Codex 桌面端的社区本地插件。无需安装托盘版即可使用用量总览与会话面板，不修改 Codex 原生界面，不需要额外 API 密钥。

## 安装与更新

1. 将完整仓库克隆或解压到 Windows 用户目录下（例如 `%USERPROFILE%\codex-luma`），保留 `native-plugin/codex-luma` 目录结构。
2. 在 PowerShell 中进入仓库的 `native-plugin` 目录，运行 `powershell -NoProfile -File .\install.ps1 -Add`。如不使用 `-Add`，在 Codex 的插件页选择 Luma 本地插件来源并手动安装。
3. 完全退出 Codex（包括托盘中的 Codex），重新打开。在侧栏选择 **Luma · 用量总览**，在会话侧边栏选择 **Luma · 会话面板**。也可向 Codex 询问额度或打开面板。
4. 更新时重新执行步骤 2、3；不要直接编辑 Codex 自己的缓存。

需要 Windows Microsoft Store 版 Codex 与 Node.js 22.13+（也可使用客户端自带的 Node）。0.2.2 在 Windows Codex 26.1218 实际验证总览、会话侧栏和托盘共存；不同客户端版本可能存在兼容性差异。插件详情页原生设置入口仍依赖客户端支持，插件总览中的设置页可独立使用。

## 隐私与可选主题

公开版**不附带私人壁纸、头像、横幅、账户历史或本机配置**；默认使用中性月亮图案。用户可显式用 `-LumaDir` 指定含有自有授权素材 `default.png` 或 `dragon.png` 的目录，生成仅本机使用的横幅和头像。插件自身不设置桌面壁纸。如需换肤与输入框统计条，另行安装仓库根目录的托盘增强模块。

插件只使用本机用量数据，托盘运行时优先复用共享统计库；未运行时增量维护同一数据库。API 费用与 Token 余额均为估算参考，不是账单或额外额度。参见 [完整功能与数据范围](codex-luma/README.md)。

## 测试与卸载

- `node --test tests/*.test.mjs`（PowerShell 也可用 `node --test tests`）运行独立的合成数据测试。
- `powershell -NoProfile -File .\uninstall.ps1 -Remove` 卸载插件并取消登记；默认保留统计数据库、源码、设置和托盘版数据。完全退出并重启 Codex。

MIT，保留 [agy-powertools](https://github.com/WhiteBr1ck/agy-powertools) 的许可及原有授权说明。非 OpenAI 官方产品。
