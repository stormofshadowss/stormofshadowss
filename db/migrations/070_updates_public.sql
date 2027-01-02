-- Private orders and orders in a hidden artist group are kept off the public Updates page; this lets the GOM show one anyway.
ALTER TABLE group_orders ADD COLUMN show_updates_public TINYINT(1) NOT NULL DEFAULT 0;
