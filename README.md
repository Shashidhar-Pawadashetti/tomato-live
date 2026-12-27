# Tomato Live

India AI Open · Round 2 · Software Engineer (Backend) · Build

[Live API](https://tomato-live-dispatch.captivatinglace16.chatgpt.site) · [API reference](https://tomato-live-dispatch.captivatinglace16.chatgpt.site/docs) · [OpenAPI 3](https://tomato-live-dispatch.captivatinglace16.chatgpt.site/openapi.json) · [Health](https://tomato-live-dispatch.captivatinglace16.chatgpt.site/health) · [Architecture](ARCHITECTURE.md)

A JavaScript Worker handles orders, signed mock payments, GPS updates and server-sent events. D1 stores the dispatch queue and enforces capacity. The same request handler runs locally on Node and SQLite without installing dependencies. This repository contains the application source, migration and tests. The hosted build bundles index.js as the Worker entry point.

## Run locally

Use Node 24. Run these commands from the project directory.

```sh
cp .env.example .env
npm start
```

Open http://localhost:3000/docs. Run the following in a second terminal.

```sh
npm test
npm run simulate
npm run simulate -- http://localhost:3000 300 100
```

The simulator creates a fresh group, issues location pings, places and pays for orders, dispatches them, and performs pickup and delivery. It asserts unique assignments and the capacity bound. Its default is 200 orders and 100 riders. Use synthetic data only. Each actor creation call defines an isolated dispatch area, so create all participating actors together. Tokens last 24 hours.

## API walkthrough

Send JSON. For protected routes use Authorization with the value `Bearer <token>`. All errors have the shape `{"error":{"code":"CONFLICT","message":"..."}}`.

1. POST /api/eval/actors with `{"riders":2,"restaurants":1,"customers":1,"near":{"lat":12.9716,"lng":77.5946},"rider_capacity":2}`. Save the id and token from each group. Each rider starts at near. Post fresh coordinates every five seconds.
2. POST /api/riders/:id/location as that rider with `{"lat":12.973,"lng":77.59}`. Server time determines freshness.
3. POST /api/orders as the customer with a unique Idempotency-Key header and `{"restaurant_id":"<id>","items":[{"name":"Dosa","price":125,"quantity":2}],"delivery_location":{"lat":12.99,"lng":77.61}}`. A positive total may replace priced items. The mock checkout trusts supplied prices. Delivery defaults to the restaurant location. Reusing a customer key with changed input returns 409.
4. POST /api/payments/webhook with `{"id":"evt-1","type":"payment.succeeded","data":{"order_id":"<id>","amount":250}}`. Amount and total must use the same units. Sign the timestamp, a dot and the original request bytes with HMAC-SHA256 using WEBHOOK_SECRET. Send `X-Signature: t=<unix seconds>,v1=<hex digest>`. See simulate.js for executable signing code. The hosted environment uses the evaluator's test secret. Payment marks the order paid. Restaurant acceptance remains a separate action.
5. POST /api/orders/:id/status as the restaurant with `{"status":"ACCEPTED"}`, then `{"status":"READY"}`. Poll GET /api/riders/:id/offers as each rider. A successful poll can return an empty array while the worker runs.
6. POST /api/riders/:id/offers/:offerId/accept as the offered rider. POST the PICKED_UP and DELIVERED statuses as the assigned rider. GET /api/orders/:id returns the latest snapshot.
7. As the customer, start tracking before pickup with `curl -N -H "Authorization: Bearer $TOKEN" "$BASE/api/orders/$ID/track"`. Each SSE data frame is a JSON snapshot including status, rider_location, eta_seconds and eta_minutes. Reconnect with the same header to get the latest state. Terminal states close the stream.
8. POST /api/support/ask as the customer with `{"order_id":"<id>","question":"Why is it late?"}`. Try "Where is my order?" as well. The API returns the tool names and an operational delay category. Missing order_id uses the customer's latest order.

Customers and restaurants can cancel before READY. Restaurants or admins can also cancel an unassigned READY order. Admin JWTs are minted offline by a trusted operator using the token function in auth.js with their own JWT_SECRET and role admin. Test actors cannot issue admin credentials.

## Deployment and limits

For a separate Cloudflare deployment, create D1, enter its ID in wrangler.toml, apply schema.sql, and set JWT_SECRET and WEBHOOK_SECRET with Wrangler secrets. Use at least 32 random bytes for JWT_SECRET. Deploy with Wrangler. Set ENABLE_EVAL=false outside isolated evaluation environments. Support and actor generation are rate limited. No real payments, identities or routing services are connected.

The simulator is a functional concurrency check. Local throughput depends on hardware and cannot establish production capacity. See ARCHITECTURE.md for queue wake-ups, retries and scale limits.
