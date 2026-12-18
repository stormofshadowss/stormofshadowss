-- POSTAGE OPTIONS THE GOM CAN EDIT: the shipping methods joiners choose from when they request a parcel (before, a list fixed in the page's code).
-- region 'uk' or 'world'. A world option's name always starts "WW " — that is how the site knows to ask for a declared value and to split fees by weight.
CREATE TABLE postage_options (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  region     ENUM('uk','world') NOT NULL,
  name       VARCHAR(60) NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  UNIQUE KEY uq_postage_name (name)
) DEFAULT CHARSET=utf8mb4;
INSERT INTO postage_options (region, name, sort_order) VALUES
  ('uk', 'UK Royal Mail Tracked 48', 0), ('uk', 'UK Royal Mail Tracked 24', 1), ('uk', 'UK Inpost to Shop', 2), ('uk', 'UK Inpost to House', 3),
  ('world', 'WW Tracked', 0), ('world', 'WW Stamped', 1);
