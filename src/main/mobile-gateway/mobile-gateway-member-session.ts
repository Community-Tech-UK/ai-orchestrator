/**
 * How a phone-app member's session is set up.
 *
 * The gateway decides where it runs, in which folder and on which accounts,
 * from the settings the owner saved for that person. Whatever the phone sends
 * for those is ignored, so a member cannot reach the owner's folders, other
 * workers or other accounts. The session never runs on this Mac: it is placed
 * on the person's own worker, and if that worker is offline it fails to start.
 */
import type { FileAttachment, InstanceCreateConfig } from '../../shared/types/instance.types';
import type { MobileMemberProfile } from '../../shared/types/mobile-gateway.types';
import type { ReasoningEffort } from '../../shared/types/provider.types';
import { LEGACY_ACCOUNT_PROFILE_ID } from '../../shared/types/provider-account.types';
import { MOBILE_PROFILE_METADATA_KEY } from '../../shared/utils/mobile-profile-stamp';
import type { QuotaAccountProfile } from '../../shared/utils/provider-quota-account-sections';

/** The providers a member may use: the ones whose accounts the owner can fence. */
const MEMBER_PROVIDERS = ['claude', 'codex'] as const;
type MemberProvider = (typeof MEMBER_PROVIDERS)[number];

export class MobileSessionRequestError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
    this.name = 'MobileSessionRequestError';
  }
}

export interface MobileMemberCreateRequest {
  /** What the phone asked for. `auto` and unset both mean Claude. */
  provider?: string;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  initialPrompt?: string;
  attachments?: FileAttachment[];
}

function memberProvider(requested: string | undefined): MemberProvider {
  if (requested === undefined || requested === 'auto') return 'claude';
  if ((MEMBER_PROVIDERS as readonly string[]).includes(requested)) return requested as MemberProvider;
  throw new MobileSessionRequestError(400, 'Choose Claude or Codex.');
}

/** The session settings Harness applies to everything a member starts. */
export function buildMemberCreateConfig(
  member: MobileMemberProfile,
  request: MobileMemberCreateRequest,
  accounts: readonly QuotaAccountProfile[],
): InstanceCreateConfig {
  const session = member.session;
  if (!session) {
    throw new MobileSessionRequestError(
      409,
      'Sessions are not set up for you yet. Ask the person who runs this Mac to choose a computer, a folder and an account for you.',
    );
  }
  const provider = memberProvider(request.provider);
  const hasAccount = accounts.some(
    (account) => account.provider === provider
      && account.enabled
      && session.allowedAccounts.some((allowed) => allowed.provider === provider && allowed.id === account.id),
  );
  if (!hasAccount) {
    throw new MobileSessionRequestError(409, `No ${provider === 'claude' ? 'Claude' : 'Codex'} account is set up for you yet.`);
  }
  return {
    ...memberSessionPolicy(member, provider),
    // Naming the worker makes a session fail to start when it is offline, rather than run here.
    forceNodeId: session.workerNodeId,
    provider,
    initialPrompt: request.initialPrompt,
    attachments: request.attachments,
    modelOverride: request.model,
    reasoningEffort: request.reasoningEffort,
  };
}

/** Whether the owner allows this person any account of that provider. */
export function memberAllowsProvider(member: MobileMemberProfile, provider: string | undefined): boolean {
  return member.session?.allowedAccounts.some((account) => account.provider === provider) ?? false;
}

/**
 * Whether the owner ticked this account. For resuming on the account a conversation ran on, which routing does not
 * check against the fence; a session with none recorded ran on the default one.
 */
export function memberAllowsAccount(member: MobileMemberProfile, provider: string | undefined, accountProfileId: string | undefined): boolean {
  const id = accountProfileId ?? LEGACY_ACCOUNT_PROFILE_ID;
  return member.session?.allowedAccounts.some((account) => account.provider === provider && account.id === id) ?? false;
}

/**
 * What every session of this member carries, however it starts (new, restored
 * or woken): their stamp, their account fence for the session's provider, the folder currently saved for
 * them (a restored or revived session must not keep an older folder), and no
 * approval prompts, since the separate login on the worker is the protection
 * and Codex has no approval step to offer. They never fail over to another
 * provider: the account fence is per provider.
 */
export type MemberSessionPolicy = Pick<
  InstanceCreateConfig,
  'metadata' | 'yoloMode' | 'allowedAccountProfileIds' | 'workingDirectory' | 'failoverProviders'
>;

export function memberSessionPolicy(member: MobileMemberProfile, provider: string | undefined): MemberSessionPolicy {
  const session = member.session;
  if (!session) throw new MobileSessionRequestError(409, 'Sessions are not set up for this person yet.');
  // Account routing reads an empty list as "any account", so no account for this provider means no session.
  if (!memberAllowsProvider(member, provider)) {
    throw new MobileSessionRequestError(409, 'This person is not allowed an account for this session.');
  }
  return {
    workingDirectory: session.workingDirectory,
    metadata: { [MOBILE_PROFILE_METADATA_KEY]: member.profileId },
    yoloMode: true,
    failoverProviders: [],
    // Only this provider's accounts: the default Claude and Codex accounts share an id, so a bare list of ids
    // would let a session fenced to one use the other.
    allowedAccountProfileIds: session.allowedAccounts
      .filter((account) => account.provider === provider)
      .map((account) => account.id),
  };
}
