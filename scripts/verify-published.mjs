#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT = path.resolve(__dirname, '..');

const DEFAULT_REPO = 'wwanli097-wq/gx-investment-daily';
const DEFAULT_SITE_URL = 'https://wwanli097-wq.github.io/gx-investment-daily';
const DEFAULT_TIMEOUT_MINUTES = 8;
const DEFAULT_INTERVAL_SECONDS = 15;

function parseArgs(argv) {
  const args = {
    sha: null,
    date: null,
    once: false,
    timeoutMinutes: DEFAULT_TIMEOUT_MINUTES,
    intervalSeconds: DEFAULT_INTERVAL_SECONDS,
    repo: DEFAULT_REPO,
    siteUrl: DEFAULT_SITE_URL,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--sha') {
      args.sha = argv[++i] ?? null;
    } else if (token.startsWith('--sha=')) {
      args.sha = token.slice('--sha='.length);
    } else if (token === '--date') {
      args.date = argv[++i] ?? null;
    } else if (token.startsWith('--date=')) {
      args.date = token.slice('--date='.length);
    } else if (token === '--once') {
      args.once = true;
    } else if (token === '--timeout-minutes') {
      args.timeoutMinutes = Number(argv[++i]);
    } else if (token.startsWith('--timeout-minutes=')) {
      args.timeoutMinutes = Number(token.slice('--timeout-minutes='.length));
    } else if (token === '--interval-seconds') {
      args.intervalSeconds = Number(argv[++i]);
    } else if (token.startsWith('--interval-seconds=')) {
      args.intervalSeconds = Number(token.slice('--interval-seconds='.length));
    } else if (token === '--repo') {
      args.repo = argv[++i] ?? DEFAULT_REPO;
    } else if (token.startsWith('--repo=')) {
      args.repo = token.slice('--repo='.length);
    } else if (token === '--site-url') {
      args.siteUrl = argv[++i] ?? DEFAULT_SITE_URL;
    } else if (token.startsWith('--site-url=')) {
      args.siteUrl = token.slice('--site-url='.length);
    } else if (token === '--help' || token === '-h') {
      console.log(
        'Usage: node scripts/verify-published.mjs [--sha <SHA>] [--date YYYY-MM-DD] [--once] [--timeout-minutes N] [--interval-seconds N]'
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
  }

  if (!Number.isFinite(args.timeoutMinutes) || args.timeoutMinutes <= 0) {
    throw new Error(`Invalid --timeout-minutes: ${args.timeoutMinutes}`);
  }
  if (!Number.isFinite(args.intervalSeconds) || args.intervalSeconds <= 0) {
    throw new Error(`Invalid --interval-seconds: ${args.intervalSeconds}`);
  }
  return args;
}

function resolveDefaults(args) {
  let sha = args.sha;
  if (!sha) {
    sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: DEFAULT_ROOT, encoding: 'utf8' }).trim();
  }
  let date = args.date;
  if (!date) {
    const latest = JSON.parse(fs.readFileSync(path.join(DEFAULT_ROOT, 'reports/latest.json'), 'utf8'));
    date = latest.date;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error(`Invalid --date "${date}" (must be YYYY-MM-DD)`);
  }
  return { ...args, sha, date, siteUrl: args.siteUrl.replace(/\/$/, '') };
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getConsecutiveDatesDesc(latestDate, count = 5) {
  const baseMs = Date.parse(`${latestDate}T00:00:00Z`);
  return Array.from({ length: count }, (_, idx) =>
    new Date(baseMs - idx * 86400000).toISOString().slice(0, 10)
  );
}

function isPagesRun(run) {
  const pathStr = String(run.path || '').toLowerCase();
  const nameStr = String(run.name || '').toLowerCase();
  return (
    pathStr.includes('pages-build-deployment') ||
    nameStr.includes('pages build and deployment') ||
    nameStr.includes('pages-build-deployment')
  );
}

function isVerifyRun(run) {
  const pathStr = String(run.path || '').toLowerCase();
  const nameStr = String(run.name || '').toLowerCase();
  return pathStr.includes('verify-pages.yml') || nameStr.includes('verify');
}

