import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as crypto from 'crypto';
import { isDefaultWorkerHome, resolveWorkerHome, workerRelaySocketPath } from './worker-home';
import type { WorkerNodeFileTransferRoot } from '../shared/types/worker-node.types';
import { LEGACY_ACCOUNT_PROFILE_ID, PROVIDER_ACCOUNT_PROFILE_ID_PATTERN } from '../shared/types/provider-account.types';
import { formatHostPort } from '../shared/remote-node/host-address';
import type { CodexDeviceLoginPolicy, CopilotDeviceLoginPolicy } from '../main/remote-node/codex-device-login-rpc';
import { normalizeOmittedCapabilities, type OmittableCapability } from './omitted-capabilities';

/**
 * Opt-in browser automation for a worker node. When enabled, the worker owns a
 * single Chrome launched with remote debugging against a dedicated profile, and
 * injects a `chrome-devtools` MCP server (attached via `--browserUrl`) into every
 * CLI instance it spawns — giving remote agents `mcp__chrome-devtools__*` tools.
 *
 * SECURITY: chrome-devtools-mcp has no approval/grant/audit layer. Only enable on
 * trusted, owned nodes, and point `profileDir` at a DEDICATED automation profile
 * (logged into only the sites the agent should touch) — never the user's everyday
 * Chrome profile.
 */
export interface WorkerBrowserAutomationConfig {
  /** Master switch. Default false. */
  enabled: boolean;
  /**
   * Chrome `--user-data-dir` for the dedicated automation profile. Chrome locks
   * a user-data-dir to one process, so this MUST NOT be the directory the user's
   * everyday Chrome is running from. Defaults to
   * `~/.orchestrator/browser-automation-profile`.
   */
  profileDir?: string;
  /**
   * Launch Chrome headless (`--headless=new`). Default false — headful is fine on
   * an unattended node and some sites behave differently headless.
   */
  headless?: boolean;
  /** Override the Chrome executable path; auto-detected when omitted. */
  chromePath?: string;
  /**
   * Fixed remote-debugging port for the managed Chrome. Default 0 → pick an
   * ephemeral free port at launch (avoids collisions with the user's own Chrome).
   */
  remoteDebuggingPort?: number;
}

/**
 * Opt-in Android automation for a worker node. When enabled, the worker can
 * lease exactly one Android serial per spawned instance and inject mobile-mcp.
 *
 * SECURITY: leases are advisory because spawned agents still have shell access
 * to adb. Enable only on trusted, owned nodes and keep personal devices
 * unplugged unless they are intentionally part of the test pool.
 */
export interface WorkerAndroidAutomationConfig {
  /** Master switch. Default false. */
  enabled: boolean;
  /** Android SDK root override. Defaults to ANDROID_HOME/ANDROID_SDK_ROOT/platform paths. */
  sdkPath?: string;
  /** Default AVD name for emulator-backed leases. */
  defaultAvd?: string;
  /** Launch emulators without a window. Default true. */
  headlessEmulator?: boolean;
  /** Maximum managed emulator processes. Default 1, capped at 4. */
  maxEmulators?: number;
  /** Emulator boot wait budget. Default 180 seconds. */
  bootTimeoutMs?: number;
  /** Whether USB/Wi-Fi devices can be leased. Default true. */
  allowPhysicalDevices?: boolean;
  /** Inject Maestro MCP in addition to mobile-mcp when Maestro is detected. */
  injectMaestroMcp?: boolean;
  /** Reserved opt-in for future Appium MCP wiring. */
  appiumMcp?: boolean;
  /** mobile-mcp package version. Defaults to the pinned builder version. */
  mobileMcpVersion?: string;
}

