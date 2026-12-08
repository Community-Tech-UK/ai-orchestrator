/**
 * Puts the new text, and any extra Cc, on a reply draft Graph has just created.
 *
 * createReply's two ways of passing text are deliberately not used: `message.body` replaces the quoted
 * earlier messages, and Microsoft's documentation does not say whether `comment` is read as text or HTML.
 * Writing the draft's own body back with the new text on top keeps the quote, and keeps escaping ours.
 */

export interface GraphMailRecipient {
  emailAddress: { address: string; name?: string };
}

export interface GraphMailReplyInput {
  body: { contentType: 'text' | 'html'; content: string };
  replyAll?: boolean;
  /** Added to the people Graph already put on the reply, never replacing them. */
  ccRecipients?: GraphMailRecipient[];
}

/** The PATCH that completes a reply draft, built from the draft createReply returned. */
export function replyDraftUpdate(
  draft: Record<string, unknown>,
  input: GraphMailReplyInput,
): Record<string, unknown> {
  const quoted = draft['body'] as { contentType?: unknown; content?: unknown } | undefined;
  // Writing a body without the quoted part would silently drop the earlier messages.
  if (typeof quoted?.content !== 'string') {
    throw new Error("Microsoft 365 didn't return the reply draft's quoted messages.");
  }
  const { contentType, content } = input.body;
  const added = `<div>${contentType === 'html' ? content : textToHtml(content)}</div><br>`;
  return {
    body: {
      contentType: 'html',
      content: String(quoted.contentType).toLowerCase() === 'html'
        ? insertAtTopOfBody(quoted.content, added)
        : added + textToHtml(quoted.content),
    },
    ...(input.ccRecipients?.length ? { ccRecipients: addedCc(draft, input.ccRecipients) } : {}),
  };
}

function textToHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
    .replace(/\r\n|\r|\n/g, '<br>');
}

/** Graph returns a whole HTML document; the new text belongs just inside its body, not before it. */
function insertAtTopOfBody(html: string, added: string): string {
  const opening = /<body\b(?:[^>"']|"[^"]*"|'[^']*')*>/i.exec(html);
  const at = opening ? opening.index + opening[0].length : 0;
  return html.slice(0, at) + added + html.slice(at);
}

/** A PATCH replaces the whole Cc list, so it must carry everyone already on it. */
function addedCc(draft: Record<string, unknown>, extra: GraphMailRecipient[]): GraphMailRecipient[] {
  const { toRecipients, ccRecipients } = draft;
  if (!Array.isArray(toRecipients) || !Array.isArray(ccRecipients)) {
    throw new Error("Microsoft 365 didn't return the reply draft's recipients.");
  }
  const address = (recipient: GraphMailRecipient): string => String(recipient.emailAddress?.address).toLowerCase();
  const included = new Set((toRecipients as GraphMailRecipient[]).map(address));
  const cc = [...ccRecipients as GraphMailRecipient[]];
  for (const recipient of cc) included.add(address(recipient));
  for (const recipient of extra) {
    if (included.has(address(recipient))) continue;
    included.add(address(recipient));
    cc.push(recipient);
  }
  return cc;
}
