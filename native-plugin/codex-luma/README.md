# Codex Luma · Codex 本地插件

在 Codex 桌面版里查看本机额度和用量。界面和统计口径参考 [agy-powertools](https://github.com/WhiteBr1ck/agy-powertools)，数据层沿用 Codex Luma（托盘版）的统计代码。

## 在 Codex 里的入口

| 入口 | 用途 |
| --- | --- |
| 左侧栏「Luma · 用量总览」 | 全屏总览：额度双环与自定义横幅、请求 / Token / 参考费用 / 周额度估算卡片、每周额度走势、模型与项目分布、用量热力图、模型时间线、请求记录、周期记录、价格表、设置 |
| 会话侧边面板「Luma · 会话面板」 | 5 小时与每周额度、7 天匀速刻度、最近会话的上下文占用和缓存命中、今日用量，按设置的间隔自动刷新 |
| 插件详情页的设置 | 币种与汇率、数字单位、计价档位、默认范围、刷新间隔、横幅、项目名 |
| 对话里问额度 | 模型调用 `luma_quota` 返回文字报告；说“打开Luma面板”会在对话里显示总览卡片 |

## 读写范围

- 只读：`~/.codex/sessions` 与 `archived_sessions` 下 rollout 文件里的 `token_count` 和 `rate_limits` 行、`state_5.sqlite`（线程索引）、`thread_history_1.sqlite`（回合时长与回复字数）、`config.toml` 的 `service_tier`。不读取对话正文，不读取登录令牌。
- 统计库：与托盘版共用 `%LOCALAPPDATA%\LumaSkin\stats\analytics.sqlite`。托盘版在运行时（`status.json` 45 秒内更新且 worker 进程存在），插件只读这个库和 `status.json` 里的额度，不扫描日志、不写库、不启动 app-server；托盘版不在时，插件自己增量维护同一个库。
- 只写：`%LOCALAPPDATA%\LumaSkin\plugin`（`settings.json`、`server.log`），以及托盘版不在时的共用统计库。
- 网络：插件不联网。只有托盘版不在、额度读数又超过 5 分钟时，才最多每 3 分钟启动一次本机 `codex.exe app-server` 读取额度。
- 界面：MCP App 运行在 Codex 的沙箱 iframe 里，所有节点用 DOM API 创建，没有远程脚本或资源。

## 与托盘版的关系

壁纸、输入框统计条要改 Codex 自己的界面。Codex 的插件接口没有这种能力，所以这两项仍由托盘版 `CodexLuma.exe` 通过本机调试端口完成。插件不改 Codex 界面，可以和托盘版同时运行，也可以单独使用（相当于托盘版“独立模式”的统计窗口搬进了 Codex）。

## 数字口径

- 额度：取最新的 `rate_limits` 读数，5 分钟内算新鲜。
- 估算：周期起点、中途恢复、10 分钟内的延迟扣减、其他来源的下降分段、7 天匀速参考，沿用Luma 托盘版移植自 agy-powertools 2.20.23 的规则。至少需要 1 个百分点下降和 3 次本机请求。
- 金额：按 `server/lib/pricing.mjs` 里的 OpenAI API 价格折算，只表示同量 Token 走 API 的参考价，不是订阅扣费。
- 请求记录的“压缩”：同一会话输入从 8 万以上骤降到不足原来的 45%；“掉缓存”：5 分钟内命中率从 60% 以上跌到 30% 以下。

## 许可

MIT。额度读取与估算规则来自 agy-powertools 2.20.23（MIT，见 `licenses/`）。
