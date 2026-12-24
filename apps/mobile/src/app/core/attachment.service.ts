import { Injectable } from '@angular/core';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera';
import { Clipboard } from '@capacitor/clipboard';
import type { MobileAttachmentDto } from './models';

/** Where the attach menu can take something from. */
export type AttachmentSource = 'camera' | 'photos' | 'files' | 'paste';

/** Longest edge we downscale picked photos to before sending. */
const MAX_DIMENSION = 1600;
/** JPEG quality for the re-encoded image. */
const JPEG_QUALITY = 0.82;
/** How many photos a single pick can add. */
const MAX_PICK = 5;
/** The gateway refuses a message with more attachments than this. */
const MAX_ATTACHMENTS = 10;
/** The gateway drops a request over 8 MB, so leave room for the message and the JSON around it. */
const MAX_ENCODED_LENGTH = 7 * 1024 * 1024;
const TOO_BIG = 'That is too big to send from the phone. Attachments can total about 5 MB per message.';

interface PickedFile {
  name: string;
  type: string;
  size: number;
  webPath: string;
}

/** Local plugin in ios/App/App/AppDelegate.swift. Cancelling resolves with no files. */
const FilePicker = registerPlugin<{ pick(): Promise<{ files: PickedFile[] }> }>('FilePicker');

function isCancel(error: unknown): boolean {
  return /cancel/i.test(error instanceof Error ? error.message : String(error));
}

/** Throws when a message holding both lists would be refused by the computer. */
export function assertAttachmentsFit(current: MobileAttachmentDto[], added: MobileAttachmentDto[]): void {
  if (!added.length) return;
  const all = [...current, ...added];
  if (all.length > MAX_ATTACHMENTS) {
    throw new Error(`A message can have up to ${MAX_ATTACHMENTS} attachments. Remove some, then try again.`);
  }
  if (all.reduce((total, item) => total + item.data.length, 0) > MAX_ENCODED_LENGTH) throw new Error(TOO_BIG);
}

/**
 * Turns a photo, a file or a pasted image into the base64 data-URL attachments
 * the gateway's `sendInput` accepts (`FileAttachment`).
 *
 * Every image is re-encoded through a canvas, downscaled to {@link MAX_DIMENSION}
 * and JPEG-compressed, so a multi-megabyte HEIC/PNG becomes a few hundred KB —
 * well under the gateway's 8 MB body cap — and HEIC is normalised to JPEG that
 * any provider can read. Other files are sent unchanged. Unavailable on the
 * web/dev build.
 */
@Injectable({ providedIn: 'root' })
export class AttachmentService {
  get available(): boolean {
    return Capacitor.isNativePlatform();
  }

  /** Open the chosen source. Resolves empty when the user backs out. */
  add(source: AttachmentSource): Promise<MobileAttachmentDto[]> {
    switch (source) {
      case 'camera': return this.takePhoto();
      case 'photos': return this.pickPhotos();
      case 'files': return this.pickFiles();
      case 'paste': return this.pasteImage();
    }
  }

  private async takePhoto(): Promise<MobileAttachmentDto[]> {
    let webPath: string | undefined;
    try {
      ({ webPath } = await Camera.getPhoto({ source: CameraSource.Camera, resultType: CameraResultType.Uri, quality: 90 }));
    } catch (error) {
      if (isCancel(error)) return [];
      throw new Error('The camera could not be opened. Allow camera access in device Settings, then try again.');
    }
    return [await this.photoToAttachment(webPath, 0)];
  }

  private async pickPhotos(): Promise<MobileAttachmentDto[]> {
    let result: Awaited<ReturnType<typeof Camera.pickImages>>;
    try {
      result = await Camera.pickImages({ quality: 90, limit: MAX_PICK });
    } catch (error) {
      if (isCancel(error)) return [];
      throw new Error('Photos could not be opened. Allow photo access in device Settings, then try again.');
    }
    const out: MobileAttachmentDto[] = [];
    for (const [index, photo] of result.photos.entries()) out.push(await this.photoToAttachment(photo.webPath, index));
    return out;
  }

