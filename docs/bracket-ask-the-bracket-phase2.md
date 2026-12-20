# Ask the Bracket — Phase 2

Phase 2 is local on `feature/ask-the-bracket-phase1`, including the approved Phase 1 foundation. The Standings release remains separate on production commit `9f332ab`.

## Request flow

The disabled-by-default Node route is `POST /api/bracket-challenge/contests/[contestId]/ask`. It accepts a request UUID, bounded question, optional signed continuation and existing bracket/game selection. The server establishes identity and scope through the Phase 1 read-only loader. It reserves spending using the database RPC before contacting OpenAI. The Responses API selects from the eight strict function schemas; each result is transformed into bounded, verified evidence sentences. The model selects and orders evidence IDs, including optional links. The server renders only the corresponding sentences and resolves links with the authorized route helper.

This design allows the model to interpret natural follow-ups and choose relevant evidence while keeping every rendered number and participant relationship grounded in deterministic tools. The initial renderer limits free-form narrative to validated evidence selections. We should evaluate the resulting naturalness and tool choice during genuine model tests.

The signed continuation retains up to two prior questions, tool arguments and selected evidence references. It expires after 20 minutes and is bound to the account, Group, contest, privacy state and authorized participant catalog. Prior numerical answers are not replayed. Each new turn recalculates using current official results and one cached rating snapshot, with authorization and result freshness verified during the request and before returning the answer. Chat content is not stored in the usage ledger or in persistent application history.

## Model and spending

Official model documentation confirms `gpt-6-luna` supports Responses API function calling, structured output and reasoning effort none. Standard short-context pricing per million tokens is $0.10 input, $0.01 cached input, $0.125 30-minute cache-write input and $0.50 output. `gpt-6.1-terra` is an alternative configurable model with known pricing ($1 input, $0.05 cached, $1.25 cache write, $5 output). Unknown model pricing fails closed. Account-specific access and answer quality require the first genuine evaluation.

- Four generation calls maximum, each with one exact input-token count preflight.
- Three tool calls maximum, 7,000 input tokens and 800 output tokens per generation call, bounded serialized request size.
- 25-second turn timeout and 90-second reservation lease. No automatic provider retries or background requests.
- $3 per shared tournament across Groups, $5 across the application per UTC month.
- Five requests per rolling minute, 20 per rolling 24 hours, 1,000 per tournament and one active request per account.
- Luna maximum reservation: $0.0171 per turn. Most completed turns should reconcile well below that. The reservation includes conservative allowance for the token-count preflights because their billing is not specified in the public documentation.
- Reconciliation records measured generation input/output tokens, documented cached and cache-write token costs, count tokens, actual modeled response cost and conservative total charge. Missing cache breakdown is charged at the worst documented short-context cache-write rate. Failure with uncertain billing retains the full reservation. Expired leases release concurrency only. An interrupted reconciliation leaves the original reservation charged.
- Direct provider credits and provider hard limits remain secondary safeguards. API cost totals are still subject to the provider's billing and any subsequent price changes.

