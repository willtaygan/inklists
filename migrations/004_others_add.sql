-- Whether the others on a list may add people to it. Its maker decides; off unless they turn it on.
ALTER TABLE lists ADD COLUMN others_add INTEGER NOT NULL DEFAULT 0 CHECK (others_add IN (0, 1));
