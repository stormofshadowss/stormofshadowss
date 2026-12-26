-- MARKUP: a small percentage added on top of an item's price (a sole trader covering costs and time). OFF unless the GOM switches it on (gom_settings 'markup_enabled' / 'markup_pct').
-- Each claim remembers the percentage it was charged at (claim_costs.markup_pct on its 'initials' line, NULL = none), so changing the setting never alters existing claims; the claim's item cost INCLUDES it,
-- and what a proxy is paid (the cost price) is worked back from it. A person can be exempt (joiners.markup_exempt); a group order can switch it off or use its own percentage.
ALTER TABLE claim_costs ADD COLUMN markup_pct DECIMAL(5,2) NULL;
ALTER TABLE joiners ADD COLUMN markup_exempt TINYINT(1) NOT NULL DEFAULT 0;
ALTER TABLE group_orders ADD COLUMN markup_mode ENUM('default','off','custom') NOT NULL DEFAULT 'default', ADD COLUMN markup_pct DECIMAL(5,2) NULL;
