/** A project's name on the Plan Queue page: the last part of its folder. */
export function projectName(folder: string | undefined): string {
  return folder?.split(/[\\/]/).filter(Boolean).at(-1) ?? '';
}
