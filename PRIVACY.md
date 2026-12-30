# Privacy Policy

**Container History** does not collect, transmit, or sell any data to the developer, Mozilla, or any third party.

## What the extension stores

To do its job, the extension reads data Firefox already has and keeps a local record of it:

- The URL, container (cookie store) name, color, and icon, and the visit time for pages you browse. It gets these through the `history` and `contextualIdentities` permissions.
- Notes you write, including the selected container or tab title and URL. The extension does not encrypt notes. Private tabs are excluded.
- All of this is written to `browser.storage.local` (the `storage` permission), a local database that Firefox manages for each profile.

The optional AI reminder is off by default. If you turn it on, it requests access to the supported AI sites and checks page elements and visible text locally, looking for a chat box and for verification screens. It does not store or send page or chat content.

## Backup files

Export writes your container history and notes to a JSON file on your own computer. Import reads a file you pick. Neither action touches the network. The exported file is plain text and unencrypted, so keep it somewhere you trust.

## What it does not do

- It makes no network requests. There is no analytics, telemetry, or remote server.
- Nothing is synced, uploaded, or shared with the developer or any third party.
- No data leaves your device.

## Data retention and removal

- To remove a saved note, choose **Delete**, then **Confirm delete**, in Notes. Drafts stay in memory until you save or discard them, or until the extension session ends.
- Removing history clears the matching URL records. Saved notes are separate and may keep the page address and title until you delete the note.
- The stored map holds at most 10,000 entries. When it is full, the oldest automatically recorded entries go first.
- Uninstalling the extension removes its local storage.
- You can also clear the data yourself at any time. Open `about:addons`, choose Container History, and use "Clear Data". Clearing your Firefox profile's extension storage has the same effect.

## Permissions summary

The [README](README.md#permissions) lists each requested permission and the reason for it.

## Contact

Questions about this policy: open an issue at https://github.com/Nirmal2OO8/container-history/issues.
