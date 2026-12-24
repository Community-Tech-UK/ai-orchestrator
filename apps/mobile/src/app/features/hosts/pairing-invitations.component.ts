import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, signal, untracked } from '@angular/core';
import { GatewayClient } from '../../core/gateway-client.service';
import { HostStore } from '../../core/host-store';
import type { MobilePairingInvitationAcceptResponse, MobilePairingInvitationDto } from '../../core/models';
import { PairingError, pairWithHost, validatePairingPayload } from '../../core/pairing';

const REFRESH_MS = 15_000;

/** Turns the address and one-time code a host hands back into the pairing details the phone uses. */
export function invitationPairingDetails(reply: MobilePairingInvitationAcceptResponse) {
  let url: URL;
  try { url = new URL(reply.baseUrl); } catch { throw new PairingError('The invitation had an address this phone cannot use.'); }
  const result = validatePairingPayload({
    v: 1,
    host: url.hostname,
    port: Number(url.port),
    pairingToken: reply.pairingToken,
    secure: url.protocol === 'https:',
  });
  if (!result.payload) throw new PairingError('The invitation had an address this phone cannot use.');
  return result.payload;
}

/**
 * One-tap invitations from the selected host to pair this phone with another of James's Harnesses, so no code is
 * scanned. Accepting asks the selected host for a one-time code for that one home base and pairs with it at once.
 */
@Component({
  standalone: true,
  selector: 'app-pairing-invitations',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (invitations().length > 0) {
      <section class="invitations" aria-labelledby="invitations-heading">
        <h2 id="invitations-heading">Invitations to pair</h2>
        <ul>
          @for (invitation of invitations(); track invitation.id) {
            <li>
              <p><strong>{{ invitation.homeBaseName }}</strong> would like to pair with this phone. It runs out in a few minutes.</p>
              <div class="invitation-actions">
                <button type="button" class="decline" [disabled]="busy()" (click)="decline(invitation)">Not now</button>
                <button type="button" class="accept mobile-primary-button" [disabled]="busy()" (click)="accept(invitation)">
                  {{ busy() === invitation.id ? 'Pairing…' : 'Pair' }}
                </button>
              </div>
            </li>
          }
        </ul>
      </section>
    }
    @if (notice()) {
      <p class="invitation-notice" role="alert">{{ notice() }}</p>
    }
  `,
  styles: [
    `
      .invitations { display: grid; gap: var(--space-3); padding: var(--space-4); border: 1px solid var(--separator-strong); border-radius: var(--radius-md); }
      .invitations h2, .invitations p { margin: 0; }
      .invitations ul { display: grid; gap: var(--space-3); margin: 0; padding: 0; list-style: none; }
      .invitations li { display: grid; gap: var(--space-2); overflow-wrap: anywhere; }
      .invitation-actions { display: flex; gap: var(--space-3); }
      .invitation-actions button { flex: 1; min-height: 48px; }
      .decline { border: 1px solid var(--separator); border-radius: var(--radius-md); background: var(--surface-raised); color: var(--text); font: inherit; }
      .invitation-notice { margin: 0; color: var(--accent-error); font-size: var(--font-size-sm); line-height: var(--line-height-normal); }
    `,
  ],
})
export class PairingInvitationsComponent {
  private readonly gateway = inject(GatewayClient);
  private readonly hostStore = inject(HostStore);

  protected readonly invitations = signal<MobilePairingInvitationDto[]>([]);
  /** The id being accepted, so only that row shows progress. */
  protected readonly busy = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);

  constructor() {
    // Look again whenever the selected host changes; a host that is not reachable simply has nothing to show.
    effect(() => {
      this.hostStore.activeHost();
      untracked(() => { void this.refresh(); });
    });
    // An invitation can arrive while this screen is open, and an unanswered one runs out after ten minutes.
    const timer = setInterval(() => { if (!this.busy()) void this.refresh(); }, REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  async refresh(): Promise<void> {
    const hostId = this.hostStore.activeHost()?.id;
    if (!hostId) {
      this.invitations.set([]);
      return;
    }
    try {
      const listed = await this.gateway.pairingInvitations();
      if (this.hostStore.activeHost()?.id === hostId) this.invitations.set(listed);
    } catch {
      if (this.hostStore.activeHost()?.id === hostId) this.invitations.set([]);
    }
  }

  protected async accept(invitation: MobilePairingInvitationDto): Promise<void> {
    if (this.busy()) return;
    this.busy.set(invitation.id);
    this.notice.set(null);
    try {
      const reply = await this.gateway.acceptPairingInvitation(invitation.id);
      const details = invitationPairingDetails(reply);
      const result = await pairWithHost(details.host, details.port, details.pairingToken, 'iPhone', details.secure);
      // The selected host stays selected: the phone gains the home base without losing the one it is using.
      await this.hostStore.addHost({
        id: result.deviceId,
        name: result.hostName || reply.homeBase,
        host: details.host,
        port: details.port,
        token: result.token,
        secure: details.secure,
        addedAt: Date.now(),
      }).catch(() => { throw new Error('This phone could not save the pairing. Send it a new invitation to try again.'); });
      this.invitations.update((all) => all.filter((item) => item.id !== invitation.id));
    } catch (error) {
      this.notice.set(error instanceof Error && error.message
        ? error.message
        : 'Could not pair with that Harness. Try again.');
      void this.refresh();
    } finally {
      this.busy.set(null);
    }
  }

  protected async decline(invitation: MobilePairingInvitationDto): Promise<void> {
    if (this.busy()) return;
    this.notice.set(null);
    try {
      await this.gateway.declinePairingInvitation(invitation.id);
    } catch {
      // Already gone or unreachable: either way it is not wanted, so take it off this screen.
    }
    this.invitations.update((all) => all.filter((item) => item.id !== invitation.id));
  }
}
