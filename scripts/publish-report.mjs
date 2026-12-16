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
const PUSH_RETRY_DELAYS_MS = [5000, 15000];
const PR_BRANCH_RETRY_DELAYS_MS = [5000, 10000];
const PR_AUTOMERGE_TIMEOUT_MS = 4 * 60 * 1000;
const PR_POLL_INTERVAL_MS = 10000;
const POST_MERGE_TRIGGER_WAIT_MS = 30000;
const POST_MERGE_POLL_INTERVAL_MS = 10000;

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

function runSync(cmd, cmdArgs) {
  const res = spawnSync(cmd, cmdArgs, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (res.error) throw res.error;
  return {
    status: res.status ?? 1,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
  };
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

function isHttp403Error(text) {
  return /403|denied|not allowed|forbidden/i.test(String(text || ''));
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
  return pathStr.includes('verify-pages.yml') || nameStr.includes('verify published gx investment report');
}

function isAutoMergeRun(run) {
  const pathStr = String(run.path || '').toLowerCase();
  const nameStr = String(run.name || '').toLowerCase();
  return pathStr.includes('auto-merge-daily-report.yml') || nameStr.includes('auto-merge');
}

function pickLatestRun(runs) {
  if (!runs.length) return null;
  return runs.slice().sort((a, b) => {
    const timeDiff = Date.parse(b.created_at || 0) - Date.parse(a.created_at || 0);
    if (timeDiff !== 0) return timeDiff;
    return (b.id || 0) - (a.id || 0);
  })[0];
}

function refreshGhAuth() {
  const res = runSync('gh', ['auth', 'status']);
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
  if (!isHttp403Error(lastStderr)) {
    return;
  }

  console.error('[diagnose] Inspecting HTTP 403 push failure (read-only checks, no credentials printed)...');
  const dryRun = runSync('git', ['push', '--dry-run', 'origin', 'main']);
  const dryRunOk = dryRun.status === 0;

  let repoPerms = 'unknown';
  const permRes = runSync('gh', [
    'api',
    `repos/${repo}`,
    '--jq',
    '{push: .permissions.push, admin: .permissions.admin}',
  ]);
  if (permRes.status === 0 && permRes.stdout) {
    repoPerms = permRes.stdout.trim();
  }

  console.error(`[diagnose] Repo permissions (${repo}): ${repoPerms}`);
  console.error(
    `[diagnose] git push --dry-run origin main (GET info/refs?service=git-receive-pack): ${
      dryRunOk ? 'OK (HTTP 200)' : `FAILED (exit ${dryRun.status})`
    }`
  );

  if (dryRunOk) {
    console.error(
      [
        '[diagnose] Root cause identified: GitHub token HAS write access (dry-run succeeded),',
        '           but POST /git-receive-pack to refs/heads/main was rejected with HTTP 403 by the cloud sandbox/proxy policy.',
      ].join('\n')
    );
  }
}

async function pushMainWithRetry() {
  const maxAttempts = PUSH_RETRY_DELAYS_MS.length + 1;
  let lastStderr = '';

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    refreshGhAuth();
    const useHttp11 = attempt === 2;
    const gitArgs = useHttp11
      ? ['-c', 'http.version=HTTP/1.1', 'push', 'origin', 'main']
      : ['push', 'origin', 'main'];
    console.log(`[channel-1] Attempt ${attempt}/${maxAttempts}: git ${gitArgs.join(' ')}`);
    const res = runSync('git', gitArgs);
    if (res.stdout) process.stdout.write(res.stdout);
    if (res.stderr) process.stderr.write(res.stderr);

    if (res.status === 0) {
      console.log('[channel-1] Direct push to origin main succeeded.');
      return { ok: true, is403: false, lastStderr: '' };
    }

    lastStderr = (res.stderr || res.stdout || `exit code ${res.status}`).trim();
    if (attempt < maxAttempts) {
      const delayMs = PUSH_RETRY_DELAYS_MS[attempt - 1];
      console.warn(`[channel-1] Attempt ${attempt} failed; waiting ${delayMs / 1000}s before retrying...`);
      await wait(delayMs);
    }
  }

  return {
    ok: false,
    is403: isHttp403Error(lastStderr),
    lastStderr,
  };
}

function restoreMainUpstream() {
  const res = runSync('git', ['branch', '--set-upstream-to=origin/main', 'main']);
  if (res.status !== 0) {
    console.warn(`[channel-2] Warning: could not reset main upstream tracking: ${(res.stderr || res.stdout).trim()}`);
  }
}

async function pushDailyBranchWithRetry(prBranch) {
  const maxAttempts = PR_BRANCH_RETRY_DELAYS_MS.length + 1;
  let lastStderr = '';

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    refreshGhAuth();
    const useHttp11 = attempt === 2;
    const gitArgs = useHttp11
      ? ['-c', 'http.version=HTTP/1.1', 'push', '-u', 'origin', `HEAD:refs/heads/${prBranch}`]
      : ['push', '-u', 'origin', `HEAD:refs/heads/${prBranch}`];
    console.log(`[channel-2] Attempt ${attempt}/${maxAttempts}: git ${gitArgs.join(' ')}`);
    const res = runSync('git', gitArgs);
    if (res.stdout) process.stdout.write(res.stdout);
    if (res.stderr) process.stderr.write(res.stderr);

    if (res.status === 0) {
      restoreMainUpstream();
      console.log(`[channel-2] Pushed local commit to origin/${prBranch}.`);
      return;
    }

    lastStderr = (res.stderr || res.stdout || `exit code ${res.status}`).trim();
    if (attempt < maxAttempts) {
      const delayMs = PR_BRANCH_RETRY_DELAYS_MS[attempt - 1];
      console.warn(`[channel-2] Branch push attempt ${attempt} failed; waiting ${delayMs / 1000}s before retrying...`);
      await wait(delayMs);
    }
  }

  throw new Error(`git push to ${prBranch} failed after ${maxAttempts} attempts: ${lastStderr}`);
}

