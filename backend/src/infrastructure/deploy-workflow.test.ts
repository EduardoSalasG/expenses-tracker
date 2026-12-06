import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const workflowPath = resolve(process.cwd(), '..', '.github', 'workflows', 'deploy-backend-docker.yml');
const composePath = resolve(process.cwd(), 'compose.production.yaml');

describe('backend deployment workflow', () => {
  it('deploys only the API with an embedded scheduler and rejects legacy polling workers', () => {
    const workflow = readFileSync(workflowPath, 'utf8');
    const compose = readFileSync(composePath, 'utf8');
    const remoteRuns = workflow.match(/docker compose run --rm --no-deps[^\n]*/g) ?? [];

    expect(remoteRuns).toHaveLength(3);
    expect(remoteRuns.every((command) => command.includes('-T'))).toBe(true);
    expect(remoteRuns.every((command) => command.includes('--interactive=false'))).toBe(true);
    expect(workflow).toContain('test -f dist/infrastructure/in-process-queue-scheduler.js');
    expect(workflow).toContain('wake_on_demand_queues_registered');
    expect(workflow).toContain('Legacy polling worker is still running after deploy.');
    expect(workflow).toMatch(/docker compose up -d --force-recreate --remove-orphans --pull never expenses-tracker-backend\s/);
    expect(workflow).not.toContain('docker compose up -d --force-recreate --remove-orphans --pull never expenses-tracker-backend expenses-tracker-inbound-worker expenses-tracker-push-worker');
    expect(workflow).toContain('https://${{ env.PUBLIC_API_HOST }}/push/public-key?release=${{ github.sha }}');
    expect(workflow).toContain('Public API did not expose the configured Push enrollment key.');

    expect(compose).toContain('expenses-tracker-backend:');
    expect(compose).not.toContain('expenses-tracker-inbound-worker:');
    expect(compose).not.toContain('expenses-tracker-push-worker:');
  });
});
