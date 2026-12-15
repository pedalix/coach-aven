import { test } from 'node:test';
import assert from 'node:assert/strict';
import { githubAuthFieldError, projectGitHub, type GitHubAccessConfig } from './githubaccess.js';

const token = { kind: 'token' as const, token: 'ghp_static' };
const app = { kind: 'app' as const, appId: '7', privateKey: 'KEY' };
const robin = { login: 'robin-example', email: '4242+robin-example@users.noreply.github.com' };
const both: GitHubAccessConfig = { github: token, githubCredentials: { token, app }, gitIdentity: robin };

test('no field, or the default credential named: the config itself, so nothing changes', () => {
  assert.equal(projectGitHub(both, undefined), both);
  assert.equal(projectGitHub(both, 'token'), both);
  const appOnly: GitHubAccessConfig = { github: app, githubCredentials: { app } };
  assert.equal(projectGitHub(appOnly, 'app'), appOnly);
});

test('"app" beside a default token: the App, and the hand-named account (the token\'s) left behind', () => {
  const p = projectGitHub(both, 'app');
  assert.deepEqual(p.github, app);
  assert.equal(p.gitIdentity, undefined);
  assert.deepEqual(p.githubCredentials, both.githubCredentials);
  assert.equal(both.github, token); // the installation's config is not touched
});

test('a credential the bot lost since the load: an error that names what is missing', () => {
  assert.throws(() => projectGitHub({ github: token, githubCredentials: { token } }, 'app'), /no GitHub App — GITHUB_APP_ID with a readable key/);
  assert.throws(() => projectGitHub({ github: app, githubCredentials: { app } }, 'token'), /no GITHUB_TOKEN/);
  assert.throws(() => projectGitHub({ github: { kind: 'none' } }, 'token'), /no GITHUB_TOKEN/);
});

test('the load check: absent or held → fine; otherwise the setting that is missing', () => {
  const env = { GITHUB_TOKEN: 'ghp', GITHUB_APP_ID: '7', GITHUB_APP_PRIVATE_KEY_PATH: 'app.pem' };
  assert.equal(githubAuthFieldError(undefined, {}), undefined);
  assert.equal(githubAuthFieldError('app', env), undefined);
  assert.equal(githubAuthFieldError('token', env), undefined);
  assert.equal(githubAuthFieldError('app', { GITHUB_APP_ID: '7', GITHUB_APP_PRIVATE_KEY: '---' }), undefined);
  assert.match(githubAuthFieldError('app', { GITHUB_TOKEN: 'ghp' })!, /GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY_PATH \(or GITHUB_APP_PRIVATE_KEY\) not set/);
  assert.match(githubAuthFieldError('app', { GITHUB_TOKEN: 'ghp', GITHUB_APP_ID: '7' })!, /GITHUB_APP_PRIVATE_KEY_PATH \(or GITHUB_APP_PRIVATE_KEY\) not set/);
  assert.match(githubAuthFieldError('token', { GITHUB_APP_ID: '7' })!, /needs GITHUB_TOKEN, which is not set/);
  assert.match(githubAuthFieldError('app', { GITHUB_AUTH: 'none' })!, /GITHUB_AUTH=none gives the bot none/);
  assert.match(githubAuthFieldError('App', env)!, /must be "app" or "token", got "App"/);
  assert.match(githubAuthFieldError(null, env)!, /got null/);
});
