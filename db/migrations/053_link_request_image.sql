-- REQUEST BY LINK, THE PRODUCT PICTURE: the picture the shop's page shows for the product (or for the chosen option). It is copied onto our own server when the GOM approves
-- (the site only ever shows its own pictures), and becomes the item's picture.
ALTER TABLE item_link_requests ADD COLUMN image_url VARCHAR(1000) NULL;
