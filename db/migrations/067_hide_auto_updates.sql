-- Some group orders hold several different things, so the GOM writes their updates by hand: this hides the AUTOMATIC updates (worked out from item stages) for the order.
ALTER TABLE group_orders ADD COLUMN hide_auto_updates TINYINT(1) NOT NULL DEFAULT 0;
