/**
 * The one plain reason a job Harness runs on one account (`Instance.accountTied`) is not rebuilt from its saved
 * conversation by anything automatic: crash recovery, document review revival, "Resume everything", a provider-limit
 * resume or a thread wake-up. Its job is over when its session ends, and the ticket goes back on the Spare time list.
 * James reopening the finished conversation by hand from History is ordinary and stays allowed.
 */
export const ACCOUNT_TIED_REVIVAL_REFUSAL = 'This session belonged to a job Harness runs on one account, so it is not rebuilt.';
