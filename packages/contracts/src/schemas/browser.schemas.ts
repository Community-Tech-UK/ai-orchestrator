import { BrowserDeviceLoginChoiceSchema, BrowserDeviceLoginMetadataSchema, validateDeviceLoginApproval } from './browser-device-login.schemas';
import { BrowserSecretRecoveryChoiceSchema, BrowserSecretRecoveryMetadataSchema, BrowserSecretRecoveryProgressSchema, validateSecretRecoveryApproval } from './browser-secret-recovery.schemas';
export { BrowserSecretRecoveryChoiceSchema, BrowserSecretRecoveryMetadataSchema, BrowserSecretRecoveryProgressSchema, BrowserRecoverSecretObservationRequestSchema } from './browser-secret-recovery.schemas';
export { BrowserDeviceLoginChoiceSchema, BrowserDeviceLoginMetadataSchema, BrowserStartDeviceLoginRequestSchema, BrowserReadDeviceLoginRequestSchema, BrowserCancelDeviceLoginRequestSchema, BrowserFillDeviceLoginRequestSchema } from './browser-device-login.schemas';
import { z } from 'zod';
import { PERSISTENT_BROWSER_GRANT_EXPIRES_AT } from '../types/browser.types';
import { BrowserCredentialAccessChoiceSchema, BrowserCredentialAccessMetadataSchema } from './browser-credential-access.schemas';
import { BrowserStatedReasonSchema } from './browser-stated-reason.schemas';
export { BrowserRequestCredentialAccessSchema, BrowserCredentialAccessLookupSchema, BrowserCredentialAccessChoiceSchema, BrowserCredentialAccessMetadataSchema, MAX_REMEMBER_CREDENTIAL_ACCESS_MS, TASK_CREDENTIAL_ACCESS_MS } from './browser-credential-access.schemas';
import {
  BrowserAccessibilityNodeSchema,
  BrowserElementCandidateSchema,
  BrowserEvaluateResultSchema,
  BrowserSelectOptionSchema,
} from './browser-interaction.schemas';
import {
  BrowserControlVerifyExpectationSchema,
  elementUidSchema,
  requireSelectorOrUid,
} from './browser-control-action.schemas';
const idSchema = z.string().min(1).max(200);
const urlSchema = z.string().min(1).max(2000);
const optionalUrlSchema = urlSchema.optional();
const webUrlSchema = urlSchema.refine((value) => {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}, 'Browser Gateway existing tabs must use http or https URLs.');

export const BrowserActionClassSchema = z.enum([
  'read',
  'navigate',
  'input',
  'credential',
  'file-upload',
  'file-download',
  'submit',
  'destructive',
  'financial_identity', 'sensitive_identity',
  'payment',
  'unknown',
]);
export type BrowserActionClass = z.infer<typeof BrowserActionClassSchema>;

export const BrowserProfileModeSchema = z.enum(['session', 'isolated']);
export const BrowserProfileBrowserSchema = z.literal('chrome');
export const BrowserProfileStatusSchema = z.enum([
  'stopped',
  'starting',
  'running',
  'stopping',
  'locked',
  'error',
]);
export const BrowserTargetModeSchema = z.enum([
  'session',
  'isolated',
  'existing-tab',
]);
export const BrowserTargetDriverSchema = z.enum([
  'chrome-devtools-mcp',
  'cdp',
  'playwright',
  'extension',
]);
export const BrowserTargetStatusSchema = z.enum([
  'available',
  'selected',
  'busy',
  'closed',
  'error',
]);
export const BrowserTargetInspectionStateSchema = z.enum([
  'readable',
  'secret_tainted',
  'inspection_unavailable',
]);
export type BrowserTargetInspectionState = z.infer<typeof BrowserTargetInspectionStateSchema>;
export const BrowserGatewayDecisionSchema = z.enum([
  'allowed',
  'denied',
  'requires_user',
]);
export const BrowserGatewayOutcomeSchema = z.enum([
  'not_run',
  'succeeded',
  'failed',
]);
export const BrowserGrantModeSchema = z.enum([
  'per_action',
  'session',
  'autonomous',
  'persistent',
]);
export type BrowserGrantMode = z.infer<typeof BrowserGrantModeSchema>;
export const BrowserApprovalRequestStatusSchema = z.enum([
  'pending',
  'approved',
  'denied',
  'expired',
]);
export type BrowserApprovalRequestStatus = z.infer<typeof BrowserApprovalRequestStatusSchema>;
export const BrowserManualStepKindSchema = z.enum([
  'manual_review',
  'login',
  'captcha',
  'two_factor',
]);
export type BrowserManualStepKind = z.infer<typeof BrowserManualStepKindSchema>;
export const BrowserProviderSchema = z.enum([
  'claude',
  'codex',
  'gemini',
  'antigravity',
  'copilot',
  'cursor',
  'grok',
  'opencode',
  'orchestrator',
]);

