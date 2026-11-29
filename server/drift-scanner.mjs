// server/drift-scanner.mjs — Static code analysis for Flagsmith SDK usage
// Scans source files for Flagsmith calls, compares with live flags, classifies drift
import fs from 'node:fs';
import path from 'node:path';

// ── Flagsmith SDK method patterns ────────────────────────
const SDK_PATTERNS = [
  { method: 'hasFeature', regex: /(?:^|[^A-Za-z0-9_$])(?:\w+\.)?hasFeature\s*\(\s*['"`]([^'"`]+)['"`]([^)]*)\)/g },
  { method: 'getValue', regex: /(?:^|[^A-Za-z0-9_$])(?:\w+\.)?getValue\s*\(\s*['"`]([^'"`]+)['"`]([^)]*)\)/g },
  { method: 'getExperimentFlag', regex: /(?:^|[^A-Za-z0-9_$])(?:\w+\.)?getExperimentFlag\s*\(\s*['"`]([^'"`]+)['"`]([^)]*)\)/g },
  { method: 'useExperiment', regex: /(?:^|[^A-Za-z0-9_$])useExperiment\s*\(\s*['"`]([^'"`]+)['"`]([^)]*)\)/g },
  { method: 'useFlags', regex: /(?:^|[^A-Za-z0-9_$])useFlags\s*\(\s*\[([^\]]*)\]/g },
  { method: 'trackExposureEvent', regex: /(?:^|[^A-Za-z0-9_$])(?:\w+\.)?trackExposureEvent\s*\(\s*['"`]([^'"`]+)['"`]([^)]*)\)/g },
];

const SCANNABLE_EXTS = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.mts']);

function hasFallbackOnLine(line, method, extraArgs = '') {
  if (method === 'hasFeature' || method === 'trackExposureEvent' || method === 'useFlags') {
    return true;
  }
  // Explicit 2nd argument e.g. getValue('flag', 'default')
  if (extraArgs && extraArgs.trim().startsWith(',')) {
    return true;
  }
  // Inline fallback operators e.g. getValue('flag') || 'default' or ?? 'default'
  if (/\|\||\?\?/.test(line)) {
    return true;
  }
  return false;
}

// ── Scan a string of code for references ─────────────────
export function scanForReferences(code, filePath) {
  const refs = [];
  const lines = code.split('\n');

  for (let lineNum = 0; lineNum < lines.length; lineNum++) {
    const line = lines[lineNum];
    const nextLine = lines[lineNum + 1] || '';
    for (const pattern of SDK_PATTERNS) {
      const regex = new RegExp(pattern.regex.source, pattern.regex.flags);
      let match;
      while ((match = regex.exec(line)) !== null) {
        if (pattern.method === 'useFlags') {
          const arrayContent = match[1];
          const flagNames = arrayContent.match(/['"`]([^'"`]+)['"`]/g);
          if (flagNames) {
            for (const fn of flagNames) {
              refs.push({
                flagName: fn.replace(/['"`]/g, ''),
                file: filePath,
                line: lineNum + 1,
                method: pattern.method,
                hasFallback: true,
              });
            }
          }
        } else {
          const extraArgs = match[2] || '';
          const fallbackPresent = hasFallbackOnLine(`${line} ${nextLine}`, pattern.method, extraArgs);
          refs.push({
            flagName: match[1],
            file: filePath,
            line: lineNum + 1,
            method: pattern.method,
            hasFallback: fallbackPresent,
          });
        }
      }
    }
  }

  return refs;
}

// ── Recursively scan a directory with strict path safety ─
export async function scanDirectory(targetDir = 'src/', workspaceRoot = process.cwd()) {
  if (typeof targetDir !== 'string' || !targetDir.trim() || targetDir.includes('\0')) {
    throw new Error('Invalid target directory');
  }
  if (targetDir.includes('..')) {
    throw new Error('Path traversal detected: ".." is not allowed in target directory');
  }

  const root = path.resolve(workspaceRoot);
  const resolved = path.resolve(root, targetDir);
  const relative = path.relative(root, resolved);

  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Path traversal detected: "${targetDir}" resolves outside workspace`);
  }

  if (!fs.existsSync(resolved)) {
    return [];
  }

  const allRefs = [];

  function walk(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (['node_modules', '.git', 'dist', 'build', '.next'].includes(entry.name)) continue;
        walk(fullPath);
      } else if (entry.isFile() && SCANNABLE_EXTS.has(path.extname(entry.name))) {
        const code = fs.readFileSync(fullPath, 'utf-8');
        const relativePath = path.relative(root, fullPath).replace(/\\/g, '/');
        allRefs.push(...scanForReferences(code, relativePath));
      }
    }
  }

  walk(resolved);
  return allRefs;
}

// ── Classify drift against live Flagsmith flags ──────────
export function classifyDrift(codeRefs, devFlags = [], prodFlags = []) {
  const results = [];
  const devMap = new Map(devFlags.map((f) => [f.name, f]));
  const prodMap = new Map(prodFlags.map((f) => [f.name, f]));
  const codeRefMap = new Map();

  for (const ref of codeRefs) {
    if (!codeRefMap.has(ref.flagName)) {
      codeRefMap.set(ref.flagName, []);
    }
    codeRefMap.get(ref.flagName).push(ref);
  }

  for (const [flagName, refs] of codeRefMap) {
    const inDev = devMap.has(flagName);
    const inProd = prodMap.has(flagName);

    if (!inDev && !inProd) {
      for (const ref of refs) {
        results.push({ ...ref, flag: flagName, flagName, status: 'orphan_in_code' });
      }
    } else if (inDev && inProd) {
      const devEntry = devMap.get(flagName);
      const prodEntry = prodMap.get(flagName);
      const devEnabled = Boolean(devEntry.enabled);
      const prodEnabled = Boolean(prodEntry.enabled);

      if (devEnabled !== prodEnabled) {
        for (const ref of refs) {
          results.push({ ...ref, flag: flagName, flagName, status: 'env_drift', devEnabled, prodEnabled });
        }
      } else {
        const hasGuard = refs.some((r) => r.method === 'hasFeature');
        for (const ref of refs) {
          const needsFallback = ref.method === 'getValue' || ref.method === 'getExperimentFlag';
          if (needsFallback && !hasGuard && ref.hasFallback !== true) {
            results.push({ ...ref, flag: flagName, flagName, status: 'missing_fallback', devEnabled, prodEnabled });
          } else {
            results.push({ ...ref, flag: flagName, flagName, status: 'healthy', devEnabled, prodEnabled });
          }
        }
      }
    } else {
      for (const ref of refs) {
        results.push({
          ...ref,
          flag: flagName,
          flagName,
          status: 'env_drift',
          devEnabled: devMap.get(flagName)?.enabled ?? null,
          prodEnabled: prodMap.get(flagName)?.enabled ?? null,
        });
      }
    }
  }

  // Flags in Flagsmith with zero references in code
  const allCodeFlagNames = new Set(codeRefMap.keys());
  const allFlagsmithNames = new Set([...devMap.keys(), ...prodMap.keys()]);
  for (const name of allFlagsmithNames) {
    if (!allCodeFlagNames.has(name)) {
      results.push({
        flag: name,
        flagName: name,
        file: null,
        line: null,
        method: null,
        status: 'stale_in_flagsmith',
        devEnabled: devMap.get(name)?.enabled ?? null,
        prodEnabled: prodMap.get(name)?.enabled ?? null,
      });
    }
  }

  return results;
}

// ── High-level scan function ─────────────────────────────
export async function scan(targetDir = 'src/', devFlags = [], prodFlags = [], workspaceRoot = process.cwd()) {
  const codeRefs = await scanDirectory(targetDir, workspaceRoot);
  const classified = classifyDrift(codeRefs, devFlags, prodFlags);

  const summary = {
    healthy: classified.filter((r) => r.status === 'healthy').length,
    orphan_in_code: classified.filter((r) => r.status === 'orphan_in_code').length,
    stale_in_flagsmith: classified.filter((r) => r.status === 'stale_in_flagsmith').length,
    env_drift: classified.filter((r) => r.status === 'env_drift').length,
    missing_fallback: classified.filter((r) => r.status === 'missing_fallback').length,
  };

  return { results: classified, summary };
}