function pickLatestRun(runs) {
  if (!runs.length) return null;
  return runs.slice().sort((a, b) => {
    const timeDiff = Date.parse(b.created_at || 0) - Date.parse(a.created_at || 0);
    if (timeDiff !== 0) return timeDiff;
    return (b.id || 0) - (a.id || 0);
  })[0];
}

function fetchActionsViaGh(endpoint) {
  const ghOut = execFileSync('gh', ['api', endpoint], {
    cwd: DEFAULT_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return JSON.parse(ghOut);
}

async function fetchActionsPayload(repo, sha) {
  const endpoint = `repos/${repo}/actions/runs?head_sha=${encodeURIComponent(sha)}&per_page=30`;
  const url = `https://api.github.com/${endpoint}`;
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'news-brief-verify-published',
  };
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  let fetchError = null;
  try {
    const res = await fetch(url, { headers, cache: 'no-store' });
    if (res.ok) {
      return res.json();
    }
    const bodyText = await res.text();
    fetchError = new Error(`GitHub Actions API HTTP ${res.status}: ${bodyText}`);
  } catch (err) {
    fetchError = new Error(`GitHub Actions API request failed: ${err.message}`);
  }

  try {
    return fetchActionsViaGh(endpoint);
  } catch {
    throw fetchError;
  }
}

async function fetchActionsStatus(repo, sha) {
  const payload = await fetchActionsPayload(repo, sha);
  const runs = Array.isArray(payload.workflow_runs) ? payload.workflow_runs : [];

  const pagesRun = pickLatestRun(runs.filter(isPagesRun));
  const verifyRun = pickLatestRun(runs.filter(isVerifyRun));

  const issues = [];
  let hardFailure = null;

  for (const [label, run] of [
    ['Pages build/deploy', pagesRun],
    ['Verify workflow', verifyRun],
  ]) {
    if (!run) {
      issues.push(`${label} run not yet visible for SHA ${sha.slice(0, 7)}`);
      continue;
    }
    if (run.status !== 'completed') {
      issues.push(`${label} (${run.name}) is ${run.status}`);
      continue;
    }
    if (run.conclusion !== 'success') {
      const msg = `${label} (${run.name} #${run.id}) concluded with "${run.conclusion}" (${run.html_url})`;
      issues.push(msg);
      hardFailure = hardFailure ? `${hardFailure}; ${msg}` : msg;
    }
  }

  return {
    ok: issues.length === 0,
    hardFailure,
    issues,
    pagesRun,
    verifyRun,
    totalRuns: runs.length,
  };
}

async function fetchLiveText(baseUrl, targetPath) {
  const sep = targetPath.includes('?') ? '&' : '?';
  const url = `${baseUrl}${targetPath}${sep}verify=${Date.now()}`;
  const res = await fetch(url, { cache: 'no-store', redirect: 'follow' });
  if (res.status !== 200) {
    throw new Error(`${targetPath} returned HTTP ${res.status}`);
  }
  return { status: res.status, text: await res.text(), url: res.url };
}

async function verifyLiveSite(siteUrl, expectedDate) {
  const home = await fetchLiveText(siteUrl, '/');
  if (!home.text.includes('新闻速报') || !home.text.includes('GX Investment')) {
    throw new Error('Homepage missing expected title "新闻速报" or brand "GX Investment"');
  }

  const latestRes = await fetchLiveText(siteUrl, '/reports/latest.json');
  const latest = JSON.parse(latestRes.text);
  if (latest.date !== expectedDate) {
    throw new Error(`Live latest.json date "${latest.date}" != expected "${expectedDate}"`);
  }
  if (!Array.isArray(latest.policies) || latest.policies.length !== 5) {
    throw new Error(`Live latest.json must have 5 policies (got ${latest.policies?.length})`);
  }

  const dailyRes = await fetchLiveText(siteUrl, `/reports/${expectedDate}.json`);
  const daily = JSON.parse(dailyRes.text);
  if (JSON.stringify(latest) !== JSON.stringify(daily)) {
    throw new Error(`Live latest.json and /reports/${expectedDate}.json differ`);
  }

  const historyRes = await fetchLiveText(siteUrl, '/reports/history.json');
  const history = JSON.parse(historyRes.text);
  if (!Array.isArray(history) || history.length !== 5) {
    throw new Error(`Live history.json must have 5 entries (got ${history?.length})`);
  }
  const expectedDates = getConsecutiveDatesDesc(expectedDate, 5);
  const actualDates = history.map((item) => item?.date);
  if (JSON.stringify(actualDates) !== JSON.stringify(expectedDates)) {
    throw new Error(`Live history.json dates [${actualDates.join(', ')}] != expected [${expectedDates.join(', ')}]`);
  }

  const archives = [];
  for (const item of history) {
    const res = await fetchLiveText(siteUrl, `/reports/${item.date}.json`);
    const data = JSON.parse(res.text);
    if (data.date !== item.date || data.label !== item.label || !Array.isArray(data.policies) || data.policies.length !== 5) {
      throw new Error(`Live archive /reports/${item.date}.json mismatch`);
    }
    archives.push({ date: item.date, status: res.status, policies: data.policies.length });
  }

  return {
    homeStatus: home.status,
    latestStatus: latestRes.status,
    dailyStatus: dailyRes.status,
    historyStatus: historyRes.status,
    latestDate: latest.date,
    policyCount: latest.policies.length,
    archives,
  };
}

async function runSingleCheck(opts) {
  let actions;
  try {
    actions = await fetchActionsStatus(opts.repo, opts.sha);
  } catch (err) {
    actions = {
      ok: false,
      hardFailure: null,
      issues: [err.message],
      pagesRun: null,
      verifyRun: null,
      totalRuns: 0,
    };
  }
  let live = null;
  let liveError = null;
  try {
    live = await verifyLiveSite(opts.siteUrl, opts.date);
  } catch (err) {
    liveError = err.message;
  }

  return { actions, live, liveError };
}

async function main() {
  const opts = resolveDefaults(parseArgs(process.argv.slice(2)));
  const deadline = Date.now() + opts.timeoutMinutes * 60 * 1000;
  let attempt = 0;

  while (true) {
    attempt += 1;
    const { actions, live, liveError } = await runSingleCheck(opts);

    if (actions.ok && live && !liveError) {
      console.log('=== Published Verification PASSED ===');
      console.log(`Repo: ${opts.repo}`);
      console.log(`Commit SHA: ${opts.sha}`);
      console.log(`Expected Date: ${opts.date}`);
      console.log(`Site URL: ${opts.siteUrl}/`);
      console.log(
        `Actions: ${actions.pagesRun.name} (#${actions.pagesRun.id}) = ${actions.pagesRun.conclusion}; ` +
          `${actions.verifyRun.name} (#${actions.verifyRun.id}) = ${actions.verifyRun.conclusion}`
      );
      console.log(`Homepage (/): HTTP ${live.homeStatus} (contains "新闻速报" & "GX Investment")`);
      console.log(`latest.json: HTTP ${live.latestStatus} (date=${live.latestDate}, policies=${live.policyCount})`);
      console.log(`Daily archive (/reports/${opts.date}.json): HTTP ${live.dailyStatus} (exact match)`);
      console.log(`history.json: HTTP ${live.historyStatus} (5 consecutive descending dates)`);
      for (const item of live.archives) {
        console.log(`  - /reports/${item.date}.json: HTTP ${item.status} (${item.policies} policies)`);
      }
      process.exit(0);
    }

    const statusNotes = [
      ...actions.issues.map((m) => `Actions: ${m}`),
      ...(liveError ? [`Live HTTPS: ${liveError}`] : []),
    ];
    console.log(`[Attempt ${attempt}] Waiting... ${statusNotes.join(' | ')}`);

    if (opts.once) {
      console.error(`Verification failed (--once): ${statusNotes.join(' | ')}`);
      process.exit(1);
    }

    if (actions.hardFailure) {
      console.error(`Verification failed due to failed GitHub Actions run: ${actions.hardFailure}`);
      process.exit(1);
    }

    if (Date.now() >= deadline) {
      console.error(`Verification timed out after ${opts.timeoutMinutes} minute(s): ${statusNotes.join(' | ')}`);
      process.exit(1);
    }

    await wait(opts.intervalSeconds * 1000);
  }
}

main().catch((err) => {
  console.error(`Verification error: ${err.message}`);
  process.exit(1);
});
