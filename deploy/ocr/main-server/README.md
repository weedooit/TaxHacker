# Main server OCR release

Each Compose override pins one existing service to a published linux/amd64 image. 9Router belongs to the main server's OCR stack. TaxHacker belongs to the separate TaxHacker OCR stack. Apply each override with its own base Compose configuration, which supplies the environment, networks and persistent volumes.

| Service | Compose override | Image source |
| --- | --- | --- |
| 9Router · `router` | [9router.compose.yaml](9router.compose.yaml) | [weedooit/9router at 394cc4b](https://github.com/weedooit/9router/commit/394cc4bef2ee7f6c55b70c9f92ba0d910621bc3b) |
| TaxHacker · `app` | [taxhacker.compose.yaml](taxhacker.compose.yaml) | [weedooit/TaxHacker at 0831e21](https://github.com/weedooit/TaxHacker/commit/0831e217e87234f4458f3acff09c49ce456a9237) |

Verify the running image references, then use **Unsorted → Analyze with AI** on MAS. Compare the displayed VAT, total and raw page JSON to the reference invoice and verify the new successful page in 9Router Usage.

## Automatic delivery on push

The GitHub source is `weedooit/TaxHacker`, branch `codex/deploiement-ocr-par-digest`, using the existing Dokploy GitHub App. Use one delivery service in the main server's OCR environment, a Push trigger and an empty watch-path filter. The service's Compose path is `deploy/ocr/main-server/verify.compose.yaml`.

For initial setup, install the reviewed [verification Compose file](verify.compose.yaml) as a Dokploy File Mount named `verify.compose.yaml`. Configure the [run command](dokploy-command.txt) before enabling the GitHub source. The command runs the installed verifier with the checkout mounted read-only, no network and no Docker socket. It reads both three-line pins, validates their GHCR repositories and SHA-256 digests, and writes a single Compose override atomically. Both target images are pulled before either service is updated. Dokploy reuses the existing main-server configurations, volumes and networks and waits for each service. Configuration of the delivery service itself is a one-time operation.

To make a release, update the two pins as needed and push the branch. The Dokploy delivery log should show the push commit and both image references. Compare these with the running container images. For rollback, revert the pin change in Git and push that commit.

## Acceptance on 26 November 2026

Dokploy deployed both image references from release `60864ba` on the main server. The running containers matched both digests. The existing data volumes stayed attached, VPS2 TaxHacker stayed stopped, and the delivery triggered no VPS1 build.

A single click on **Analyze with AI** filled both invoice amounts at three-decimal precision. Both fields and the raw response survived a page reload. The SHA-256 of the displayed OCRia JSON matched the stored page, and 9Router Usage recorded one additional successful page.