export const BrowserAllowedOriginSchema = z
  .object({
    scheme: z.enum(['https', 'http']),
    hostPattern: z.string().min(1).max(255),
    port: z.number().int().min(1).max(65535).optional(),
    includeSubdomains: z.boolean(),
  })
  .strict();
export type BrowserAllowedOrigin = z.infer<typeof BrowserAllowedOriginSchema>;

export const BrowserProfileSchema = z
  .object({
    id: idSchema,
    label: z.string().min(1).max(120),
    mode: BrowserProfileModeSchema,
    browser: BrowserProfileBrowserSchema,
    userDataDir: z.string().min(1).max(2000).optional(),
    allowedOrigins: z.array(BrowserAllowedOriginSchema),
    defaultUrl: optionalUrlSchema,
    executionNodeId: idSchema.optional(),
    status: BrowserProfileStatusSchema,
    debugPort: z.number().int().min(1).max(65535).optional(),
    debugEndpoint: urlSchema.optional(),
    processId: z.number().int().positive().optional(),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    lastLaunchedAt: z.number().int().nonnegative().optional(),
    lastUsedAt: z.number().int().nonnegative().optional(),
    lastLoginCheckAt: z.number().int().nonnegative().optional(),
  })
  .strict();
export type BrowserProfile = z.infer<typeof BrowserProfileSchema>;

export const BrowserTargetSchema = z
  .object({
    id: idSchema,
    profileId: idSchema.optional(),
    pageId: idSchema.optional(),
    driverTargetId: idSchema.optional(),
    mode: BrowserTargetModeSchema,
    nodeId: idSchema.optional(),
    nodeName: z.string().min(1).max(120).optional(),
    title: z.string().min(1).max(500).optional(),
    url: optionalUrlSchema,
    origin: z.string().min(1).max(2000).optional(),
    driver: BrowserTargetDriverSchema,
    status: BrowserTargetStatusSchema,
    lastSeenAt: z.number().int().nonnegative(),
    lastConfirmedAt: z.number().int().nonnegative().optional(),
    stale: z.boolean().optional(),
    targetId: idSchema.optional(),
    inspectionState: BrowserTargetInspectionStateSchema.optional(),
    textUnavailableReason: z.string().min(1).max(200).optional(),
    windowId: z.number().int().optional(),
    tabIndex: z.number().int().nonnegative().optional(),
    pinned: z.boolean().optional(),
    active: z.boolean().optional(),
  })
  .strict();
export type BrowserTarget = z.infer<typeof BrowserTargetSchema>;

export const BrowserElementContextSchema = z
  .object({
    role: z.string().min(1).max(120).optional(),
    accessibleName: z.string().min(1).max(500).optional(),
    visibleText: z.string().min(1).max(2000).optional(),
    inputType: z.string().min(1).max(120).optional(),
    inputName: z.string().min(1).max(500).optional(),
    placeholder: z.string().min(1).max(500).optional(),
    label: z.string().min(1).max(500).optional(),
    formAction: optionalUrlSchema,
    attributes: z.record(z.string(), z.string().max(1000)).optional(),
    nearbyText: z.string().min(1).max(2000).optional(),
  })
  .strict();
export type BrowserElementContext = z.infer<typeof BrowserElementContextSchema>;

export const BrowserGrantProposalSchema = z
  .object({
    mode: BrowserGrantModeSchema,
    nodeId: idSchema.optional(),
    allowedOrigins: z.array(BrowserAllowedOriginSchema).min(1),
    allowedActionClasses: z.array(BrowserActionClassSchema).min(1),
    allowExternalNavigation: z.boolean(),
    uploadRoots: z.array(z.string().min(1).max(2000)).optional(),
    autonomous: z.boolean(),
  })
  .strict();
export type BrowserGrantProposal = z.infer<typeof BrowserGrantProposalSchema>;

