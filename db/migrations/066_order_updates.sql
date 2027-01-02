-- UPDATES: notes the GOM posts about how a group order (or one item in it) is getting on — "waiting on the supplier", "on its way to the proxy"… Shown on the Updates page, the order page and My orders.
CREATE TABLE order_updates (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_id BIGINT UNSIGNED NOT NULL,
  item_id BIGINT UNSIGNED NULL,
  status VARCHAR(30) NOT NULL,
  note VARCHAR(1000) NULL,
  emailed INT UNSIGNED NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NULL,
  INDEX (order_id, created_at),
  INDEX (item_id),
  CONSTRAINT fk_upd_order FOREIGN KEY (order_id) REFERENCES group_orders (id) ON DELETE CASCADE,
  CONSTRAINT fk_upd_item FOREIGN KEY (item_id) REFERENCES items (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
