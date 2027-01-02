import { WindowsJobRequest, WindowsJobResult } from '../main/remote-node/windows-job';
import { parseBoundedServiceRpcResponse } from '../main/remote-node/worker-node-connection-helpers';

export async function relayWindowsJob(params: unknown, nodeId: string, platform = process.platform, send = fetch) {
  const payload = WindowsJobRequest.parse(params);
  if (payload.request.node !== nodeId) throw new Error('This job names another worker.');
  if (platform !== 'win32') return { status: 'unsupported', progress: 'This worker is not running Windows.' };
  // This loopback endpoint accepts no decisions, file paths, command text or caller-selected destinations.
  const port = payload.request.environment === 'trial' ? 49632 : 49634;
  try {
    const reply = await send(`http://127.0.0.1:${port}/job`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12_000),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    if (!reply.ok) {
      await reply.body?.cancel();
      if (reply.status === 400 || reply.status === 403) {
        return {
          ...('id' in payload.request ? { id: payload.request.id } : {}),
          status: 'refused', progress: 'Windows refused this request. Check the original conversation, worker and job details.',
        };
      }
      throw new Error();
    }
    if (!reply.body) throw new Error();
    const reader = reply.body.getReader();
    let data = '';
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      data += Buffer.from(chunk.value).toString('ascii');
      if (data.length > 4096) { await reader.cancel(); throw new Error(); }
    }
    const result = parseBoundedServiceRpcResponse(WindowsJobResult, JSON.parse(data));
    if (result.id !== ('id' in payload.request ? payload.request.id : undefined)) throw new Error();
    return result;
  } catch {
    return { status: 'unavailable', progress: 'Could not confirm the restricted Windows service. Check setup and read status before retrying.' };
  }
}
