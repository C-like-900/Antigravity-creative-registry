[Русский](./README.md) | **English**

# Antigravity Creative — Mod Registry

Official public mod catalog for **[Antigravity Creative](https://github.com/C-like-900/Antigravity-creative)**.

This repository automatically indexes published GitHub Releases and serves the live catalog consumed by the built-in Mod Catalog inside Antigravity Creative.

- **Live catalog index (JSON):** `https://c-like-900.github.io/Antigravity-creative-registry/catalog.json`
- **Submit a mod:** [Open submission form](https://github.com/C-like-900/Antigravity-creative-registry/issues/new?template=submit-mod.yml)
- **Official mods (with screenshots):** [Antigravity-creative-mods](https://github.com/C-like-900/Antigravity-creative-mods)

---

## How to publish your mod

Submissions are automated and take about a minute:

1. Host your mod in a public GitHub repository (either a single mod with `manifest.json` at the root, or a monorepo with `mods/<mod-id>/` folders). See [SDK.md](https://github.com/C-like-900/Antigravity-creative/blob/main/SDK.md) for the manifest format.
2. Publish a stable **GitHub Release** (not a draft or prerelease) containing your mod `.zip`.
   - Tip: copy [`author-templates/release-mods.yml`](./author-templates/release-mods.yml) into `.github/workflows/release-mods.yml` in your repo to automatically package and publish releases whenever you bump `"version"` in `manifest.json`.
3. Open the [submission form](https://github.com/C-like-900/Antigravity-creative-registry/issues/new?template=submit-mod.yml) (or click **Publish your mod** inside Antigravity Creative) and paste your repository URL.
4. Automated checks verify repository ownership, a valid release archive and `manifest.json`, an available mod ID, and JS syntax (`node --check`).
5. Within ~1 minute your mod appears in the catalog for everyone.

## How updates work

Once listed, you never need to re-submit: the registry checks for new **GitHub Releases** every 30 minutes, updates `SHA-256` checksums, and delivers updates to users who have auto-update enabled.
