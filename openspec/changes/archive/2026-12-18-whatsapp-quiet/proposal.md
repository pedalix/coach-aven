# WhatsApp shows no machinery

## Why

On WhatsApp the working message read as noise: progress lines ("preparing the sandbox…") edited over and over, then
"✅ Done — answer below" before the answer. In a messenger a person expects what a person does: "typing…", then the
reply. And the account's phone, which shows every chat the bot holds, rang for each of them.

## What changes

- **No working message.** While a turn works, the chat shows WhatsApp's own "typing…" (renewed every 10 s) and 👀 on
  the person's message. The answer is a new message; 👀 is taken off; no ✅ (❌ stays for a failure). A long turn
  shows nothing more: no background notice. `/cancel` and `/steps` still reach the running turn.
- **A turn recovered after a restart** still delivers its answer.
- **Online while connected** (`markOnlineOnConnect`): WhatsApp then sends the account's phone no notifications.

## What does not change

Agent questions, decided cards, errors and "canceled" are still messages; other surfaces are untouched.

## Not built

Deleting the working message after the answer: WhatsApp leaves "This message was deleted" in its place.
