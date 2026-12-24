/**
 * The Computers page's order, in one place so the page and the Plan Queue read it the same way: paired computers in the
 * saved order, then any not yet in it; and which computer each test machine is part of.
 */

export interface OrderableComputer { id: string; name: string }

/** Paired computers in the saved order, then any not yet in it, in the order given. */
export function orderComputers<N extends OrderableComputer>(nodes: readonly N[], choices: readonly { id: string }[]): N[] {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const listed = choices.filter(choice => byId.has(choice.id)).map(choice => byId.get(choice.id)!);
  return [...listed, ...nodes.filter(node => !choices.some(choice => choice.id === node.id))];
}

/**
 * Only an explicit, unambiguous pairing name links Pause. Display labels never identify a computer.
 */
export function ownTestMachines<N extends OrderableComputer, M extends { nodeName: string | null }>(
  ordered: readonly N[],
  machines: readonly M[],
): Map<N, M> {
  const owned = new Map<N, M>();
  for (const machine of machines) {
    if (!machine.nodeName || machines.some(other => other !== machine && other.nodeName === machine.nodeName)) continue;
    const owners = ordered.filter(node => node.name === machine.nodeName);
    if (owners.length === 1) owned.set(owners[0]!, machine);
  }
  return owned;
}
