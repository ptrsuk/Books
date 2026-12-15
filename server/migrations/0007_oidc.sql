-- The subject ("sub") an OpenID Connect provider knows a user by. Set the
-- first time they sign in that way; NULL for everyone else.
ALTER TABLE user ADD COLUMN oidc_subject TEXT;
CREATE UNIQUE INDEX user_oidc_subject ON user(oidc_subject) WHERE oidc_subject IS NOT NULL;
