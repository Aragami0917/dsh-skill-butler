# Changelog

## 1.2.0 — 2026-12-23

- Automatic discovery for local skills and GitHub-backed skills in `~/.dsh/skills`.
- On-demand checks against upstream Git refs with API fallback.
- Verified delta transfers with multipart resume, local blob cache and full-archive fallback.
- Dependency synchronization for curated Python, Node and Bun recipes.
- Loopback-only, token-protected control API.
- No historical backups or rollback snapshots: old snapshots are removed on upgrade, and activation protects an existing install only for the duration of the swap.
- Machine-specific curated recipes moved out of package defaults. New installations use automatic discovery; advanced recipes can be supplied in `~/.dsh/skill-butler/registry.json`.
- Localized plugin metadata and marketplace icon.
