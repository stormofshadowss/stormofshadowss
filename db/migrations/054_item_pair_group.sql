-- A SET FOR EVERY MEMBER, SHOWN AS ONE ITEM: the per-member sets made in one click share a group name (the title typed, e.g. "Skzoo Laptop Pouch"),
-- so joiners see ONE item with a section per member, and the "claim the whole set" button (the whole thing is usually its own listing) is left off.
ALTER TABLE items ADD COLUMN pair_group VARCHAR(160) NULL;
-- sets already made this way: "Member — Title", two or more in one order with the same Title
UPDATE items i JOIN (SELECT order_id, SUBSTRING(title, LOCATE(' — ', title) + 3) AS g FROM items WHERE item_type = 'set' AND LOCATE(' — ', title) > 0 GROUP BY order_id, g HAVING COUNT(*) >= 2) x
  ON x.order_id = i.order_id AND SUBSTRING(i.title, LOCATE(' — ', i.title) + 3) = x.g
  SET i.pair_group = x.g WHERE i.item_type = 'set' AND LOCATE(' — ', i.title) > 0;
