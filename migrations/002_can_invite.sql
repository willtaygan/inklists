-- Whether someone who is not an admin may invite new people. Off until an admin turns it on.
ALTER TABLE people ADD COLUMN can_invite INTEGER NOT NULL DEFAULT 0 CHECK (can_invite IN (0,1));
-- Who made the invite, so that they can get a new link, and their unused ones stop when they are removed. Empty: made on the server, or before this.
ALTER TABLE invites ADD COLUMN made_by TEXT;
