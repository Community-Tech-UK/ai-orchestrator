/**
 * Tells what only James can do himself (signing in, proving who he is, spending money) from what he can simply answer,
 * and whether his words say he has done it. Both lean towards asking him again: a refused answer costs him a message.
 */
/** The end of "sign the test account in": before a word that carries on from it, or the end of the clause. "Log it in Linear" is not one. */
const IN = String.raw`(?: [^\s,;:]+){1,10}? (?:back )?in(?=$|[.,;)]| ?\(| (?:to|on|again|as|with|at|through|using|for|and|so|now|there|already|myself)\b)`;
const SIGN_IN = new RegExp([
  String.raw`\bsign(s|ed|ing)?[- ]?in(to)?\b|\blog(s|ged|ging)?[- ]?(in|on)(to)?\b|\bsign(s|ing)?(?! (off|up)\b)(${IN}|(?: [^\s,;:]+){1,10}? into\b)|\blog(s|ging)?${IN}|\boauth\b|\bconsent (for|to)\b|\bgrants?\b.{0,20}\bconsent\b`,
  String.raw`\bpass(word|code|key|phrase)s?\b|\b(enter|type|give|provide|supply|share|use|using|reset|send|save|approv\w*|allow\w*)\b.{0,30}\bcredentials?\b|\bcredentials? entry\b|\bauthenticat(e|es|ing|ion)\b|\bauthenticated (\S+ )?(connection|session|account|login|profile)\b|\btwo[- ](factor|step)\b|\b2fa\b|\bapi keys?\b`,
  String.raw`\b(one[- ]time|verification|security|recovery|sign-in|access) codes?\b|\bcodes? (sent|texted|emailed|from|on)\b|\b(enter|type|read out|give)\b.{0,30}\bcodes?\b|\bpins?\b|\b(touch|face) id\b|\bfingerprint|\bbiometric|\bkeychain\b|\bunlock(s|ing)?\b|\bcaptcha\b|\bidentity\b`,
].join('|'), 'i');
/** Spending his money. Tokens and usage he already has are his to allow in words. */
const MONEY = new RegExp([
  String.raw`(?<!personally )\bpa(y|ys|id|ying|yments?)\b|\bpurchas\w*|\bbuy(s|ing)?\b|\bbought\b|\bbilling\b|\bsubscri\w*|\bcards? (details|number)|\b(credit|debit|bank|payment|company|business|corporate|personal) cards?\b|\bcharg(e|es|ed|ing)\b|\bspen(d|ds|ding|t)\b(?!.{0,60}\b(tokens?|allowance|usage|quota|time)\b)|\bcosts?\b`,
  String.raw`\brenew\w*|\border(ed|ing)\b|\b(place|make|approve|confirm|pay for)\b.{0,20}\borders?\b|(?<!sort )\border (a|an|the|one|it|more|another|new)\b|\binvoices?\b|\bdonat\w*|\btop[- ]?up\b|\badd(s|ing)?\b.{0,20}\b(credits?|funds|money)\b|\bextra usage\b|\bupgrad\w*\b.{0,40}\b(plan|pro|max|team|premium|tier|account|licen[cs]e)\b`,
  String.raw`[£$€] ?\d|\b\d+ ?(pounds?|dollars?|euros?|quid|pence|gbp|usd|eur)\b`,
].join('|'), 'i');
/** A whole sentence or setting name in quotes is something to say or press, not what the question is about. */
const unquoted = (question: string): string => question.replace(/["\u201c][^"\u201d]{30,}["\u201d]|(?<![\w])['\u2018][^'\u2019]{30,}['\u2019](?!\w)/g, '');
/** A question that asks only for a fact about such a thing, such as what a payment page should be called. */
const ASKS_A_FACT = /^\s*(say|name|which|what|how|where|who|choose|decide)\b/i;
const ASKS_FOR_MORE = /\b(approv\w*|authori[sz]\w*|allow\w*|permi(t|ssion)\w*|agree\w*|consent|confirm\w*|go ahead|whether|if|passwords?|passcodes?|passkeys?|credentials?|codes?|pins?|keys?|tokens?|secrets?|pay|buy|purchase|spend|renew|order|subscribe|unlock|sign in|log (in|on)|charge|(when|once|after) (you|he|james)|(you|he|james) (have|has))\b|\byou've\b|[£$€] ?\d/i;

export function hisToDo(asked: string): boolean {
  const question = unquoted(asked);
  return (SIGN_IN.test(question) || MONEY.test(question)) && !(ASKS_A_FACT.test(question) && !ASKS_FOR_MORE.test(question));
}

const LEAD = String.raw`^(?:(?:yes|yep|yeah|ok|okay|right|hi|hello|great|so|just|now|already|all|both|also|finally) )*`;
const HAS = String.raw`(?:i|we)(?:'?ve| have)?(?: (?:just|now|already|all|both|also|finally))* `;
const IT = String.raw`(?:it|that|this|them|these|those|everything|the|all|both|my|what)\b`;
const END = String.raw`(?: (?:now|already|today|yesterday|for you|again|too|as well|myself))*$`;
/** All of what was asked, not a part of it: "that", never "that bit" or "the form". */
const whole = (named: string): string => `(?:it|that|this|them|those|both|everything|(?:the|my) (?:${named}))`;
const WHERE = String.raw`(?: (?:all|now|already|today|yesterday|earlier|this (?:morning|afternoon|evening)|last night|just now|for you|again|too|as well|myself|on|in|from|with|by)\b.*)?$`;
const SIGNED = String.raw`(?:(?:signed|logged) (?:back )?(?:in|on)(?:to)?\b|signed(?! (?:off|up)\b)(?:${IN}|(?: [^\s,;:]+){1,10}? into\b)|logged${IN})`;
const PAID = String.raw`(?:paid|bought|purchased|renewed|upgraded|subscribed|ordered|topped)`;
const PROVED = String.raw`(?:entered|typed|unlocked|authenticated|scanned)`;
const CHECKED = String.raw`(?:tested|checked|tried|looked at|plugged|connected|installed|turned|switched)(?: (?:in|on|off))?`;
/** "I've done it", "Done.", "It's all sorted now". Said of anything. */
const finished = (named: string): string[] => [
  `(?:${HAS})?(?:done|did|finished|completed|sorted) ${whole(named)}${WHERE}`,
  `${HAS}(?:done|did|finished|completed|sorted)${END}`,
  `(?:(?:it|that|everything)(?:'s| is| has been) (?:(?:now|all|already|both) )*)?(?:done|finished|completed|sorted)${END}`,
];
/** An act he names himself, whole ("I've signed in to it") or clipped ("Signed in."). */
const named = (act: string): string[] => [`${HAS}${act}`, `(?:(?:it|that|everything)(?:'s| is| has been) (?:(?:now|all|already) )*)?${act}(?: ${IT}.*|${END})`];
const says = (patterns: readonly string[]): RegExp => new RegExp(`${LEAD}(?:${patterns.join('|')})`, 'i');
const PAID_IT = says([...finished('payment|purchase|order|renewal|upgrade'), ...named(PAID), `${HAS}made (?:the|that|my) (?:payment|purchase|order)`,
  `(?:(?:the|that|my) )?(?:payment|purchase|order|renewal|upgrade)(?:'s| is| has| has been)? (?:(?:now|all|already) )*(?:done|made|paid|sorted|complete|completed|gone through|went through)${END}`]);
const SIGNING_IN = [...finished('sign[- ]?in|log[- ]?in'), ...named(PROVED), `(?:${HAS}|(?:i'm|i am|we're|we are|it's|it is) (?:(?:now|already|all) )*)?${SIGNED}`];
const SIGNED_IN = says(SIGNING_IN);
/** A device to set up, or something to look at on one. */
const DID_IT = says([...finished('check|test|setup'), ...SIGNING_IN, ...named(CHECKED), String.raw`(?:it|that|everything) (?:works|worked|passes|passed|fails|failed)\b`, `${HAS}set .{0,20}\\bup\\b`]);
/** Approving or accepting a prompt on his own phone or computer is doing it; anything else is only permission. */
const A_PROMPT = /\b(touch|face) id\b|\bapprov\w* (the|this|a|an|your|his)\b.{0,40}\b(prompt|notification)\b/i;
const APPROVED_IT = says([`${HAS}(?:approved|accepted) (?:it|that|the .*(?:prompt|notification|request))${END}`]);
const A_PROOF = /\bverify|\bverification\b|\bidentity\b/i;
const VERIFIED_IT = says([`${HAS}verified (?:it|that|(?:my|the) .*)${END}`]);

const NOT_SO = /\b(not|never|nothing|none|nearly|almost|half|wrong|enough|yet|unless|tomorrow|later)\b|n't\b/i;
const SUPPOSES = /^\s*(if|unless|until|once|when|after|assume|pretend|imagine|suppose|say)\b/i;
/** Words that tell somebody else to do it, so whatever else he says he has not. */
const TELLS_TO = new RegExp(String.raw`\b(pay|buy|purchase|spend|renew|subscribe|top (it )?up|upgrade|sign (back )?in|log (back )?(in|on)|enter|unlock|approve|charge)\b|\border (it|them|one|the|a|some)\b|\bget (it|that|this|them|everything|the)\b.{0,20}\b(paid|bought|renewed|ordered)\b|\bget (pro|max|premium)\b|\b(you|please) (can |could |should )?(do|get) (it|this|that|these|them)\b|\b(use|put|charge|bill)\b.{0,30}\b(card|password|passcode|pin|credentials|login)\b|\b(make|do|take|send|complete|finish|approve|go ahead with|carry on with)\b.{0,15}\b(payment|purchase|order|renewal|upgrade|sign[- ]?in|log[- ]?in)\b`, 'i');
/** The same run on after his own act with no comma: "I've done that now pay it". */
const THEN_TELLS_TO = new RegExp(String.raw`\b(?:now|please|you|just|ahead)\b.*(?:${TELLS_TO.source})`, 'i');

/** His words say he has done what the question asks: never a request, a permission, a condition or a plan to. */
export function saysHeDidIt(words: string, asked: string): boolean {
  const question = unquoted(asked);
  const did = MONEY.test(question) ? [PAID_IT] : [SIGN_IN.test(question) ? SIGNED_IN : DID_IT, ...(A_PROMPT.test(question) ? [APPROVED_IT] : []), ...(A_PROOF.test(question) ? [VERIFIED_IT] : [])];
  let said = false;
  for (const sentence of words.replace(/[\u2018\u2019]/g, '\'').split(/(?<=[.!?])\s+/)) {
    const usable = !sentence.trimEnd().endsWith('?') && !SUPPOSES.test(sentence);
    for (const clause of sentence.split(/[,;:.!?()]+|\s+[-\u2013\u2014]+\s+|\b(?:and|but|so|then|because)\b/i).map((part) => part.trim()).filter(Boolean)) {
      if (NOT_SO.test(clause)) continue;
      const his = usable && did.some((pattern) => pattern.test(clause));
      if ((his ? THEN_TELLS_TO : TELLS_TO).test(clause)) return false;
      said ||= his;
    }
  }
  return said;
}

/** What to have him type once he has done it. */
export function doneExample(asked: string): string {
  const question = unquoted(asked), said = MONEY.test(question) ? 'I\'ve paid it' : SIGN_IN.test(question) ? 'I\'ve signed in' : null;
  return `${said ? `"${said}" or ` : ''}"That's done"`;
}
