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

// ============================================================================
// 1. Константы и пути реестра
// ============================================================================

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(SCRIPT_DIR, '..');
const REGISTRY_FILE = path.join(ROOT_DIR, 'registry.json');
const BANNED_FILE = path.join(ROOT_DIR, 'banned.json');
const DOCS_DIR = path.join(ROOT_DIR, 'docs');
const ICONS_DIR = path.join(DOCS_DIR, 'icons');
const CATALOG_FILE = path.join(DOCS_DIR, 'catalog.json');

const MOD_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const PER_MOD_RELEASE_TAG_PATTERN = /^[a-z0-9][a-z0-9._-]*[-@/]v?\d/i;
const LOCALE_CODE_PATTERN = /^[a-z]{2}(?:-[a-z0-9]{2,8})?$/i;
const AUTO_ICON_FILES = ['icon.webp', 'icon.png', 'icon.jpg', 'icon.jpeg', 'icon.svg', 'icon.gif', 'icon.avif'];
const ALLOWED_ICON_EXTENSIONS = new Set(['.webp', '.png', '.jpg', '.jpeg', '.svg', '.gif', '.avif']);
const MAX_ICON_BYTES = 256 * 1024;
const RELEASES_PER_PAGE = 100;
const MAX_RELEASE_PAGES = 5;
const API_REQUEST_TIMEOUT_MS = 15000;
const ZIP_DOWNLOAD_TIMEOUT_MS = 30000;
const GITHUB_TOKEN = String(process.env.GITHUB_TOKEN || '').trim();

// ============================================================================
// 2. Утилиты нормализации и работы с GitHub API
// ============================================================================

