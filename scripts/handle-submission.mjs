// ============================================================================
// Обработчик автоматической публикации модов через GitHub Issue Form
// Проверяет бан-лист, совпадение автора Issue с владельцем репозитория,
// наличие опубликованного GitHub Release (.zip), валидность manifest.json,
// свободный ID мода и синтаксис всех .js/.mjs файлов через `node --check`.
// ============================================================================

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  extractModFromZip,
  fetchAllReleases,
  normalizeSubpath,
  resolveReleaseZipInfo,
  selectMatchingRelease,
} from './build-catalog.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(SCRIPT_DIR, '..');
const REGISTRY_FILE = path.join(ROOT_DIR, 'registry.json');
const BANNED_FILE = path.join(ROOT_DIR, 'banned.json');

const MOD_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const GITHUB_URL_PATTERN = /https?:\/\/(?:www\.)?github\.com\/([a-z0-9_.-]+)\/([a-z0-9_.-]+)/i;

function writeGithubOutput(key, value) {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (!outputPath) {
    return;
  }
  const delimiter = `EOF_${Date.now()}_${Math.random().toString(16).slice(2)}`;
  fs.appendFileSync(outputPath, `${key}<<${delimiter}\n${value}\n${delimiter}\n`, 'utf8');
}

/**
 * Извлекает значение поля из тела GitHub Issue Form (формат `### Заголовок\n\nЗначение`).
 */
