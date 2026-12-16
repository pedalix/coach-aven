# Tasks

## 1. The icon

- [x] 1.1 `COPY_BUTTON` in `webformat.ts`; the `fence` and `code_block` rules wrap the block with it, a quote opens with it
- [x] 1.2 The cards with content in `webviews.ts` open with it; the background notice does not
- [x] 1.3 `app.css`: the icon by `::before`, shown on hover, always without hover
- [x] 1.4 `app.js`: a click copies its block's `innerText` and says "Copied"

## 2. Proof

- [x] 2.1 `webformat.test.ts`: a code block (fenced, indented) and a quote carry the icon, inline code does not
- [x] 2.2 The web snapshots re-recorded with the icon on the cards
