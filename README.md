# Container History

[![CI](https://github.com/Nirmal2OO8/container-history/actions/workflows/ci.yml/badge.svg)](https://github.com/Nirmal2OO8/container-history/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/Nirmal2OO8/container-history?label=release)](https://github.com/Nirmal2OO8/container-history/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Firefox 140+](https://img.shields.io/badge/Firefox-140%2B-orange?logo=firefox-browser&logoColor=white)](#requirements)
[![Mozilla Add-on](https://img.shields.io/amo/v/container-history?label=Firefox%20Add-on)](https://addons.mozilla.org/firefox/addon/container-history/)
[![Users](https://img.shields.io/amo/users/container-history)](https://addons.mozilla.org/firefox/addon/container-history/)

A Firefox extension that remembers which [Multi-Account Container](https://addons.mozilla.org/firefox/addon/multi-account-containers/) each URL was visited in. You can browse, search, and filter your history by container, so you always know which identity a page belongs to.

[<img src="assets/get-the-addon.svg" alt="Get Container History for Firefox" height="60">](https://addons.mozilla.org/firefox/addon/container-history/)

Created by [Nirmal2OO8](https://github.com/Nirmal2OO8). This repository is the user guide and the source of updates.

## Screenshots

<p align="center">

  <img src="1.jpg" alt="Container History screenshot 1" width="32%">

  <img src="2.jpg" alt="Container History screenshot 2" width="32%">

</p>

## Features

- Records the container (cookie store) each visited URL was opened in.
- Searches history by title, URL, or container name. Filters by container, date, and AI service. Filters apply to loaded results.
- Sorts by most recent, most visited, or domain A to Z.
- Opens a compact popup that follows your system light or dark theme, with a visible actions menu on every row.
- Saves local notes for a container or for a single open tab. A tab note stays in Notes after the tab closes.
- Exports your container history and notes to a JSON file, and imports one back in. Import merges instead of replacing, so you can restore after a reinstall or move to another profile.
- Reopens any history entry in its original container with one click.
- Opens the popup with `Ctrl+Shift+H` (`MacCtrl+Shift+H` on macOS).
- Adds an "Open in Original Container" entry to the right click menu.
- Keeps all data on your machine. See [PRIVACY.md](PRIVACY.md).

## Installation

### From addons.mozilla.org (recommended)

Install it from the [Firefox Add-ons listing](https://addons.mozilla.org/firefox/addon/container-history/). Firefox updates it automatically.

### From a GitHub release

Download the signed `.xpi` from the [latest release](https://github.com/Nirmal2OO8/container-history/releases/latest) and open it in Firefox. Firefox asks you to confirm, then installs it. Releases installed this way do not update themselves, so check the releases page for newer versions.

### Temporary install for development

1. Open `about:debugging#/runtime/this-firefox` in Firefox.
2. Click **Load Temporary Add-on…**.
3. Select `manifest.json` from this repository.

Firefox unloads the extension when it restarts. For a permanent install without AMO review, see [PUBLISHING.md](PUBLISHING.md).

## Requirements

- Firefox 140.0 or later. The `strict_min_version` in `manifest.json` sets this, because AMO now requires the `data_collection_permissions` manifest key.
- The [Multi-Account Containers](https://addons.mozilla.org/firefox/addon/multi-account-containers/) add-on is recommended but not required. It is the easiest way to create named containers.

## Permissions

| Permission | Why it is needed |
|---|---|
| `history` | Read and query your browsing history to build the container map |
| `tabs` | Reopen URLs in the correct container tab |
| `contextualIdentities` | Read container names, colors, and icons |
| `cookies` | Find which cookie store (container) a page belongs to |
| `storage` | Keep URL associations, notes, and reminder settings in your Firefox profile |
| `contextMenus` | Add the right click "Open in Original Container" entry |
| `sessions` | Tie a note to a particular tab across session restore |

The optional AI note reminders ask for access to six AI sites only when you turn them on. See [Optional AI note reminders](#optional-ai-note-reminders).

## Using notes

On a regular web page, **Notes** selects **This tab** in the current window. Choose **Save note** or press Ctrl+Enter (Cmd+Enter on macOS). A saved tab note stays available after the tab closes. To remove one, choose **Delete**, then **Confirm delete**. Unsaved drafts survive closing the popup, but they expire when the extension reloads or Firefox restarts.

A named container also has a shared note. Open it from the tab selector, or from **⋯ → Container notes** on a named history row. Notes saved earlier under Default remain available as **Previous default note**. Private tabs are excluded. Notes are local and unencrypted.

**Has notes** checks the saved page address and its recorded container, plus any note shared by that container. Firefox groups history by URL, so the extension remembers the most recent container it saw for each address unless you set one yourself. It ignores fragments and keeps query strings. **No container** filters regular visits. Pages with no record stay in **All history** without a badge. **Tutorial** opens a short walkthrough on demand.

## Optional AI note reminders

Open **Settings** in the popup and find **AI note reminders**. They are off by default. Turning them on requests access to the supported AI sites: Claude, ChatGPT, Gemini, Perplexity, and Copilot.

After a page finishes loading, the extension looks for a visible chat box and skips pages that look like verification screens. Site layouts change, so this check is best effort. You can dismiss a reminder, save a note to the current tab, or turn the feature off from the reminder or from Settings.

Turning reminders off stops the prompts but does not revoke the site access. Revoke that in Firefox's add-on settings. Existing notes are kept. The reminder reads visible page content locally to detect verification screens. It never saves or sends chat content.

## Backup

Settings → Backup has **Export** and **Import**. Export writes your container history and notes to a local JSON file. Import merges a file back in: the newer entry wins, and a container you set by hand is never overwritten by a passively recorded visit. An export made by a newer version of the extension is refused with a clear message.

## Development

There is no build step. This is a plain Manifest V2 extension made of `background.js` and `popup.html`, `popup.js`, and `popup.css`.

```bash
# Lint against Firefox's add-on policies before every submission
npx web-ext lint

# Run in a disposable Firefox profile with live reload
npx web-ext run
```

Run the unit tests with:

```bash
node --test tests/background.js tests/popup.cjs tests/export.cjs
```

These use simulated Firefox APIs and a small in memory DOM. For a rendered popup check with Playwright and Chromium, run `node tests/smoke.js`. If Chromium is not available, `node tests/jsdom-smoke.cjs` runs the same check against the real `popup.html` and `popup.js` using `jsdom`. Run `npm install --no-save jsdom` first.

The Firefox integration tests need `selenium-webdriver`, a Firefox binary, geckodriver, and a ZIP of the extension. They run in an isolated profile against a local test page. In PowerShell:

```powershell
npm install --no-save selenium-webdriver
$env:FIREFOX_BINARY = Read-Host "Firefox executable path"
$env:GECKODRIVER_BINARY = Read-Host "Geckodriver executable path"
$env:EXTENSION_ZIP = Read-Host "Extension ZIP path"
node tests/firefox-integration.cjs
node tests/firefox-toolbar.cjs
```

The toolbar test pins the extension in a disposable profile and opens the toolbar over regular and named tabs that visit the same local URL. Set `DARK_MODE=1` for the dark theme. For an upgrade check, set `PREVIOUS_ZIP` to a packaged build from an earlier [release](https://github.com/Nirmal2OO8/container-history/releases), with its manifest at the ZIP root.

## Project structure

```
manifest.json       Extension manifest (MV2, Gecko only)
background.js       Persistent background script that records URL to container mappings
popup.html/js/css   Toolbar popup: search, filter, sort, reopen, notes, backup
reminder.js         Optional AI note reminder, injected only on sites you approve
icons/              Toolbar and store icons (16, 32, 48, 96, 128 px)
1.jpg 2.jpg 3.jpg   Screenshots shown at the top of this README
assets/             Install button image
screenshots/        Older screenshots, not shown in the README
store-listing/      Draft text for the AMO listing
tests/              Unit, smoke, and Firefox integration tests
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Versioning

Releases follow [semantic versioning](https://semver.org/): `MAJOR.MINOR.PATCH`.

- **MAJOR** is a breaking change, such as an incompatible data format.
- **MINOR** is a new feature that breaks nothing.
- **PATCH** is a bug fix with no new feature.

Change the version in `manifest.json` only when you cut a release, not on every commit. AMO requires every upload to carry a higher version than the last, so a version bumped and then forgotten blocks the next real release until you pass it.

## Publishing

[PUBLISHING.md](PUBLISHING.md) covers the full release process for AMO and GitHub, including the badges and install buttons.

## Browser compatibility

This extension targets Firefox. It ships as Manifest V2 with `browser_specific_settings.gecko`, and Chromium based browsers, Brave included, will not load it.

Brave 1.92 (July 2026) added native Containers, but Brave does not expose container identity to extensions. `chrome.tabs` has no container field, and `chrome.cookies.getAllCookieStores()` reports a single store even with container tabs open. The upstream request, [brave/brave-browser#60927](https://github.com/brave/brave-browser/issues/60927), was still open when this was written. Until Brave ships an API, no extension can tell which Brave container a tab belongs to or reopen a URL in a specific one.

Two things would be needed for Brave:

1. A separate Manifest V3 build with a service worker background and `chrome.*` APIs. It would also need `chrome.storage.session` in place of `browser.sessions.getTabValue` and `setTabValue`. That build would bring history browsing, search, filtering, notes, and AI reminders to Brave, Chrome, and Edge.
2. A container API from Brave. This project cannot add that itself. Until it exists, a Brave build could only treat every tab as one untracked group, which is not the feature people want.

A Manifest V3 port is a real project and not a quick change, so it is planned as separate work. Faking container tracking with extension storage would mislead users, so it is not included.

## Support the developer

The popup footer has an optional **Support** button, placed off to the side on purpose. The extension does not nag about it. See [SUPPORT.md](SUPPORT.md) to set up a donation address.

## License

[MIT](LICENSE)
