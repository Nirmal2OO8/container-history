# Changelog

All notable changes to this project are listed here. The format loosely follows
[Keep a Changelog](https://keepachangelog.com/), and versions follow [SemVer](https://semver.org/).

## 1.1.0: Notes, backup, redesign, and reminder fixes

### Added
- Notes for each container and each tab, container name search, and date and AI filters.
- Optional AI note reminders, off by default.
- Firefox integration tests for containers, history, notes, permissions, and reminder rendering.
- Export and Import under Settings → Backup. Export saves your container history and notes to a
  local JSON file. Import merges a previously exported file back in. For each entry the newer
  `visitedAt` or `updatedAt` wins, and a container you assigned by hand is never overwritten by a
  passively recorded visit from the file. Nothing is sent anywhere; both actions run entirely
  through `browser.storage.local`.
- An optional Support button in the popup footer. It is off to the side by default, and the
  wallet addresses are blank until you add your own. `SUPPORT.md` explains how to set them up.
- Firefox Relay instructions in `PUBLISHING.md`, for masking the email on your AMO account.

### Changed
- Redesigned popup with light and dark themes, clearer settings, compact history rows, and accessible
  row actions. Fixed note saving from the extension page and keyboard navigation in the filter
  controls.
- New colour palette: a deeper navy accent, whiter matte surfaces, and red reserved for delete and
  error states. Light and dark themes are both updated. The layout is the same.
- AI note reminders now run on a visible time budget instead of a fixed 15 second timeout, so a
  slow page or a bot verification screen no longer causes a silent miss. The budget pauses while
  the tab is in the background.
- Reminder injection waits until a background AI tab becomes active, which matters for this
  extension's own "open in background tab" action. A tab closed before it activates is cleaned up
  instead of leaking memory.
- Verification screen detection recognises more Cloudflare and challenge phrases and iframe
  patterns, with new regression tests for the active tab gating.

### Compatibility
- The storage schema (`urlMap`, `meta`, `notes`) is unchanged, so earlier versions upgrade in
  place without losing recorded history. A regression test imports a full snapshot and reads it back.
  Firefox also keeps `storage.local` across updates of the same add-on ID.

### Documented
- Brave's native Containers (added in Brave 1.92) are not exposed to extensions, so genuine
  Brave container support cannot be built yet. The README explains why and links the upstream
  issue, brave/brave-browser#60927.

## 1.0.0: First public release
- Records the container each visited URL was opened in, and reopens it correctly.
- Browse, search, and filter your full history by container. Sort by recency, visit count, or
  domain.
- "Open in Original Container" entry in the right click menu.
- Keyboard shortcut (`Ctrl+Shift+H`, or `MacCtrl+Shift+H` on macOS), keyboard navigation, and row
  actions: open in a different container, set a remembered container, forget a record, delete
  from history.
- All data stays local in `browser.storage.local`. The extension makes no network requests.