function validatePersistentScope(value: z.infer<typeof BrowserGrantProposalSchema>, ctx: z.RefinementCtx): void {
  if (value.mode !== 'persistent') return;
  if (!value.autonomous || value.allowedOrigins.some(
    (origin) => origin.includeSubdomains || origin.hostPattern.includes('*') || !origin.hostPattern.trim(),
  ) || value.allowedActionClasses.some((action) => ['unknown', 'payment', 'financial_identity', 'sensitive_identity'].includes(action))) {
    ctx.addIssue({ code: 'custom', message: 'Persistent grants require explicit sites, autonomous=true, and grantable action classes.' });
  }
}

export const BrowserPermissionGrantSchema = z
  .object({
    id: idSchema,
    mode: BrowserGrantModeSchema,
    instanceId: idSchema,
    provider: BrowserProviderSchema,
    nodeId: idSchema.optional(),
    profileId: idSchema.optional(),
    targetId: idSchema.optional(),
    allowedOrigins: z.array(BrowserAllowedOriginSchema).min(1),
    allowedActionClasses: z.array(BrowserActionClassSchema).min(1),
    allowExternalNavigation: z.boolean(),
    uploadRoots: z.array(z.string().min(1).max(2000)).optional(),
    autonomous: z.boolean(),
    userApprovedCredentials: z.boolean().optional(),
    requestedBy: z.string().min(1).max(200),
    decidedBy: z.enum(['user', 'timeout', 'revoked']),
    decision: z.enum(['allow', 'deny']),
    reason: z.string().min(1).max(1000).optional(),
    expiresAt: z.number().int().nonnegative(),
    createdAt: z.number().int().nonnegative(),
    revokedAt: z.number().int().nonnegative().optional(),
    consumedAt: z.number().int().nonnegative().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    validatePersistentScope(value, ctx);
    if (value.mode === 'persistent' && (
      value.expiresAt !== PERSISTENT_BROWSER_GRANT_EXPIRES_AT || !value.profileId && !value.nodeId
    )) {
      ctx.addIssue({ code: 'custom', message: 'Persistent browser grants must be scoped to a profile or computer and last until revoked.' });
    }
    if (value.mode === 'autonomous') {
      if (!value.autonomous) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['autonomous'],
          message: 'Autonomous grants must set autonomous=true.',
        });
      }
      if (value.expiresAt - value.createdAt > 86_400_000) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['expiresAt'],
          message: 'Autonomous browser grants cannot exceed 24 hours.',
        });
      }
    }
  });
export type BrowserPermissionGrant = z.infer<typeof BrowserPermissionGrantSchema>;

export const BrowserApprovalRequestSchema = z
  .object({
    id: idSchema,
    requestId: idSchema,
    instanceId: idSchema,
    provider: BrowserProviderSchema,
    profileId: idSchema,
    targetId: idSchema.optional(),
    toolName: z.string().min(1).max(200),
    action: z.string().min(1).max(120),
    actionClass: BrowserActionClassSchema,
    origin: z.string().min(1).max(2000).optional(),
    url: optionalUrlSchema,
    selector: z.string().min(1).max(2000).optional(),
    elementContext: BrowserElementContextSchema.optional(),
    filePath: z.string().min(1).max(2000).optional(),
    detectedFileType: z.string().min(1).max(120).optional(),
    credentialAccess: BrowserCredentialAccessMetadataSchema.optional(),
    deviceLogin: BrowserDeviceLoginMetadataSchema.optional(),
    secretRecovery: BrowserSecretRecoveryMetadataSchema.optional(),
    secretRecoveryProgress: BrowserSecretRecoveryProgressSchema.optional(),
    requestReason: BrowserStatedReasonSchema.optional(),
    computerId: idSchema.optional(),
    proposedGrant: BrowserGrantProposalSchema,
    status: BrowserApprovalRequestStatusSchema,
    grantId: idSchema.optional(),
    createdAt: z.number().int().nonnegative(),
    expiresAt: z.number().int().nonnegative(),
    decidedAt: z.number().int().nonnegative().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    validateDeviceLoginApproval(value, ctx);
    validateSecretRecoveryApproval(value, ctx);
    if (value.id !== value.requestId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['requestId'],
        message: 'Browser approval id and requestId must match.',
      });
    }
  });
export type BrowserApprovalRequest = z.infer<typeof BrowserApprovalRequestSchema>;

