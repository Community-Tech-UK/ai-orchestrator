import { AioTooltipDirective } from '../../shared/tooltip/aio-tooltip.directive';
import { copyFor } from '../../shared/tooltip/tooltip-copy';
import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { StorageUsageCardComponent } from './storage-usage-card.component';
import { LeftoverWorktreesCardComponent } from './leftover-worktrees-card.component';
import { CliHealthSettingsTabComponent } from './cli-health-settings-tab.component';
import { ElectronIpcService } from '../../core/services/ipc/electron-ipc.service';
import { DoctorStore } from '../../core/state/doctor.store';
import { SettingsStore } from '../../core/state/settings.store';
import { runSettingsDoctor } from '../../../../shared/types/settings-doctor';
import { DEFAULT_SETTINGS } from '../../../../shared/types/settings-defaults';
import { startupCheckNeedsAttention } from '../../../../shared/startup-attention';
import type { StartupCapabilityCheck } from '../../../../shared/types/startup-capability.types';
import type {
  BrowserAutomationHealthSnapshot,
  DoctorSectionId,
  OperatorArtifactExportResult,
} from '../../../../shared/types/diagnostics.types';

const DOCTOR_SECTION_IDS: readonly DoctorSectionId[] = [
  'startup-capabilities',
  'provider-health',
  'cli-health',
  'browser-automation',
  'commands-and-skills',
  'instructions',
  'operator-artifacts',
];

const RUNBOOK_BY_SECTION: Record<DoctorSectionId, string> = {
  'startup-capabilities': 'runbooks/doctor-updates-and-artifacts.md',
  'provider-health': 'runbooks/doctor-updates-and-artifacts.md',
  'cli-health': 'runbooks/doctor-updates-and-artifacts.md',
  'browser-automation': 'runbooks/doctor-updates-and-artifacts.md',
  'commands-and-skills': 'runbooks/command-help-and-palette.md',
  'instructions': 'runbooks/doctor-updates-and-artifacts.md',
  'operator-artifacts': 'runbooks/doctor-updates-and-artifacts.md',
};

function isDoctorSection(value: string | null): value is DoctorSectionId {
  return Boolean(value && (DOCTOR_SECTION_IDS as readonly string[]).includes(value));
}

