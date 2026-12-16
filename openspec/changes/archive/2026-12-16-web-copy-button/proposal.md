# A copy icon on code blocks, quotes and cards in the web chat

## Why

Taking a command, a snippet or a ticket's text out of the web chat means selecting it by hand, and a long code block
scrolls. Every chat a person compares this one with puts a copy button on a code block.

## What changes

- **Code blocks and quotes.** Every fenced or indented code block and every quote the web chat renders from markdown
  carries a copy icon in its top right corner: an answer's, a memory file's, a ticket's.
- **Cards.** The cards with content (a ticket, a proposal, a held message, an agent question, a session panel) carry
  the same icon; the background notice does not.
- **The copy.** A click copies the block's text as it is shown, without the icon, and says "Copied".

## What does not change

Slack and Teams: their chats are not ours to draw (Block Kit has no button on a code block). The CSP: the icon is
CSS, the click is the page's script, nothing inline. The rendered text stays escaped.

## Not built

A plugin (`markdown-it-code-copy`): it wants an icon font and inline styles the CSP refuses, and covers code blocks
only.
