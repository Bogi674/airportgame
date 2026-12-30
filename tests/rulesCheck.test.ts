import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SCRIPT = resolve('scripts/rules-check.mjs');

interface RunResult {
  status: number;
  out: string;
}

function runRules(cwd: string, args: string[]): RunResult {
  try {
    const out = execFileSync('node', [SCRIPT, ...args], { cwd, encoding: 'utf8' });
    return { status: 0, out };
  } catch (err) {
    const e = err as { status?: number; stdout?: string };
    return { status: e.status ?? 1, out: e.stdout ?? '' };
  }
}

function withTempRepo(files: Record<string, string>, fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'rules-check-'));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = join(dir, rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content, 'utf8');
    }
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('rules-check.mjs', () => {
  it('flags native trig, non-determinism, and DOM globals in src/shared/', () => {
    const badTs = [
      'export const a = Math.sin(1);',
      'export const b = Math.atan2(1, 2);',
      'export const c = Math.tan(1);',
      'export const d = Math.asin(0.5);',
      'export const e = Math.acos(0.5);',
      'export const f = Math.random();',
      'export const g = Date.now();',
      'export const h = window;',
    ].join('\n');
    withTempRepo({ 'src/shared/bad.ts': badTs }, (dir) => {
      const res = runRules(dir, ['src/shared/bad.ts']);
      expect(res.status).toBe(1);
      expect(res.out).toContain('src/shared/bad.ts:1 trig-lut:');
      expect(res.out).toContain('src/shared/bad.ts:2 trig-lut:');
      expect(res.out).toContain('src/shared/bad.ts:3 trig-lut:');
      expect(res.out).toContain('src/shared/bad.ts:4 trig-lut:');
      expect(res.out).toContain('src/shared/bad.ts:5 trig-lut:');
      expect(res.out).toContain('src/shared/bad.ts:6 determinism:');
      expect(res.out).toContain('src/shared/bad.ts:7 determinism:');
      expect(res.out).toContain('src/shared/bad.ts:8 sim-dom:');
    });
  });

  it('flags duplicate JSON keys in en.json and nested objects in src/data/', () => {
    const badStrings = '{\n  "hud.a": "One",\n  "hud.b": "Two",\n  "hud.a": "Again"\n}\n';
    const badData = '{\n  "outer": {\n    "nested": {\n      "dup": 1,\n      "dup": 2\n    }\n  }\n}\n';
    withTempRepo(
      {
        'src/ui/strings/en.json': badStrings,
        'src/data/bad.json': badData,
      },
      (dir) => {
        const resStrings = runRules(dir, ['src/ui/strings/en.json']);
        expect(resStrings.status).toBe(1);
        expect(resStrings.out).toContain('src/ui/strings/en.json:4 duplicate-json-key: hud.a');

        const resData = runRules(dir, ['src/data/bad.json']);
        expect(resData.status).toBe(1);
        expect(resData.out).toContain('src/data/bad.json:5 duplicate-json-key: dup');
      },
    );
  });

  it('allows the same key name in sibling JSON objects', () => {
    const okData = '{\n  "first": { "id": 1, "label": "A" },\n  "second": { "id": 2, "label": "B" }\n}\n';
    withTempRepo({ 'src/data/ok.json': okData }, (dir) => {
      const res = runRules(dir, ['src/data/ok.json']);
      expect(res.status).toBe(0);
    });
  });

  it('passes --all on the repository', () => {
    const res = runRules(process.cwd(), ['--all']);
    expect(res.status).toBe(0);
  });
});
