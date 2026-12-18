# Design — WhatsApp shows no machinery

## D1. A working message that is never sent

`post` of a status or background view sends nothing: it returns a reference `quiet:<boot>:<n>` (the boot part keeps a
reference kept across a restart from naming a new turn's), remembers the chat and the turn, and starts "typing…"
(`sendPresenceUpdate('composing')`, renewed every 10 s, stopped after two hours whatever happens). An update of that
reference with a status or background view shows nothing; any other view ends the turn — typing stops ("paused"),
the chat forgets the turn, and the view (the answer, "canceled", an error) is sent as a new message; the background
epitaph and a headline show nothing. An update of a `quiet:` reference this process does not know (a turn recovered
after a restart) sends what ends the turn and ignores the ticks.

## D2. Marks

`done` shows nothing; `working` (👀) is added and taken off as before; `failed` is ❌.

## D3. Silence on the phone

`markOnlineOnConnect: true`: the bot is online while connected, and WhatsApp does not notify the account's phone. The
phone still shows the chats; a phone of its own for the bot's SIM is the way to keep them off a person's phone.
