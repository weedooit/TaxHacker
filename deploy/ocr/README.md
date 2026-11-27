# OCR recipe image

The Custom provider form in Settings → LLM settings saves one key per provider. Drag a provider to set analysis priority. OCR providers post full page images to the configured gateway. Analyze with AI retains the untouched JSON per page and the raw text, and associates identified VAT and total values with the analysis fields. The amounts are decimal strings in the file analysis. The transaction ledger stores decimal cents to preserve TND amounts to the millime.

For a new GLM field, open Settings → Custom Fields, add a field and enter its LLM Prompt. In Unsorted, select the configured GLM chat model and use Analyze with AI. TaxHacker uses that same model to extract missing custom fields from its transcription and check their supporting text. For a saved transaction, select the empty field and click Fill empty fields from saved text. Review the proposed value and click Save Transaction. The original transcription remains available on the attachment.

The Dokploy GitHub connection watches `codex/taxhacker-ocr` and publishes `ghcr.io/weedooit/taxhacker-ocr:recette`. The build services on VPS1 share the existing disposable KVM worker and the remote buildx builder `weedoo-ocr-vps1`. Dokploy records the checked-out commit in Deployments. The build log identifies the published OCI index digest. Runtime deployments consume the resulting digest separately.

To build from a checkout on an isolated builder, run from the repository root:

```sh
OCR_IMAGE_TAG=$(git rev-parse HEAD) docker compose -f deploy/ocr/compose.yaml build --builder weedoo-ocr-vps1 --push image
```
