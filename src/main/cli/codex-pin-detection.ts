import { codexCommand, holdToLiveTestCodexPin } from '../app/live-test-context';
import type { CliInfo } from './cli-detection';
import type { CliInstall } from './cli-install-mirrors';
import type { CliRegistryEntry } from './cli-registry';

/** Detection in a pinned live-test copy: the pinned Codex answering as the pin, else not installed; never another Codex. */
export async function detectPinnedCodex(config: CliRegistryEntry, probe: (command: string) => Promise<CliInfo>): Promise<CliInfo> {
  try {
    return holdToLiveTestCodexPin(await probe(codexCommand()));
  } catch (error) {
    return {
      name: config.name, command: config.command, displayName: config.displayName, capabilities: config.capabilities,
      installed: false, error: (error as Error).message,
    };
  }
}

/**
 * A pinned copy's Codex install list, by the same rule as its detection: the pinned launcher when it answers as the pin,
 * else nothing. Never the usual folders, and never a launcher that exists but fails or answers as another version.
 */
export async function scanPinnedCodex(config: CliRegistryEntry, probe: (command: string) => Promise<CliInfo>): Promise<CliInstall[]> {
  const found = await detectPinnedCodex(config, probe);
  return found.installed && found.path ? [{ path: found.path, version: found.version, installed: true }] : [];
}
