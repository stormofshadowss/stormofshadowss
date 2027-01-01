-- ON HAND OVERRIDE: tick "on hand" against what a proxy payment covered, when the claims' own stages don't show that it arrived (e.g. progressed wrongly). Only changes the "Ordered from" view.
ALTER TABLE proxy_payment_items ADD COLUMN on_hand TINYINT(1) NOT NULL DEFAULT 0;
