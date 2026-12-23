/** Wire types behind the phone's Projects list. Re-exported by `mobile-gateway.types`. */

export interface MobileRecentDirDto {
  path: string;
  displayName: string;
  lastAccessed: number;
  isPinned: boolean;
  /** Position in the desktop project list. Absent from hosts older than this field. */
  projectOrder?: number;
  /** Saved from a session on another computer. Absent from hosts older than this field. */
  onOtherComputer?: boolean;
}
