import * as fs from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';
import type { EncryptedSecret } from '../mcp/secret-storage';

/** One home base this Harness is paired with. The token is what lets this Harness act there, so it is saved encrypted. */
export interface HomeBaseLink {
  name: string;
  /** The home base's phone-connection address, for example https://host.example:4879. */
  baseUrl: string;
  /** The device record on the home base, so the owner can recognise this pairing in its device list. */
  deviceId: string;
  token: string;
  pairedAt: number;
}

export type HomeBaseSummary = Omit<HomeBaseLink, 'token'>;

export interface HomeBaseStorePersistence {
  load(): string | undefined;
  save(json: string): void;
}

/** Encrypts the token before it is saved. The default uses the operating system's secure storage. */
export interface HomeBaseTokenCipher {
  encrypt(plain: string): string;
  decrypt(stored: string): string;
}

const StoredLinkSchema = z.object({
  name: z.string(),
  baseUrl: z.string(),
  deviceId: z.string(),
  pairedAt: z.number(),
  encryptedToken: z.string(),
});

export const HOME_BASE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;

function summarize(link: HomeBaseLink): HomeBaseSummary {
  return { name: link.name, baseUrl: link.baseUrl, deviceId: link.deviceId, pairedAt: link.pairedAt };
}

export class HomeBaseStore {
  constructor(
    private readonly persistence: HomeBaseStorePersistence,
    private readonly cipher: HomeBaseTokenCipher,
  ) {}

  list(): HomeBaseSummary[] {
    return this.read().map(summarize);
  }

  get(name: string): HomeBaseLink | undefined {
    const wanted = name.trim().toLowerCase();
    return this.read().find((link) => link.name.toLowerCase() === wanted);
  }

  add(link: HomeBaseLink): void {
    if (this.get(link.name)) throw new Error(`A home base called ${link.name} is already paired. Remove it first.`);
    this.write([...this.read(), link]);
  }

  remove(name: string): boolean {
    const wanted = name.trim().toLowerCase();
    const links = this.read();
    const kept = links.filter((link) => link.name.toLowerCase() !== wanted);
    if (kept.length === links.length) return false;
    this.write(kept);
    return true;
  }

  private read(): HomeBaseLink[] {
    const raw = this.persistence.load();
    if (!raw) return [];
    return z.array(StoredLinkSchema).parse(JSON.parse(raw)).map((stored) => ({
      name: stored.name,
      baseUrl: stored.baseUrl,
      deviceId: stored.deviceId,
      pairedAt: stored.pairedAt,
      token: this.cipher.decrypt(stored.encryptedToken),
    }));
  }

  private write(links: HomeBaseLink[]): void {
    this.persistence.save(JSON.stringify(links.map((link) => ({
      ...summarize(link),
      encryptedToken: this.cipher.encrypt(link.token),
    }))));
  }
}

/** A file in the Harness data folder that only its owner can read. */
export function fileHomeBasePersistence(filePath: string): HomeBaseStorePersistence {
  return {
    load: () => (fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf-8') : undefined),
    save: (json) => {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, json, { mode: 0o600 });
      fs.chmodSync(filePath, 0o600);
    },
  };
}

/** Secure storage from the operating system; refuses to save when it is unavailable rather than saving plain text. */
export function secureStorageCipher(): HomeBaseTokenCipher {
  // Lazy: keeps Electron out of the module graph until a token is actually saved or read.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { getMcpSecretStorage } = require('../mcp/secret-storage') as typeof import('../mcp/secret-storage');
  return {
    encrypt: (plain) => JSON.stringify(getMcpSecretStorage().encryptSecret(plain)),
    decrypt: (stored) => getMcpSecretStorage().decryptSecret(JSON.parse(stored) as EncryptedSecret),
  };
}
