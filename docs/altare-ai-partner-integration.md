# Qronos AI Partner Integration Guide — Altare AI

**Handover document for Altare AI engineering**

Last updated: 2026-12-22  
Partner: **Altare AI** (Qronos partner ID `1`)  
Platform: **Qronos AI** (`https://api.qronos.me`)

> Do not write real API keys or signing secrets inside this document. Qronos sends those separately through a secure channel.

---

## 1. What this integration is

Altare AI uses one or more **Qronos partner API keys** on its backend. Each partner key can be tied to a billing source: PAYG or Token Plan. Altare sends requests to Qronos and identifies each Altare end user with the `x-partner-user-id` header.

Qronos:

- authenticates the Altare partner key
- resolves the key's billing source (PAYG or Token Plan)
- enforces Altare partner limits and per-end-user limits
- routes the request to the selected model provider
- records usage against the Altare partner account, end-user ID, and API key
- bills the matching balance (PAYG wallet or Token Plan coding tokens)

Altare:

- keeps its own users, login, plans, and billing
- stores the Qronos partner key and signing secret only on its server
- maps each Altare user to a stable `x-partner-user-id`
- chooses which partner key to use (PAYG key or Token Plan key) for each request
- enforces its own per-user token quotas (Qronos does **not** enforce monthly per-end-user budgets today)

---

## 2. Architecture

```text
Altare AI backend
      │
      │ HTTPS
      │ Authorization: Bearer qr_pt_...
      │ x-partner-user-id: altare_<user-id>
      │ optional HMAC headers
      ▼
Qronos API — https://api.qronos.me
      │
      ├── Caddy / HTTPS gateway
      ├── Partner key detection
      ├── Partner auth + optional HMAC signature check
      ├── Partner limiter (shared Redis counters + queues)
      ├── Allowed-model check
      ├── /v1/chat/completions  (OpenAI format)
      ├── /v1/messages          (Anthropic Messages format)
      ├── Model routing + upstream provider pool
      ├── Partner wallet reservation + settlement
      │     └── Redis wallet → batched DB ledger
      └── usage_events (partnerId, partnerEndUserId, partnerApiKeyId, tokens, status, charge)
```

### Request lifecycle

1. Altare server sends a request to Qronos.
2. Qronos detects the partner key prefix `qr_pt_`.
3. Qronos checks:
   - key exists and is active
   - partner account is `active`
   - `x-partner-user-id` is present and valid
   - HMAC signature is valid (when enabled for the partner)
4. Qronos checks the partner model allowlist.
5. Qronos acquires a partner + end-user rate/concurrency slot.
6. Qronos reserves the estimated request cost from the partner wallet.
7. Qronos calls the selected model provider.
8. Qronos settles the actual usage charge, records a `usage_events` row, and returns the response.
9. If the request fails before completion, the reservation is released with zero charge.

---

## 3. Current Altare AI configuration snapshot

This is the live configuration at the time of writing. Qronos admin can change these values without code changes.

| Setting | Current value |
|---|---|
| Partner ID | `1` |
| Partner name | `Altare AI` |
| Linked Qronos account | `jingxo148@gmail.com` |
| Status | `active` |
| Billing key group | `payg` (Pay As You Go, USD balance) |
| Signing required (`requireSignature`) | `true` — enabled during handover |
| Signing secret generated | Yes — delivered separately over a secure channel |
| Requests per minute (all Altare users) | `6000` |
| Max concurrent requests (all Altare users) | `200` |
| Requests per minute per end user | `60` |
| Max concurrent requests per end user | `3` |
| Queue max size | `500` |
| Queue max wait | `10000 ms` (10 seconds) |
| Production keys | Separate keys: `Altare PAYG` (billing: PAYG) and `Altare Token Plan` (billing: Token Plan) |
| Legacy key | `Altare AI server key` may remain active until revoked by Qronos admin |
| Per-key billing source | Supported: each partner key can be **PAYG** or **Token Plan** |

### Allowed models for Altare AI

Use these exact model IDs:

```text
claude-haiku-5.5
claude-opus-5
claude-opus-5.5
claude-sonnet-5.5
deepseek-v4-pro
deepseek-v4.1-flash-latest
glm-5.3
glm-5.3-flash
gpt-6-luna
gpt-6-sol
kimi-k3
```

A model that is not in this list returns `403 partner_model_not_allowed`.

### Before production launch

Qronos should do these steps in Admin → Partners → Altare AI:

1. Generate the **signing secret** and enable `requireSignature`.
2. Create production keys: **Altare PAYG** and **Altare Token Plan**.
3. Send both keys and the signing secret separately through a secure channel.
4. Confirm the final allowed model list and limits.
5. Confirm and top up both billing balances that Altare will use (PAYG and coding tokens).
6. Run a small ramp test with Altare.