function findOpenDailyPr(repo, prBranch) {
  const res = runSync('gh', [
    'pr',
    'list',
    '-R',
    repo,
    '--base',
    'main',
    '--head',
    prBranch,
    '--state',
    'open',
    '--json',
    'number,url,state',
  ]);
  if (res.status !== 0) {
    throw new Error(`gh pr list failed: ${(res.stderr || res.stdout).trim()}`);
  }
  const prs = JSON.parse(res.stdout || '[]');
  return Array.isArray(prs) && prs.length > 0 ? prs[0] : null;
}

function findOrCreateDailyPr(repo, prBranch, date) {
  const existing = findOpenDailyPr(repo, prBranch);
  if (existing) {
    console.log(`[channel-2] Reusing open PR #${existing.number}: ${existing.url}`);
    return existing;
  }

  const title = `Publish GX Investment daily report for ${date}`;
  const body = `Automated daily report publication for ${date} (Channel 2 PR fallback after direct main push HTTP 403).`;
  console.log(`[channel-2] Creating PR (base=main, head=${prBranch})...`);
  const createRes = runSync('gh', [
    'pr',
    'create',
    '-R',
    repo,
    '--base',
    'main',
    '--head',
    prBranch,
    '--title',
    title,
    '--body',
    body,
  ]);
  if (createRes.stdout) process.stdout.write(createRes.stdout);
  if (createRes.stderr) process.stderr.write(createRes.stderr);

  const created = findOpenDailyPr(repo, prBranch);
  if (created) {
    console.log(`[channel-2] Created PR #${created.number}: ${created.url}`);
    return created;
  }
  if (createRes.status !== 0) {
    throw new Error(`gh pr create failed: ${(createRes.stderr || createRes.stdout).trim()}`);
  }
  throw new Error(`PR was created for ${prBranch} but could not be queried back.`);
}

function getPrStatus(repo, prNumber) {
  const res = runSync('gh', [
    'pr',
    'view',
    String(prNumber),
    '-R',
    repo,
    '--json',
    'number,url,state,mergedAt,mergeCommit,mergeStateStatus',
  ]);
  if (res.status !== 0) {
    throw new Error(`gh pr view #${prNumber} failed: ${(res.stderr || res.stdout).trim()}`);
  }
  return JSON.parse(res.stdout);
}

