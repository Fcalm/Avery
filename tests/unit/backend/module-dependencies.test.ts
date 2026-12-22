import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ModulesRoot = fileURLToPath(new URL('../../../apps/backend/src/modules/', import.meta.url));
const SharedTypes = new Set(['@avery/agent-sdk', '@avery/contracts']);
const ApplicationLibraries = new Set([
  ...SharedTypes, '@avery/agent-core', '@avery/agent-module-host', 'node:crypto',
  'node:path', 'node:timers/promises', 'node:util', 'zod',
]);

function SourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = join(directory, entry.name);
    return entry.isDirectory() ? SourceFiles(file) : entry.name.endsWith('.ts') ? [file] : [];
  });
}

function ReadDependencies(file: string): Array<{ target: string; typeOnly: boolean }> {
  const source = readFileSync(file, 'utf8');
  const declarations = /^\s*(?:import|export)\s+(?:(type)\s+)?(?:(?:[\w$]+(?:\s*,\s*)?)?(?:\{[^}]*\}|\*\s*(?:as\s+[\w$]+)?)?\s*from\s*)?(['"])([^'"]+)\2/gm;
  const calls = /\b(?:import|require(?:\.resolve)?)\s*\(\s*(['"])([^'"]+)\1\s*\)/g;
  return [
    ...Array.from(source.matchAll(declarations), ([, type, , target]) => ({ target, typeOnly: Boolean(type) })),
    ...Array.from(source.matchAll(calls), ([, , target]) => ({ target, typeOnly: false })),
  ];
}

describe('后端业务模块的依赖方向', () => {
  it('领域只引用领域和共享类型，用例只引用内层及运行库', () => {
    const violations: string[] = [];
    for (const file of SourceFiles(ModulesRoot)) {
      const location = relative(ModulesRoot, file);
      const [, layer] = location.split(sep);
      if (layer !== 'domain' && layer !== 'application') continue;
      for (const { target, typeOnly } of ReadDependencies(file)) {
        const [targetModule, targetLayer] = relative(ModulesRoot, resolve(dirname(file), target)).split(sep);
        const allowed = target.startsWith('.')
          ? targetModule !== '..' && (targetLayer === 'domain' || layer === 'application' && targetLayer === 'application')
          : layer === 'application' ? ApplicationLibraries.has(target) : typeOnly && SharedTypes.has(target);
        if (!allowed) violations.push(`${location} → ${target}`);
      }
    }
    expect(violations).toEqual([]);
  });
});