export const BrowserAuditEntrySchema = z
  .object({
    id: idSchema,
    instanceId: idSchema.optional(),
    provider: z.string().min(1).max(100),
    profileId: idSchema.optional(),
    targetId: idSchema.optional(),
    action: z.string().min(1).max(120),
    toolName: z.string().min(1).max(200),
    actionClass: BrowserActionClassSchema,
    origin: z.string().min(1).max(2000).optional(),
    url: optionalUrlSchema,
    decision: BrowserGatewayDecisionSchema,
    outcome: BrowserGatewayOutcomeSchema,
    summary: z.string().min(1).max(2000),
    /**
     * Safe decision/failure reason code (`<step>:<code>` on the fill failure
     * path, or the operation's self-naming denial code). Redaction-filtered and
     * length-bounded before storage; never carries a value or secret, but may
     * contain short explanatory prose from a denial template.
     */
    reason: z.string().min(1).max(1000).optional(),
    redactionApplied: z.boolean(),
    screenshotArtifactId: idSchema.optional(),
    commandId: idSchema.optional(),
    requestId: idSchema.optional(),
    grantId: idSchema.optional(),
    autonomous: z.boolean().optional(),
    createdAt: z.number().int().nonnegative(),
  })
  .strict();
export type BrowserAuditEntry = z.infer<typeof BrowserAuditEntrySchema>;

export const BrowserGatewayResultSchema = z
  .object({
    decision: BrowserGatewayDecisionSchema,
    outcome: BrowserGatewayOutcomeSchema,
    data: z.unknown().optional(),
    reason: z.string().min(1).max(1000).optional(),
    requestId: idSchema.optional(),
    auditId: idSchema,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.decision === 'allowed' && value.outcome === 'not_run') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['outcome'],
        message: 'Allowed browser gateway results must succeed or fail after running.',
      });
    }
    if (value.decision !== 'allowed' && value.outcome !== 'not_run') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['outcome'],
        message: 'Denied and requires_user browser gateway results must not run.',
      });
    }
    if (value.decision === 'requires_user' && !value.requestId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['requestId'],
        message: 'Browser gateway requires_user results must include requestId.',
      });
    }
  });
export type BrowserGatewayResult = z.infer<typeof BrowserGatewayResultSchema>;

export const BrowserCreateProfileRequestSchema = z
  .object({
    label: z.string().min(1).max(120),
    mode: BrowserProfileModeSchema,
    browser: BrowserProfileBrowserSchema,
    allowedOrigins: z.array(BrowserAllowedOriginSchema),
    defaultUrl: optionalUrlSchema,
  })
  .strict();
export type BrowserCreateProfileRequest = z.infer<typeof BrowserCreateProfileRequestSchema>;

const InventoryTabRefsSchema = z.array(z.object({ windowId: z.number().int(), tabId: z.number().int().nonnegative() }).strict()).max(200);

export const BrowserAttachExistingTabRequestSchema = z
  .object({
    tabId: z.number().int().nonnegative(),
    windowId: z.number().int(),
    url: webUrlSchema,
    title: z.string().min(1).max(500).optional(),
    text: z.string().max(120_000).optional(),
    textUnavailableReason: z.string().min(1).max(200).optional(),
    inspectionState: BrowserTargetInspectionStateSchema.optional(),
    tabIndex: z.number().int().nonnegative().optional(),
    pinned: z.boolean().optional(),
    active: z.boolean().optional(),
    screenshotBase64: z.string().max(2_000_000).optional(),
    capturedAt: z.number().int().nonnegative().optional(),
    allowedOrigins: z.array(BrowserAllowedOriginSchema).optional(),
    extensionOrigin: z.string().min(1).max(200).optional(),
    // Only on the last tab of a full tab inventory: every web tab the extension had open when it finished building the
    // inventory, and the tabs that inventory attached.
    inventory: z.object({ tabs: InventoryTabRefsSchema, attached: InventoryTabRefsSchema }).strict().optional(),
  })
  .strict();
export type BrowserAttachExistingTabRequest = z.infer<typeof BrowserAttachExistingTabRequestSchema>;

export const BrowserDetachExistingTabRequestSchema = z
  .object({
    profileId: idSchema,
    targetId: idSchema,
  })
  .strict();
export type BrowserDetachExistingTabRequest = z.infer<typeof BrowserDetachExistingTabRequestSchema>;

export const BrowserUpdateProfileRequestSchema = z
  .object({
    label: z.string().min(1).max(120).optional(),
    allowedOrigins: z.array(BrowserAllowedOriginSchema).optional(),
    defaultUrl: z.union([urlSchema, z.null()]).optional(),
    executionNodeId: z.union([idSchema, z.null()]).optional(),
  })
  .strict();
export type BrowserUpdateProfileRequest = z.infer<
  typeof BrowserUpdateProfileRequestSchema
>;

