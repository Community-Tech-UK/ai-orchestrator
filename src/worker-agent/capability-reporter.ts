import * as os from 'os';
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import type {
  WorkerNodeCapabilities,
  WorkerLocalModelCapability,
  WorkerLocalSttCapability,
  WorkerLoadedModel,
  NodePlatform,
  WorkerNodeBrowserAutomationSummary,
  WorkerNodeAndroidAutomationSummary,
  WorkerNodeExtensionRelaySummary,
  WorkerNodeFileTransferSummary,
  WorkerAgentBuildSummary,
} from '../shared/types/worker-node.types';
import type { OmittableCapability } from './omitted-capabilities';
import { getCachedIosAutomation } from './ios/ios-readiness';
import { getCachedHostReadiness } from './host-readiness';
import type { LocalNetworkState } from './local-network-evidence';
import { readWorkerCliVersions } from './worker-cli-versions';
import { readWorkerOpenCodeMajor } from './opencode-worker-capability';
import { CLI_REGISTRY, getCliCandidatePaths } from '../main/cli/cli-registry';
import { AUXILIARY_DISCOVERY_MAX_MODELS } from '../shared/types/auxiliary-llm.types';
import { LOCAL_AI_TARGET_NUMERIC_LIMITS } from '../shared/types/local-ai-guard.types';

/** WS15 — stable per-process epoch; a restart invalidates coordinator cursors. */
const STREAM_EPOCH = Date.now();
import type { CanonicalCliType } from '../shared/types/settings.types';
import { ProjectDiscovery } from '../main/remote-node/project-discovery';
import { getAccountProfilesRoot, sharedClaudeAccountIds } from '../main/cli/adapters/account-pool/provider-account-home-resolver';
import { listWorkerAccountProfileIds, listWorkerOpenCodeAccountProfileIds } from './worker-account-route';
import { getCachedWorkerSignIns } from './worker-sign-ins';
import { listWorkerCopilotSignIns } from './worker-copilot-sign-ins';
import { getLatestHostHealthSample } from './host-health-sampler';
import {
  OLLAMA_LOCAL_BASE_URL,
  LMSTUDIO_LOCAL_BASE_URL,
  SPEACHES_STT_LOCAL_BASE_URL,
  LOCAL_MODEL_PROBE_TIMEOUT_MS,
} from './local-model-config';
import { workerBrowserExtensionFolder } from './browser-extension-folder';
import { getCachedExtensionInstallRecord } from './extension-install-record';

const EXTENSION_FOLDER = workerBrowserExtensionFolder();

function extensionFolderField(): { extensionFolder?: string } {
  return EXTENSION_FOLDER ? { extensionFolder: EXTENSION_FOLDER } : {};
}

/**
 * One long-lived scanner for the whole process.
 *
 * `reportCapabilities` runs on every heartbeat (10s by default), so building a
 * `ProjectDiscovery` per call threw away its state each time — including the
 * "has this project set actually changed?" check that keeps the scan out of the
 * log. That wrote ~8,600 identical lines a day into worker-agent.log and
 * rotated the crash forensics out of the window.
 */
const sharedProjectDiscovery = new ProjectDiscovery();

const WORKER_AGENT_STARTED_AT = Date.now();
/** Lets the coordinator tell a computer restart from a worker restart after an outage. */
const HOST_BOOTED_AT = Math.round(Date.now() - os.uptime() * 1000);
const WORKER_AGENT_VERSION =
  process.env['AIO_WORKER_AGENT_VERSION']
  ?? process.env['npm_package_version']
  ?? '0.1.0';

type WorkerBuildStatus = Pick<WorkerAgentBuildSummary, 'buildCommit' | 'autoUpdate'>;
let buildStatusProvider: (() => WorkerBuildStatus) | null = null;

/** Registered once by the self-update wiring; its result rides on every heartbeat. */
export function setWorkerBuildStatusProvider(provider: (() => WorkerBuildStatus) | null): void {
  buildStatusProvider = provider;
}

/**
 * Detect local capabilities (CLIs, browser, GPU, memory) for reporting
 * to the coordinator. Called once on startup and periodically on heartbeat.
 */
let lastCpuTimes: os.CpuInfo['times'][] | null = null;

function withBusyCores(busyCores: number | undefined): { busyCores?: number } {
  return busyCores === undefined ? {} : { busyCores };
}

