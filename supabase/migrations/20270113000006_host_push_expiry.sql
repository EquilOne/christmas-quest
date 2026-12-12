-- P-1550 (GH #40): host-audience push is authorized by the LIVE host code,
-- not by a device that once knew it. host_until is the sliding deadline,
-- aligned with the client's one-hour sliding host code: saved with the code
-- (host=true), renewed on every successful host op (touch-host-push), and
-- nulled when a device demotes itself (host=false). Delivery checks it at
-- send time, so a device whose host login ended — Lock, code TTL, or a
-- stale-code re-gate — stops receiving host-only alerts even if the browser
-- never wakes to demote itself. NULL is fail-closed: legacy rows and rows
-- saved without a code are not authorized until the next host op.
alter table public.push_subscriptions add column host_until timestamptz;
