# An installation's own surfaces are one party

## Why

A project listed in the `workspaces` block under the installation's own Slack workspace and its own web chat (or its
WhatsApp number) counted as shared by two tenants, and lost its `messaging` configuration: its agent could no longer
ask other agents. Two surfaces of one installation are one party, not two clients.

## What changes

The shared-project check counts the installation's own tenants (the home of each of its surfaces) as one party; a
project is shared only when another workspace lists it too. The chat's first load at start skips the check, because
the surfaces have not resolved their homes yet, and loads again with it once they have. The inventory takes the own
tenants from the settings.

## What does not change

A project two workspaces of different parties share still gets no `messaging`. The log line is the same.