export interface WorkerExtensionRelayConfig {
  /** Master switch. Default false. */
  enabled: boolean;
  /** Transitional legacy native-host registration for old one-port extensions. Default true when enabled. */
  legacyNameRegistration?: boolean;
  /** Worker-local socket/pipe path for the browser native host to connect to. */
  socketPath?: string;
  /** Worker-local native-host token. Generated locally; never sent by coordinator config. */
  extensionToken?: string;
  /**
   * A disposable worker's own browser (an absolute path to Chrome for Testing or Chromium, never stable Chrome). Read from
   * the config file only: the coordinator's config.update cannot set it. Ignored with a reported reason on the default
   * home. On Windows the browser registers a native host name of its own. See worker-test-browser.ts.
   */
  testBrowserPath?: string;
  /**
   * With `testBrowserPath`: the test browser opens a local sign-in page and shares it as a tab, so saved-login requests
   * can be tried against this disposable worker. Config file only, like `testBrowserPath`.
   */
  testBrowserSharedTab?: boolean;
}

export interface WorkerFileTransferConfig {
  /** Master switch. Default true for new installs. */
  enabled: boolean;
  roots?: WorkerNodeFileTransferRoot[];
  maxFileBytes?: number;
}

export interface WorkerConfig {
  /** Explicit local policy; cannot be enabled by the remote config.update RPC. */
  codexDeviceLogin?: CodexDeviceLoginPolicy;
  /** Same, for a Copilot account (named by its GitHub login). */
  copilotDeviceLogin?: CopilotDeviceLoginPolicy;
  /**
   * A disposable worker keeps its Claude and Codex sign-ins in its own home instead of sharing this computer's.
   * File only (the installer-less test fixture writes it); config.update cannot set it.
   */
  isolatedProviderState?: true;
  /**
   * A disposable worker leaves these Codex policy capabilities out of its report, so the controller treats it as an older
   * build (see omitted-capabilities.ts). File only: config.update cannot set it, and a worker whose config does not also set
   * `isolatedProviderState` (the disposable fixture's marker; no installer writes it) refuses to load a config that names any.
   */
  omitCapabilities?: OmittableCapability[];
  /** Explicit local policy for Claude one-year tokens (mint here, hold for sessions here); not settable by config.update. */
  claudeToken?: { enabled: true };
  /**
   * Claude accounts already signed in here by this computer's own Harness: the controller's account id -> that Harness's
   * profile folder. Sessions for those accounts use that one sign-in instead of needing a second. The spawn-time check
   * still refuses a folder signed in as anyone else. File only: config.update cannot set it.
   */
  claudeAccountHomes?: Record<string, string>;
  /** Explicit local policy for Copilot and Cursor keys (hold them for sessions here); not settable by config.update. */
  providerKey?: { enabled: true };
  nodeId: string;
  name: string;
  coordinatorUrl?: string;
  /**
   * Additional coordinator URLs tried, in order, when `coordinatorUrl` is
   * unreachable. Lets a worker survive the host's LAN IP changing by pairing a
   * stable Tailscale name alongside the LAN address, without relying on mDNS.
   */
  coordinatorUrls?: string[];
  /**
   * URLs the coordinator last advertised for itself (`node.coordinatorAddresses`),
   * tried after the configured ones. Replaced wholesale on every advertisement,
   * so a stale LAN address the coordinator no longer holds drops out.
   */
  advertisedCoordinatorUrls?: string[];
  authToken: string;
  nodeToken?: string;
  recoveryToken?: string;
  namespace: string;
  /** Disable every home-network discovery path for Tailscale-only pairings. Default true. */
  discoveryEnabled?: boolean;
  maxConcurrentInstances: number;
  workingDirectories: string[];
  reconnectIntervalMs: number;
  heartbeatIntervalMs: number;
  /** Opt-in browser automation (default disabled). */
  browserAutomation?: WorkerBrowserAutomationConfig;
  /** Opt-in Android automation (default disabled). */
  androidAutomation?: WorkerAndroidAutomationConfig;
  /** Opt-in remote existing-tab relay through the Chrome extension (default disabled). */
  extensionRelay?: WorkerExtensionRelayConfig;
  /** Allowlisted roots for coordinator-worker file transfer. */
  fileTransfer?: WorkerFileTransferConfig;
  /**
   * Automatic self-update from the git checkout this worker runs from.
   * On by default; `{ "enabled": false }` turns it off.
   */
  autoUpdate?: { enabled?: boolean };
}

