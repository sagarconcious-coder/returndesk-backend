-- When the RMA was approved. The Status History used updated_at, which moves whenever the
-- RMA changes later (e.g. switched to a replacement), so "Approved" showed the wrong date.
ALTER TABLE rmas
    ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;

-- Already approved RMAs: the dealer's "approved" notification was created at that moment.
-- RMAs without one stay NULL, and the history falls back to updated_at.
UPDATE rmas r
   SET approved_at = n.approved_at
  FROM (SELECT reference_id, MIN(created_at) AS approved_at
          FROM notifications
         WHERE type = 'RMA_APPROVED'
         GROUP BY reference_id) n
 WHERE n.reference_id = r.id
   AND r.status = 'APPROVED'
   AND r.approved_at IS NULL;
