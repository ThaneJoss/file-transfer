-- File-transfer keeps user IDs for quota, usage, object ownership and admin.
-- Authorization now comes from the login Worker. Retire local credentials and sessions.
DROP TABLE IF EXISTS passkey_registration_context;
DROP TABLE IF EXISTS passkey;
DROP TABLE IF EXISTS verification;
DROP TABLE IF EXISTS account;
DROP TABLE IF EXISTS session;