---

## 4. Endpoints

Base URL:

```text
https://api.qronos.me
```

### Supported partner inference endpoints

| Method | Path | Format |
|---|---|---|
| `POST` | `/v1/chat/completions` | OpenAI Chat Completions compatible |
| `POST` | `/v1/messages` | Anthropic Messages compatible |

Both endpoints support normal JSON responses and streaming (`"stream": true`).

### Public / non-partner endpoints

These are public and do **not** require a partner key:

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/v1/models` | Active public model catalogue |
| `GET` | `/v1/models/:model` | One model record |
| `GET` | `/v1/health` | Public health check |
| `GET` | `/api/health` | Platform health check |

### Not available for partner keys

These endpoints are for normal Qronos API keys and are **not** partner endpoints:

- `/v1/balance`
- `/v1/usage`
- `/v1/keys`
- `/v1/topup`
- `/v1/referrals`
- `/v1/me`
- `/v1/account`

Do not call these with the `qr_pt_` partner key. Partner usage summaries are available from Qronos Admin → Partners, or can be exported by Qronos.

---

## 5. Authentication headers

### 5.1 Partner API key

Send the partner key on every inference request using **one** of:

```http
Authorization: Bearer qr_pt_<partner-key>
```

or:

```http
x-api-key: qr_pt_<partner-key>
```

Recommended: `Authorization: Bearer ...`.

Notes:

- Partner keys start with `qr_pt_`.
- Each partner key has its own billing source: PAYG or Token Plan. Do not mix them; use the key that matches the balance you want to spend.
- The full key is shown only once when Qronos creates it.
- Store it only in Altare server-side environment/secret storage.
- Never put it in browser code, mobile apps, public environment variables, or logs.
- A normal Qronos `qr_...` API key is not a partner key.

### 5.2 End-user ID header — required

Every partner inference request must include:

```http
x-partner-user-id: altare_user_12345
```

Rules:

- Required on `/v1/chat/completions` and `/v1/messages`.
- Allowed characters: `A-Z`, `a-z`, `0-9`, `.`, `_`, `:`, `@`, `-`.
- Must start with a letter or digit.
- Length: 1 to 128 characters.
- No spaces, slashes, or Unicode characters.
- It is case-sensitive.
- It is treated as an opaque ID. Qronos does not look up an Altare user account.
- It groups per-user RPM/concurrency limits and usage reports.
- Use a stable ID. If the ID changes, Qronos counts it as a new end user.

Recommended format:

```text
altare_<internal_user_id>
```

Examples:

```text
altare_12345
altare_u_9f2c41e8-77c1
```

Do not send a raw email address if avoidable. A pseudonymous internal ID is safer.

### 5.3 Optional HMAC request signing

HMAC signing is **optional per partner** and is currently **off** for Altare AI. Qronos recommends enabling it before production.

When enabled, Altare must send two extra headers on every inference request:

```http
x-partner-timestamp: 1797920000
x-partner-signature: <64-character lowercase hex HMAC-SHA256>
```

The signing string is exactly:

```text
${timestamp}.${endUserId}
```

Algorithm:

```text
HMAC-SHA256(key = signingSecret, message = "${timestamp}.${endUserId}")
```

Output encoding: lowercase hexadecimal (`64` hex characters).

Rules:

- `x-partner-timestamp` is Unix time in **seconds**.
- Timestamp must be within **±300 seconds** of Qronos server time.
- Generate a fresh timestamp and signature for every request.
- Do not reuse a signature for another user ID or timestamp.
- Send the same exact `endUserId` in `x-partner-user-id` that you signed.

#### Node.js signing example

```js
import { createHmac } from "node:crypto";

const endUserId = "altare_12345";
const timestamp = String(Math.floor(Date.now() / 1000));
const signature = createHmac("sha256", process.env.QRONOS_PARTNER_SIGNING_SECRET)
  .update(`${timestamp}.${endUserId}`)
  .digest("hex");

const headers = {
  Authorization: `Bearer ${process.env.QRONOS_PARTNER_API_KEY}`,
  "Content-Type": "application/json",
  "x-partner-user-id": endUserId,
  "x-partner-timestamp": timestamp,
  "x-partner-signature": signature,
};
```

#### Python signing example

```python
import hashlib
import hmac
import os
import time

end_user_id = "altare_12345"
timestamp = str(int(time.time()))
message = f"{timestamp}.{end_user_id}"
signature = hmac.new(
    os.environ["QRONOS_PARTNER_SIGNING_SECRET"].encode(),
    message.encode(),
    hashlib.sha256,
).hexdigest()

