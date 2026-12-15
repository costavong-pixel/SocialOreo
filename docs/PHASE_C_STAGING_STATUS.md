# SocialOlla Phase C Staging Status

Status date: 2026-09-05  
Repository: `costavong-pixel/SocialOreo`  
Base main: `45387435fc70f86777bde1c25366977bac58bcbd`  
Phase C branch: `codex/socialolla-phase-c-instagram-staging`  
Current head before this status file: `f42dcbd9654c8968df9f75051c7f60c1cc1220e8`  
Draft PR: [#27](https://github.com/costavong-pixel/SocialOreo/pull/27)

## Executive result

Phase C is **BLOCKED at one explicit owner-consent click**, not passed.

The approved staging Instagram login reached Instagram successfully, but the account had never been assigned and accepted as an Instagram Tester. The missing Meta-side invitation has now been created. Instagram currently displays a pending invitation for `SocialOlla Staging-IG` with **Accept** and **Decline** controls.

The confirmed error is:

`Insufficient Developer Role: Insufficient developer role`

Error URL:

<https://www.instagram.com/oauth/authorize/third_party/error/?message=Insufficient%20Developer%20Role%3A%20Insufficient%20developer%20role>

## Work completed

### SocialOlla source and staging

- Preserved the qualified B1+B2 release and did not rebuild the Post/Watch runtime.
- Created the stacked Phase C branch and Draft PR #27.
- Added explicit opt-in handling for the legacy Instagram Insights path.
- Made Instagram disconnect workspace-scoped.
- Updated Connections UI to distinguish a real live connection from a provider-disabled test destination.
- Added focused tests for those changes.
- Configured staging `APP_BASE_URL` so Auth0 uses `https://staging.socialolla.com` instead of the former localhost callback.
- Provisioned staging-only Meta client configuration and a fresh base64 32-byte token-encryption key without printing secret values.
- Restored the safe staging flags after testing:

```text
SOCIALOLLA_PROVIDER_DISABLED=true
SOCIALOLLA_INSTAGRAM_PUBLISH_ENABLED=false
SOCIALOLLA_WATCH_CONFIG_ENABLED=false
SOCIALOLLA_INSTAGRAM_INSIGHTS_ENABLED=false
```

### Staging release and rollback evidence

- Running staging revision: `f42dcbd9654c8968df9f75051c7f60c1cc1220e8`.
- Health endpoint returned HTTP 200 and exposed the same revision.
- Release directory:
  `/srv/socialolla/releases/f42dcbd9654c8968df9f75051c7f60c1cc1220e8-phase-c-staging-20260904T072404Z`
- Pre-live-window backup:
  `/srv/socialolla/backups/pre-phase-c-live-window-20260905T025355Z/`
- Post-safe-restore backup:
  `/srv/socialolla/backups/post-phase-c-safe-restore-20260905T150156Z/`
- Staging service was healthy after safe restoration.
- No production database, production service, DNS, payment, or live Watch state was changed.

### Meta configuration prepared

- Parent Meta app: `SocialOlla Staging` (`3168957229964336`).
- Linked Instagram app: `SocialOlla Staging-IG` (`1097514926133400`).
- Intended staging callback:
  `https://staging.socialolla.com/api/meta/instagram/publish/callback`
- Required scopes:
  `instagram_business_basic`
  `instagram_business_content_publish`
- Graph API default: `v25.0`.
- Staging client ID, client secret, and token-encryption key are present in the protected staging environment. Values were not included in logs, GitHub, or this file.
- No encrypted Instagram token existed before the attempted OAuth, so no existing token key had to be recovered.

## Live evidence of the blocker

1. The current Meta page is the correct **Instagram API → API setup with Instagram login** page.
2. Before correction, **Generate access tokens** showed **Add account**, with no `kostawong` row.
3. The Meta **App roles → Roles → Add People** dialog exposed an **Instagram Tester** role and found the exact `kostawong` account.
4. `kostawong` was added with only the **Instagram Tester** role. Meta now records it as **Pending**.
5. Instagram **Settings → Apps and websites → Tester Invites** now displays `SocialOlla Staging-IG` with **Accept** and **Decline**.
6. The earlier separate Instagram popup authenticated successfully but landed on `www.instagram.com` home because the tester invitation had not been accepted.
7. A sanitized staging log check found:

```text
Instagram connect/callback requests in the last 24 hours: 0
```

Therefore the failed handoff occurred before SocialOlla's callback. The confirmed root cause is the missing/unaccepted Instagram Tester role, not repeated login failure. No SocialOlla token exchange, token encryption, Destination creation, provider request, or publish attempt occurred.

## Gates and test evidence

Inherited qualified B1+B2 evidence remains valid because no B1/B2 source was changed:

- Full suite: 611 passed, 1 skipped.
- Exact-head protected CI for the Phase C candidate: run `33848433816`, SUCCESS.
- Prisma generate/validate: PASS.
- Lint: PASS, with the existing non-blocking image warnings.
- Typecheck: PASS.
- Production build: PASS.
- B1: exact release, migrations, Auth0/Issue #11, customer shell, desktop, mobile, keyboard, and sign-out were previously qualified.
- B2: provider-disabled Post flow and worker were previously qualified.

Phase C gates not completed:

- OAuth callback: NOT COMPLETED.
- Instagram professional-account eligibility: NOT PROVEN through Meta handoff.
- Destination creation: NOT COMPLETED.
- Encrypted token storage: NOT COMPLETED because no token was returned.
- Real staging publish: NOT RUN.
- Provider receipt/customer-visible published result: NOT RUN.
- Reconciliation/disconnect-reconnect/scheduled real publish: NOT RUN.

## Boundary counts

```text
LIVE_META_CALLS=0
REAL_INSTAGRAM_PUBLISH=0
REAL_TIKTOK_PUBLISH=0
LIVE_WATCH_PROVIDER_CALLS=0
PAID_WATCH_PROVIDER_CALLS=0
REAL_PAYMENTS=0
REAL_REFUNDS=0
PRODUCTION_MUTATIONS=0
DNS_CHANGES=0
```

## Exact remaining blocker

The Meta-side Instagram Tester invitation has been created. The account owner must click **Accept** for `SocialOlla Staging-IG` in Instagram's **Tester Invites** tab because that action explicitly confirms an agreement with Meta's Platform Terms and Developer Policies.

The login itself has already been completed. Repeating the same login is not a solution. After acceptance, Meta must change `kostawong` from **Pending** to active and display it under **Generate access tokens**.

After the tester row appears, the next controlled sequence is:

1. Open SocialOlla staging **Connections**.
2. Run the Instagram OAuth connection once.
3. Verify the callback, encrypted token persistence, eligibility, workspace ownership, and destination state.
4. Prepare one approved JPEG test post.
5. Perform no more than the one authorized staging publish.
6. Restore the safe provider flags and record the receipt.

No credentials, passwords, MFA codes, raw access tokens, or secrets should be pasted into chat.

## Current disposition

`PHASE_C_BLOCKED`

Owner gate: click **Accept** on the currently open `SocialOlla Staging-IG` tester invitation. This is Meta-side legal/account consent, not an unresolved SocialOlla application callback defect.
