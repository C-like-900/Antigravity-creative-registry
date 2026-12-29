// ============================================================================
// Обработчик модерации каталога по меткам Issue (`ban` / `remove`)
// Выполняется только когда метку поставил владелец репозитория каталога.
// - `ban`: вносит автора в banned.json, удаляет ВСЕ его моды из registry.json
//          и добавляет их в revokedMods.
// - `remove`: удаляет конкретный мод (с учётом подпапки монорепозитория, если
//             она указана в Issue) из registry.json без бана автора.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeSubpath } from './build-catalog.mjs';
import { parseIssueField } from './handle-submission.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(SCRIPT_DIR, '..');
const DEFAULT_REGISTRY_FILE = path.join(ROOT_DIR, 'registry.json');
const DEFAULT_BANNED_FILE = path.join(ROOT_DIR, 'banned.json');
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
 * Выполняет действие модерации (`ban` или `remove`) над переданными путями `registry.json` и `banned.json`.
 */
export function applyModerationAction({
  labelName,
  issueAuthor,
  issueBody,
  repoOwner,
  registryFile = DEFAULT_REGISTRY_FILE,
  bannedFile = DEFAULT_BANNED_FILE,
}) {
  const cleanLabel = String(labelName || '').trim().toLowerCase();
  const cleanIssueAuthor = String(issueAuthor || '').trim();
  const cleanRepoOwner = String(repoOwner || '').trim();
  const rawBody = String(issueBody || '');

  const registry = JSON.parse(fs.readFileSync(registryFile, 'utf8'));
  const banned = fs.existsSync(bannedFile)
    ? JSON.parse(fs.readFileSync(bannedFile, 'utf8'))
    : { users: [], repos: [], revokedMods: [] };

  const rawRepoInput = parseIssueField(rawBody, 'репозитор') || rawBody;
  const repoMatch = rawRepoInput.match(GITHUB_URL_PATTERN);
  const targetOwner = repoMatch ? repoMatch[1] : cleanIssueAuthor;
  const targetRepo = repoMatch ? `${repoMatch[1]}/${repoMatch[2].replace(/\.git$/i, '')}` : '';
  const targetSubpath = normalizeSubpath(parseIssueField(rawBody, 'папк'));

  if (cleanLabel === 'ban') {
    if (!targetOwner || targetOwner.toLowerCase() === cleanRepoOwner.toLowerCase()) {
      return {
        changed: false,
        comment: '⚠️ Нельзя забанить владельца репозитория каталога.',
      };
    }

    const usersSet = new Set((banned.users || []).map((user) => String(user).toLowerCase()));
    usersSet.add(targetOwner.toLowerCase());
    if (cleanIssueAuthor && cleanIssueAuthor.toLowerCase() !== cleanRepoOwner.toLowerCase()) {
      usersSet.add(cleanIssueAuthor.toLowerCase());
    }
    banned.users = Array.from(usersSet).sort();

    if (targetRepo) {
      const reposSet = new Set((banned.repos || []).map((repo) => String(repo).toLowerCase()));
      reposSet.add(targetRepo.toLowerCase());
      banned.repos = Array.from(reposSet).sort();
    }

    const removedIds = [];
    registry.mods = (registry.mods || []).filter((item) => {
      const isAuthorMatch = String(item.owner || '').toLowerCase() === targetOwner.toLowerCase();
      const isRepoMatch = Boolean(targetRepo) && String(item.repo || '').toLowerCase() === targetRepo.toLowerCase();
      if (isAuthorMatch || isRepoMatch) {
        removedIds.push(item.id);
        return false;
      }
      return true;
    });

    const revokedSet = new Set((banned.revokedMods || []).map((modId) => String(modId).toLowerCase()));
    for (const removedId of removedIds) {
      revokedSet.add(removedId);
    }
    banned.revokedMods = Array.from(revokedSet).sort();

    fs.writeFileSync(bannedFile, JSON.stringify(banned, null, 2) + '\n', 'utf8');
    fs.writeFileSync(registryFile, JSON.stringify(registry, null, 2) + '\n', 'utf8');

    const suffix = removedIds.length > 0 ? ` (${removedIds.join(', ')})` : '';
    return {
      changed: true,
      removedIds,
      comment: `🚫 Пользователь \`@${targetOwner}\` добавлен в \`banned.json\`. Удалено модов из каталога: ${removedIds.length}${suffix}.`,
    };
  }

  if (cleanLabel === 'remove' && targetRepo) {
    const removedIds = [];
    registry.mods = (registry.mods || []).filter((item) => {
      const isRepoMatch = String(item.repo || '').toLowerCase() === targetRepo.toLowerCase();
      if (!isRepoMatch) {
        return true;
      }
      // Для монорепозитория удаляем только мод из указанной подпапки, не затрагивая соседние моды
      if (targetSubpath && normalizeSubpath(item.path) !== targetSubpath) {
        return true;
      }
      removedIds.push(item.id);
      return false;
    });

    fs.writeFileSync(registryFile, JSON.stringify(registry, null, 2) + '\n', 'utf8');
    const targetScope = targetSubpath ? `${targetRepo} (${targetSubpath})` : targetRepo;
    return {
      changed: removedIds.length > 0,
      removedIds,
      comment:
        removedIds.length > 0
          ? `🗑️ Удалены моды из каталога: ${removedIds.join(', ')}.`
          : `ℹ️ Моды для \`${targetScope}\` не найдены в \`registry.json\`.`,
    };
  }

  return { changed: false, removedIds: [], comment: '' };
}

function main() {
  const result = applyModerationAction({
    labelName: process.env.LABEL_NAME,
    issueAuthor: process.env.ISSUE_AUTHOR,
    issueBody: process.env.ISSUE_BODY,
    repoOwner: process.env.REPO_OWNER,
  });

  writeGithubOutput('changed', result.changed ? 'true' : 'false');
  if (result.comment) {
    writeGithubOutput('comment', result.comment);
  }
}

const isMainModule = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMainModule) {
  main();
}