export const BrowserUpdateProfilePayloadSchema = BrowserUpdateProfileRequestSchema.extend({
  profileId: idSchema,
}).strict();
export type BrowserUpdateProfilePayload = z.infer<
  typeof BrowserUpdateProfilePayloadSchema
>;

export const BrowserProfileRequestSchema = z
  .object({
    profileId: idSchema,
  })
  .strict();
export type BrowserProfileRequest = z.infer<typeof BrowserProfileRequestSchema>;

export const BrowserListTargetsRequestSchema = z
  .object({
    profileId: idSchema.optional(),
    nodeId: idSchema.optional(),
    computer: z.string().min(1).max(120).optional(),
    refresh: z.boolean().optional(),
  })
  .strict();
export type BrowserListTargetsRequest = z.infer<
  typeof BrowserListTargetsRequestSchema
>;

export const BrowserFindOrOpenRequestSchema = z
  .object({
    url: webUrlSchema.optional(),
    titleHint: z.string().min(1).max(500).optional(),
    nodeId: idSchema.optional(),
    computer: z.string().min(1).max(120).optional(),
    chromeProfile: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
  })
  .strict();
export type BrowserFindOrOpenRequest = z.infer<
  typeof BrowserFindOrOpenRequestSchema
>;

export const BrowserRecoverExtensionRequestSchema = z
  .object({
    nodeId: idSchema.optional(),
    computer: z.string().min(1).max(120).optional(),
  })
  .strict();
export type BrowserRecoverExtensionRequest = z.infer<
  typeof BrowserRecoverExtensionRequestSchema
>;

/**
 * Read-only preflight: choose the best existing logged-in tab for a URL and
 * explain why the alternatives were rejected.
 */
export const BrowserPreflightTargetRequestSchema = z
  .object({
    url: webUrlSchema,
    nodeId: idSchema.optional(),
    computer: z.string().min(1).max(120).optional(),
  })
  .strict();
export type BrowserPreflightTargetRequest = z.infer<
  typeof BrowserPreflightTargetRequestSchema
>;

export const BrowserTargetRequestSchema = z
  .object({
    profileId: idSchema,
    targetId: idSchema,
  })
  .strict();
export type BrowserTargetRequest = z.infer<typeof BrowserTargetRequestSchema>;

export const BrowserCloseTabRequestSchema = BrowserTargetRequestSchema.extend({
  allowCloseLastInWindow: z.boolean().optional(),
}).strict();
export type BrowserCloseTabRequest = z.infer<typeof BrowserCloseTabRequestSchema>;

export const BrowserCloseMatchingRequestSchema = z
  .object({
    profileId: idSchema.optional(),
    nodeId: idSchema.optional(),
    computer: z.string().min(1).max(120).optional(),
    urlContains: z.string().min(1).max(500).optional(),
    titleContains: z.string().min(1).max(500).optional(),
    status: z.literal('closed').optional(),
    includeInspectionUnavailable: z.boolean().optional(),
    includeSecretTainted: z.boolean().optional(),
    allowCloseLastInWindow: z.boolean().optional(),
    maxCount: z.number().int().min(1).max(25).optional(),
    dryRun: z.boolean().optional(),
  })
  .strict()
  .refine(
    (value) => Boolean(value.urlContains || value.titleContains || value.status === 'closed'),
    { message: 'close_matching requires urlContains, titleContains, or status=closed' },
  );
export type BrowserCloseMatchingRequest = z.infer<
  typeof BrowserCloseMatchingRequestSchema
>;

export const BrowserNavigateRequestSchema = BrowserTargetRequestSchema.extend({
  url: urlSchema,
  reason: BrowserStatedReasonSchema.optional(),
}).strict();
export type BrowserNavigateRequest = z.infer<typeof BrowserNavigateRequestSchema>;

export const BrowserReloadRequestSchema = BrowserTargetRequestSchema;
export type BrowserReloadRequest = z.infer<typeof BrowserReloadRequestSchema>;

export const BrowserSnapshotRequestSchema = BrowserTargetRequestSchema.extend({
  // WS11.2 aux extraction goal. Optional and additive: older gateways strip
  // unknown optional fields instead of rejecting them (forward-compat contract).
  extractionHint: z.string().min(1).max(2000).optional(),
}).strict();
export type BrowserSnapshotRequest = z.infer<typeof BrowserSnapshotRequestSchema>;

export const BrowserAssertPersistedExpectationSchema = z
  .object({
    selector: z.string().min(1).max(2000),
    value: z.string().max(4000).optional(),
    selectedLabel: z.string().max(500).optional(),
    checked: z.boolean().optional(),
  })
  .strict();
