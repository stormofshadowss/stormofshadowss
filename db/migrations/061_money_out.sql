-- MONEY OUT, for the Finance dashboard and the bank check: what a proxy payment cost (£), what a payment service charged on a payment received, what a parcel cost to post, and the GOM's own expenses.
ALTER TABLE proxy_payments ADD COLUMN amount DECIMAL(10,2) NULL;
ALTER TABLE payments ADD COLUMN fee DECIMAL(10,2) NOT NULL DEFAULT 0;
ALTER TABLE parcels ADD COLUMN postage_cost DECIMAL(10,2) NULL;
CREATE TABLE expenses (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  spent_on    DATE NOT NULL,
  category    ENUM('packaging','postage','supplies','fees','other') NOT NULL DEFAULT 'other',
  description VARCHAR(160) NOT NULL,
  amount      DECIMAL(10,2) NOT NULL,
  reference   VARCHAR(160) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_expenses_date (spent_on)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
