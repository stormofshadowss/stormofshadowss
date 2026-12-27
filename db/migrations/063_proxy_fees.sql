-- FEES ON PROXY PAYMENTS: what PayPal / the bank charged you on top when you paid a proxy (money out). Counted when the payment is marked paid.
ALTER TABLE proxy_payments ADD COLUMN fee DECIMAL(10,2) NOT NULL DEFAULT 0;
