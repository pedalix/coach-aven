## MODIFIED Requirements

### Requirement: A project is added by a change on its node
`add`, and the `undo` of one, SHALL be a `change` ask on `node`, so whoever may change the node may add a project to it. The organisation named by `in context:<org>` SHALL be a field of the edit, not the thing asked about: one the node holds, and, for an ask from another node, the one the ask is made in. Such an ask SHALL undo only the add of a project of that organisation.

#### Scenario: On the new machine
- **WHEN** Owen, the operator of `vm`, runs `aven add project:clientsite in context:bluefin repo:bluefin/clientsite plug tool:server/monitoring` there, and `server` opens `monitoring` to Bluefin
- **THEN** `vm`'s configuration has `clientsite` with that repository, `"organisation": "bluefin"`, `server/monitoring` in its `tools` and every other field at its default, and the answer says it is reached in the web room `#clientsite`

#### Scenario: A rule on a project is not enough
- **WHEN** a rule lets Sam change `shop` on `server`, and nothing more, and he types `/aven add project:clientsite in context:bluefin repo:bluefin/clientsite` in `server`'s chat
- **THEN** it is refused as a change of `node`, and nothing is proposed: an add is a change of the node, and a rule on a project covers that project and its sessions, not the node

#### Scenario: Changing a context is not adding to it
- **WHEN** Owen let Bluefin's operators change `context:bluefin` on `laptop`, and Mira asks from `server` to add `clientsite` there in `context:bluefin`
- **THEN** `laptop` answers `not allowed` and nothing is written: an add is a change of the node, which a rule on a context does not cover

#### Scenario: Not in another organisation's context
- **WHEN** a rule on `laptop` lets Bluefin's operators change `node`, and Mira asks from `server`, in Bluefin's name, to add `clientsite` in `context:harbor`
- **THEN** `laptop` refuses it and nothing is written: an add in Bluefin's name never lands in Harbor's context

#### Scenario: Not another organisation's project
- **WHEN** Owen added `harborsite` to Harbor's context on `laptop`, a rule there lets Bluefin's operators change `node`, and Mira asks from `server`, in Bluefin's name, to undo that add
- **THEN** `laptop` refuses it as for a project it does not have, and nothing is written

#### Scenario: From afar, never into the node's own organisation
- **WHEN** a rule on `laptop` lets Bluefin's operators change `node`, `laptop`'s own organisation is `laptop`, and Mira asks from `server`, in Bluefin's name, to add `clientsite` naming no context
- **THEN** `clientsite` is added with `"organisation": "bluefin"`, never into `laptop`'s own organisation
