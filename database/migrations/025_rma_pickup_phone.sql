-- Contact at a custom pickup address (a dealer raising an RMA for another shop).
-- The courier calls this number for the pickup, and for the ship-back when it goes
-- to the same address. NULL = use the dealer's own mobile (profile-address RMAs,
-- and custom-address RMAs created before this column).
ALTER TABLE rmas
    ADD COLUMN IF NOT EXISTS pickup_phone VARCHAR(15);
