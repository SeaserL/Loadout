# Recover a Loadout installation with an unavailable WorkBuddy relay

## Goal

Keep the gateway usable if WorkBuddy cannot start, and let owners of 1.1.0 upgrade without opening Settings.

## Context and existing behavior

WorkBuddy saves a probe port and binds it before the gateway starts. Windows can exclude that port between boots. The desktop shows a generic error and its updater is unreachable.

## Constraints and architecture impact

Keep the client-facing gateway address, account IDs, routes, database schema and Windows credentials. The supervisor owns the actual loopback listener. Before accepting requests, the backend applies that listener's address to the existing WorkBuddy provider and its accounts in one transaction. An unavailable connector gets an unreachable address and a visible status. Startup adds no work to the request path.

## Files and implementation stages

Update the Fusion supervisor, backend startup, WorkBuddy registration, account status, offline updater and packaging. Stage and validate a new portable package before handing off to the existing swap and rollback helper. Update the package documentation with the recovery command.

## Tests and performance validation

Exercise a clean installation, a legacy occupied connector port, an unavailable connector, and a manual upgrade from the released 1.1.0 package. Use isolated instances, synthetic credentials and loopback-only inference. Confirm that gateway readiness and account, route and client identities survive.

## Security, migration and known risks

Reuse the current version and upstream compatibility gates. Keep relay authentication, restrict the listener to loopback, and never route to an old socket after a failed start. Validate source files before stopping the target. Windows can delay package moves and staging verification.

## Definition of done

Verify the packaged entry points on Windows and document the recovery path. Keep the installed user instance and public release independent from the local candidate.

## Progress and decisions

- Inspected the released startup and updater paths. The local incident established that the saved port can become unusable between starts.
- Selected a loopback listener assigned at bind time, an atomic startup update of WorkBuddy URLs, and an offline launcher bundled with the new portable release.
- Implemented dynamic binding, the degraded connector status, and the offline launcher. The desktop shell tests and all 28 updater tests pass, including rejection of a modified offline package.
- Built and verified the local 1.1.1 archives. The two old ZIP hashes match the public 1.1.0 release. A fresh extracted package can serve its desktop page, and a new WorkBuddy config without a saved port receives a listener.
- Both editions passed the Windows archive end-to-end run. The full edition upgraded the default data directory, and the lite edition used an explicit instance path with spaces. Both retained gateway address, account IDs, pool and client key. The same client sent a local request before and after the upgrade and while WorkBuddy was unavailable. Both relays recovered.
- Also passed 10 packaged desktop checks and 8 management checks. The candidate remains local, and the user's everyday instance was still ready on 1.1.0 after the tests. WorkBuddy inference used no live upstream credentials or requests.
