import type { AppBuildInfo } from '@contracts/schemas/observability';
import { readBuildInfo, readMigrationLevels } from './build-info';
import { getRLMDatabase } from '../persistence/rlm-database';
import { getLoopStoreService } from '../orchestration/loop-store-service';

/**
 * What Settings > Health > About shows, and what `aio-mcp about` prints: the
 * running binary's build stamp and both databases' last applied migration.
 */
export function readRunningBuildInfo(version: string, dataFolder: string): AppBuildInfo {
  return {
    ...readBuildInfo(version, dataFolder),
    migrations: readMigrationLevels(getRLMDatabase().getRawDb(), getLoopStoreService().getDb()),
  };
}
