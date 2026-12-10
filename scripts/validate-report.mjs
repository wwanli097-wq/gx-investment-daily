#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT = path.resolve(__dirname, '..');

const REQUIRED_POLICY_FIELDS = [
  'rank',
  'title',
  'agency',
  'date',
  'status',
  'direction',
  'source',
  'url',
  'facts',
  'analysis',
  'impact',
  'risk',
];

const EXPECTED_RANKS = ['01', '02', '03', '04', '05'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseArgs(argv) {
  const args = { expectedDate: null, root: DEFAULT_ROOT };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--expected-date') {
      args.expectedDate = argv[++i] ?? null;
    } else if (token.startsWith('--expected-date=')) {
      args.expectedDate = token.slice('--expected-date='.length);
    } else if (token === '--root') {
      args.root = path.resolve(argv[++i] ?? DEFAULT_ROOT);
    } else if (token.startsWith('--root=')) {
      args.root = path.resolve(token.slice('--root='.length));
    } else if (token === '--help' || token === '-h') {
      console.log('Usage: node scripts/validate-report.mjs [--expected-date YYYY-MM-DD] [--root <dir>]');
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
  }
  return args;
}

function isValidCalendarDate(dateStr) {
  if (!DATE_RE.test(dateStr)) return false;
  const ms = Date.parse(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(ms)) return false;
  return new Date(ms).toISOString().slice(0, 10) === dateStr;
}

function formatChineseDateLabel(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return `${y}年${m}月${d}日`;
}

function getConsecutiveDatesDesc(latestDate, count = 5) {
  const baseMs = Date.parse(`${latestDate}T00:00:00Z`);
  return Array.from({ length: count }, (_, idx) =>
    new Date(baseMs - idx * 86400000).toISOString().slice(0, 10)
  );
}

function readJsonFile(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing required file: ${filePath}`);
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON in ${filePath}: ${err.message}`);
  }
}

function assertNonEmptyString(value, fieldPath) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${fieldPath} must be a non-empty string`);
  }
}

function assertNonEmptyStringArray(value, fieldPath) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`${fieldPath} must be a non-empty array`);
  }
  value.forEach((item, idx) => {
    assertNonEmptyString(item, `${fieldPath}[${idx}]`);
  });
}

function assertValidHttpUrl(urlStr, fieldPath) {
  if (!/^https?:\/\//i.test(urlStr)) {
    throw new Error(`${fieldPath} must start with http:// or https:// (got: ${urlStr})`);
  }
  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw new Error(`${fieldPath} is not a valid URL: ${urlStr}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${fieldPath} must use http or https protocol (got: ${parsed.protocol})`);
  }
}

function validateReportObject(data, labelName, { strictRank = true } = {}) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(`${labelName}: root must be a JSON object`);
  }

  if (typeof data.date !== 'string' || !isValidCalendarDate(data.date)) {
    throw new Error(`${labelName}: invalid date "${data.date}"`);
  }
  assertNonEmptyString(data.label, `${labelName}.label`);
  const expectedLabel = formatChineseDateLabel(data.date);
  if (data.label !== expectedLabel) {
    throw new Error(`${labelName}.label "${data.label}" does not match date "${data.date}" (expected "${expectedLabel}")`);
  }
  assertNonEmptyString(data.note, `${labelName}.note`);
  assertNonEmptyString(data.summary, `${labelName}.summary`);

  if (!Array.isArray(data.policies) || data.policies.length !== 5) {
    throw new Error(`${labelName}.policies must contain exactly 5 policies (got ${Array.isArray(data.policies) ? data.policies.length : typeof data.policies})`);
  }

  data.policies.forEach((policy, idx) => {
    const prefix = `${labelName}.policies[${idx}]`;
    if (!policy || typeof policy !== 'object' || Array.isArray(policy)) {
      throw new Error(`${prefix} must be an object`);
    }
    for (const key of REQUIRED_POLICY_FIELDS) {
      assertNonEmptyString(policy[key], `${prefix}.${key}`);
    }
    if (strictRank) {
      if (policy.rank !== EXPECTED_RANKS[idx]) {
        throw new Error(`${prefix}.rank must be "${EXPECTED_RANKS[idx]}" (got "${policy.rank}")`);
      }
    } else {
      const legacyRank = String(idx + 1);
      if (policy.rank !== EXPECTED_RANKS[idx] && policy.rank !== legacyRank) {
        throw new Error(`${prefix}.rank must be "${EXPECTED_RANKS[idx]}" or "${legacyRank}" (got "${policy.rank}")`);
      }
    }
    assertValidHttpUrl(policy.url, `${prefix}.url`);
    if (policy.extra !== undefined && typeof policy.extra !== 'string') {
      throw new Error(`${prefix}.extra must be a string when present`);
    }
  });

  assertNonEmptyStringArray(data.businessRanking, `${labelName}.businessRanking`);
  assertNonEmptyStringArray(data.riskNotes, `${labelName}.riskNotes`);
  assertNonEmptyStringArray(data.calendar, `${labelName}.calendar`);
}

