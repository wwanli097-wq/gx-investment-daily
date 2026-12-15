---
name: gx-daily-report
description: 每日北京时间 09:00 自动研究全球官方政策、生成 GX Investment「新闻速报」JSON 数据与 5 日滑动归档，提交推送至 wwanli097-wq/gx-investment-daily 的 main 分支，并完成 GitHub Actions 与线上 HTTPS 发布验收。
---

# GX Investment 新闻速报（云端自动化发布规范）

## 1. 固定配置与运行时间

- **固定仓库（唯一权威原仓库）**：`wwanli097-wq/gx-investment-daily`
- **固定本地路径**：`/home/antigravity/wwanli097-wq/gx-investment-daily`
- **固定分支**：`main`（严禁推送到其他分支，严禁任何形式的强推 `git push --force` / `--force-with-lease`）
- **固定公开网站（原链接）**：`https://wwanli097-wq.github.io/gx-investment-daily/`
- **固定启动时间**：每日北京时间（`Asia/Shanghai`，UTC+8）`09:00`（`09:00` 为云端任务启动时间，不是完成时间）
- **目标日期 `$TODAY`**：以执行时北京时间日期为准，格式 `YYYY-MM-DD`（例如 `TZ=Asia/Shanghai date +%F`）。
- **故障接管与仓库自愈规则（强制）**：
  - 若定时触发提示词或挂载信息误引用历史只读仓库 `nao2-bot/news-brief`（或 `/home/antigravity/nao2-bot/news-brief` 不存在/无写权限），不得停机等待人工确认，立即切换并接管至当前具备推送权限的原仓库 `wwanli097-wq/gx-investment-daily`（公开网站 `https://wwanli097-wq.github.io/gx-investment-daily/`）。
  - 若 `/home/antigravity/wwanli097-wq/gx-investment-daily` 尚未克隆到本地，先执行 `gh auth status && gh repo clone wwanli097-wq/gx-investment-daily /home/antigravity/wwanli097-wq/gx-investment-daily` 后再进入工作流。

## 2. 幂等检查与安全边界

在研究和修改任何文件之前，先刷新凭证、同步远端并执行幂等检查：

1. 先运行 `gh auth status`（确保云端代理的 Git 凭证助手与提交作者信息完成同步），再同步远端最新状态：
   `git fetch origin main && git checkout main && git pull --ff-only origin main`
2. 读取 `reports/latest.json` 中的 `date`（记为 `EXISTING_DATE`）：
   - **严禁覆盖更晚日期**：若 `EXISTING_DATE > $TODAY`，立即停止，不得覆盖、回退或强推，如实向用户说明当前线上已存在更晚日期的速报。
   - **同日幂等处理**：若 `EXISTING_DATE == $TODAY`，先运行 `node scripts/verify-published.mjs --sha "$(git rev-parse HEAD)" --date "$TODAY" --once`；若已通过线上验收，则直接汇报当日已发布状态与内容，避免无意义的重复覆盖推送。
3. **绝对禁止强推**：任何时候都不允许使用 `--force`、`--force-with-lease` 或改写远端 `main` 提交历史。

## 3. 全球官方政策研究与筛选标准

聚焦对 GX Investment 业务（能源与电力基础设施、大宗商品与关键矿产、金融市场与利率流动性、跨境资本配置、多资产及另类投资）可能产生实际影响的全球官方政策变化：

1. **时间窗口与原始日期保留**：
   - 优先检索最近 **24 小时**内公开的全球官方政策与监管行动；
   - 若 24 小时内不足 5 条符合标准的独立正式政策，可扩展至最近 **7 天**；
   - **必须保留每条政策的原始官方发布/制发日期**（以及生效日期、当地与北京时间差异等关键时间信息），严禁将历史日期篡改为 `$TODAY`。
2. **官方信源核验**：
   - 新闻媒体与行业资讯仅可作为发现线索，**不可作为最终来源或引用链接**；
   - 每条入选政策必须回溯至官方原文（政府部门、央行、金融/能源监管机构、立法/内阁公告、国际官方组织等）逐项核验，并在 `url` 中提供真实可访问的 `http(s)://` 官方原文链接。
3. **数量与独立性**：
   - 严格收录**恰好 5 条**独立、正式的政策或官方监管/执行事项（`rank` 依次为 `"01"`、`"02"`、`"03"`、`"04"`、`"05"`）；
   - 不得将同一份文件的不同段落拆成多条凑数，严禁编造政策、数据或链接。
4. **事实与分析严格分离**：
   - `status`：明确标注政策当前所处法律/行政状态（如正式决定、已印发实施、拟议规则/征求意见稿、内阁批准多年预算、非约束性合作意向等），**严禁把征求意见稿或拟议规则写成已生效**；
   - `facts`：仅陈述可由官方原文直接核实的客观事实（主体、条款、金额、时间表、表决或适用范围）；
   - `analysis`：基于事实做审慎传导分析，明确不确定的前提条件，不作确定性市场涨跌断言；
   - `impact`：明确对 GX 业务条线的关联、传导路径、短中期观察指标及受益边界；
   - `risk`：明确主要风险点、前提假设与待核实边界（声明研究分析不构成投资建议或收益承诺）。

## 4. 严格 JSON 格式与 5 日滑动归档

严格遵循 `app.js` 消费的数据结构，更新以下文件：

