/**
 * Runs a send and settles once it reports that it reached the provider. Some providers' sends settle only when the
 * whole turn ends, which can be many minutes. A failure before dispatch rejects; one after it goes to `lateFailure`.
 */
export function settleOnDispatch(
  send: (dispatched: () => void) => Promise<void>,
  lateFailure: (error: unknown) => void,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let dispatched = false;
    send(() => { dispatched = true; resolve(); }).then(resolve, (error: unknown) => {
      if (dispatched) lateFailure(error);
      else reject(error);
    });
  });
}
