# Architecture

## Request and event flow

```mermaid
flowchart LR
  Customer --> API["Express API · JWT / validation"]
  Restaurant --> API
  Rider --> API
  Provider["Mock payment provider"] --> API
  API --> DB[("PostgreSQL")]
  DB --> Queue["dispatch_jobs"]
  Queue --> Worker["Async dispatch worker"]
  Worker --> DB
  API --> SSE["Authenticated SSE stream"]
  SSE --> Customer
  API --> Support["Intent classifier and order tools"]
  Support --> DB
```

One deployable keeps API, dispatch, support and tracking in separate modules. PostgreSQL is the source of truth; process memory is not used for assignment correctness. In standalone mode the worker is kicked every three seconds. On Vercel, incoming traffic starts a bounded background worker through `waitUntil`.

## Data model

```mermaid
erDiagram
  ACTORS ||--o| LOCATIONS : sends
  ACTORS ||--o{ ORDERS : participates
  ACTORS ||--o{ OFFERS : receives
  ORDERS ||--o{ OFFERS : has
  ORDERS ||--o| DISPATCH_JOBS : queues
  ORDERS ||--o{ PAYMENT_EVENTS : receives
```

| Table | Main fields and constraints |
| --- | --- |
| actors | UUID, role, latitude/longitude, capacity, active, reserved; check active + reserved <= capacity, neither negative |
| locations | Rider ID (PK and FK), latitude, longitude, seen_at; coordinate and freshness indexes |
| orders | UUID, customer/restaurant/rider FKs, status, total, paid, pickup/drop coordinates, items, idempotency key, request hash, timestamps; unique customer + key |
| offers | UUID, order and rider FKs, state, expiry; partial unique indexes for one pending and one accepted offer per order |
| dispatch_jobs | Order ID (PK and FK), run_at; index on due time |
| payment_events | Provider event ID (PK), order FK, received_at |

Schema: [src/db.js](src/db.js).

## Order and payment lifecycle

```mermaid
stateDiagram-v2
  [*] --> PLACED
  PLACED --> ACCEPTED: payment succeeded
  ACCEPTED --> READY: restaurant
  READY --> PICKED_UP: assigned rider
  PICKED_UP --> DELIVERED: assigned rider
  PLACED --> CANCELLED
  ACCEPTED --> CANCELLED
  READY --> CANCELLED
```

Customers may cancel only their own placed orders; restaurant/admin cancellation is allowed before pickup. Restaurants own their preparation transitions, riders own their pickup/delivery transitions. The order row is locked during changes. Creation uses a unique customer/idempotency-key pair and a hash of the normalized request; same key with a different request is rejected.

Payment verification consumes the actual raw request bytes, checks the HMAC and five-minute signature window, verifies amount and inserts the provider's event ID once. The payment flag and event insert are transactional. Replay receives 409; a forged signature receives 401.

## Why dispatch is safe

1. The READY transaction also inserts a durable dispatch job. No rider selection runs synchronously in the status handler.
2. A worker claims a due job with `FOR UPDATE SKIP LOCKED`, locks the order and selects the nearest eligible rider. The query filters a bounding box, exact spherical distance, most recent ping, spare capacity and recently attempted riders.
3. The selected rider's actor row is locked. Adding a pending offer reserves a slot in the same transaction. The capacity check and partial unique offer indexes are database constraints, so concurrent instances cannot bypass them.
4. Accept locks the job, order and rider in that order, validates pending state and expiry, confirms the rider is online, converts reserved to active, assigns the rider and deletes the job. An acceptance racing the timeout or another acceptance cannot commit twice.
5. If an offer expires after 30 seconds, a worker marks it expired, releases the reservation and offers to another candidate. A late acceptance returns 409 even if the expiry job has not run. Recent candidates are excluded for two minutes.
6. Delivery or cancellation releases capacity. A job without an eligible candidate is retried after three seconds.

The nearest unlocked rider is chosen under contention, rather than blocking every worker on a single rider. Reservations mean a rider's advertised availability already accounts for unanswered offers.

## Location, tracking and support

Rider pings upsert a single indexed row per rider; every ping does not create history. A rider whose last ping is more than 60 seconds old is excluded from dispatch. At 100 riders, five-second pings imply roughly 20 writes/second. At larger city scale, partition location handling or move geospatial lookup to Redis GEO/PostGIS; monitor database writes and query latency before changing storage.

SSE returns the initial tracking snapshot, checks for changes roughly every second, emits only changed snapshots and sends heartbeats. Streams close around 51 seconds on Vercel and clients reconnect. ETA is calculated from distance with a road-factor and assumed average speed, with pickup allowance; unknown location or offline rider means unknown ETA.

Support uses a small trained Naive Bayes classifier to distinguish location and delay questions. It invokes `get_order`, `get_tracking` and `classify_delay`. The renderer uses the actual returned facts, so it does not generate arbitrary statuses. Delay reasons represent observed state, not guesses about traffic or restaurant conditions.

## Trade-offs and next steps

- **Worker uptime:** the durable queue survives function termination, but the Vercel worker has a 49-second execution window. Rider pings and offer polling kick it again. A dedicated always-running worker or managed queue consumer is the next step for zero-traffic retries.
- **Tracking fan-out:** the SSE gateway currently reads PostgreSQL per active subscription. Pub/sub would reduce repeated read load at city scale.
- **ETA accuracy:** straight-line distance is an approximation, not traffic-aware navigation. Use a routing provider once available.
- **Support scope:** classification is limited to the two required intents; no external generative model is used.
- **Capacity versus route optimization:** two slots are supported, but route-aware batching and surge assignment are not implemented.
- **Evaluation access:** actor generation and mock payment are intentionally enabled in the assessment deployment. They should be disabled in a normal deployment, with real identity provisioning and request rate limits.

The 300-order simulator validates the dispatch path in an isolated CI database. It does not establish a 50,000-orders/day production SLA.
