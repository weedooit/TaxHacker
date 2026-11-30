# OCR recipe image

In **LLM Settings**, **Max output tokens** sets the response limit for each chat model. Leave it blank to use the existing defaults. For Cloudflare Mistral Small 3.1 via 9Router, enter `2048` to allow a complete invoice JSON response.

The Custom provider form in Settings → LLM settings saves one key per provider. Drag a provider to set analysis priority. OCR providers post full page images to the configured gateway. Analyze with AI retains the untouched JSON per page and the raw text, and associates identified VAT and total values with the analysis fields. The amounts are decimal strings in the file analysis. The transaction ledger stores decimal cents to preserve TND amounts to the millime.

For a new GLM field, open Settings → Custom Fields, add a field and enter its LLM Prompt. In Unsorted, select the configured GLM chat model and use Analyze with AI. TaxHacker uses that same model to extract missing custom fields from its transcription and check their supporting text. For a saved transaction, select the empty field and click Fill empty fields from saved text. Review the proposed value and click Save Transaction. The original transcription remains available on the attachment.

The Dokploy GitHub connection watches `codex/taxhacker-ocr` and publishes `ghcr.io/weedooit/taxhacker-ocr:recette`. The build services on VPS1 share the existing disposable KVM worker and the remote buildx builder `weedoo-ocr-vps1`. Dokploy records the checked-out commit in Deployments. The build log identifies the published OCI index digest. Runtime deployments consume the resulting digest separately.

To build from a checkout on an isolated builder, run from the repository root:

```sh
OCR_IMAGE_TAG=$(git rev-parse HEAD) docker compose -f deploy/ocr/compose.yaml build --builder weedoo-ocr-vps1 --push image
```

## Reuse a saved document reading

In Unsorted, Analyze with AI selects the active reader that produced the saved OCR blocks. It reuses complete blocks from that connection, keeps printed amounts at their original precision, and sends the remaining field prompts together in one text request. A different model receives the original document. Compare the request count in 9Router Usage before and after the second click.

For block-based readings, TaxHacker also reads labeled tax and total rows from an unambiguous totals table. A VAT line can include its taxable base and percentage in parentheses. The following amount supplies the VAT field, and a separate stamp and the combined tax total remain distinct. It preserves printed zeroes and decimal places and uses the currency attached to the amounts.

For a vision chat connection backed by llama.cpp, choose **Image + Settings fields (llama.cpp JSON)** under API format. In Unsorted, select that model and click **Analyze with AI**. Each analysis sends the page images, the active field prompts and any available embedded PDF text in one request. The schema follows the configured fields. The raw JSON stays with the draft. Expand **Values verified against the PDF** to see which printed row backed a saved field. When two fields refer to the same row, TaxHacker can preserve its printed and numeric forms from a matching model reading. Missing values may be null, and numeric fields preserve decimal precision.

With the standard merchant and category field prompts, the vision reader can reconcile an issuer's address with a printed seller name or a registered name corroborated by its contact domain. It classifies printed purchase descriptions against the account's category names and keywords. Internet access plans can use broadband technology abbreviations. A mixed or ambiguous purchase keeps the model's document-level category. The evidence panel identifies inferred categories and shows the purchase used, alongside the unmodified model response.
