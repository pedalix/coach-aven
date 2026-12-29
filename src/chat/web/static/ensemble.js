// The browser never decides admission. Commands point to the exact run, goal and request the
// operator saw. Keep drafts and scroll position across refreshes. Render every board value as text.
(() => {
  'use strict';
  const root = document.getElementById('ensemble');
  if (!root) return;
  const endpoint = '/api' + location.pathname;
  const csrf = document.querySelector('meta[name=csrf]').content;
  const el = (tag, cls, ...children) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    for (const child of children.flat()) if (child != null) node.append(child);
    return node;
  };
  const box = (cls, ...xs) => el('div', cls, ...xs);
  const label = (cls, text) => el('span', cls, text);
  const row = (...xs) => box('en-row', ...xs);
  const title = (text) => el('strong', 'en-title', text);
  const note = (text) => el('p', 'en-muted', text);
  const action = (name, fn, cls = '') => {
    const b = el('button', 'btn ' + cls, name);
    b.type = 'button';
    b.onclick = fn;
    return b;
  };
  const select = (name, items, current) => {
    const s = el('select');
    s.setAttribute('aria-label', name);
    for (const [k, v] of items) s.add(new Option(v, k));
    if (items.some(([k]) => k === current)) s.value = current;
    return s;
  };
  const field = (name, control) => el('label', 'en-field', label('', name), control);
  const input = (max, placeholder = '', value = '') => {
    const i = el(max > 150 ? 'textarea' : 'input');
    i.required = true;
    i.maxLength = max;
    i.placeholder = placeholder;
    i.value = value;
    return i;
  };
  const count = (n) => Number(n).toLocaleString();
  const stamp = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const date = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const family = (m) => (m.agent === 'claude' ? 'Claude Code' : 'Codex');
  const person = (n) => (n === 'human' ? 'You' : n === 'system' ? 'Aven' : n);
  const finished = (r) => r && ['accepted', 'closed'].includes(r.status);
  const badge = (text, tone = '') => label('en-tag ' + tone, text);
  const aria = (n, k, v) => {
    n.setAttribute('aria-' + k, v);
    return n;
  };
  const who = (n) =>
    label(
      'en-avatar en-' + (data?.run?.members.find((m) => m.name === n)?.agent || n),
      n === 'human' ? 'Y' : n === 'system' ? 'A' : n.slice(0, 2).toUpperCase(),
    );
  let data,
    current,
    offset = 0,
    events = [],
    tab = 'board',
    kind = 'discussion',
    actor = '',
    search = '';
  let loading = false,
    writing = false,
    epoch = 0,
    issue,
    pending,
    lastRender = '',
    timer;
  const drafts = new Map();
  const status = el('div', 'en-banner');
  status.setAttribute('role', 'status');
  status.hidden = true;
  const panel = box('en-body');
  const dialog = el('dialog', 'en-modal');
  root.replaceChildren(status, panel, dialog);
  function warn(text, retry) {
    status.hidden = !text;
    status.replaceChildren();
    if (text) status.append(label('', text), ...(retry ? [action('Retry same request', retry, 'small')] : []));
  }
  async function response(res) {
    if (res.status === 401) throw Error('Session expired. Sign in again.');
    const body = await res.json();
    if (!res.ok || body.error) throw Error(body.error || 'Workspace unavailable.');
    return body;
  }
  function choose(id) {
    drafts.delete('to');
    current = id;
    epoch++;
    events = [];
    data = undefined;
    tab = 'board';
    actor = search = '';
    lastRender = '';
    dialog.close();
    panel.replaceChildren(note('Loading run…'));
    refresh();
  }
  async function refresh() {
    clearTimeout(timer);
    if (loading || writing) return;
    loading = true;
    const generation = epoch;
    let more = false;
    try {
      const q = new URLSearchParams({ after: String(events.at(-1)?.n || 0), offset: String(offset) });
      if (current) q.set('run', current);
      const res = await fetch(endpoint + '?' + q, { signal: AbortSignal.timeout(20000) });
      const value = await response(res);
      if (generation !== epoch) return;
      if (issue) {
        issue = false;
        if (!pending) warn('');
      }
      current = value.run?.id;
      data = value;
      events.push(...data.events);
      more = data.more;
      const signature = JSON.stringify([
        current,
        events.length,
        value.run?.seq,
        value.run?.limit,
        value.run?.changed,
        value.run?.members.map((m) => m.flight?.steps),
        value.history,
        Math.floor(value.now / 60000),
      ]);
      if (lastRender !== signature) {
        lastRender = signature;
        render();
      }
    } catch (e) {
      if (generation !== epoch) return;
      issue = true;
      if (dialog.open) dialog.close();
      panel.replaceChildren(note('Waiting for access to the holder…'), action('Reconnect', refresh));
      lastRender = '';
      warn(e.message);
    } finally {
      loading = false;
      timer = setTimeout(refresh, generation !== epoch || more ? 20 : document.hidden ? 15000 : data?.run && !finished(data.run) ? 2500 : 6000);
    }
  }
  const scope = () => ({ run: current, version: data?.run?.version, seq: data?.run?.seq });
  function send(a, captured = scope(), onSuccess) {
    const command = { ...captured, ...a, id: crypto.randomUUID() };
    if (a.op === 'start') {
      delete command.run;
      delete command.version;
      delete command.seq;
    }
    return write(command, onSuccess);
  }
  async function write(command, onSuccess) {
    if (writing) return;
    writing = true;
    epoch++;
    let uncertain = true;
    pending = undefined;
    warn('Saving…');
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-csrf': csrf },
        body: JSON.stringify(command),
        signal: AbortSignal.timeout(22000),
      });
      uncertain = res.status >= 500;
      const result = await response(res);
      warn('');
      if (dialog.open) dialog.close();
      onSuccess?.();
      if (result.run !== current) {
        offset = 0;
        choose(result.run);
      }
      lastRender = '';
    } catch (e) {
      if (uncertain) pending = () => write(command, onSuccess);
      warn(e.message, pending);
      if (dialog.open) dialog.querySelector('.en-error').textContent = e.message;
    } finally {
      writing = false;
      refresh();
    }
  }
  // Pin the command to the state displayed when the dialog opened, even if polling updates the board.
  function modal(heading, description, fields, confirm, command, danger = false) {
    const target = scope();
    const form = el(
      'form',
      'en-dialog-form',
      el('h2', '', heading),
      note(description),
      ...fields,
      el('div', 'en-error'),
      row(
        action('Cancel', () => dialog.close()),
        el('button', 'btn ' + (danger ? 'danger' : 'primary'), confirm),
      ),
    );
    form.onsubmit = (e) => {
      e.preventDefault();
      send(command(), target);
    };
    dialog.replaceChildren(form);
    dialog.showModal();
  }
  function explain(op, heading, hint, extra = {}, limit = 1200, initial = '') {
    const text = input(limit, 'Write a decision or observation', initial);
    const uncertain = ['retry', 'confirm-idle'].includes(op) && data.run.members.find((m) => m.name === extra.to)?.unverified;
    const delivery = select('Unconfirmed mail', [
      ['', 'Choose after inspection'],
      ['ack', 'Already received'],
      ['again', 'Deliver again'],
    ]);
    delivery.required = true;
    const fields = [field(op === 'revise' ? 'New goal' : 'Record on the board', text)];
    if (uncertain?.length) fields.push(field('Unconfirmed mail · ' + uncertain.map((n) => '#' + n).join(', '), delivery));
    modal(
      heading,
      hint,
      fields,
      heading,
      () => ({ op, ...extra, text: text.value, redeliver: delivery.value ? delivery.value === 'again' : undefined }),
      ['close', 'release', 'revise', 'retry'].includes(op),
    );
  }
  function hold(target) {
    modal(
      'Stop ' + (target || 'team'),
      'Stops new work and interrupts active model turns. An authorised check already running will finish. Review uncertain effects before restarting.',
      [],
      'Stop now',
      () => ({ op: 'stop', to: target }),
      true,
    );
  }
  function invite() {
    const name = input(40, 'lowercase-name');
    name.pattern = '[a-z][a-z0-9\\-]{0,39}';
    const agent = select('Provider', [
      ['claude', 'Claude Code'],
      ['codex', 'Codex'],
    ]);
    const role = input(80, 'Role');
    const task = input(1000, 'What should this person deliver?');
    const fresh = select('Review', [
      ['', 'Regular peer'],
      ...data.run.members.filter((m) => !m.independentOf).map((m) => [m.name, 'Independent of ' + m.name]),
    ]);
    fresh.onchange = () => {
      const m = data.run.members.find((m) => m.name === fresh.value);
      if (m) agent.value = m.agent === 'codex' ? 'claude' : 'codex';
      agent.disabled = !!m;
    };
    modal(
      'Add a member',
      'A fresh reviewer starts from the original input with no team discussion.',
      [row(field('Name', name), field('Provider', agent)), field('Assignment', fresh), field('Role', role), field('Commitment', task)],
      'Add member',
      () => ({
        op: 'invite',
        member: { name: name.value, agent: agent.value, role: role.value, task: task.value, independentOf: fresh.value || undefined },
      }),
    );
  }
  function requestCheck() {
    const s = select(
      'Check',
      data.run.checks.map((n) => [n, n]),
    );
    const text = input(500, 'Reason for the check');
    modal(
      'Request a check',
      'A separate approval is required for each invocation on the operator-prepared input.',
      [field('Named script', s), field('Reason', text)],
      'Request',
      () => ({ op: 'check', check: s.value, text: text.value }),
    );
  }
  function history() {
    const runs = data.history;
    const list = box('en-history');
    for (const item of runs)
      list.append(
        action(date(item.created) + ' · ' + item.status + ' — ' + item.goal, () => choose(item.id), item.id === current ? 'picked' : ''),
      );
    const move = (n) => {
      offset += n;
      lastRender = '';
      dialog.close();
      refresh();
    };
    list.append(row(offset ? action('Newer', () => move(-20)) : null, data.older ? action('Older', () => move(20)) : null));
    dialog.replaceChildren(
      el('h2', '', 'Run history'),
      list,
      action('Done', () => dialog.close()),
    );
    dialog.showModal();
  }
  function startPage() {
    const { profile } = data;
    const goal = input(6000, 'Define a result, evidence and boundaries…', drafts.get('start') || '');
    goal.rows = 4;
    goal.oninput = () => drafts.set('start', goal.value);
    const group = select(
      'Participants',
      [['', 'Whole team'], ...profile.members.filter((m) => !m.independentOf).map((m) => [m.name, 'Solo · ' + m.name])],
      drafts.get('solo'),
    );
    group.onchange = () => drafts.set('solo', group.value);
    const form = el(
      'form',
      'en-start',
      label('en-eyebrow', 'NEW RUN'),
      el('h2', '', 'What should the team deliver?'),
      note('One shared sandbox. Separate checkouts. You decide when the evidence is sufficient.'),
      field('Goal', goal),
      row(group, el('button', 'btn primary', 'Start run')),
      limits(profile.limits),
    );
    form.onsubmit = (e) => {
      e.preventDefault();
      send({ op: 'start', text: goal.value, to: group.value || undefined }, {}, () => drafts.delete('start'));
    };
    const people = box('en-start-team', title('Starting team'), ...profile.members.map((m) => member(m, false)));
    return box('en-start-grid', form, people);
  }
  function limits(l) {
    return note(
      [l.parallel + ' parallel', l.members + ' seats', l.minutes + ' minutes', l.turns + ' turns', count(l.tokens) + ' tokens'].join(' · '),
    );
  }
  function member(m, active) {
    const stopped = !!m.stop;
    const clean = !!m.independentOf;
    const state = stopped ? 'stopped' : m.flight ? (m.flight.sent ? 'working' : 'queued') : m.state;
    const meta = row(
      who(m.name),
      box('en-identity', title(m.name), label('en-muted', family(m))),
      state ? badge(state, ['failed', 'uncertain', 'quota', 'stopped'].includes(state) ? 'warn' : state === 'done' ? 'ok' : '') : null,
    );
    const body = box('en-member', meta, el('p', 'en-role', m.role), note(m.task));
    if (clean) body.append(badge('Independent of ' + m.independentOf));
    if (m.state)
      body.append(
        note(
          [
            m.turns + (m.turns === 1 ? ' turn' : ' turns'),
            count(m.tokens) + ' tokens',
            m.activeMs ? Math.round(m.activeMs / 1000) + 's active' : '',
            m.inbox.length ? m.inbox.length + ' queued' : '',
            m.flight ? m.flight.steps + ' steps' : '',
            m.wake ? 'wake ' + date(m.wake) : '',
          ]
            .filter(Boolean)
            .join(' · '),
        ),
      );
    if (active) {
      const controls = row(
        action(
          'Message',
          () => {
            tab = 'board';
            drafts.set('to', m.name);
            render();
            panel.querySelector('.en-compose textarea')?.focus();
          },
          'small',
        ),
        stopped ? action('Lift stop', () => send({ op: 'resume', to: m.name }), 'small') : action('Stop', () => hold(m.name), 'small danger'),
      );
      if (!stopped && !m.flight && ['failed', 'uncertain', 'quota', 'waiting'].includes(m.state))
        controls.append(
          action(
            'Resume member',
            () =>
              explain('retry', 'Resume member', 'Verify the last operation first. Describe what happened and how to continue.', { to: m.name }),
            'small',
          ),
        );
      if (m.state === 'uncertain')
        controls.append(
          action(
            'Confirm idle',
            () =>
              explain('confirm-idle', 'Confirm idle', 'Verify the previous turn has ended. Record its outcome without starting another turn.', {
                to: m.name,
              }),
            'small',
          ),
        );
      body.append(controls);
    }
    return body;
  }
  function team(r) {
    const active = !finished(r);
    const list = box('en-roster', ...r.members.map((m) => member(m, active)));
    if (active && r.status === 'active' && r.members.length < r.limits.members && !r.limit) list.append(action('Add member', invite));
    if (r.claims.length) list.append(title('Exclusive resources'));
    for (const q of r.claims)
      list.append(
        box(
          'en-ticket',
          title(q.name),
          note(q.owner + ' since ' + stamp(q.since)),
          q.queue.length ? note('Queue · ' + q.queue.join(' → ')) : null,
          active
            ? action(
                'Release',
                () => explain('release', 'Release resource', 'Verify the owner is no longer using ' + q.name + '.', { resource: q.name }, 500),
                'small',
              )
            : null,
        ),
      );
    list.append(limits(r.limits));
    return list;
  }
  function ticket(t, active) {
    const ref = t.id;
    const card = box(
      'en-ticket',
      row(badge(t.kind, 'warn'), title(person(t.asker)), label('en-muted', '#' + ref + ' · ' + t.state)),
      el('p', 'en-copy', t.text),
    );
    if (!active) return card;
    if (t.check) {
      if (t.state === 'open')
        card.append(
          row(
            action(
              'Approve once',
              () =>
                modal(
                  'Run ' + t.check + '?',
                  'Privileged check on the prepared input at ' +
                    data.run.revision.slice(0, 10) +
                    '. Valid for 60 seconds. Once started, it will finish even if you stop the team.',
                  [el('p', 'en-copy', t.text)],
                  'Approve once',
                  () => ({ op: 'approve', ref }),
                ),
              'primary',
            ),
            action('Decline', () => explain('deny', 'Decline check', t.text, { ref })),
          ),
        );
      if (t.state === 'uncertain')
        card.append(
          action('Record outcome', () =>
            explain(
              'reconcile',
              'Record outcome',
              'Verify the previous invocation is over before clearing this hold. Attach the observed outcome.',
              { ref },
            ),
          ),
        );
    } else {
      const verb = t.kind === 'objection' ? 'Resolve' : t.kind === 'commitment' ? 'Record finding' : 'Answer';
      card.append(
        row(
          t.state === 'open' && t.asker !== 'human' ? action('Take', () => send({ op: 'take', ref })) : null,
          action(verb, () => explain('answer', verb, t.text, { ref }, 3000), 'primary'),
        ),
      );
    }
    return card;
  }
  const price = (r) => (r.priced ? '$' + r.cost.toFixed(2) + (r.priced < r.turns ? ' partial' : ' reported') : 'No price reported');
  function saveReport(r) {
    const lines = [
      r.slug + ' · ' + r.id + ' · ' + r.status,
      'Goal v' + r.version + ' · ' + r.revision,
      r.goal,
      '',
      r.turns + ' turns · ' + count(r.tokens) + ' tokens · ' + price(r),
      'Open commitments · ' + (r.watch.open.join(', ') || 'none'),
      ...r.watch.attention,
      ...r.members.flatMap((m) => [
        '',
        m.name + ' · ' + family(m) + ' · ' + m.state,
        m.task,
        m.result?.text || m.checkpoint?.text || 'No result',
        m.result?.evidence || m.checkpoint?.evidence || '',
      ]),
      '',
      'Open requests',
      ...r.tickets.map((t) => '#' + t.id + ' ' + t.state + ' · ' + t.text),
      '',
      'Decisions and checks',
      ...events
        .filter((e) => groups.decisions.includes(e.kind))
        .map((e) => '#' + e.n + ' v' + e.version + ' ' + e.actor + ' · ' + e.kind + ' · ' + e.text),
    ];
    const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' }));
    const a = el('a');
    a.download = r.slug + '-' + r.id + '.txt';
    a.href = url;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  function review(r) {
    const active = !finished(r);
    const result = box(
      'en-review',
      row(title('Run summary'), !data.more ? action('Save report', () => saveReport(r), 'small') : null),
      note(r.watch.busy + ' running · ' + r.watch.open.length + ' open · ' + Math.round(r.watch.elapsed / 60000) + ' min elapsed · ' + price(r)),
    );
    if (r.watch.attention.length) result.append(box('en-alert', r.watch.attention.join(' ')));
    if (r.tickets.length) result.append(title('Decisions and requests'), ...r.tickets.map((t) => ticket(t, active)));
    if (active)
      result.append(
        row(
          action('Take a task', () =>
            explain('commit', 'Take a task', 'Name an observation you will provide. The team can see this commitment.'),
          ),
          r.checks.length ? action('Request check', requestCheck) : null,
        ),
      );
    result.append(el('h3', '', 'Evidence · ' + r.members.filter((m) => m.result).length + ' of ' + r.members.length));
    for (const m of r.members) {
      const card = box('en-evidence', row(who(m.name), title(m.name), badge(family(m))));
      if (m.result) card.append(el('p', 'en-copy', m.result.text), box('en-sources', m.result.evidence));
      else
        card.append(
          note(m.task),
          ...(m.checkpoint ? [title('Last checkpoint'), note(m.checkpoint.text), box('en-sources', m.checkpoint.evidence)] : []),
        );
      if (m.result && active)
        card.append(
          action(
            'Return for review',
            () => explain('object', 'Return for review', 'What is missing from this evidence?', { to: m.name }),
            'small',
          ),
        );
      result.append(card);
    }
    if (r.report) result.append(el('h3', '', 'Operator decision'), el('p', 'en-copy', r.report));
    if (active && r.complete && r.status !== 'stopped')
      result.append(
        action(
          'Accept and finish',
          () =>
            explain(
              'accept',
              'Accept and finish',
              'Record the final finding after reviewing each submission. This run will become read-only.',
              {},
              4000,
            ),
          'primary',
        ),
      );
    else if (active) result.append(note('Acceptance requires evidence from every member and no holds or outstanding requests.'));
    return result;
  }

  const groups = {
    discussion: [
      'start',
      'message',
      'reply',
      'question',
      'objection',
      'ask',
      'answer',
      'submit',
      'checkpoint',
      'revise',
      'check',
      'checked',
      'commitment',
      'reconcile',
      'deny',
      'failed',
      'uncertain',
      'quota',
      'close',
      'accept',
      'wait',
    ],
    decisions: [
      'start',
      'take',
      'commitment',
      'answer',
      'revise',
      'approve',
      'deny',
      'reconcile',
      'redeliver',
      'acknowledge',
      'checked',
      'stop',
      'resume',
      'pause',
      'retry',
      'accept',
      'close',
      'revoke',
    ],
    activity: null,
  };
  function entries(node, follow) {
    const f = groups[kind];
    const query = search.toLocaleLowerCase();
    const seen = events.filter(
      (e) =>
        (!f || f.includes(e.kind)) &&
        (!actor || [e.actor, e.to].includes(actor)) &&
        (!query || [e.text, e.kind, e.actor, e.to].join(' ').toLocaleLowerCase().includes(query)),
    );
    const rows = seen.map((e) => {
      const meta = row(
        title(person(e.actor)),
        e.to ? label('en-muted', '→ ' + person(e.to)) : null,
        badge(e.kind, ['failed', 'objection', 'quota', 'uncertain', 'stop'].includes(e.kind) ? 'warn' : e.kind === 'submit' ? 'ok' : ''),
        label('en-time', stamp(e.at) + ' · #' + e.n + (e.ref ? ' ↩ #' + e.ref : '') + ' · v' + e.version),
      );
      return el(
        'article',
        'en-entry' + (e.actor === 'system' ? ' en-log' : ''),
        who(e.actor),
        box('en-content', meta, el('div', 'en-copy', e.text)),
      );
    });
    node.replaceChildren(...(rows.length ? rows : [note('No matching events yet.')]));
    if (follow) node.scrollTop = node.scrollHeight;
  }
  function board(r) {
    const feed = aria(box('en-events'), 'label', 'Board events');
    const filter = select(
      'Events',
      [
        ['discussion', 'Discussion'],
        ['activity', 'All activity'],
        ['decisions', 'Decisions'],
      ],
      kind,
    );
    const people = select('Filter member', [['', 'Everyone'], ['human', 'You'], ...r.members.map((m) => [m.name, m.name])], actor);
    const find = input(120, 'Search');
    find.type = 'search';
    find.required = false;
    find.value = search;
    find.setAttribute('aria-label', 'Search the board');
    filter.onchange = () => {
      kind = filter.value;
      entries(feed, true);
    };
    people.onchange = () => {
      actor = people.value;
      entries(feed, true);
    };
    find.oninput = () => {
      search = find.value;
      entries(feed, true);
    };
    const b = box('en-board', box('en-filters', filter, people, find), feed);
    entries(feed, false);
    if (!finished(r)) {
      const to = select('Recipient', [['all', 'All primary members'], ...r.members.map((m) => [m.name, m.name])], drafts.get('to'));
      to.onchange = () => drafts.set('to', to.value);
      const text = input(
        3000,
        r.members.some((m) => m.result) ? 'A message reopens completed recipients…' : 'Write to the team…',
        drafts.get(r.id) || '',
      );
      text.setAttribute('aria-label', 'Message');
      text.rows = 2;
      text.oninput = () => drafts.set(r.id, text.value);
      const form = el('form', 'en-compose', text, row(to, el('button', 'btn primary', 'Send')));
      form.onsubmit = (e) => {
        e.preventDefault();
        const value = text.value;
        send({ op: 'post', text: value, to: to.value }, scope(), () => {
          if (drafts.get(r.id) === value) drafts.delete(r.id);
          if (text.value === value) text.value = '';
        });
      };
      text.onkeydown = (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && (e.ctrlKey || e.metaKey)) form.requestSubmit();
      };
      b.append(form);
    }
    return b;
  }
  function controls(r) {
    const active = !finished(r);
    const nav = row();
    if (active) {
      if (r.status === 'active') nav.append(action('Pause', () => send({ op: 'pause' })));
      else nav.append(action('Resume team', () => send({ op: 'resume' }), 'primary'));
      if (r.status !== 'stopped') nav.append(action('Stop', () => hold(), 'danger'));
      if (r.status === 'paused')
        nav.append(
          action('Revise goal', () =>
            explain(
              'revise',
              'Replace goal',
              'All commitments reopen with fresh sessions. Requests and resource queues reset. Time and usage remain spent. Previous goal — ' +
                r.goal,
              {},
              6000,
              r.goal,
            ),
          ),
        );
      nav.append(
        action(
          'Close incomplete',
          () => explain('close', 'Close incomplete', 'Record what remains and why. This ends the run without accepting it.', {}, 4000),
          'small',
        ),
      );
    } else if (!data.history.some((h) => h.active) && offset === 0)
      nav.append(
        action(
          'New run',
          () => {
            tab = 'new';
            render();
          },
          'primary',
        ),
      );
    return nav;
  }
  function render() {
    const r = data.run;
    const previous = panel.querySelector('.en-events');
    const scroll = previous?.scrollTop || 0;
    const follow = !previous || previous.scrollHeight - previous.clientHeight - scroll < 65;
    const inner = panel.querySelector('.en-scroll');
    const oldFocus = document.activeElement;
    const fields = (p) => Array.from(p.querySelectorAll('textarea,input,select,button'));
    const idx = fields(panel).indexOf(oldFocus);
    const cursor = oldFocus?.selectionStart;
    const header = box(
      'en-strip',
      row(
        badge(root.dataset.node || 'This node'),
        el('code', '', (r?.revision || data.profile.revision).slice(0, 10)),
        r
          ? badge(
              finished(r)
                ? r.status
                : r.status !== 'active'
                  ? r.status
                  : r.complete
                    ? 'Ready for review'
                    : r.tickets.length
                      ? 'Needs attention'
                      : r.limit
                        ? 'At limit'
                        : 'Active',
              r.complete || r.status === 'accepted' ? 'ok' : r.tickets.length || r.limit ? 'warn' : '',
            )
          : null,
      ),
      data.history.length ? action('History', history, 'small') : null,
    );
    const children = [header];
    if (!r || tab === 'new') {
      if (r)
        children.push(
          box(
            'en-back',
            action('Back to run', () => {
              tab = 'review';
              render();
            }),
          ),
        );
      children.push(startPage());
    } else {
      const goal = el(
        'details',
        'en-goal',
        el('summary', '', label('en-eyebrow', 'GOAL V' + r.version), label('en-summary', r.goal)),
        el('p', 'en-copy', r.goal),
      );
      goal.open = panel.querySelector('.en-goal')?.open || false;
      const used = [
        r.turns + '/' + r.limits.turns + ' turns',
        count(r.tokens) + ' tokens',
        price(r),
        finished(r) ? date(r.created) : Math.max(0, Math.ceil((r.until - data.now) / 60000)) + ' min left',
      ];
      children.push(goal, box('en-control', note(used.join(' · ')), controls(r)));
      if (r.limit || r.changed)
        children.push(box('en-alert', r.changed ? 'Configuration changed. Execution suspended.' : r.limit + '. New turns are blocked.'));
      if (r.watch.attention.length && tab !== 'review') children.push(box('en-alert', r.watch.attention[0]));
      const tabs = box('en-tabs');
      for (const [k, v] of [
        ['board', 'Board'],
        ['team', 'Team · ' + r.members.length],
        ['review', 'Review' + (r.tickets.length ? ' · ' + r.tickets.length : '')],
      ]) {
        const button = action(v, () => {
          tab = k;
          render();
        });
        aria(button, 'pressed', tab === k);
        tabs.append(button);
      }
      children.push(tabs);
      if (tab === 'board') children.push(box('en-work', board(r), box('en-aside', title('Team'), team(r))));
      else children.push(box('en-scroll', tab === 'team' ? team(r) : review(r)));
    }
    panel.replaceChildren(...children);
    const feed = panel.querySelector('.en-events');
    if (feed) feed.scrollTop = follow ? feed.scrollHeight : scroll;
    const next = panel.querySelector('.en-scroll');
    if (inner && next) next.scrollTop = inner.scrollTop;
    const focus = fields(panel)[idx];
    if (focus && focus.tagName === oldFocus.tagName && focus.getAttribute('aria-label') === oldFocus.getAttribute('aria-label')) {
      focus.focus({ preventScroll: true });
      if (typeof cursor === 'number') focus.setSelectionRange(cursor, oldFocus.selectionEnd);
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh();
  });
  refresh();
})();
