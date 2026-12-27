# Changelog

## 1.3.2 — 2026-12-27

- Reduce verified delta transfer concurrency from 14 to 6 workers so CDN bursts do not trip per-IP rate limits during large updates.
- Add bounded cooldown retries for temporarily throttled jsDelivr responses. Only a response matching the expected fragment length can proceed to final Git blob SHA verification; rejected bytes never enter the cache or installed skill.
- Treat GitHub API HTTP 403/429 rate-limit responses as a circuit-breaker signal: stop spending requests on that route for the remainder of the update and keep transferring through verified mirrors without relying on API quota.
- Extend the complete-archive last resort from 4 to 12 minutes with a low-speed guard, preventing deterministic truncation of multi-megabyte archives on slow but still progressing connections.
- If direct Git and the anonymous GitHub API are briefly unavailable at the same time, a partial clone may reuse the last verified tip recorded for the same repository and branch, then validate every updated blob against that immutable commit. Records are never shared across repositories; without a valid prior record the real lookup error is shown.
- Add regression coverage for API 403 circuit breaking, transient CDN 429 cooldown recovery, healthy-route reuse and remembered-tip repository isolation.

## 1.3.1 — 2026-12-27

- Add DSH `0.4.0-rc.1` to the supported runtime range while keeping `0.3.0-rc.5` compatibility. The host routes, sidebar slot registration, dependency list and client metadata APIs used by Skill Butler were verified against both versions.
- Refresh the package, product metadata, README and test version expectations for this release. No update or download behavior changed.
- Windows 11 end-to-end verification now covers DSH `0.4.0-rc.1`: sidebar panel registration, live skill inventory, manual update checks and the nine-skill runtime health report.

## 1.3.0 — 2026-12-24

- Run upstream inspections with a bounded worker pool (default 6, configurable for embedders) instead of visiting repositories serially. Results and progress stay deterministic even when responses arrive out of order.
- Treat partial clones as promoted archive deployments during inspection: compare the recorded deployed commit with the advertised tip without running history counting that could trigger a slow implicit object fetch. Full clones skip their fetch when already at the tip.
- Reuse an available inspection for queued updates for five minutes, while explicit checks always recontact upstream. Expired, incomplete, or legacy inspection records are refreshed automatically.
- Remember which verified transfer route delivered earlier files within an update. Healthy mirrors remain preferred without spending API quota; failed routes are deprioritized, and a successful verified API response can be promoted for later small files. Same-sized poisoned responses never count as a healthy route; only whole-file Git SHA verification does.
- Extend engine integration coverage to 11 isolated scenarios (added inspection reuse, expiration refresh, and bounded parallel ordering) and add adaptive transfer checks for healthy and failing routes.

## 1.2.1 — 2026-12-23

- Fix large-file updates when official raw is slow and CDN/proxy mirrors cannot serve reliable range responses. Multi-part files now fall back to the official GitHub Git Blob API for one whole-object download, which is verified against the commit tree's blob SHA before caching or staging.
- Keep the original failing file and fragment in the download error instead of reporting the later archive-fallback timeout as the only cause.
- Count already-downloaded fragments when displaying resumed progress; add regression coverage for verified whole-blob recovery and rejection of same-sized poisoned API responses.

## 1.2.0 — 2026-12-23

- Automatic discovery for local skills and GitHub-backed skills in `~/.dsh/skills`.
- On-demand checks against upstream Git refs with API fallback.
- Verified delta transfers with multipart resume, local blob cache and full-archive fallback.
- Dependency synchronization for curated Python, Node and Bun recipes.
- Loopback-only, token-protected control API.
- No historical backups or rollback snapshots: old snapshots are removed on upgrade, and activation protects an existing install only for the duration of the swap.
- Machine-specific curated recipes moved out of package defaults. New installations use automatic discovery; advanced recipes can be supplied in `~/.dsh/skill-butler/registry.json`.
- Localized plugin metadata and marketplace icon.
