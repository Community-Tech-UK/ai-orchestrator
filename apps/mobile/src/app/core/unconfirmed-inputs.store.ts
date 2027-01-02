import { Injectable, inject, signal } from '@angular/core';
import { DraftStore } from './draft-store';
import type { MobileAttachmentDto } from './models';

export interface UnconfirmedInput {
  id: string;
  text: string;
  hasAttachments: boolean;
}

/** Keep uncertain sends out of the editable draft until the user checks the conversation.
 * As with drafts, text survives a restart and attachment data stays in memory only. */
@Injectable({ providedIn: 'root' })
export class UnconfirmedInputs {
  private readonly drafts = inject(DraftStore);
  private readonly inputs = signal(new Map<string, UnconfirmedInput[]>());

  forSession(key: string): UnconfirmedInput[] {
    return this.inputs().get(key) ?? [];
  }

  async load(key: string): Promise<void> {
    if (this.inputs().has(key)) return;
    const saved = await this.drafts.load('unconfirmed:' + key);
    if (!saved || this.inputs().has(key)) return;
    // As with other structured drafts, a corrupt entry must not block recovery of a new send.
    let rows: unknown;
    try { rows = JSON.parse(saved); } catch { return; }
    if (!Array.isArray(rows)) return;
    const valid = rows.filter((row): row is UnconfirmedInput => row && typeof row.id === 'string'
      && typeof row.text === 'string' && typeof row.hasAttachments === 'boolean');
    this.inputs.update(all => new Map(all).set(key, valid));
  }

  async keep(key: string, id: string, text: string, attachments: MobileAttachmentDto[]): Promise<void> {
    await this.load(key);
    this.drafts.saveAttachments(key + ':' + id, attachments);
    this.update(key, [...this.forSession(key), { id, text, hasAttachments: attachments.length > 0 }]);
  }

  remove(key: string, id: string): MobileAttachmentDto[] {
    const attachments = this.drafts.attachments(key + ':' + id);
    this.drafts.saveAttachments(key + ':' + id, []);
    this.update(key, this.forSession(key).filter(row => row.id !== id));
    return attachments;
  }

  private update(key: string, rows: UnconfirmedInput[]): void {
    this.inputs.update(all => new Map(all).set(key, rows));
    this.drafts.save('unconfirmed:' + key, rows.length ? JSON.stringify(rows) : '');
  }
}
