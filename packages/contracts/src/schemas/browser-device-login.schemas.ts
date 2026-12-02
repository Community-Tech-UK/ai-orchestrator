import type { BrowserApprovalRequest } from '../types/browser.types';
import { z } from 'zod';

const id = z.string().min(1).max(200);
/** The one website each tool's device code may be entered on. */
const DEVICE_LOGIN_ORIGINS = ['https://auth.openai.com', 'https://github.com'] as const;
const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
/** Public requests contain references only; authority is supplied by authenticated transport. */
export const BrowserStartDeviceLoginRequestSchema = z.union([
  // A tool signing in on a native worker node. Left out, the tool is Codex (the original and only tool for a while).
  z.object({
    provider: z.enum(['codex', 'copilot']).default('codex'),
    nodeId: id,
    profileId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/).refine(value => value !== 'legacy'),
  }).strict(),
  // A command-line tool signed in on the computer Harness runs on. The provider names the tool; the command, the page
  // and the account all come from Harness.
  z.object({ provider: z.enum(['github']) }).strict(),
]);
export const BrowserReadDeviceLoginRequestSchema = z.object({ loginHandle: z.uuid() }).strict();
export const BrowserCancelDeviceLoginRequestSchema = z.object({ loginHandle: z.uuid() }).strict();
export const BrowserFillDeviceLoginRequestSchema = z.object({
  loginHandle: z.uuid(), profileId: id, targetId: id,
}).strict();

/** Non-secret bindings supplied by the authenticated native and browser owners. */
export const BrowserDeviceLoginMetadataSchema = z.object({
  operationHandle: id,
  ownerSessionId: id,
  ownerGeneration: id,
  nativeNodeId: id,
  nativeProfileId: id,
  nativeComputerName: z.string().min(1).max(500),
  browserNodeId: id,
  browserProfileId: id,
  browserComputerName: z.string().min(1).max(500),
  targetId: id,
  origin: z.enum(DEVICE_LOGIN_ORIGINS),
  /** Codex accounts are named by email, Copilot accounts by GitHub login. */
  expectedIdentity: z.union([z.string().email().max(320), z.string().regex(GITHUB_LOGIN)]),
  extensionInstanceId: id,
  extensionGeneration: id,
  documentId: id,
  expiresAt: z.number().int().positive(),
  sessionName: z.string().min(1).max(500).optional(),
}).strict().refine(value => (value.origin === 'https://github.com') === GITHUB_LOGIN.test(value.expectedIdentity),
  { message: 'The identity must be the kind this website signs in.' });

export const BrowserDeviceLoginChoiceSchema = z.object({ permission: z.literal('operation') }).strict();

/** Device consent cannot masquerade as a vault approval or broader browser grant. */
export function validateDeviceLoginApproval(value: BrowserApprovalRequest, ctx: z.RefinementCtx): void {
  if (value.deviceLogin) {
    const device = value.deviceLogin;
    const grant = value.proposedGrant;
    if (value.credentialAccess || value.grantId || value.instanceId !== device.ownerSessionId ||
      value.profileId !== device.browserProfileId || value.targetId !== device.targetId ||
      value.origin !== device.origin || value.expiresAt !== device.expiresAt ||
      value.toolName !== 'browser.fill_device_login' || value.action !== 'fill_device_login' || value.actionClass !== 'credential' ||
      value.url && value.url !== device.origin || value.selector || value.elementContext || value.filePath || value.detectedFileType ||
      grant.mode !== 'per_action' || grant.autonomous || grant.allowExternalNavigation || grant.uploadRoots ||
      grant.nodeId && grant.nodeId !== device.browserNodeId ||
      grant.allowedActionClasses.length !== 1 || grant.allowedActionClasses[0] !== 'credential' ||
      grant.allowedOrigins.length !== 1 || grant.allowedOrigins[0].scheme !== 'https' ||
      grant.allowedOrigins[0].hostPattern !== new URL(device.origin).hostname || grant.allowedOrigins[0].includeSubdomains || grant.allowedOrigins[0].port) {
      ctx.addIssue({ code: 'custom', message: 'Device sign-in approval must match exactly one operation and its browser destination.' });
    }
  }
}