function listWorkflowRunsForSha(repo, sha) {
  const res = runSync('gh', [
    'api',
    `repos/${repo}/actions/runs?head_sha=${encodeURIComponent(sha)}&per_page=30`,
  ]);
  if (res.status !== 0) {
    return [];
  }
  try {
    const payload = JSON.parse(res.stdout || '{}');
    return Array.isArray(payload.workflow_runs) ? payload.workflow_runs : [];
  } catch {
    return [];
  }
}

async function mergeOrWaitForPrAutoMerge(repo, prNumber, localSha, timeoutMs = PR_AUTOMERGE_TIMEOUT_MS) {
  console.log(`[channel-2] Attempting immediate merge: gh pr merge #${prNumber} --merge --delete-branch`);
  const mergeRes = runSync('gh', [
    'pr',
    'merge',
    String(prNumber),
    '-R',
    repo,
    '--merge',
    '--delete-branch',
  ]);
  if (mergeRes.stdout) process.stdout.write(mergeRes.stdout);
  if (mergeRes.stderr) process.stderr.write(mergeRes.stderr);

  let status = getPrStatus(repo, prNumber);
  if (status.state === 'MERGED') {
    console.log(
      `[channel-2] PR #${prNumber} merged immediately (mergeCommit=${status.mergeCommit?.oid || 'unknown'}).`
    );
    return status;
  }

  console.log(
    `[channel-2] PR #${prNumber} not immediately merged (state=${status.state}, mergeState=${
      status.mergeStateStatus || 'unknown'
    }); waiting up to ${Math.round(timeoutMs / 1000)}s for auto-merge-daily-report workflow...`
  );

  const deadline = Date.now() + timeoutMs;
  let retriedDirectMerge = false;

  while (Date.now() < deadline) {
    await wait(PR_POLL_INTERVAL_MS);
    status = getPrStatus(repo, prNumber);

    if (status.state === 'MERGED') {
      console.log(
        `[channel-2] PR #${prNumber} merged via workflow (mergeCommit=${status.mergeCommit?.oid || 'unknown'}).`
      );
      return status;
    }

    if (status.state === 'CLOSED') {
      throw new Error(`PR #${prNumber} was closed without merging.`);
    }

    const runs = listWorkflowRunsForSha(repo, localSha);
    const autoMergeRun = pickLatestRun(runs.filter(isAutoMergeRun));
    if (
      autoMergeRun &&
      autoMergeRun.status === 'completed' &&
      ['failure', 'cancelled', 'timed_out', 'action_required'].includes(autoMergeRun.conclusion)
    ) {
      throw new Error(
        `auto-merge-daily-report workflow failed (#${autoMergeRun.id}, conclusion=${autoMergeRun.conclusion}): ${autoMergeRun.html_url}`
      );
    }

    // If initial gh pr merge failed only because mergeability was still UNKNOWN right after PR creation,
    // retry direct merge once when GitHub reports CLEAN.
    if (!retriedDirectMerge && status.mergeStateStatus === 'CLEAN') {
      retriedDirectMerge = true;
      const retryMerge = runSync('gh', [
        'pr',
        'merge',
        String(prNumber),
        '-R',
        repo,
        '--merge',
        '--delete-branch',
      ]);
      if (retryMerge.status === 0) {
        status = getPrStatus(repo, prNumber);
        if (status.state === 'MERGED') {
          console.log(
            `[channel-2] PR #${prNumber} merged on clean retry (mergeCommit=${status.mergeCommit?.oid || 'unknown'}).`
          );
          return status;
        }
      }
    }

    const remainingSec = Math.max(0, Math.round((deadline - Date.now()) / 1000));
    console.log(
      `[channel-2] Waiting for PR #${prNumber} merge (state=${status.state}, mergeState=${
        status.mergeStateStatus || 'unknown'
      }, autoMergeRun=${autoMergeRun ? `${autoMergeRun.status}/${autoMergeRun.conclusion || 'pending'}` : 'pending'}, ${remainingSec}s left)...`
    );
  }

  throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s waiting for PR #${prNumber} to merge.`);
}