headers = {
    "Authorization": f"Bearer {os.environ['QRONOS_PARTNER_API_KEY']}",
    "Content-Type": "application/json",
    "x-partner-user-id": end_user_id,
    "x-partner-timestamp": timestamp,
    "x-partner-signature": signature,
}
```

If signing is enabled and the signature is wrong, Qronos returns:

```text
HTTP 401
code: partner_signature_invalid
```

### 5.4 What Qronos sends to Altare, and how secrets work

Qronos sends **two different secrets** to Altare over a secure channel:

1. **Partner API key** (`qr_pt_...`) — one key per billing source:
   - `Altare PAYG` for PAYG balance
   - `Altare Token Plan` for Token Plan coding tokens
2. **Partner signing secret** — one HMAC secret for the whole Altare partner account, shared by all Altare keys.

Important:

- The signing secret is **not** the API key.
- Both keys use the **same signing secret**.
- If `requireSignature` is enabled and Altare sends only the API key without valid `x-partner-timestamp` / `x-partner-signature` headers, the request fails with `401 partner_signature_invalid`.
- Send keys and signing secret through a password manager, encrypted message, or another secure channel — never through this document, public chat, commits, or logs.
- Each key is shown only once when created. Store it immediately and securely.

---

## 6. Request formats

### 6.1 OpenAI Chat Completions — `POST /v1/chat/completions`

Minimal request:

```json
{
  "model": "claude-haiku-5.5",
  "messages": [
    {
      "role": "user",
      "content": "Reply with OK."
    }
  ],
  "max_tokens": 128,
  "temperature": 0,
  "stream": false
}
```

Requirements:

- `model`: required; must be one of Altare's allowed model IDs.
- `messages`: required; must be a non-empty array of chat messages.
- `stream`: optional boolean; default `false`.
- `max_tokens`: recommended; controls maximum completion size.
- Common OpenAI-compatible fields such as `temperature`, `top_p`, `tools`, `tool_choice`, and `reasoning_effort` are passed through the gateway where supported by the model/provider.
- `max_completion_tokens` is accepted as an alias for `max_tokens` when `max_tokens` is absent.

Example with headers:

```bash
curl -sS https://api.qronos.me/v1/chat/completions \
  -H "Authorization: Bearer $QRONOS_PARTNER_API_KEY" \
  -H "Content-Type: application/json" \
  -H "x-partner-user-id: altare_12345" \
  -d '{
    "model": "claude-haiku-5.5",
    "messages": [{"role":"user","content":"Reply with OK."}],
    "max_tokens": 32,
    "temperature": 0
  }'
```

### 6.2 Anthropic Messages — `POST /v1/messages`

Minimal request:

```json
{
  "model": "claude-haiku-5.5",
  "max_tokens": 128,
  "system": "You are a helpful assistant.",
  "messages": [
    {
      "role": "user",
      "content": "Reply with OK."
    }
  ],
  "stream": false
}
```

Requirements:

- `model`: required; must be one of Altare's allowed model IDs.
- `messages`: required; must contain at least one entry.
- `max_tokens`: recommended positive integer. Always send this field.
- `system`: optional string or array of text blocks.
- `temperature`: optional number from `0` to `2`.
- `stream`: optional boolean.
- Standard Anthropic message content blocks (text, image, tool use/results) are translated by the gateway where supported.
- If the requested model does not support the Anthropic Messages translation route, Qronos returns `400 invalid_request_error`.

Example with headers:

```bash
curl -sS https://api.qronos.me/v1/messages \
  -H "x-api-key: $QRONOS_PARTNER_API_KEY" \
  -H "Content-Type: application/json" \
  -H "anthropic-version: 2023-06-01" \
  -H "x-partner-user-id: altare_12345" \
  -d '{
    "model": "claude-haiku-5.5",
    "max_tokens": 32,
    "messages": [{"role":"user","content":"Reply with OK."}]
  }'
```

Using the Anthropic SDK:

```python
from anthropic import Anthropic

client = Anthropic(
    api_key=os.environ["QRONOS_PARTNER_API_KEY"],
    base_url="https://api.qronos.me",
    default_headers={"x-partner-user-id": "altare_12345"},
)
```

Using the OpenAI SDK:

```python
from openai import OpenAI

