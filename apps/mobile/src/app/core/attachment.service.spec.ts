import { Capacitor } from '@capacitor/core';
import { Camera } from '@capacitor/camera';
import { Clipboard } from '@capacitor/clipboard';
import { assertAttachmentsFit, AttachmentService } from './attachment.service';

const { pickFiles } = vi.hoisted(() => ({ pickFiles: vi.fn() }));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: vi.fn(() => true),
  },
  registerPlugin: () => ({ pick: pickFiles }),
}));

vi.mock('@capacitor/camera', () => ({
  Camera: {
    getPhoto: vi.fn(),
    pickImages: vi.fn(),
  },
  CameraResultType: { Uri: 'uri' },
  CameraSource: { Camera: 'CAMERA' },
}));

vi.mock('@capacitor/clipboard', () => ({
  Clipboard: {
    read: vi.fn(),
  },
}));

type TestableAttachmentService = AttachmentService & {
  downscaleToJpegDataUrl(blob: Blob): Promise<string>;
};

const jpegDataUrl = 'data:image/jpeg;base64,QUJD';

describe('AttachmentService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
  });

  it('reads an image data URL from the native clipboard as an attachment', async () => {
    vi.mocked(Clipboard.read).mockResolvedValue({
      type: 'image',
      value: 'data:image/png;base64,UE5H',
    });
    const service = new AttachmentService();
    const downscale = vi
      .spyOn(service as TestableAttachmentService, 'downscaleToJpegDataUrl')
      .mockResolvedValue(jpegDataUrl);

    const [attachment] = await service.add('paste');

    expect(Clipboard.read).toHaveBeenCalledTimes(1);
    expect(downscale.mock.calls[0]?.[0].type).toBe('image/png');
    expect(downscale.mock.calls[0]?.[0].size).toBe(3);
    expect(attachment).toMatchObject({
      type: 'image/jpeg',
      size: 3,
      data: jpegDataUrl,
    });
    expect(attachment?.name).toMatch(/^clipboard-\d+\.jpg$/);
  });

  it('says so when the clipboard holds no image', async () => {
    vi.mocked(Clipboard.read).mockResolvedValue({
      type: 'text/plain',
      value: 'not an image',
    });
    const service = new AttachmentService();
    const downscale = vi
      .spyOn(service as TestableAttachmentService, 'downscaleToJpegDataUrl')
      .mockResolvedValue(jpegDataUrl);

    await expect(service.add('paste')).rejects.toThrow(/no image to paste/i);

    expect(downscale).not.toHaveBeenCalled();
  });

  it('reports denied clipboard access with a recovery action', async () => {
    vi.mocked(Clipboard.read).mockRejectedValue(new Error('permission denied'));
    await expect(new AttachmentService().add('paste')).rejects.toThrow(/allow paste access/i);
  });

  it('reports image decode failures instead of silently dropping a selection', async () => {
    vi.mocked(Camera.pickImages).mockResolvedValue({ photos: [{ webPath: 'data:image/png;base64,UE5H' }] });
    const service = new AttachmentService();
    vi.spyOn(service as TestableAttachmentService, 'downscaleToJpegDataUrl').mockRejectedValue(new Error('decode failed'));
    await expect(service.add('photos')).rejects.toThrow(/image.*read|another photo/i);
  });

  it('treats picker cancellation as an unchanged selection', async () => {
    vi.mocked(Camera.pickImages).mockRejectedValue(new Error('User cancelled photos app'));
    await expect(new AttachmentService().add('photos')).resolves.toEqual([]);
  });

  it('converts image files from a paste event and prevents the browser text paste', async () => {
    const service = new AttachmentService();
    vi.spyOn(service as TestableAttachmentService, 'downscaleToJpegDataUrl')
      .mockResolvedValue(jpegDataUrl);
    const preventDefault = vi.fn();
    const image = new File(['png'], 'screenshot.png', { type: 'image/png' });
    const event = {
      clipboardData: {
        files: [image],
        items: [],
      },
      preventDefault,
    } as unknown as ClipboardEvent;

    const attachments = await service.attachmentsFromPasteEvent(event);

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(attachments).toEqual([
      {
        name: 'screenshot.jpg',
        type: 'image/jpeg',
        size: 3,
        data: jpegDataUrl,
      },
    ]);
  });

  it('leaves plain text paste events alone', async () => {
    const service = new AttachmentService();
    const preventDefault = vi.fn();
    const event = {
      clipboardData: {
        files: [],
        items: [],
      },
      preventDefault,
    } as unknown as ClipboardEvent;

    await expect(service.attachmentsFromPasteEvent(event)).resolves.toEqual([]);

    expect(preventDefault).not.toHaveBeenCalled();
  });

  it('still picks camera-roll images through Capacitor Camera', async () => {
    vi.mocked(Camera.pickImages).mockResolvedValue({
      photos: [{ webPath: 'data:image/png;base64,UE5H' }],
    });
    const service = new AttachmentService();
    vi.spyOn(service as TestableAttachmentService, 'downscaleToJpegDataUrl')
      .mockResolvedValue(jpegDataUrl);

    const attachments = await service.add('photos');

    expect(attachments).toHaveLength(1);
    expect(attachments[0]?.name).toMatch(/^photo-\d+-1\.jpg$/);
  });

  it('takes a photo with the camera rather than opening the library', async () => {
    vi.mocked(Camera.getPhoto).mockResolvedValue({ webPath: 'data:image/png;base64,UE5H', format: 'png', saved: false });
    const service = new AttachmentService();
    vi.spyOn(service as TestableAttachmentService, 'downscaleToJpegDataUrl').mockResolvedValue(jpegDataUrl);

    await expect(service.add('camera')).resolves.toEqual([expect.objectContaining({ type: 'image/jpeg', data: jpegDataUrl })]);
    expect(Camera.getPhoto).toHaveBeenCalledWith(expect.objectContaining({ source: 'CAMERA' }));
    expect(Camera.pickImages).not.toHaveBeenCalled();
  });

  it('separates backing out of the camera from being refused access to it', async () => {
    vi.mocked(Camera.getPhoto).mockRejectedValueOnce(new Error('User cancelled photos app'));
    await expect(new AttachmentService().add('camera')).resolves.toEqual([]);
    vi.mocked(Camera.getPhoto).mockRejectedValueOnce(new Error('User denied access to camera'));
    await expect(new AttachmentService().add('camera')).rejects.toThrow(/allow camera access/i);
  });

  it('sends a chosen file unchanged and shrinks a chosen image', async () => {
    pickFiles.mockResolvedValue({ files: [
      { name: 'notes.txt', type: 'text/plain', size: 5, webPath: 'data:application/octet-stream;base64,aGVsbG8=' },
      { name: 'scan.heic', type: 'image/heic', size: 3, webPath: 'data:image/heic;base64,UE5H' },
    ] });
    const service = new AttachmentService();
    vi.spyOn(service as TestableAttachmentService, 'downscaleToJpegDataUrl').mockResolvedValue(jpegDataUrl);

    await expect(service.add('files')).resolves.toEqual([
      { name: 'notes.txt', type: 'text/plain', size: 5, data: 'data:text/plain;base64,aGVsbG8=' },
      { name: 'scan.jpg', type: 'image/jpeg', size: 3, data: jpegDataUrl },
    ]);
  });

  it('adds nothing when the file picker is cancelled', async () => {
    pickFiles.mockResolvedValue({ files: [] });
    await expect(new AttachmentService().add('files')).resolves.toEqual([]);
  });

  it('refuses a file the computer would reject before reading it', async () => {
    pickFiles.mockResolvedValue({ files: [{ name: 'film.mov', type: 'video/quicktime', size: 20 * 1024 * 1024, webPath: 'blob:unread' }] });
    const read = vi.spyOn(globalThis, 'fetch');
    await expect(new AttachmentService().add('files')).rejects.toThrow(/too big to send/i);
    expect(read).not.toHaveBeenCalled();
    read.mockRestore();
  });

  it('counts what is already on the message against its limits', () => {
    const item = (length: number) => ({ name: 'a.pdf', type: 'application/pdf', size: length, data: 'x'.repeat(length) });
    const half = item(4 * 1024 * 1024);
    expect(() => assertAttachmentsFit([], [half])).not.toThrow();
    expect(() => assertAttachmentsFit([half], [half])).toThrow(/too big to send/i);
    expect(() => assertAttachmentsFit(Array.from({ length: 9 }, () => item(1)), [item(1)])).not.toThrow();
    expect(() => assertAttachmentsFit(Array.from({ length: 10 }, () => item(1)), [item(1)])).toThrow(/up to 10/i);
    // Adding nothing never complains about a draft that is already over.
    expect(() => assertAttachmentsFit([half, half], [])).not.toThrow();
  });
});
