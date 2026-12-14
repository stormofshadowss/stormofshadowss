-- REQUEST BY LINK, GROUPED BY PRODUCT: the product a link points at (its address without ?variant=), the variant it named (if any) and the product's variants as the page listed them,
-- so the GOM's queue can group everyone who asked for the same product, total what is needed, and choose the variant when the link didn't name one.
ALTER TABLE item_link_requests ADD COLUMN product_key VARCHAR(500) NOT NULL DEFAULT '', ADD COLUMN variant_id VARCHAR(40) NULL, ADD COLUMN variants TEXT NULL;
UPDATE item_link_requests SET product_key = SUBSTRING_INDEX(url, '?', 1);
CREATE INDEX ix_ilr_product ON item_link_requests (order_id, product_key(190));
