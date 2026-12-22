export const webPort = Number(process.env.E2E_PORT ?? 4310);
export const fixturePort = webPort + 1;
export const webUrl = `http://localhost:${webPort}`;
export const fixtureUrl = `http://127.0.0.1:${fixturePort}`;