1. **`reports/latest.json` 与 `reports/$TODAY.json`**（两者内容必须逐字节/完全一致）：
   - 顶层必填字段：
     - `date`：`YYYY-MM-DD`（等于 `$TODAY`）
     - `label`：`YYYY年M月D日`（如 `2026年12月10日`）
     - `note`：本期筛选日期口径、状态区分及核验说明（非空字符串）
     - `summary`：今日主线与对 GX 核心影响摘要（非空字符串）
     - `policies`：长度恰好为 `5` 的数组
     - `businessRanking`：非空字符串数组（按对 GX 业务影响排序）
     - `riskNotes`：非空字符串数组（综合风险与待核实事项）
     - `calendar`：非空字符串数组（后续政策与执行观察日程）
   - `policies` 每项必须包含 **12 个必填非空字符串**（外加可选 `extra` 字符串）：
     - `rank`：严格为 `"01"`、`"02"`、`"03"`、`"04"`、`"05"`
     - `title`：政策标题
     - `agency`：发布机构
     - `date`：官方发布/制发及生效日期说明
     - `status`：当前法律/行政状态
     - `direction`：影响方向与审慎定性
     - `source`：官方来源名称
     - `url`：`http://` 或 `https://` 开头的官方原文链接
     - `facts`：政策事实
     - `analysis`：分析判断
     - `impact`：对 GX 的关联
     - `risk`：风险与边界
     - `extra`（可选）：地区、可信度、下一观察节点或补充官方链接
     - **纯文本渲染约束**：`app.js` 直接将 JSON 文本渲染到 HTML 段落，正文字段（如 `facts`、`analysis`、`impact`、`risk`、`summary`）请勿混入原始 Markdown 加粗符号 `**...**`，以免网页端显示星号。
2. **`reports/history.json`（5 日滑动索引）**：
   - 严格包含以 `$TODAY` 为首的最近 **5 个连续自然日**，按日期倒序排列，每项为 `{ "date": "YYYY-MM-DD", "label": "YYYY年M月D日" }`。
3. **清理第 6 日及更早旧归档**：
   - 删除 `reports/` 目录下不在最新 5 日窗口内的 `YYYY-MM-DD.json` 文件，确保 `reports/` 下只保留 `latest.json`、`history.json` 和最近 5 日的 `YYYY-MM-DD.json`。

## 5. 本地校验、单次原子提交与线上验收

优先使用仓库内置的一键原子发布与验收脚本（已完成凭证刷新、本地校验、远端并发检查、单次原子提交、含 `HTTP/1.1` 传输回退的安全重试推送、`HTTP 403` 只读根因诊断、未自动触发时补发 `verify-pages.yml` 及线上 HTTPS 200 全量验收）：

```bash
cp "reports/$TODAY.json" reports/latest.json
node scripts/publish-report.mjs --date "$TODAY" --timeout-minutes 8
```

如需分步执行或排错，等价步骤如下：

1. **提交前本地校验（强制）**：
   ```bash
   node scripts/validate-report.mjs --expected-date "$TODAY"
   ```
   若校验不通过，必须修复并重新运行直至全部通过后才允许提交。

2. **单次原子提交并推送 `main`**：
   将 `reports/latest.json`、`reports/$TODAY.json`、`reports/history.json` 及已删除的第 6 日旧归档文件放入**同一次原子提交**，刷新凭证后推送至 `origin main`（严禁强推）：
   ```bash
   gh auth status
   git fetch origin main
   git add -A reports/
   git commit -m "Publish GX Investment daily report for $TODAY"
   git push origin main
   SHA="$(git rev-parse HEAD)"
   ```
   若遇到瞬时 `HTTP 403` 或网络断连，先重新执行 `gh auth status` 并短暂退避后安全重试（含一次 `-c http.version=HTTP/1.1` 重试，绝不使用 `--force`）；若多次重试后仍返回 `HTTP 403`（且 `git push --dry-run origin main` 返回 0、表明 GitHub 令牌本身具备写权限而仅 `POST git-receive-pack` 被云端沙盒/项目资源策略拦截），不得绕过访问控制，应停止并按第 6 节如实汇报，同时提示用户在项目资源中挂载 `wwanli097-wq/gx-investment-daily`（移除历史只读仓库 `nao2-bot/news-brief`）并为定时任务开启 `main` 分支推送权限/Turbo 预设。

3. **线上发布与 HTTPS 验收（强制）**：
   推送后立即运行线上验收脚本，等待 GitHub Actions（Pages build/deploy 与 verify-pages 工作流）全部 `success`，并直接通过 HTTPS 校验首页及全部 JSON 归档：
   ```bash
   node scripts/verify-published.mjs --sha "$SHA" --date "$TODAY" --timeout-minutes 8
   ```
   若推送超过 2 分钟后 `Verify published GX Investment report` 仍未自动触发，可执行 `gh workflow run verify-pages.yml -R wwanli097-wq/gx-investment-daily --ref main` 手动补触发后继续验收。

## 6. 结果汇报规则

- **仅当 `validate-report.mjs`、`git push origin main` 与 `verify-published.mjs` 全部成功**时，才可标明 **「已发布」**，并按以下格式向用户输出完整当日速报：
  - 一级标题固定为 `# 新闻速报`
  - 注明日期、发布状态（`已发布`）、公开链接 `https://wwanli097-wq.github.io/gx-investment-daily/`、最新提交 SHA 与验收摘要
  - 完整呈现今日摘要、5 条政策（含事实、分析、GX 关联、风险边界与官方原文链接）、影响排序、风险提示与政策日程。
- **若任何推送、Pages 部署或 HTTPS 验收失败**：
  - 必须明确标明 **「已生成但未发布」**（或写明具体失败环节、错误详情与提交状态），**严禁将本地生成或未验证成功的推送误报为网页已更新**。
