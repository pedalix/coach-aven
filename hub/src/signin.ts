// The hub's sign-in page (OpenSpec `organisation-membership`, design D5): the ONE return address, beside loopback,
// that an organisation registers with its provider for every node. A provider sends the person's browser here with
// the authorization code and a state `<installation>.<random>`; the page names that installation and asks the person
// to go on; only then is the answer handed to that installation's live connection (hub.ts). Pure: what a request
// carries, and the three pages. The Worker (index.ts) answers the question alone, so a request nobody confirmed wakes
// no object.
//
// The question is the one guard of a sign-in that crosses machines. The node compares no addresses (D9), so whoever
// follows a sign-in address somebody else started would hand that person their membership on the node: here they
// are told which node they are signing in on before any code moves. A confirmation counts only from the page's own
// form: a field in the body of a POST, which a provider's answer never carries, whether it arrives as a redirect or
// posted (`response_mode=form_post`). Whoever can forge that field holds the code already, and could hand it over
// without this page.
//
// Nothing is kept: the code lives in the request and in the page's hidden field, and no line names it.
import { parseSignInAnswer, signInNode, type SignInAnswer } from '../../src/messaging/protocol.js';

/** The page's own field: present, with this value, only in the form the question page renders. */
export const CONFIRM_FIELD = 'go';
export const CONFIRM_VALUE = 'on';
/** The most a posted answer may be: a code of 4 KiB, a state, an issuer, and their names. */
export const SIGNIN_BODY_MAX = 16 * 1024;

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** The answer a request carries, from its query (a redirect) or its form (a posted answer, the page's own form). */
export const answerOf = (params: URLSearchParams): SignInAnswer | undefined =>
  parseSignInAnswer({ state: params.get('state') ?? undefined, code: params.get('code') ?? undefined, error: params.get('error') ?? undefined, iss: params.get('iss') ?? undefined });

/** Whether a form came from the question page: only then is anything handed on. */
export const confirmed = (form: URLSearchParams): boolean => form.get(CONFIRM_FIELD) === CONFIRM_VALUE;

const shell = (title: string, body: string): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:12vh auto;padding:0 1.25rem;color:#1c1c1c;background:#fafafa}h1{font-size:1.35rem}code,strong{overflow-wrap:anywhere}button{font:inherit;padding:.55rem 1.2rem;border:0;border-radius:.4rem;background:#1f5fd6;color:#fff;cursor:pointer}p.note{color:#555;font-size:.92rem}@media(prefers-color-scheme:dark){body{color:#e8e8e8;background:#161616}p.note{color:#aaa}}</style>
</head>
<body>
${body}
</body>
</html>
`;

/**
 * The question: which node this finishes a sign-in on, and that only the person who started it there goes on. The
 * form carries the answer back in its body, with the page's own field. Every value is escaped: the code and the
 * issuer are the provider's words, the state anybody's.
 */
export function questionPage(answer: SignInAnswer): string {
  const node = signInNode(answer.state)!;
  const hidden = (name: string, value: string | undefined): string => (value === undefined ? '' : `<input type="hidden" name="${name}" value="${esc(value)}">`);
  const failed = answer.error !== undefined ? `<p>The sign-in service answered that the sign-in did not complete (<code>${esc(answer.error)}</code>): going on tells the node so.</p>` : '';
  return shell(
    `Finish signing in on ${node}?`,
    `<h1>Finish signing in on <strong>${esc(node)}</strong>?</h1>
<p>This finishes a sign-in that was started on the node <strong>${esc(node)}</strong>. Whoever started it there will act on that node as the account you just signed in with.</p>
<p>Go on only if you started it yourself, in that node's chat or at its command line. If somebody sent you the address, close this page: nothing is passed on.</p>
${failed}<form method="post" action="/signin">${hidden('state', answer.state)}${hidden('code', answer.code)}${hidden('error', answer.error)}${hidden('iss', answer.iss)}<input type="hidden" name="${CONFIRM_FIELD}" value="${CONFIRM_VALUE}"><p><button type="submit">Go on</button></p></form>
<p class="note">This page keeps nothing. It passes the answer to that node only, and only when you go on.</p>`,
  );
}

/** The one page of every confirmed request, whatever became of it: it tells nobody which nodes are connected. */
export const donePage = (): string =>
  shell(
    'Passed on',
    `<h1>Passed on</h1>
<p>If the node is connected to this hub and waits for this sign-in, it has the answer now: its chat or its command line says the rest.</p>
<p>You can close this page.</p>`,
  );

/** A request that carries no answer a node could take: somebody opened the address by hand, or a state that names no node. */
export const nothingPage = (): string =>
  shell(
    'Nothing to finish here',
    `<h1>Nothing to finish here</h1>
<p>This address finishes a sign-in to an organisation: a sign-in service sends the browser here after a sign-in that a node started. Nothing that names such a sign-in came with this request.</p>
<p>Start the sign-in again where you started it: in the node's chat, or with <code>aven login</code> at its command line.</p>`,
  );

/** The headers of every answer here: nothing cached, nothing framed, no script, and no address of this page sent on. */
export const PAGE_HEADERS: Record<string, string> = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};
