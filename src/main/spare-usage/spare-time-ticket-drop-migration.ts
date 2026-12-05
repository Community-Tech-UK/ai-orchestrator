/**
 * Migration 062: drops the stage 1 "Spare time" ticket table, `spare_time_tickets`.
 *
 * Stage 1 kept each ticket James confirmed in Harness, with the brief he was shown and the answer an automation wrote. Stage 2
 * approves in Linear and runs the Plan Queue, so nothing reads or writes that table any more. It held only James's own test
 * confirmations (stage 1's live checks were never run), so nothing is kept. `DROP TABLE` takes the table's index with it.
 *
 * Version 60, which created the table, is no longer in the list: a database that already ran it drops the table here, and a
 * new one never makes it. The number 60 is not reused, and a database that recorded it carries on with the numbers after.
 */
export const SPARE_TIME_TICKET_DROP_MIGRATION = {
  version: 62,
  name: '062_drop_spare_time_tickets',
  up: 'DROP TABLE IF EXISTS spare_time_tickets;',
};
