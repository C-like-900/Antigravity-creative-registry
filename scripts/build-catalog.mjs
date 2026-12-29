// ============================================================================
// Индексатор каталога Antigravity Creative (строго через GitHub Releases)
// Обходит registry.json, пропускает banned.json, скачивает последний GitHub
// Release (.zip) каждого мода, извлекает manifest.json и иконку, считает SHA-256
// и собирает готовый docs/catalog.json для раздачи через GitHub Pages.
// ============================================================================

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseZipBuffer } from './zip-reader.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(SCRIPT_DIR, '..');
const REGISTRY_FILE = path.join(ROOT_DIR, 'registry.json');
const BANNED_FILE = path.join(ROOT_DIR, 'banned.json');
const DOCS_DIR = path.join(ROOT_DIR, 'docs');
const ICONS_DIR = path.join(DOCS_DIR, 'icons');
const CATALOG_FILE = path.join(DOCS_DIR, 'catalog.json');

const MOD_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const AUTO_ICON_FILES = ['icon.webp', 'icon.png', 'icon.jpg', 'icon.jpeg', 'icon.svg', 'icon.gif', 'icon.avif'];
const ALLOWED_ICON_EXTS = new Set(['.webp', '.png', '.jpg', '.jpeg', '.svg', '.gif', '.avif']);
const MAX_ICON_BYTES = 256 * 1024;
const GITHUB_TOKEN = String(process.env.GITHUB_TOKEN || '').trim();