export type BrowserAssertPersistedExpectation = z.infer<
  typeof BrowserAssertPersistedExpectationSchema
>;

export const BrowserAssertPersistedRequestSchema = BrowserTargetRequestSchema.extend({
  expectations: z.array(BrowserAssertPersistedExpectationSchema).max(50).optional(),
}).strict();
export type BrowserAssertPersistedRequest = z.infer<
  typeof BrowserAssertPersistedRequestSchema
>;

export const BrowserWriteJournalRequestSchema = BrowserTargetRequestSchema.extend({
  limit: z.number().int().min(1).max(200).optional(),
}).strict();
export type BrowserWriteJournalRequest = z.infer<typeof BrowserWriteJournalRequestSchema>;

export const BrowserScreenshotRequestSchema = BrowserTargetRequestSchema.extend({
  maxWidth: z.number().int().min(100).max(4096).optional(),
  maxHeight: z.number().int().min(100).max(4096).optional(),
  fullPage: z.boolean().optional(),
}).strict();
export type BrowserScreenshotRequest = z.infer<
  typeof BrowserScreenshotRequestSchema
>;

export const BrowserWaitForRequestSchema = BrowserTargetRequestSchema.extend({
  selector: z.string().min(1).max(2000).optional(),
  timeoutMs: z.number().int().min(1).max(120_000).optional(),
}).strict();
export type BrowserWaitForRequest = z.infer<typeof BrowserWaitForRequestSchema>;

export const BrowserQueryElementsRequestSchema = BrowserTargetRequestSchema.extend({
  query: z.string().min(1).max(500).optional(),
  limit: z.number().int().min(1).max(100).optional(),
}).strict();
export type BrowserQueryElementsRequest = z.infer<typeof BrowserQueryElementsRequestSchema>;

export const BrowserAccessibilitySnapshotRequestSchema = BrowserTargetRequestSchema.extend({
  // When true (default) only semantically interesting nodes are returned, like
  // the DevTools accessibility tree. Set false for the full tree.
  interestingOnly: z.boolean().optional(),
  limit: z.number().int().min(1).max(2000).optional(),
}).strict();
export type BrowserAccessibilitySnapshotRequest = z.infer<
  typeof BrowserAccessibilitySnapshotRequestSchema
>;

export type BrowserAccessibilityNode = z.infer<typeof BrowserAccessibilityNodeSchema>;

export const BrowserMutationEffectExpectationSchema = z
  .object({
    selector: z.string().min(1).max(2000).optional(),
    urlContains: z.string().min(1).max(2000).optional(),
  })
  .strict()
  .refine((value) => Boolean(value.selector || value.urlContains), {
    message: 'expectChange requires selector or urlContains',
  });

export const BrowserEvaluateRequestSchema = BrowserTargetRequestSchema.extend({
  expression: z.string().min(1).max(20_000),
  awaitPromise: z.boolean().optional(),
  actionHint: z.string().min(1).max(500).optional(),
  reason: BrowserStatedReasonSchema.optional(),
  expectUrlChange: z.boolean().optional(),
  expectChange: BrowserMutationEffectExpectationSchema.optional(),
  requestId: idSchema.optional(),
}).strict();
export type BrowserEvaluateRequest = z.infer<typeof BrowserEvaluateRequestSchema>;

export type BrowserEvaluateResult = z.infer<typeof BrowserEvaluateResultSchema>;

export type BrowserSelectOption = z.infer<typeof BrowserSelectOptionSchema>;

export type BrowserElementCandidate = z.infer<typeof BrowserElementCandidateSchema>;

export const BrowserClickRequestSchema = BrowserTargetRequestSchema.extend({
  selector: z.string().min(1).max(2000).optional(),
  uid: elementUidSchema.optional(),
  actionHint: z.string().min(1).max(500).optional(),
  verify: BrowserControlVerifyExpectationSchema.optional(),
  expectUrlChange: z.boolean().optional(),
  expectChange: BrowserMutationEffectExpectationSchema.optional(),
  reason: BrowserStatedReasonSchema.optional(),
  requestId: idSchema.optional(),
}).strict().superRefine(requireSelectorOrUid);
export type BrowserClickRequest = z.infer<typeof BrowserClickRequestSchema>;