function syncMainAfterPrMerge(repo, prBranch, expectedMergeSha) {
  console.log('[channel-2] Fetching updated origin/main after PR merge...');
  const fetchStatus = runInherit('git', ['fetch', 'origin', 'main']);
  if (fetchStatus !== 0) {
    throw new Error(`git fetch origin main failed after PR merge (exit ${fetchStatus})`);
  }
  restoreMainUpstream();

  const ffRes = runSync('git', ['merge', '--ff-only', 'origin/main']);
  if (ffRes.status !== 0) {
    const dirty = runCapture('git', ['status', '--porcelain']);
    if (dirty) {
      throw new Error(`Cannot sync local main after PR merge because working tree is dirty:\n${dirty}`);
    }
    console.warn('[channel-2] Fast-forward sync did not apply cleanly; aligning clean local main to origin/main.');
    const alignStatus = runInherit('git', ['checkout', '-B', 'main', 'origin/main']);
    if (alignStatus !== 0) {
      throw new Error(`Failed to align local main to origin/main (exit ${alignStatus})`);
    }
  }

  // Ensure temporary daily branch is cleaned up on remote (best effort; already deleted if --delete-branch ran).
  const delRes = runSync('gh', ['api', '-X', 'DELETE', `repos/${repo}/git/refs/heads/${prBranch}`]);
  if (delRes.status === 0) {
    console.log(`[channel-2] Deleted remaining remote branch ${prBranch}.`);
  }

  const originMainSha = runCapture('git', ['rev-parse', 'origin/main']);
  if (expectedMergeSha && originMainSha !== expectedMergeSha) {
    console.log(
      `[channel-2] Note: origin/main (${originMainSha}) differs from PR mergeCommit (${expectedMergeSha}); verifying origin/main.`
    );
  }
  return originMainSha;
}

function triggerPagesBuild(repo) {
  console.log(`[post-merge] Triggering Pages build via POST /repos/${repo}/pages/builds...`);
  const res = runSync('gh', ['api', '-X', 'POST', `repos/${repo}/pages/builds`]);
  if (res.status === 0) {
    console.log(`[post-merge] Pages build request accepted: ${(res.stdout || '').trim()}`);
    return true;
  }
  console.warn(`[post-merge] Pages build API warning (exit ${res.status}): ${(res.stderr || res.stdout).trim()}`);
  return false;
}

function triggerVerifyWorkflow(repo) {
  console.log('[post-merge] Dispatching verify-pages.yml on main...');
  const res = runSync('gh', ['workflow', 'run', 'verify-pages.yml', '-R', repo, '--ref', 'main']);
  if (res.status === 0) {
    console.log('[post-merge] verify-pages.yml workflow_dispatch accepted.');
    return true;
  }
  console.warn(`[post-merge] verify-pages.yml dispatch warning (exit ${res.status}): ${(res.stderr || res.stdout).trim()}`);
  return false;
}

async function ensurePagesAndVerifyTriggered(repo, sha, waitMs = POST_MERGE_TRIGGER_WAIT_MS) {
  const deadline = Date.now() + waitMs;
  let hasPagesRun = false;
  let hasVerifyRun = false;

  while (true) {
    const runs = listWorkflowRunsForSha(repo, sha);
    hasPagesRun = Boolean(pickLatestRun(runs.filter(isPagesRun)));
    hasVerifyRun = Boolean(pickLatestRun(runs.filter(isVerifyRun)));

    if (hasPagesRun && hasVerifyRun) {
      console.log(`[post-merge] Detected both Pages build and Verify workflow runs for ${sha}.`);
      return;
    }

    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      break;
    }

    const sleepMs = Math.min(POST_MERGE_POLL_INTERVAL_MS, remainingMs);
    console.log(
      `[post-merge] Waiting ${Math.ceil(sleepMs / 1000)}s for automatic runs on ${sha} (pages=${hasPagesRun}, verify=${hasVerifyRun})...`
    );
    await wait(sleepMs);
  }

  if (!hasPagesRun) {
    triggerPagesBuild(repo);
  }
  if (!hasVerifyRun) {
    triggerVerifyWorkflow(repo);
  }
}

