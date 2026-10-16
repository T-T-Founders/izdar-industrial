# NCALayer connectivity and signature acceptance

The user confirmed NCALayer is installed on their Windows computer, but no test
certificate is available. IZDAR therefore enables a real **read-only connectivity
check**, not a claim of successful signing. Open Approvals and click **Check
NCALayer / Проверить NCALayer** on that computer. A successful response means only
the mandatory CommonUtils service answered; it does not establish Basics signing
support, key possession, signer authority, certificate validity or signature trust.
The cloud development environment cannot reach the user's Windows loopback.

## Official protocol evidence

Reviewed 2026-10-15 from the National Certification Authority of Kazakhstan:

- https://pki.gov.kz/docs/ncalayer/ — installation guidance and official downloads.
- https://github.com/pkigovkz/NCALayerJSExample/tree/dedd2f6c210ef4d532ade436914a2d58b5fc1dd8
  — official example, `js/ncalayer.js`, fixed `wss://127.0.0.1:13579/` and the
  Basics `sign` request/response structure. No vendor JS/jQuery code is bundled.
- https://github.com/pkigovkz/NLCommonBundle/tree/aab49819c88712864e8e3560bedc4e24b7427364
  — mandatory CommonUtils bundle, `CommonUtils.getActiveTokens` and ResponseMessage:
  request `{module:"kz.gov.pki.knca.commonUtils",method:"getActiveTokens",args:[]}`;
  successful response `{code:"200",responseObject:["PKCS12",...]}`. Empty storage
  list is a valid service response, not evidence of a usable certificate.

The product does not invoke `getKeyInfo`, `sign`, storage selection or a password
dialog. It never requests keys, passwords, identities or raw certificate uploads.
Official examples describe signature creation; that alone is not independent
validation of CMS content, GOST signature, signer chain, usage, expiry, revocation,
timestamp and employee authority. Full EDS activation remains blocked on a test
certificate, verified validation mechanism and Windows reference cases. No trusted
SIGNED/SUBMITTED state is enabled. Existing approval packets/hashes stay exact.

## Boundary and threat model

Only an explicit action from the trusted bundled main frame can call the zero-arg
IPC method. Renderer network/CSP and Electron sandbox remain unchanged. The main
process sends only the fixed read-only request to fixed loopback/port/path. No URL,
TLS option or method is accepted from the renderer. Requests are deduplicated while
pending and close after success/error or five seconds.

The standard Node HTTPS/TLS client requires certificate and hostname validation,
TLS ≥1.2, using bundled plus OS trusted CAs. No `rejectUnauthorized:false`, trust-all
handler, injected CA, global trust changes, redirect or remote fallback is shipped.
If official NCALayer's loopback certificate is not trusted, repair the official
installation/system trust on the workstation; do not disable TLS verification.
An OS administrator who controls trusted roots/local software is outside this
transport trust boundary; service connectivity is never an electronic attestation.

The dependency-free WebSocket boundary checks HTTP upgrade/accept, disallows
extensions and masked/binary/reserved server frames, bounds incoming bytes to
64 KiB plus bounded framing, handles fragmented UTF-8/ping and closes malformed
responses. It validates bounded storage names and returns only typed status/time,
never raw service errors. No startup polling, signature mutation or data migration.

Tests use a synthetic HTTPS/socket harness to verify framing, strict TLS options,
fixed request/endpoint, coalesced calls and failure responses. Real Electron UI
checks that diagnostics cannot enable signing; Windows/macOS CI build unchanged
product targets. These tests do not impersonate an installed NCALayer or a genuine
certificate. Actual workstation acceptance and full signing remain external.
