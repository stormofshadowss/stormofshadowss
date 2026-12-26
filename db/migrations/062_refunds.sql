-- REFUNDS: credit a joiner had on the site that the GOM paid back to them (money out of the bank). Recording one takes that credit off their balance.
CREATE TABLE refunds (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  joiner_id   BIGINT UNSIGNED NOT NULL,
  amount      DECIMAL(10,2) NOT NULL,
  refunded_on DATE NOT NULL,
  method      VARCHAR(40) NULL,
  note        VARCHAR(255) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_refunds_date (refunded_on),
  CONSTRAINT fk_refunds_joiner FOREIGN KEY (joiner_id) REFERENCES joiners(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
