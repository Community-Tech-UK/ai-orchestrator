import { CliDetectionService } from './cli-detection';
import type { CliType } from './cli-detection';
import type { CliType as SettingsCliType } from '../../shared/types/settings.types';
import { mapSettingsToDetectionType } from './adapters/adapter-factory';
import {
  filterProvidersForAutomation,
  isProviderExcludedFromAutomation,
} from '../providers/automation-provider-exclusions';

/**
 * The tool a session that names no tool would run on this Mac, read from the last detection without scanning again.
 *
 * Mirrors the automatic part of `resolveCliType` (adapter-factory.ts), for callers that cannot wait, such as choosing a
 * computer for a new session: the saved default tool when it is installed here, otherwise the first installed tool in
 * the automatic order. With no detection yet the saved default is trusted, since nothing says it is missing. Null when
 * the operator barred Claude, the fallback, from automatic selection and nothing else was found.
 */
export function peekDefaultCliType(defaultType: SettingsCliType = 'auto'): CliType | null {
  const cache = CliDetectionService.getInstance().peekCachedResult();
  const available = cache?.available ?? [];
  const defaultTool = mapSettingsToDetectionType(defaultType);
  if (defaultTool !== 'auto' && (!cache || available.some(candidate => candidate.name === defaultTool))) return defaultTool;

  const priority = filterProvidersForAutomation<CliType>(
    ['claude', 'codex', 'antigravity', 'copilot', 'cursor', 'grok', 'opencode', 'ollama'],
    'peekDefaultCliType',
  );
  const found = priority.find(cli => available.some(candidate => candidate.name === cli));
  if (found) return found;
  return isProviderExcludedFromAutomation('claude') ? null : 'claude';
}
