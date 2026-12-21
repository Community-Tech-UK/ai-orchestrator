import { runAutomaticStartup } from './automatic-startup';
import { reserveHelperAdmission } from './helper-admission';
import type { AdmissionContext } from './work-admission';
import { GlobalPauseService } from '../global-pause/global-pause-service';

/** The parent is waiting for a helper that will never answer, so a pause that ends the helper has stopped the parent too. */
export function endStartingHelper(parentId: string | null | undefined, terminate: () => Promise<void>): Promise<void> {
  if (parentId) GlobalPauseService.peek()?.markStopped(parentId);
  return terminate();
}

export async function runHelperStartup<T extends { id: string }>(
  parentId: string,
  placement: Pick<AdmissionContext, 'remote' | 'otherComputer'>,
  create: () => Promise<T>,
  terminate: (id: string) => Promise<void>,
): Promise<T> {
  const release = reserveHelperAdmission(placement);
  try {
    return await runAutomaticStartup(async startup => {
      const instance = await create();
      startup.register(instance, () => endStartingHelper(parentId, () => terminate(instance.id)));
      return instance;
    });
  } finally { release(); }
}
