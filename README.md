# GX Investment 全球政策与投资影响日报

这是一个纯静态、可免费托管的日报网站。日报由云端定时任务生成，生成后写入最新数据、按日期归档，并同步到 GitHub Pages。

## 页面

- `index.html`：固定分享首页，展示最新日报和最近 5 日
- `history.html`：历史记录列表
- `report.html?date=YYYY-MM-DD`：单日详情页
- `reports/latest.json`：当前最新日报数据
- `reports/history.json`：最近 5 日索引
- `reports/YYYY-MM-DD.json`：按日期保存的日报正文

## GitHub Pages 发布

仓库固定为 `wwanli097-wq/gx-investment-daily` 的 `main` 分支，公开链接固定为：

https://wwanli097-wq.github.io/gx-investment-daily/

日报由当前 ChatGPT 云端任务在北京时间每天 09:30 准时启动，使用订阅内模型、联网研究和云端 GitHub 授权连接，不调用外部付费 OpenAI API，不依赖个人电脑在线、本地文件或桌面 heartbeat。每次启动后先研究全球官方政策，再更新最新文件、日期归档和最近 5 日历史索引，随后提交到 GitHub `main`，等待 Pages 构建，并由 GitHub Actions 云端 runner 对固定公开链接执行真实 HTTPS 验证。研究至少筛选 5 条独立政策；政策不足时如实说明，不编造。09:30 是启动时间，不是日报完成时间。

如果某次任务无法完成 GitHub 发布，任务必须明确报告“已生成但未发布”，不能把本地生成误报成网页已更新。
