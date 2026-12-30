# Publishing checklist

This file covers the full release: GitHub first, then AMO, then the badges and install buttons that link people to both.

## 0. Prerequisites (one time)

1. Install Node.js. You need it for `web-ext`.
2. Use `npx web-ext` as shown below. A global install is optional.
3. Create a Firefox Account at https://accounts.firefox.com/.
4. Create an AMO developer account by signing in at https://addons.mozilla.org/developers/ with that Firefox Account. You will be asked to accept the Developer Agreement.
5. Turn on two factor authentication for the Firefox Account. Mozilla requires it for add-on developers.

### Optional: Firefox Relay for the account email

A Firefox Account and an AMO developer account normally use your real email address. [Firefox Relay](https://relay.firefox.com/) gives you a masked address that forwards to your real inbox, so you never hand out the real one.

1. Go to https://relay.firefox.com/ and sign in with, or create, a Firefox Account.
2. Choose **Generate new mask**. The free tier is enough.
3. Label the mask "AMO developer account" so you can find it later.
4. Use the mask, not your personal address, when you create the Firefox Account you will use on AMO. If the account already exists, change its email in the security settings.
5. Confirm the verification email. Relay forwards it to your real inbox.
6. From then on, review notices and policy updates from AMO reach your real inbox through the mask. You can disable the mask later in the Relay dashboard without touching your real address.

This only hides your account email. The `homepage_url`, `developer.url`, and the AMO "Homepage" and "Support site" fields should still point to the public GitHub repository, so users and reviewers can find the source. Step 5 shows where those are set.

## 1. Prepare the repository

The source lives at https://github.com/Nirmal2OO8/container-history. Before you tag anything:

1. Confirm `version` in `manifest.json` is the version you are releasing.
2. Confirm the top entry in `CHANGELOG.md` uses the same version.
3. Run the unit tests and the linter (see step 2).
4. Commit everything, push to `main`, and check that the CI badge turns green.

Then tag the commit. Replace `1.1.0` if you release a different version:

```powershell
git tag v1.1.0
git push origin v1.1.0
```

## 2. Lint and test

```bash
node --test tests/background.js tests/popup.cjs tests/export.cjs
npx web-ext lint --source-dir=.
```

Fix anything the linter flags and run it again until it is clean. AMO's automated review rejects the same problems.

## 3. Build the package

```bash
npx web-ext build --source-dir=. --artifacts-dir=web-ext-artifacts
```

This writes `web-ext-artifacts/container_history-<version>.zip`, where `<version>` comes from `manifest.json` (for example `container_history-1.1.0.zip`). Upload that file to AMO. Do not commit the `web-ext-artifacts` folder.

## 4. Create the GitHub release

A tag alone gives people nothing to download. A release is what makes the "Latest release" badge work and gives you a page to link to.

### What goes in the release

| Field | What to put there |
|---|---|
| Tag | `v1.1.0`, the tag you pushed in step 1 |
| Title | `Container History 1.1.0` |
| Description | The `1.1.0` section of `CHANGELOG.md`, plus an install line (below) |
| Assets | The signed `.xpi` (see below). GitHub adds the source ZIP and tarball by itself. |
| Prerelease box | Leave it unticked for a normal release |

A good description looks like this:

```markdown
## Install
- Firefox Add-ons: <link, once the listing is live>
- Or download `container-history.xpi` below and open it in Firefox.

Requires Firefox 140 or later.

## What's new
<paste the 1.1.0 section from CHANGELOG.md>
```

### The signed .xpi

Release Firefox only installs signed add-ons, so the ZIP from step 3 will not install when someone clicks it on GitHub. Get a signed file in one of two ways:

- **Listed on AMO:** after approval, open the version on your developer dashboard and download the signed `.xpi`.
- **Self distribution:** sign it as an unlisted add-on. Create API credentials at https://addons.mozilla.org/developers/addon/api/key/ and run:

  ```powershell
  npx web-ext sign --source-dir=. --channel=unlisted --api-key=$env:AMO_KEY --api-secret=$env:AMO_SECRET
  ```

  The signed file lands in `web-ext-artifacts`. Keep the key and secret out of the repository.

Rename the file to `container-history.xpi` before you attach it. A fixed name matters because GitHub serves the newest release at a stable address:

```
https://github.com/Nirmal2OO8/container-history/releases/latest/download/container-history.xpi
```

That link always points at the current release, so you can put it in the README or a button and never edit it again.

### Create it

In the web interface, open the repository's **Releases** tab, choose **Draft a new release**, pick the tag, fill in the fields above, attach the `.xpi`, and choose **Publish release**.

With the `gh` CLI, write the description to a file first (copy the changelog section into `release-notes.md`), then run:

```powershell
gh release create v1.1.0 web-ext-artifacts/container-history.xpi --title "Container History 1.1.0" --notes-file release-notes.md --verify-tag
```

The first release you publish is the moment the "Latest release" badge and the Releases page start working.

## 5. Submit on AMO

1. Go to https://addons.mozilla.org/developers/addon/submit/distribution.
2. Choose a distribution method:
   - **On this site (listed):** a public AMO listing that people can search, with automatic updates. Choose this for a normal public release.
   - **On your own (unlisted):** Mozilla signs the file, but it is not listed or searchable. You distribute the `.xpi` yourself, for example through a GitHub release.
3. Upload the ZIP from step 3.
4. Pick the **Firefox** channel. Tick Android only if you have tested the extension on Firefox for Android.
5. Automated validation runs right away. If it fails, fix the problem and upload again.

### Listing fields (listed distribution only)

- **Name, summary, description:** start from `store-listing/description.txt`.
- **Categories:** "Privacy & Security" and "Tabs" fit best.
- **Icon:** AMO reads it from the manifest. You can also upload a separate 128 by 128 icon.
- **Screenshots:** at least one is required. Use `1.jpg`, `2.jpg`, and `3.jpg` from the repository root.
- **Privacy policy:** the extension requests `history` and `cookies`, so AMO will ask about data collection and may require a policy link. Use `https://github.com/Nirmal2OO8/container-history/blob/main/PRIVACY.md`, or paste the text of `PRIVACY.md` into the field.
- **Homepage and support:** set the homepage to `https://github.com/Nirmal2OO8/container-history`. If there is a support site field, use the same address or the Issues page. The manifest already declares the repository as `homepage_url` and `developer.url`, but the listing fields are filled in separately.
- **License:** choose MIT to match `LICENSE`.

## 6. Review

- Listed add-ons pass automated validation at once, then may get a manual review. Extensions that request `history` and `cookies` are usually reviewed by a person. Expect anything from a few hours to a couple of weeks.
- Unlisted add-ons are usually signed within minutes to hours if validation passes.
- AMO emails you at each stage. If something is rejected, the "Status & Versions" tab on the add-on's developer page has the logs.

## 7. After approval

1. Copy the permanent listing address. It looks like `https://addons.mozilla.org/firefox/addon/container-history/`, though AMO may add a suffix if the slug is taken.
2. Add it to the README's Installation section and to the repository's **About** panel (the gear icon on the repository home page).
3. Replace the placeholder badge in the README, as described in the next section.

## 8. Badges and install buttons

Badges are small images that link somewhere. They appear at the top of the README, and every one you add is just a line of Markdown.

### Ready to use now

These work as soon as the repository is public, and the README already includes them:

```markdown
[![CI](https://github.com/Nirmal2OO8/container-history/actions/workflows/ci.yml/badge.svg)](https://github.com/Nirmal2OO8/container-history/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/Nirmal2OO8/container-history?label=release)](https://github.com/Nirmal2OO8/container-history/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Firefox 140+](https://img.shields.io/badge/Firefox-140%2B-orange?logo=firefox-browser&logoColor=white)](#requirements)
```

### After the AMO listing is live

Replace the placeholder line in the README:

```markdown
[![Mozilla Add-on](https://img.shields.io/badge/AMO-not%20yet%20listed-lightgrey)](PUBLISHING.md)
```

with live badges that use your real slug in the image and the link:

```markdown
[![Mozilla Add-on](https://img.shields.io/amo/v/container-history?label=Firefox%20Add-on)](https://addons.mozilla.org/firefox/addon/container-history/)
[![Users](https://img.shields.io/amo/users/container-history)](https://addons.mozilla.org/firefox/addon/container-history/)
[![Rating](https://img.shields.io/amo/rating/container-history)](https://addons.mozilla.org/firefox/addon/container-history/)
```

These update by themselves. shields.io also offers `amo/dw` for total downloads.

### The official "Get the add-on" button

Mozilla publishes a button for promoting extensions, which is the one people recognize from Firefox Add-ons. It is listed on Mozilla's [Promoting your extension](https://extensionworkshop.com/documentation/publish/promoting-your-extension) page in two PNG sizes and as an SVG. The SVG is already saved as `assets/get-the-addon.svg` and the README shows it. It links to the live AMO listing. The line is:

```markdown
[<img src="assets/get-the-addon.svg" alt="Get Container History for Firefox" height="60">](https://addons.mozilla.org/firefox/addon/container-history/)
```

### A button for the GitHub download

If you distribute through GitHub, link a badge to the stable `.xpi` address from step 4:

```markdown
[![Install in Firefox](https://img.shields.io/badge/Install-Firefox%20.xpi-orange?logo=firefox-browser&logoColor=white&style=for-the-badge)](https://github.com/Nirmal2OO8/container-history/releases/latest/download/container-history.xpi)
```

`style=for-the-badge` gives the larger, button like look. Clicking it in Firefox starts the install prompt.

## 9. Repository settings

On the repository home page, choose the gear icon next to **About** and fill in:

- **Description:** "Firefox extension that remembers which container each URL was visited in."
- **Website:** the AMO listing, or the Releases page until the listing exists.
- **Topics:** `firefox`, `firefox-addon`, `firefox-extension`, `containers`, `webextension`.

Also check that the repository is public, Issues are enabled, and the default branch is `main`, since the CI workflow runs on `main`.

## 10. Future updates

1. Raise `version` in `manifest.json`. AMO requires every upload to be higher than the last.
2. Add a section to `CHANGELOG.md`.
3. Run steps 2 and 3, tag the new version, and create a new GitHub release.
4. Upload the new ZIP from the add-on's **Upload New Version** page on AMO. Do not submit a new listing.
