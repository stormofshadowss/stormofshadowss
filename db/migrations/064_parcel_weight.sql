-- PARCEL WEIGHT: what the whole packed parcel weighed (grams), noted at packing so the postage quote / customs can be done later without weighing again.
ALTER TABLE parcels ADD COLUMN package_weight_g INT UNSIGNED NULL;
