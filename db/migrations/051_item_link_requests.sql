-- REQUEST ITEMS BY LINK: on an order that has it switched on (group_orders.accepts_links), a joiner pastes product links (one per line, with an optional quantity).
-- The site reads each page for the name, variant and price (item_link_requests), the GOM checks the list, sets the £ price and approves — which adds the item to the
-- order (remembering its link in items.source_url, so the next person who asks for the same link joins the same item) and places the claim.
ALTER TABLE group_orders ADD COLUMN accepts_links TINYINT(1) NOT NULL DEFAULT 0;
ALTER TABLE items ADD COLUMN source_url VARCHAR(1000) NULL;

CREATE TABLE item_link_requests (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_id      BIGINT UNSIGNED NOT NULL,
  joiner_id     BIGINT UNSIGNED NOT NULL,
  url           VARCHAR(1000) NOT NULL,
  host          VARCHAR(190) NOT NULL,
  qty           SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  note          VARCHAR(255) NULL,                                   -- what the person added next to the link ("pink", "9 pocket")
  title         VARCHAR(255) NULL,                                   -- read from the page (the GOM can correct it)
  variant       VARCHAR(255) NULL,
  price_usd     DECIMAL(10,2) NULL,
  currency      VARCHAR(8) NULL,                                     -- what the page said the price is in
  read_state    ENUM('ok', 'partial', 'failed') NOT NULL DEFAULT 'failed',
  status        ENUM('pending', 'approved', 'declined', 'withdrawn') NOT NULL DEFAULT 'pending',
  item_id       BIGINT UNSIGNED NULL,
  decision_note VARCHAR(255) NULL,
  requested_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  decided_at    DATETIME(3) NULL,
  KEY ix_ilr_status (status, requested_at),
  KEY ix_ilr_joiner (joiner_id, order_id),
  CONSTRAINT fk_ilr_order FOREIGN KEY (order_id) REFERENCES group_orders (id) ON DELETE CASCADE,
  CONSTRAINT fk_ilr_joiner FOREIGN KEY (joiner_id) REFERENCES joiners (id) ON DELETE CASCADE,
  CONSTRAINT fk_ilr_item FOREIGN KEY (item_id) REFERENCES items (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