function buildGithubHeaders(accept = 'application/vnd.github+json') {
  const headers = {
    Accept: accept,
    'User-Agent': 'Antigravity-Creative-Registry-Bot/1.0',
  };
  if (GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${GITHUB_TOKEN}`;
  }
  return headers;
}

export function normalizeSubpath(rawSubpath) {
  return String(rawSubpath || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter((segment) => segment && segment !== '.' && segment !== '..')
    .join('/');
}

/**
 * Выбирает последний опубликованный (не draft, не prerelease) GitHub Release для мода.
 * Для монорепозиториев ищет тег с префиксом `<mod-id>-`, `<mod-id>@` или `<mod-id>/`.
 */
export function selectMatchingRelease(releases, modIdHint = '') {
  const published = (Array.isArray(releases) ? releases : [])
    .filter((release) => release && !release.draft && !release.prerelease)
    .sort((first, second) => {
      const firstTs = Date.parse(first.published_at || first.created_at || '') || 0;
      const secondTs = Date.parse(second.published_at || second.created_at || '') || 0;
      return secondTs - firstTs;
    });

  if (published.length === 0) {
    return null;
  }

  const cleanHint = String(modIdHint || '').trim().toLowerCase();
  if (cleanHint) {
    const prefixed = published.find((release) => {
      const tag = String(release.tag_name || '').toLowerCase();
      return (
        tag === cleanHint ||
        tag.startsWith(`${cleanHint}-`) ||
        tag.startsWith(`${cleanHint}@`) ||
        tag.startsWith(`${cleanHint}/`)
      );
    });
    if (prefixed) {
      return prefixed;
    }
  }

  return published[0];
}

/**
 * Возвращает прямую ссылку на `.zip` релиза (прикреплённый файл или стандартный tag zipball).
 */
export function resolveReleaseZipUrl(release, repo, modIdHint = '') {
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  const zipAssets = assets.filter(
    (asset) => asset && typeof asset.name === 'string' && asset.name.toLowerCase().endsWith('.zip') && asset.browser_download_url
  );

  const cleanHint = String(modIdHint || '').trim().toLowerCase();
  if (cleanHint && zipAssets.length > 0) {
    const matched = zipAssets.find((asset) => {
      const lower = asset.name.toLowerCase();
      return (
        lower === `${cleanHint}.zip` ||
        lower.startsWith(`${cleanHint}-`) ||
        lower.startsWith(`${cleanHint}_`) ||
        lower.startsWith(`${cleanHint}@`)
      );
    });
    if (matched) {
      return matched.browser_download_url;
    }
  }

  if (!cleanHint && zipAssets.length === 1) {
    return zipAssets[0].browser_download_url;
  }

  return `https://github.com/${repo}/archive/refs/tags/${encodeURIComponent(release.tag_name)}.zip`;
}

/**
 * Извлекает manifest.json и список файлов мода из ZIP-буфера релиза.
 */
export function extractModFromZip(zipBuffer, expectedSubpath = '') {
  const entries = parseZipBuffer(zipBuffer);
  const cleanSubpath = normalizeSubpath(expectedSubpath);

  let manifestEntry = null;
  if (cleanSubpath) {
    const subManifest = `${cleanSubpath}/manifest.json`;
    manifestEntry =
      entries.find((entry) => entry.name === subManifest) ||
      entries.find((entry) => {
        const slashIdx = entry.name.indexOf('/');
        return slashIdx > 0 && entry.name.slice(slashIdx + 1) === subManifest;
      }) ||
      null;
  }
  if (!manifestEntry) {
    manifestEntry =
      entries.find((entry) => entry.name === 'manifest.json') ||
      entries.find((entry) => /^[^/]+\/manifest\.json$/.test(entry.name)) ||
      null;
  }
  if (!manifestEntry) {
    throw new Error('manifest.json not found inside release ZIP');
  }

  const prefix = manifestEntry.name.slice(0, manifestEntry.name.length - 'manifest.json'.length);
  const manifest = JSON.parse(manifestEntry.data.toString('utf8').replace(/^\uFEFF/, ''));
  const files = new Map();

  for (const entry of entries) {
    if (prefix && !entry.name.startsWith(prefix)) {
      continue;
    }
    const relPath = prefix ? entry.name.slice(prefix.length) : entry.name;
    if (relPath) {
      files.set(relPath, entry.data);
    }
  }

  return { manifest, files };
}

/**
 * Извлекает и сохраняет иконку мода в `docs/icons/<id>.<ext>` для быстрой раздачи через GitHub Pages.
 */
function extractAndSaveIcon(modId, manifest, filesMap) {
  const rawIcon = typeof manifest.icon === 'string' ? manifest.icon.trim() : '';
  if (rawIcon.startsWith('data:image/')) {
    return { iconUrl: '', iconDataUrl: rawIcon };
  }

  const candidatePaths = rawIcon ? [normalizeSubpath(rawIcon)] : AUTO_ICON_FILES;
  for (const candidate of candidatePaths) {
    if (!candidate || !filesMap.has(candidate)) {
      continue;
    }
    const ext = path.extname(candidate).toLowerCase();
    if (!ALLOWED_ICON_EXTS.has(ext)) {
      continue;
    }
    const iconData = filesMap.get(candidate);
    if (!iconData || iconData.length === 0 || iconData.length > MAX_ICON_BYTES) {
      continue;
    }
    fs.mkdirSync(ICONS_DIR, { recursive: true });
    const iconFileName = `${modId}${ext}`;
    fs.writeFileSync(path.join(ICONS_DIR, iconFileName), iconData);
    return { iconUrl: `icons/${iconFileName}`, iconDataUrl: '' };
  }

  return { iconUrl: '', iconDataUrl: '' };
}

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: buildGithubHeaders(),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${url}`);
  }
  return await response.json();
}

async function downloadBuffer(url) {
  const response = await fetch(url, {
    headers: buildGithubHeaders('application/octet-stream'),
    redirect: 'follow',
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} downloading ${url}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

export async function buildCatalog() {
  const registry = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8'));
  const banned = fs.existsSync(BANNED_FILE)
    ? JSON.parse(fs.readFileSync(BANNED_FILE, 'utf8'))
    : { users: [], repos: [], revokedMods: [] };

  const bannedUsers = new Set((banned.users || []).map((user) => String(user).trim().toLowerCase()));
  const bannedRepos = new Set((banned.repos || []).map((repo) => String(repo).trim().toLowerCase()));
  const revokedMods = new Set((banned.revokedMods || []).map((modId) => String(modId).trim().toLowerCase()));

  // Загружаем предыдущий catalog.json, чтобы при временном сбое GitHub API не потерять рабочую карточку
  const previousCatalog = fs.existsSync(CATALOG_FILE)
    ? JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8'))
    : { mods: [] };
  const previousById = new Map((previousCatalog.mods || []).map((item) => [item.id, item]));

  fs.mkdirSync(ICONS_DIR, { recursive: true });
  const catalogMods = [];

  for (const regItem of registry.mods || []) {
    const repo = String(regItem.repo || '').trim();
    const owner = String(regItem.owner || repo.split('/')[0] || '').trim();
    const modIdHint = String(regItem.id || '').trim().toLowerCase();
    const subpath = normalizeSubpath(regItem.path);

    if (!repo || !owner) {
      continue;
    }
    if (bannedUsers.has(owner.toLowerCase()) || bannedRepos.has(repo.toLowerCase()) || revokedMods.has(modIdHint)) {
      console.log(`[catalog] Skipping banned/revoked mod: ${modIdHint || repo}`);
      continue;
    }

    try {
      const releases = await fetchJson(`https://api.github.com/repos/${repo}/releases?per_page=30`);
      const release = selectMatchingRelease(releases, subpath ? modIdHint : '');
      if (!release) {
        console.warn(`[catalog] No published GitHub Release found for ${modIdHint || repo}, skipping.`);
        continue;
      }

      const downloadUrl = resolveReleaseZipUrl(release, repo, subpath ? modIdHint : '');
      const zipBuffer = await downloadBuffer(downloadUrl);
      const sha256 = crypto.createHash('sha256').update(zipBuffer).digest('hex');

      const { manifest, files } = extractModFromZip(zipBuffer, subpath);
      const manifestId = String(manifest.id || modIdHint).trim().toLowerCase();
      if (!MOD_ID_RE.test(manifestId) || revokedMods.has(manifestId)) {
        continue;
      }

      const backendEntry = typeof manifest.entry?.backend === 'string' ? manifest.entry.backend : 'backend.mjs';
      const hasBackend = files.has(normalizeSubpath(backendEntry));
      const { iconUrl, iconDataUrl } = extractAndSaveIcon(manifestId, manifest, files);

      const relations = Array.isArray(manifest.relations)
        ? manifest.relations
            .filter((rel) => rel && MOD_ID_RE.test(String(rel.mod || '').trim().toLowerCase()))
            .map((rel) => ({
              mod: String(rel.mod).trim().toLowerCase(),
              type: String(rel.type || 'integrates').trim().toLowerCase(),
              reason: String(rel.reason || '').trim().slice(0, 240),
            }))
        : [];

      catalogMods.push({
        id: manifestId,
        name: String(manifest.name || manifestId).trim().slice(0, 80),
        version: String(manifest.version || '1.0.0').trim().slice(0, 32),
        description: String(manifest.description || '').trim().slice(0, 320),
        author: String(manifest.author || owner).trim().slice(0, 80),
        owner,
        repo,
        repoUrl: `https://github.com/${repo}`,
        path: subpath,
        releaseTag: String(release.tag_name || ''),
        releaseUrl: String(release.html_url || `https://github.com/${repo}/releases`),
        releaseNotes: String(release.body || '').trim().slice(0, 800),
        publishedAt: String(release.published_at || release.created_at || ''),
        downloadUrl,
        sha256,
        iconUrl,
        iconDataUrl,
        iconFit: manifest.iconFit === 'contain' ? 'contain' : 'cover',
        hasBackend,
        relations,
      });

      console.log(`[catalog] Indexed ${manifestId} v${manifest.version} (${release.tag_name}) from ${repo}`);
    } catch (err) {
      console.error(`[catalog] Failed to index ${modIdHint || repo}: ${err?.message || err}`);
      const fallbackEntry = previousById.get(modIdHint);
      if (fallbackEntry && !bannedUsers.has(owner.toLowerCase()) && !revokedMods.has(modIdHint)) {
        catalogMods.push(fallbackEntry);
      }
    }
  }

  catalogMods.sort((first, second) => first.name.localeCompare(second.name));

  const output = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    mods: catalogMods,
    revokedMods: Array.from(revokedMods).sort(),
  };

  fs.mkdirSync(DOCS_DIR, { recursive: true });
  fs.writeFileSync(CATALOG_FILE, JSON.stringify(output, null, 2) + '\n', 'utf8');
  console.log(`[catalog] Wrote docs/catalog.json with ${catalogMods.length} mods.`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await buildCatalog();
}
