// ============================================================================
// Обработчик модерации каталога по меткам Issue (`ban` / `remove`)
// Выполняется только когда метку поставил владелец репозитория каталога.
// - `ban`: вносит автора в banned.json, удаляет ВСЕ его моды из registry.json
//          и добавляет их в revokedMods.
// - `remove`: удаляет конкретный мод из registry.json без бана автора.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(SCRIPT_DIR, '..');
const REGISTRY_FILE = path.join(ROOT_DIR, 'registry.json');
const BANNED_FILE = path.join(ROOT_DIR, 'banned.json');
const GITHUB_URL_RE = /https?:\/\/(?:www\.)?github\.com\/([a-z0-9_.-]+)\/([a-z0-9_.-]+)/i;

function writeGithubOutput(key, value) {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (!outputPath) {
    return;
  }
  const delimiter = `EOF_${Date.now()}_${Math.random().toString(16).slice(2)}`;
  fs.appendFileSync(outputPath, `${key}<<${delimiter}\n${value}\n${delimiter}\n`, 'utf8');
}

function main() {
  const labelName = String(process.env.LABEL_NAME || '').trim().toLowerCase();
  const issueAuthor = String(process.env.ISSUE_AUTHOR || '').trim();
  const issueBody = String(process.env.ISSUE_BODY || '');
  const repoOwner = String(process.env.REPO_OWNER || '').trim();

  const registry = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8'));
  const banned = fs.existsSync(BANNED_FILE)
    ? JSON.parse(fs.readFileSync(BANNED_FILE, 'utf8'))
    : { users: [], repos: [], revokedMods: [] };

  const repoMatch = issueBody.match(GITHUB_URL_RE);
  const targetOwner = repoMatch ? repoMatch[1] : issueAuthor;
  const targetRepo = repoMatch ? `${repoMatch[1]}/${repoMatch[2].replace(/\.git$/i, '')}` : '';

  if (labelName === 'ban') {
    if (!targetOwner || targetOwner.toLowerCase() === repoOwner.toLowerCase()) {
      writeGithubOutput('changed', 'false');
      writeGithubOutput('comment', '⚠️ Нельзя забанить владельца репозитория каталога.');
      return;
    }

    const usersSet = new Set((banned.users || []).map((user) => String(user).toLowerCase()));
    usersSet.add(targetOwner.toLowerCase());
    if (issueAuthor && issueAuthor.toLowerCase() !== repoOwner.toLowerCase()) {
      usersSet.add(issueAuthor.toLowerCase());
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
      const isRepoMatch = targetRepo && String(item.repo || '').toLowerCase() === targetRepo.toLowerCase();
      if (isAuthorMatch || isRepoMatch) {
        removedIds.push(item.id);
        return false;
      }
      return true;
    });

    const revokedSet = new Set((banned.revokedMods || []).map((id) => String(id).toLowerCase()));
    for (const removedId of removedIds) {
      revokedSet.add(removedId);
    }
    banned.revokedMods = Array.from(revokedSet).sort();

    fs.writeFileSync(BANNED_FILE, JSON.stringify(banned, null, 2) + '\n', 'utf8');
    fs.writeFileSync(REGISTRY_FILE, JSON.stringify(registry, null, 2) + '\n', 'utf8');

    writeGithubOutput('changed', 'true');
    writeGithubOutput(
      'comment',
      `🚫 Пользователь \`@${targetOwner}\` добавлен в \`banned.json\`. Удалено модов из каталога: ${removedIds.length}${removedIds.length ? ` (${removedIds.join(', ')})` : ''}.`
    );
    return;
  }

  if (labelName === 'remove' && targetRepo) {
    const removedIds = [];
    registry.mods = (registry.mods || []).filter((item) => {
      if (String(item.repo || '').toLowerCase() === targetRepo.toLowerCase()) {
        removedIds.push(item.id);
        return false;
      }
      return true;
    });

    fs.writeFileSync(REGISTRY_FILE, JSON.stringify(registry, null, 2) + '\n', 'utf8');
    writeGithubOutput('changed', removedIds.length > 0 ? 'true' : 'false');
    writeGithubOutput(
      'comment',
      removedIds.length > 0
        ? `🗑️ Удалены моды из каталога: ${removedIds.join(', ')}.`
        : `ℹ️ Моды из репозитория \`${targetRepo}\` не найдены в \`registry.json\`.`
    );
  }
}

main();
