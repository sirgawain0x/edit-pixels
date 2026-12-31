# Creative Director takes pilot

This pilot is off by default. The existing generation paths stay available. The new checkout supports Seedance, Muse Video 2 and a separately priced Gemini review. Credits apply to this checkout only. The generic Veo, Omni and standalone generation checkouts have separate settlement paths.

## Before enabling traffic

1. Use an isolated staging project with the existing Director Firestore database and server-only rules. Enable Cloud Run, Cloud Tasks, Scheduler, Cloud Storage, Firestore, Vertex AI and Secret Manager. Confirm provider access, source permissions, output provenance and regional eligibility. The pilot requires a verified signer on the invite list and US Vercel location headers outside IL and TX. Review [Meta availability](https://dev.meta.ai/legal/geographic-use-policy) before adding any territory.
2. Build the worker from the repository root with `docker build -f scripts/director-takes/Dockerfile -t "$IMAGE" .`. Push to the staging registry and pin its digest in the Terraform image variable. Only the bundled worker runs in the final image. The worker depends on Cloud Run IAM to authenticate requests. Never grant public invocation.
3. Review `infra/main.tf`. Use encrypted remote state. Supply the Google project ID, region, Firestore database ID, API service account email, public canonical HTTPS origin without a trailing slash, worker image, supported Vertex video review model, exact comma-separated Higgsfield delivery hostnames, and four Secret Manager secret IDs. Keep secret values out of Terraform. The Redis credentials must refer to the same instance as the API. Use the existing API identity with Firestore and Vertex access. Review IAM scope in the staging project before applying.
4. Run `terraform init`, `terraform validate` and `terraform plan` inside infra. Inspect the bucket lifecycle, task queues, IAM grants and every-minute recovery schedule. After provisioning, verify that the deterministic Cloud Run URL in worker_url accepts the queue's signed audience. Check that anonymous requests are rejected. Verify the public media URL can be fetched by Meta without preview deployment authentication.
5. Configure the server settings below. Keep new admissions off until a worker, upload and retrieval smoke test succeeds. Test launch with one invited account and a spending cap. The worker uses server credentials only. Keep wallet signing and payment approval in the editor.

## Settings

| Variable | Purpose |
| --- | --- |
| VITE_DIRECTOR_TAKES | Set to true to show the pilot in the Director batch panel and the selected video inspector. Director also uses the existing Seedance batch feature switch. |
| TAKES_ENABLED | Set to 1 on Vercel for pilot admissions. Clear it to stop new quotes and reservations. Existing confirmations and recovery remain available. |
| TAKES_PILOT_SIGNERS | Comma-separated invited signer addresses without spaces. |
| TAKES_ORIGIN, TAKES_REGION | Canonical origin and queue region matching Terraform. |
| TAKES_BUCKET, TAKES_WORKER_URL, TAKES_TASK_IDENTITY | Terraform outputs bucket, worker_url and caller. |
| GOOGLE_CLOUD_PROJECT, FIRESTORE_DATABASE_ID | Same project and database for worker and API. |
| TAKES_GEMINI_MODEL | Vertex model accepting two video inputs and JSON output in the global region. |
| TAKES_SEED_HOSTS | Exact trusted Seedance asset hostnames. Redirects are rejected. |
| TAKES_MUSE_USDC6, TAKES_REVIEW_USDC6 | Approved retail price in millionths of USD per input or output second and per paired review, respectively. Use positive integers. [Meta vendor rates](https://dev.meta.ai/docs/pricing-rate-limits) are separate from retail rates. |
| TAKES_MAX_USDC6 | Maximum retail amount of one batch before credits. No default price or cap. |
| TAKES_MUSE_RPM, TAKES_OTHER_RPM, TAKES_ACCOUNT_RPM | Worker limits per minute. Defaults are 8 Muse jobs, 30 per other service and 6 per account per service. Polling consumes capacity. Keep headroom for content downloads. |
| MUSE_API_KEY, HIGGSFIELD_CREDENTIALS | Server provider credentials. Keep the existing Seedance, Redis, Director treasury, Privy, curve quote and workload identity configuration. |

## Acceptance and recovery

- Compare one paired scene and one single scene. Check the quote, expiry, exact transfer, applied credit, unique receipt, remote IDs, review winner and muted timeline clips. Change models before approval and check the new quote. Close the browser after confirmation. Reopen the same project and storyboard with the same account and browser storage. Confirm no duplicate render or placement. Manual swaps live on the timeline item.
- For a timeline clip, preview the original or rendered edits. Check trim bounds, 24 fps, no sound, explicit upload approval, quoted input and output duration, and new-track placement. The pilot accepts clips from 4 to 30 seconds and up to 100 MB. Temporary source objects expire after a day, results after 30 days. Import results before expiry. Meta applies its own [retention and media requirements](https://dev.meta.ai/docs/muse-video).
- Test partial failure, total failure, skipped review, duplicate task delivery, delayed confirmation and credit-only checkout. A failed or skipped line posts its original amount once. A late verified payment with a replaced reservation is credited without ordering work. A disputed or out-of-window transfer needs manual reconciliation. Never request another transfer until the existing one has been checked.
- Monitor paid orders, queue delay, rate limiting, unresolved submissions, expired leases, storage errors and credit totals. Alert on worker logs containing Reconcile. An uncertain submission must be checked with the provider. Match the provider and owner to the original order before restoring a known job ID for polling. Never resubmit a paid create blindly. Keep worker and scheduler running when pausing admissions.
- Single and paired generations use private object storage. Provider fetch links expire after 15 minutes. Keep URL query strings out of logs. Use the same-origin URL without any extra authentication gateway. Browser refresh renews links with signer verification. Media preview links are bearer capabilities.

## Isolated Decision 2 evaluation

Use a dedicated test project with a hard quota and platform funding. Set GOOGLE_CLOUD_PROJECT, TAKES_GEMINI_MODEL, TAKES_BUCKET (live bucket name for exclusion), TAKES_TEST_BUCKET (distinct fixture bucket) and TAKES_BENCHMARK=1. Only use approved fixtures under approved/ and confirm [Google preview data terms](https://docs.cloud.google.com/gemini/platform/models/capabilities/decisions). The CLI accepts one to ten fixtures. No live queue or creator account is connected.

```json
[{"approved":true,"brief":"Slow pan across a city at dusk","clips":["gs://TEST_BUCKET/approved/a.mp4","gs://TEST_BUCKET/approved/b.mp4"],"human":"B","cleaner":"tie"}]
```

Build and run using local ADC in the test project.

```sh
node_modules/.bin/esbuild scripts/director-takes/benchmark.ts --bundle --platform=node --outfile=/tmp/pixels-decision-benchmark.cjs
node /tmp/pixels-decision-benchmark.cjs /path/to/approved-fixtures.json
```

Compare the human preference and defect labels with normal Gemini and both Decision 2 presentation orders. Use billing reports for cost per pair. Block promotion if order sensitivity, artifact misses, privacy, latency or cost regress. The benchmark never changes production winners.