client = OpenAI(
    api_key=os.environ["QRONOS_PARTNER_API_KEY"],
    base_url="https://api.qronos.me/v1",
    default_headers={"x-partner-user-id": "altare_12345"},
)
```

---

## 7. Response formats

### 7.1 OpenAI response

Normal response follows the standard OpenAI Chat Completions shape:

```json
{
  "id": "chatcmpl-qronos_req_<id>",
  "object": "chat.completion",
  "created": 1797920000,
  "model": "claude-haiku-5.5",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "content": "OK"
      },
      "finish_reason": "stop"
    }
  ],
  "usage": {
    "prompt_tokens": 534,
    "completion_tokens": 3,
    "total_tokens": 537
  }
}
```

Streaming response (`"stream": true`) returns standard SSE:

```text
data: {"id":"chatcmpl-...","object":"chat.completion.chunk","choices":[{"delta":{"content":"OK"},"finish_reason":null}]}

data: {"id":"chatcmpl-...","object":"chat.completion.chunk","choices":[{"finish_reason":"stop"}],"usage":{...}}

data: [DONE]
```

Parse until `data: [DONE]` or the HTTP stream closes.

### 7.2 Anthropic response

Normal response follows the Anthropic Messages shape:

```json
{
  "id": "msg_qronos_<id>",
  "type": "message",
  "role": "assistant",
  "model": "claude-haiku-5.5",
  "content": [
    {
      "type": "text",
      "text": "OK"
    }
  ],
  "stop_reason": "end_turn",
  "usage": {
    "input_tokens": 10,
    "output_tokens": 2
  }
}
```

Streaming response uses Anthropic SSE events such as:

```text
event: message_start
data: {...}

event: content_block_start
data: {...}

event: content_block_delta
data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"..."}}

