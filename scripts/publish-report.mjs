#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const DEFAULT_REPO = 'wwanli097-wq/gx-investment-daily';
const DEFAULT_TIMEOUT_MINUTES = 8;
const PUSH_RETRY_DELAYS_MS = [5000, 15000, 30000];

function getShanghaiToday() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function parseArgs(argv) {
  const args = {
    date: null,
    repo: DEFAULT_REPO,
    timeoutMinutes: DEFAULT_TIMEOUT_MINUTES,
    dryRun: false,
    skipVerify: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--date') {
      args.date = argv[++i] ?? null;
    } else if (token.startsWith('--date=')) {
      args.date = token.slice('--date='.length);
    } else if (token === '--repo') {
      args.repo = argv[++i] ?? DEFAULT_REPO;
    } else if (token.startsWith('--repo=')) {
      args.repo = token.slice('--repo='.length);
    } else if (token === '--timeout-minutes') {
      args.timeoutMinutes = Number(argv[++i]);
    } else if (token.startsWith('--timeout-minutes=')) {
      args.timeoutMinutes = Number(token.slice('--timeout-minutes='.length));
    } else if (token === '--dry-run') {
      args.dryRun = true;
    } else if (token === '--skip-verify') {
      args.skipVerify = true;
    } else if (token === '--help' || token === '-h') {
      console.log(
        'Usage: node scripts/publish-report.mjs [--date YYYY-MM-DD] [--timeout-minutes N] [--dry-run] [--skip-verify]'
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
  }

  const date = args.date || getShanghaiToday();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error(`Invalid --date "${date}" (expected YYYY-MM-DD)`);
  }
  if (!Number.isFinite(args.timeoutMinutes) || args.timeoutMinutes <= 0) {
    throw new Error(`Invalid --timeout-minutes: ${args.timeoutMinutes}`);
  }
  return { ...args, date };
}

function runCapture(cmd, cmdArgs, options = {}) {
  return execFileSync(cmd, cmdArgs, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  }).trim();
}

