/** What a new session was started with, as it was in the draft. */
export interface SentComposition {
  text: string;
  files: File[];
  pendingFolders: string[];
}

interface DraftLookup {
  activeKey: string;
  noFolderKey: string;
  promptOf: (key: string) => string;
  filesOf: (key: string) => File[];
}

/** The draft still holding a sent message, or null when the user has put different text in it since. */
export function findSentDraft(key: string, sent: SentComposition, drafts: DraftLookup): string | null {
  const text = sent.text.trim();
  const { activeKey } = drafts;
  // Choosing a folder moves the no-folder draft into that project, message and all.
  const movedToActive = key === drafts.noFolderKey && activeKey !== key && !drafts.promptOf(key)
    && (text !== '' || sent.files.length > 0) && drafts.promptOf(activeKey) === text
    && sent.files.every((file) => drafts.filesOf(activeKey).includes(file));
  if (movedToActive) return activeKey;
  return ['', text].includes(drafts.promptOf(key)) ? key : null;
}
