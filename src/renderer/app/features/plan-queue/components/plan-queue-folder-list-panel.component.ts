import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import {
  DEFAULT_PLAN_QUEUE_FOLDERS,
  isAbsoluteChecklistFolder,
  normalizeChecklistFolder,
  PlanQueueFoldersSchema,
} from '@contracts/schemas/plan-queue';
import { presentError } from '../../../../../shared/present-error';
import { isWorktreePath } from '../../../../../shared/utils/worktree-project-path';
import { FileIpcService } from '../../../core/services/ipc/file-ipc.service';
import { InstanceStore } from '../../../core/state/instance.store';
import { SettingsStore } from '../../../core/state/settings.store';

interface StatusLine {
  readonly kind: 'success' | 'error';
  readonly text: string;
}

/** Sorted so the same list always compares equal, whatever order folders were added in. */
function normalise(folders: readonly string[]): string[] {
  return folders.map((folder) => folder.trim()).sort((a, b) => a.localeCompare(b));
}

function matches(folder: string, query: string): boolean {
  return folder.replaceAll('\\', '/').toLowerCase().includes(query.trim().replaceAll('\\', '/').toLowerCase());
}

/** Resolve a shorthand such as work/* only when the known paths identify a single parent. */
function subfolderParent(pattern: string, known: readonly string[]): string | null {
  const path = pattern.trim().replaceAll('\\', '/');
  if (!path.endsWith('/*') || path.indexOf('*') !== path.length - 1) return null;
  const parent = path.slice(0, -1);
  if (isAbsoluteChecklistFolder(pattern)) return parent;
  if (parent.startsWith('/')) return null;
  const parents = new Set<string>();
  for (const folder of known) {
    const full = normalizeChecklistFolder(folder) + '/';
    const suffix = '/' + parent;
    for (let i = full.indexOf(suffix); i >= 0; i = full.indexOf(suffix, i + 1)) {
      parents.add(full.slice(0, i + suffix.length));
    }
  }
  return parents.size === 1 ? [...parents][0] : null;
}

/**
 * The project folders a session may start a Plan Queue run in from another folder. Edits a draft of the saved
 * `planQueueFolders` setting. James changes it here; a session he asks can change it with `$AIO_MCP settings set`.
 */