function runInherit(cmd, cmdArgs) {
  const res = spawnSync(cmd, cmdArgs, {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (res.error) throw res.error;
  return res.status ?? 1;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function refreshGhAuth() {
  const res = spawnSync('gh', ['auth', 'status'], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (res.status === 0) {
    console.log('[auth] gh auth status OK');
    return true;
  }
  console.warn(`[auth] gh auth status warning (exit ${res.status}): ${(res.stderr || res.stdout || '').trim()}`);
  return false;
}

function ensureRepoAndBranch(expectedRepo) {
  const branch = runCapture('git', ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch !== 'main') {
    throw new Error(`Expected branch "main", got "${branch}". Refusing to publish from a non-main branch.`);
  }
  const remoteUrl = runCapture('git', ['remote', 'get-url', 'origin']);
  if (!remoteUrl.includes(expectedRepo)) {
    throw new Error(`Remote origin "${remoteUrl}" does not match authoritative repo "${expectedRepo}".`);
  }
}

function ensureLatestSynced(date) {
  const dailyPath = path.join(ROOT, 'reports', `${date}.json`);
  const latestPath = path.join(ROOT, 'reports', 'latest.json');
  if (!fs.existsSync(dailyPath)) {
    throw new Error(`Missing daily report file: reports/${date}.json`);
  }
  if (!fs.existsSync(latestPath)) {
    fs.copyFileSync(dailyPath, latestPath);
    console.log(`[sync] Created reports/latest.json from reports/${date}.json`);
    return;
  }
  const dailyBuf = fs.readFileSync(dailyPath);
  const latestBuf = fs.readFileSync(latestPath);
  if (!dailyBuf.equals(latestBuf)) {
    throw new Error(`reports/latest.json is not byte-identical to reports/${date}.json; sync before publishing.`);
  }
}

function diagnosePushFailure(repo, lastStderr) {
  if (!/403|denied|not allowed/i.test(lastStderr)) {
    return;
  }

  console.error('[diagnose] Inspecting HTTP 403 push failure (read-only checks, no credentials printed)...');
  const dryRun = spawnSync('git', ['push', '--dry-run', 'origin', 'main'], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const dryRunOk = dryRun.status === 0;

  let repoPerms = 'unknown';
  const permRes = spawnSync(
    'gh',
    ['api', `repos/${repo}`, '--jq', '{push: .permissions.push, admin: .permissions.admin}'],
    {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  if (permRes.status === 0 && permRes.stdout) {
    repoPerms = permRes.stdout.trim();
  }

  console.error(`[diagnose] Repo permissions (${repo}): ${repoPerms}`);
  console.error(`[diagnose] git push --dry-run origin main (GET info/refs?service=git-receive-pack): ${dryRunOk ? 'OK (HTTP 200)' : `FAILED (exit ${dryRun.status})`}`);

  if (dryRunOk) {
    console.error(
      [
        '[diagnose] Root cause identified: GitHub token HAS write access (dry-run succeeded),',
        '           but POST /git-receive-pack to refs/heads/main was rejected with HTTP 403 by the cloud sandbox/proxy policy.',
        `[diagnose] Permanent fix in Antigravity Project / Schedule settings:`,
        `           1) Attach "${repo}" to Project Resources (and remove legacy read-only "nao2-bot/news-brief").`,
        '           2) Enable Turbo permission preset or grant git.update on main for the 09:00 CST scheduled task.',
        `           3) Update the 09:00 CST scheduled prompt to reference "${repo}" and "https://wwanli097-wq.github.io/gx-investment-daily/".`,
      ].join('\n')
    );
  }
}

async function pushMainWithRetry(repo) {
  const maxAttempts = PUSH_RETRY_DELAYS_MS.length + 1;
  let lastStderr = '';

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    refreshGhAuth();
    const useHttp11 = attempt === 2;
    const gitArgs = useHttp11
      ? ['-c', 'http.version=HTTP/1.1', 'push', 'origin', 'main']
      : ['push', 'origin', 'main'];
    console.log(
      `[push] Attempt ${attempt}/${maxAttempts}: git ${gitArgs.join(' ')}`
    );
    const res = spawnSync('git', gitArgs, {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (res.stdout) process.stdout.write(res.stdout);
    if (res.stderr) process.stderr.write(res.stderr);

    if (res.status === 0) {
      console.log('[push] Push to origin main succeeded.');
      return;
    }

    lastStderr = (res.stderr || res.stdout || `exit code ${res.status}`).trim();
    if (attempt < maxAttempts) {
      const delayMs = PUSH_RETRY_DELAYS_MS[attempt - 1];
      console.warn(`[push] Attempt ${attempt} failed; waiting ${delayMs / 1000}s before retrying...`);
      await wait(delayMs);
    }
  }

  diagnosePushFailure(repo, lastStderr);
  throw new Error(`git push origin main failed after ${maxAttempts} attempts: ${lastStderr}`);
}

function runVerify(sha, date, repo, timeoutMinutes) {
  const res = spawnSync(
    process.execPath,
    [
      path.join(ROOT, 'scripts', 'verify-published.mjs'),
      '--sha',
      sha,
      '--date',
      date,
      '--repo',
      repo,
      '--timeout-minutes',
      String(timeoutMinutes),
    ],
    {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  return {
    status: res.status ?? 1,
    combinedOutput: `${res.stdout || ''}\n${res.stderr || ''}`,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  console.log(`[publish] Target date: ${opts.date} | Repo: ${opts.repo} | Dry run: ${opts.dryRun}`);

  ensureRepoAndBranch(opts.repo);
  ensureLatestSynced(opts.date);
  refreshGhAuth();

  console.log('[validate] Running validate-report.mjs...');
  const valStatus = runInherit(process.execPath, [
    path.join(ROOT, 'scripts', 'validate-report.mjs'),
    '--expected-date',
    opts.date,
  ]);
  if (valStatus !== 0) {
    throw new Error(`validate-report.mjs failed with exit code ${valStatus}`);
  }

  console.log('[git] Fetching origin main to check for concurrent upstream commits...');
  const fetchStatus = runInherit('git', ['fetch', 'origin', 'main']);
  if (fetchStatus !== 0) {
    throw new Error(`git fetch origin main failed with exit code ${fetchStatus}`);
  }

  const behind = Number(runCapture('git', ['rev-list', '--count', 'HEAD..origin/main']));
  if (behind > 0) {
    throw new Error(
      `Local main is behind origin/main by ${behind} commit(s). Inspect remote changes before publishing (never force-push).`
    );
  }

  const reportsDiff = runCapture('git', ['status', '--porcelain', '--', 'reports/']);
  const aheadBefore = Number(runCapture('git', ['rev-list', '--count', 'origin/main..HEAD']));

  if (opts.dryRun) {
    console.log(
      `[dry-run] Pre-checks passed. behind=${behind}, ahead=${aheadBefore}, reportsChanged=${Boolean(reportsDiff)}`
    );
    return;
  }

  if (reportsDiff) {
    console.log('[git] Staging reports/ and creating atomic commit...');
    const addStatus = runInherit('git', ['add', '-A', 'reports/']);
    if (addStatus !== 0) throw new Error('git add -A reports/ failed');
    const commitStatus = runInherit('git', [
      'commit',
      '-m',
      `Publish GX Investment daily report for ${opts.date}`,
    ]);
    if (commitStatus !== 0) throw new Error('git commit failed');
  } else if (aheadBefore > 0) {
    console.log(`[git] No unstaged changes in reports/; reusing existing local commit(s) (${aheadBefore} ahead of origin/main).`);
  } else {
    console.log('[git] reports/ already clean and up to date with origin/main.');
  }

  const sha = runCapture('git', ['rev-parse', 'HEAD']);
  const aheadNow = Number(runCapture('git', ['rev-list', '--count', 'origin/main..HEAD']));

  if (aheadNow > 0) {
    await pushMainWithRetry(opts.repo);
  } else {
    console.log(`[push] Commit ${sha} is already on origin/main; skipping push.`);
  }

  console.log(`[commit] SHA=${sha}`);
  console.log(`[commit] URL=https://github.com/${opts.repo}/commit/${sha}`);

  if (opts.skipVerify) {
    console.log('[verify] Skipped (--skip-verify).');
    return;
  }

  const firstPhaseMinutes = opts.timeoutMinutes >= 4 ? 2 : opts.timeoutMinutes;
  const firstRun = runVerify(sha, opts.date, opts.repo, firstPhaseMinutes);
  if (firstRun.status === 0) {
    return;
  }

  const missingVerifyWorkflow = firstRun.combinedOutput.includes('Verify workflow run not yet visible');
  const remainingMinutes = opts.timeoutMinutes - firstPhaseMinutes;
  if (missingVerifyWorkflow && remainingMinutes > 0) {
    console.warn('[verify] verify-pages.yml did not auto-trigger; dispatching workflow_dispatch once...');
    spawnSync('gh', ['workflow', 'run', 'verify-pages.yml', '-R', opts.repo, '--ref', 'main'], {
      cwd: ROOT,
      stdio: 'inherit',
    });
    const secondRun = runVerify(sha, opts.date, opts.repo, remainingMinutes);
    if (secondRun.status === 0) {
      return;
    }
    throw new Error(`verify-published.mjs failed after dispatching verify-pages.yml (exit ${secondRun.status})`);
  }

  throw new Error(`verify-published.mjs failed (exit ${firstRun.status})`);
}

main().catch((err) => {
  console.error(`[publish] FAILED: ${err.message}`);
  process.exit(1);
});
