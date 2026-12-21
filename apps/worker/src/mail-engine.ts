import type { Sql } from '@flare/db';

export const MAIL_ENGINE_LEASE_SECONDS = 30;

export async function holdMailEngine(sql: Sql, engine: string) {
  const held =
    await sql`insert into mail_engine(id,engine,renewed_at) values(1,${engine},now()) on conflict(id) do update set engine=excluded.engine,renewed_at=excluded.renewed_at where mail_engine.engine=excluded.engine or mail_engine.renewed_at<now()-${MAIL_ENGINE_LEASE_SECONDS}*interval '1 second' returning engine`;
  return held.length === 1;
}
