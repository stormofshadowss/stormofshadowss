-- SOURCING REQUESTS: a joiner asks the GOM to find something — a link, a name and/or up to 3 photos. The GOM marks it found (with a note, link and price) or can't-source.
CREATE TABLE sourcing_requests (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  joiner_id    BIGINT UNSIGNED NOT NULL,
  name         VARCHAR(160) NULL,
  link         VARCHAR(1000) NULL,
  note         VARCHAR(1000) NULL,
  status       ENUM('open','found','cannot','withdrawn') NOT NULL DEFAULT 'open',
  result_note  VARCHAR(500) NULL,
  result_url   VARCHAR(1000) NULL,
  result_price DECIMAL(10,2) NULL,
  requested_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  decided_at   DATETIME(3) NULL,
  KEY ix_sourcing_status (status, id),
  KEY ix_sourcing_joiner (joiner_id, id),
  CONSTRAINT fk_sourcing_joiner FOREIGN KEY (joiner_id) REFERENCES joiners (id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;
CREATE TABLE sourcing_request_images (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  request_id BIGINT UNSIGNED NOT NULL,
  image_id   BIGINT UNSIGNED NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  CONSTRAINT fk_sri_request FOREIGN KEY (request_id) REFERENCES sourcing_requests (id) ON DELETE CASCADE,
  CONSTRAINT fk_sri_image FOREIGN KEY (image_id) REFERENCES images (id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;
