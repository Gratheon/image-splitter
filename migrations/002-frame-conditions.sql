-- Result of the on-demand check for visible problems: [{"type": "waxMoth", "probability": 0.93}], NULL - not checked
ALTER TABLE files_frame_side_rel ADD COLUMN IF NOT EXISTS conditions JSONB DEFAULT NULL;
