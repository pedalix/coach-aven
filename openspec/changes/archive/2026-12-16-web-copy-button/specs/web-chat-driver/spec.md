## ADDED Requirements

### Requirement: Blocks copy whole

The web chat SHALL draw a copy icon on every code block and quote it renders from markdown and on every card with
content. A click on it SHALL put the block's text as shown, without the icon, on the clipboard and say so.

#### Scenario: A code block in an answer

- **WHEN** Mira opens an answer with a fenced `ts` block and presses its copy icon
- **THEN** the clipboard holds the block's code and nothing else, and the page says "Copied"

#### Scenario: A ticket's card

- **WHEN** Mira presses the copy icon of a ticket's card
- **THEN** the clipboard holds the card's text as shown — the ticket, its summary and description — and not the
  buttons below the card

#### Scenario: Inline code and the background notice

- **WHEN** an answer holds `inline` code, and a turn shows the background notice
- **THEN** neither carries a copy icon