event: message_stop
data: {...}
```

Use the standard Anthropic SDK stream parser if possible.

### 7.3 Useful response headers

Every inference response includes a request ID. Use it when contacting Qronos support:

```http
x-request-id: qronos_req_<id>
```

Anthropic endpoints also return:

```http
request-id: qronos_msg_<id>
x-request-id: qronos_msg_<id>
x-qronos-credit-balance: <value>
x-qronos-credit-charge: <value>
x-qronos-latency-ms: <value>
x-qronos-ttft-ms: <value>
```

For `/v1/chat/completions`, credit/latency headers are returned only when the request includes `x-qronos-debug: true` (or `x-debug: true`). Do not depend on these headers for billing; use Qronos usage reports.

---

## 8. Error formats

### OpenAI endpoint error shape

```json
{
  "error": {
    "message": "Human-readable message",
    "type": "invalid_request_error",
    "param": null,
    "code": "error_code"
  }
}
```

`type` is `rate_limit_error` for HTTP 429 and `server_error` for HTTP 5xx.

### Anthropic endpoint error shape

```json
{
  "type": "error",
  "error": {
    "type": "invalid_request_error",
    "message": "Human-readable message"
  }
}
```

Anthropic error `type` can be `invalid_request_error`, `authentication_error`, `permission_error`, `rate_limit_error`, `overloaded_error`, or `api_error`.

### Partner and platform errors

| HTTP | Code / type | Meaning | Retry? |
|---:|---|---|---|
| 400 | `partner_user_required` | Missing or invalid `x-partner-user-id` | No, fix request |
| 400 | `invalid_messages` / `invalid_request_error` | Bad request format / messages / model field | No, fix request |
| 401 | `invalid_api_key` / `authentication_error` | Missing, invalid, revoked key | No, fix key |
| 401 | `partner_signature_invalid` / `authentication_error` | Missing, expired, or wrong HMAC signature | No, fix signing |
| 402 | `insufficient_credits` / `permission_error` | Partner PAYG balance or Token Plan tokens cannot cover the request | No, top up |
| 403 | `partner_model_not_allowed` / `permission_error` | Model is not in Altare's allowed list | No, choose allowed model |
| 404 | `model_not_supported` | Unknown or retired model | No, fix model ID |
| 429 | `partner_rate_limit_exceeded` | Partner RPM limit reached | Yes, backoff |
| 429 | `partner_user_rate_limit_exceeded` | Per-end-user RPM limit reached | Yes, backoff |
| 429 | `partner_queue_full` | Partner concurrency queue is full | Yes, backoff |
| 429 | `provider_unavailable` / `rate_limit_error` | Upstream provider returned 429 | Yes, backoff |
| 503 | `partner_queue_timeout` | Request waited too long for a concurrency slot | Yes, backoff |
| 503 | `model_unavailable` | Model temporarily unavailable | Yes, backoff |
| 503 | `provider_unavailable` / `api_error` / `overloaded_error` | Provider failed or timed out | Yes, backoff |
| 503 | `platform_maintenance` / `overloaded_error` | Platform maintenance | Yes, backoff |

For limiter errors (`partner_rate_limit_exceeded`, `partner_user_rate_limit_exceeded`, `partner_queue_full`, `partner_queue_timeout`) Qronos sends:

```http
retry-after: <seconds>
```

Retry policy recommendation:

- Retry only `429`, `500`, `502`, `503`, `504`, and network timeouts.
- Use exponential backoff with jitter.
- Respect `retry-after` when present.
- Do not retry `400`, `401`, `402`, `403`, `404`.
- For streaming, do not automatically retry after response bytes have started.

---

## 9. Rate limits, concurrency, and queue behavior

Current Altare limits:

| Limit | Value | Notes |
|---|---:|---|
| Partner requests/minute | `6000` | All Altare requests across the active key(s) |
| Partner max concurrent | `200` | In-flight requests until response finishes/closes |
| Per-end-user requests/minute | `60` | Keyed by exact `x-partner-user-id` |
| Per-end-user max concurrent | `3` | Keyed by exact `x-partner-user-id` |
| Queue max size | `500` | Waiting requests when concurrency is full |
| Queue max wait | `10000 ms` | After this, request gets `503 partner_queue_timeout` |

### Important: limits are per partner account, not per key

Rate limits and concurrency limits are configured on the **partner account**. All active partner keys under Altare share the same:

- partner RPM (`6000`)
- partner max concurrent (`200`)
- partner queue size (`500`)
- partner queue wait (`10000 ms`)

Per-end-user limits (`60 RPM`, `3 concurrent`) are keyed by the exact `x-partner-user-id` value. If the same end user is sent through the PAYG key and the Token Plan key, the limits apply to the same end-user identity.

Per-key billing source and per-key rate limits are different features. Currently:

- Billing source = **per key**
- Rate/concurrency limits = **per partner account**

If Altare needs separate rate limits for PAYG and Token Plan keys, Qronos must add a key-level limit feature.

Behavior:

- Windows are 60 seconds.
- Concurrency is released when the response finishes or the client disconnects.
- Streaming requests hold a concurrency slot until the stream ends.
- When concurrency is full, Qronos queues the request up to `queueMaxWaitMs`.
- When queue size exceeds `queueMaxSize`, Qronos returns `429 partner_queue_full`.
- Partner keys bypass normal IP rate limits, normal account rate limits, Discord verification, tier gating, and daily coding-token refresh.
- Partition traffic across many distinct `x-partner-user-id` values to avoid the per-user limits of 60 RPM / 3 concurrent.

---

## 10. Billing model

### Billing source is selected per partner API key

Each partner API key stores its own billing source:

- `payg` → uses the linked account's PAYG USD balance
- `token_plan` / `coding_plan` → uses the linked account's Token Plan coding tokens
- Legacy keys without a per-key value inherit the partner account default (`partner_accounts.billingKeyGroup`)

To let Altare use both balances at the same time:

1. Qronos Admin → Partners → Altare AI → API keys
2. Create a key with billing source **PAYG** (for example `Altare PAYG`)
3. Create a second key with billing source **Token Plan** (for example `Altare Token Plan`)
4. Give each key to Altare separately. Altare chooses the key per request; each key only spends its own balance.

### Current mode for the existing Altare key: PAYG

The existing `Altare AI server key` has no per-key override, so it inherits Altare's current partner default `billingKeyGroup = payg`.

- Altare has one linked Qronos account (`jingxo148@gmail.com`).
- All requests using the PAYG key reserve and settle against that account's PAYG balance.
- Each request reserves the maximum estimated cost before the provider call.
- On completion, Qronos charges the actual token cost and returns unused reservation.
- If the request fails before completion, the reservation is released with zero charge.
- If balance cannot cover the reservation, Qronos returns `402 insufficient_credits`.
- Qronos reports `usage_events` per request with `partnerId`, `partnerEndUserId`, `partnerApiKeyId`, model, tokens, charge, status, and outcome.
- Qronos Admin → Partners → Altare AI shows usage totals, by-model breakdown, daily totals, and top end users.

### Token Plan key mode

Requests sent with a key whose billing source is `token_plan` or `coding_plan`:

- Use the linked account's coding-token balance.
- Deduction is `used tokens × model token multiplier`.
- Model multipliers are configured by Qronos (for example Opus models can be 5x, GPT-6 Astra/Sol 3x, GPT-6 Luna 2x; standard models default to 1x).
- Partner traffic does not receive the normal daily coding-token refresh.
- Token Plan quotas are not enforced per Altare end user inside Qronos; Altare must track and limit each user's quota on its side.

---

## 10.1 Partner observability, metrics, and live logs

### Qronos Admin → Partners (per-partner usage)

For each partner account the admin panel shows:

- total requests, tokens, charge, provider errors
- usage by model
- top end users (`x-partner-user-id`)
- daily usage summary

Raw attribution is stored on every usage row in `usage_events`:

- `partnerId`
- `partnerEndUserId`
- `partnerApiKeyId`
- model, tokens, charge, status, outcome, request ID

### Qronos Admin → Metrics (runtime observability)

Global runtime metrics are implemented and shown in the admin **Metrics** tab and in Prometheus `/metrics`:

- inference request count and status counts
- p50 / p95 / p99 request latency
- p50 / p95 / p99 streaming TTFT
- provider concurrency queue wait
- **partner limiter queue wait**
- **partner limit rejection count**
- provider HTTP errors, provider 429 share and per-inference rate
- Redis errors
- DB pool acquire wait and active/idle/waiting counts
- process uptime

Notes:

- Runtime metrics are currently **global per app instance**, not split by partner ID.
- They reset on container restart.
- Prometheus `/metrics` is private-network only unless `METRICS_TOKEN` is configured.
- Per-partner runtime dashboards or labeled Prometheus series are not implemented yet.

### Qronos Admin → Live requests (per-request live log)

The admin live request monitor receives SSE events and stores a recent snapshot. Partner requests show:

- partner name / partner ID
- `x-partner-user-id`
- billing source badge (`PAYG` or `Token Plan`)
- model, provider, tokens, latency, TTFT, outcome, errors, request ID

The live log can be searched by partner name, partner end-user ID, request ID, user, model, provider, or error text.

For partner-specific dashboards or exported reports, Qronos admin can use the Partners usage panel or export from `usage_events`.

---

## 11. Idempotency and retries

Qronos creates a new request ID for every HTTP call.

There is no partner idempotency-key parameter today. Therefore:

- If Altare retries a request after a timeout, Qronos may treat it as a new request.
- Retrying a request that already reached the provider can result in duplicate usage/charge.
- Recommended retry rules:
  - Retry connection failures and `429`/`503` with backoff.
  - Do not blindly retry a request after a long timeout where the provider may have completed.
  - Keep Altare-side deduplication/request tracking where duplicate billing matters.
- Streaming requests should be retried only if the connection failed before any response bytes were received.

---

## 12. Operational limits and timeouts

- Qronos provider response-start timeout: up to about `120 seconds` depending on model/provider.
- Qronos stream idle timeout: about `120 seconds`.
- JSON body limit on Qronos Express layer: about `12 MB` by default (`QRONOS_JSON_BODY_LIMIT`), Caddy allows up to `50 MB`.
- For large multimodal payloads, avoid unnecessary base64 duplication and keep request bodies small.
- Set Altare HTTP client timeouts generously for streaming requests, for example `120–180 seconds` with proper abort handling.

---

## 13. Security requirements for Altare

1. Store the partner API key and signing secret in server-side secret storage only.
2. Never expose the partner key in browser JavaScript, mobile apps, public config, source maps, screenshots, or logs.
3. Use HTTPS only.
4. Enable HMAC signing before production (currently off; Qronos will generate and send the signing secret).
5. Rotate keys periodically:
   - Qronos creates a new key.
   - Altare deploys the new key.
   - Qronos revokes the old key.
6. Use a stable, pseudonymous `x-partner-user-id` per end user.
7. Do not reuse one `x-partner-user-id` for many users. Per-user limits and usage attribution depend on it.
8. Validate and log request IDs (`x-request-id`) for troubleshooting; never log full prompts or secrets unless required by your own policy.
9. Monitor `402` (low balance), `429` (rate/queue), and `503` (provider) errors on Altare side.

---

## 14. Quick setup checklist for Altare AI

### Environment variables on Altare server

```env
QRONOS_BASE_URL=https://api.qronos.me
QRONOS_PARTNER_API_KEY=qr_pt_<received-from-qronos>
QRONOS_PARTNER_SIGNING_SECRET=<received-from-qronos-when-signing-enabled>
```

### Implementation checklist

- [ ] Store key and signing secret in server secret manager.
- [ ] Implement stable `x-partner-user-id` mapping for every Altare user.
- [ ] Choose endpoint: OpenAI `/v1/chat/completions` or Anthropic `/v1/messages`.
- [ ] Send `Authorization: Bearer <partner-key>` or `x-api-key: <partner-key>`.
- [ ] Send `x-partner-user-id` on every inference request.
- [ ] If signing enabled, compute fresh HMAC-SHA256 signature per request.
- [ ] Parse both normal JSON and SSE streaming responses.
- [ ] Handle `retry-after` and retry only retryable statuses with backoff.
- [ ] Show user-friendly errors for 402, 429, 503.
- [ ] Enforce Altare's own per-user token/monthly quotas.
- [ ] Test with allowed model `claude-haiku-5.5` first.

### Acceptance test matrix

1. Normal non-stream OpenAI request → `200`, valid completion.
2. Normal non-stream Anthropic request → `200`, valid message.
3. Streaming OpenAI request → `200`, SSE chunks end with `[DONE]`.
4. Streaming Anthropic request → `200`, valid Anthropic SSE events.
5. Missing `x-partner-user-id` → `400 partner_user_required`.
6. Invalid key → `401 invalid_api_key`.
7. Model not in Altare allowlist → `403 partner_model_not_allowed`.
8. HMAC enabled and wrong signature → `401 partner_signature_invalid`.
9. HMAC enabled and correct signature → `200`.
10. Many requests for one end user above 60 RPM → `429 partner_user_rate_limit_exceeded`.
11. Usage visible in Qronos Admin → Partners → Altare AI.

---

## 14.1 Frequently asked questions / setup doubts

### Q: Do I send the API key and HMAC secret both to Altare?

Yes. Altare needs both:

- Partner API key (`qr_pt_...`) to identify the partner and charge the billing balance.
- Signing secret to calculate `x-partner-signature` on every request.

Send them through separate secure messages or a password manager. Do not paste them into tickets, public chat, logs, or documents. If either secret is exposed, rotate it immediately.

### Q: Can Altare use one key for both PAYG and Token Plan?

No. Create a separate key for each billing source:

- `Altare PAYG` key → spends PAYG balance
- `Altare Token Plan` key → spends coding tokens

Both keys use the same signing secret and share the same partner account limits. Altare chooses which key to send on each request.

### Q: Do PAYG and Token Plan keys have separate rate limits?

Not currently. All keys under the Altare partner account share the partner RPM, concurrency, queue size, and queue wait configured in Qronos Admin → Partners → Altare AI. Per-end-user limits are keyed by `x-partner-user-id` and are also shared across Altare keys.

### Q: What exactly does HMAC sign?

Current signing string:

```text
${x-partner-timestamp}.${x-partner-user-id}
```

It does not sign the request body or model name. HTTPS protects the body in transit. The timestamp must be within 5 minutes of Qronos server time.

### Q: Why do I get `401 partner_signature_invalid`?

Check:

- `requireSignature` is enabled
- `x-partner-timestamp` is Unix seconds, not milliseconds
- timestamp is within ±300 seconds of real time
- `x-partner-signature` signs the exact same `x-partner-user-id` sent in the header
- signature is 64 lowercase hex characters
- secret has no extra spaces or newline when copied

### Q: Why do I get `400 partner_user_required`?

Either `x-partner-user-id` is missing, empty, too long, or contains a character outside `A-Z a-z 0-9 . _ : @ -`, or it does not start with a letter or digit.

### Q: What should we use for `x-partner-user-id`?

Use a stable, pseudonymous Altare user ID. Recommended: `altare_<internal_user_id>` or `altare_<uuid>`. Do not change it between requests; it is used for per-user limits and usage reports. Qronos does not look up Altare users or require them to exist in Qronos.

### Q: Who enforces monthly token limits for each Altare user?

Altare does. Qronos enforces partner RPM / concurrency / queue, per-end-user RPM / concurrency, allowed model list, and partner wallet balance. Qronos does **not** enforce a monthly token budget per Altare end user. Altare must track and limit each user's quota in its own system.

### Q: What happens if Altare has no balance?

Qronos returns `402 insufficient_credits` when the selected key's balance cannot cover the maximum reservation. Top up PAYG or coding tokens and retry. Check whether the request used the PAYG key or the Token Plan key.

### Q: What if an Altare user is deleted or changes ID?

No delete API is needed. Stop sending the old ID and use the new stable ID. If the same human gets a new ID, Qronos treats them as a new end user for per-user limits and usage.

### Q: Can Altare send requests from multiple servers with the same key?

Yes. The key is server-side only; any Altare backend server can use it. All servers share the same partner account limits.

### Q: How do I rotate keys or signing secret without downtime?

1. Create a new key in Qronos Admin (pick PAYG or Token Plan).
2. Deploy the new key to Altare.
3. Revoke the old key once traffic moved.
4. For signing secret: generate a new secret, update Altare, then old secret stops working immediately. Coordinate the switch during a short window.

### Q: Can we use the same signing secret for both keys?

Yes. Signing secret is partner-level. Both PAYG and Token Plan keys use the same secret.

### Q: What request ID do we give Qronos support?

Send `x-request-id` from the response headers, or the `id` from the JSON response. For streaming, capture `x-request-id` from the response headers before reading SSE.

### Q: What should Altare do on 429 or 503?

Use exponential backoff with jitter and respect `retry-after` when present. Do not retry 400, 401, 402, 403, 404. Do not automatically retry a streaming request after bytes have started.

### Q: Are there unsupported OpenAI/Anthropic fields?

Use standard fields shown in sections 6 and 7. Qronos sanitizes/normalizes some fields before upstream. If a provider rejects a field, remove unsupported optional fields and retry only invalid-request cases with a corrected payload.

---

## 14.2 Minimal production integration checklist

- [ ] Store `QRONOS_PARTNER_API_KEY_PAYG`, `QRONOS_PARTNER_API_KEY_TOKEN_PLAN`, and `QRONOS_PARTNER_SIGNING_SECRET` server-side only
- [ ] Select key by intended billing source
- [ ] Generate fresh timestamp + HMAC per request
- [ ] Send `x-partner-user-id` on every inference request
- [ ] Use exact allowed model IDs
- [ ] Handle JSON and SSE responses
- [ ] Map 402, 429, 503 to user-friendly quota/retry messages
- [ ] Retry only safe statuses with backoff and `retry-after`
- [ ] Enforce Altare per-user quotas in your own database
- [ ] Log `x-request-id` for support, never log keys/secrets/prompts
- [ ] Run acceptance test matrix before ramping traffic

---

## 15. Qronos internal reference (for Qronos operators)

### Main files

| File | Responsibility |
|---|---|
| `server/partners.ts` | Partner accounts, API key creation/revoke, signing secret, usage summary |
| `server/partnerGateway.ts` | Key detection, `x-partner-user-id` parsing, HMAC verification, limiter adapter |
| `server/partnerLimiter.ts` | Partner + per-user RPM/concurrency/queue limiter with Redis/memory fallback |
| `server/partnerContext.ts` | Per-request AsyncLocalStorage partner context |
| `server/partnerWallet.ts` | Redis PAYG + Token Plan wallet reservation, idempotent settlement queue, batched DB flush |
| `server/redisSharedState.ts` | Shared Redis client, sliding windows, partner/provider concurrency leases |
| `server/openaiGateway.ts` | `/v1/chat/completions` partner integration |
| `server/anthropicGateway.ts` | `/v1/messages` partner integration |
| `server/observability.ts` | Runtime metrics (latency, TTFT, queue wait, 429s, Redis errors, DB pool wait) |
| `server/providerCapacityConfig.ts` | Admin provider concurrency/queue settings |
| `client/src/components/admin/partners/PartnerSection.tsx` | Admin partner UI |
| `scripts/ensure-partner-tables.mjs` | Additive partner table/column migration script |

### Database tables

- `partner_accounts` — partner workspace config: linked `userId`, status, billing group, allowed models, signing settings, limits, notes
- `partner_api_keys` — hashed partner keys (`qr_pt_...`), prefix, label, billingKeyGroup override, status, lastUsedAt, revokedAt
- `usage_events` — partner attribution columns `partnerId`, `partnerEndUserId`, `partnerApiKeyId`

### Redis keys

- `qronos:v1:partner:<partnerId>:rpm` — partner RPM sliding window
- `qronos:v1:partner:<partnerId>:user:<endUserId>:rpm` — per-user RPM window
- `qronos:v1:partner:<partnerId>:active` — partner concurrency leases
- `qronos:v1:partner:<partnerId>:user:<endUserId>:active` — per-user concurrency leases
- `qronos:v1:partner:<partnerId>:waiting` — waiting queue counter
- `qronos:v1:pw:<userId>` — partner wallet hash fields: `balance`, `active`, `pending`, `tokens`, `pendingTokens`
- `qronos:v1:pw:settlements` — queued PAYG/token settlements for batch DB flush
- `qronos:v1:pw:settled:<requestId>` — settlement idempotency key (1-hour TTL)
- `qronos:v1:provider:<slug>:<slot>:active` — provider key concurrency leases

### Admin operations

Admin panel → **Partners**:

- View/edit partner status, billing group, allowed models, limits
- Create/revoke partner API keys
- Generate/rotate signing secret and enable/disable HMAC requirement
- View usage summary, by-model, daily, top end users

Admin panel → **Capacity**:

- Global and per-provider concurrency limits and queue wait limits

Admin panel → **Metrics**:

- Live latency, TTFT, provider/partner queue waits, provider 429 rate, Redis errors, DB pool wait

---

## 16. Handover items from Qronos to Altare AI

Deliver separately over a secure channel:

- [ ] Production or staging partner API key(s) (`qr_pt_...`) — one PAYG key and/or one Token Plan key
- [ ] Signing secret (if HMAC enabled)
- [ ] Confirmation of allowed models
- [ ] Confirmation of limits and billing mode
- [ ] Qronos support contact / escalation channel
- [ ] This document

Do **not** send:
- Qronos admin passcode
- Qronos database/Redis credentials
- Qronos internal provider API keys
- Any other partner's key or data
