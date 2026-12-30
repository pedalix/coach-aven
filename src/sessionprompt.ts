// Keep a preview and a real open on the same path. The caller supplies only the resolved
// inputs, never a credential, a sandbox, a handle to an agent or an MCP connection.
import { createHash } from 'node:crypto';
import type { GitHubAuth } from './config.js';
import { reachableDependencyRepos } from './deps.js';
import { buildHostSystemPrompt, buildSystemPrompt, type SystemPromptInputs } from './prompt.js';
import type { ProjectConfig } from './projects.js';
import { bitbucketRepos } from './repohost.js';
import { resolveSandboxOptions } from './sandboxopts.js';

type Project = Pick<ProjectConfig, 'slug' | 'repos' | 'gitFlow' | 'sandbox' | 'systemPrompt'>;
export interface PromptContext {
  cwd: string;
  /** Present for a project on the machine, whose prompt never describes a container. */
  hostFilesRoot?: string;
  github: GitHubAuth['kind'];
  dependencies: string[];
  codex?: SystemPromptInputs['codex'];
  slackUrl?: string;
  sourcesEnabled?: boolean;
  messagingSend?: boolean;
  outbox?: boolean;
}

export function sessionPrompt(p: Project, ctx: PromptContext): string {
  const shared = {
    slug: p.slug, cwd: ctx.cwd, projectPrompt: p.systemPrompt, slackUrl: ctx.slackUrl,
    sourcesEnabled: ctx.sourcesEnabled, messagingSend: ctx.messagingSend, outbox: ctx.outbox,
  };
  if (ctx.hostFilesRoot !== undefined) return buildHostSystemPrompt({ ...shared, filesRoot: ctx.hostFilesRoot });
  return buildSystemPrompt({
    ...shared,
    repos: p.repos, gitFlow: p.gitFlow, codex: ctx.codex,
    packageRepos: reachableDependencyRepos(p.repos, ctx.dependencies),
    bitbucketRepos: bitbucketRepos(p.repos),
    noGitHub: ctx.github === 'none', githubApp: ctx.github === 'app',
    sandbox: resolveSandboxOptions(p.sandbox),
  });
}

// Never persist an instruction, user text, an attachment, a thread link or the contents of
// a ticket for inspection. A reattach keeps the fingerprints recorded at the actual open.
export const instructionVersion = (text?: string): string => createHash('sha256').update(text?.trim() ?? '').digest('hex');
export interface SessionVersion {
  at: string;
  project: string;
  system: string;
}