interface PairingConfigFile {
  token?: unknown;
  host?: unknown;
  port?: unknown;
  requireTls?: unknown;
}

export const DEFAULT_CONFIG_PATH = path.join(resolveWorkerHome(), 'worker-node.json');

/**
 * Expand a leading `~` (bare, `~/…`, or `~\…`) to the OS home directory. Node
 * does NOT do this itself — `~` is a shell convention — so a config value like
 * `~` or `~/code` is otherwise used verbatim and, on Windows especially, walks a
 * bogus literal `~\…` path (the 2026-07-03 `~\AppData\Local\…` scan warnings).
 * Anything without a `~` prefix is returned unchanged.
 */
export function expandHomePath(p: string, homedir: string = os.homedir()): string {
  if (typeof p !== 'string' || p.length === 0) {
    return p;
  }
  if (p === '~') {
    return homedir;
  }
  if (p.startsWith('~/') || p.startsWith('~\\')) {
    return path.join(homedir, p.slice(2));
  }
  return p;
}

/**
 * Normalize the configured working directories for runtime use: expand `~`,
 * drop empty/whitespace-only entries, and de-duplicate. The persisted config
 * file keeps the user's original (portable) `~` form — this expansion is applied
 * only to the in-memory config the worker actually scans/serves.
 */
export function normalizeWorkingDirectories(
  dirs: string[] | undefined,
  homedir: string = os.homedir(),
): string[] {
  if (!Array.isArray(dirs)) {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const dir of dirs) {
    if (typeof dir !== 'string') {
      continue;
    }
    const trimmed = dir.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const expanded = expandHomePath(trimmed, homedir);
    if (!seen.has(expanded)) {
      seen.add(expanded);
      out.push(expanded);
    }
  }
  return out;
}

/**
 * Where sessions may run on a computer nobody has chosen folders for: the
 * signed-in user's home folder. The worker already runs as that user, so this
 * grants nothing the user does not have; `--workdir` narrows it.
 */
export function defaultWorkingDirectories(homedir: string = os.homedir()): string[] {
  return [homedir];
}

/** The hostname without macOS's `.local` suffix, used until a friendly name is given. */
export function defaultWorkerName(hostname: string = os.hostname()): string {
  return hostname.replace(/\.local$/i, '') || hostname;
}

const DEFAULTS: WorkerConfig = {
  nodeId: '',
  name: defaultWorkerName(),
  coordinatorUrl: undefined,
  authToken: '',
  nodeToken: undefined,
  namespace: 'default',
  maxConcurrentInstances: 10,
  workingDirectories: [],
  reconnectIntervalMs: 5_000,
  heartbeatIntervalMs: 10_000,
};

const DEFAULT_FILE_TRANSFER_MAX_BYTES = 50 * 1024 * 1024;

/**
 * Load worker config from disk. Creates a default config file on first run.
 * CLI flags override file values: --coordinator, --name, --token.
 */
