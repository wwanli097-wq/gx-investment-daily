# 新闻速报（GX Investment）

这是一个纯静态、可免费托管的「新闻速报」网站，聚焦全球能源、金融市场与跨境资本配置相关的官方政策动态与投资影响分析。内容由 Antigravity 云端自动更新，写入最新数据、按日期归档最近 5 日记录，并发布至 GitHub Pages。

## 页面与数据文件

- `index.html`：固定分享首页，展示最新一期「新闻速报」与最近 5 日入口
- `history.html`：最近 5 日历史记录列表
- `report.html?date=YYYY-MM-DD`：单日详情页
- `reports/latest.json`：当前最新一期新闻速报数据
- `reports/history.json`：最近 5 日连续倒序索引
- `reports/YYYY-MM-DD.json`：按日期保存的最近 5 日正文归档

## GitHub Pages 发布与自动化

- 仓库：`wwanli097-wq/gx-investment-daily`（`main` 分支）
- 固定公开链接：https://wwanli097-wq.github.io/gx-investment-daily/
- 更新频率：每日北京时间 09:00 由 Antigravity 云端自动更新（09:00 为任务启动时间，非完成时间）

### 云端自动化支撑

- `.agents/skills/gx-daily-report/SKILL.md`：云端每日新闻速报研究、生成、校验、发布与验收规范
- `scripts/validate-report.mjs`：提交前本地零依赖校验（`app.js` 语法、JSON Schema、恰好 5 条政策、12 个必填非空字段、`http(s)://` 官方链接、5 日滑动归档与清理检查）
- `scripts/verify-published.mjs`：推送后线上零依赖验收（检查 GitHub Actions Pages build/deploy 与 verify 全部 `success`，并直接通过 HTTPS 校验首页及全部 JSON 归档返回 HTTP 200）
- `.github/workflows/verify-pages.yml`：GitHub Actions 线上发布验证工作流

如某次任务无法完成 GitHub 推送或线上验收，必须明确报告「已生成但未发布」，不得把本地生成误报为网页已更新。
