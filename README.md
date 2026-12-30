**Русский** | [English](./README.en.md)

# Antigravity Creative — Каталог модов

Официальный открытый каталог модов для **[Antigravity Creative](https://github.com/C-like-900/Antigravity-creative)**.

Этот репозиторий автоматически собирает список доступных модов из стабильных GitHub Releases и публикует его для встроенного каталога в приложении.

- **Индекс каталога (JSON):** `https://c-like-900.github.io/Antigravity-creative-registry/catalog.json`
- **Добавить свой мод:** [Открыть форму заявки](https://github.com/C-like-900/Antigravity-creative-registry/issues/new?template=submit-mod.yml)
- **Официальная коллекция модов (со скриншотами):** [Antigravity-creative-mods](https://github.com/C-like-900/Antigravity-creative-mods)

---

## Как опубликовать свой мод

Публикация полностью автоматическая и занимает около минуты:

1. Выложите мод в публичный GitHub-репозиторий (один мод в корне с `manifest.json`, либо несколько модов в подпапках `mods/<mod-id>/`). Руководство по структуре мода см. в [SDK.md](https://github.com/C-like-900/Antigravity-creative/blob/main/SDK.md).
2. Опубликуйте стабильный **GitHub Release** (не Draft и не Pre-release) с `.zip`-архивом мода.
   - Чтобы не собирать `.zip` вручную, можно скопировать готовый workflow [`author-templates/release-mods.yml`](./author-templates/release-mods.yml) в `.github/workflows/release-mods.yml` вашего репозитория — после этого каждый push с новой версией в `manifest.json` будет сам собирать и выпускать релиз.
3. Откройте [форму публикации](https://github.com/C-like-900/Antigravity-creative-registry/issues/new?template=submit-mod.yml) (или нажмите **«Опубликовать свой мод»** в каталоге внутри Antigravity Creative) и укажите ссылку на свой репозиторий.
4. Автоматическая проверка убедится, что:
   - заявку подал владелец репозитория;
   - в репозитории есть опубликованный GitHub Release с валидным `manifest.json`;
   - выбранный `id` мода свободен, а все JS-файлы без синтаксических ошибок.
5. Через ~1 минуту мод появится в каталоге у всех пользователей.

## Как выходят обновления

После добавления мода ничего повторно отправлять не нужно: каталог сам проверяет новые **GitHub Releases** каждые 30 минут, пересчитывает `SHA-256` и доставляет обновления пользователям с включённым автообновлением.
