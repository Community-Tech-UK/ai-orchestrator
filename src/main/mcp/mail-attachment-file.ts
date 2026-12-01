import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

/** Larger attachments are refused before download, and a download that grows past this is stopped. */
export const MAIL_ATTACHMENT_MAX_BYTES = 50 * 1024 * 1024;

const MAX_FILE_NAME_BYTES = 200;
const MAX_EXTENSION_BYTES = 32;

export interface SavedMailAttachment {
  path: string;
  fileName: string;
  size: number;
  contentType: string;
}

/**
 * Writes an email attachment to disk for an agent to open. The file is untrusted, so it goes in a
 * fresh private folder of its own under the system temp folder: nothing else sits beside it, and it
 * never lands inside a project as an untracked file. Harness writes it, not the agent, so the agent
 * does not choose the location: a chosen path would let a session that may not write outside its
 * project (or at all) create files elsewhere. The agent copies the file on with its own tools, which
 * keep its own write rules.
 */
export async function saveMailAttachmentFile(
  file: { name: string; contentType: string; bytes: Buffer },
  tempRoot = os.tmpdir(),
): Promise<SavedMailAttachment> {
  const folder = await fsp.mkdtemp(path.join(tempRoot, 'aio-mail-attachment-'));
  const target = path.join(folder, sanitizeAttachmentFileName(file.name));
  try {
    // mkdtemp creates the folder 0700; chmod again in case a platform default differs.
    await fsp.chmod(folder, 0o700);
    await fsp.writeFile(target, file.bytes, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    // The folder is unique to this call, so removing it whole removes nothing anyone else made.
    await fsp.rm(folder, { recursive: true, force: true });
    throw error;
  }
  return { path: target, fileName: path.basename(target), size: file.bytes.byteLength, contentType: file.contentType };
}

/**
 * Makes an attachment's name safe to use as a single file name: no folders, no control or invisible
 * formatting characters (which can disguise an extension), no leading dots, and a bounded length that
 * keeps the extension.
 */
export function sanitizeAttachmentFileName(name: string): string {
  const cleaned = name
    .normalize('NFC')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .trim()
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '');
  if (!cleaned) return 'attachment';
  const rawExtension = path.extname(cleaned);
  const extension = Buffer.byteLength(rawExtension) <= MAX_EXTENSION_BYTES ? rawExtension : '';
  let stem = extension ? cleaned.slice(0, -extension.length) : cleaned;
  const stemBudget = MAX_FILE_NAME_BYTES - Buffer.byteLength(extension);
  if (Buffer.byteLength(stem) > stemBudget) {
    const characters = Array.from(stem);
    while (characters.length > 0 && Buffer.byteLength(characters.join('')) > stemBudget) characters.pop();
    stem = characters.join('').trimEnd();
  }
  return `${stem || 'attachment'}${extension}`;
}
