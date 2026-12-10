import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleRemoteAutomationResult, placedOnNodeRecorder, setRemoteAutomationResultRecorder } from './rpc-automation-result';
import { RPC_PARAM_SCHEMAS, validateRpcParams } from './rpc-schemas';
import { NODE_TO_COORDINATOR, RPC_ERROR_CODES, type RpcRequest } from './worker-node-rpc';

const request = (params: unknown): RpcRequest => ({ jsonrpc: '2.0', id: 'worker-1', method: NODE_TO_COORDINATOR.AUTOMATION_RESULT, params } as RpcRequest);
const result = { outcome: 'no_change' as const, notify: false };

afterEach(() => setRemoteAutomationResultRecorder(null));

describe('a scheduled job result from a worker (LT-1237)', () => {
  it('validates the relayed params, including the node token the worker adds', () => {
    const schema = RPC_PARAM_SCHEMAS[NODE_TO_COORDINATOR.AUTOMATION_RESULT]!;
    expect(() => validateRpcParams(schema, { owningInstanceId: 'inst-1', result, token: 't' })).not.toThrow();
    expect(() => validateRpcParams(schema, { owningInstanceId: 'inst-1', result: { outcome: 'maybe', notify: false } })).toThrow();
  });

  it('records the result for an instance placed on the asking node and answers with the runner\'s reply', () => {
    const record = vi.fn(() => ({ recorded: true }));
    setRemoteAutomationResultRecorder(placedOnNodeRecorder(() => ({ type: 'remote', nodeId: 'node-a' }), record));
    const respond = vi.fn(() => true);

    handleRemoteAutomationResult('node-a', request({ owningInstanceId: 'inst-1', result, token: 't' }), respond);

    expect(record).toHaveBeenCalledWith('inst-1', result);
    expect(respond).toHaveBeenCalledWith(expect.objectContaining({ id: 'worker-1', result: { recorded: true } }));
  });

  it('refuses an instance placed on another node, on this computer, or not known', () => {
    const record = vi.fn();
    const recorder = placedOnNodeRecorder((id) => (id === 'local' ? { type: 'local' } : id === 'inst-1' ? { type: 'remote', nodeId: 'node-b' } : undefined), record);
    expect(() => recorder('node-a', 'inst-1', result)).toThrow('not placed on this worker');
    expect(() => recorder('node-a', 'local', result)).toThrow('not placed on this worker');
    expect(() => recorder('node-a', 'unknown', result)).toThrow('not placed on this worker');
    expect(record).not.toHaveBeenCalled();
  });

  it('answers with an error before the app has wired a recorder', () => {
    const respond = vi.fn(() => true);
    handleRemoteAutomationResult('node-a', request({ owningInstanceId: 'inst-1', result }), respond);
    expect(respond).toHaveBeenCalledWith(expect.objectContaining({ error: expect.objectContaining({ code: RPC_ERROR_CODES.INTERNAL_ERROR }) }));
  });
});
