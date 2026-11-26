# OCR recipe image

For main-server deployment, edit the [9Router Compose pin](main-server/9router.compose.yaml) or [TaxHacker Compose pin](main-server/taxhacker.compose.yaml) locally and push the release branch `codex/deploiement-ocr-par-digest`. The [main-server procedure](main-server/README.md) documents the GitHub push trigger and deployment checks.

The Custom provider form in Settings → LLM settings saves one key per provider. Drag a provider to set analysis priority. OCR providers post full page images to the configured gateway. Analyze with AI retains the untouched JSON per page and the raw text, and associates identified VAT and total values with the analysis fields. The amounts are decimal strings in the file analysis. The transaction ledger in this revision uses integer cents.

The Dokploy GitHub connection watches `codex/taxhacker-ocr` and publishes `ghcr.io/weedooit/taxhacker-ocr:recette`. The build services on VPS1 share the existing disposable KVM worker and the remote buildx builder `weedoo-ocr-vps1`. Dokploy records the checked-out commit in Deployments. The build log identifies the published OCI index digest. Runtime deployments consume the resulting digest separately.

To build from a checkout on an isolated builder, run from the repository root:

```sh
OCR_IMAGE_TAG=$(git rev-parse HEAD) docker compose -f deploy/ocr/compose.yaml build --builder weedoo-ocr-vps1 --push image
```