export function loadWorkerConfig(configPath = DEFAULT_CONFIG_PATH): WorkerConfig {
  let fileConfig: Partial<WorkerConfig> = {};

  if (fs.existsSync(configPath)) {
    // Strip a UTF-8 BOM if present — Windows tools (PowerShell 5's
    // `Set-Content -Encoding UTF8`, Notepad) write one, and JSON.parse rejects it.
    const raw = fs.readFileSync(configPath, 'utf-8').replace(/^\uFEFF/, '');
    fileConfig = normalizeFileConfig(JSON.parse(raw) as Partial<WorkerConfig> & PairingConfigFile);
  }

  const merged: WorkerConfig = { ...DEFAULTS, ...fileConfig };
  // A custom home does not prove a disposable worker (installed and service workers use one): require the fixture's marker.
  if (merged.omitCapabilities && merged.isolatedProviderState !== true) {
    throw new Error(`${configPath} names omitCapabilities, which only a disposable test worker (one whose config sets isolatedProviderState) may use. Remove it.`);
  }

  // Generate stable nodeId on first run
  if (!merged.nodeId) {
    merged.nodeId = crypto.randomUUID();
  }
  const relayConfig = merged.extensionRelay;
  merged.extensionRelay = ensureExtensionRelayDefaults(
    relayConfig ? {
      ...relayConfig,
      legacyNameRegistration: relayConfig.legacyNameRegistration ?? isDefaultWorkerHome(path.dirname(configPath)),
    } : undefined,
    () => defaultExtensionRelaySocketPath(path.dirname(configPath)),
  );
  merged.fileTransfer = normalizeFileTransferConfig(merged.fileTransfer, os.homedir(), path.dirname(configPath));

  // Apply CLI overrides
  const args = parseCliArgs(process.argv.slice(2));
  if (args['coordinator']) merged.coordinatorUrl = normalizeCoordinatorUrl(args['coordinator']);
  if (args['name']) merged.name = args['name'];
  if (args['namespace']) merged.namespace = args['namespace'];
  const persistableConfig: WorkerConfig = { ...merged };

  // Prefer the environment variable for the auth token so it does not
  // appear in the OS process table (visible via `ps aux` to all local
  // users). The env-var form is set by the coordinator when it spawns
  // the worker. The --token CLI flag is kept as a deprecated fallback
  // for one release cycle.
  const envToken = process.env['AIO_WORKER_TOKEN'];
  if (envToken) {
    merged.authToken = envToken;
  } else if (args['token']) {
    merged.authToken = args['token'];
    persistableConfig.authToken = args['token'];
  }

  // Persist generated values back. Do this BEFORE expanding `~` so the saved
  // config keeps the user's portable home-relative form rather than a
  // machine-specific absolute path.
  persistConfig(configPath, persistableConfig);

  // Expand `~` and de-duplicate working directories for runtime use. Every
  // consumer (capability scan, instance manager, filesystem handler, sync,
  // terminal) reads this in-memory value, so a single normalization here fixes
  // them all. Reassign to a NEW array so `persistableConfig` keeps the original.
  merged.workingDirectories = normalizeWorkingDirectories(merged.workingDirectories);

  return merged;
}

export function getConfiguredCoordinatorUrl(
  config: Pick<WorkerConfig, 'coordinatorUrl' | 'coordinatorUrls'>,
): string | undefined {
  const primary = normalizeCoordinatorUrl(config.coordinatorUrl);
  if (primary) {
    return primary;
  }
  return config.coordinatorUrls
    ?.map((url) => normalizeCoordinatorUrl(url))
    .find((url): url is string => Boolean(url));
}

/**
 * The coordinator address a config file holds, read without loading (which
 * rewrites the file). An unpaired worker uses this while it waits, so it never
 * writes over a pairing `aio-worker pair` is saving at the same moment.
 */
export function readConfiguredCoordinatorUrl(configPath: string): string | undefined {
  const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8').replace(/^\uFEFF/, '')) as Partial<WorkerConfig> & PairingConfigFile;
  return getConfiguredCoordinatorUrl(coordinatorFields(raw));
}

function coordinatorFields(
  fileConfig: Partial<WorkerConfig> & PairingConfigFile,
): Pick<WorkerConfig, 'coordinatorUrl' | 'coordinatorUrls'> {
  const fields: Pick<WorkerConfig, 'coordinatorUrl' | 'coordinatorUrls'> = {};
  if (typeof fileConfig.coordinatorUrl === 'string') {
    fields.coordinatorUrl = normalizeCoordinatorUrl(fileConfig.coordinatorUrl);
  }
  if (Array.isArray(fileConfig.coordinatorUrls)) {
    fields.coordinatorUrls = fileConfig.coordinatorUrls
      .map((url) => normalizeCoordinatorUrl(url))
      .filter((url): url is string => Boolean(url));
  }
  if (typeof fileConfig.host === 'string' && isValidPort(fileConfig.port)) {
    const protocol = fileConfig.requireTls === true ? 'wss' : 'ws';
    fields.coordinatorUrl = `${protocol}://${formatHostPort(fileConfig.host, fileConfig.port)}`;
  }
  return fields;
}