async function publishViaPrChannel(repo, date, localSha) {
  const prBranch = `daily/${date}`;
  console.log(`[channel-2] Activating PR auto-merge fallback channel via branch "${prBranch}"...`);
  await pushDailyBranchWithRetry(prBranch);
  const pr = findOrCreateDailyPr(repo, prBranch, date);
  const mergedPr = await mergeOrWaitForPrAutoMerge(repo, pr.number, localSha, PR_AUTOMERGE_TIMEOUT_MS);
  const mergedSha = syncMainAfterPrMerge(repo, prBranch, mergedPr.mergeCommit?.oid);
  await ensurePagesAndVerifyTriggered(repo, mergedSha, POST_MERGE_TRIGGER_WAIT_MS);
  return {
    channel: 'pr-fallback',
    sha: mergedSha,
    prNumber: pr.number,
    prUrl: pr.url,
  };
}

function runVerify(sha, date, repo, timeoutMinutes) {
  const res = runSync(process.execPath, [
    path.join(ROOT, 'scripts', 'verify-published.mjs'),
    '--sha',
    sha,
    '--date',
    date,
    '--repo',
    repo,
    '--timeout-minutes',
    String(timeoutMinutes),
  ]);
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  return {
    status: res.status,
    combinedOutput: `${res.stdout}\n${res.stderr}`,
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
    console.log(
      `[git] No unstaged changes in reports/; reusing existing local commit(s) (${aheadBefore} ahead of origin/main).`
    );
  } else {
    console.log('[git] reports/ already clean and up to date with origin/main.');
  }

  const localSha = runCapture('git', ['rev-parse', 'HEAD']);
  const aheadNow = Number(runCapture('git', ['rev-list', '--count', 'origin/main..HEAD']));

  let publishedSha = localSha;
  let publishChannel = 'already-on-main';

  if (aheadNow > 0) {
    const pushRes = await pushMainWithRetry();
    if (pushRes.ok) {
      publishChannel = 'direct-main';
    } else if (pushRes.is403) {
      diagnosePushFailure(opts.repo, pushRes.lastStderr);
      const prResult = await publishViaPrChannel(opts.repo, opts.date, localSha);
      publishedSha = prResult.sha;
      publishChannel = `${prResult.channel} (PR #${prResult.prNumber})`;
    } else {
      throw new Error(`git push origin main failed: ${pushRes.lastStderr}`);
    }
  } else {
    console.log(`[push] Commit ${localSha} is already on origin/main; skipping push.`);
  }

  console.log(`[publish] Channel=${publishChannel}`);
  console.log(`[commit] SHA=${publishedSha}`);
  console.log(`[commit] URL=https://github.com/${opts.repo}/commit/${publishedSha}`);

  if (opts.skipVerify) {
    console.log('[verify] Skipped (--skip-verify).');
    return;
  }

  const firstPhaseMinutes = opts.timeoutMinutes >= 4 ? 2 : opts.timeoutMinutes;
  const firstRun = runVerify(publishedSha, opts.date, opts.repo, firstPhaseMinutes);
  if (firstRun.status === 0) {
    return;
  }

  const missingPagesBuild = firstRun.combinedOutput.includes('Pages build/deploy run not yet visible');
  const missingVerifyWorkflow = firstRun.combinedOutput.includes('Verify workflow run not yet visible');
  const remainingMinutes = opts.timeoutMinutes - firstPhaseMinutes;
  if ((missingPagesBuild || missingVerifyWorkflow) && remainingMinutes > 0) {
    if (missingPagesBuild) {
      triggerPagesBuild(opts.repo);
    }
    if (missingVerifyWorkflow) {
      triggerVerifyWorkflow(opts.repo);
    }
    const secondRun = runVerify(publishedSha, opts.date, opts.repo, remainingMinutes);
    if (secondRun.status === 0) {
      return;
    }
    throw new Error(`verify-published.mjs failed after dispatching workflows (exit ${secondRun.status})`);
  }

  throw new Error(`verify-published.mjs failed (exit ${firstRun.status})`);
}

main().catch((err) => {
  console.error(`[publish] FAILED: ${err.message}`);
  process.exit(1);
});
