-- A PART THE GOM DOESN'T NEED: when she secures extra cards that aren't a full set of members, the members she didn't get are marked "not needed" on that set.
-- It is a slot with nobody in it (so nobody can be placed there, and fill-gaps leaves it alone); it doesn't count as open, so the set can move on to ordered.
ALTER TABLE set_slots MODIFY state ENUM('open','pending','held','skipped') NOT NULL DEFAULT 'open';
