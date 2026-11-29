-- Non-unique: a person may belong to more than one organisation.
CREATE INDEX IF NOT EXISTS org_members_user_status_idx ON org_members (user_id, status);
CREATE INDEX IF NOT EXISTS impact_records_user_feed_idx ON impact_records (user_id, entry_date DESC, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS impact_records_org_feed_idx ON impact_records (submitted_to_org_id, entry_date DESC, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS impact_records_user_created_idx ON impact_records (user_id, created_at);
