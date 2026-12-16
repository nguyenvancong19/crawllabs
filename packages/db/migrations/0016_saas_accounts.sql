SET search_path = sourcing, public;
-- Existing provisioned accounts retain access. Public signups explicitly set NULL.
ALTER TABLE app_user ADD COLUMN email_verified_at timestamptz DEFAULT now();
CREATE TABLE email_verification (
 token_hash text PRIMARY KEY,
 user_id bigint NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
 expires_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX email_verification_user_idx ON email_verification(user_id);
