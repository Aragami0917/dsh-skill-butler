# Changelog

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
