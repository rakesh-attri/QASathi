# OrgSaathi Salesforce App Setup

Create one External Client App in the org you want to connect. OrgSaathi signs
in with the OAuth 2.0 web server flow and PKCE. It never asks for your
Salesforce password or security token.

## Steps

1. In Setup, search for **External Client App Manager** and open it.
2. Click **New External Client App**.
3. Basic information:
   - Name: `OrgSaathi`
   - Contact Email: your email
   - Distribution State: **Local**
4. Select **Enable OAuth**.
5. Callback URL — enter both lines exactly as shown, one per line:

   ```text
   https://localhost:1717/callback
   https://localhost
   http://localhost:1717/callback
   ```

   Salesforce matches the redirect URI against these values exactly, including
   any trailing slash. Multiple callback URLs are separated with line breaks.
6. Selected OAuth Scopes — add exactly these three:
   - Access the identity URL service (id, profile, email, address, phone)
   - Access the Salesforce API platform (full) — required so the embedded
     Step Builder browser can open a Lightning session; the narrower `api`
     scope alone cannot create a web session and the browser lands back on
     the Salesforce login page
   - Perform requests at any time (refresh_token, offline_access)
7. Flow Enablement:
   - **Enable Authorization Code and Credentials Flow**: on
   - Enable Device Flow: off (enabling it disables the other OAuth flows;
     device flow uses a separate app if needed)
   - Other flows: off
8. Security:
   - **Require Proof Key for Code Exchange (PKCE)**: on
   - Require Secret for Web Server Flow: off (desktop app; PKCE protects it)
   - Require Secret for Refresh Token Flow: off
   - Enable Refresh Token Rotation: on
9. Click **Create**. A new app can take up to 15 minutes to become ready for
   authentication, and later changes can take up to 30 minutes.
10. Open the app, go to the **Policies** tab, and click **Edit**:
    - Permitted Users: **Admin approved users are pre-authorized**
    - IP Relaxation: **Relax IP restrictions**
    - Save, then assign your profile (for example System Administrator) under
      Profiles, or assign a permission set that includes your user.
11. On the **Settings** tab, open **Consumer Key and Secret**, verify your
    identity, and copy only the **Consumer Key**. That key is a public client
    identifier. Never share the Consumer Secret.

## Notes from live testing (December 2026)

- Enabling the device flow disables all other OAuth flows for that app, so the
  PKCE login app and any device-flow app must be separate apps.
- Device flow additionally requires a supported callback value such as
  `https://localhost`; an `http://` callback makes the app non-compliant and
  Salesforce reports the flow as not enabled.
- If approval fails with `OAUTH_APPROVAL_ERROR_GENERIC`, check that the user
  is pre-authorized through an assigned profile or permission set, and that the
  selected scopes match what the app requests.
- `redirect_uri_mismatch` means the redirect URI does not exactly match a
  Callback URL value, including trailing slashes.
