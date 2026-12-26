/**
 * `register` is always alone: permission to create a new agent-owned login.
 * `secret_fill` is always alone: permission to type one named vault field into one box.
 */
export type BrowserCredentialAccessPurpose = 'login' | 'totp' | 'email_code' | 'register' | 'secret_fill';

/** Non-secret, trusted main-process metadata for a saved-login decision. */
export interface BrowserCredentialAccessMetadata {
  taskScope: string;
  sessionName: string;
  reason: string;
  origin: string;
  computerName: string;
  computerId: string;
  scope: string;
  /** Absent only for a register request, which has no saved login yet. */
  vaultItemRef?: string;
  itemTitle?: string;
  vaultFolder: string;
  moveIntoFolder: boolean;
  purposes: BrowserCredentialAccessPurpose[];
  /** Declared senders of this website's emailed codes (email_code only). */
  senderDomains?: string[];
  /** secret_fill only: the vault field's name and the one box it may be typed into. Never a value. */
  secretField?: { name: string; selector: string };
  permission: 'task' | 'remember';
  permissionExpiresAt?: number;
  authorizationId?: string;
  operationError?: string;
  /** Approved by James's agent-folder setting rather than an Approve press. */
  preApproved?: true;
  /** Asked again after James denied the same login and site: only he may answer it. */
  afterDenial?: true;
}

export interface BrowserCredentialAccessChoice {
  permission: 'task' | 'remember';
  rememberForMs?: number;
}

export interface BrowserRequestCredentialAccess {
  profileId: string;
  targetId: string;
  /** The saved login; omitted for a register request. */
  item?: string;
  /** Register only: the website the new login is for. Defaults to the tab's website. */
  origin?: string;
  reason: string;
  purposes?: BrowserCredentialAccessPurpose[];
  senderDomains?: string[];
  /** secret_fill only: the exact name of the vault item's field. */
  fieldName?: string;
  /** secret_fill only: the box the field will be typed into. */
  selector?: string;
}