export const BrowserTypeRequestSchema = BrowserTargetRequestSchema.extend({
  selector: z.string().min(1).max(2000).optional(),
  uid: elementUidSchema.optional(),
  value: z.string().max(20_000),
  actionHint: z.string().min(1).max(500).optional(),
  verify: BrowserControlVerifyExpectationSchema.optional(),
  reason: BrowserStatedReasonSchema.optional(),
  requestId: idSchema.optional(),
}).strict().superRefine(requireSelectorOrUid);
export type BrowserTypeRequest = z.infer<typeof BrowserTypeRequestSchema>;

export const BrowserFillFormFieldSchema = z
  .object({
    selector: z.string().min(1).max(2000).optional(),
    uid: elementUidSchema.optional(),
    value: z.string().max(20_000),
    actionHint: z.string().min(1).max(500).optional(),
    verify: BrowserControlVerifyExpectationSchema.optional(),
  })
  .strict()
  .superRefine(requireSelectorOrUid);
export type BrowserFillFormField = z.infer<typeof BrowserFillFormFieldSchema>;

export const BrowserFillFormRequestSchema = BrowserTargetRequestSchema.extend({
  fields: z.array(BrowserFillFormFieldSchema).min(1).max(100),
  reason: BrowserStatedReasonSchema.optional(),
  requestId: idSchema.optional(),
}).strict();
export type BrowserFillFormRequest = z.infer<typeof BrowserFillFormRequestSchema>;

export const BrowserSelectRequestSchema = BrowserTargetRequestSchema.extend({
  selector: z.string().min(1).max(2000).optional(),
  uid: elementUidSchema.optional(),
  value: z.string().min(1).max(2000),
  actionHint: z.string().min(1).max(500).optional(),
  verify: BrowserControlVerifyExpectationSchema.optional(),
  reason: BrowserStatedReasonSchema.optional(),
  requestId: idSchema.optional(),
}).strict().superRefine(requireSelectorOrUid);
export type BrowserSelectRequest = z.infer<typeof BrowserSelectRequestSchema>;

export { BrowserFillPlanStepSchema, BrowserExecuteFillPlanRequestSchema, BrowserFillCredentialRequestSchema, BrowserFillSecretRequestSchema, BrowserCreateAgentCredentialRequestSchema, BrowserFillHttpAuthRequestSchema, type BrowserFillPlanStep, type BrowserExecuteFillPlanRequest, type BrowserFillCredentialRequest, type BrowserFillSecretRequest, type BrowserCreateAgentCredentialRequest, type BrowserFillHttpAuthRequest } from './browser-form-fill.schemas';

export * from './browser-input-controls.schemas';
export * from './browser-dialog.schemas';

export const BrowserUploadFileRequestSchema = BrowserTargetRequestSchema.extend({
  selector: z.string().min(1).max(2000),
  filePath: z.string().min(1).max(2000),
  actionHint: z.string().min(1).max(500).optional(),
  reason: BrowserStatedReasonSchema.optional(),
  requestId: idSchema.optional(),
}).strict();
export type BrowserUploadFileRequest = z.infer<typeof BrowserUploadFileRequestSchema>;

export const BrowserDownloadFileRequestSchema = BrowserTargetRequestSchema.extend({
  selector: z.string().min(1).max(2000).optional(),
  url: webUrlSchema.optional(),
  suggestedFilename: z.string().min(1).max(255).optional(),
  timeoutMs: z.number().int().min(1).max(120_000).optional(),
  actionHint: z.string().min(1).max(500).optional(),
  reason: BrowserStatedReasonSchema.optional(),
  requestId: idSchema.optional(),
}).strict().superRefine((value, ctx) => {
  if (!value.selector && !value.url) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['selector'],
      message: 'browser.download_file requires either selector or url.',
    });
  }
});
export type BrowserDownloadFileRequest = z.infer<typeof BrowserDownloadFileRequestSchema>;

export const BrowserDownloadFileResultSchema = z
  .object({
    id: z.union([z.number().int(), z.string()]).optional(),
    url: webUrlSchema.optional(),
    finalUrl: webUrlSchema.optional(),
    filename: z.string().min(1).max(4000).optional(),
    mime: z.string().min(1).max(300).optional(),
    bytesReceived: z.number().int().nonnegative().optional(),
    totalBytes: z.number().int().optional(),
    state: z.string().min(1).max(120).optional(),
    startedAt: z.string().min(1).max(120).optional(),
    endedAt: z.string().min(1).max(120).optional(),
  })
  .strict();
export type BrowserDownloadFileResult = z.infer<typeof BrowserDownloadFileResultSchema>;

