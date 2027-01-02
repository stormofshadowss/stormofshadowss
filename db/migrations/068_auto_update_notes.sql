-- The automatic update of a group order can carry the GOM's own note, and she can move its status on herself (NULL = follow the item stages).
ALTER TABLE group_orders ADD COLUMN auto_status VARCHAR(30) NULL, ADD COLUMN auto_note VARCHAR(1000) NULL;
