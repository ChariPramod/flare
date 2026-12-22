import type { Sql } from '@flare/db';

export interface ConfiguredTransport {
  id: string;
  kind: string;
}

const ENGINE_LEASE_SECONDS = 30;

export async function platformHealth(sql: Sql, configured: ConfiguredTransport[] | null) {
  return sql.begin('read only', async (tx) => {
    await tx`set local statement_timeout='10s'`;
    const [engine] =
      await tx`select engine,renewed_at,renewed_at>now()-make_interval(secs=>${ENGINE_LEASE_SECONDS}) as active from mail_engine where id=1`;
    const [mail] = await tx`
      select count(*) filter(where due)::int as waiting,
        coalesce(extract(epoch from now()-min(due_at) filter(where due)),0)::float8 as oldest_seconds,
        count(*) filter(where status='held')::int as held,
        count(*) filter(where status<>'held' and not due and claim_id is null)::int as scheduled,
        count(*) filter(where claim_id is not null)::int as in_progress,
        (select count(*)::int from messages where status='failed' and delivery_finished_at>now()-interval '1 hour') as failed_last_hour
      from (select status,claim_id,greatest(next_attempt_at,scheduled_at) as due_at,
          claim_id is null and status<>'held' and next_attempt_at<=now() and scheduled_at<=now() as due
        from messages where delivery_finished_at is null and status in ('queued','scheduled','held','sent','delivery_delayed')) m`;
    const [webhooks] = await tx`
      select count(*) filter(where due)::int as waiting,count(*)::int as pending,
        coalesce(extract(epoch from now()-min(next_attempt_at) filter(where due)),0)::float8 as oldest_seconds
      from (select d.next_attempt_at,w.enabled and d.next_attempt_at<=now() as due
        from webhook_deliveries d join webhook_endpoints w on w.id=d.endpoint_id where d.status='pending') d`;
    const [received] = await tx`
      select count(*)::int as waiting,
        coalesce(extract(epoch from now()-min(created_at)),0)::float8 as oldest_seconds
      from inbound_messages where status='pending'`;
    const attempts = await tx`
      select instance_id,count(*)::int as attempts,count(*) filter(where status='accepted')::int as accepted,
        count(*) filter(where status in ('transient_failure','permanent_failure','ambiguous'))::int as failed,
        max(started_at) as last_attempt_at,
        (array_agg(error order by started_at desc) filter(where error is not null))[1] as last_error
      from transport_attempts where started_at>now()-interval '1 hour' and instance_id is not null group by instance_id`;
    const routes =
      await tx`select id,revision,name,traffic_class,transport_instances from mail_routes where disabled_at is null and verified_at is not null order by name,revision`;
    const alerts = await tx`
      select a.id,a.kind,a.message,a.created_at,o.id as org_id,o.name as organization,e.name as environment,
        count(*) over()::int as total
      from operation_alerts a join organizations o on o.id=a.org_id
      join environments e on e.id=a.environment_id and e.org_id=a.org_id
      where a.resolved_at is null order by a.created_at desc limit 50`;
    const known = new Map((configured ?? []).map((item) => [item.id, item.kind]));
    const ids = new Set([
      ...known.keys(),
      ...routes.flatMap((route) => route.transport_instances as string[]),
    ]);
    const transports = [...ids].sort().map((id) => {
      const recent = attempts.find((row) => row.instance_id === id);
      const failed = Number(recent?.failed ?? 0);
      const accepted = Number(recent?.accepted ?? 0);
      const state = !configured
        ? 'unknown'
        : !known.has(id)
          ? 'missing'
          : !recent
            ? 'idle'
            : !failed
              ? 'working'
              : accepted
                ? 'degraded'
                : 'failing';
      return {
        id,
        kind: known.get(id) ?? null,
        state,
        accepted_last_hour: accepted,
        failed_last_hour: failed,
        last_attempt_at: recent?.last_attempt_at ?? null,
        last_error: recent?.last_error ?? null,
        routes: routes
          .filter((route) => (route.transport_instances as string[]).includes(id))
          .map((route) => `${route.name} (revision ${route.revision})`),
      };
    });
    return {
      checked_at: new Date().toISOString(),
      engine: engine ?? null,
      mail,
      webhooks,
      received,
      transports,
      alerts: {
        open: Number(alerts[0]?.total ?? 0),
        latest: alerts.map(({ total: _total, ...alert }) => alert),
      },
    };
  });
}
