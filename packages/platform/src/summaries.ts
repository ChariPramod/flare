import { withTenant } from '@flare/db';
import type { Sql } from '@flare/db';
import type { Tenant } from '@flare/shared';

export async function suppressionSummary(sql: Sql, tenant: Tenant) {
  return withTenant(sql, tenant, async (tx) => {
    const reasons = await tx<
      { reason: string; count: number }[]
    >`select reason,count(*)::int as count from suppressions group by reason order by count(*) desc,reason`;
    return { total: reasons.reduce((sum, row) => sum + row.count, 0), reasons: [...reasons] };
  });
}

export async function requestSummary(sql: Sql, tenant: Tenant) {
  return withTenant(sql, tenant, async (tx) => {
    const classes = await tx<
      { status_class: number; count: number }[]
    >`select status/100 as status_class,count(*)::int as count from request_logs where created_at>now()-interval '24 hours' group by status/100 order by status/100`;
    return {
      window_hours: 24,
      total: classes.reduce((sum, row) => sum + row.count, 0),
      classes: [...classes],
    };
  });
}

export async function pendingInvites(sql: Sql, tenant: Tenant) {
  return withTenant(
    sql,
    tenant,
    (tx) =>
      tx`select distinct on (email) id,email,role,expires_at from invites where accepted_at is null and expires_at>now() order by email,expires_at desc`,
  );
}
