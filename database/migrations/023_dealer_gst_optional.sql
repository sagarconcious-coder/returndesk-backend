-- GST number is optional at dealer registration.
-- The UNIQUE constraint stays: Postgres allows any number of NULLs in a unique column,
-- so many dealers can leave it empty while a GST number that IS given can't be reused.
ALTER TABLE dealers ALTER COLUMN gst_number DROP NOT NULL;
