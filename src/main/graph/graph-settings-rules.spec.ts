import { describe, expect, it } from 'vitest';
import { alwaysAllowedChangesRefusals } from './graph-settings-rules';

const connected = ['a@example.test', 'b@example.test'];

describe('alwaysAllowedChangesRefusals', () => {
  it('allows what the "Always allow" card stores, and an empty map', () => {
    expect(alwaysAllowedChangesRefusals({}, {}, [])).toEqual([]);
    expect(alwaysAllowedChangesRefusals(
      { 'a@example.test': ['graph_mail_send', 'graph_calendar_delete_event'], 'b@example.test': [] }, {}, connected,
    )).toEqual([]);
  });

  it('refuses a tool that is not a Microsoft 365 change', () => {
    expect(alwaysAllowedChangesRefusals({ 'a@example.test': ['graph_mail_send', 'run_on_node'] }, {}, connected))
      .toEqual(['Not a Microsoft 365 change: run_on_node']);
  });

  it('refuses an email that is not trimmed and lower case, because it would never match the connected account', () => {
    expect(alwaysAllowedChangesRefusals({ 'A@Example.test': [], ' b@example.test': [], '': [] }, {}, connected)).toHaveLength(3);
  });

  it('refuses a new approval for an account that is not connected, as the card does', () => {
    expect(alwaysAllowedChangesRefusals({ 'gone@example.test': ['graph_mail_send'] }, {}, connected))
      .toEqual(['gone@example.test is not a connected Microsoft 365 account. Sign in again in Settings → Connectors first.']);
  });

  it('matches the connected account whatever case its stored email has', () => {
    expect(alwaysAllowedChangesRefusals({ 'a@example.test': ['graph_mail_send'] }, {}, ['A@Example.test'])).toEqual([]);
  });

  it('keeps an approval the map already holds for an account that has since been removed, but not a new one', () => {
    const current = { 'gone@example.test': ['graph_mail_send'] };
    expect(alwaysAllowedChangesRefusals(current, current, connected)).toEqual([]);
    expect(alwaysAllowedChangesRefusals({ 'gone@example.test': ['graph_mail_send', 'graph_mail_delete_draft'] }, current, connected))
      .toHaveLength(1);
  });
});
