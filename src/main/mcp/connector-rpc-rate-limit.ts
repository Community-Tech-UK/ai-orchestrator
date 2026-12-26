const LIST_METHODS: readonly unknown[] = ['tools/list', 'resources/list', 'prompts/list'];

/**
 * True for the lookups a connector makes to load its tools. A session's connectors make
 * about 30 of these each time it starts, which is the whole per-session limit, so two quick
 * starts (as after an app restart) used to leave every connector without tools. They read
 * what Harness already holds, or start or join a single sign-in renewal. The connection
 * lookup also comes before each tool call, which is counted itself, as are forced renewals.
 */
export function isConnectorSetupLookup(method: string, payload: Record<string, unknown>): boolean {
  if (method === 'connectors.connection') return !payload['forceRefresh'];
  return method === 'connectors.graph' && LIST_METHODS.includes(payload['method']);
}
