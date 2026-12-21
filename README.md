# Tomato Live

A food-delivery backend that assigns ready orders to nearby riders, handles signed payment events, and streams the customer's delivery status and ETA. The operations desk is a working demo of the API, not a separate mock application.

- [Live application](https://tomato-live-roan.vercel.app)
- [OpenAPI / Swagger](https://tomato-live-roan.vercel.app/docs)
- [Architecture and trade-offs](ARCHITECTURE.md)
- [AI usage log](AI_USAGE.md)

## Local setup

Requirements: Node.js 22 or newer and PostgreSQL (a local instance or a hosted database). Create an empty database named `tomato` and copy [`.env.example`](.env.example) to `.env`. Set the connection string and a strong random JWT signing secret.

```sh
npm install
node --env-file=.env src/server.js
```

Open http://localhost:3000. The database tables and indexes are created on startup. The OpenAPI document is available at /openapi.json and Swagger UI at /docs.

| Environment variable | Purpose |
| --- | --- |
| DATABASE_URL | PostgreSQL connection string |
| JWT_SECRET | Random signing secret, kept outside Git |
| PAYMENT_WEBHOOK_SECRET | Signing key; use the published test fixture in the template for this evaluation |
| EVAL_ENABLED | Set to true for evaluator actors and the demo payment route; false outside the sandbox |
| DISPATCH_RADIUS_KM | Search radius (defaults to 10 km) |
| PORT | Local server port (defaults to 3000) |

## Test logins and the live demo

No fixed username or password is needed. Open the live application and use **Simulate delivery** to generate independent test actors and run a delivery through the real endpoints.

For API testing, create your own customer, restaurant and riders. Example:

```sh
curl -X POST https://tomato-live-roan.vercel.app/api/eval/actors \
  -H 'Content-Type: application/json' \
  -d '{"riders":2,"restaurants":1,"customers":1,"near":{"lat":26.92,"lng":75.79},"rider_capacity":2}'
```

The response contains each actor's ID and its JWT, plus rider capacity. Use the corresponding JWT as `Authorization: Bearer <token>` for protected routes. Tokens expire in 24 hours. There is no public admin-token generator; for local admin testing an operator can sign an HS256 JWT with the local secret, issuer `tomato-live`, UUID subject and role `admin`.

## Feature status

| Requirement | Status |
| --- | --- |
| M1 JWT roles, input validation and consistent errors | Implemented |
| M2 State machine, cancellation and idempotent creation | Implemented |
| M3 Indexed location upserts, offline after 60 seconds | Implemented |
| M4 Durable queue, nearest-rider offer, expiry and capacity | Implemented; Vercel worker has a bounded runtime |
| M5 SSE tracking and live ETA | Implemented; ETA is a distance estimate |
| M6 Signed payment webhook and replay prevention | Implemented |
| M7 Support using real order tools and delay classification | Implemented with a trained intent classifier, not an LLM |
| G1 Dispatch race integration tests | Implemented |
| G2 Moving-rider simulator | Implemented |
| Bonus route batching, surge and rate limiting | Not implemented |

## Main contract

All protected requests use Authorization: Bearer <token>. Actor generation returns independent signed JWTs for each generated rider, restaurant and customer. Admin tokens can be issued by the operator with the same HS256 secret, issuer tomato-live, a UUID subject and role admin.

| Method | Endpoint | Role |
| --- | --- | --- |
| POST | /api/eval/actors | Eval flag only |
| POST | /api/orders | Customer; Idempotency-Key required |
| POST | /api/orders/:id/status | Restaurant, assigned rider, admin or owner customer (cancellation only) |
| POST | /api/riders/:id/location | Rider / admin |
| GET | /api/riders/:id/offers | Rider / admin |
| POST | /api/riders/:id/offers/:offerId/accept | Rider / admin |
| GET | /api/orders/:id | Order participants / admin |
| GET | /api/orders/:id/track | Order participants / admin |
| POST | /api/payments/webhook | Signed provider request |
| POST | /api/support/ask | Customer / admin |
| GET | /api/ops/snapshot | Anonymous aggregate counts only |

Order creation payload: restaurant_id (UUID), total (number), optional pickup and dropoff (objects with lat and lng), optional items. If coordinates are omitted the seeded restaurant/customer location is used. A different payload with the same customer/key returns 409. Status payload: {"status":"READY"}; legal state transitions are PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED. Restaurant/admin may cancel before pickup; customers may cancel while PLACED. Payment must succeed before ACCEPTED. Errors follow {"error":{"code":"...","message":"..."}}.

The signed webhook verifies HMAC-SHA256 on the raw request bytes prefixed with the timestamp and dot, constant-time signature comparison, timestamp window 5 minutes, amount match and unique payment event ID. Valid duplicate event IDs return 409 without applying payment twice.

## Testing

Keep the local server running. Unit tests run with `npm test`; the integration test needs a reachable server and the evaluator flag enabled.

```sh
BASE_URL=http://localhost:3000 npm test
BASE_URL=http://localhost:3000 npm run simulate -- 200 100
BASE_URL=http://localhost:3000 npm run simulate -- 300 100
```

On PowerShell, set `$env:BASE_URL = 'http://localhost:3000'` before running the npm commands. Run these against an isolated evaluation database, not a shared production database.

The GitHub Actions workflow sets up PostgreSQL, runs the unit and integration suite and runs a 300-order/100-rider simulation. The [21 December run](https://github.com/Aayush10016/tomato-live/actions/runs/50856645432) passed five tests and delivered all 300 simulated orders in six seconds in its isolated environment. This is a CI result, not a production throughput claim.

## Tracking and support

Connect to the tracking stream with an authenticated HTTP client, for example `curl -N -H "Authorization: Bearer TOKEN" BASE/api/orders/ORDER_ID/track`. Events are named `tracking` and include the order ID, status, rider ID, rider location and ETA in minutes. Reconnect when the stream closes after approximately 51 seconds.

Use `POST /api/support/ask` with `{"order_id":"UUID","question":"Where is my order?"}` or a delay question. The tools are `get_order`, `get_tracking` and `classify_delay`; the returned answer and reason are derived from the authorized order.

## Deployment

The hosted demo uses a Vercel Express function and PostgreSQL. Set the environment variables described above in Vercel. The evaluator hook must remain enabled for the assessment. The webhook signing key in the supplied brief is a public test fixture, not a production credential. Do not commit real JWT signing keys, database connection strings or .env files.

For the dispatch transaction, worker lifecycle, data model and known limitations, see [ARCHITECTURE.md](ARCHITECTURE.md).

The development assistance and paraphrased requests are recorded in [AI_USAGE.md](AI_USAGE.md).