export function parseIssueField(issueBody, headingKeyword) {
  const sections = String(issueBody || '').split(/^###\s+/m);
  for (const section of sections) {
    const lines = section.split(/\r?\n/);
    const heading = String(lines[0] || '').trim().toLowerCase();
    if (!heading.includes(headingKeyword.toLowerCase())) {
      continue;
    }
    const value = lines.slice(1).join('\n').trim();
    if (!value || value === '_No response_') {
      return '';
    }
    return value;
  }
  return '';
}

function failSubmission(reasonMessage) {
  console.error(`[submit-mod] Rejected: ${reasonMessage}`);
  writeGithubOutput('ok', 'false');
  writeGithubOutput('comment', `❌ Заявка отклонена:\n\n${reasonMessage}`);
  process.exit(0);
}

function verifyJsSyntax(filesMap, modId) {
  const jsEntries = Array.from(filesMap.entries()).filter(([relativePath]) => /\.(?:mjs|js)$/i.test(relativePath));
  if (jsEntries.length === 0) {
    return;
  }
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), `ag-reg-check-${modId}-`));
  try {
    for (const [relativePath, fileData] of filesMap.entries()) {
      const targetPath = path.resolve(tempDir, relativePath);
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, fileData);
    }
    for (const [relativePath] of jsEntries) {
      const syntaxCheck = spawnSync(process.execPath, ['--check', path.resolve(tempDir, relativePath)], {
        encoding: 'utf8',
      });
      if (syntaxCheck.status !== 0) {
        const stderrExcerpt = String(syntaxCheck.stderr || '').trim().slice(0, 400);
        throw new Error(`Синтаксическая ошибка в \`${relativePath}\`:\n\`\`\`\n${stderrExcerpt}\n\`\`\``);
      }
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

async function main() {
  const issueAuthor = String(process.env.ISSUE_AUTHOR || '').trim();
  const repoOwner = String(process.env.REPO_OWNER || '').trim();
  const issueBody = String(process.env.ISSUE_BODY || '');
  const githubToken = String(process.env.GITHUB_TOKEN || '').trim();

  if (!issueAuthor) {
    failSubmission('Не удалось определить автора заявки GitHub.');
  }

  const banned = fs.existsSync(BANNED_FILE)
    ? JSON.parse(fs.readFileSync(BANNED_FILE, 'utf8'))
    : { users: [], repos: [], revokedMods: [] };
  const bannedUsers = new Set((banned.users || []).map((user) => String(user).trim().toLowerCase()));
  const bannedRepos = new Set((banned.repos || []).map((repo) => String(repo).trim().toLowerCase()));
  const revokedMods = new Set((banned.revokedMods || []).map((modId) => String(modId).trim().toLowerCase()));

  if (bannedUsers.has(issueAuthor.toLowerCase())) {
    failSubmission(`Пользователь \`@${issueAuthor}\` находится в бан-листе этого каталога.`);
  }

  const rawRepoInput = parseIssueField(issueBody, 'репозитор') || issueBody;
  const repoMatch = rawRepoInput.match(GITHUB_URL_PATTERN);
  if (!repoMatch) {
    failSubmission('Не найдена корректная ссылка на GitHub-репозиторий вида `https://github.com/owner/repo`.');
  }

  const targetOwner = repoMatch[1];
  const targetRepoName = repoMatch[2].replace(/\.git$/i, '');
  const targetRepo = `${targetOwner}/${targetRepoName}`;
  const subpath = normalizeSubpath(parseIssueField(issueBody, 'папк'));

  if (bannedRepos.has(targetRepo.toLowerCase()) || bannedUsers.has(targetOwner.toLowerCase())) {
    failSubmission(`Репозиторий \`${targetRepo}\` заблокирован в этом каталоге.`);
  }

  // Главное правило защиты чужих модов: подать репозиторий может только его владелец (или сам владелец каталога)
  const isSelfRepo = issueAuthor.toLowerCase() === targetOwner.toLowerCase();
  const isRegistryOwner = Boolean(repoOwner && issueAuthor.toLowerCase() === repoOwner.toLowerCase());
  if (!isSelfRepo && !isRegistryOwner) {
    failSubmission(
      `Заявку на репозиторий \`${targetRepo}\` может отправить только его владелец \`@${targetOwner}\` (вы вошли как \`@${issueAuthor}\`).`,
    );
  }

  let releases;
  try {
    releases = await fetchAllReleases(targetRepo, githubToken);
  } catch (error) {
    failSubmission(
      `Не удалось прочитать релизы репозитория \`${targetRepo}\` (${error?.message || error}). Проверьте, что репозиторий публичный.`,
    );
  }

  const modHint = subpath ? path.posix.basename(subpath) : '';
  const selectedRelease = selectMatchingRelease(releases, modHint);
  if (!selectedRelease) {
    const releaseHint = modHint
      ? `для мода \`${modHint}\` (ожидается тег \`${modHint}-v<версия>\` или общий стабильный релиз)`
      : '(вкладка **Releases → Draft a new release → Publish release**)';
    failSubmission(
      `В репозитории \`${targetRepo}\` не найдено подходящего опубликованного **GitHub Release** ${releaseHint}.\n\nОпубликуйте стабильный релиз и отправьте заявку снова.`,
    );
  }

  const { downloadUrl, isAttachedAsset } = resolveReleaseZipInfo(selectedRelease, targetRepo, modHint);
  const downloadHeaders = {
    Accept: 'application/octet-stream',
    'User-Agent': 'Antigravity-Creative-Registry-Bot/1.0',
    ...(githubToken ? { Authorization: `Bearer ${githubToken}` } : {}),
  };

  const zipResponse = await fetch(downloadUrl, { headers: downloadHeaders, redirect: 'follow' });
  if (!zipResponse.ok) {
    failSubmission(`Не удалось скачать .zip архив релиза \`${selectedRelease.tag_name}\` (HTTP ${zipResponse.status}).`);
  }
  const zipBuffer = Buffer.from(await zipResponse.arrayBuffer());

  let extracted;
  try {
    extracted = extractModFromZip(zipBuffer, subpath, { allowRootFallback: isAttachedAsset });
  } catch (error) {
    failSubmission(`Не удалось распаковать мод из релиза \`${selectedRelease.tag_name}\`: ${error?.message || error}`);
  }

  const { manifest, files } = extracted;
  const modId = String(manifest.id || '').trim().toLowerCase();
  if (!MOD_ID_PATTERN.test(modId)) {
    failSubmission(
      `Некорректный \`id\` в \`manifest.json\`: "${modId}". Используйте латиницу в нижнем регистре, цифры, \`-\`, \`_\`.`,
    );
  }
  if (revokedMods.has(modId)) {
    failSubmission(`ID мода \`${modId}\` находится в списке отозванных/заблокированных.`);
  }

  try {
    verifyJsSyntax(files, modId);
  } catch (error) {
    failSubmission(error?.message || String(error));
  }

  const registry = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8'));
  const modsList = Array.isArray(registry.mods) ? registry.mods : [];
  const existingIndex = modsList.findIndex((item) => String(item.id).toLowerCase() === modId);

  if (existingIndex >= 0) {
    const existingOwner = String(modsList[existingIndex].owner || '').toLowerCase();
    if (existingOwner && existingOwner !== targetOwner.toLowerCase() && !isRegistryOwner) {
      failSubmission(
        `Мод с ID \`${modId}\` уже зарегистрирован другим автором (\`@${existingOwner}\`). Выберите другой \`id\`.`,
      );
    }
    modsList[existingIndex] = {
      id: modId,
      repo: targetRepo,
      owner: targetOwner,
      path: subpath,
      addedAt: modsList[existingIndex].addedAt || new Date().toISOString(),
    };
  } else {
    modsList.push({
      id: modId,
      repo: targetRepo,
      owner: targetOwner,
      path: subpath,
      addedAt: new Date().toISOString(),
    });
  }

  registry.mods = modsList;
  fs.writeFileSync(REGISTRY_FILE, JSON.stringify(registry, null, 2) + '\n', 'utf8');

  writeGithubOutput('ok', 'true');
  writeGithubOutput('mod_id', modId);
  writeGithubOutput(
    'comment',
    `✅ Мод **${manifest.name || modId}** (\`${modId}\` v${manifest.version || '1.0.0'}, релиз \`${selectedRelease.tag_name}\`) успешно добавлен в каталог!\n\nЧерез ~1 минуту он появится в **Antigravity Creative → Добавить мод**. Дальнейшие обновления будут подтягиваться автоматически при публикации новых **GitHub Releases** в \`${targetRepo}\`.`,
  );
}

const isMainModule = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMainModule) {
  main().catch((error) => {
    failSubmission(`Внутренняя ошибка проверки: ${error?.message || error}`);
  });
}
