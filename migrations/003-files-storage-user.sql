-- Hives can be transferred to another user together with photos. files.user_id is the current owner,
-- storage_user_id is the S3 folder the photo was uploaded to, NULL - same as the owner.
ALTER TABLE files ADD COLUMN IF NOT EXISTS storage_user_id INTEGER DEFAULT NULL;
