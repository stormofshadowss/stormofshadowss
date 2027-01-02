-- The name a group order goes by on the Updates page (blank = its real title). Orders given the same name share one card there, so one note can cover several of them.
ALTER TABLE group_orders ADD COLUMN update_name VARCHAR(160) NULL;

-- An update can also be posted under a name the GOM types herself ("Suiatsu") instead of a group order: no order, just a heading on the board (orders whose Updates-page name matches share the card).
ALTER TABLE order_updates MODIFY order_id BIGINT UNSIGNED NULL, ADD COLUMN group_name VARCHAR(160) NULL;