/**
 * Cores in use on average since the previous call, from the kernel's per-core tick counters, so it works on Windows,
 * which has no load average. Undefined the first time, and whenever the core count changes.
 */
export function busyCoresSinceLastReport(sample: () => os.CpuInfo[] = os.cpus): number | undefined {
  const now = sample().map(cpu => cpu.times);
  const before = lastCpuTimes;
  lastCpuTimes = now;
  if (!before || before.length !== now.length || now.length === 0) return undefined;
  let busy = 0;
  let total = 0;
  now.forEach((times, core) => {
    const was = before[core]!;
    const idle = times.idle - was.idle;
    const all = (times.user - was.user) + (times.nice - was.nice) + (times.sys - was.sys) + (times.irq - was.irq) + idle;
    if (all <= 0) return;
    busy += all - idle;
    total += all;
  });
  return total > 0 ? Math.round((busy / total) * now.length * 10) / 10 : undefined;
}

/** Values the worker computes itself and hands to the reporter. All optional. */
export interface ReportCapabilitiesExtras {
  codexDeviceLogin?: 1;
  copilotDeviceLogin?: 1;
  claudeToken?: 1;
  providerKey?: 1;
  /** A disposable worker's config names these Codex policy capabilities to leave out, so it reads as an older build. */
  omitCapabilities?: readonly OmittableCapability[];
  /** Plain-words reason the worker had trouble connecting (macOS Local Network block). Sent as `connectionNotice`. */
  connectionNotice?: string;
  /** What the worker learned about macOS Local Network access; feeds the host check. Default 'unknown'. */
  localNetwork?: LocalNetworkState;
  /** Program name macOS lists under Local Network (default: the running program's file name). */
  localNetworkBinaryName?: string;
  /** The worker's config folder, searched for Xcode build logs (default ~/.orchestrator). */
  configDir?: string;
}

