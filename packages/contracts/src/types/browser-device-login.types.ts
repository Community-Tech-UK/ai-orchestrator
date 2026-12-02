/** One native sign-in (Codex or Copilot); never a vault permission or reusable browser grant. */
export interface BrowserDeviceLoginMetadata {
  operationHandle: string;
  ownerSessionId: string;
  ownerGeneration: string;
  nativeNodeId: string;
  nativeProfileId: string;
  nativeComputerName: string;
  browserNodeId: string;
  browserProfileId: string;
  browserComputerName: string;
  targetId: string;
  /** The tool's own sign-in website: it also says which tool this is. */
  origin: 'https://auth.openai.com' | 'https://github.com';
  /** Email for Codex, GitHub login for Copilot. */
  expectedIdentity: string;
  extensionInstanceId: string;
  extensionGeneration: string;
  documentId: string;
  expiresAt: number;
  sessionName?: string;
}

export interface BrowserDeviceLoginChoice { permission: 'operation' }