function normalizeFileConfig(fileConfig: Partial<WorkerConfig> & PairingConfigFile): Partial<WorkerConfig> {
  const normalized: Partial<WorkerConfig> = { ...fileConfig };

  if (!normalized.authToken && typeof fileConfig.token === 'string') {
    normalized.authToken = fileConfig.token;
  }

  Object.assign(normalized, coordinatorFields(fileConfig));
  if (Array.isArray(fileConfig.advertisedCoordinatorUrls)) {
    normalized.advertisedCoordinatorUrls = fileConfig.advertisedCoordinatorUrls
      .map((url) => normalizeCoordinatorUrl(url))
      .filter((url): url is string => Boolean(url));
  } else {
    delete normalized.advertisedCoordinatorUrls;
  }

  if (typeof fileConfig.discoveryEnabled !== 'boolean') delete normalized.discoveryEnabled;
  normalized.browserAutomation = normalizeBrowserAutomation(fileConfig.browserAutomation);
  normalized.androidAutomation = normalizeAndroidAutomation(fileConfig.androidAutomation);
  normalized.extensionRelay = normalizeExtensionRelay(fileConfig.extensionRelay);
  if (fileConfig.isolatedProviderState !== true) delete normalized.isolatedProviderState;
  const omitted = normalizeOmittedCapabilities(fileConfig.omitCapabilities);
  if (omitted) normalized.omitCapabilities = omitted;
  else delete normalized.omitCapabilities;
  if (fileConfig.claudeAccountHomes !== undefined) assertClaudeAccountHomes(fileConfig.claudeAccountHomes);

  return normalized;
}

/** Refused rather than skipped: a mistyped entry would otherwise look like an account that is signed out here. */
function assertClaudeAccountHomes(raw: unknown): void {
  const entries = raw && typeof raw === 'object' && !Array.isArray(raw) ? Object.entries(raw) : null;
  const valid = entries?.every(([id, home]) => PROVIDER_ACCOUNT_PROFILE_ID_PATTERN.test(id) && id !== LEGACY_ACCOUNT_PROFILE_ID
    && typeof home === 'string' && path.isAbsolute(home));
  if (!valid) throw new Error('claudeAccountHomes in the worker config must map named account ids to absolute folder paths.');
}

export function normalizeCoordinatorUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return undefined;
  }
  const trimmed = value.trim();
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
      return undefined;
    }
    url.search = '';
    url.hash = '';
    return url.pathname === '/' ? `${url.protocol}//${url.host}` : url.toString();
  } catch {
    return undefined;
  }
}

/**
 * Sanitize the untrusted `browserAutomation` block from disk. Returns undefined
 * (feature off) for anything that isn't an object explicitly enabling it, so a
 * malformed or partial block can never silently turn browser automation on.
 */
