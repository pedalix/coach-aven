import type { ProjectConfig } from '../projects.js';
import { INPUT } from './profile.js';

export function sample(): ProjectConfig {
  return {
    slug: 'field',
    driver: 'ssh-docker',
    webRoom: false,
    repos: ['Example/field'],
    sandbox: { mounts: ['/srv/input:' + INPUT + ':ro'] },
    ensemble: {
      operator: 'local',
      revision: 'a'.repeat(40),
      limits: { members: 4, parallel: 2, minutes: 30, turns: 24, tokens: 100000 },
      checks: ['browser'],
      members: [
        { name: 'one', agent: 'claude', role: 'Observer', task: 'Observe.' },
        { name: 'two', agent: 'codex', role: 'Analyst', task: 'Measure.' },
      ],
    },
  };
}
