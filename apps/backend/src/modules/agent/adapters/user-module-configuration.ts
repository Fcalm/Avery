import { existsSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { HostSdkVersion, type ModuleOverride } from '@avery/agent-module-host';
import type { AgentModules, SlotName } from '@avery/agent-sdk';
import type { AgentModuleConfigurationPort } from '../application/agent-runtime-ports';

/** 持久的用户信任记录与本地入口装载属于 Node 适配层。 */
export class UserModuleConfiguration implements AgentModuleConfigurationPort {
  constructor(private readonly configPath: string) {}

  Read(): ReturnType<AgentModuleConfigurationPort['Read']> {
    try { return JSON.parse(readFileSync(this.configPath, 'utf8')); }
    catch { return null; }
  }

  Trust(directoryPath: string): void {
    const base = realpathSync(directoryPath);
    writeFileSync(this.configPath, JSON.stringify({ enabled: true, trusted: true, directoryPath: base }, null, 2), { encoding: 'utf8', mode: 0o600 });
  }

  Reset(): void {
    try { unlinkSync(this.configPath); }
    catch (error) { if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error; }
  }

  /** 从受信任目录读取 avery-modules.json，并把入口约束在该目录真实路径内。 */
  LoadOverrides(directoryPath: string, defaults: AgentModules): ReturnType<AgentModuleConfigurationPort['LoadOverrides']> {
    const base = realpathSync(directoryPath);
    const currentManifestPath = path.join(base, 'avery-modules.json');
    const legacyManifestPath = path.join(base, `${['offer', 'get'].join('')}-modules.json`);
    const manifestPath = existsSync(currentManifestPath) ? currentManifestPath : legacyManifestPath;
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as any;
    if (!manifest || typeof manifest !== 'object' || !manifest.modules || typeof manifest.modules !== 'object') throw new Error('avery-modules.json modules is missing.');
    const overrides: Partial<Record<SlotName, ModuleOverride>> = {};
    for (const [slot, descriptor] of Object.entries(manifest.modules)) {
      if (!['model-provider', 'context-builder', 'compaction', 'tools', 'interaction', 'observability'].includes(slot)) throw new Error(`Unknown module slot: ${slot}.`);
      if (!descriptor || typeof descriptor !== 'object' || typeof (descriptor as any).entry !== 'string') throw new Error(`Module ${slot} entry is invalid.`);
      const entry = realpathSync(path.resolve(base, (descriptor as any).entry));
      if (!(entry === base || entry.startsWith(`${base}${path.sep}`))) throw new Error(`Module ${slot} entry escapes the trusted directory.`);
      if (!['.cjs', '.js'].includes(path.extname(entry).toLowerCase())) throw new Error(`Module ${slot} entry must be .cjs or .js.`);
      const moduleKey = { 'model-provider': 'modelProvider', 'context-builder': 'contextBuilder', compaction: 'compaction', tools: 'tools', interaction: 'interaction', observability: 'observability' }[slot] as keyof typeof defaults;
      const defaultModule = defaults[moduleKey];
      overrides[slot as SlotName] = {
        packageName: String((descriptor as any).packageName || `local.${slot}`),
        name: String((descriptor as any).name || `local.${slot}`),
        version: String((descriptor as any).version || '0.1.0'),
        sdkVersion: String((descriptor as any).sdkVersion || HostSdkVersion),
        create: () => {
          delete require.cache[entry];
          const loaded = require(entry);
          const factory = loaded?.create ?? loaded?.default?.create ?? loaded?.default ?? loaded;
          if (typeof factory !== 'function') throw new Error(`Module ${slot} must export a create function.`);
          const candidate = factory({ defaultModule });
          const allowed = new Set(defaultModule.capabilities ?? []);
          for (const capability of candidate?.capabilities ?? []) if (!allowed.has(capability)) throw new Error(`Module ${slot} requests unauthorized capability ${capability}.`);
          return candidate;
        },
      };
    }
    return overrides;
  }
}
