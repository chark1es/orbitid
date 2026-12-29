-- NULL keeps the previous loopback rules until an operator classifies the app.
-- Existing client choices and outstanding redirect bindings stay intact.
ALTER TABLE oauth_applications
    ALTER COLUMN pkce_required SET DEFAULT true,
    ADD COLUMN application_type text CHECK (application_type IN ('web', 'native')),
    ADD COLUMN userinfo_requires_openid boolean NOT NULL DEFAULT false;
ALTER TABLE oauth_applications ALTER COLUMN userinfo_requires_openid SET DEFAULT true;
