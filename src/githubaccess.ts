// Which of the bot's GitHub credentials a project uses (OpenSpec project-github-auth). An installation may hold
// both a static token (GITHUB_TOKEN) and a GitHub App; without a word from the project the token wins, as it always
// did (config.ts, githubAuth). A project's `githubAuth` names the one it takes instead:
//   - "app"   → installation tokens minted per turn for the project's repositories only, commits and pull requests
//               by the App's bot user;
//   - "token" → the static token, commits by its owner.
// The field never invents access: naming a credential the bot has no settings for fails the load (boot and
// `/aven reload`), with the setting that is missing. Absent → the installation's default, so every installation
// without the field behaves, and prompts, byte for byte as before.
//
// GITHUB_BOT_LOGIN / GITHUB_BOT_USER_ID name the account of the DEFAULT credential (the one a project without the
// field uses — what they always named); a project that picks the other credential has its account asked from GitHub.
import type { Config, GitHubAuth } from './config.js';

export const PROJECT_GITHUB_AUTHS = ['app', 'token'] as const;
export type ProjectGitHubAuth = (typeof PROJECT_GITHUB_AUTHS)[number];

/** What a project's `githubAuth` lacks on this installation, from the bot's environment; undefined when it is usable
 *  (or absent). Checked at load, so a typo or a missing setting never surfaces as a failed turn. */
export function githubAuthFieldError(value: unknown, env: Record<string, string | undefined>): string | undefined {
  if (value === undefined) return undefined;
  if (!(PROJECT_GITHUB_AUTHS as readonly unknown[]).includes(value)) {
    return `githubAuth must be ${PROJECT_GITHUB_AUTHS.map((a) => `"${a}"`).join(' or ')}, got ${JSON.stringify(value)}`;
  }
  if (env.GITHUB_AUTH?.trim() === 'none') return `githubAuth "${String(value)}" needs a GitHub credential, and GITHUB_AUTH=none gives the bot none`;
  if (value === 'token') return env.GITHUB_TOKEN ? undefined : 'githubAuth "token" needs GITHUB_TOKEN, which is not set';
  const missing = [
    ...(env.GITHUB_APP_ID ? [] : ['GITHUB_APP_ID']),
    ...(env.GITHUB_APP_PRIVATE_KEY_PATH || env.GITHUB_APP_PRIVATE_KEY ? [] : ['GITHUB_APP_PRIVATE_KEY_PATH (or GITHUB_APP_PRIVATE_KEY)']),
  ];
  return missing.length ? `githubAuth "app" needs the GitHub App's settings, and ${missing.join(' and ')} not set` : undefined;
}

/** The credentials the bot holds, beside the default (config.ts): what a project's `githubAuth` picks from. */
export interface GitHubCredentials {
  app?: Extract<GitHubAuth, { kind: 'app' }>;
  token?: Extract<GitHubAuth, { kind: 'token' }>;
}

export type GitHubAccessConfig = Pick<Config, 'github' | 'gitIdentity'> & { githubCredentials?: GitHubCredentials };

/** The config a project's GitHub calls go through: `cfg` itself when the project names nothing or the default
 *  credential, else a copy whose `github` is the named credential and which names no account by hand. Throws when the
 *  bot lost the credential since the load (an App key that could not be read at boot). */
export function projectGitHub<C extends GitHubAccessConfig>(cfg: C, choice: ProjectGitHubAuth | undefined): C {
  if (!choice || cfg.github.kind === choice) return cfg;
  const auth = cfg.githubCredentials?.[choice];
  if (!auth) {
    throw new Error(
      choice === 'app'
        ? 'githubAuth "app": the bot has no GitHub App — GITHUB_APP_ID with a readable key (GITHUB_APP_PRIVATE_KEY_PATH or GITHUB_APP_PRIVATE_KEY)'
        : 'githubAuth "token": the bot has no GITHUB_TOKEN',
    );
  }
  const { gitIdentity: _byHand, ...rest } = cfg;
  return { ...rest, github: auth } as C;
}
