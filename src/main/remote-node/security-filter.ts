import path from 'node:path';

const RESTRICTED_PATTERNS = [
  /^\.env(\..+)?$/,          // .env, .env.local, .env.production, etc.
  /^\.ssh$/,                 // .ssh directory
  /^id_(rsa|ed25519|ecdsa|dsa)$/,  // private key files
  /^\.credentials$/,         // generic credential directory
  /^\.npmrc$/,               // npm credentials
  /^\.netrc$/,               // netrc credentials
  /^\.pypirc$/,              // PyPI credentials
  /^credentials\.json$/,     // Google/other credentials
  /^credentials?$/,
  /^\.aws$/,                 // AWS config directory
  /^\.kube$/,                // Kubernetes config directory
  /^\.gnupg$/,               // GnuPG directory
  /^token\.json$/,           // OAuth tokens
  /^tokens?(\..*)?$/,
  /^secrets?$/,              // secrets or secret files/dirs
  /^secrets?\./,             // secrets.* files
  /^passwords?(\..*)?$/,
  /^login data$/,
  /^local state$/,
  /^keychain/,
  /\.pem$/,                  // PEM certificate/key files
  /\.key$/,                  // .key files
];

const SKIP_DIRECTORIES = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'target',
  '.next',
  '.nuxt',
  '__pycache__',
  '.venv',
  'venv',
  '.cache',
]);

/** Folders in a home folder that macOS may only open after a person answers a privacy prompt. */
const MAC_GUARDED_HOME_FOLDERS = new Set(['Desktop', 'Documents', 'Downloads', 'Library', 'Movies', 'Music', 'Pictures']);

export class SecurityFilter {
  static isRestricted(name: string): boolean {
    const normalized = name.toLowerCase();
    return RESTRICTED_PATTERNS.some(pattern => pattern.test(normalized));
  }

  static isRestrictedPath(targetPath: string): boolean {
    const normalized = targetPath.replace(/\\/g, '/').toLowerCase();
    if (
      normalized.includes('/google/chrome/user data/') ||
      normalized.includes('/microsoft/edge/user data/') ||
      normalized.includes('/mozilla/firefox/profiles/') ||
      normalized.includes('/library/keychains/') ||
      normalized.includes('/appdata/local/microsoft/credentials/') ||
      normalized.includes('/appdata/roaming/microsoft/credentials/')
    ) {
      return true;
    }
    return normalized
      .split('/')
      .filter(Boolean)
      .some((segment) => this.isRestricted(segment));
  }

  static isWithinRoot(targetPath: string, roots: string[]): boolean {
    // Detect Windows-style paths (e.g. C:\...) and handle with win32 module
    const isWindowsPath = (p: string): boolean => /^[A-Za-z]:[/\\]/.test(p) || p.includes('\\');

    if (isWindowsPath(targetPath) || roots.some(isWindowsPath)) {
      // Use win32 path logic: normalize by replacing all forward slashes with backslashes
      const normalize = (p: string): string =>
        path.win32.resolve(p.replace(/\//g, '\\'));
      const resolvedTarget = normalize(targetPath);
      return roots.some(root => {
        const resolvedRoot = normalize(root);
        return (
          resolvedTarget === resolvedRoot ||
          resolvedTarget.startsWith(resolvedRoot + '\\')
        );
      });
    }

    const resolved = path.resolve(targetPath);
    return roots.some(root => {
      const resolvedRoot = path.resolve(root);
      return resolved === resolvedRoot || resolved.startsWith(resolvedRoot + path.sep);
    });
  }

  static shouldSkipDirectory(name: string): boolean {
    return SKIP_DIRECTORIES.has(name);
  }

  /**
   * Whether an automatic walk must stay out of this folder. Opening it blocks until someone at the screen answers,
   * which left a freshly installed worker (whose default working folder is the home folder) unable to connect.
   * A guarded folder that someone names as a working folder is still walked: this is for folders found on the way.
   */
  static isMacGuardedHomeFolder(dirPath: string, homeDir: string, platform: NodeJS.Platform): boolean {
    return platform === 'darwin'
      && MAC_GUARDED_HOME_FOLDERS.has(path.basename(dirPath))
      && path.resolve(path.dirname(dirPath)) === path.resolve(homeDir);
  }
}