@Component({
  selector: 'app-doctor-settings-tab',
  standalone: true,
  imports: [AioTooltipDirective, CliHealthSettingsTabComponent, StorageUsageCardComponent, LeftoverWorktreesCardComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="doctor-tab">
      <app-storage-usage-card />
      <app-leftover-worktrees-card [workingDirectory]="workingDirectory()" />
      <header class="doctor-header">
        <div>
          <h3 class="section-title">Doctor</h3>
          <p class="section-desc">Startup, provider, command, instruction, and artifact diagnostics.</p>
        </div>
        <button type="button" class="btn" (click)="refresh()" [disabled]="store.loading()">
          {{ store.loading() ? 'Refreshing...' : 'Refresh' }}
        </button>
      </header>

      <!-- S5: settings lint. Settings fail quietly — a number outside its own
           declared range, a JSON key holding unparseable text — and none of it
           throws, so it surfaces hours later as "this feature isn't working". -->
      <div class="settings-lint">
        <h4 class="subsection-title">Settings check</h4>
        @if (settingsReport(); as lint) {
          @if (lint.healthy) {
            <p class="lint-ok">No problems found in your settings.</p>
          } @else {
            <p class="lint-summary">
              {{ lint.errors }} error{{ lint.errors === 1 ? '' : 's' }},
              {{ lint.warnings }} warning{{ lint.warnings === 1 ? '' : 's' }}.
            </p>
            <ul class="lint-list">
              @for (finding of lint.findings; track finding.key + finding.problem) {
                <li class="lint-item" [attr.data-severity]="finding.severity">
                  <code>{{ finding.key }}</code>
                  <span class="lint-sev">{{ finding.severity }}</span>
                  <span class="lint-problem">{{ finding.problem }}</span>
                  @if (finding.fix) {
                    <span class="lint-fix">{{ finding.fix }}</span>
                  }
                </li>
              }
            </ul>
          }
        }
      </div>

      @if (store.error()) {
        <div class="error-banner">{{ store.error() }}</div>
      }
      @if (docsError()) {
        <div class="error-banner">{{ docsError() }}</div>
      }

      @if (store.report(); as report) {
        <div class="doctor-layout">
          <nav class="section-nav" aria-label="Doctor sections">
            @for (section of report.sections; track section.id) {
              <button
                type="button"
                class="section-nav-item"
                [class.active]="store.activeSection() === section.id"
                [attr.data-severity]="section.severity"
                (click)="selectSection(section.id)"
              >
                <span class="section-nav-label">{{ section.label }}</span>
                <span class="section-nav-headline">{{ section.headline }}</span>
              </button>
            }
          </nav>

          <article class="section-pane">
            <div class="section-pane-actions">
              <button type="button" class="btn btn-secondary" (click)="openRunbook(store.activeSection())">
                Open Runbook
              </button>
            </div>
            @switch (store.activeSection()) {
              @case ('startup-capabilities') {
                <h4>Startup Capabilities</h4>
                @if (report.startupCapabilities) {
                  <p class="status-line" [attr.data-status]="report.startupCapabilities.status">
                    {{ report.startupCapabilities.status }} · {{ formatTime(report.startupCapabilities.generatedAt) }}
                  </p>
                  <p class="muted">
                    The Setup page goes through these checks one at a time.
                    <button type="button" class="btn btn-secondary" (click)="openSetup()">Open Setup</button>
                  </p>
                  <div class="list">
                    @for (check of report.startupCapabilities.checks; track check.id) {
                      <div class="diagnostic-row" [attr.data-status]="check.status">
                        <strong>{{ check.label }}</strong>
                        <span>{{ check.status }}</span>
                        <p>{{ check.summary }}</p>
                        @if (isProviderCheck(check.id) && needsFix(check)) {
                          <button
                            type="button"
                            class="btn btn-secondary"
                            (click)="selectSection('provider-health')"
                          >Open Provider Health to fix</button>
                        }
                      </div>
                    }
                  </div>
                } @else {
                  <p class="muted">Startup capability report is unavailable.</p>
                }
              }

              @case ('provider-health') {
                <h4>Provider Health</h4>
                @if (loginNotice(); as notice) {
                  <p class="status-line" data-status="ready">{{ notice }}</p>
                }
                @if (loginError(); as error) {
                  <div class="error-banner">{{ error }}</div>
                }
                <div class="list">
                  @for (diagnosis of report.providerDiagnoses; track diagnosis.provider) {
                    <div class="diagnostic-row" [attr.data-status]="diagnosis.overall">
                      <strong>{{ diagnosis.provider }}</strong>
                      <span>{{ providerStatusLabel(diagnosis.overall) }}</span>
                      @if (diagnosis.error) {
                        <p>{{ diagnosis.error }}</p>
                      } @else {
                        <p>{{ diagnosis.probes.length }} probe{{ diagnosis.probes.length === 1 ? '' : 's' }} checked.</p>
                      }
                      @if (diagnosis.recommendations.length > 0) {
                        <ul>
                          @for (recommendation of diagnosis.recommendations; track recommendation) {
                            <li>{{ recommendation }}</li>
                          }
                        </ul>
                      }
                      @if (diagnosis.repairActions.length > 0) {
                        <div class="repair-actions">
                          @for (action of diagnosis.repairActions; track action.kind) {
                            <div class="repair-action" [attr.data-severity]="action.severity">
                              <p class="repair-desc">{{ action.description }}</p>
                              @if (action.command) {
                                <div class="repair-command">
                                  <code>{{ action.command }}</code>
                                  @if (canSignIn(diagnosis.provider, action.kind)) {
                                    <button
                                      type="button"
                                      class="copy-btn"
                                      [appTooltip]="copy('accounts.signIn')"
                                      (click)="signIn(diagnosis.provider)"
                                      [disabled]="signingInProvider() !== null"
                                    >
                                      {{ signingInProvider() === diagnosis.provider ? 'Opening…' : 'Sign in' }}
                                    </button>
                                  }
                                  <button
                                    type="button"
                                    class="copy-btn"
                                    (click)="copyCommand(action.command)"
                                  >
                                    {{ copiedCommand() === action.command ? 'Copied' : 'Copy' }}
                                  </button>
                                </div>
                              }
                            </div>
                          }
                        </div>
                      }
                    </div>
                  }
                </div>
              }

              @case ('cli-health') {
                <app-cli-health-settings-tab />
              }

              @case ('browser-automation') {
                <h4>Browser Automation</h4>
                @if (report.browserAutomation) {
                  <p class="status-line" [attr.data-status]="report.browserAutomation.status">
                    {{ browserAutomationStatusLabel(report.browserAutomation) }} · {{ formatTime(report.browserAutomation.checkedAt) }}
                  </p>
                  <dl class="facts">
                    <div><dt>Browser runtime</dt><dd>{{ report.browserAutomation.runtimeAvailable ? 'Ready' : 'Missing' }}</dd></div>
                    <div><dt>Node runtime</dt><dd>{{ report.browserAutomation.nodeAvailable ? 'Ready' : 'Missing' }}</dd></div>
                    <div><dt>Claude settings</dt><dd>{{ report.browserAutomation.configDetected ? 'Configured' : 'Not configured' }}</dd></div>
                    <div><dt>In-app server</dt><dd>{{ report.browserAutomation.inAppConnected ? 'Connected' : 'Not connected' }}</dd></div>
                    <div><dt>In-app tools</dt><dd>{{ report.browserAutomation.inAppToolCount }}</dd></div>
                  </dl>
                  @if (report.browserAutomation.warnings.length > 0) {
                    <ul class="issue-list">
                      @for (warning of report.browserAutomation.warnings; track warning) {
                        <li>{{ warning }}</li>
                      }
                    </ul>
                  }
                } @else {
                  <p class="muted">Browser automation diagnostics are unavailable.</p>
                }
              }

              @case ('commands-and-skills') {
                <h4>Commands & Skills</h4>
                @if (report.commandDiagnostics.available) {
                  @if (report.commandDiagnostics.diagnostics.length === 0) {
                    <p class="muted">No command diagnostics for this workspace.</p>
                  } @else {
                    <div class="list">
                      @for (diag of report.commandDiagnostics.diagnostics; track $index) {
                        <div class="diagnostic-row" [attr.data-status]="diag.severity">
                          <strong>{{ diag.code }}</strong>
                          <span>{{ diag.severity }}</span>
                          <p>{{ diag.message }}</p>
                        </div>
                      }
                    </div>
                  }
                } @else {
                  <p class="muted">{{ report.commandDiagnostics.reason }}</p>
                }

                @if (report.skillDiagnostics.length === 0) {
                  <p class="muted">No skill diagnostics.</p>
                } @else {
                  <div class="list">
                    @for (diag of report.skillDiagnostics; track $index) {
                      <div class="diagnostic-row" [attr.data-status]="diag.severity">
                        <strong>{{ diag.code }}</strong>
                        <span>{{ diag.severity }}</span>
                        <p>{{ diag.message }}</p>
                        @if (diag.filePath) { <code>{{ diag.filePath }}</code> }
                      </div>
                    }
                  </div>
                }

                @if (report.loopRecipeDiagnostics.length > 0) {
                  <div class="list">
                    @for (diag of report.loopRecipeDiagnostics; track $index) {
                      <div class="diagnostic-row" [attr.data-status]="diag.severity">
                        <strong>Loop recipe: {{ diag.recipe }}</strong>
                        <span>{{ diag.severity }}</span>
                        <p>{{ diag.message }}</p>
                      </div>
                    }
                  </div>
                }
              }

              @case ('instructions') {
                <h4>Instructions</h4>
                @if (approvableTrustRows(report).length > 1) {
                  <button type="button" class="btn btn-secondary" (click)="approveAllTrust(report)" [disabled]="approvingTrust()">
                    {{ approvingTrust() ? 'Approving…' : 'Approve all listed files for this project' }}
                  </button>
                }
                @if (report.instructionDiagnostics.length === 0) {
                  <p class="muted">No instruction diagnostics for this workspace.</p>
                } @else {
                  <div class="list">
                    @for (diag of report.instructionDiagnostics; track $index) {
                      <div class="diagnostic-row" [attr.data-status]="diag.severity">
                        <strong>{{ diag.code }}</strong>
                        <span>{{ diag.severity }}</span>
                        <p>{{ diag.message }}</p>
                        @if (diag.filePath) { <code>{{ diag.filePath }}</code> }
                        @if (diag.code === 'instruction-trust' && diag.sha256 && diag.filePath && diag.scanSeverity !== 'critical') {
                          <p>{{ copy('settingsHints.pinTrust') }}</p>
                          <button
                            type="button"
                            class="btn btn-secondary"
                            [appTooltip]="copy('settingsHints.pinTrust')"
                            (click)="approveTrust(diag.filePath, diag.sha256)"
                            [disabled]="approvingTrust()"
                          >Approve</button>
                        }
                      </div>
                    }
                  </div>
                }
              }

              @case ('operator-artifacts') {
                <h4>Operator Artifacts</h4>
                <p class="muted">Exports are local, redacted, and never uploaded automatically.</p>
                <div class="artifact-actions">
                  <button type="button" class="btn" (click)="exportBundle()" [disabled]="exporting()">
                    {{ exporting() ? 'Exporting...' : 'Export Bundle' }}
                  </button>
                  @if (lastExport(); as result) {
                    <button type="button" class="btn btn-secondary" (click)="revealBundle(result.bundlePath)">
                      Show in Folder
                    </button>
                  }
                </div>
                @if (exportError()) {
                  <div class="error-banner">{{ exportError() }}</div>
                }
                @if (lastExport(); as result) {
                  <div class="export-result">
                    <code>{{ result.bundlePath }}</code>
                    <span>{{ result.bundleBytes }} bytes · {{ result.manifest.files.length }} files</span>
                  </div>
                }
              }
            }
          </article>
        </div>
      } @else if (store.loading()) {
        <p class="muted">Loading Doctor report...</p>
      }
    </section>
  `,
  styleUrl: './doctor-settings-tab.component.scss',
})
export class DoctorSettingsTabComponent implements OnInit {
  protected readonly copy = copyFor;
  protected readonly store = inject(DoctorStore);
  private readonly settings = inject(SettingsStore);

  /**
   * S5 settings lint. Recomputes from the live settings signal, so fixing a
   * value clears its finding without a refresh. No `pathExists` checker is
   * passed: the renderer cannot stat the filesystem, and a guessed "the path is
   * fine" would be worse than staying quiet about it.
   */
  protected readonly settingsReport = computed(() => runSettingsDoctor({
    settings: this.settings.settings() as unknown as Record<string, unknown>,
    metadata: this.settings.metadata,
    defaults: DEFAULT_SETTINGS as unknown as Record<string, unknown>,
  }));
  private readonly ipc = inject(ElectronIpcService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  readonly exporting = signal(false);
  readonly exportError = signal<string | null>(null);
  readonly docsError = signal<string | null>(null);
  readonly lastExport = signal<OperatorArtifactExportResult | null>(null);
  /** The repair command most recently copied to the clipboard (for button feedback). */
  readonly copiedCommand = signal<string | null>(null);
  /** Provider whose sign-in terminal is currently being launched. */
  readonly signingInProvider = signal<string | null>(null);
  readonly loginNotice = signal<string | null>(null);
  readonly loginError = signal<string | null>(null);
  readonly workingDirectory = computed(() => {
    const configured = this.settings.get('defaultWorkingDirectory');
    return configured.trim() ? configured : undefined;
  });

  constructor() {
    this.route.queryParamMap
      .pipe(takeUntilDestroyed())
      .subscribe((params) => {
        const section = params.get('section');
        if (isDoctorSection(section)) {
          this.store.setActiveSection(section);
        }
      });
  }

  ngOnInit(): void {
    void this.refresh();
  }

  /**
   * Copies a Doctor repair-action command preview to the clipboard. The command
   * is only ever a preview the operator runs themselves — it is never executed
   * by the app. Briefly flips the button label to "Copied" for feedback.
   */
  async copyCommand(command: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(command);
      this.copiedCommand.set(command);
      setTimeout(() => {
        if (this.copiedCommand() === command) this.copiedCommand.set(null);
      }, 1500);
    } catch {
      // Clipboard may be unavailable (permissions); the command stays visible
      // for manual selection, so this is a non-fatal best-effort.
    }
  }

  /**
   * Startup checks for a provider CLI. Their repair steps (sign-in, install,
   * shadow-install cleanup) live in Provider Health, so a failing row links
   * there rather than repeating the actions.
   */
  isProviderCheck(checkId: string): boolean {
    return checkId.startsWith('provider.') && checkId !== 'provider.any';
  }

  /**
   * A check is worth a "fix" link only when it needs attention. A `disabled`
   * check is a tool or feature nobody set up (an uninstalled CLI you never
   * asked for), so there is nothing to fix.
   */
  needsFix(check: StartupCapabilityCheck): boolean {
    return startupCheckNeedsAttention(check);
  }

  /** The Setup page has no title-bar entry while everything is ready, so Doctor links to it. */
  openSetup(): void {
    void this.router.navigate(['/setup']);
  }

  /** Auth failures are the repair kinds a one-click sign-in can actually fix. */
  isAuthRepair(kind: string): boolean {
    return kind === 'auth_missing' || kind === 'auth_expired';
  }

  /**
   * Plugin providers own their own auth flow, so the main process has no login
   * command for them — don't offer a button that can only fail.
   */
  canSignIn(provider: string, kind: string): boolean {
    return this.isAuthRepair(kind) && !provider.startsWith('plugin:');
  }

  /**
   * Opens a terminal already running the provider's sign-in command. The login
   * itself is interactive (browser round-trip, TTY prompts), so the app cannot
   * complete it — once the user has, Refresh re-probes and clears the warning
   * without an app restart.
   */
  async signIn(provider: string): Promise<void> {
    this.loginNotice.set(null);
    this.loginError.set(null);
    const api = this.ipc.getApi();
    if (!api?.runProviderLogin) {
      this.loginError.set('Sign-in launcher is unavailable.');
      return;
    }

    this.signingInProvider.set(provider);
    try {
      const response = await api.runProviderLogin(provider);
      if (!response.success) {
        this.loginError.set(response.error?.message ?? 'Failed to open a sign-in terminal.');
        return;
      }
      const data = response.data as { command: string; terminal: string; hint?: string };
      this.loginNotice.set(
        `${data.terminal} opened running \`${data.command}\`. ${data.hint ?? ''} Finish signing in there, then press Refresh.`
          .replace(/\s+/g, ' ')
          .trim(),
      );
    } catch (error) {
      this.loginError.set(error instanceof Error ? error.message : String(error));
    } finally {
      this.signingInProvider.set(null);
    }
  }

  refresh(): Promise<void> {
    return this.store.load({
      workingDirectory: this.workingDirectory(),
      force: true,
    });
  }

  selectSection(section: DoctorSectionId): void {
    this.store.setActiveSection(section);
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { tab: 'doctor', section },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  /** WS12: pending state for trust approvals. */
  readonly approvingTrust = signal(false);

  /** Trust rows that can be pinned (critical scanner findings are not one-click approvable). */
  approvableTrustRows(report: { instructionDiagnostics: { code: string; filePath?: string; sha256?: string; scanSeverity?: string }[] }): { path: string; sha256: string }[] {
    return report.instructionDiagnostics
      .filter((d) => d.code === 'instruction-trust' && d.filePath && d.sha256 && d.scanSeverity !== 'critical')
      .map((d) => ({ path: d.filePath as string, sha256: d.sha256 as string }));
  }

  async approveTrust(path: string, sha256: string): Promise<void> {
    await this.approveTrustFiles([{ path, sha256 }]);
  }

  async approveAllTrust(report: { instructionDiagnostics: { code: string; filePath?: string; sha256?: string; scanSeverity?: string }[] }): Promise<void> {
    await this.approveTrustFiles(this.approvableTrustRows(report));
  }

  private async approveTrustFiles(files: { path: string; sha256: string }[]): Promise<void> {
    if (files.length === 0) return;
    const api = this.ipc.getApi();
    if (!api?.instructionTrustApprove) return;
    this.approvingTrust.set(true);
    try {
      await api.instructionTrustApprove(files);
      // Re-collect so approved rows disappear from the list.
      await this.store.load({ workingDirectory: this.workingDirectory(), force: true });
    } finally {
      this.approvingTrust.set(false);
    }
  }

  async exportBundle(): Promise<void> {
    this.exporting.set(true);
    this.exportError.set(null);
    try {
      const result = await this.store.exportBundle({
        workingDirectory: this.workingDirectory(),
        force: true,
      });
      this.lastExport.set(result);
    } catch (error) {
      this.exportError.set(error instanceof Error ? error.message : String(error));
    } finally {
      this.exporting.set(false);
    }
  }

  async revealBundle(bundlePath: string): Promise<void> {
    try {
      await this.store.revealBundle(bundlePath);
    } catch (error) {
      this.exportError.set(error instanceof Error ? error.message : String(error));
    }
  }

  async openRunbook(section: DoctorSectionId): Promise<void> {
    this.docsError.set(null);
    const api = this.ipc.getApi();
    if (!api?.openDocsFile) {
      this.docsError.set('Documentation opener is unavailable.');
      return;
    }

    const response = await api.openDocsFile(RUNBOOK_BY_SECTION[section]);
    if (!response.success) {
      this.docsError.set(response.error?.message ?? 'Failed to open runbook.');
    }
  }

  formatTime(timestamp: number): string {
    return new Date(timestamp).toLocaleString();
  }

  /**
   * Humanizes a provider's overall health for display. A `not-installed`
   * provider is a neutral, optional state (no subscription / not used) — it is
   * shown as "not installed" rather than an alarming raw status token.
   */
  providerStatusLabel(overall: string): string {
    return overall === 'not-installed' ? 'not installed' : overall;
  }

  browserAutomationStatusLabel(snapshot: BrowserAutomationHealthSnapshot): string {
    if (!snapshot.configDetected && !snapshot.inAppConfigured) {
      return 'Optional';
    }
    return snapshot.status;
  }
}
