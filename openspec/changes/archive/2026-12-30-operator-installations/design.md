## Context

The local web person opens the console. Their identity at a member node can differ for each
organisation. Membership identifies a node. A sign-in at the provider identifies a person
and their groups. The organisation key holder manages membership in the existing web dialogs.

## Decisions

1. Recheck the local operator and `see node` for every console read and mutation. Keep the
   independent Map and Node grants. Use the same operator predicate for links.
2. Build the directory locally. Only an explicit inspection sends a `see context` ask.
   Use the existing node link, binding the choice to the organisation, member and current
   sign-in. Never probe a peer by opening a page. An organisation without a provider still
   has local membership management on the key holder.
3. At the holder require a verified person in the current provider's operators group plus
   permission for that context. Select projects by their effective organisation. Construct
   a small allow-list of fields. Never forward a node picture or any chat content.
   Omit ambiguous slugs and host projects. Hide a local memory name that would identify
   another project outside the scope and make the incomplete list read only.
4. Send a reviewed connection edit as a versioned input on `change project`. A node without
   this operation refuses the input before writing. Recheck the context, current grant,
   version and eligible tool on the holder. Use the ordinary configuration writer and ledger.
   Timeout is an unknown outcome. Never retry a write automatically. The direct edit is
   limited to tools defined on the installation and in use or opened in this context.

## Model

The who is a local node operator and, at the holder, a verified group member. The what is a
context or one of its projects. The receiving node checks each rule on the ask. This realises
`pictureNeedsARuleTest` and `remoteOperatorTest` in `stories.qnt`, preserving `nothingWithoutARule`,
`organisationsDoNotMix`, `changesAreRecorded` and `onlyWhatIsPlugged`.

## Trade-offs

The directory reflects admissions and recent introductions, not a global index. Older nodes,
missing provider sign-ins and disconnected installations may be visible but cannot be inspected.
Keeping the response small avoids copying the most sensitive parts of a local console.