export async function reportCapabilities(
  workingDirectories: string[],
  maxConcurrentInstances = 10,
  browserAutomation?: WorkerNodeBrowserAutomationSummary,
  androidAutomation?: WorkerNodeAndroidAutomationSummary,
  extensionRelay?: WorkerNodeExtensionRelaySummary,
  fileTransfer?: WorkerNodeFileTransferSummary,
  extras: ReportCapabilitiesExtras = {},
): Promise<WorkerNodeCapabilities> {
  const supportedClis = detectClis();
  const openCodeMajor = supportedClis.includes('opencode') ? await readWorkerOpenCodeMajor() : undefined;
  const cliVersions = supportedClis.includes('claude') ? await readWorkerCliVersions() : {};
  const gpu = detectGpu();
  const omitted = new Set<string>(extras.omitCapabilities ?? []);

  const projects = await sharedProjectDiscovery.scan(workingDirectories);

  const localModelEndpoints = await detectLocalModelEndpoints();
  const localSttEndpoints = await detectLocalSttEndpoints();

  const hasBrowserRuntime = resolveChromeExecutablePath() !== null;
  const accountProfileIds = listWorkerAccountProfileIds(getAccountProfilesRoot, sharedClaudeAccountIds());
  // MiMo accounts keep no profile home on this node (one OpenCode key store),
  // so their advertisement comes from `opencode auth list` instead.
  const openCodeAccountProfileIds = await listWorkerOpenCodeAccountProfileIds();
  if (openCodeAccountProfileIds.length > 0) {
    accountProfileIds.opencode = openCodeAccountProfileIds;
  }

  // Cached values only: the first report carries none and a later one picks them up, so connecting never waits.
  const signIns = getCachedWorkerSignIns({ supportedClis, accountProfileIds });
  const copilotSignIns = await listWorkerCopilotSignIns(supportedClis);
  const iosAutomation = getCachedIosAutomation({ workingDirectories, configDir: extras.configDir });
  // What Chrome's own profile files say about the unpacked extension (read-only, cached for a minute).
  const installRecord = extensionRelay?.enabled && EXTENSION_FOLDER
    ? await getCachedExtensionInstallRecord(EXTENSION_FOLDER)
    : undefined;
  const hostReadiness = getCachedHostReadiness({
    localNetwork: extras.localNetwork ?? 'unknown',
    ...(extras.localNetworkBinaryName ? { binaryName: extras.localNetworkBinaryName } : {}),
  });

  return {
    workerAgent: {
      version: WORKER_AGENT_VERSION,
      startedAt: WORKER_AGENT_STARTED_AT,
      hostBootedAt: HOST_BOOTED_AT,
      ...(buildStatusProvider?.() ?? {}),
    },
    platform: process.platform as NodePlatform,
    arch: process.arch,
    cpuCores: os.cpus().length,
    totalMemoryMB: Math.round(os.totalmem() / (1024 * 1024)),
    availableMemoryMB: Math.round(os.freemem() / (1024 * 1024)),
    ...withBusyCores(busyCoresSinceLastReport()),
    gpuName: gpu.name,
    gpuMemoryMB: gpu.memoryMB,
    supportedClis,
    ...(openCodeMajor ? { openCodeMajor } : {}),
    // This worker applies the carried Claude spawn policy (see SpawnParams).
    claudeSpawnPolicy: 2,
    cliVersions,
    instanceModelChange: 1,
    stallProcessSampling: 1,
    ...(process.platform === 'win32' ? { keepAwake: 1 as const } : {}),
    ...(omitted.has('codexSpawnMetadata') ? {} : { codexSpawnMetadata: 1 as const }),
    ...(extras.codexDeviceLogin === 1 ? { codexDeviceLogin: 1 as const } : {}),
    ...(extras.copilotDeviceLogin === 1 ? { copilotDeviceLogin: 1 as const } : {}),
    ...(extras.claudeToken === 1 ? { claudeToken: 1 as const } : {}),
    ...(extras.providerKey === 1 ? { providerKey: 1 as const } : {}),
    ...(omitted.has('codexHelperPolicy') ? {} : { codexHelperPolicy: 1 as const }),
    ...(omitted.has('codexThreadCredits') ? {} : { codexThreadCredits: 1 as const }), // This worker forwards `session_thread_credits` telemetry (see worker-instance-telemetry).
    ...(omitted.has('codexExecSkillsPolicy') ? {} : { codexExecSkillsPolicy: 1 as const }), // This worker's command-mode Codex applies the skills policy (see codexExecPolicyArgs).
    queuePushGuard: 1, // This worker builds the Plan Queue push guard itself (see SpawnParams).
    claudeLinearRun: 1, // This worker takes Linear's tools away from a Claude session that asks (see SpawnParams.linearRun).
    queueJobs: 1, // This worker answers the `queue.*` calls (src/worker-agent/queue-jobs/).
    queueProjectCheck: 2,
    queueSendOnlyFiles: 1, // This worker leaves the send-only folder out of what it returns (see queue-planning-folder).
    ...(supportedClis.includes('claude') ? { queueReadOnly: 1 as const } : {}),
    hasBrowserRuntime,
    // True only when browser automation is explicitly enabled in worker config
    // AND a Chrome/Chromium executable is resolvable — i.e. the worker can
    // actually inject the chrome-devtools MCP server into spawned agents.
    hasBrowserMcp: (browserAutomation?.enabled ?? false) && hasBrowserRuntime,
    ...(browserAutomation ? { browserAutomation } : {}),
    hasExtensionRelay: (extensionRelay?.enabled ?? false) && (extensionRelay?.running ?? false),
    // Where to load the unpacked extension, so Settings can say it until the extension makes contact.
    ...(extensionRelay
      ? { extensionRelay: { ...extensionRelay, ...extensionFolderField(), ...(installRecord ? { installRecord } : {}) } }
      : {}),
    hasAndroidMcp: (androidAutomation?.enabled ?? false) && Boolean(androidAutomation?.adbVersion),
    ...(androidAutomation ? { androidAutomation } : {}),
    ...(iosAutomation ? { iosAutomation } : {}),
    ...(hostReadiness ? { hostReadiness } : {}),
    ...(extras.connectionNotice ? { connectionNotice: extras.connectionNotice.slice(0, 500) } : {}),
    hasDocker: detectDocker(),
    ...(Object.keys(accountProfileIds).length > 0 ? { accountProfileIds } : {}),
    ...(signIns ? { signIns } : {}),
    ...(copilotSignIns ? { copilotSignIns } : {}),
    maxConcurrentInstances,
    // WS15: this worker buffers durable events and supports seq/ack/replay.
    streamDurability: 1,
    streamEpoch: STREAM_EPOCH,
    workingDirectories,
    browsableRoots: workingDirectories,
    ...(fileTransfer ? { fileTransfer } : {}),
    discoveredProjects: projects,
    localModelEndpoints,
    localSttEndpoints,
    ...hostHealthField(),
  };
}