function main() {
  const { expectedDate, root } = parseArgs(process.argv.slice(2));

  if (expectedDate !== null && !isValidCalendarDate(expectedDate)) {
    throw new Error(`Invalid --expected-date "${expectedDate}" (must be valid YYYY-MM-DD)`);
  }

  // 1. Check app.js syntax
  const appJsPath = path.join(root, 'app.js');
  if (!fs.existsSync(appJsPath)) {
    throw new Error(`Missing app.js at ${appJsPath}`);
  }
  execFileSync(process.execPath, ['--check', appJsPath], { stdio: 'pipe' });

  // 2. Validate reports/latest.json
  const reportsDir = path.join(root, 'reports');
  const latestPath = path.join(reportsDir, 'latest.json');
  const latest = readJsonFile(latestPath);
  validateReportObject(latest, 'reports/latest.json', { strictRank: true });

  if (expectedDate !== null && latest.date !== expectedDate) {
    throw new Error(`reports/latest.json date "${latest.date}" != --expected-date "${expectedDate}"`);
  }

  // 3. Validate daily archive matches latest.json exactly
  const dailyPath = path.join(reportsDir, `${latest.date}.json`);
  const daily = readJsonFile(dailyPath);
  validateReportObject(daily, `reports/${latest.date}.json`, { strictRank: true });
  if (JSON.stringify(latest) !== JSON.stringify(daily)) {
    throw new Error(`reports/latest.json and reports/${latest.date}.json differ`);
  }

  // 4. Validate reports/history.json (strictly 5 consecutive dates descending)
  const historyPath = path.join(reportsDir, 'history.json');
  const history = readJsonFile(historyPath);
  if (!Array.isArray(history) || history.length !== 5) {
    throw new Error(`reports/history.json must be an array of length 5 (got ${Array.isArray(history) ? history.length : typeof history})`);
  }

  const expectedDates = getConsecutiveDatesDesc(latest.date, 5);
  const actualDates = history.map((item) => item?.date);
  if (JSON.stringify(actualDates) !== JSON.stringify(expectedDates)) {
    throw new Error(
      `reports/history.json dates must be 5 consecutive descending days [${expectedDates.join(', ')}] (got [${actualDates.join(', ')}])`
    );
  }

  for (const item of history) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('reports/history.json entries must be objects');
    }
    assertNonEmptyString(item.date, 'history[].date');
    assertNonEmptyString(item.label, `history[${item.date}].label`);
    const archivePath = path.join(reportsDir, `${item.date}.json`);
    const archive = readJsonFile(archivePath);
    const isLatestDay = item.date === latest.date;
    validateReportObject(archive, `reports/${item.date}.json`, { strictRank: isLatestDay });
    if (archive.date !== item.date) {
      throw new Error(`Archive reports/${item.date}.json has mismatched date "${archive.date}"`);
    }
    if (archive.label !== item.label) {
      throw new Error(`Archive reports/${item.date}.json label "${archive.label}" != history label "${item.label}"`);
    }
  }

  // 5. Ensure no 6th-day or unexpected archive files remain in reports/
  const allEntries = fs.readdirSync(reportsDir).sort();
  const dateArchiveFiles = allEntries.filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name));
  const wantedArchiveFiles = expectedDates.map((d) => `${d}.json`).sort();
  if (JSON.stringify(dateArchiveFiles) !== JSON.stringify(wantedArchiveFiles)) {
    throw new Error(
      `Unexpected or stale archive files in reports/: found [${dateArchiveFiles.join(', ')}], expected [${wantedArchiveFiles.join(', ')}]`
    );
  }

  const allowedFiles = new Set(['latest.json', 'history.json', ...wantedArchiveFiles]);
  const unexpectedFiles = allEntries.filter((name) => !allowedFiles.has(name));
  if (unexpectedFiles.length > 0) {
    throw new Error(`Unexpected files in reports/: ${unexpectedFiles.join(', ')}`);
  }

  console.log(
    `Validation passed: app.js syntax OK, latest=${latest.date} (5 policies, ranks 01..05), history=[${expectedDates.join(', ')}], no stale archives.`
  );
}

try {
  main();
} catch (error) {
  console.error(`Validation failed: ${error.message}`);
  process.exit(1);
}
