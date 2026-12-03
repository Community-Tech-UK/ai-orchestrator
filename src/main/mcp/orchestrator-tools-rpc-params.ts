/** The params every orchestrator-tools RPC request carries, and their validation. Split out of `orchestrator-tools-rpc-server.ts`. */
export interface OrchestratorToolsRpcParams {
  instanceId: string;
  /** Per-spawn capability token (AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_CAPABILITY). Verified only for requests that arrive over the real socket — see `assertSocketRequestCapability`. */
  capability?: string;
  payload: Record<string, unknown>;
}

export function parseOrchestratorToolsRpcParams(params: unknown): OrchestratorToolsRpcParams {
  if (!params || typeof params !== 'object') {
    throw new Error('Orchestrator-tools RPC params are required');
  }
  const value = params as Partial<OrchestratorToolsRpcParams>;
  if (typeof value.instanceId !== 'string' || !value.instanceId) {
    throw new Error('Orchestrator-tools RPC instanceId is required');
  }
  if (!value.payload || typeof value.payload !== 'object' || Array.isArray(value.payload)) {
    throw new Error('Orchestrator-tools RPC payload is required');
  }
  return {
    instanceId: value.instanceId,
    ...(typeof value.capability === 'string' ? { capability: value.capability } : {}),
    payload: value.payload,
  };
}
