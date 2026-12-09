/**
 * The queue's own record of each plan step whose job landed, so a later run does not build it again. Old landings
 * are seeded without their text code and open-box count, which are filled from the plan the first time it is read
 * (`settleLandedSteps`).
 */
export const PLAN_QUEUE_STEP_LANDINGS_MIGRATION = {
  version: 64,
  name: '064_plan_queue_step_landings',
  up: `
    CREATE TABLE plan_queue_step_landings (
      document_path TEXT NOT NULL,
      section INTEGER NOT NULL,
      landed_commit TEXT NOT NULL,
      landed_at INTEGER NOT NULL,
      text_code TEXT,
      open_boxes INTEGER,
      tick_written INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (document_path, section)
    );
    INSERT INTO plan_queue_step_landings (document_path, section, landed_commit, landed_at)
    SELECT document_path, section, COALESCE(landed_commit, ''), landed_at FROM (
      SELECT item.document_path, item.section, item.landed_commit,
        COALESCE((SELECT MAX(event.at) FROM plan_queue_item_events event WHERE event.item_id = item.id AND event.to_state = 'landed'), item.updated_at) AS landed_at,
        ROW_NUMBER() OVER (PARTITION BY item.document_path, item.section ORDER BY item.created_at DESC, item.id DESC) AS newest
      FROM plan_queue_items item WHERE item.state = 'landed' AND item.section IS NOT NULL
    ) WHERE newest = 1;
  `,
};
