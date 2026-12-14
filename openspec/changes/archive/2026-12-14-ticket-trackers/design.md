# Design

- **D1. Credentials belong to the installation, routing to the project.** One token per tracker in `.env`, as YouTrack
  has it. Rejected: credentials per project — no installation needs two accounts of one tracker yet.
- **D2. The write-up's text stays in the product**, in two versions the driver chooses between. It carries the rules
  "change nothing" and "only what you saw"; copies in each installation would drift. What is special to a project is in
  its own prompt, which every session gets.
- **D3. One loop per tracker.** A tracker that fails never holds up another, and its failure is reported under its name.
- **D4. One record per ticket, in the store that exists.** Its key stays the ticket's id (`GLACIER-42` and an Asana gid
  cannot collide); a new `tracker` field says whose it is, absent meaning YouTrack. No migration.
- **D5. A file's address may expire.** Asana's is good for about two minutes and a sandbox may need longer to wake, so
  the reference carries a way to ask again, used right before the download. The token is never sent to the file host.
