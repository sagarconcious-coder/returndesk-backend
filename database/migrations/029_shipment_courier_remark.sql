-- The courier's reason / remark with its latest update, e.g. "Incomplete Address/vendor Shifted"
-- for a PICKUP EXCEPTION — taken from the newest scan in Shiprocket's tracking webhook.
-- NULL = none given. Replaced (or cleared) with every courier update.
ALTER TABLE rma_shipments
    ADD COLUMN IF NOT EXISTS courier_remark VARCHAR(255);
