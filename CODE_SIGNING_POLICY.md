# Code signing policy

Vaultkin release builds are **not code-signed yet**. Windows SmartScreen and
macOS Gatekeeper warn on first run. The project is preparing an application to
[SignPath Foundation](https://signpath.org) for free Windows code signing of
open-source projects. This page is the policy SignPath asks for; the
attribution line below applies once signing starts.

<!-- When SignPath accepts the project, uncomment:
Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org)
-->

## What is signed

Only binaries built from this repository's source by the `CI` workflow
(`.github/workflows/ci.yml`) on a version tag: the Windows installer
(`Vaultkin-Setup-<version>.exe`) and the files inside it that this project
builds (`Vaultkin.exe`, the native-messaging host). Third-party binaries
shipped inside the installer, such as Electron's own libraries, are not signed
under this project's certificate. Product name and version are those in
`package.json`.

## Team roles

Vaultkin has one maintainer today.

- Committers and reviewers: [DrummingBird1](https://github.com/DrummingBird1).
  Every change from anyone else (a pull request) is reviewed by a committer
  before it is merged. Changes reach `master` only through pull requests with
  passing CI.
- Approvers: [DrummingBird1](https://github.com/DrummingBird1). Every signing
  request is approved by hand, one release at a time.

All team members use multi-factor authentication for GitHub and for SignPath.

## Privacy

This program will not transfer any information to other networked systems
unless specifically requested by the user or the person installing or operating
it. The requests the user can turn on are the breach check (5 hex characters of
a SHA-1 hash, k-anonymity, to `api.pwnedpasswords.com`), the user's own WebDAV
or folder sync, and the "Check for updates" button (this repository's GitHub
Releases; never automatic). See [PRIVACY.md](PRIVACY.md).

## Licenses

Vaultkin is GPL-3.0. Every component that ships in the app is under an
OSI-approved license: MIT, ISC, Apache-2.0, BSD and BlueOak-1.0.0 for code,
SIL OFL-1.1 for the bundled fonts, and Electron (MIT) with Chromium's own
open-source components. There is no proprietary or dual-licensed commercial
component. `sbom.json` in each release lists the components.

## Uninstalling

Windows: Settings → Apps → Vaultkin → Uninstall, or the uninstaller in the
install folder. The vault stays in the user's profile until the user deletes
it in the app (Settings → Danger zone).

## Verifying a download

Each release includes:

- `SHA256SUMS.txt`, the SHA-256 checksums of the files;
- build provenance: `gh attestation verify <file> --repo solvaris-studio/vaultkin`;
- `sbom.json`, the CycloneDX software bill of materials.