function hostHealthField(): { hostHealth?: WorkerNodeCapabilities['hostHealth'] } {
  const hostHealth = getLatestHostHealthSample();
  return hostHealth ? { hostHealth } : {};
}

async function detectLocalModelEndpoints(): Promise<WorkerLocalModelCapability[]> {
  const endpoints: WorkerLocalModelCapability[] = [];

  // Probe worker-local model servers. The coordinator must NOT use these
  // 127.0.0.1 URLs directly — they are worker-local and only ever accessed via
  // the auxiliaryModel RPC proxy.
  const ollama = await probeOllamaCapability();
  if (ollama) {
    endpoints.push(ollama);
  } else if (isOllamaInstalled()) {
    // Installed but not currently responding — advertise as unhealthy so the
    // coordinator can surface it (e.g. "start Ollama") rather than hide it.
    endpoints.push({
      provider: 'ollama',
      endpointId: endpointIdForLocalModelProvider('ollama'),
      baseUrl: OLLAMA_LOCAL_BASE_URL,
      models: [],
      healthy: false,
    });
  }

  // LM Studio (OpenAI-compatible server on the default port). Mirrors the
  // Ollama handling: advertise the live endpoint when the local server is
  // running, otherwise advertise it as unhealthy when LM Studio is installed so
  // the coordinator can surface "start the LM Studio local server".
  const lmStudio = await probeLmStudioCapability();
  if (lmStudio) {
    endpoints.push(lmStudio);
  } else if (isLmStudioInstalled()) {
    endpoints.push({
      provider: 'openai-compatible',
      endpointId: endpointIdForLocalModelProvider('openai-compatible'),
      baseUrl: LMSTUDIO_LOCAL_BASE_URL,
      models: [],
      healthy: false,
    });
  }

  return endpoints;
}

async function detectLocalSttEndpoints(): Promise<WorkerLocalSttCapability[]> {
  const endpoint = await probeOpenAiCompatibleSttCapability(SPEACHES_STT_LOCAL_BASE_URL);
  return endpoint ? [endpoint] : [];
}

