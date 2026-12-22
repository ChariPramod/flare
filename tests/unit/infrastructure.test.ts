import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

type Service = { image?: string; platform?: string; profiles?: string[]; ports?: string[] };
const compose = parse(readFileSync('docker-compose.yml', 'utf8'), { merge: true }) as {
  services: Record<string, Service>;
};
const services = Object.entries(compose.services);

describe('deployment boundaries', () => {
  it('starts one server, one dashboard and what they need', () => {
    const names = services.filter(([, service]) => !service.profiles).map(([name]) => name);
    expect(names.sort()).toEqual([
      'flare-migrate',
      'flare-server',
      'flare-web',
      'mailpit',
      'minio',
      'minio-init',
      'postgres',
    ]);
    expect(compose.services['flare-migrate']?.image).toBe(compose.services['flare-server']?.image);
  });
  it('keeps the bundled Postal server off and on its only published architecture', () => {
    const postal = services.filter(([name]) => name.startsWith('postal'));
    expect(postal).toHaveLength(6);
    for (const [name, service] of postal) {
      expect(service.profiles).toEqual(['postal']);
      if (name === 'postal-mariadb') continue;
      expect(service.image).toBe('ghcr.io/postalserver/postal:3.3.7');
      expect(service.platform).toBe('linux/amd64');
    }
  });
  it('keeps the database internal and binds published ports to loopback', () => {
    expect(compose.services.postgres?.ports).toBeUndefined();
    for (const [, service] of services)
      for (const port of service.ports ?? []) expect(port.startsWith('127.0.0.1:')).toBe(true);
  });
});
