# Security policy and threat assumptions

**Present limitations:** this repository starts with a public-health-style endpoint and a static dashboard. It does not yet authenticate, authorize, ingest, store, or protect industrial data. Never deploy the starter as a production data platform.

## Requirements before a customer pilot
- Implement tenant/site RBAC and authentication appropriate to the customer's identity system.
- Keep industrial data within explicitly approved jurisdiction and environment; offer on-premises deployment when required.
- Encrypt transport and data at rest; keep secret keys in a managed secrets solution, never in Git.
- Validate file size, type, encoding and content; quarantine hostile inputs; prevent CSV formula injection on export.
- Record origin, cryptographic digest, import actor, decision history and calculation version for every artifact.
- Enforce tenant isolation and test horizontal/vertical authorization.
- Define retention, backup, restore, incident response and secure deletion.
- Require an independent security review before connecting to plant systems.

## Reporting issues
Do not publish exploit details or confidential data in public issues. Coordinate privately with the repository owner.

## Regulatory caution
Kazakhstan environmental obligations, ETS/MRV methods, and EU CBAM product coverage must be validated per legal entity, installation, product category and reporting period. This codebase makes no automatic compliance claims.
