# Antigravity Creative — Registry (Каталог модов)

Бесплатный, полностью автоматический реестр модов для **Antigravity Creative**, работающий на **GitHub Pages + GitHub Actions** без отдельного сервера.

- **Каталог для клиента:** `https://c-like-900.github.io/Antigravity-creative-registry/catalog.json`
- **Форма публикации мода:** `https://github.com/C-like-900/Antigravity-creative-registry/issues/new?template=submit-mod.yml`

---

## Первичная настройка за 3 шага

1. Создайте публичный репозиторий `C-like-900/Antigravity-creative-registry` и запушьте в ветку `main` содержимое этой папки (`registry-template/`).
2. Откройте **Settings → Pages** в репозитории:
   - **Source:** `Deploy from a branch`
   - **Branch:** `main`, папка **`/docs`** → нажмите **Save**.
3. Откройте **Settings → Actions → General → Workflow permissions**:
   - Выберите **Read and write permissions** → нажмите **Save**.

Готово! Через ~1 минуту откроется `https://c-like-900.github.io/Antigravity-creative-registry/catalog.json`, и кнопка **«+ Добавить мод»** внутри Antigravity Creative начнёт показывать все опубликованные моды.

---

## Как авторы публикуют и обновляют моды

1. Автор создаёт публичный GitHub-репозиторий с модом (в корне `manifest.json` **или** монорепозиторий с папками `mods/<mod-id>/manifest.json`).
2. Автор публикует стабильный **GitHub Release** (с прикреплённым `.zip` архивом мода — можно автоматизировать файлом [`author-templates/release-mods.yml`](author-templates/release-mods.yml)).
3. Внутри Antigravity Creative автор нажимает **«Опубликовать свой мод»** (или открывает Issue по шаблону `submit-mod.yml`) и вставляет ссылку на свой репозиторий.
4. Бот автоматически проверяет:
   - автор не в `banned.json`;
   - автор заявки совпадает с владельцем репозитория (чужой мод подать или перезаписать невозможно);
   - в репозитории есть опубликованный GitHub Release;
   - `manifest.json` валиден, `id` не занят другим автором, а все `.js`/`.mjs` файлы проходят `node --check`.
5. Бот добавляет запись в `registry.json`, пересобирает `docs/catalog.json` и закрывает Issue со статусом.
6. Дальнейшие обновления подтягиваются автоматически каждые 30 минут (или вручную через вкладку **Actions → Build Mod Catalog → Run workflow**), как только автор выпускает новый **GitHub Release**.

---

## Модерация (только для владельца реестра)

- **Удалить конкретный мод:** поставьте на его Issue метку **`remove`** (или удалите запись из `registry.json`).
- **Забанить автора и отозвать все его моды:** поставьте на Issue метку **`ban`** (или добавьте логин в `banned.json` → `users` и ID модов в `revokedMods`).
  - Автообновления отозванных модов сразу прекращаются, а в UI пользователей появляется предупреждение.

---

## Авторелиз для монорепозитория модов (например `Antigravity-creative-mods`)

Скопируйте [`author-templates/release-mods.yml`](author-templates/release-mods.yml) в `.github/workflows/release-mods.yml` своего репозитория с модами:
- каждый раз, когда вы поднимаете `"version"` в `mods/<mod-id>/manifest.json` и делаете `git push`, GitHub Actions сам упакует папку мода в `<mod-id>-<version>.zip` и опубликует GitHub Release с тегом `<mod-id>-v<version>`.
