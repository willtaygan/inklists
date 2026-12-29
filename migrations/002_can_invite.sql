-- Whether someone who is not an admin may invite new people. Off until an admin turns it on.
ALTER TABLE people ADD COLUMN can_invite INTEGER NOT NULL DEFAULT 0 CHECK (can_invite IN (0,1));
