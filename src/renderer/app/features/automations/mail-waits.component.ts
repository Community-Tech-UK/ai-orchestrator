import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, viewChild } from '@angular/core';
import type { MailWaitView } from '../../../../shared/types/mail-watch.types';
import { InstanceStore } from '../../core/state/instance.store';
import { MailWatchStore } from './mail-watch.store';
import { waitLine, waitOwner } from './mail-watch-wording';

/** Sessions waiting for an email, and which paired computers may wait on which folders. */
@Component({
  selector: 'app-mail-waits',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './mail-watch-section.component.css',
  template: `
    <section class="part" aria-labelledby="mail-waits-title">
      <h3 id="mail-waits-title" tabindex="-1" #heading>Sessions waiting for an email</h3>
      @if (waits().length === 0) { <p>None at the moment. A session asks for one itself when it needs an email to carry on.</p> }
      <ul>
        @for (wait of waits(); track wait.watchId) {
          <li class="row">
            <strong>{{ owner(wait) }}</strong>
            <p>{{ line(wait) }}</p>
            <div class="actions">
              <button class="btn" type="button" [attr.aria-label]="'Cancel wait: ' + owner(wait) + ', ' + wait.mailbox" [attr.aria-disabled]="store.isBusy(wait.watchId) || null" (click)="cancel(wait)">{{ store.isBusy(wait.watchId) ? 'Ending…' : 'Cancel wait' }}</button>
              <span>The session won't be given the email.</span>
            </div>
            @if (store.failure(wait.watchId); as problem) { <p class="error" role="alert">{{ problem }}</p> }
          </li>
        }
      </ul>
    </section>
    @if (devices().length > 0 && store.localFolders().length > 0) {
      <section class="part" aria-labelledby="mail-devices-title">
        <h3 id="mail-devices-title">Paired computers</h3>
        <p>Choose which folders sessions on each computer may wait on. They can't read the folder itself. Taking access away ends any wait they have there.</p>
        @for (device of devices(); track device.deviceId) {
          <fieldset class="row">
            <legend>{{ device.label }}</legend>
            @for (folder of store.localFolders(); track folder.scopeRef) {
              <label class="check">
                <input type="checkbox" [checked]="device.folders.includes(folder.scopeRef)" [attr.aria-disabled]="store.isBusy(device.deviceId) || null" (change)="allow(device.deviceId, folder.scopeRef, $event)" />
                <span>{{ folder.label }}</span>
              </label>
            }
            @if (store.failure(device.deviceId); as problem) { <p class="error" role="alert">{{ problem }}</p> }
          </fieldset>
        }
      </section>
    }
  `,
})
export class MailWaitsComponent {
  protected readonly store = inject(MailWatchStore);
  private readonly instances = inject(InstanceStore);
  private readonly heading = viewChild.required<ElementRef<HTMLElement>>('heading');

  protected readonly waits = computed(() => this.store.overview()?.waits ?? []);
  protected readonly devices = computed(() => this.store.overview()?.devices ?? []);
  protected readonly line = waitLine;

  protected owner(wait: MailWaitView): string {
    return waitOwner(wait, (id) => this.instances.getInstance(id)?.displayName);
  }

  protected async cancel(wait: MailWaitView): Promise<void> {
    if (await this.store.act(wait.watchId, { action: 'cancel', watchId: wait.watchId })) this.heading().nativeElement.focus();
  }

  protected async allow(deviceId: string, scopeRef: string, event: Event): Promise<void> {
    const box = event.target as HTMLInputElement;
    const allowed = box.checked;
    // The box has already changed itself, so a refusal has to put it back.
    if (!(await this.store.act(deviceId, { action: 'device-access', deviceId, scopeRef, allowed }))) box.checked = !allowed;
  }
}
