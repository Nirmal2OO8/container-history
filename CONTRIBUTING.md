# Contributing

## Setup

There is no build step. Clone the repository and load it temporarily in Firefox:

1. Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on…**, and select `manifest.json`.
2. Or run `npx web-ext run` to reload automatically when files change.

## Before opening a pull request

```bash
node --test tests/background.js tests/popup.cjs tests/export.cjs
npx web-ext lint
```

Both must pass with no errors.

## Guidelines

- Keep `manifest_version: 2`. The extension targets Firefox only, where Manifest V2 is fully supported, so there is no need to port it to V3.
- Raise `version` in `manifest.json` for any user facing change, following semver (`major.minor.patch`), and add an entry to `CHANGELOG.md`.
- Match the existing code style: plain JavaScript, no framework, no bundler.
- If you change what data is read or stored, or you add a permission, update the permissions table in `README.md` and `PRIVACY.md` in the same pull request.

## Reporting issues

Open a GitHub issue with your Firefox version, your operating system, and the steps to reproduce the problem.
