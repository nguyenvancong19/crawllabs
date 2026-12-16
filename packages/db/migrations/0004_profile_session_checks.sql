-- Session checks of browser profiles (plan v2 Bước 7b): the UI shows the recent history per profile
-- (BrowserProfileDetail.session_history); the profile row keeps only the latest result.
SET search_path = sourcing, public;

CREATE TABLE profile_session_check (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    profile_id bigint NOT NULL REFERENCES browser_profile (id) ON DELETE CASCADE,
    checked_at timestamptz NOT NULL DEFAULT now(),
    ok         boolean NOT NULL,
    note       text
);
CREATE INDEX profile_session_check_profile_idx ON profile_session_check (profile_id, checked_at DESC);

-- Process state reported by the host agent, separate from the profile's work status.
ALTER TABLE browser_profile ADD COLUMN running boolean NOT NULL DEFAULT false;
ALTER TABLE browser_host ADD COLUMN running integer NOT NULL DEFAULT 0;