@Component({
  selector: 'app-plan-queue-folder-list-panel',
  standalone: true,
  templateUrl: './plan-queue-folder-list-panel.component.html',
  styleUrl: './plan-queue-folder-list-panel.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlanQueueFolderListPanelComponent {
  private readonly settingsStore = inject(SettingsStore);
  private readonly instanceStore = inject(InstanceStore);
  private readonly files = inject(FileIpcService);

  private lastLoadedJson: string | null = null;

  protected readonly folders = signal<readonly string[]>([]);
  protected readonly newFolder = signal('');
  protected readonly listFilter = signal('');
  protected readonly showWorktrees = signal(false);
  protected readonly subfolderFilter = signal('');
  protected readonly scanning = signal(false);
  protected readonly scanError = signal('');
  protected readonly projects = signal<readonly string[] | null>(null);
  private scanId = 0;
  protected readonly saving = signal(false);
  protected readonly status = signal<StatusLine | null>(null);

  private readonly saved = computed(() => normalise(this.settingsStore.settings().planQueueFolders ?? DEFAULT_PLAN_QUEUE_FOLDERS));

  protected readonly visibleFolders = computed(() => this.folders().filter(folder => matches(folder, this.listFilter())));
  private readonly listed = computed(() => new Set(this.folders().map(normalizeChecklistFolder)));
  private readonly openFolders = computed(() => {
    const open = new Map<string, string>();
    for (const { workingDirectory } of this.instanceStore.rootInstances()) {
      if (workingDirectory && !workingDirectory.includes('*') && isAbsoluteChecklistFolder(workingDirectory)) {
        open.set(normalizeChecklistFolder(workingDirectory), workingDirectory.trim());
      }
    }
    return normalise([...open.values()]);
  });
  protected readonly hasWorktrees = computed(() => this.openFolders().some(isWorktreePath));
  protected readonly wildcard = computed(() => this.newFolder().includes('*'));
  protected readonly parent = computed(() => subfolderParent(this.newFolder(), [...this.folders(), ...this.openFolders()]));
  protected readonly suggestedFolders = computed(() => {
    const projects = this.projects();
    const query = projects ? this.subfolderFilter() : this.newFolder();
    return (projects ?? this.openFolders()).filter(folder => !this.listed().has(normalizeChecklistFolder(folder))
      && (projects || this.showWorktrees() || !isWorktreePath(folder)) && matches(folder, query));
  });
  protected readonly canAddAll = computed(() => this.suggestedFolders().length > 0
    && PlanQueueFoldersSchema.safeParse([...this.folders(), ...this.suggestedFolders()]).success);

  private readonly cleaned = computed(() => normalise(this.folders()));

  protected readonly problem = computed<string | null>(() => {
    const result = PlanQueueFoldersSchema.safeParse(this.cleaned());
    if (result.success) return null;
    const [issue] = result.error.issues;
    return issue?.message ?? 'This list cannot be saved.';
  });
  protected readonly dirty = computed(() => JSON.stringify(this.cleaned()) !== JSON.stringify(this.saved()));
  protected readonly canSave = computed(() => this.dirty() && this.problem() === null && !this.saving());
  /** Typed text that is not a full path can never match a session's folder, so it is not added. */
  protected readonly newFolderNeedsFullPath = computed(() => {
    const typed = this.newFolder().trim();
    return typed.length > 0 && !this.wildcard() && !isAbsoluteChecklistFolder(typed);
  });
  protected readonly canAdd = computed(() => {
    const folder = normalizeChecklistFolder(this.newFolder());
    return folder.length > 0 && !this.wildcard() && !this.newFolderNeedsFullPath() && !this.listed().has(folder);
  });

  constructor() {
    // Follow the saved setting while there are no unsaved edits, so a change made elsewhere shows without a reload.
    effect(() => {
      const saved = this.saved();
      untracked(() => {
        const savedJson = JSON.stringify(saved);
        if (savedJson === this.lastLoadedJson) return;
        if (this.lastLoadedJson === null || JSON.stringify(this.cleaned()) === this.lastLoadedJson) this.folders.set(saved);
        this.lastLoadedJson = savedJson;
      });
    });
  }

  setNewFolder(value: string): void {
    this.scanId++;
    this.scanning.set(false);
    this.scanError.set('');
    this.projects.set(null);
    this.subfolderFilter.set('');
    this.newFolder.set(value);
  }

  async findSubfolders(): Promise<void> {
    const parent = this.parent();
    if (!parent || this.scanning()) return;
    // Pin shorthand to the path being read, even if an open session closes during the lookup.
    this.newFolder.set(parent + '*');
    const id = ++this.scanId;
    this.scanning.set(true);
    this.scanError.set('');
    this.subfolderFilter.set('');
    this.projects.set(null);
    try {
      const entries = await this.files.readDir(parent, false, 'git-projects');
      if (id !== this.scanId) return;
      if (!entries) {
        this.scanError.set('Could not read this folder. Check the path and try again.');
        return;
      }
      // Avoid offering names that would change when saved or be interpreted as patterns.
      this.projects.set(entries.filter(entry => !entry.path.includes('*') && entry.path === entry.path.trim()
        && !entry.name.includes('\\')).map(entry => entry.path));
    } catch {
      if (id === this.scanId) this.scanError.set('Could not check the subfolders. Check the path and try again.');
    } finally {
      if (id === this.scanId) this.scanning.set(false);
    }
  }

  addFolder(): void {
    if (!this.canAdd()) return;
    this.addFolders([this.newFolder().trim()]);
  }

  addFolders(additions: readonly string[]): void {
    if (this.saving() || !additions.length) return;
    this.folders.update(folders => [...folders, ...additions]);
    this.listFilter.set('');
    if (!this.projects()) this.setNewFolder('');
    this.status.set(null);
  }

  removeFolder(folder: string): void {
    this.folders.update((folders) => folders.filter((listed) => listed !== folder));
    this.status.set(null);
  }

  resetToSaved(): void {
    this.folders.set(this.saved());
    this.listFilter.set('');
    this.setNewFolder('');
    this.status.set(null);
  }

  async save(): Promise<void> {
    if (!this.canSave()) return;
    const parsed = PlanQueueFoldersSchema.safeParse(this.cleaned());
    if (!parsed.success) return;
    const value = parsed.data;
    this.saving.set(true);
    this.status.set(null);
    try {
      // SettingsStore.set() swallows write failures into its error signal.
      this.settingsStore.clearError();
      await this.settingsStore.set('planQueueFolders', value);
      const error = this.settingsStore.error();
      // On a failure the store reloaded the old value; keep the edits on screen so they can be fixed and retried.
      this.lastLoadedJson = JSON.stringify(error ? this.saved() : normalise(value));
      if (!error) this.folders.set(normalise(value));
      this.status.set(error
        ? { kind: 'error', text: `Could not save: ${presentError(error).rawDetail}` }
        : { kind: 'success', text: 'Saved. A session can now start a run in any of these folders.' });
    } catch (error) {
      this.status.set({ kind: 'error', text: `Could not save: ${presentError(error).rawDetail}` });
    } finally {
      this.saving.set(false);
    }
  }
}