function buildGithubHeaders(acceptHeader = 'application/vnd.github+json', tokenOverride = GITHUB_TOKEN) {
  const headers = {
    Accept: acceptHeader,
    'User-Agent': 'Antigravity-Creative-Registry-Bot/1.0',
  };
  const cleanToken = String(tokenOverride || '').trim();
  if (cleanToken) {
    headers.Authorization = `Bearer ${cleanToken}`;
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
 * Загружает список релизов репозитория постранично (`per_page=100`, до 500 релизов),
 * чтобы в монорепозиториях редко обновляемые моды не выпадали за пределы первой страницы.
 */
export async function fetchAllReleases(repoSlug, tokenOverride = GITHUB_TOKEN) {
  const collectedReleases = [];

  for (let pageNumber = 1; pageNumber <= MAX_RELEASE_PAGES; pageNumber += 1) {
    const apiUrl = `https://api.github.com/repos/${repoSlug}/releases?per_page=${RELEASES_PER_PAGE}&page=${pageNumber}`;
    const response = await fetch(apiUrl, {
      headers: buildGithubHeaders('application/vnd.github+json', tokenOverride),
      signal: AbortSignal.timeout(API_REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} for ${apiUrl}`);
    }

    const pageItems = await response.json();
    if (!Array.isArray(pageItems) || pageItems.length === 0) {
      break;
    }

    collectedReleases.push(...pageItems);
    if (pageItems.length < RELEASES_PER_PAGE) {
      break;
    }
  }

  return collectedReleases;
}

/**
 * Проверяет, использует ли репозиторий отдельные теги по модам (`<mod-id>-v1.0.0`, `<mod-id>@1.0.0`).
 */
export function hasPerModReleaseTags(publishedReleases) {
  return publishedReleases.some((release) => PER_MOD_RELEASE_TAG_PATTERN.test(String(release?.tag_name || '').trim()));
}

/**
 * Выбирает последний опубликованный (не draft, не prerelease) GitHub Release для мода.
 * Для монорепозиториев ищет тег с префиксом `<mod-id>-`, `<mod-id>@` или `<mod-id>/`
 * и не подменяет его чужим per-mod релизом, если тег этого мода ещё не опубликован.
 */
export function selectMatchingRelease(releases, modIdHint = '') {
  const publishedReleases = (Array.isArray(releases) ? releases : [])
    .filter((release) => release && !release.draft && !release.prerelease)
    .sort((firstRelease, secondRelease) => {
      const firstTimestamp = Date.parse(firstRelease.published_at || firstRelease.created_at || '') || 0;
      const secondTimestamp = Date.parse(secondRelease.published_at || secondRelease.created_at || '') || 0;
      return secondTimestamp - firstTimestamp;
    });

  if (publishedReleases.length === 0) {
    return null;
  }

  const cleanHint = String(modIdHint || '').trim().toLowerCase();
  if (cleanHint) {
    const prefixedRelease = publishedReleases.find((release) => {
      const tagLower = String(release.tag_name || '').toLowerCase();
      return (
        tagLower === cleanHint ||
        tagLower.startsWith(`${cleanHint}-`) ||
        tagLower.startsWith(`${cleanHint}@`) ||
        tagLower.startsWith(`${cleanHint}/`)
      );
    });
    if (prefixedRelease) {
      return prefixedRelease;
    }
    // Если репозиторий выпускает отдельные релизы для каждого мода, нельзя подставлять чужой релиз
    if (hasPerModReleaseTags(publishedReleases)) {
      return null;
    }
  }

  return publishedReleases[0];
}

/**
 * Возвращает прямую ссылку на `.zip` релиза и признак, является ли она прикреплённым файлом релиза.
 */
export function resolveReleaseZipInfo(release, repoSlug, modIdHint = '') {
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  const zipAssets = assets.filter(
    (asset) =>
      asset &&
      typeof asset.name === 'string' &&
      asset.name.toLowerCase().endsWith('.zip') &&
      asset.browser_download_url,
  );

  const cleanHint = String(modIdHint || '').trim().toLowerCase();
  if (cleanHint && zipAssets.length > 0) {
    const matchedAsset = zipAssets.find((asset) => {
      const lowerName = asset.name.toLowerCase();
      return (
        lowerName === `${cleanHint}.zip` ||
        lowerName.startsWith(`${cleanHint}-`) ||
        lowerName.startsWith(`${cleanHint}_`) ||
        lowerName.startsWith(`${cleanHint}@`)
      );
    });
    if (matchedAsset) {
      return { downloadUrl: matchedAsset.browser_download_url, isAttachedAsset: true };
    }
  }

  if (!cleanHint && zipAssets.length === 1) {
    return { downloadUrl: zipAssets[0].browser_download_url, isAttachedAsset: true };
  }

  return {
    downloadUrl: `https://github.com/${repoSlug}/archive/refs/tags/${encodeURIComponent(release.tag_name)}.zip`,
    isAttachedAsset: false,
  };
}

/**
 * Обратно совместимая обёртка: возвращает только URL `.zip` архива релиза.
 */
export function resolveReleaseZipUrl(release, repoSlug, modIdHint = '') {
  return resolveReleaseZipInfo(release, repoSlug, modIdHint).downloadUrl;
}

// ============================================================================
// 3. Распаковка `.zip`, извлечение иконок и очистка устаревших файлов
// ============================================================================

/**
 * Извлекает manifest.json и карту файлов мода из ZIP-буфера релиза.
 * Если `allowRootFallback` отключён (для tag-архива монорепозитория), требует точное совпадение `expectedSubpath`.
 */
export function extractModFromZip(zipBuffer, expectedSubpath = '', { allowRootFallback = true } = {}) {
  const entries = parseZipBuffer(zipBuffer);
  const cleanSubpath = normalizeSubpath(expectedSubpath);

  let manifestEntry = null;
  if (cleanSubpath) {
    const subpathManifest = `${cleanSubpath}/manifest.json`;
    manifestEntry =
      entries.find((entry) => entry.name === subpathManifest) ||
      entries.find((entry) => {
        const slashIndex = entry.name.indexOf('/');
        return slashIndex > 0 && entry.name.slice(slashIndex + 1) === subpathManifest;
      }) ||
      null;
  }

  if (!manifestEntry && (!cleanSubpath || allowRootFallback)) {
    manifestEntry =
      entries.find((entry) => entry.name === 'manifest.json') ||
      entries.find((entry) => /^[^/]+\/manifest\.json$/.test(entry.name)) ||
      null;
  }

  if (!manifestEntry) {
    const detail = cleanSubpath ? ` (expected ${cleanSubpath}/manifest.json)` : '';
    throw new Error(`manifest.json not found inside release ZIP${detail}`);
  }

  const directoryPrefix = manifestEntry.name.slice(0, manifestEntry.name.length - 'manifest.json'.length);
  const manifest = JSON.parse(manifestEntry.data.toString('utf8').replace(/^\uFEFF/, ''));
  const filesMap = new Map();

  for (const entry of entries) {
    if (directoryPrefix && !entry.name.startsWith(directoryPrefix)) {
      continue;
    }
    const relativePath = directoryPrefix ? entry.name.slice(directoryPrefix.length) : entry.name;
    if (relativePath) {
      filesMap.set(relativePath, entry.data);
    }
  }

  return { manifest, files: filesMap };
}

/**
 * Извлекает и сохраняет иконку мода в `docs/icons/<id>.<ext>` для быстрой раздачи через GitHub Pages.
 */
function extractAndSaveIcon(modId, manifest, filesMap) {
  const rawIcon = typeof manifest.icon === 'string' ? manifest.icon.trim() : '';
  if (rawIcon.startsWith('data:image/')) {
    return { iconUrl: '', iconDataUrl: rawIcon, iconFileName: '' };
  }

  const candidatePaths = rawIcon ? [normalizeSubpath(rawIcon)] : AUTO_ICON_FILES;
  for (const candidatePath of candidatePaths) {
    if (!candidatePath || !filesMap.has(candidatePath)) {
      continue;
    }
    const extension = path.extname(candidatePath).toLowerCase();
    if (!ALLOWED_ICON_EXTENSIONS.has(extension)) {
      continue;
    }
    const iconData = filesMap.get(candidatePath);
    if (!iconData || iconData.length === 0 || iconData.length > MAX_ICON_BYTES) {
      continue;
    }
    fs.mkdirSync(ICONS_DIR, { recursive: true });
    const iconFileName = `${modId}${extension}`;
    fs.writeFileSync(path.join(ICONS_DIR, iconFileName), iconData);
    return { iconUrl: `icons/${iconFileName}`, iconDataUrl: '', iconFileName };
  }

  return { iconUrl: '', iconDataUrl: '', iconFileName: '' };
}

/**
 * Удаляет из `docs/icons/` старые файлы иконок модов, которых больше нет в итоговом каталоге.
 */
function pruneUnusedIcons(activeIconFiles) {
  if (!fs.existsSync(ICONS_DIR)) {
    return;
  }

  for (const entry of fs.readdirSync(ICONS_DIR, { withFileTypes: true })) {
    if (!entry.isFile()) {
      continue;
    }
    if (!activeIconFiles.has(entry.name)) {
      fs.rmSync(path.join(ICONS_DIR, entry.name), { force: true });
    }
  }
}

async function downloadBuffer(url) {
  const response = await fetch(url, {
    headers: buildGithubHeaders('application/octet-stream'),
    redirect: 'follow',
    signal: AbortSignal.timeout(ZIP_DOWNLOAD_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} downloading ${url}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

// ============================================================================
// 4. Сборка docs/catalog.json из registry.json и banned.json
// ============================================================================

/**
 * Извлекает компактный блок переводов для карточки каталога (`name`, `description`, `relations`).
 */
function extractCatalogI18n(rawI18n) {
  if (!rawI18n || typeof rawI18n !== 'object' || Array.isArray(rawI18n)) {
    return undefined;
  }
  const result = {};
  for (const [rawLocale, rawEntry] of Object.entries(rawI18n)) {
    const locale = String(rawLocale || '').trim().toLowerCase();
    if (!LOCALE_CODE_PATTERN.test(locale) || !rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
      continue;
    }
    const cleanEntry = {};
    if (typeof rawEntry.name === 'string' && rawEntry.name.trim()) {
      cleanEntry.name = rawEntry.name.trim().slice(0, 80);
    }
    if (typeof rawEntry.description === 'string' && rawEntry.description.trim()) {
      cleanEntry.description = rawEntry.description.trim().slice(0, 320);
    }
    if (rawEntry.relations && typeof rawEntry.relations === 'object' && !Array.isArray(rawEntry.relations)) {
      const cleanRelations = {};
      for (const [relModId, relReason] of Object.entries(rawEntry.relations)) {
        const cleanModId = String(relModId || '').trim().toLowerCase();
        if (MOD_ID_PATTERN.test(cleanModId) && typeof relReason === 'string' && relReason.trim()) {
          cleanRelations[cleanModId] = relReason.trim().slice(0, 240);
        }
      }
      if (Object.keys(cleanRelations).length > 0) {
        cleanEntry.relations = cleanRelations;
      }
    }
    if (Object.keys(cleanEntry).length > 0) {
      result[locale] = cleanEntry;
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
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

  // Кэшируем ответы /releases по ключу репозитория, чтобы не дублировать запросы для монорепозиториев
  const releasesCacheByRepo = new Map();
  const activeIconFiles = new Set();
  fs.mkdirSync(ICONS_DIR, { recursive: true });
  const catalogMods = [];

  for (const registryEntry of registry.mods || []) {
    const repoSlug = String(registryEntry.repo || '').trim();
    const owner = String(registryEntry.owner || repoSlug.split('/')[0] || '').trim();
    const modIdHint = String(registryEntry.id || '').trim().toLowerCase();
    const subpath = normalizeSubpath(registryEntry.path);

    if (!repoSlug || !owner) {
      continue;
    }
    if (bannedUsers.has(owner.toLowerCase()) || bannedRepos.has(repoSlug.toLowerCase()) || revokedMods.has(modIdHint)) {
      console.log(`[catalog] Skipping banned/revoked mod: ${modIdHint || repoSlug}`);
      continue;
    }

    try {
      const repoCacheKey = repoSlug.toLowerCase();
      let releases = releasesCacheByRepo.get(repoCacheKey);
      if (!releases) {
        releases = await fetchAllReleases(repoSlug);
        releasesCacheByRepo.set(repoCacheKey, releases);
      }

      const release = selectMatchingRelease(releases, subpath ? modIdHint : '');
      if (!release) {
        console.warn(`[catalog] No matching published GitHub Release found for ${modIdHint || repoSlug}, skipping.`);
        continue;
      }

      const { downloadUrl, isAttachedAsset } = resolveReleaseZipInfo(release, repoSlug, subpath ? modIdHint : '');
      const zipBuffer = await downloadBuffer(downloadUrl);
      const sha256 = crypto.createHash('sha256').update(zipBuffer).digest('hex');

      const { manifest, files } = extractModFromZip(zipBuffer, subpath, { allowRootFallback: isAttachedAsset });
      const manifestId = String(manifest.id || modIdHint).trim().toLowerCase();
      if (!MOD_ID_PATTERN.test(manifestId) || revokedMods.has(manifestId)) {
        continue;
      }
      if (modIdHint && manifestId !== modIdHint) {
        throw new Error(`Manifest ID mismatch: expected "${modIdHint}", got "${manifestId}" in release ${release.tag_name}`);
      }

      const backendEntry = typeof manifest.entry?.backend === 'string' ? manifest.entry.backend : 'backend.mjs';
      const hasBackend = files.has(normalizeSubpath(backendEntry));
      const { iconUrl, iconDataUrl, iconFileName } = extractAndSaveIcon(manifestId, manifest, files);
      if (iconFileName) {
        activeIconFiles.add(iconFileName);
      }

      const relations = Array.isArray(manifest.relations)
        ? manifest.relations
            .filter((relation) => relation && MOD_ID_PATTERN.test(String(relation.mod || '').trim().toLowerCase()))
            .map((relation) => ({
              mod: String(relation.mod).trim().toLowerCase(),
              type: String(relation.type || 'integrates').trim().toLowerCase(),
              reason: String(relation.reason || '').trim().slice(0, 240),
            }))
        : [];

      const catalogI18n = extractCatalogI18n(manifest.i18n);

      catalogMods.push({
        id: manifestId,
        name: String(manifest.name || manifestId).trim().slice(0, 80),
        version: String(manifest.version || '1.0.0').trim().slice(0, 32),
        description: String(manifest.description || '').trim().slice(0, 320),
        author: String(manifest.author || owner).trim().slice(0, 80),
        owner,
        repo: repoSlug,
        repoUrl: `https://github.com/${repoSlug}`,
        path: subpath,
        releaseTag: String(release.tag_name || ''),
        releaseUrl: String(release.html_url || `https://github.com/${repoSlug}/releases`),
        releaseNotes: String(release.body || '').trim().slice(0, 800),
        publishedAt: String(release.published_at || release.created_at || ''),
        downloadUrl,
        sha256,
        iconUrl,
        iconDataUrl,
        iconFit: manifest.iconFit === 'contain' ? 'contain' : 'cover',
        hasBackend,
        relations,
        ...(catalogI18n ? { i18n: catalogI18n } : {}),
      });

      console.log(`[catalog] Indexed ${manifestId} v${manifest.version} (${release.tag_name}) from ${repoSlug}`);
    } catch (error) {
      console.error(`[catalog] Failed to index ${modIdHint || repoSlug}: ${error?.message || error}`);
      const fallbackEntry = previousById.get(modIdHint);
      if (fallbackEntry && !bannedUsers.has(owner.toLowerCase()) && !revokedMods.has(modIdHint)) {
        catalogMods.push(fallbackEntry);
        if (typeof fallbackEntry.iconUrl === 'string' && fallbackEntry.iconUrl.startsWith('icons/')) {
          activeIconFiles.add(path.posix.basename(fallbackEntry.iconUrl));
        }
      }
    }
  }

  pruneUnusedIcons(activeIconFiles);
  catalogMods.sort((firstMod, secondMod) => firstMod.name.localeCompare(secondMod.name));

  const outputPayload = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    mods: catalogMods,
    revokedMods: Array.from(revokedMods).sort(),
  };

  fs.mkdirSync(DOCS_DIR, { recursive: true });
  fs.writeFileSync(CATALOG_FILE, JSON.stringify(outputPayload, null, 2) + '\n', 'utf8');
  console.log(`[catalog] Wrote docs/catalog.json with ${catalogMods.length} mods.`);
}

const isMainModule = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMainModule) {
  await buildCatalog();
}
