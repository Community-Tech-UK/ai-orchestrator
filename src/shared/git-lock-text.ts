/** Shared by Git write retries and the explanation shown after a failure. */
export function isGitLockText(text: string): boolean {
  const haystack = text.toLowerCase();
  if (haystack.includes('another git process seems to be running')) return true;
  if (haystack.includes('cannot lock')) return true;
  return (
    haystack.includes('.lock') &&
    (haystack.includes('file exists') || haystack.includes('unable to create'))
  );
}
