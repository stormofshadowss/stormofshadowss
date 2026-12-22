-- KUJI PRIZE LIST + EXTRA STOCK: the prizes a kuji can give (tier + name, a JSON list) so results and extras are picked from a list,
-- and extras made from the Kuji tab remember which kuji they came from so the tab can show what's still unclaimed.
ALTER TABLE items ADD COLUMN kuji_prizes TEXT NULL, ADD COLUMN kuji_parent BIGINT UNSIGNED NULL, ADD INDEX idx_items_kuji_parent (kuji_parent);
