-- An RMA an admin raised on a dealer's behalf (the dealer couldn't raise it themselves).
-- NULL = raised by the dealer. Such RMAs are approved as soon as they are created.
ALTER TABLE rmas
    ADD COLUMN IF NOT EXISTS created_by_admin_id UUID REFERENCES admins(id) ON DELETE SET NULL;
