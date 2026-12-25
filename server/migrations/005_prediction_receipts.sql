-- Recent receipts for one account across innings and round changes.
CREATE INDEX fan_predictions ON predictions
  (match_id, user_id, round_no DESC, innings DESC, over_no DESC);
