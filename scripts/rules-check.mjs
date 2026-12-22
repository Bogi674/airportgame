#!/usr/bin/env node
// Mechanical checks for the hard rules in CLAUDE.md that eslint does not cover.
// Usage: node scripts/rules-check.mjs [--all] [files...]
// With no files it checks every file changed against origin/main plus untracked files.
// Exit code 1 when a rule is broken, with one line per finding: file:line rule text.
import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const all = args.includes('--all');
let files = args.filter((a) => !a.startsWith('--'));

const sh = (cmd) => {
  try {
    return execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return '';
  }
};

if (files.length === 0) {
  if (all) files = sh('git ls-files').split('\n');
  else {
    const base = sh('git merge-base HEAD origin/main').trim() || 'HEAD';
    files = [...sh(`git diff --name-only ${base}`).split('\n'), ...sh('git ls-files --others --exclude-standard').split('\n')];
  }
}
files = [...new Set(files.filter((f) => f && existsSync(f)))];

const TEXT = /\.(ts|tsx|md|json|mjs|cjs|css|html)$/;
const SKIP = [/^node_modules\//, /^dist/, /^docs\/reference\//, /^docs\/art\//, /package-lock\.json$/, /^src\/data\/aircraft\/aircraft\.mvp\.json$/, /^scripts\/rules-check\.mjs$/];
const findings = [];
const add = (file, line, rule, text) => findings.push(`${file}:${line} ${rule}: ${text.trim().slice(0, 120)}`);

function checkDuplicateJsonKeys(file, text) {
  const stack = [];
  let line = 1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\n') {
      line++;
      continue;
    }
    if (ch === '{') {
      stack.push(new Set());
      continue;
    }
    if (ch === '[') {
      stack.push(null);
      continue;
    }
    if (ch === '}' || ch === ']') {
      stack.pop();
      continue;
    }
    if (ch !== '"') continue;
    const start = i;
    const keyLine = line;
    i++;
    while (i < text.length) {
      const c = text[i];
      if (c === '\\') {
        if (text[i + 1] === '\n') line++;
        i += 2;
        continue;
      }
      if (c === '\n') line++;
      if (c === '"') break;
      i++;
    }
    const top = stack[stack.length - 1];
    if (!top) continue;
    let j = i + 1;
    while (j < text.length && /\s/.test(text[j])) j++;
    if (text[j] !== ':') continue;
    let key;
    try {
      key = JSON.parse(text.slice(start, i + 1));
    } catch {
      key = text.slice(start + 1, i);
    }
    if (top.has(key)) add(file, keyLine, 'duplicate-json-key', key);
    else top.add(key);
  }
}

for (const file of files) {
  const isWatchedJson = file === 'src/ui/strings/en.json' || (file.startsWith('src/data/') && file.endsWith('.json'));
  const skip = !TEXT.test(file) || SKIP.some((r) => r.test(file));
  if (!isWatchedJson && skip) continue;
  const text = readFileSync(file, 'utf8');
  if (isWatchedJson) checkDuplicateJsonKeys(file, text);
  if (skip) continue;
  const lines = text.split('\n');
  const isMd = file.endsWith('.md');
  const isCode = /\.(ts|tsx|mjs|cjs)$/.test(file);
  const inSimOrShared = file.startsWith('src/sim/') || file.startsWith('src/shared/');
  let fence = false;
  lines.forEach((raw, i) => {
    const n = i + 1;
    if (isMd && raw.trimStart().startsWith('```')) {
      fence = !fence;
      return;
    }
    // Rule 15: no em dashes and no en dashes anywhere in text we write.
    if (/[\u2014\u2013]/.test(raw)) add(file, n, 'dash', raw);
    // Rule 15: no spaced hyphen used as a sentence connector in prose.
    let prose = null;
    if (isMd && !fence) prose = raw.replace(/^\s*[-*+]\s+/, '').replace(/`[^`]*`/g, '');
    else if (isCode) {
      const c = raw.match(/^\s*(\/\/|\/\*\*?|\*)\s?(.*)$/);
      if (c) prose = c[2].replace(/`[^`]*`/g, '');
    } else if (file.endsWith('.json') && file.includes('strings')) prose = raw;
    // Math such as `r - h` or `(a - b) * c` is fine: flag only a hyphen between two real words in prose.
    if (prose !== null && !/^\|/.test(prose.trim()) && !/[=*/+<>]/.test(prose) && /[A-Za-z]{3,}[,.)]? - [A-Za-z(]{3,}/.test(prose)) add(file, n, 'spaced-hyphen', raw);
    if (!isCode) return;
    // Definition of done: no any, no TODO without a roadmap entry.
    if (/(:\s*any\b|\bas any\b|<any>|any\[\])/.test(raw)) add(file, n, 'any', raw);
    if (/\b(TODO|FIXME|XXX)\b/.test(raw) && !/ROADMAP|M\d+/.test(raw)) add(file, n, 'todo', raw);
    if (!inSimOrShared) return;
    const isComment = /^\s*(\/\/|\/?\*)/.test(raw);
    // Rule 2: determinism inside sim and shared code.
    if (!isComment && /\bMath\.random\b|\bDate\.now\b|\bperformance\.now\b|\bnew Date\(/.test(raw)) add(file, n, 'determinism', raw);
    if (!isComment && /\bMath\.(sin|cos|tan|atan2|asin|acos)\(/.test(raw)) add(file, n, 'trig-lut', raw);
    // Rule 1: the sim and shared modules import only shared and data.
    const imp = raw.match(/from ['"]([^'"]+)['"]/);
    if (imp && /^(@render|@ui|@worker)|\/(render|ui|worker)\//.test(imp[1])) add(file, n, 'sim-import', raw);
    const domText = raw.replace(/'[^']*'|"[^"]*"/g, '');
    if (!isComment && /(?<![.\w])(document|window|HTMLCanvasElement|OffscreenCanvas|requestAnimationFrame)\b(?!\s*\??:)/.test(domText)) add(file, n, 'sim-dom', raw);
  });
}

if (findings.length > 0) {
  console.log(findings.join('\n'));
  console.log(`\nrules-check: ${findings.length} finding(s). Fix them; see the hard rules in CLAUDE.md.`);
  process.exit(1);
}
console.log(`rules-check: ${files.length} file(s) checked, no findings.`);