function normalizeBrowserAutomation(
  raw: unknown,
): WorkerBrowserAutomationConfig | undefined {
  if (!raw || typeof raw !== 'object') {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  if (obj['enabled'] !== true) {
    return undefined;
  }
  const result: WorkerBrowserAutomationConfig = { enabled: true };
  if (typeof obj['profileDir'] === 'string' && obj['profileDir'].trim().length > 0) {
    result.profileDir = obj['profileDir'];
  }
  if (typeof obj['headless'] === 'boolean') {
    result.headless = obj['headless'];
  }
  if (typeof obj['chromePath'] === 'string' && obj['chromePath'].trim().length > 0) {
    result.chromePath = obj['chromePath'];
  }
  if (isValidPort(obj['remoteDebuggingPort'])) {
    result.remoteDebuggingPort = obj['remoteDebuggingPort'];
  }
  return result;
}

/**
 * Sanitize the untrusted `androidAutomation` block from disk. Returns undefined
 * (feature off) for anything that is not an object explicitly enabling it.
 * Defaults are applied only after `enabled === true`; malformed optional fields
 * are ignored instead of being persisted into runtime decisions.
 */
function normalizeAndroidAutomation(
  raw: unknown,
): WorkerAndroidAutomationConfig | undefined {
  if (!raw || typeof raw !== 'object') {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  if (obj['enabled'] !== true) {
    return undefined;
  }

  const result: WorkerAndroidAutomationConfig = {
    enabled: true,
    headlessEmulator: true,
    maxEmulators: 1,
    bootTimeoutMs: 180_000,
    allowPhysicalDevices: true,
    injectMaestroMcp: false,
    appiumMcp: false,
  };

  if (typeof obj['sdkPath'] === 'string' && obj['sdkPath'].trim().length > 0) {
    result.sdkPath = obj['sdkPath'];
  }
  if (typeof obj['defaultAvd'] === 'string' && obj['defaultAvd'].trim().length > 0) {
    result.defaultAvd = obj['defaultAvd'];
  }
  if (typeof obj['headlessEmulator'] === 'boolean') {
    result.headlessEmulator = obj['headlessEmulator'];
  }
  if (isValidMaxEmulators(obj['maxEmulators'])) {
    result.maxEmulators = obj['maxEmulators'];
  }
  if (isValidPositiveInteger(obj['bootTimeoutMs'])) {
    result.bootTimeoutMs = obj['bootTimeoutMs'];
  }
  if (typeof obj['allowPhysicalDevices'] === 'boolean') {
    result.allowPhysicalDevices = obj['allowPhysicalDevices'];
  }
  if (typeof obj['injectMaestroMcp'] === 'boolean') {
    result.injectMaestroMcp = obj['injectMaestroMcp'];
  }
  if (typeof obj['appiumMcp'] === 'boolean') {
    result.appiumMcp = obj['appiumMcp'];
  }
  if (typeof obj['mobileMcpVersion'] === 'string' && obj['mobileMcpVersion'].trim().length > 0) {
    result.mobileMcpVersion = obj['mobileMcpVersion'];
  }
  return result;
}

function normalizeExtensionRelay(
  raw: unknown,
): WorkerExtensionRelayConfig | undefined {
  if (!raw || typeof raw !== 'object') {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  const result: WorkerExtensionRelayConfig = {
    enabled: obj['enabled'] === true,
  };
  if (typeof obj['legacyNameRegistration'] === 'boolean') {
    result.legacyNameRegistration = obj['legacyNameRegistration'];
  }
  if (typeof obj['socketPath'] === 'string' && obj['socketPath'].trim().length > 0) {
    result.socketPath = obj['socketPath'];
  }
  if (typeof obj['extensionToken'] === 'string' && obj['extensionToken'].trim().length >= 16) {
    result.extensionToken = obj['extensionToken'];
  }
  if (typeof obj['testBrowserPath'] === 'string' && obj['testBrowserPath'].trim().length > 0) {
    result.testBrowserPath = obj['testBrowserPath'];
  }
  if (obj['testBrowserSharedTab'] === true) {
    result.testBrowserSharedTab = true;
  }
  return result;
}

export function normalizeFileTransferConfig(
  raw: unknown,
  homedir: string = os.homedir(),
  workerHome: string = path.join(homedir, '.orchestrator'),
): WorkerFileTransferConfig {
  if (!raw || typeof raw !== 'object') {
    return {
      enabled: true,
      maxFileBytes: DEFAULT_FILE_TRANSFER_MAX_BYTES,
      roots: defaultFileTransferRoots(homedir, workerHome),
    };
  }
  const obj = raw as Record<string, unknown>;
  const enabled = obj['enabled'] !== false;
  const maxFileBytes = normalizeMaxFileBytes(obj['maxFileBytes']);
  if (!enabled) {
    return { enabled: false, maxFileBytes, roots: [] };
  }
  const roots = Array.isArray(obj['roots'])
    ? normalizeFileTransferRoots(obj['roots'], homedir)
    : [];
  return {
    enabled: true,
    maxFileBytes,
    roots: roots.length > 0 ? roots : defaultFileTransferRoots(homedir, workerHome),
  };
}

function normalizeFileTransferRoots(
  rawRoots: unknown[],
  homedir: string,
): WorkerNodeFileTransferRoot[] {
  const seen = new Set<string>();
  const roots: WorkerNodeFileTransferRoot[] = [];
  for (const rawRoot of rawRoots) {
    if (!rawRoot || typeof rawRoot !== 'object') {
      continue;
    }
    const root = rawRoot as Record<string, unknown>;
    const id = typeof root['id'] === 'string' && root['id'].trim()
      ? root['id'].trim()
      : 'custom';
    const rawPath = typeof root['path'] === 'string' ? root['path'].trim() : '';
    if (!rawPath) {
      continue;
    }
    const resolvedPath = expandHomePath(rawPath, homedir);
    if (seen.has(resolvedPath)) {
      continue;
    }
    const read = root['read'] === true;
    const write = root['write'] === true;
    if (!read && !write) {
      continue;
    }
    seen.add(resolvedPath);
    roots.push({
      id,
      label: typeof root['label'] === 'string' && root['label'].trim()
        ? root['label'].trim()
        : id,
      path: resolvedPath,
      read,
      write,
      ...(root['approvalRequired'] === true ? { approvalRequired: true } : {}),
    });
  }
  return roots;
}

function defaultFileTransferRoots(homedir: string, workerHome: string): WorkerNodeFileTransferRoot[] {
  const scratchPath = defaultFileTransferScratchPath(workerHome);
  fs.mkdirSync(scratchPath, { recursive: true });
  const roots: WorkerNodeFileTransferRoot[] = [
    {
      id: 'scratch',
      label: 'Harness Scratch',
      path: scratchPath,
      read: true,
      write: true,
    },
  ];
  for (const [id, label, folder] of [
    ['downloads', 'Downloads', 'Downloads'],
    ['documents', 'Documents', 'Documents'],
    ['desktop', 'Desktop', 'Desktop'],
  ] as const) {
    const folderPath = path.join(homedir, folder);
    if (fs.existsSync(folderPath)) {
      roots.push({ id, label, path: folderPath, read: true, write: false });
    }
  }
  return roots;
}

function defaultFileTransferScratchPath(workerHome: string): string {
  return path.join(workerHome, '_scratch', 'aio-transfers');
}

function normalizeMaxFileBytes(value: unknown): number {
  if (!isValidPositiveInteger(value)) {
    return DEFAULT_FILE_TRANSFER_MAX_BYTES;
  }
  return Math.min(value, DEFAULT_FILE_TRANSFER_MAX_BYTES);
}

export function ensureExtensionRelayDefaults(
  config: WorkerExtensionRelayConfig | undefined,
  defaultSocketPath: () => string,
): WorkerExtensionRelayConfig | undefined {
  if (!config) {
    return undefined;
  }
  if (!config.enabled) {
    return { ...config, enabled: false };
  }
  return {
    ...config,
    enabled: true,
    legacyNameRegistration: config.legacyNameRegistration ?? true,
    socketPath: config.socketPath ?? defaultSocketPath(),
    extensionToken: config.extensionToken ?? crypto.randomBytes(32).toString('hex'),
  };
}

/** Default automation profile dir — sibling of the worker config file. */
export function defaultBrowserAutomationProfileDir(): string {
  return path.join(resolveWorkerHome(), 'browser-automation-profile');
}

export function defaultExtensionRelaySocketPath(home = resolveWorkerHome()): string {
  return workerRelaySocketPath(home);
}

function isValidPort(port: unknown): port is number {
  return typeof port === 'number' && Number.isInteger(port) && port > 0 && port <= 65535;
}

function isValidPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function isValidMaxEmulators(value: unknown): value is number {
  return isValidPositiveInteger(value) && value <= 4;
}

function parseCliArgs(argv: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--') && i + 1 < argv.length) {
      const key = arg.slice(2);
      result[key] = argv[++i];
    }
  }
  return result;
}

export function persistConfig(configPath: string, config: WorkerConfig): void {
  const dir = path.dirname(configPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', 'utf-8');
}

export function resolveConfigPath(serviceMode: boolean): string {
  if (serviceMode) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { servicePaths } = require('./service/paths') as typeof import('./service/paths');
    return servicePaths().configFile;
  }
  return DEFAULT_CONFIG_PATH;
}
