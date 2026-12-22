-- KUJI (Japanese lottery) PULLS: a kuji item is a normal item priced PER PULL — joiners claim a number of pulls (one claim each, in the order they claimed).
-- After the GOM draws she records what each pull won on its claim (tier + prize name, and optionally the Last One prize); the claim's label then names the prize and ships like any claim.
-- Prizes from extra pulls are ordinary items (made from the Kuji tab) that people claim as usual.
ALTER TABLE items  ADD COLUMN is_kuji TINYINT(1) NOT NULL DEFAULT 0, ADD COLUMN kuji_tiers VARCHAR(200) NULL, ADD COLUMN kuji_last_one VARCHAR(160) NULL;
ALTER TABLE claims ADD COLUMN prize_tier VARCHAR(30) NULL, ADD COLUMN prize_name VARCHAR(160) NULL, ADD COLUMN prize_last_one TINYINT(1) NOT NULL DEFAULT 0;