export const BrowserRequestUserLoginRequestSchema = BrowserProfileRequestSchema.extend({
  targetId: idSchema.optional(),
  reason: z.string().min(1).max(1000).optional(),
}).strict();
export type BrowserRequestUserLoginRequest = z.infer<
  typeof BrowserRequestUserLoginRequestSchema
>;

export const BrowserManualStepRequestSchema = BrowserProfileRequestSchema.extend({
  targetId: idSchema.optional(),
  kind: BrowserManualStepKindSchema.optional(),
  reason: z.string().min(1).max(1000).optional(),
}).strict();
export type BrowserManualStepRequest = z.infer<typeof BrowserManualStepRequestSchema>;

export { BrowserApprovalStatusRequestSchema, BrowserApprovalRequestLookupSchema, BrowserDenyRequestPayloadSchema, type BrowserApprovalStatusRequest, type BrowserApprovalRequestLookup, type BrowserDenyRequestPayload } from './browser-approval-lookup.schemas';

export const BrowserApproveRequestPayloadSchema = z
  .object({
    requestId: idSchema,
    grant: BrowserGrantProposalSchema.superRefine(validatePersistentScope),
    credentialAccess: BrowserCredentialAccessChoiceSchema.optional(),
    deviceLogin: BrowserDeviceLoginChoiceSchema.optional(),
    secretRecovery: BrowserSecretRecoveryChoiceSchema.optional(),
    reason: z.string().min(1).max(1000).optional(),
  })
  .strict();
export type BrowserApproveRequestPayload = z.infer<typeof BrowserApproveRequestPayloadSchema>;

export const BrowserCreateGrantRequestSchema = BrowserGrantProposalSchema.extend({
  instanceId: idSchema,
  provider: BrowserProviderSchema,
  profileId: idSchema.optional(),
  targetId: idSchema.optional(),
  requestedBy: z.string().min(1).max(200),
  expiresAt: z.number().int().nonnegative(),
  reason: z.string().min(1).max(1000).optional(),
}).strict().superRefine(validatePersistentScope);
export type BrowserCreateGrantRequest = z.infer<
  typeof BrowserCreateGrantRequestSchema
>;

export const BrowserListGrantsRequestSchema = z
  .object({
    instanceId: idSchema.optional(),
    nodeId: idSchema.optional(),
    profileId: idSchema.optional(),
    includeExpired: z.boolean().optional(),
    limit: z.number().int().min(1).max(100).optional(),
    before: z.object({
      createdAt: z.number().int().nonnegative(),
      id: idSchema,
    }).strict().optional(),
  })
  .strict();
export type BrowserListGrantsRequest = z.infer<
  typeof BrowserListGrantsRequestSchema
>;

export const BrowserRevokeGrantRequestSchema = z
  .object({
    grantId: idSchema,
    reason: z.string().min(1).max(1000).optional(),
  })
  .strict();
export type BrowserRevokeGrantRequest = z.infer<
  typeof BrowserRevokeGrantRequestSchema
>;

export const BrowserListApprovalRequestsRequestSchema = z
  .object({
    instanceId: idSchema.optional(),
    status: BrowserApprovalRequestStatusSchema.optional(),
    limit: z.number().int().min(1).max(100).optional(),
  })
  .strict();
export type BrowserListApprovalRequestsRequest = z.infer<
  typeof BrowserListApprovalRequestsRequestSchema
>;

export const BrowserRequestGrantRequestSchema = BrowserTargetRequestSchema.extend({
  // Agents may request bounded access; only the operator may choose forever.
  proposedGrant: BrowserGrantProposalSchema.extend({ mode: z.enum(['per_action', 'session', 'autonomous']) }),
  reason: z.string().min(1).max(1000).optional(),
}).strict();
export type BrowserRequestGrantRequest = z.infer<typeof BrowserRequestGrantRequestSchema>;

export const BrowserListAuditLogRequestSchema = z
  .object({
    profileId: idSchema.optional(),
    instanceId: idSchema.optional(),
    limit: z.number().int().min(1).max(100).optional(),
  })
  .strict();
export type BrowserListAuditLogRequest = z.infer<
  typeof BrowserListAuditLogRequestSchema
>;

export const BrowserWorkflowCheckpointSaveRequestSchema = z.object({
  workflowId: z.string().min(1).max(500), stepId: z.string().min(1).max(300),
  pageFingerprint: z.string().min(1).max(4000), resultSummary: z.string().max(2000).optional(),
  completedAt: z.number().int().nonnegative().optional(),
}).strict();
export const BrowserWorkflowCheckpointResumeRequestSchema = z.object({ workflowId: z.string().min(1).max(500) }).strict();
