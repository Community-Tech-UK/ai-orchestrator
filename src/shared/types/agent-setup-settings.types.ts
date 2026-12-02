/** Settings that let an agent do setup work that needs James's hands (1 Dec 2026). All operator-only and off by default. */
export interface AgentSetupSettings {
  /**
   * Operator-only (1 Dec 2026). The one GitHub account an agent may sign the GitHub command-line tool in as, through
   * a sign-in Harness starts itself. Empty (default) keeps the power off. Harness enters the code on github.com's own
   * device page in a browser tab signed in as this account, and checks the tool ends up signed in as this account.
   */
  agentDeviceSignInGithubAccount: string;
  /**
   * Operator-only: whether an agent may ask for one of the fixed administrator actions on the test Mac or the
   * Windows PC (`aio-mcp admin-action`). Each action still needs James's approval and is logged.
   */
  agentAdminActionsEnabled: boolean;
  /**
   * Operator-only: whether an agent may ask Harness to restart itself once every session and queue run has paused
   * (`aio-mcp pause restart`). Everything resumes afterwards and the asking session is told the outcome.
   */
  agentSafeRestartEnabled: boolean;
  /**
   * Operator-only: whether an agent may propose a change to an operator-only setting (`aio-mcp settings propose`).
   * Nothing changes unless James approves the card showing the exact before and after.
   */
  agentSettingProposalsEnabled: boolean;
}
