# Optional OIDC sign-in (Google and custom providers)

OIDC is off until an owner configures a provider. It uses Better Auth's generic
OAuth plugin with discovery, PKCE and verified ID tokens. It does not turn on
sessions or migrate a legacy installation.

## Google: bring your own OAuth client

Google is absent until configured. On a session-enabled installation, sign in
with a **local admin account**, then open **System → Sign in with Google**.
The profile picker, identity headers and service API keys cannot configure it.
Enrollment mode permits configuration only after the owner has a real session;
this feature does not enable session enforcement.

The setup guide shows the exact redirect URI derived from the configured
`BAWTHUB_AUTH_URL` origin: `/api/auth/callback/google`. Google requires HTTPS
and a hostname with a recognized public suffix, not a raw IP, `.local` or
`.internal`. Localhost/loopback is exempt. A LAN-only hostname on a real domain
works with split DNS: the redirect happens in the user's browser.

1. Open [Google Auth Platform](https://console.cloud.google.com/projectselector2/auth/overview).
   Create a project and give it a name.
2. Click **Get started**. Under **Branding**, enter an app name and a user support email.
3. Under **Audience**, choose **External** for a personal Gmail account. A Workspace
   organization can choose **Internal**. Enter a contact email and agree to the terms.
4. Click **Create OAuth client**, choose **Web application**, and give the client a name.
5. Leave **Authorized JavaScript origins** blank: BawtHub handles Google sign-in on the server.
   Under **Authorized redirect URIs**, paste the exact URI shown in BawtHub.
6. Click **Create**. In **OAuth client created**, choose **Download JSON**. Google shows
   the full secret only at creation. Save it now or add a new secret later.
7. If Testing blocks an account, choose **Audience → Test users → Add users** and add
   each account that will sign in. Or choose **Publish app**. BawtHub only requests
   `openid profile email`; those scopes don't require Google verification.
8. In BawtHub, open **Configure Google → Upload client JSON** and select the downloaded
   file. Check the redirect URI warning if one appears, then save. Delete the download
   afterward. You can also enter the client ID and secret manually.
   BawtHub reads the JSON in your browser and sends only the form fields when you save.
9. While signed in locally, open **Settings → You → Link Google**, then sign out and choose
   **Sign in with Google**.

There is no Gmail/Drive access or central relay. The secret is write-only and
stored in the named credential store, never in browser storage or Prisma settings.
The preset fixes the Google provider ID, display name and discovery endpoint.

Save preserves all custom providers. Stale editors are refused before credential
writes; reopen the editor after a conflict. Disable Google in that editor to
remove it from the provider list without deleting account bindings or local
recovery methods. Disabling also preserves its encrypted secret for a later
re-enable. Re-enabling after removal requires entering the secret again.

While locally signed in, open **Settings → You → Link Google**. An adopted
owner's placeholder email can stay unchanged: explicit linking proves both
accounts, requires a verified provider email, and can use a different email.
Sign out and choose **Sign in with Google** afterwards. Unlinked identities
cannot sign up or gain access by matching an email.

Tests use mocked discovery/JWKS/token responses; no real Google client or
deployment activation is needed. Real-provider acceptance is a final operator
step, after creating and configuring that instance's client.

## Configure a session-enabled installation

1. Keep password or passkey access available. Create the local users first.
2. Register a confidential OIDC client in Authelia with scopes `openid profile
   email`, authorization code flow, PKCE S256 and `client_secret_basic`.
3. Register the exact redirect URI
   `https://YOUR-BAWTHUB-ORIGIN/api/auth/callback/authelia`.
   For a trusted first-party client, append this entry to Authelia’s existing
   `identity_providers.oidc.clients` list. Use a separate client per origin.
   `implicit` skips the consent screen, not authentication or BawtHub’s
   explicit account link. Keep `explicit` consent for third-party clients.

   ```yaml
   - client_id: 'YOUR-CLIENT-ID'
     client_name: 'BawtHub'
     client_secret: 'YOUR-AUTHELIA-SECRET-DIGEST'
     public: false
     authorization_policy: 'two_factor'
     consent_mode: 'implicit'
     redirect_uris:
       - 'https://YOUR-BAWTHUB-ORIGIN/api/auth/callback/authelia'
     scopes: ['openid', 'profile', 'email']
     grant_types: ['authorization_code']
     response_types: ['code']
     require_pkce: true
     pkce_challenge_method: 'S256'
     token_endpoint_auth_method: 'client_secret_basic'
   ```

   Use the [Authelia client guide](https://www.authelia.com/configuration/identity-providers/openid-connect/clients/)
   to generate the secret and its digest. Authelia gets the digest; BawtHub
   gets the original secret. If deployments share a settings database, the
   provider list is shared too: use isolated settings for a dev-only trial.

4. From an existing **admin session**, open **Users → you → Account → Other
   sign-in providers → Add provider**. It shows the redirect URI to register and
   sends the secret straight to the server. The same save as an API call is a
   same-origin JSON `PUT /api/auth/oidc/providers`:

```json
{
  "providers": [{
    "providerId": "authelia",
    "displayName": "Authelia",
    "discoveryUrl": "https://YOUR-AUTHELIA-ORIGIN/.well-known/openid-configuration",
    "clientId": "YOUR-CLIENT-ID"
  }],
  "secrets": {
    "authelia": "YOUR-CLIENT-SECRET"
  }
}
```

The request must carry the browser session cookie and the configured BawtHub
Origin. A service bearer or proxy identity header is not sufficient. Submit the
secret through a private HTTPS client, not a shell argument, saved command,
repository file or shared browser console.

The provider list replaces the existing list; retain other providers when
updating it. IDs use lowercase letters, digits, `_` and `-`, start with a letter
or digit, and have at most 63 characters. `credential` is reserved. Discovery
requires HTTPS. At most 8 providers are accepted. One of them may set
`"autoRedirect": true` ("Send people straight there"): the sign-in screen then
goes to that provider by itself. It makes one trip per sign-in, and stays on the
BawtHub screen after a sign-out, a provider error, or an unfinished trip, and
whenever the home-network list is offered, so local recovery stays reachable.

`GET /api/auth/oidc/settings` requires an admin session and returns full public
client metadata plus `revision`, never secrets. Include that value as
`expectedRevision` in PUTs to reject a stale edit with 409 before any credential
write. Both editors do this automatically.

Only metadata enters `AuthSettings.oidcProviders`. Client secrets go to the
existing encrypted llm-bawt `oidc/<providerId>` named-secret store. Neither
responses nor logs include them. The metadata save increments the settings
revision; every frontend picks it up within 5 seconds. Reload open sign-in pages
after a configuration change if its event was missed. Successful saves publish
a content-free `auth_settings_changed` event on the existing app stream; provider
lists and the settings summary also refresh on `app:resync`.

## Link first, then sign in

Sign in locally, open **Settings → You**, and use **Link Authelia** below
Passkeys. The IdP must report a verified email, which can differ from the local
account's email (including a placeholder). Linking requires that
existing local session. Afterwards **Sign in with Authelia** uses the saved
`(providerId, sub)` account binding and retains the local `entityId` and profile.

An unlinked identity cannot create a user or session, even if its verified email
matches a verified local account. It cannot set `entityId`, replace the user's
name, or silently link by email. An IdP reset that changes `sub` requires a new
explicit link. Keep the local recovery method.

## Rotation and recovery

Repeat the full provider-list PUT with a replacement value in `secrets` to rotate
a client secret and bump the revision together. Omit a provider's secret only to
retain its existing stored value. Direct named-secret writes alone do not
invalidate running Better Auth instances.

Secret writes and the metadata save span two services, not one transaction.
A failed save can leave a replacement secret stored: retry the intended complete
configuration before relying on it. Saves claim the settings revision under a
database row lock before writing any secret; concurrent stale editor saves
cannot overwrite a winning save's credential. Existing instances retain their loaded
credential until a revision change or process restart.

`{"providers":[]}` disables OIDC without deleting local accounts, sessions,
bindings or retained encrypted secrets. An unreadable provider secret disables
only that provider; password, passkeys and existing local sessions remain usable,
including the admin session needed to disable or repair OIDC. Failed secret loads
are retried by later requests after a 5-second cached-instance window.
Malformed stored OIDC metadata disables federation, not local authentication;
configuration PUTs still reject malformed input.

The session signing secret and core settings/database must remain available:
their failure still fails closed. No provider outage authorizes fallback to
identity headers. Legacy sign-in migrations remain a separate owner-approved
operation.

## Home network sign-in

**Users → you → Account → Home network sign-in** offers a list of people to tap
on the sign-in screen, with no password, for a one-hour session. It is off by
default and needs enforced sessions. A request sees the list only when all of
these hold:

- its client address is inside a listed home range. Behind a proxy that address
  comes from `X-Forwarded-For`, and every hop in front of the device must be a
  listed trusted proxy. A request passed on by an unlisted proxy, or by a listed
  one that names no device, never counts as home. List each proxy's exact
  address (`/32`), not a range that also covers people's devices;
- it used a listed site address, which must be this site's own;
- no login proxy or public edge added its headers (`Remote-User`, `CF-Ray` and
  similar).

Admins, banned people and people hidden in the settings never appear. These
settings live in the database, so deployments that share one share the ranges,
proxies and people; the site list decides which of them offers the list.