/** Probe Ollama's native `/api/tags`. Returns null when unreachable. */
async function probeOllamaCapability(): Promise<WorkerLocalModelCapability | null> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), LOCAL_MODEL_PROBE_TIMEOUT_MS);
  try {
    const response = await fetch(`${OLLAMA_LOCAL_BASE_URL}/api/tags`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const data = await response.json() as { models?: { name: string }[] };
    return {
      provider: 'ollama',
      endpointId: endpointIdForLocalModelProvider('ollama'),
      baseUrl: OLLAMA_LOCAL_BASE_URL,
      // Bound raw advertised work before normalization; do not scan later rows
      // to replace malformed entries in the first advertised page.
      models: (data.models ?? [])
        .slice(0, AUXILIARY_DISCOVERY_MAX_MODELS)
        .map((m) => m.name),
      healthy: true,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

/** Probe LM Studio's OpenAI-compatible `/v1/models`. Returns null when unreachable. */
async function probeLmStudioCapability(): Promise<WorkerLocalModelCapability | null> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), LOCAL_MODEL_PROBE_TIMEOUT_MS);
  try {
    const response = await fetch(`${LMSTUDIO_LOCAL_BASE_URL}/v1/models`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const data = await response.json() as { data?: { id: string }[] };
    return {
      provider: 'openai-compatible',
      endpointId: endpointIdForLocalModelProvider('openai-compatible'),
      baseUrl: LMSTUDIO_LOCAL_BASE_URL,
      // Bound raw advertised work before normalization; do not scan later rows
      // to replace malformed entries in the first advertised page.
      models: (data.data ?? [])
        .slice(0, AUXILIARY_DISCOVERY_MAX_MODELS)
        .map((m) => m.id),
      loadedModels: await probeLmStudioLoadedModels(),
      healthy: true,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function probeOpenAiCompatibleSttCapability(
  baseUrl: string
): Promise<WorkerLocalSttCapability | null> {
  const models = await listOpenAiCompatibleModelIds(baseUrl);
  if (!models) return null;

  const hasAudioRoute = await probeAudioTranscriptionsRoute(baseUrl);
  if (!hasAudioRoute && !models.some(isLikelySttModelId)) {
    return null;
  }

  return {
    provider: 'openai-compatible',
    baseUrl,
    models,
    healthy: true,
  };
}

async function listOpenAiCompatibleModelIds(baseUrl: string): Promise<string[] | null> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), LOCAL_MODEL_PROBE_TIMEOUT_MS);
  try {
    const response = await fetch(`${baseUrl}/v1/models`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const data = await response.json() as { data?: { id: string }[] };
    return (data.data ?? [])
      .map((model) => model.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function probeAudioTranscriptionsRoute(baseUrl: string): Promise<boolean> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), LOCAL_MODEL_PROBE_TIMEOUT_MS);
  try {
    const response = await fetch(`${baseUrl}/v1/audio/transcriptions`, {
      method: 'GET',
      signal: controller.signal,
    });
    return response.status === 400 || response.status === 401 || response.status === 405;
  } catch {
    return false;
  } finally {
    clearTimeout(timeoutId);
  }
}

function isLikelySttModelId(modelId: string): boolean {
  const normalized = modelId.toLowerCase();
  return normalized.includes('whisper') ||
    normalized.includes('distil-large-v3') ||
    normalized.includes('transcribe');
}

/** Shape of LM Studio's native `/api/v0/models` rows we care about. */
interface LmStudioV0Model {
  id: string;
  state?: string;
  loaded_context_length?: number;
}

/** Pure: extract loaded models + their context from an `/api/v0/models` body. */
export function parseLmStudioLoadedModels(data: unknown): WorkerLoadedModel[] {
  const rows = (data as { data?: LmStudioV0Model[] } | null)?.data ?? [];
  const contextLimits = LOCAL_AI_TARGET_NUMERIC_LIMITS.minContextLength;
  return rows
    .filter((m): m is LmStudioV0Model & { loaded_context_length: number } =>
      m.state === 'loaded'
      && typeof m.loaded_context_length === 'number'
      && Number.isInteger(m.loaded_context_length)
      && m.loaded_context_length >= contextLimits.min
      && m.loaded_context_length <= contextLimits.max)
    .map((m) => ({ id: m.id, contextLength: m.loaded_context_length }));
}

/**
 * LM Studio's native `/api/v0/models` exposes per-model load state and the
 * context length each loaded model is resident with — richer than the
 * OpenAI-compatible `/v1/models` (which lists every downloaded model with no
 * load state). Returns undefined when the endpoint is unavailable so the
 * coordinator falls back to its size-based pick.
 */
async function probeLmStudioLoadedModels(): Promise<WorkerLoadedModel[] | undefined> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), LOCAL_MODEL_PROBE_TIMEOUT_MS);
  try {
    const resp = await fetch(`${LMSTUDIO_LOCAL_BASE_URL}/api/v0/models`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!resp.ok) return undefined;
    return parseLmStudioLoadedModels(await resp.json());
  } catch {
    return undefined;
  } finally {
    clearTimeout(timeoutId);
  }
}

function endpointIdForLocalModelProvider(
  provider: WorkerLocalModelCapability['provider'],
): string {
  return provider === 'ollama' ? 'ollama' : 'openai-compatible';
}

type DetectableCliType = CanonicalCliType | 'ollama';

function detectClis(): CanonicalCliType[] {
  const clis: { name: DetectableCliType; command: string }[] = [
    { name: 'claude', command: 'claude' },
    { name: 'codex', command: 'codex' },
    { name: 'antigravity', command: 'agy' },
    { name: 'copilot', command: 'gh' },
    { name: 'cursor', command: 'cursor-agent' },
    { name: 'grok', command: 'grok' },
    { name: 'opencode', command: 'opencode' },
    { name: 'ollama', command: 'ollama' },
  ];

  const found: CanonicalCliType[] = [];
  for (const cli of clis) {
    if (isCommandAvailable(cli.command) || (cli.name === 'opencode' && (isCommandAvailable('opencode2') || getCliCandidatePaths(CLI_REGISTRY.opencode).some((candidate) => fs.existsSync(candidate))))) {
      // ollama is detectable but not yet in CanonicalCliType; skip it for now
      if (cli.name !== 'ollama') {
        found.push(cli.name as CanonicalCliType);
      }
    }
  }
  return found;
}

