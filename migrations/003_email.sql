-- Where to send a link when someone forgot their password. Empty until they have confirmed the address with the code sent to it.
ALTER TABLE people ADD COLUMN email TEXT;
-- When the link was emailed to someone who forgot their password. Empty: a person made this invite or password link.
ALTER TABLE invites ADD COLUMN emailed_at INTEGER;
-- An address waiting for its code. Only a hash of the code is kept, and a few wrong tries end it.
CREATE TABLE email_checks (
  person_id TEXT PRIMARY KEY REFERENCES people(id), email TEXT NOT NULL, code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0
) STRICT;
