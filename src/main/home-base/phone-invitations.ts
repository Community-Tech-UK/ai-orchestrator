import { randomUUID } from 'node:crypto';
import type { HomeBasePhoneCode } from './home-base-service';

/** A phone has this long to accept before the invitation disappears. */
export const PHONE_INVITATION_TTL_MS = 10 * 60 * 1000;

export interface PhoneInvitation {
  id: string;
  /** The one home base this invitation can pair the phone with. */
  homeBase: string;
  createdAt: number;
  expiresAt: number;
}

export interface PhoneInvitationDeps {
  /** Whether the "Let agents here use my other Harnesses" setting is on. */
  enabled(): boolean;
  /** True only when a phone is already paired with this Harness. */
  hasPairedPhone(): boolean;
  /** Whether `name` is a home base this Harness is paired with. */
  hasHomeBase(name: string): boolean;
  /** Asks that one home base for a phone pairing code, using this Harness's own pairing with it. */
  requestPhoneCode(homeBase: string, actor: string): Promise<HomeBasePhoneCode>;
  /** Tells the paired phones, by push, that an invitation is waiting. Best effort. */
  notify(invitation: PhoneInvitation): void;
  logger: { info(message: string, data?: Record<string, unknown>): void };
  now?: () => number;
}

/**
 * One-tap invitations for a phone that is already paired with this Harness to also pair with a home base, so no
 * code needs scanning. Invitations live in memory only and are listed to the phone over the gateway's signed-in
 * routes. The home base's one-time code is made only when the phone accepts, and goes back only to that phone.
 */
export class PhoneInvitations {
  private readonly pending = new Map<string, PhoneInvitation>();
  private readonly accepting = new Set<string>();

  constructor(private readonly deps: PhoneInvitationDeps) {}

  create(homeBase: string, actor: string): PhoneInvitation {
    if (!this.deps.enabled()) {
      throw new Error('Using other Harnesses is off. Turn on "Let agents here use my other Harnesses" in Settings first.');
    }
    if (!this.deps.hasPairedPhone()) {
      throw new Error('No phone is paired with this Harness yet, so there is no one to invite. Pair the phone here first.');
    }
    if (!this.deps.hasHomeBase(homeBase)) {
      throw new Error(`No home base called ${homeBase.trim()} is paired. List them with: aio-mcp home-base list`);
    }
    const now = this.now();
    const invitation: PhoneInvitation = {
      id: randomUUID(),
      homeBase: homeBase.trim(),
      createdAt: now,
      expiresAt: now + PHONE_INVITATION_TTL_MS,
    };
    this.pending.set(invitation.id, invitation);
    this.deps.logger.info('Invited the phone to pair with a home base', {
      homeBase: invitation.homeBase,
      invitationId: invitation.id,
      requestedBy: actor,
    });
    this.deps.notify(invitation);
    return invitation;
  }

  /** What is waiting for the phone now. Expired invitations are gone. */
  list(): PhoneInvitation[] {
    this.prune();
    return [...this.pending.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  /** Pairs the phone with the invitation's home base only. Returns undefined when it is unknown, used or expired. */
  async accept(id: string): Promise<HomeBasePhoneCode | undefined> {
    this.prune();
    const invitation = this.pending.get(id);
    if (!invitation || this.accepting.has(id)) return undefined;
    // Asked for before the invitation is used up, so a home base that is off or unreachable lets the phone try again.
    // One request at a time per invitation, so a second tap does not leave a spare code behind.
    this.accepting.add(id);
    let code: HomeBasePhoneCode;
    try {
      code = await this.deps.requestPhoneCode(invitation.homeBase, `phone invitation ${invitation.id}`);
    } finally {
      this.accepting.delete(id);
    }
    if (!this.pending.delete(id)) return undefined;
    this.deps.logger.info('The phone accepted an invitation to pair with a home base', {
      homeBase: invitation.homeBase,
      invitationId: invitation.id,
    });
    return code;
  }

  decline(id: string): boolean {
    this.prune();
    const removed = this.pending.delete(id);
    if (removed) this.deps.logger.info('The phone declined an invitation to pair with a home base', { invitationId: id });
    return removed;
  }

  private prune(): void {
    const now = this.now();
    for (const [id, invitation] of this.pending) {
      if (invitation.expiresAt <= now) this.pending.delete(id);
    }
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }
}