Sources: [Luna model](https://developers.openai.com/api/docs/models/gpt-6-luna), [Terra model](https://developers.openai.com/api/docs/models/gpt-6.1-terra), [pricing](https://developers.openai.com/api/docs/pricing), [function calling](https://developers.openai.com/api/docs/guides/function-calling), [token counting](https://developers.openai.com/api/docs/guides/token-counting), [prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching).

## Database migration

- `supabase/migrations/20261220000100_bracket_assistant_usage.sql` creates the operational usage ledger, RLS, two service-only RPCs and supporting indexes. The RPCs serialize reservations and settlements with a transaction advisory lock. Existing bracket tables are only read to identify the shared tournament.
- `scripts/bracket/verify-bracket-assistant-usage.sql` is the separate read-only validation. All six boolean columns should be true and the initial usage row count should be zero.
- The usage ledger retains request/account/contest/tournament identifiers, timestamps, model, token counts and reserved/settled costs. No conversation, picks, API keys or prompts.
- Production migration execution requires separate approval. Keep the feature disabled until the matching application, manual migration and Phase 3 UI are approved.

## Local configuration and genuine evaluation

1. Sign in to [OpenAI API Platform](https://platform.openai.com/), choose or create the organization and a project named 111 Sports – Ask the Bracket.
2. In [Billing](https://platform.openai.com/settings/organization/billing/overview), purchase the $5 minimum prepaid credits and disable automatic recharge before confirming. Credits generally expire after one year. Billing is separate from ChatGPT.
3. In the project's Limits settings, configure a $5 monthly hard spending limit with the enforcement toggle enabled, and set a spending alert around $4 if available. Allow the approved GPT-6.1 Terra model (and Luna for local comparison if desired) if model controls are available. Provider enforcement can lag.
4. Create a project API key in the [API Keys](https://platform.openai.com/api-keys) page. Select Restricted and enable only Responses creation and input-token counting access, plus Models read for the availability check. If the exact permission names differ, grant only the required endpoints. Keep other endpoints disabled. Set a key hard limit of $5 if available.
5. In the existing Git-ignored `.env.local`, add the following settings using a private local editor. Generate the independent context secret with `openssl rand -hex 32`.

```dotenv
OPENAI_API_KEY=<your private project API key>
ASK_BRACKET_CONTEXT_SECRET=<generated random secret>
ASK_BRACKET_MODEL=gpt-6.1-terra
ASK_BRACKET_REASONING_EFFORT=low
ASK_BRACKET_ENABLED=false
ASK_BRACKET_TOURNAMENT_BUDGET_CENTS=300
ASK_BRACKET_MONTHLY_BUDGET_CENTS=500
ASK_BRACKET_PER_MINUTE=5
ASK_BRACKET_PER_DAY=20
ASK_BRACKET_TOURNAMENT_QUESTIONS=1000
```

Do not print the API key in terminal output or send it in chat. After the key is configured, confirm completion so genuine requests can be separately approved.

The evaluation harness `scripts/bracket/ask-bracket-live-eval.cjs` runs only with an explicit `--live` flag and a disposable PostgreSQL fixture port. It verifies the model using the Models API, uses fictional simulator brackets and the real database reservation/settlement functions, and attempts three conversational questions. It caps its local ledger spending at $0.25. It measures selected tools, answers, response times and actual token usage. It does not use the production Supabase connection. The web feature flag remains false.

First-party setup sources: [prepaid billing](https://help.openai.com/en/articles/8264644-setting-up-and-managing-prepaid-api-billing), [project and restricted key management](https://help.openai.com/en/articles/9186755-managing-projects-in-the-api-platform), [provider hard spending limits](https://developers.openai.com/api/docs/guides/spend-limits).

## Verification and remaining work

Mock evaluation covers the eight tools, follow-ups, ambiguity, managed and multiple brackets, original picks versus rooting interests, elimination, Top 2/3, tiebreaker evidence, history, unavailable capabilities, pre-lock privacy, injected tool arguments, fabricated citations/links, stale results, token caps, unknown model pricing and uncertain billing. The HTTP boundary tests enforce admission before provider calls and withhold answers when settlement fails.

Isolated PostgreSQL tests exercise the migration, RLS and service-only privileges, duplicate request IDs, reconciliation idempotency, minute/day/tournament limits, expired reservations, shared tournament spending and global monthly limits. Separate concurrent processes test the three concurrency cases. The local fixture uses loopback port 55489.

No genuine AI API responses have been obtained yet. Real model availability, latency, account permission labels, token-count billing and answer quality remain live-test checks. The Phase 1 exact joint-first, exact Top 2/3 paths and arbitrary historical window limitations remain explicit. Final chat panel and deployment are Phase 3.

## Genuine local evaluation — 20 December 2026 UTC

The configured key and context secret passed presence checks without exposing their values. The model availability request succeeded for GPT-6 Luna. The web feature flag remained disabled. The live harness used the fictional 11-participant CFP simulator and the isolated PostgreSQL ledger.

| Question | Selected tool | Seconds | Input tokens | Output tokens | Model cost (USD) |
|---|---|---:|---:|---:|---:|
| Who picked River Rebels? | find_picks | 3.837 | 4,236 | 54 | 0.000320 |
| Which of them benefits most if they win? | game_implications, this bracket | 2.000 | 5,934 | 56 | 0.000529 |
| And what about me? | game_implications, me | 2.090 | 5,967 | 67 | 0.000532 |
| Total | Six generation calls | 7.927 | 16,137 | 177 | 0.001381 |

All three answers matched independently checked simulator evidence. Eight brackets picked River Rebels. Jamie was the largest beneficiary both among those eight and across the Group, moving from 16.95% to 18.82% estimated chance of 1st. The second-largest gain among the pickers belonged to Sam. The last question correctly resolved account owner Alex rather than viewed bracket Jordan; it reported 8.2% current chance of 1st and conditional estimates of 8.7% for River and 7.2% for Lake, alongside immediate points and Top 2/3 estimates.

All three reservations settled successfully, with no uncertain reservations. Measured generation usage and documented rates imply $0.001381 in model charges. The ledger charged $0.003400 including conservative allowances for six token-count preflights (16,137 count tokens). The provider's actual invoice accounting for token-count requests has not been independently verified.

The final answer was more detailed than necessary for a brief follow-up, and repeated the selected bracket label. These are presentation refinements for Phase 3. Production main remained at 9f332ab; no production migration, deployment or production data access was involved in the evaluation.
