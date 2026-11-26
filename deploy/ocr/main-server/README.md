# Main server OCR release

Each Compose override pins one existing service to a published linux/amd64 image. 9Router belongs to the main server's OCR stack. TaxHacker belongs to the separate TaxHacker OCR stack. Apply each override with its own base Compose configuration, which supplies the environment, networks and persistent volumes.

| Service | Compose override | Image source |
| --- | --- | --- |
| 9Router · `router` | [9router.compose.yaml](9router.compose.yaml) | [weedooit/9router at 394cc4b](https://github.com/weedooit/9router/commit/394cc4bef2ee7f6c55b70c9f92ba0d910621bc3b) |
| TaxHacker · `app` | [taxhacker.compose.yaml](taxhacker.compose.yaml) | [weedooit/TaxHacker at 0831e21](https://github.com/weedooit/TaxHacker/commit/0831e217e87234f4458f3acff09c49ce456a9237) |

The release branch is `codex/deploiement-ocr-par-digest`. A push records the release. For this release, compare the two image references at the published commit with the existing Dokploy service settings. Trigger the normal 9Router deployment on the main server, verify the gateway, then deploy TaxHacker. The target commands use `up -d --no-build --no-deps` for `router` and `app` respectively. Keep VPS2 stopped.

Verify the running image references, then use **Unsorted → Analyze with AI** on MAS. Compare the displayed VAT, total and raw page JSON to the reference invoice and verify the new successful page in 9Router Usage.
