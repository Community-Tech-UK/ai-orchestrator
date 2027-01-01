/**
 * Cross-Session Messaging Settings Tab
 *
 * Global controls for the cross-session messaging feature (see
 * `src/main/instance/cross-session-messaging.ts`). The safe `set_setting` tool
 * refuses these settings (see `settings-control-policy.ts`); James changes them
 * here, or through the privileged settings command when he asks.
 */

import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { SettingsStore } from '../../core/state/settings.store';
import { SettingsCardComponent } from './ui/settings-card.component';
import { InlineHelpComponent } from '../../shared/help/inline-help.component';

@Component({
  selector: 'app-cross-session-messaging-settings-tab',
  standalone: true,
  imports: [SettingsCardComponent, InlineHelpComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './cross-session-messaging-settings-tab.component.html',
  styleUrl: './cross-session-messaging-settings-tab.component.scss',
})
export class CrossSessionMessagingSettingsTabComponent {
  protected readonly store = inject(SettingsStore);

  protected readonly settings = computed(() => this.store.get('interSessionMessaging'));

  async toggleEnabled(): Promise<void> {
    const current = this.settings();
    await this.store.set('interSessionMessaging', { ...current, enabled: !current.enabled });
  }

  async toggleAllowCrossProject(): Promise<void> {
    const current = this.settings();
    await this.store.set('interSessionMessaging', {
      ...current,
      allowCrossProject: !current.allowCrossProject,
    });
  }

  async setMaxHops(value: string): Promise<void> {
    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed) || parsed < 0) return;
    const current = this.settings();
    await this.store.set('interSessionMessaging', { ...current, maxHops: parsed });
  }

  async setRateLimitPerMinute(value: string): Promise<void> {
    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed) || parsed < 1) return;
    const current = this.settings();
    await this.store.set('interSessionMessaging', {
      ...current,
      rateLimitPerMinute: parsed,
    });
  }
}
