import { Injectable, inject } from '@angular/core';
import type { Instance } from '../../core/state/instance.store';
import { ScratchDirectoryService } from '../../core/services/scratch-directory.service';
import {
  PLAN_QUEUE_WORKSPACE_KEY,
  isPlanQueueWorktreePath,
  isWorktreePath,
  sessionFolder,
  sessionProjectPath,
} from '../../../../shared/utils/worktree-project-path';
import {
  CHATS_KEY,
  NO_WORKSPACE_KEY,
} from './instance-list.types';

@Injectable({ providedIn: 'root' })
export class ProjectRailPathService {
  private scratchDirectory = inject(ScratchDirectoryService);

  /** The project directory a session belongs to; see `sessionProjectPath`. */
  getSessionProjectPath(workingDirectory: string | null | undefined): string | null | undefined {
    return sessionProjectPath(workingDirectory);
  }

  /** The project directory a running session belongs to, including a Plan Queue job on another computer. */
  getInstanceProjectPath(instance: Pick<Instance, 'workingDirectory' | 'metadata'>): string | null | undefined {
    return sessionProjectPath(sessionFolder(instance));
  }

  /** The other computer that directory is on. None for a Plan Queue job running elsewhere: its project is on this Mac. */
  getInstanceProjectNodeId(instance: Pick<Instance, 'executionLocation' | 'metadata'>): string | undefined {
    const location = instance.executionLocation;
    return location?.type === 'remote' && !instance.metadata?.[PLAN_QUEUE_WORKSPACE_KEY] ? location.nodeId : undefined;
  }

  isWorktreePath(workingDirectory: string | null | undefined): boolean {
    return isWorktreePath(workingDirectory);
  }

  isPlanQueueWorktreePath(workingDirectory: string | null | undefined): boolean {
    return isPlanQueueWorktreePath(workingDirectory);
  }

  getProjectKey(workingDirectory: string | null | undefined): string {
    if (this.scratchDirectory.isScratch(workingDirectory)) {
      return CHATS_KEY;
    }
    const normalized = (workingDirectory ?? '').trim();
    return normalized ? normalized.toLowerCase() : NO_WORKSPACE_KEY;
  }

  getProjectTitle(workingDirectory: string | null | undefined): string {
    if (this.scratchDirectory.isScratch(workingDirectory)) {
      return 'Chats';
    }
    const normalized = (workingDirectory ?? '').trim();
    if (!normalized) {
      return 'No workspace';
    }

    const parts = normalized.split(/[/\\]/).filter(Boolean);
    return parts.at(-1) ?? normalized;
  }

  getProjectSubtitle(workingDirectory: string | null | undefined): string {
    if (this.scratchDirectory.isScratch(workingDirectory)) {
      return 'General chats';
    }
    const normalized = (workingDirectory ?? '').trim();
    if (!normalized) {
      return 'Sessions without a working directory';
    }

    return normalized
      .replace(/^\/Users\/[^/]+/, '~')
      .replace(/^\/home\/[^/]+/, '~');
  }
}