  private async pickFiles(): Promise<MobileAttachmentDto[]> {
    const { files } = await FilePicker.pick();
    // Checked before reading, so a huge file is never loaded into memory.
    const unchanged = files.filter((file) => !file.type.startsWith('image/'));
    if (unchanged.reduce((total, file) => total + file.size, 0) * 4 / 3 > MAX_ENCODED_LENGTH) throw new Error(TOO_BIG);
    const out: MobileAttachmentDto[] = [];
    for (const [index, file] of files.entries()) out.push(await this.fileToAttachment(file, index));
    return out;
  }

  private async pasteImage(): Promise<MobileAttachmentDto[]> {
    let result: Awaited<ReturnType<typeof Clipboard.read>>;
    try {
      result = await Clipboard.read();
    } catch {
      throw new Error('The image could not be pasted. Allow paste access when asked, or choose Photos.');
    }
    if (!this.isClipboardImage(result.type, result.value)) {
      throw new Error('There is no image to paste. Copy an image first, or choose Photos.');
    }
    return [await this.urlToImageAttachment(result.value, `clipboard-${Date.now()}.jpg`)];
  }

  async attachmentsFromPasteEvent(event: ClipboardEvent): Promise<MobileAttachmentDto[]> {
    const files = this.imageFilesFromClipboard(event.clipboardData).slice(0, MAX_PICK);
    if (!files.length) {
      return [];
    }
    event.preventDefault();
    const out: MobileAttachmentDto[] = [];
    for (let i = 0; i < files.length; i++) {
      out.push(await this.blobToAttachment(files[i], this.toJpegName(files[i].name, i)));
    }
    return out;
  }

  private async photoToAttachment(webPath: string | undefined, index: number): Promise<MobileAttachmentDto> {
    if (!webPath) {
      throw new Error('This image could not be read. Try another photo.');
    }
    return this.urlToImageAttachment(webPath, `photo-${Date.now()}-${index + 1}.jpg`);
  }

  private async fileToAttachment(file: PickedFile, index: number): Promise<MobileAttachmentDto> {
    if (file.type.startsWith('image/')) return this.urlToImageAttachment(file.webPath, this.toJpegName(file.name, index));
    try {
      const blob = await (await fetch(file.webPath)).blob();
      const data = await this.readAsDataUrl(new Blob([blob], { type: file.type }));
      return { name: file.name, type: file.type, size: blob.size, data };
    } catch {
      throw new Error(`${file.name} could not be read. Try choosing it again.`);
    }
  }

  private async urlToImageAttachment(url: string, name: string): Promise<MobileAttachmentDto> {
    try {
      return await this.blobToAttachment(await (await fetch(url)).blob(), name);
    } catch {
      throw new Error('This image could not be read. Try another photo.');
    }
  }

  private readAsDataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(reader.error ?? new Error('File read failed'));
      reader.readAsDataURL(blob);
    });
  }

  private async blobToAttachment(blob: Blob, name: string): Promise<MobileAttachmentDto> {
    try {
      const data = await this.downscaleToJpegDataUrl(blob);
      const base64 = data.slice(data.indexOf(',') + 1);
      return {
        name,
        type: 'image/jpeg',
        size: Math.round((base64.length * 3) / 4),
        data,
      };
    } catch {
      throw new Error('This image could not be read. Try another photo.');
    }
  }

  private imageFilesFromClipboard(data: DataTransfer | null): File[] {
    if (!data) {
      return [];
    }
    const files = Array.from(data.files).filter((file) => file.type.startsWith('image/'));
    if (files.length) {
      return files;
    }
    return Array.from(data.items)
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);
  }

  private isClipboardImage(type: string, value: string): boolean {
    const normalizedType = type.toLowerCase();
    return (
      value.startsWith('data:image/') ||
      normalizedType === 'image' ||
      normalizedType.startsWith('image/')
    );
  }

  private toJpegName(name: string, index: number): string {
    if (!name.trim()) {
      return `pasted-image-${Date.now()}-${index + 1}.jpg`;
    }
    return name.replace(/\.[^.]*$/, '') + '.jpg';
  }

  private downscaleToJpegDataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        const longest = Math.max(img.width, img.height) || 1;
        const scale = Math.min(1, MAX_DIMENSION / longest);
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas 2D context unavailable'));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', JPEG_QUALITY));
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Image decode failed'));
      };
      img.src = url;
    });
  }
}
