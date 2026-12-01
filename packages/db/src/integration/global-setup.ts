import { execFileSync } from 'node:child_process';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { TestProject } from 'vitest/node';
import { bootstrap, setPassword } from '../admin.js';
import { migrationDataSource } from '../data-source.js';

declare module 'vitest' {
  export interface ProvidedContext {
    adminUrl: string;
    ownerUrl: string;
    runtimeUrl: string;
  }
}

/** Testcontainers looks only in standard places, so follow the Docker CLI (Colima and others). */
function useActiveDockerContext() {
  if (process.env.DOCKER_HOST) return;
  const format = ['--format', '{{.Endpoints.docker.Host}}'];
  const host = execFileSync('docker', ['context', 'inspect', ...format], {
    encoding: 'utf8',
  }).trim();
  if (!host.startsWith('unix://')) return;
  process.env.DOCKER_HOST = host;
  // The path inside the Docker VM, where the cleanup container mounts it.
  process.env.TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE ??= '/var/run/docker.sock';
}

export default async function setup(project: TestProject) {
  useActiveDockerContext();
  const container = await new PostgreSqlContainer('postgres:16-alpine').start();
  const url = (user: string, password: string) =>
    `postgresql://${user}:${password}@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;
  const adminUrl = container.getConnectionUri();
  await bootstrap(adminUrl);
  await setPassword(adminUrl, 'app_owner', 'owner-test');
  await setPassword(adminUrl, 'app_runtime', 'runtime-test');

  const migrations = await migrationDataSource(url('app_owner', 'owner-test')).initialize();
  await migrations.runMigrations();
  await migrations.destroy();

  project.provide('adminUrl', adminUrl);
  project.provide('ownerUrl', url('app_owner', 'owner-test'));
  project.provide('runtimeUrl', url('app_runtime', 'runtime-test'));
  return async () => {
    await container.stop();
  };
}
