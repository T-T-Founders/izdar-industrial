# IZDAR Desktop — Windows and macOS

Status: source code and release pipeline are implemented, but no installers have been publicly published yet. The existing source repository stays PRIVATE.

The client wraps the hosted Next.js IZDAR workspace, connected to separately deployed FastAPI and PostgreSQL servers. It is NOT a standalone offline app: customers must have network access to an authorized HTTPS deployment.

## Features

- Windows x64 NSIS signed .exe; macOS universal signed/notarized .dmg and .zip for Intel and Apple Silicon.
- GitHub Releases update feed, with latest.yml (Windows) and latest-mac.yml (macOS).
- Background update checks on startup and every 6 hours, automatic downloads, permission before restart, install on application exit if deferred.
- Isolated Electron renderer with no Node integration, no native bridges, blocked external navigation/windows and denied permissions.
- No embedded customer data, passwords, GitHub credentials or backend secrets.

## Development run

Run Next.js locally on http://127.0.0.1:3000, then in apps/desktop:

    npm install
    npm test
    npm run check
    IZDAR_DESKTOP_WEB_URL=http://127.0.0.1:3000 node scripts/configure.cjs
    npm start

For PowerShell:

    $env:IZDAR_DESKTOP_WEB_URL="http://127.0.0.1:3000"
    node scripts/configure.cjs
    npm start

Local HTTP is permitted ONLY for unpackaged development mode. Every packaged installer demands a real HTTPS origin.

## Release preparation (operator actions required)

1. Deploy Next.js with TLS at a stable HTTPS domain. Deploy FastAPI and PostgreSQL separately, with approved HTTPS/CORS settings. Set the GitHub Actions environment variable IZDAR_DESKTOP_WEB_URL to the Next.js HTTPS origin, with no path or query.
2. Create the PUBLIC binary-only GitHub repository kandykbayevtagir-wq/izdar-desktop-releases. It is deliberately separate from the PRIVATE source repo. The release repository has NOT been created yet; no source code or industrial data should ever go there.
3. Add source repository Actions secret IZDAR_RELEASES_TOKEN (fine-grained token with Contents: Read and write for this PUBLIC binary-only repo). Desktop never receives this token.
4. In the Actions environment desktop-release add secrets WIN_CSC_LINK and WIN_CSC_KEY_PASSWORD for an organization Windows code-signing certificate; MAC_CSC_LINK and MAC_CSC_KEY_PASSWORD for Apple Developer ID Application, plus APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD and APPLE_TEAM_ID for notarization. Configure required reviewers in the environment as appropriate.
5. Update apps/desktop/package.json version for each release, and create a signed/annotated Git tag vX.Y.Z pointing at the current reviewed main commit. Dispatch GitHub Actions -> IZDAR Desktop Signed Release -> Run workflow on main, entering that tag.
6. CI builds/verifies the signed installers and creates a DRAFT GitHub Release in the public binary repository, with Windows/macOS update manifests and SHA256SUMS.txt. Test both OS installers and update mechanisms with synthetic test data, then PUBLISH the draft manually. Only published releases become available to end users' updater checks.

Private source Releases cannot be used for token-free enterprise auto-updates. GitHub is NOT an installer itself; GitHub Releases hosts installers and update metadata consumed by the installed app.

## Security and limitations

- Windows installer signing checked via Authenticode; macOS app must be Developer ID signed and notarized. Developer credentials remain in encrypted GitHub secrets.
- SHA512 file hashes appear in electron-builder update manifests, but v26 manifests themselves are not independently digitally signed. Protect your GitHub release account, tags, tokens and release approvals. Windows and macOS platform signatures remain crucial.
- Do not publish unsigned installers. Signed releases require a real hosted domain, distribution repo and signing/notarization credentials.
- Updates change only the Electron shell. Web frontend and industrial backend changes are deployed independently.
- Release job intentionally requires manual execution and initially publishes a draft. Auto-update occurs on enterprise clients only after authorized release promotion.
- No offline database. On-premises installations need their own trusted domain/config and coordinated enterprise rollout.
- Release workflow currently uses npm install because a trusted desktop package-lock.json has not yet been committed. Generate and review the lockfile before commercial deployment.
- This software is still a security-unreviewed development preview and must not handle live industrial data yet.
