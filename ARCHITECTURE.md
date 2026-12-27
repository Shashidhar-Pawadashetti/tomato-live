# Tomato Live architecture


## Components

```mermaid
flowchart TD
  C["Customer, restaurant and rider"] --> A["HTTP API and JWT checks"]
  P["Mock payment provider"] --> H["Raw body HMAC check"]
  A --> D[("D1 orders and actors")]
  H --> D
  A -->|"Background wake-up"| W["Dispatch worker"]
  W -->|"Claim due jobs and reserve capacity"| D
  D -->|"Order and latest GPS fix"| S["SSE tracking and ETA"]
  S --> C
  D --> T["Authorized support tools"]
  T --> C
```

## Data model

| Table | Key and purpose | Consistency rule |
| --- | --- | --- |
| actors | id identifies a customer, restaurant or rider. zone scopes the evaluation group. lat, lng and seen hold one location. | Only the rider token for the row can update that GPS fix. |
| orders | id identifies the delivery. customer and restaurant reference actors. rider identifies the accepted assignment. | Unique customer and idem pair, unique non-null payment and offer IDs. |
| orders as queue | offered identifies the candidate. offer is a unique random handle. due is the deadline in epoch milliseconds. | READY with no assigned rider and due at or before the database clock is eligible for dispatch. |
| limits | key identifies an actor or evaluation client. window is the UTC minute and hits counts calls. | Atomic upsert resets or increments the fixed window. |

## Trade-offs

A single SQL writer gives each capacity decision a consistent view. It can become a bottleneck across cities. Grouping jobs by area is the starting point for sharding. Co-locating the queue and order removes an extra broker and the need for a cross-system transaction. In return, the live deployment depends on wake-ups from incoming activity. A dedicated scheduled consumer would bound idle retry latency. The separate Wrangler example includes a once-per-minute recovery trigger. The hosted deployment uses the request-triggered background worker.


## Write path

HTTP → JWT verification and role check → SQLite or D1 statement → JSON response. The mock payment path authenticates raw bytes instead. Only the customer and restaurant on an order, the assigned rider and a trusted admin can read it. The tracking endpoint further restricts access to customer and admin.

The state graph is PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED. Payment must be confirmed before ACCEPTED. Cancellation ends the flow. Status writes compare the previously read state and rider in the UPDATE predicate. A cancellation racing an acceptance therefore cannot silently overwrite a new assignment.

A unique index on (customer, idem) identifies retries. A sorted JSON payload detects key reuse with a changed body. A payment is a single conditional write with a unique event ID, exact total, five-minute signature window and empty previous payment. Invalid signatures return 401. Duplicate events return 409 without repeating fulfillment.

## Dispatch worker and concurrency

READY commits a durable job as part of the same row. The queue index is (zone, status, rider, due). A null rider and a due time in the past mean the job is visible. There is no gap between the state write and queue insertion. The request schedules an independent background task with waitUntil. This task reads up to 24 jobs and executes one guarded reservation statement per job in a transactional batch.

The worker looks for fresh riders in the same evaluation area. A latitude range narrows candidates before a squared, longitude-adjusted distance calculation. Within 5 km the nearest rider with space wins, with ID as the tie breaker. A busy queue or repeated unsuccessful attempts expands the radius to 10 km. An unanswered offer deprioritizes the last candidate on retry.

**Why two riders cannot win.** An order has one offer slot and one assigned rider field. Each reservation rechecks READY, null rider and the deadline inside the write. SQLite serializes writes. Accept atomically matches the exact rider, offer and unexpired deadline, sets rider and clears the offer. All competing accepts lose their predicate.

**Why capacity holds.** The reservation statement counts active READY and PICKED_UP assignments plus unexpired reservations before choosing a candidate. An acceptance checks the active count again and exchanges its reservation for an assignment. DELIVERED releases capacity. The race test starts overlapping workers and duplicate accepts.

**After timeout.** At 30 seconds the database clock makes the old offer invisible and invalid even if no worker is running. The next dispatch pass can replace it. A late accept gets 409 and should fetch offers again. The hosted worker wakes on READY, location pings, polling, terminal transitions and unassigned order reads. Without traffic retries can wait until the next wake-up. The standalone Node server also scans every 500 ms. A missed wake-up loses no queue state.

## Tracking and support

Only the latest GPS fix is kept per rider. A ping overwrites one indexed row using receipt time. The freshness predicate excludes riders silent for 60 seconds without a cleanup scan. The nearby index starts with area, role and latitude. Two hundred pings per second would correspond to 1,000 riders sending one every five seconds. Actual limits depend on index maintenance, dispatch reads and the single writer. Large fleets could split areas geographically and use a dedicated geo index with a TTL.

SSE reads one joined snapshot per second per listener and suppresses unchanged payloads. Slow clients use stream backpressure. Intermediate states can coalesce between reads. Reconnect returns the current snapshot. ETA uses great-circle distance, a 1.25 road factor, 6 m/s and a stage buffer. Before pickup it includes the trip to the restaurant. It does not model traffic or multiple stops.

A small local Naive Bayes intent classifier distinguishes location and delay questions. Authorized tools fetch the order, compute tracking and classify the observed stage. A template uses these values verbatim. No tool has access to actual traffic or kitchen conditions. UNKNOWN preserves uncertainty when a specific delay cannot be established.

## Code map

| File | Responsibility |
| --- | --- |
| index.js | Routing, role checks, error envelope |
| auth.js | JWT, payment verification, test actors |
| orders.js | Idempotency, state changes, snapshots, ETA |
| dispatch.js | Queue, proximity, reservation, acceptance |
| tracking.js | SSE lifecycle |
| support.js | Intent model and tools |
| local.js | Node HTTP and SQLite adapter |
| simulate.js | End-to-end load driver |
| flow.test.js | Integration and failure cases |
