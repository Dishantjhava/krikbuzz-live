-- Only the opt-in highlights writer uses this timestamp. A UTC rollover
-- replenishes the daily ledger without shortening the spacing between calls.
ALTER TABLE ai_control ADD COLUMN next_highlight timestamptz NOT NULL DEFAULT '-infinity';
