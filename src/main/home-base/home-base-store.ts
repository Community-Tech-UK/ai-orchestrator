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
type StoredLink = z.infer<typeof StoredLinkSchema>;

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

function summarize(link: HomeBaseSummary): HomeBaseSummary {
  return { name: link.name, baseUrl: link.baseUrl, deviceId: link.deviceId, pairedAt: link.pairedAt };
}

/** One sign-in that can't be read never stops the others, or its own pairing, from being listed, removed and replaced. */
export class HomeBaseStore {
  constructor(
    private readonly persistence: HomeBaseStorePersistence,
    private readonly cipher: HomeBaseTokenCipher,
  ) {}

  list(): HomeBaseSummary[] {
    return this.read().map(summarize);
  }

  get(name: string): HomeBaseSummary | undefined {
    const found = this.find(name);
    return found && summarize(found);
  }

  token(name: string): string {
    const found = this.find(name);
    if (!found) throw new Error(`No home base called ${name} is paired.`);
    try {
      return this.cipher.decrypt(found.encryptedToken);
    } catch (cause) {
      throw new Error(`Harness can't read its saved sign-in for ${found.name}. Restart Harness. If that doesn't help, remove ${found.name} from this computer's home bases and pair it again.`, { cause });
    }
  }

  add(link: HomeBaseLink): void {
    if (this.get(link.name)) throw new Error(`A home base called ${link.name} is already paired. Remove it first.`);
    this.write([...this.read(), { ...summarize(link), encryptedToken: this.cipher.encrypt(link.token) }]);
  }

  remove(name: string): boolean {
    const wanted = name.trim().toLowerCase();
    const links = this.read();
    const kept = links.filter((link) => link.name.toLowerCase() !== wanted);
    if (kept.length === links.length) return false;
    this.write(kept);
    return true;
  }

  private find(name: string): StoredLink | undefined {
    const wanted = name.trim().toLowerCase();
    return this.read().find((link) => link.name.toLowerCase() === wanted);
  }

  private read(): StoredLink[] {
    try {
      const raw = this.persistence.load();
      return raw ? z.array(StoredLinkSchema).parse(JSON.parse(raw)) : [];
    } catch (cause) {
      throw new Error('Harness can\'t read its saved list of home bases. Restart Harness. If that doesn\'t help, ask a session to move home-bases.json out of the Harness data folder, then pair your home base again.', { cause });
    }
  }

  private write(links: StoredLink[]): void {
    this.persistence.save(JSON.stringify(links));
  }
}

/** A file in the Harness data folder that only its owner can read. */
export function fileHomeBasePersistence(filePath: string): HomeBaseStorePersistence {
  return {
    load: () => (fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf-8') : undefined),
    save: (json) => {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      // Written beside it first, so stopping halfway can't damage the saved list.
      const partial = `${filePath}.tmp`;
      fs.writeFileSync(partial, json, { mode: 0o600 });
      fs.chmodSync(partial, 0o600);
      fs.renameSync(partial, filePath);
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
