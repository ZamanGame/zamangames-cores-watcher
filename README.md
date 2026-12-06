# zamangames-cores-watcher

Cloudflare Worker that keeps the libretro core mirror in `ZamanGame/zamangames-releases` up to date.

It reads the libretro nightly buildbot, detects new core builds, verifies them, uploads them as release assets on the tags `cores-android` and `cores-windows`, and rewrites the `cores.json` manifest that the apps read. At most 3 new cores per run.

Crons (UTC): `17 6 * * *` for android, `27 6 * * *` for windows.

`rpcs3` is not automated. Android 77 MB and Windows 108 MB are too big for the free Worker, so it only reports when it is stale; the file is replaced by hand on the first day of each month (steps are in the mirror state file on Drive).

## Environment

- `GITHUB_TOKEN` (secret): token with write access to `ZamanGame/zamangames-releases`.
- `STATE` (KV binding): KV namespace `zaman-cores-state`.
- `TARGET_TAG` (var): optional, default `cores`.
- `DRY_RUN` (var): `1` means never write to GitHub.

## Deploy

Deployed on Cloudflare Workers (version `53840720` as of 1 December 2026). Paste `worker.js` into the Workers editor or deploy with wrangler, bind the KV namespace to `STATE`, set the `GITHUB_TOKEN` secret, and keep the two crons above. `README.txt` is the original note that shipped with the first copy of this code.

No secrets are stored in this repository.

## Where else this lives

A dated snapshot of the source is kept in the project Drive backup folder, `ألعاب زمان {المشروع الكامل}/Mirror/mirror-worker-source-<date>.zip`. This repository is the home of the code; the Drive zip is a snapshot.
