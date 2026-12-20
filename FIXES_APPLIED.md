# First-pass menu matching fixes

This pass is intentionally limited to menu matching and its mock/development implementation.

## Changes

- Expanded customer-message cleanup to remove common greetings and conversational lead-ins.
- Added handling for common misspellings of the ordering word, including `ordeer` and `ordr`.
- Reused the shared `menuMatch` clause extraction and fuzzy scoring in the Cloudflare mock menu parser instead of substring-only matching.
- Added focused regression tests for the reported Instagram message, misspelled menu terms, quantities, and ambiguous menu names.
- Updated `npm test` to run the focused regression suite.

## Validation

`npm test` passes in this environment. Syntax checks pass for the modified JavaScript files.

The full application and live Instagram/WhatsApp integrations have not been exercised here. Install dependencies and test against a restaurant menu that actually contains the relevant products before deploying.

## Deployment caution

The original archive included a `.env` file. It is deliberately excluded from this patched archive. Keep real credentials in your local environment or Cloudflare secrets; do not deploy or share `.env` in the project ZIP.