function isCommandAvailable(command: string): boolean {
  try {
    const whichCmd = process.platform === 'win32' ? 'where' : 'which';
    execFileSync(whichCmd, [command], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

function isOllamaInstalled(): boolean {
  for (const installPath of getOllamaInstallPaths()) {
    if (installPath && fs.existsSync(installPath)) {
      return true;
    }
  }
  return false;
}

function getOllamaInstallPaths(): string[] {
  if (process.platform === 'win32') {
    return [
      `${process.env['LOCALAPPDATA'] ?? ''}\\Programs\\Ollama\\ollama.exe`,
      `${process.env['ProgramFiles'] ?? ''}\\Ollama\\ollama.exe`,
      `${process.env['ProgramFiles(x86)'] ?? ''}\\Ollama\\ollama.exe`,
    ];
  }
  return [];
}

function isLmStudioInstalled(): boolean {
  // The `lms` CLI ships with LM Studio and is the most reliable cross-platform
  // signal; fall back to known install locations when it is not on PATH.
  if (isCommandAvailable('lms')) {
    return true;
  }
  for (const installPath of getLmStudioInstallPaths()) {
    if (installPath && fs.existsSync(installPath)) {
      return true;
    }
  }
  return false;
}

function getLmStudioInstallPaths(): string[] {
  if (process.platform === 'win32') {
    const localAppData = process.env['LOCALAPPDATA'] ?? '';
    return [
      `${localAppData}\\Programs\\lm-studio\\LM Studio.exe`,
      `${localAppData}\\Programs\\LM Studio\\LM Studio.exe`,
      `${process.env['ProgramFiles'] ?? ''}\\LM Studio\\LM Studio.exe`,
    ];
  }
  if (process.platform === 'darwin') {
    return ['/Applications/LM Studio.app'];
  }
  // Linux: LM Studio ships as an AppImage with no canonical install path, so we
  // rely on the `lms` CLI check above plus the per-user config directory.
  return [`${process.env['HOME'] ?? ''}/.lmstudio`];
}

/**
 * Resolve the path to a Chrome/Chromium (or Edge, as a Chromium fallback)
 * executable for this platform, or null when none is found. Shared by capability
 * detection (`hasBrowserRuntime`) and the worker's browser automation manager,
 * which launches this binary with remote debugging. Pure filesystem checks — no
 * Electron, safe to call from the worker process.
 */
export function resolveChromeExecutablePath(): string | null {
  const candidates = process.platform === 'win32'
    ? ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
       'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
       ...(process.env['LOCALAPPDATA']
         ? [path.join(process.env['LOCALAPPDATA'], 'Google', 'Chrome', 'Application', 'chrome.exe')]
         : []),
       'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
       'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe']
    : process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
         '/Applications/Chromium.app/Contents/MacOS/Chromium',
         '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
      : [];

  for (const p of candidates) {
    try { fs.accessSync(p); return p; } catch { /* not found */ }
  }

  // Linux: no canonical install path — resolve via PATH.
  if (process.platform === 'linux') {
    for (const cmd of ['google-chrome', 'google-chrome-stable', 'chromium-browser', 'chromium']) {
      const resolved = resolveCommandPath(cmd);
      if (resolved) return resolved;
    }
  }
  return null;
}

/** Resolve a command to its absolute path via `which`/`where`, or null. */
function resolveCommandPath(command: string): string | null {
  try {
    const whichCmd = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(whichCmd, [command], { stdio: 'pipe' })
      .toString()
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0);
    return out ?? null;
  } catch {
    return null;
  }
}

function detectGpu(): { name?: string; memoryMB?: number } {
  if (process.platform === 'win32' || process.platform === 'linux') {
    try {
      const output = execFileSync(
        'nvidia-smi',
        ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'],
        { stdio: 'pipe', timeout: 5_000 },
      ).toString().trim();
      if (output) {
        const [name, memory] = output.split(',').map((s) => s.trim());
        return { name, memoryMB: parseInt(memory, 10) || undefined };
      }
    } catch { /* nvidia-smi not available */ }
  }
  return {};
}

function detectDocker(): boolean {
  return isCommandAvailable('docker');
}
