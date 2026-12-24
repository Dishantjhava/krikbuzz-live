# Krikbuzz Live architecture · Day 1

## Day 2, Milestone 1 · Redis infrastructure

The HTTP path below still handles every delivery. Docker Compose runs Redis alongside PostgreSQL. A local Node check connects through port 56379, subscribes on a unique test channel and publishes a probe through a second connection. The check disables automatic retries so connection failures surface promptly. There is no Redis connection in the application startup path.

Future gateways will subscribe to match notifications so each can reach its own fans. Redis Pub/Sub only sends messages to current subscribers. A disconnected gateway can miss a notification even when publication succeeds. PostgreSQL keeps the committed score and sequence history needed for replay. Recovery and live publication are future work.

## Running system

```text
React views → useMatch → GET /api/matches ───────┐
Ball history ────────→ GET /api/matches/:id/balls│
Account dialog ──────→ signup / login / me ──────┤
                                                 ▼
Timer or admin request → advance() → Fastify + PostgreSQL
                                       │
                            lock one due match
                            apply deliver() once
                            insert ball and update state
                            commit both changes
```

The database supplies the clock and owns the durable state. Each server checks for work approximately every 150 ms. A due match is selected with `FOR UPDATE SKIP LOCKED`. The winning transaction schedules the next delivery 2.5 seconds ahead. Other checks skip a locked or no-longer-due row. A failed transaction leaves the previous state intact. The next check can retry.

No separate worker or queue is required to run this version. While the process is stopped, the clock does not generate history. A restart resumes on the next due ball. A slow or unavailable database can break the three-second target.

## Persistent records

| Table      | Key                              | What it preserves                                                                                         |
| ---------- | -------------------------------- | --------------------------------------------------------------------------------------------------------- |
| users      | UUID and unique normalized email | Display name, Argon2id password hash and current role.                                                    |
| matches    | Text ID, currently demo          | Next due time and a JSONB snapshot with sequence, round, first sequence of the round and innings figures. |
| balls      | Match ID and increasing sequence | A delivery event including players, outcome, runs, resulting total, round, innings and timestamp.         |
| migrations | SQL filename                     | Which versioned database changes have run.                                                                |

An indexed match-and-sequence lookup makes replay straightforward. The small JSONB snapshot avoids folding every previous ball for a new spectator. SQL aggregates across many players or innings may eventually benefit from dedicated projections. No history is purged on a loop. An explicit request from zero can grow large over time.

## HTTP contracts

| Route                               | Behavior                                                                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| GET /api/health                     | Returns the required status object. This is a process health check.                                                |
| POST /api/auth/signup               | Accepts email, password and name. Returns token and user. Duplicate email returns 409.                             |
| POST /api/auth/login                | Accepts email and password. Returns token and user. Invalid credentials return 401.                                |
| GET /api/auth/me                    | Resolves an existing bearer token to the current user and role.                                                    |
| GET /api/matches                    | Returns matches with state and up to 48 recent events from the current round.                                      |
| GET /api/matches/:id/balls?since=80 | Returns every stored event after 80 in ascending sequence order.                                                   |
| POST /api/matches/:id/simulate      | An authenticated admin may request one due tick of the continuously running demo. If no tick is due, ball is null. |

The server issues an eight-hour signed token containing the user ID. The browser keeps it in sessionStorage for reloads in the same tab. Signing out clears this tab’s copy. Immediate token revocation and hardened browser session handling are future work. A role change is effective on the next protected request because the role is read from PostgreSQL. Login and signup limits are per instance today.

## Trade-offs to explain

The simulator uses one-run wides, no-balls or byes, regular batting outcomes and bowled dismissals. A free hit prevents a bowled dismissal. Five bowlers rotate. There are no run-outs, injury substitutions, rain rules or super overs. India always bats first. This is a controlled simulation for testing.

The frontend requests snapshots roughly once per second. It can miss the one-second fan delivery target, and 100,000 polling viewers could approach 100,000 HTTP requests per second. The next milestone will replace this transport with a standard WebSocket hub. Subscribe and buffer first, replay stored sequences through a captured boundary, then drain the buffer in order. Redis Pub/Sub will notify gateways across instances. PostgreSQL will remain the recovery source. A 50-client delivery report is required before claiming competition performance.
