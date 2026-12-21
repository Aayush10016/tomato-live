# Tomato Live

Order dispatch and tracking backend with a small operational frontend. Node 22+, Express, PostgreSQL, JWT, SSE. No Redis or in-process locks are required for correctness; PostgreSQL is the source of truth.

## Run locally

Create an empty PostgreSQL database, copy the environment template to .env, and set the connection string and a random JWT secret. The schema is created under a database advisory lock at startup.

    npm install
    node --env-file=.env src/server.js
    npm test

The HTTP API and dispatch worker are separate modules. Open http://localhost:3000/docs for the interactive OpenAPI specification, or the root URL to try a real test delivery. Set EVAL_ENABLED=true to allow evaluator actor generation. Do not enable that endpoint in a normal production environment.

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

## Dispatch correctness

1. READY commits an order and durable queue row together; HTTP responds without computing an assignment.
2. A worker claims due jobs via SELECT FOR UPDATE SKIP LOCKED. Each transaction locks job, then order, then rider. Candidates are filtered by freshness, availability and bounding-box radius; the final ranking uses spherical distance.
3. An outstanding offer reserves one slot. A CHECK constraint guarantees active + reserved <= capacity. The partial unique indexes prevent multiple pending or accepted offers per order.
4. Acceptance locks the same resources, checks expiry using the database clock, and atomically converts one reserved slot to an active slot, assigns the order, and removes the queue job. Late or repeated acceptance returns 409.
5. After 30 seconds the worker expires the offer, releases its reservation and tries the next nearest rider. Recent candidates are excluded for two minutes to rotate fairly. Delivery/cancellation releases capacity.
6. Location updates affect one row per rider, independent of reservation state, with location and freshness indexes. Pings older than 60 seconds are excluded. No location history is written at five-second intervals.

The standalone worker wakes every three seconds. On Vercel, waitUntil starts the background queue processor after the HTTP response; its bounded 49-second window is renewed on incoming pings, offer polling, READY and capacity releases. A dedicated continuously-running worker is recommended for unattended production retry during periods with no HTTP traffic.

## SSE tracking

Connect using an authenticated fetch or curl -N -H "Authorization: Bearer TOKEN" BASE/api/orders/ORDER_ID/track.

Each event is named tracking with JSON data containing order_id, status, rider_id, location (lat, lng, seen_at, online), eta_minutes. The service sends an initial snapshot, changes within approximately one second, heartbeat comments, and closes at 51 seconds (reconnect with the same token). It uses a direct distance estimate with 1.25 road factor, 22 km/h average speed and pickup allowance; ETA is unknown when the rider is offline/unassigned. This is a rough estimate, not a routing engine.

## Support

POST /api/support/ask with {"order_id":"UUID","question":"Where is my order?"}. A small trained Naive Bayes intent classifier plus a deterministic tool-based support pipeline fetches an authorized order, computes live tracking, and classifies a documented delay reason; the response renderer only uses those real facts. The tool trace names each invoked tool. No external LLM key is needed. This approach is deliberately bounded to order-position / delay questions rather than a general conversational agent.

## Testing and simulator

    npm test
    BASE_URL=http://localhost:3000 npm test
    BASE_URL=http://localhost:3000 npm run simulate -- 200 100

PowerShell: set $env:BASE_URL = 'http://localhost:3000' before the commands. The integration test runs parallel idempotency requests, forged and duplicate webhooks, payment and transition checks, multiple simultaneous acceptances, and capacity assertions. The simulator seeds independent actors, sends moving rider pings and attempts real dispatches/deliveries. It fails on duplicate assignment or incomplete deliveries. Use an isolated database for integration tests.

## Deployment

Vercel hosts the static frontend and Express function. Configure DATABASE_URL (a dedicated PostgreSQL/Neon pooled URL), JWT_SECRET (random), PAYMENT_WEBHOOK_SECRET=whsec_aiopen_r2_test, EVAL_ENABLED=true. Do not commit real database credentials or JWT secrets.

Figma design: https://www.figma.com/design/MMYt8KT4jcDaznGXVUU0ZX
