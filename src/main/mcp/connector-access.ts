/** Per-spawn connector grants complement the authenticated instance capability. */
export class ConnectorAccessRegistry {
  private readonly grants = new Map<string, Set<string>>();
  grant(instanceId: string, connectorIds: string[]): void {
    this.grants.set(instanceId, new Set(connectorIds));
  }
  /** One more connector for a running session (one it added). A respawn grants it again from the connector list. */
  add(instanceId: string, connectorId: string): void {
    const granted = this.grants.get(instanceId) ?? new Set<string>();
    granted.add(connectorId);
    this.grants.set(instanceId, granted);
  }
  list(instanceId: string): string[] {
    return [...(this.grants.get(instanceId) ?? [])];
  }
  assert(instanceId: string, connectorId: string): void {
    if (!this.grants.get(instanceId)?.has(connectorId))
      throw new Error('This connector was not given to this session.');
  }
  clear(): void {
    this.grants.clear();
  }
}
export const connectorAccessRegistry = new ConnectorAccessRegistry();
